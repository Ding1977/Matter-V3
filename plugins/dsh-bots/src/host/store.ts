/**
 * BotsStore: the session-layer persistence helper shared by every host service.
 *
 * It owns only what the v1 R3 host still needs from the old Activity service:
 * domain readiness, the serialized write domain handle, revision bumps plus
 * `dshBots/changed` emission, request-id idempotency against `idempotency_keys`,
 * and Bot Home session lookups. Activity sidecars, events, links, usage rows,
 * and boards are gone: Matter ISS/Timeline is the task authority and Bots keeps
 * only session-layer records.
 */
import type { Context } from '@deepseek-ai/cordis'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { BOT_ERROR_CODES } from '../shared/error-codes.ts'
import { BOTS_CHANGED_EVENT } from '../shared/constants.ts'
import type { BotsChangedEvent } from '../shared/remote-types.ts'
import type { Config } from './config.ts'
import type { DshBotsDomain } from './domain.ts'
import { validateRequestId } from './home-dir.ts'
import { SerialQueue } from './queue.ts'
import { canonicalJson } from './text.ts'

/** Dependencies of one BotsStore instance. */
export interface BotsStoreDeps {
  /** Resolves with the open `dsh_bots` domain. */
  readonly ready: Promise<DshBotsDomain>
  /** Clock override. */
  readonly now: () => number
  /** Resolved plugin configuration. */
  readonly config: Config
  /** Shared serialized mutation queue; a private one is created when omitted. */
  readonly queue?: SerialQueue
}

interface PendingIdempotency {
  readonly fingerprint: string
  readonly promise: Promise<unknown>
}

function invalid(field: string, reason: string): never {
  throw new RemoteError(BOT_ERROR_CODES.invalid, `invalid ${field}: ${reason}`, { field, reason })
}

/** Session-layer domain helper shared by registry, wake, scheduler, worker, groups, and automations. */
export class BotsStore {
  readonly queue: SerialQueue
  private readonly idempotencyInflight = new Map<string, PendingIdempotency>()
  private initialized = false

  /**
   * @param ctx - owning Cordis context for changed events.
   * @param deps - domain readiness, clock, config, and shared queue.
   */
  constructor(private readonly ctx: Context, private readonly deps: BotsStoreDeps) {
    this.queue = deps.queue ?? new SerialQueue()
  }

  /** Resolve after the domain opens; readiness failures map to `bots/not-ready`. */
  async ensureInitialized(): Promise<void> {
    try {
      await this.deps.ready
      this.initialized = true
    } catch (error) {
      if (error instanceof RemoteError) throw error
      throw new RemoteError(BOT_ERROR_CODES.notReady, 'Matter Bots storage domain is not ready', {
        service: 'storageDomain',
      })
    }
  }

  /** Open the shared domain for a serialized writer after initialization. */
  async openDomainForWrite(): Promise<DshBotsDomain> {
    await this.ensureInitialized()
    return await this.openDomain()
  }

  /** Shared clock. */
  now(): number {
    return this.deps.now()
  }

  /** Shared configuration. */
  config(): Config {
    return this.deps.config
  }

  /** Resolve the Bot that owns a Home session. */
  async botIdForHomeSession(sessionId: string): Promise<string | undefined> {
    await this.ensureInitialized()
    const domain = await this.openDomain()
    for (const [, row] of domain.table('bots').entries()) {
      if (row.homeSessionId === sessionId) return row.id
    }
    return undefined
  }

  /** Increment the global revision and emit `dshBots/changed`. */
  async touchRevision(
    domain: DshBotsDomain,
    change: { readonly scope: BotsChangedEvent['scope']; readonly botId?: string; readonly issueId?: string; readonly workerRunId?: string; readonly linkId?: string },
  ): Promise<number> {
    const global = domain.global.get()
    const nextRevision = global.revision + 1
    await domain.global.set({ ...global, revision: nextRevision })
    this.emitChanged({
      revision: nextRevision,
      scope: change.scope,
      ...(change.botId === undefined ? {} : { botId: change.botId }),
      ...(change.issueId === undefined ? {} : { issueId: change.issueId }),
      ...(change.workerRunId === undefined ? {} : { workerRunId: change.workerRunId }),
      ...(change.linkId === undefined ? {} : { linkId: change.linkId }),
    })
    return nextRevision
  }

  /** Emit a change notification without altering the stored revision. */
  emitChanged(payload: BotsChangedEvent): void {
    try {
      ;(this.ctx as unknown as { emit(name: string, ...args: unknown[]): void }).emit(BOTS_CHANGED_EVENT, payload)
    } catch (error) {
      this.ctx.logger?.warn?.(`dsh-bots: changed listener failed: ${error instanceof Error ? error.message : 'unknown'}`)
    }
  }

  /** Run one idempotent write operation keyed by `(scope, requestId)`. */
  async runIdempotent<T>(
    scope: string,
    requestId: string,
    request: unknown,
    operation: () => Promise<T>,
  ): Promise<T> {
    const key = `${scope.replace(/[^a-zA-Z0-9_-]/g, '_')}_${Buffer.from(requestId, 'utf8').toString('base64url')}`
    const fingerprint = canonicalJson(request)
    const existing = this.idempotencyInflight.get(key)
    if (existing !== undefined) {
      if (existing.fingerprint !== fingerprint) {
        throw new RemoteError(BOT_ERROR_CODES.conflict, 'requestId was already used with different parameters', {
          requestId,
          entity: scope,
        })
      }
      return await existing.promise as T
    }
    const promise = (async (): Promise<T> => {
      const cached = await this.queue.run(async () => {
        const domain = await this.openDomain()
        const row = domain.table('idempotency_keys').get(key)
        if (row !== undefined && row.expiresAt > this.deps.now()) {
          if (row.fingerprint !== undefined && row.fingerprint !== fingerprint) {
            throw new RemoteError(BOT_ERROR_CODES.conflict, 'requestId was already used with different parameters', {
              requestId,
              entity: scope,
            })
          }
          if (row.result !== undefined) return { hit: true as const, result: row.result as T }
        }
        return { hit: false as const }
      })
      if (cached.hit) return cached.result
      const result = await operation()
      await this.queue.run(async () => {
        const domain = await this.openDomain()
        const now = this.deps.now()
        const ttlMs = Math.max(0, this.deps.config.retention.idempotencyDays) * 86_400_000
        await domain.table('idempotency_keys').put(key, {
          scope,
          requestId,
          createdAt: now,
          expiresAt: now + ttlMs,
          fingerprint,
          result,
        })
      })
      return result
    })()
    this.idempotencyInflight.set(key, { fingerprint, promise })
    try {
      return await promise
    } finally {
      if (this.idempotencyInflight.get(key)?.promise === promise) this.idempotencyInflight.delete(key)
    }
  }

  /** Validate and normalize a requestId supplied by a caller. */
  validateRequestId(value: unknown): string {
    try {
      return validateRequestId(value)
    } catch (error) {
      if (error instanceof Error && 'field' in error && 'reason' in error) {
        invalid((error as { field: string }).field, (error as { reason: string }).reason)
      }
      invalid('requestId', 'invalid')
    }
  }

  /** Whether the store has completed initialization at least once. */
  isInitialized(): boolean {
    return this.initialized
  }

  private async openDomain(): Promise<DshBotsDomain> {
    try {
      return await this.deps.ready
    } catch {
      throw new RemoteError(BOT_ERROR_CODES.notReady, 'Matter Bots storage domain is not ready', {
        service: 'storageDomain',
      })
    }
  }
}
