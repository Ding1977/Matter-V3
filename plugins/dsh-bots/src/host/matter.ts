/**
 * S4 Matter binding, authoritative writes, intents, and event reconciliation.
 *
 * Bound Activities treat Matter as the authority for main status while the
 * local sidecar caches `status`, `matterRev`, and `statusConfirmedAt`. Every
 * outward write first records a `matter_intents` row and reuses its `requestId`
 * on retry; conflicts mark the intent `stale` and wake the Bot to re-read
 * instead of overwriting. Blocker questions are projected as Matter comments
 * with deterministic request ids, and replies coming back through SSE clear the
 * local blocker after matching the question thread.
 */
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { BOT_ERROR_CODES } from '../shared/error-codes.ts'
import type {
  ActivityBlockerDto,
  ActivityDetailDto,
  ActivityStatus,
} from '../shared/remote-types.ts'
import {
  displayIdOf,
  truncateSummaryBytes,
  type ActivityActor,
  type ActivityEventRecord,
  type ActivitySidecarRecord,
  type BotActivity,
} from './activity.ts'
import type { Config } from './config.ts'
import type { DshBotsDomain } from './domain.ts'
import { getHostService } from './home-session.ts'
import {
  HttpMatterClient,
  MatterClientError,
  type MatterClient,
  type MatterCommentView,
  type MatterEventFrame,
  type MatterIssueView,
} from './matter-client.ts'
import { MatterEventConsumer, type MatterEventConsumerMode, type MatterEventTimers } from './matter-events.ts'
import type { BotsLogger, BotsMetrics } from './metrics.ts'
import { SerialQueue } from './queue.ts'
import {
  BLOCKABLE_STATUSES,
  TERMINAL_STATUSES,
  buildBlockerInput,
  isLegalActivityCombination,
  sameBlocker,
} from './transition.ts'
import type { WakeEnqueueInput } from './wake.ts'
import type { BotWake } from './wake.ts'

/** Outward write intent kinds recorded in `matter_intents`. */
export type MatterIntentKind = 'promote' | 'set-status' | 'comment'

/** Intent state machine per §16.10. */
export type MatterIntentState = 'pending' | 'confirmed' | 'stale' | 'failed'

/** Persisted `matter_intents` row. */
export interface MatterIntentRecord {
  readonly intentId: string
  readonly kind: MatterIntentKind
  readonly state: MatterIntentState
  readonly attempts: number
  readonly activityId?: string
  readonly issueId?: string
  readonly requestId?: string
  readonly baseRev?: number
  readonly askEventId?: string
  readonly commentId?: string
  readonly payloadSummary?: string
  readonly resultSummary?: string
  readonly errorCode?: string
  readonly errorSummary?: string
  readonly createdAt: number
  readonly updatedAt: number
}

/** Input for a bound main-status/blocker transition. */
export interface BoundTransitionInput {
  readonly activityId: string
  readonly expectedRev: number
  readonly status: ActivityStatus | undefined
  readonly blockerProvided: boolean
  readonly blocker: unknown
  readonly requestId: string
  readonly explicitRequestId: boolean
  readonly fingerprint: unknown
  readonly actor?: ActivityActor
}

/** Input for a bound human question projection. */
export interface BoundAskInput {
  readonly activityId: string
  readonly expectedRev: number
  readonly question: string
  readonly options?: readonly string[]
  readonly requestId: string
  readonly explicitRequestId: boolean
  readonly fingerprint: unknown
  readonly actor?: ActivityActor
}

/** Input for a bound settle. */
export interface BoundSettleInput {
  readonly activityId: string
  readonly expectedRev: number
  readonly outcome: 'done' | 'canceled' | 'duplicate'
  readonly evidence?: string
  readonly requestId: string
  readonly explicitRequestId: boolean
  readonly fingerprint: unknown
  readonly actor?: ActivityActor
}

/** Input for `activity_promote`. */
export interface PromoteActivityInput {
  readonly activityId: string
  readonly expectedRev: number
  readonly requestId: string
  readonly explicitRequestId: boolean
  readonly actor?: ActivityActor
}

/** Input for `activity_adopt`. */
export interface AdoptIssueInput {
  readonly issueId: string
  readonly requestId: string
  readonly explicitRequestId: boolean
  readonly botId: string
  readonly ownerSessionId: string
  readonly actor?: ActivityActor
}

/** Dependencies of one `BotMatter` service. */
export interface BotMatterDeps {
  readonly ready: Promise<DshBotsDomain>
  readonly now: () => number
  readonly config: Config
  readonly queue: SerialQueue
  readonly activity: BotActivity
  readonly wake?: BotWake
  readonly metrics?: BotsMetrics
  readonly logger?: BotsLogger
  /** Injected client override for tests or a deployment-provided adapter. */
  readonly client?: MatterClient
  /** Optional credential lookup override; defaults to `ctx.credentials`. */
  readonly resolveCredential?: (ref: string) => Promise<string | undefined> | string | undefined
  readonly fetch?: typeof globalThis.fetch
  readonly rng?: () => number
  readonly reconnectBaseMs?: number
  readonly reconnectMaxMs?: number
  readonly timers?: MatterEventTimers
  /** S6: forwards `channel/*` frames to the group chat service for channel-bound rooms. */
  readonly onChannelEvent?: (frame: MatterEventFrame) => Promise<void> | void
}

interface CredentialsLike {
  resolve?(ref: string): Promise<{ readonly value?: string } | string | undefined> | { readonly value?: string } | string | undefined
}

interface WakeAfter {
  readonly botId: string
  readonly activityId?: string
  readonly kind: WakeEnqueueInput['kind']
  readonly idempotencyKey: string
  readonly digestItem: WakeEnqueueInput['digestItem']
  readonly sourceEventId?: string
}

type BoundOutcome =
  | { readonly ok: true; readonly detail: ActivityDetailDto }
  | { readonly ok: false; readonly error: RemoteError; readonly wake?: WakeAfter }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function invalid(field: string, reason: string): never {
  throw new RemoteError(BOT_ERROR_CODES.invalid, `invalid ${field}: ${reason}`, { field, reason })
}

function locked(reason: string): never {
  throw new RemoteError(BOT_ERROR_CODES.locked, `activity guard refused: ${reason}`, { reason })
}

function notReady(reason: string, credentialRef?: string): RemoteError {
  return new RemoteError(BOT_ERROR_CODES.notReady, 'Matter binding is not available', {
    service: 'matter',
    reason,
    ...(credentialRef === undefined ? {} : { credentialRef }),
  })
}

function isTerminal(status: ActivityStatus): boolean {
  return (TERMINAL_STATUSES as readonly string[]).includes(status)
}

/** BotMatter coordinates binding, authoritative writes, intents, and event replay. */
export class BotMatter {
  private readonly logger?: BotsLogger
  private httpClient: MatterClient | undefined
  private events: MatterEventConsumer | undefined

  /**
   * @param ctx - owning Cordis context for optional credential service access.
   * @param deps - domain readiness, clock, config, shared queue, Activity, wake and metrics.
   */
  constructor(private readonly ctx: Context, private readonly deps: BotMatterDeps) {
    this.logger = deps.logger ?? (ctx as unknown as { readonly logger?: BotsLogger }).logger
    if (deps.client !== undefined) this.httpClient = deps.client
  }

  /** Whether a Matter backend is configured or injected. */
  isConfigured(): boolean {
    return this.deps.client !== undefined || (this.deps.config.matter.baseUrl ?? '').trim().length > 0
  }

  /** Shared clock. */
  now(): number {
    return this.deps.now()
  }

  /** Start the Matter SSE/poll consumer when a backend is configured. */
  start(): void {
    if (!this.isConfigured() || this.events !== undefined) return
    this.events = new MatterEventConsumer(this.ctx, {
      ready: this.deps.ready,
      now: this.deps.now,
      config: this.deps.config,
      queue: this.deps.queue,
      sink: {
        processFrame: async (client, frame) => { await this.processFrame(client, frame) },
        resetProjection: async (client) => { await this.resetProjection(client) },
        recoverBindings: async (client) => { await this.recoverBindings(client) },
        markBindingsStale: async (stale) => { await this.markBindingsStale(stale) },
        retryPendingIntents: async () => await this.retryPendingIntents(),
      },
      getClient: async () => await this.getClient(),
      ...(this.logger === undefined ? {} : { logger: this.logger }),
      ...(this.deps.metrics === undefined ? {} : { metrics: this.deps.metrics }),
      ...(this.deps.rng === undefined ? {} : { rng: this.deps.rng }),
      ...(this.deps.reconnectBaseMs === undefined ? {} : { reconnectBaseMs: this.deps.reconnectBaseMs }),
      ...(this.deps.reconnectMaxMs === undefined ? {} : { reconnectMaxMs: this.deps.reconnectMaxMs }),
      ...(this.deps.timers === undefined ? {} : { timers: this.deps.timers }),
    })
    this.events.start()
  }

  /** Stop the Matter SSE/poll consumer and abort any in-flight stream. */
  stop(): void {
    this.events?.stop()
  }

  /** Wait for the event consumer loop to settle after stop. */
  async whenEventsIdle(): Promise<void> {
    await this.events?.whenIdle()
  }

  /** Current event consumer mode (diagnostics and tests). */
  eventMode(): MatterEventConsumerMode {
    return this.events?.mode ?? 'idle'
  }

  /** Read one intent row by id (diagnostics and tests). */
  async getIntent(intentId: string): Promise<MatterIntentRecord | undefined> {
    await this.deps.activity.ensureInitialized()
    const domain = await this.deps.activity.openDomainForWrite()
    return domain.table('matter_intents').get(intentId) as unknown as MatterIntentRecord | undefined
  }

  /** List intent rows in creation order. */
  async listIntents(filter?: { readonly activityId?: string; readonly state?: MatterIntentState }): Promise<readonly MatterIntentRecord[]> {
    await this.deps.activity.ensureInitialized()
    const domain = await this.deps.activity.openDomainForWrite()
    const rows: MatterIntentRecord[] = []
    for (const [, row] of domain.table('matter_intents').entries()) {
      const record = row as unknown as MatterIntentRecord
      if (filter?.activityId !== undefined && record.activityId !== filter.activityId) continue
      if (filter?.state !== undefined && record.state !== filter.state) continue
      rows.push(record)
    }
    rows.sort((left, right) => left.createdAt - right.createdAt || left.intentId.localeCompare(right.intentId))
    return rows
  }

  /** Resolve the optional Matter credentials value without ever logging it. */
  private async resolveToken(): Promise<string | undefined> {
    if (this.deps.resolveCredential !== undefined) {
      const value = await this.deps.resolveCredential(this.deps.config.matter.credentialRef)
      return typeof value === 'string' ? value : undefined
    }
    const credentials = getHostService<CredentialsLike>(this.ctx, 'credentials')
    if (credentials?.resolve === undefined) return undefined
    try {
      const resolved = await credentials.resolve(this.deps.config.matter.credentialRef)
      if (typeof resolved === 'string') return resolved
      if (isRecord(resolved) && typeof resolved.value === 'string') return resolved.value
      return undefined
    } catch {
      return undefined
    }
  }

  /** Build or return the configured Matter client. */
  async getClient(): Promise<MatterClient> {
    if (this.httpClient !== undefined) return this.httpClient
    if (!this.isConfigured()) {
      throw notReady('matter-not-configured')
    }
    this.httpClient = new HttpMatterClient({
      baseUrl: this.deps.config.matter.baseUrl ?? '',
      eventsPath: this.deps.config.matter.eventsPath,
      token: async () => {
        const value = await this.resolveToken()
        if (value === undefined || value.trim().length === 0) {
          throw new MatterClientError('matter/not-ready', 'Matter Bot credential is not available')
        }
        return value.trim()
      },
      ...(this.deps.fetch === undefined ? {} : { fetch: this.deps.fetch }),
    })
    return this.httpClient
  }

  private assertConfigured(): void {
    if (!this.isConfigured()) throw notReady('matter-not-configured')
  }

  private async openDomain(): Promise<DshBotsDomain> {
    try {
      return await this.deps.activity.openDomainForWrite()
    } catch (error) {
      if (error instanceof RemoteError) throw error
      throw notReady('matter-not-configured')
    }
  }

  private log(level: 'info' | 'warn' | 'debug', event: string, fields: Record<string, unknown>): void {
    const parts = [`dsh-bots matter ${event}`]
    for (const key of ['activityId', 'issueId', 'intentId', 'commentId', 'kind', 'state', 'cursor', 'code', 'durationMs']) {
      const value = fields[key]
      if (value !== undefined) parts.push(`${key}=${String(value)}`)
    }
    const text = parts.join(' ')
    const logger = this.logger
    if (logger === undefined) return
    try {
      if (level === 'warn') logger.warn?.(text)
      else if (level === 'info') logger.info?.(text)
      else logger.debug?.(text)
    } catch {
      // Logging must never fail a Matter operation.
    }
  }

  /** Map a Matter client failure onto the stable `bots/*` error vocabulary. */
  private mapMatterError(error: unknown, context: { readonly issueId?: string; readonly activityId?: string; readonly requestId?: string } = {}): RemoteError {
    if (error instanceof RemoteError) return error
    if (error instanceof MatterClientError) {
      switch (error.code) {
        case 'matter/conflict':
          return new RemoteError(BOT_ERROR_CODES.conflict, 'Matter revision conflict; re-read the issue before deciding', {
            ...(error.currentRev === undefined ? {} : { rev: error.currentRev }),
            ...(context.requestId === undefined ? {} : { requestId: context.requestId }),
            ...(context.issueId === undefined ? {} : { issueId: context.issueId }),
            entity: 'issue',
          })
        case 'matter/gate':
          return new RemoteError(BOT_ERROR_CODES.locked, 'Matter completion gate requires a deliverable document link or noDeliverableReason', {
            reason: 'matter-deliverable-required',
          })
        case 'matter/not-found':
          return new RemoteError(BOT_ERROR_CODES.notFound, 'Matter issue was not found', {
            ...(context.issueId === undefined ? {} : { issueId: context.issueId }),
          })
        case 'matter/forbidden':
          return new RemoteError(BOT_ERROR_CODES.forbidden, 'Matter denied this Bot operation', {
            reason: 'matter-forbidden',
          })
        case 'matter/unauthorized':
          return new RemoteError(BOT_ERROR_CODES.forbidden, 'Matter rejected the Bot credential', {
            reason: 'matter-unauthorized',
          })
        case 'matter/not-ready':
          return notReady('credential-missing', this.deps.config.matter.credentialRef)
        case 'matter/invalid':
          return new RemoteError(BOT_ERROR_CODES.invalid, 'Matter rejected the request', {
            field: 'matter',
            reason: error.causeCode ?? 'matter-invalid',
          })
        case 'matter/unsupported':
          return new RemoteError(BOT_ERROR_CODES.upstreamUnavailable, 'Matter endpoint does not support this operation', {
            causeCode: error.causeCode ?? 'matter/unsupported',
          })
        case 'matter/tool':
          return new RemoteError(BOT_ERROR_CODES.invalid, 'Matter tool call failed', {
            field: 'matter',
            reason: 'matter-tool-error',
          })
        case 'matter/unavailable':
          return new RemoteError(BOT_ERROR_CODES.upstreamUnavailable, 'Matter is temporarily unavailable', {
            causeCode: error.causeCode ?? (error.status === undefined ? 'network' : `http/${error.status}`),
          })
      }
    }
    return new RemoteError(BOT_ERROR_CODES.upstreamUnavailable, 'Matter operation failed', { causeCode: 'unknown' })
  }

  /** Whether one Matter failure is safe to retry with the same request id. */
  private isRetryable(error: unknown): boolean {
    return error instanceof MatterClientError && error.retryable
  }

  private errorCodeOf(error: unknown): string {
    if (error instanceof MatterClientError) return error.code
    if (error instanceof RemoteError) return error.code
    return 'matter/unknown'
  }

  private errorSummaryOf(error: unknown): string {
    if (error instanceof MatterClientError) return truncateSummaryBytes(`${error.code}${error.status === undefined ? '' : ` http/${error.status}`}`, 240)
    if (error instanceof Error) return truncateSummaryBytes(error.message, 240)
    return 'matter/unknown'
  }

  // -------------------------------------------------------------------------
  // Intent persistence helpers (called inside the shared serial queue)
  // -------------------------------------------------------------------------

  private findIntentInDomain(
    domain: DshBotsDomain,
    query: { readonly requestId: string; readonly kind: MatterIntentKind; readonly activityId?: string },
  ): MatterIntentRecord | undefined {
    for (const [, row] of domain.table('matter_intents').entries()) {
      const record = row as unknown as MatterIntentRecord
      if (record.requestId === query.requestId && record.kind === query.kind
        && (query.activityId === undefined || record.activityId === query.activityId)) {
        return record
      }
    }
    return undefined
  }

  private async prepareIntentInDomain(
    domain: DshBotsDomain,
    input: {
      readonly kind: MatterIntentKind
      readonly activityId?: string
      readonly issueId?: string
      readonly requestId: string
      readonly baseRev?: number
      readonly askEventId?: string
      readonly payloadSummary?: string
    },
  ): Promise<{ readonly intent: MatterIntentRecord; readonly confirmed: boolean }> {
    const now = this.now()
    const existing = this.findIntentInDomain(domain, {
      requestId: input.requestId,
      kind: input.kind,
      ...(input.activityId === undefined ? {} : { activityId: input.activityId }),
    })
    if (existing !== undefined) {
      if (existing.state === 'confirmed') return { intent: existing, confirmed: true }
      const next: MatterIntentRecord = {
        ...existing,
        state: 'pending',
        attempts: existing.attempts + 1,
        ...(input.issueId === undefined ? {} : { issueId: input.issueId }),
        ...(input.baseRev === undefined ? {} : { baseRev: input.baseRev }),
        ...(input.askEventId === undefined ? {} : { askEventId: input.askEventId }),
        ...(input.payloadSummary === undefined ? {} : { payloadSummary: input.payloadSummary }),
        errorCode: undefined,
        errorSummary: undefined,
        updatedAt: now,
      }
      await domain.table('matter_intents').put(next.intentId, sanitizeIntent(next) as never)
      return { intent: next, confirmed: false }
    }
    const intent: MatterIntentRecord = {
      intentId: `mi_${randomUUID()}`,
      kind: input.kind,
      state: 'pending',
      attempts: 1,
      ...(input.activityId === undefined ? {} : { activityId: input.activityId }),
      ...(input.issueId === undefined ? {} : { issueId: input.issueId }),
      requestId: input.requestId,
      ...(input.baseRev === undefined ? {} : { baseRev: input.baseRev }),
      ...(input.askEventId === undefined ? {} : { askEventId: input.askEventId }),
      ...(input.payloadSummary === undefined ? {} : { payloadSummary: input.payloadSummary }),
      createdAt: now,
      updatedAt: now,
    }
    await domain.table('matter_intents').put(intent.intentId, sanitizeIntent(intent) as never)
    return { intent, confirmed: false }
  }

  private async updateIntentInDomain(
    domain: DshBotsDomain,
    intent: MatterIntentRecord,
    patch: Partial<Pick<MatterIntentRecord, 'state' | 'issueId' | 'commentId' | 'resultSummary' | 'errorCode' | 'errorSummary'>>,
  ): Promise<MatterIntentRecord> {
    const next: MatterIntentRecord = {
      ...intent,
      ...patch,
      updatedAt: this.now(),
    }
    await domain.table('matter_intents').put(next.intentId, sanitizeIntent(next) as never)
    return next
  }

  private async recordIntentOutcome(
    domain: DshBotsDomain,
    intent: MatterIntentRecord,
    error: unknown,
  ): Promise<MatterIntentRecord> {
    if (this.isRetryable(error)) {
      this.deps.metrics?.increment('matter_intents_retry')
      return await this.updateIntentInDomain(domain, intent, {
        state: 'pending',
        errorCode: this.errorCodeOf(error),
        errorSummary: this.errorSummaryOf(error),
      })
    }
    this.deps.metrics?.increment('matter_intents_failed')
    const isStale = error instanceof MatterClientError && error.code === 'matter/conflict'
    if (isStale) this.deps.metrics?.increment('matter_intents_stale')
    return await this.updateIntentInDomain(domain, intent, {
      state: isStale ? 'stale' : 'failed',
      errorCode: this.errorCodeOf(error),
      errorSummary: this.errorSummaryOf(error),
    })
  }

  private async enqueueWake(wake: WakeAfter): Promise<void> {
    if (this.deps.wake === undefined) return
    try {
      await this.deps.wake.enqueue(wake)
    } catch (error) {
      this.log('warn', 'wake-enqueue-failed', { activityId: wake.activityId, code: this.errorCodeOf(error) })
      throw error
    }
  }

  private async flushWakes(wakes: readonly WakeAfter[]): Promise<void> {
    for (const wake of wakes) await this.enqueueWake(wake)
  }

  private wakeItem(
    activity: ActivitySidecarRecord | undefined,
    input: {
      readonly activityId?: string
      readonly displayId?: string
      readonly kind: string
      readonly fact: string
      readonly requiredAction: string
      readonly idempotencyKey: string
    },
  ): WakeAfter['digestItem'] {
    return {
      ...(input.activityId === undefined ? {} : { activityId: input.activityId }),
      ...(input.displayId === undefined
        ? (activity === undefined ? {} : { displayId: displayIdOf(activity) })
        : { displayId: input.displayId }),
      kind: input.kind,
      fact: input.fact,
      requiredAction: input.requiredAction,
      idempotencyKey: input.idempotencyKey,
    }
  }

  // -------------------------------------------------------------------------
  // activity_promote / activity_adopt
  // -------------------------------------------------------------------------

  /** Bind an existing Activity to a newly created Matter issue. */
  async promote(input: PromoteActivityInput): Promise<ActivityDetailDto> {
    this.assertConfigured()
    const activityId = input.activityId
    if (typeof activityId !== 'string' || activityId.length === 0 || activityId.length > 200) invalid('activityId', 'invalid')
    if (typeof input.expectedRev !== 'number' || !Number.isInteger(input.expectedRev) || input.expectedRev < 0) invalid('expectedRev', 'invalid')
    const operation = async (): Promise<ActivityDetailDto> => {
      await this.deps.activity.ensureInitialized()
      return await this.deps.queue.run(async () => {
        const domain = await this.openDomain()
        const current = domain.table('activity_sidecar').get(activityId) as unknown as ActivitySidecarRecord | undefined
        if (current === undefined) {
          throw new RemoteError(BOT_ERROR_CODES.notFound, `activity "${activityId}" does not exist`, { activityId })
        }
        if (input.expectedRev !== current.rev) {
          throw new RemoteError(BOT_ERROR_CODES.conflict, 'Activity revision conflict', { rev: current.rev, entity: 'activity', activityId })
        }
        if (current.issueId !== undefined) {
          throw new RemoteError(BOT_ERROR_CODES.conflict, 'Activity is already bound to a Matter issue', {
            rev: current.rev,
            entity: 'activity',
            activityId,
            issueId: current.issueId,
            requestId: input.requestId,
          })
        }
        const matterRequestId = `activity:${activityId}:promote`
        const existingIntent = this.findIntentInDomain(domain, { requestId: matterRequestId, kind: 'promote', activityId })
        if (existingIntent?.state === 'confirmed' && existingIntent.issueId !== undefined) {
          // A previous attempt created the issue but did not persist the local binding.
          const client = await this.getClient().catch((error: unknown) => { throw this.mapMatterError(error, { activityId }) })
          let issue: MatterIssueView
          try {
            issue = await client.getIssue(existingIntent.issueId)
          } catch (error) {
            if (this.isRetryable(error)) {
              await this.updateIntentInDomain(domain, existingIntent, {
                state: 'pending',
                errorCode: this.errorCodeOf(error),
                errorSummary: this.errorSummaryOf(error),
              })
            }
            throw this.mapMatterError(error, { activityId, issueId: existingIntent.issueId, requestId: input.requestId })
          }
          return await this.bindPromotedInDomain(domain, current, existingIntent, issue, input.requestId, input.actor)
        }
        const { intent } = await this.prepareIntentInDomain(domain, {
          kind: 'promote',
          activityId,
          requestId: matterRequestId,
          payloadSummary: truncateSummaryBytes(`create issue title=${current.title} status=${current.status}`, 512),
        })
        const client = await this.getClient().catch(async (error: unknown) => {
          await this.recordIntentOutcome(domain, intent, error)
          throw this.mapMatterError(error, { activityId, requestId: input.requestId })
        })
        const md = renderPromoteMarkdown(current)
        let issue: MatterIssueView
        try {
          issue = await client.createIssue({
            requestId: matterRequestId,
            title: current.title,
            issueType: 'task',
            status: current.status,
            md,
          })
        } catch (error) {
          await this.recordIntentOutcome(domain, intent, error)
          this.log(this.isRetryable(error) ? 'warn' : 'info', 'promote-failed', {
            activityId, intentId: intent.intentId, code: this.errorCodeOf(error),
          })
          throw this.mapMatterError(error, { activityId, requestId: input.requestId })
        }
        return await this.bindPromotedInDomain(domain, current, intent, issue, input.requestId, input.actor)
      })
    }
    return await this.deps.activity.runIdempotent('tool:activity_promote', input.requestId, { activityId, expectedRev: input.expectedRev }, operation)
  }

  private async bindPromotedInDomain(
    domain: DshBotsDomain,
    current: ActivitySidecarRecord,
    intent: MatterIntentRecord,
    issue: MatterIssueView,
    toolRequestId: string,
    actor?: ActivityActor,
  ): Promise<ActivityDetailDto> {
    const now = this.now()
    // A terminal Activity may keep its old issueId for audit; only non-terminal bindings conflict.
    if (!isTerminal(current.status)) {
      for (const [, row] of domain.table('activity_sidecar').entries()) {
        const other = row as unknown as ActivitySidecarRecord
        if (other.activityId === current.activityId) continue
        if (other.issueId !== issue.id || other.matterSupersededAt !== undefined) continue
        if (!isTerminal(other.status)) {
          throw new RemoteError(BOT_ERROR_CODES.conflict, 'Matter issue is already bound to another active Activity', {
            rev: other.rev,
            entity: 'issue',
            issueId: issue.id,
            activityId: other.activityId,
            requestId: toolRequestId,
          })
        }
      }
    }
    for (const [, row] of domain.table('activity_sidecar').entries()) {
      const other = row as unknown as ActivitySidecarRecord
      if (other.activityId === current.activityId) continue
      if (other.issueId === issue.id && other.matterSupersededAt === undefined && isTerminal(other.status)) {
        await domain.table('activity_sidecar').put(other.activityId, { ...other, matterSupersededAt: now } as never)
      }
    }
    const nextRev = current.rev + 1
    const status = isStatus(issue.status) ? issue.status : current.status
    const next: ActivitySidecarRecord = {
      ...current,
      source: 'promote',
      status,
      issueId: issue.id,
      matterRev: issue.rev,
      statusConfirmedAt: now,
      matterStale: false,
      matterBindingState: 'active',
      matterSupersededAt: undefined,
      updatedAt: now,
      rev: nextRev,
    }
    await this.deps.activity.putSidecar(domain, next)
    await this.deps.activity.appendEvent(domain, {
      activityId: current.activityId,
      botId: current.botId,
      at: now,
      kind: 'activity/promoted',
      actor: actor ?? { kind: 'bot', id: current.botId },
      requestId: toolRequestId,
      baseRev: current.rev,
      rev: nextRev,
      summary: `promoted ${displayIdOf(current)} -> ${issue.id} (matter rev ${issue.rev})`,
      mail: 'none',
    })
    await this.updateIntentInDomain(domain, intent, {
      state: 'confirmed',
      issueId: issue.id,
      resultSummary: `issue ${issue.id} status=${status} rev=${issue.rev}`,
    })
    await this.deps.activity.touchRevision(domain, { scope: 'activity', botId: current.botId, activityId: current.activityId })
    this.log('info', 'promoted', { activityId: current.activityId, issueId: issue.id, intentId: intent.intentId })
    return this.deps.activity.buildDetail(domain, next)
  }

  /** Create an Activity bound to an existing Matter issue, without assigning a local `#n`. */
  async adopt(input: AdoptIssueInput): Promise<ActivityDetailDto> {
    this.assertConfigured()
    const issueId = input.issueId
    if (typeof issueId !== 'string' || issueId.trim().length === 0 || issueId.length > 200) invalid('issueId', 'invalid')
    const operation = async (): Promise<ActivityDetailDto> => {
      await this.deps.activity.ensureInitialized()
      return await this.deps.queue.run(async () => {
        const domain = await this.openDomain()
        for (const [, row] of domain.table('activity_sidecar').entries()) {
          const other = row as unknown as ActivitySidecarRecord
          if (other.issueId !== issueId || other.matterSupersededAt !== undefined) continue
          if (!isTerminal(other.status)) {
            throw new RemoteError(BOT_ERROR_CODES.conflict, 'Matter issue is already bound to an active Activity', {
              rev: other.rev,
              entity: 'issue',
              issueId,
              activityId: other.activityId,
              requestId: input.requestId,
            })
          }
        }
        const client = await this.getClient().catch((error: unknown) => {
          throw this.mapMatterError(error, { issueId, requestId: input.requestId })
        })
        let issue: MatterIssueView
        try {
          issue = await client.getIssue(issueId)
        } catch (error) {
          throw this.mapMatterError(error, { issueId, requestId: input.requestId })
        }
        if (!isStatus(issue.status)) {
          throw new RemoteError(BOT_ERROR_CODES.invalid, 'Matter issue has an unsupported status', { field: 'issueId', reason: 'matter-status' })
        }
        const now = this.now()
        for (const [, row] of domain.table('activity_sidecar').entries()) {
          const other = row as unknown as ActivitySidecarRecord
          if (other.issueId !== issue.id || other.matterSupersededAt !== undefined) continue
          if (!isTerminal(other.status)) {
            throw new RemoteError(BOT_ERROR_CODES.conflict, 'Matter issue is already bound to an active Activity', {
              rev: other.rev,
              entity: 'issue',
              issueId: issue.id,
              activityId: other.activityId,
              requestId: input.requestId,
            })
          }
        }
        for (const [, row] of domain.table('activity_sidecar').entries()) {
          const other = row as unknown as ActivitySidecarRecord
          if (other.issueId === issue.id && other.matterSupersededAt === undefined && isTerminal(other.status)) {
            await domain.table('activity_sidecar').put(other.activityId, { ...other, matterSupersededAt: now } as never)
          }
        }
        const activityId = `act_${randomUUID()}`
        const title = truncateSummaryBytes(issue.title.trim() || issue.id, 120)
        const record: ActivitySidecarRecord = {
          activityId,
          ownerSessionId: input.ownerSessionId,
          botId: input.botId,
          title,
          source: 'adopt',
          status: issue.status,
          issueId: issue.id,
          matterRev: issue.rev,
          statusConfirmedAt: now,
          matterStale: false,
          matterBindingState: 'active',
          blocker: null,
          createdAt: now,
          updatedAt: now,
          rev: 1,
        }
        await this.deps.activity.putSidecar(domain, record)
        await this.deps.activity.appendEvent(domain, {
          activityId,
          botId: input.botId,
          at: now,
          kind: 'activity/adopted',
          actor: input.actor ?? { kind: 'bot', id: input.botId },
          requestId: input.requestId,
          baseRev: 0,
          rev: 1,
          summary: `adopted ${issue.id} status=${issue.status} rev=${issue.rev}`,
          mail: 'none',
        })
        await this.deps.activity.touchRevision(domain, { scope: 'activity', botId: input.botId, activityId })
        this.log('info', 'adopted', { activityId, issueId: issue.id })
        return this.deps.activity.buildDetail(domain, record)
      })
    }
    return await this.deps.activity.runIdempotent('tool:activity_adopt', input.requestId, { issueId }, operation)
  }

  // -------------------------------------------------------------------------
  // Outward status writes and intents
  // -------------------------------------------------------------------------

  private async attemptStatusWriteInDomain(
    domain: DshBotsDomain,
    intent: MatterIntentRecord,
    input: { readonly issueId: string; readonly status: ActivityStatus; readonly baseRev: number; readonly requestId: string; readonly noDeliverableReason?: string },
    client: MatterClient,
  ): Promise<{ readonly ok: true; readonly issue: MatterIssueView } | { readonly ok: false; readonly error: unknown }> {
    try {
      const issue = await client.setStatus({
        issueId: input.issueId,
        status: input.status,
        baseRev: input.baseRev,
        requestId: input.requestId,
        ...(input.noDeliverableReason === undefined ? {} : { noDeliverableReason: input.noDeliverableReason }),
      })
      return { ok: true, issue }
    } catch (error) {
      if (error instanceof MatterClientError && error.code === 'matter/conflict') {
        // The write may have committed before a dropped response; re-read once and accept
        // only the exact target status as confirmation, never blindly overwrite.
        try {
          const fresh = await client.getIssue(input.issueId)
          if (fresh.status === input.status) return { ok: true, issue: fresh }
        } catch {
          // Fall through to stale below.
        }
      }
      return { ok: false, error }
    }
  }

  private async commitStatusSuccessInDomain(
    domain: DshBotsDomain,
    current: ActivitySidecarRecord,
    issue: MatterIssueView,
    input: {
      readonly targetStatus: ActivityStatus
      readonly nextBlocker: ActivityBlockerDto | null
      readonly intent: MatterIntentRecord
      readonly requestId: string
      readonly actor?: ActivityActor
      readonly settle?: { readonly outcome: 'done' | 'canceled' | 'duplicate'; readonly evidence?: string }
    },
  ): Promise<ActivityDetailDto> {
    const now = this.now()
    const nextRev = current.rev + 1
    const status = isStatus(issue.status) ? issue.status : input.targetStatus
    const next: ActivitySidecarRecord = {
      ...current,
      status,
      blocker: input.nextBlocker,
      matterRev: issue.rev,
      statusConfirmedAt: now,
      matterStale: false,
      matterBindingState: 'active',
      updatedAt: now,
      rev: nextRev,
    }
    await this.deps.activity.putSidecar(domain, next)
    const eventActor = input.actor ?? { kind: 'bot' as const, id: current.botId }
    if (input.settle !== undefined) {
      const evidence = input.settle.evidence
      await this.deps.activity.appendEvent(domain, {
        activityId: current.activityId,
        botId: current.botId,
        at: now,
        kind: 'activity/settled',
        actor: eventActor,
        requestId: input.requestId,
        baseRev: current.rev,
        rev: nextRev,
        summary: evidence === undefined || evidence.length === 0
          ? `settled ${input.settle.outcome} via Matter ${issue.id}`
          : `settled ${input.settle.outcome}: ${evidence}`,
        mail: input.actor !== undefined && input.actor.kind !== 'bot' ? 'owed' : 'none',
      })
    } else {
      if (status !== current.status) {
        await this.deps.activity.appendEvent(domain, {
          activityId: current.activityId,
          botId: current.botId,
          at: now,
          kind: 'activity/transition',
          actor: eventActor,
          requestId: input.requestId,
          baseRev: current.rev,
          rev: nextRev,
          summary: `status ${current.status} -> ${status}`,
          mail: 'none',
        })
      }
      if (!sameBlocker(current.blocker, input.nextBlocker)) {
        if (current.blocker !== null && input.nextBlocker === null) {
          await this.deps.activity.appendEvent(domain, {
            activityId: current.activityId,
            botId: current.botId,
            at: now,
            kind: 'activity/blocker-cleared',
            actor: eventActor,
            requestId: input.requestId,
            baseRev: current.rev,
            rev: nextRev,
            summary: `cleared ${current.blocker.kind} blocker`,
            mail: 'owed',
          })
        }
        if (input.nextBlocker !== null) {
          await this.deps.activity.appendEvent(domain, {
            ...(input.nextBlocker.kind === 'human' && input.nextBlocker.askEventId !== undefined ? { eventId: input.nextBlocker.askEventId } : {}),
            activityId: current.activityId,
            botId: current.botId,
            at: now,
            kind: 'activity/blocker-set',
            actor: eventActor,
            requestId: input.requestId,
            baseRev: current.rev,
            rev: nextRev,
            summary: input.nextBlocker.kind === 'human'
              ? `human blocker: ${input.nextBlocker.question ?? ''}`.trim()
              : `external blocker: ${input.nextBlocker.reason ?? ''}`.trim(),
            mail: input.nextBlocker.kind === 'human' ? 'owed' : 'none',
          })
        }
      }
    }
    await this.updateIntentInDomain(domain, input.intent, {
      state: 'confirmed',
      issueId: issue.id,
      resultSummary: `issue ${issue.id} status=${status} rev=${issue.rev}`,
    })
    await this.deps.activity.touchRevision(domain, { scope: 'activity', botId: current.botId, activityId: current.activityId })
    return this.deps.activity.buildDetail(domain, next)
  }

  private async markIntentStaleOutcome(
    domain: DshBotsDomain,
    current: ActivitySidecarRecord,
    intent: MatterIntentRecord,
    error: unknown,
    requestId: string,
    issueId: string,
  ): Promise<BoundOutcome> {
    const now = this.now()
    const nextRev = current.rev + 1
    const next: ActivitySidecarRecord = {
      ...current,
      matterStale: true,
      updatedAt: now,
      rev: nextRev,
    }
    await this.deps.activity.putSidecar(domain, next)
    const event = await this.deps.activity.appendEvent(domain, {
      activityId: current.activityId,
      botId: current.botId,
      at: now,
      kind: 'matter/status-observed',
      actor: { kind: 'external' },
      requestId,
      baseRev: current.rev,
      rev: nextRev,
      summary: truncateSummaryBytes(`Matter status write stale for ${issueId} (request ${requestId}); re-read and decide`, 1024),
      mail: 'none',
    })
    await this.updateIntentInDomain(domain, intent, {
      state: 'stale',
      issueId,
      errorCode: this.errorCodeOf(error),
      errorSummary: this.errorSummaryOf(error),
    })
    await this.deps.activity.touchRevision(domain, { scope: 'activity', botId: current.botId, activityId: current.activityId })
    this.deps.metrics?.increment('matter_intents_stale')
    this.log('info', 'status-stale', { activityId: current.activityId, issueId, intentId: intent.intentId, code: this.errorCodeOf(error) })
    const idempotencyKey = `matter:stale:${issueId}:${intent.intentId}`
    return {
      ok: false,
      error: new RemoteError(BOT_ERROR_CODES.conflict, 'Matter revision conflict; re-read the issue before deciding', {
        ...(error instanceof MatterClientError && error.currentRev !== undefined ? { rev: error.currentRev } : {}),
        entity: 'issue',
        issueId,
        activityId: current.activityId,
        requestId,
      }),
      wake: {
        botId: current.botId,
        activityId: current.activityId,
        kind: 'matter-event',
        idempotencyKey,
        sourceEventId: event.eventId,
        digestItem: this.wakeItem(current, {
          activityId: current.activityId,
          kind: 'matter-status-stale',
          fact: `Matter status write for ${issueId} conflicted (stale baseRev)`,
          requiredAction: 'Re-read the Matter issue, decide the next status from the authoritative state, and do not overwrite human changes.',
          idempotencyKey,
        }),
      },
    }
  }

  /** Bound main status/blocker transition with Matter authoritative status writes. */
  async transitionBound(input: BoundTransitionInput): Promise<ActivityDetailDto | undefined> {
    await this.deps.activity.ensureInitialized()
    const initial = await this.deps.activity.getSidecar(input.activityId)
    if (initial === undefined || initial.issueId === undefined) return undefined
    this.assertConfigured()
    const operation = async (): Promise<ActivityDetailDto> => {
      await this.deps.activity.ensureInitialized()
      const outcome = await this.deps.queue.run<BoundOutcome>(async () => {
        const domain = await this.openDomain()
        const current = domain.table('activity_sidecar').get(input.activityId) as unknown as ActivitySidecarRecord | undefined
        if (current === undefined) {
          throw new RemoteError(BOT_ERROR_CODES.notFound, `activity "${input.activityId}" does not exist`, { activityId: input.activityId })
        }
        if (current.issueId === undefined) {
          throw new RemoteError(BOT_ERROR_CODES.conflict, 'Activity is not bound to Matter', { entity: 'activity', activityId: input.activityId })
        }
        if (input.expectedRev !== current.rev) {
          throw new RemoteError(BOT_ERROR_CODES.conflict, 'Activity revision conflict', { rev: current.rev, entity: 'activity', activityId: input.activityId })
        }
        const now = this.now()
        const nextStatus = input.status ?? current.status
        let nextBlocker: ActivityBlockerDto | null = current.blocker
        if (input.blockerProvided) {
          if (input.blocker === null) nextBlocker = null
          else nextBlocker = buildBlockerInput(current.blocker, input.blocker, now)
        }
        const statusChanged = nextStatus !== current.status
        const blockerChanged = !sameBlocker(current.blocker, nextBlocker)
        if (!statusChanged && !blockerChanged) invalid('command', 'nothing-to-change')
        const execution = this.deps.activity.execution.resolve(current)
        if (!isLegalActivityCombination(nextStatus, nextBlocker === null ? null : nextBlocker.kind, execution)) {
          const reason = isTerminal(nextStatus)
            ? 'terminal-combination-illegal'
            : nextStatus === 'backlog'
              ? 'backlog-requires-no-blocker-or-execution'
              : 'blocker-requires-open-status'
          locked(reason)
        }
        const issueId = current.issueId
        const issue = current.matterRev === undefined ? undefined : current
        if (!statusChanged) {
          // Blocker-only changes stay local (no issue/status event); a human question is
          // projected as a Matter comment for answer flow.
          const askEventId = nextBlocker?.kind === 'human' && nextBlocker.askEventId === undefined
            ? `evt_${randomUUID()}`
            : nextBlocker?.kind === 'human' ? nextBlocker.askEventId : undefined
          if (nextBlocker?.kind === 'human' && askEventId !== undefined && nextBlocker.askEventId === undefined) {
            nextBlocker = { ...nextBlocker, askEventId }
          }
          const nextRev = current.rev + 1
          const next: ActivitySidecarRecord = {
            ...current,
            blocker: nextBlocker,
            updatedAt: now,
            rev: nextRev,
          }
          await this.deps.activity.putSidecar(domain, next)
          const eventActor = input.actor ?? { kind: 'bot' as const, id: current.botId }
          if (current.blocker !== null && nextBlocker === null) {
            await this.deps.activity.appendEvent(domain, {
              activityId: current.activityId,
              botId: current.botId,
              at: now,
              kind: 'activity/blocker-cleared',
              actor: eventActor,
              requestId: input.requestId,
              baseRev: current.rev,
              rev: nextRev,
              summary: `cleared ${current.blocker.kind} blocker`,
              mail: 'owed',
            })
          }
          if (nextBlocker !== null) {
            await this.deps.activity.appendEvent(domain, {
              ...(nextBlocker.kind === 'human' && askEventId !== undefined ? { eventId: askEventId } : {}),
              activityId: current.activityId,
              botId: current.botId,
              at: now,
              kind: 'activity/blocker-set',
              actor: eventActor,
              requestId: input.requestId,
              baseRev: current.rev,
              rev: nextRev,
              summary: nextBlocker.kind === 'human'
                ? `human blocker: ${nextBlocker.question ?? ''}`.trim()
                : `external blocker: ${nextBlocker.reason ?? ''}`.trim(),
              mail: nextBlocker.kind === 'human' ? 'owed' : 'none',
            })
          }
          await this.deps.activity.touchRevision(domain, { scope: 'activity', botId: current.botId, activityId: current.activityId })
          if (nextBlocker !== null && nextBlocker.kind === 'human' && blockerChanged && askEventId !== undefined) {
            const projection = await this.projectQuestionInDomain(domain, next, issueId, askEventId, nextBlocker.question ?? '', nextBlocker.options)
            if (!projection.ok) return projection.outcome
            await this.deps.activity.touchRevision(domain, { scope: 'activity', botId: current.botId, activityId: current.activityId })
            return { ok: true, detail: this.deps.activity.buildDetail(domain, projection.sidecar) }
          }
          return { ok: true, detail: this.deps.activity.buildDetail(domain, next) }
        }
        const client = await this.getClient().catch(async (error: unknown) => {
          throw this.mapMatterError(error, { activityId: current.activityId, issueId, requestId: input.requestId })
        })
        const baseRev = issue?.matterRev ?? (await client.getIssue(issueId))?.rev
        if (baseRev === undefined) {
          throw new RemoteError(BOT_ERROR_CODES.upstreamUnavailable, 'Matter issue revision is unavailable', { causeCode: 'matter/no-base-rev' })
        }
        const { intent, confirmed } = await this.prepareIntentInDomain(domain, {
          kind: 'set-status',
          activityId: current.activityId,
          issueId,
          requestId: input.requestId,
          baseRev,
          payloadSummary: truncateSummaryBytes(`status ${current.status}->${nextStatus} issue=${issueId}`, 256),
        })
        if (confirmed) {
          const resolved = await client.getIssue(issueId).catch((error: unknown) => {
            throw this.mapMatterError(error, { activityId: current.activityId, issueId, requestId: input.requestId })
          })
          if (resolved.status === current.status && resolved.rev === current.matterRev && sameBlocker(current.blocker, nextBlocker)) {
            return { ok: true, detail: this.deps.activity.buildDetail(domain, current) }
          }
          return { ok: true, detail: await this.commitStatusSuccessInDomain(domain, current, resolved, {
            targetStatus: nextStatus,
            nextBlocker,
            intent,
            requestId: input.requestId,
            ...(input.actor === undefined ? {} : { actor: input.actor }),
          }) }
        }
        const attempt = await this.attemptStatusWriteInDomain(domain, intent, {
          issueId,
          status: nextStatus,
          baseRev,
          requestId: input.requestId,
        }, client)
        if (!attempt.ok) {
          const error = attempt.error
          if (error instanceof MatterClientError && error.code === 'matter/conflict') {
            return await this.markIntentStaleOutcome(domain, current, intent, error, input.requestId, issueId)
          }
          await this.recordIntentOutcome(domain, intent, error)
          this.log(this.isRetryable(error) ? 'warn' : 'info', 'status-write-failed', {
            activityId: current.activityId, issueId, intentId: intent.intentId, code: this.errorCodeOf(error),
          })
          return { ok: false, error: this.mapMatterError(error, { activityId: current.activityId, issueId, requestId: input.requestId }) }
        }
        return { ok: true, detail: await this.commitStatusSuccessInDomain(domain, current, attempt.issue, {
          targetStatus: nextStatus,
          nextBlocker,
          intent,
          requestId: input.requestId,
          ...(input.actor === undefined ? {} : { actor: input.actor }),
        }) }
      })
      if (outcome.ok) return outcome.detail
      await this.flushWakes(outcome.wake === undefined ? [] : [outcome.wake])
      throw outcome.error
    }
    return input.explicitRequestId
      ? await this.deps.activity.runIdempotent('activity:transition', input.requestId, input.fingerprint, operation)
      : await operation()
  }

  /** Bound human question projection (`activity_ask`). */
  async askBound(input: BoundAskInput): Promise<ActivityDetailDto | undefined> {
    await this.deps.activity.ensureInitialized()
    const initial = await this.deps.activity.getSidecar(input.activityId)
    if (initial === undefined || initial.issueId === undefined) return undefined
    this.assertConfigured()
    const operation = async (): Promise<ActivityDetailDto> => {
      await this.deps.activity.ensureInitialized()
      const outcome = await this.deps.queue.run<BoundOutcome>(async () => {
        const domain = await this.openDomain()
        const current = domain.table('activity_sidecar').get(input.activityId) as unknown as ActivitySidecarRecord | undefined
        if (current === undefined) {
          throw new RemoteError(BOT_ERROR_CODES.notFound, `activity "${input.activityId}" does not exist`, { activityId: input.activityId })
        }
        if (current.issueId === undefined) {
          throw new RemoteError(BOT_ERROR_CODES.conflict, 'Activity is not bound to Matter', { entity: 'activity', activityId: input.activityId })
        }
        const now = this.now()
        let resumeEventId: string | undefined
        if (input.explicitRequestId && current.blocker?.kind === 'human' && current.blocker.askEventId !== undefined) {
          for (const [, row] of domain.table('activity_events').entries()) {
            const event = row as unknown as ActivityEventRecord
            if (event.activityId === current.activityId && event.kind === 'activity/blocker-set'
              && event.requestId === input.requestId && event.eventId === current.blocker.askEventId) {
              resumeEventId = event.eventId
              break
            }
          }
        }
        let sidecar = current
        let askEventId = resumeEventId
        if (resumeEventId === undefined) {
          if (input.expectedRev !== current.rev) {
            throw new RemoteError(BOT_ERROR_CODES.conflict, 'Activity revision conflict', { rev: current.rev, entity: 'activity', activityId: input.activityId })
          }
          if (!(BLOCKABLE_STATUSES as readonly string[]).includes(current.status)) locked('status-not-blockable')
          askEventId = `evt_${randomUUID()}`
          const blocker: ActivityBlockerDto = {
            kind: 'human',
            question: input.question,
            ...(input.options === undefined ? {} : { options: input.options }),
            askEventId,
            since: now,
          }
          if (!isLegalActivityCombination(current.status, blocker.kind, this.deps.activity.execution.resolve(current))) {
            locked('blocker-requires-open-status')
          }
          const nextRev = current.rev + 1
          sidecar = { ...current, blocker, updatedAt: now, rev: nextRev }
          await this.deps.activity.putSidecar(domain, sidecar)
          await this.deps.activity.appendEvent(domain, {
            eventId: askEventId,
            activityId: current.activityId,
            botId: current.botId,
            at: now,
            kind: 'activity/blocker-set',
            actor: input.actor ?? { kind: 'bot', id: current.botId },
            requestId: input.requestId,
            baseRev: current.rev,
            rev: nextRev,
            summary: `asked owner: ${input.question}`,
            mail: 'owed',
          })
          await this.deps.activity.touchRevision(domain, { scope: 'activity', botId: current.botId, activityId: current.activityId })
        }
        if (askEventId === undefined) {
          throw new RemoteError(BOT_ERROR_CODES.conflict, 'Activity has no pending question to project', { rev: current.rev, entity: 'activity', activityId: current.activityId })
        }
        const projection = await this.projectQuestionInDomain(domain, sidecar, current.issueId, askEventId, input.question, input.options)
        if (!projection.ok) return projection.outcome
        await this.deps.activity.touchRevision(domain, { scope: 'activity', botId: current.botId, activityId: current.activityId })
        return { ok: true, detail: this.deps.activity.buildDetail(domain, projection.sidecar) }
      })
      if (outcome.ok) return outcome.detail
      await this.flushWakes(outcome.wake === undefined ? [] : [outcome.wake])
      throw outcome.error
    }
    return input.explicitRequestId
      ? await this.deps.activity.runIdempotent('activity:ask', input.requestId, input.fingerprint, operation)
      : await operation()
  }

  private async projectQuestionInDomain(
    domain: DshBotsDomain,
    current: ActivitySidecarRecord,
    issueId: string,
    askEventId: string,
    question: string,
    options?: readonly string[],
  ): Promise<
    | { readonly ok: true; readonly sidecar: ActivitySidecarRecord; readonly comment: MatterCommentView }
    | { readonly ok: false; readonly outcome: BoundOutcome; readonly error: unknown }
  > {
    const requestId = `activity:${current.activityId}:ask:${askEventId}`
    const { intent, confirmed } = await this.prepareIntentInDomain(domain, {
      kind: 'comment',
      activityId: current.activityId,
      issueId,
      requestId,
      askEventId,
      payloadSummary: truncateSummaryBytes(`question comment issue=${issueId} ask=${askEventId}`, 256),
    })
    let comment: MatterCommentView | undefined
    if (confirmed && intent.commentId !== undefined) {
      comment = { id: intent.commentId, authorId: current.questionCommentAuthorId ?? '', md: '' }
    } else {
      try {
        const client = await this.getClient()
        comment = await client.createComment({ issueId, md: renderQuestionComment(current.activityId, askEventId, question, options), requestId })
      } catch (error) {
        const outcome: BoundOutcome = {
          ok: false,
          error: this.mapMatterError(error, { activityId: current.activityId, issueId, requestId }),
        }
        const updatedIntent = await this.recordIntentOutcome(domain, intent, error)
        this.log(this.isRetryable(error) ? 'warn' : 'info', 'ask-comment-failed', {
          activityId: current.activityId, issueId, intentId: updatedIntent.intentId, code: this.errorCodeOf(error),
        })
        return { ok: false, outcome, error }
      }
    }
    const next: ActivitySidecarRecord = {
      ...current,
      questionCommentId: comment.id,
      ...(comment.authorId.length > 0 ? { questionCommentAuthorId: comment.authorId } : {}),
    }
    await this.deps.activity.putSidecar(domain, next)
    await this.updateIntentInDomain(domain, intent, {
      state: 'confirmed',
      issueId,
      commentId: comment.id,
      resultSummary: `comment ${comment.id} requestId=${requestId}`,
    })
    return { ok: true, sidecar: next, comment }
  }

  /** Bound settle with Matter close gate and authoritative status. */
  async settleBound(input: BoundSettleInput): Promise<ActivityDetailDto | undefined> {
    await this.deps.activity.ensureInitialized()
    const initial = await this.deps.activity.getSidecar(input.activityId)
    if (initial === undefined || initial.issueId === undefined) return undefined
    this.assertConfigured()
    const operation = async (): Promise<ActivityDetailDto> => {
      await this.deps.activity.ensureInitialized()
      const outcome = await this.deps.queue.run<BoundOutcome>(async () => {
        const domain = await this.openDomain()
        const current = domain.table('activity_sidecar').get(input.activityId) as unknown as ActivitySidecarRecord | undefined
        if (current === undefined) {
          throw new RemoteError(BOT_ERROR_CODES.notFound, `activity "${input.activityId}" does not exist`, { activityId: input.activityId })
        }
        if (current.issueId === undefined) {
          throw new RemoteError(BOT_ERROR_CODES.conflict, 'Activity is not bound to Matter', { entity: 'activity', activityId: input.activityId })
        }
        if (input.expectedRev !== current.rev) {
          throw new RemoteError(BOT_ERROR_CODES.conflict, 'Activity revision conflict', { rev: current.rev, entity: 'activity', activityId: input.activityId })
        }
        if (current.blocker !== null) locked('blocker-not-cleared')
        const execution = this.deps.activity.execution.resolve(current)
        if (!isLegalActivityCombination(input.outcome, null, execution)) {
          locked(input.outcome === 'done'
            ? 'done-requires-none-or-done-execution'
            : 'terminal-requires-idle-execution')
        }
        const issueId = current.issueId
        const client = await this.getClient().catch((error: unknown) => {
          throw this.mapMatterError(error, { activityId: current.activityId, issueId, requestId: input.requestId })
        })
        let baseRev = current.matterRev
        let noDeliverableReason: string | undefined
        if (input.outcome === 'done') {
          let issue: MatterIssueView
          try {
            issue = await client.getIssue(issueId)
          } catch (error) {
            throw this.mapMatterError(error, { activityId: current.activityId, issueId, requestId: input.requestId })
          }
          if (baseRev === undefined) baseRev = issue.rev
          if (baseRev !== issue.rev) {
            if (issue.status === current.status) {
              // Non-status edits (for example linking a deliverable document) also bump Matter's
              // rev; when the authoritative status still matches, use the fresh rev rather than
              // falsely reporting a human status conflict.
              baseRev = issue.rev
            } else {
              // The authoritative status changed: mark stale and wake instead of overwriting.
              const intentProbe = this.findIntentInDomain(domain, { requestId: input.requestId, kind: 'set-status', activityId: current.activityId })
              const staleIntent = intentProbe ?? (await this.prepareIntentInDomain(domain, {
                kind: 'set-status',
                activityId: current.activityId,
                issueId,
                requestId: input.requestId,
                baseRev,
                payloadSummary: truncateSummaryBytes(`settle ${input.outcome} issue=${issueId}`, 256),
              })).intent
              return await this.markIntentStaleOutcome(domain, current, staleIntent, new MatterClientError('matter/conflict', 'Matter revision conflict', { currentRev: issue.rev }), input.requestId, issueId)
            }
          }
          const hasDeliverable = issue.links.some(link => link.role === 'deliverable')
          const existingReason = issue.noDeliverableReason
          if (!hasDeliverable && (existingReason === undefined || existingReason.trim().length === 0)) {
            if (input.evidence === undefined || input.evidence.length === 0) {
              throw new RemoteError(BOT_ERROR_CODES.locked, 'Matter completion gate requires a deliverable document link or noDeliverableReason', {
                reason: 'matter-deliverable-required',
              })
            }
            const trimmedEvidence = input.evidence.trim()
            if (/^(https?:\/\/\S+|matter:\/\/\S+|DOC-\d+)$/i.test(trimmedEvidence)) {
              throw new RemoteError(
                BOT_ERROR_CODES.locked,
                'Matter MCP does not expose linkDocument; link the deliverable document in Matter (UI or matterIssues/linkDocument) or pass a plain noDeliverableReason',
                { reason: 'matter-deliverable-link-required' },
              )
            }
            noDeliverableReason = trimmedEvidence
          }
        } else if (baseRev === undefined) {
          try {
            baseRev = (await client.getIssue(issueId)).rev
          } catch (error) {
            throw this.mapMatterError(error, { activityId: current.activityId, issueId, requestId: input.requestId })
          }
        }
        const { intent, confirmed } = await this.prepareIntentInDomain(domain, {
          kind: 'set-status',
          activityId: current.activityId,
          issueId,
          requestId: input.requestId,
          baseRev,
          payloadSummary: truncateSummaryBytes(`settle ${input.outcome} issue=${issueId}`, 256),
        })
        if (!confirmed) {
          const attempt = await this.attemptStatusWriteInDomain(domain, intent, {
            issueId,
            status: input.outcome,
            baseRev,
            requestId: input.requestId,
            ...(noDeliverableReason === undefined ? {} : { noDeliverableReason }),
          }, client)
          if (!attempt.ok) {
            const error = attempt.error
            if (error instanceof MatterClientError && error.code === 'matter/conflict') {
              return await this.markIntentStaleOutcome(domain, current, intent, error, input.requestId, issueId)
            }
            await this.recordIntentOutcome(domain, intent, error)
            this.log(this.isRetryable(error) ? 'warn' : 'info', 'settle-write-failed', {
              activityId: current.activityId, issueId, intentId: intent.intentId, code: this.errorCodeOf(error),
            })
            return { ok: false, error: this.mapMatterError(error, { activityId: current.activityId, issueId, requestId: input.requestId }) }
          }
          return { ok: true, detail: await this.commitStatusSuccessInDomain(domain, current, attempt.issue, {
            targetStatus: input.outcome,
            nextBlocker: null,
            intent,
            requestId: input.requestId,
            ...(input.actor === undefined ? {} : { actor: input.actor }),
            settle: { outcome: input.outcome, ...(input.evidence === undefined ? {} : { evidence: input.evidence }) },
          }) }
        }
        const resolved = await client.getIssue(issueId).catch((error: unknown) => {
          throw this.mapMatterError(error, { activityId: current.activityId, issueId, requestId: input.requestId })
        })
        if (resolved.status === current.status && current.blocker === null && resolved.rev === current.matterRev) {
          return { ok: true, detail: this.deps.activity.buildDetail(domain, current) }
        }
        return { ok: true, detail: await this.commitStatusSuccessInDomain(domain, current, resolved, {
          targetStatus: input.outcome,
          nextBlocker: null,
          intent,
          requestId: input.requestId,
          ...(input.actor === undefined ? {} : { actor: input.actor }),
          settle: { outcome: input.outcome, ...(input.evidence === undefined ? {} : { evidence: input.evidence }) },
        }) }
      })
      if (outcome.ok) return outcome.detail
      await this.flushWakes(outcome.wake === undefined ? [] : [outcome.wake])
      throw outcome.error
    }
    return input.explicitRequestId
      ? await this.deps.activity.runIdempotent('activity:settle', input.requestId, input.fingerprint, operation)
      : await operation()
  }

  // -------------------------------------------------------------------------
  // Event replay handlers
  // -------------------------------------------------------------------------

  /** Mark every active bound Activity's projection stale flag. */
  async markBindingsStale(stale: boolean): Promise<void> {
    await this.deps.activity.ensureInitialized()
    await this.deps.queue.run(async () => {
      const domain = await this.openDomain()
      let changed = false
      let botId: string | undefined
      for (const [, row] of domain.table('activity_sidecar').entries()) {
        const record = row as unknown as ActivitySidecarRecord
        if (record.issueId === undefined || record.matterSupersededAt !== undefined) continue
        if ((record.matterStale === true) === stale) continue
        await domain.table('activity_sidecar').put(record.activityId, { ...record, matterStale: stale } as never)
        changed = true
        botId ??= record.botId
      }
      if (changed) await this.deps.activity.touchRevision(domain, { scope: 'activity', ...(botId === undefined ? {} : { botId }) })
    })
  }

  /** Retry a pending comment intent for one existing question projection. */
  async retryPendingIntents(): Promise<{ readonly retried: number; readonly confirmed: number; readonly failed: number }> {
    await this.deps.activity.ensureInitialized()
    let retried = 0
    let confirmed = 0
    let failed = 0
    await this.deps.queue.run(async () => {
      const domain = await this.openDomain()
      for (const [, row] of domain.table('matter_intents').entries()) {
        const intent = row as unknown as MatterIntentRecord
        if (intent.kind !== 'comment' || intent.state !== 'pending' || intent.activityId === undefined
          || intent.issueId === undefined || intent.askEventId === undefined || intent.requestId === undefined) continue
        const current = domain.table('activity_sidecar').get(intent.activityId) as unknown as ActivitySidecarRecord | undefined
        if (current === undefined || current.issueId !== intent.issueId) continue
        if (current.blocker?.kind !== 'human' || current.blocker.askEventId !== intent.askEventId) continue
        if (current.questionCommentId !== undefined) {
          await this.updateIntentInDomain(domain, intent, {
            state: 'confirmed',
            commentId: current.questionCommentId,
            resultSummary: `comment ${current.questionCommentId} restored from sidecar`,
          })
          confirmed += 1
          continue
        }
        retried += 1
        const attempted: MatterIntentRecord = {
          ...intent,
          state: 'pending',
          attempts: intent.attempts + 1,
          updatedAt: this.now(),
        }
        await domain.table('matter_intents').put(attempted.intentId, sanitizeIntent(attempted) as never)
        try {
          const client = await this.getClient()
          const comment = await client.createComment({
            issueId: intent.issueId,
            md: renderQuestionComment(current.activityId, intent.askEventId, current.blocker.question ?? '', current.blocker.options),
            requestId: intent.requestId,
          })
          await this.deps.activity.putSidecar(domain, {
            ...current,
            questionCommentId: comment.id,
            ...(comment.authorId.length > 0 ? { questionCommentAuthorId: comment.authorId } : {}),
          } as never)
          await this.updateIntentInDomain(domain, attempted, {
            state: 'confirmed',
            commentId: comment.id,
            resultSummary: `comment ${comment.id} requestId=${intent.requestId}`,
          })
          await this.deps.activity.touchRevision(domain, { scope: 'activity', botId: current.botId, activityId: current.activityId })
          confirmed += 1
        } catch (error) {
          const updated = await this.recordIntentOutcome(domain, attempted, error)
          this.log('warn', 'intent-retry-failed', { activityId: current.activityId, issueId: intent.issueId, intentId: updated.intentId, code: this.errorCodeOf(error) })
          if (updated.state === 'failed') failed += 1
          // Stop the scan on a transport failure so the next tick retries in order.
          if (this.isRetryable(error)) break
        }
      }
    })
    return { retried, confirmed, failed }
  }

  /** Handle one filtered Matter event frame; unrelated events return immediately. */
  async processFrame(client: MatterClient, frame: MatterEventFrame): Promise<void> {
    switch (frame.type) {
      case 'issue/status':
        await this.handleIssueStatus(client, frame)
        return
      case 'issue/trashed':
        await this.handleIssueTrashed(frame)
        return
      case 'issue/restored':
        await this.handleIssueRestored(client, frame)
        return
      case 'comment/created':
        await this.handleCommentCreated(client, frame)
        return
      default:
        if (frame.type.startsWith('channel/') && this.deps.onChannelEvent !== undefined) {
          await this.deps.onChannelEvent(frame)
        }
        return
    }
  }

  private async handleIssueStatus(client: MatterClient, frame: MatterEventFrame): Promise<void> {
    if (frame.entityKind !== 'issue' || frame.entityId.length === 0) return
    await this.deps.activity.ensureInitialized()
    const issue = await (async (): Promise<MatterIssueView | undefined> => {
      try {
        return await client.getIssue(frame.entityId)
      } catch (error) {
        if (error instanceof MatterClientError && error.code === 'matter/not-found') return undefined
        throw error
      }
    })()
    if (issue === undefined) {
      await this.handleIssueTrashed(frame)
      return
    }
    const now = this.now()
    const wakes: WakeAfter[] = []
    await this.deps.queue.run(async () => {
      const domain = await this.openDomain()
      const targets = boundSidecarsForIssue(domain, frame.entityId)
      for (const current of targets) {
        const execution = this.deps.activity.execution.resolve(current)
        const reasons: string[] = []
        if (isTerminalStatus(issue.status) && execution !== null) {
          const dangling = issue.status === 'done'
            ? execution.rollup !== 'done'
            : ['active', 'paused', 'blocked'].includes(execution.rollup)
          if (dangling) reasons.push('execution-unsettled')
        }
        if (isTerminalStatus(issue.status) && current.blocker !== null) reasons.push('blocker-unsettled')
        const changed = current.status !== issue.status || current.matterRev !== issue.rev || current.matterStale === true || current.matterBindingState === 'trashed'
        let previouslyObservedHuman = false
        if (!changed && reasons.length === 0) {
          for (const [, row] of domain.table('activity_events').entries()) {
            const event = row as unknown as ActivityEventRecord
            if (event.activityId === current.activityId && event.kind === 'matter/status-observed'
              && event.requestId === `issue:${issue.id}:rev:${issue.rev}` && event.actor.kind === 'external') {
              previouslyObservedHuman = true
              break
            }
          }
          if (!previouslyObservedHuman) continue
        }
        let next = current
        let observedEvent: ActivityEventRecord | undefined
        if (changed) {
          const nextRev = current.rev + 1
          next = {
            ...current,
            status: isStatus(issue.status) ? issue.status : current.status,
            matterRev: issue.rev,
            statusConfirmedAt: now,
            matterStale: false,
            matterBindingState: 'active',
            updatedAt: now,
            rev: nextRev,
          }
          await this.deps.activity.putSidecar(domain, next)
          const labels = reasons.map(reason => reason === 'execution-unsettled' ? 'execution-unsettled(执行未收尾)' : 'blocker-unsettled(有 blocker 未清)')
          const summary = labels.length === 0
            ? `observed issue ${issue.id} status=${issue.status} rev=${issue.rev}`
            : `observed issue ${issue.id} status=${issue.status} rev=${issue.rev}; ${labels.join('; ')}`
          observedEvent = await this.deps.activity.appendEvent(domain, {
            activityId: current.activityId,
            botId: current.botId,
            at: now,
            kind: 'matter/status-observed',
            actor: frame.actorId === undefined ? { kind: 'external' } : { kind: 'external', id: frame.actorId },
            requestId: `issue:${issue.id}:rev:${issue.rev}`,
            baseRev: current.rev,
            rev: nextRev,
            summary,
            mail: 'none',
          })
          await this.deps.activity.touchRevision(domain, { scope: 'activity', botId: current.botId, activityId: current.activityId })
        }
        const humanStatusChanged = changed && current.status !== issue.status
          || (!changed && previouslyObservedHuman)
        if (reasons.length > 0 || humanStatusChanged) {
          const idempotencyKey = `issue:${issue.id}:rev:${issue.rev}`
          const annotations = reasons.map(reason => reason === 'execution-unsettled' ? '执行未收尾' : '有 blocker 未清')
          const fact = annotations.length === 0
            ? `Matter issue ${issue.id} status changed to ${issue.status} (rev ${issue.rev})`
            : `Matter issue ${issue.id} is ${issue.status} (rev ${issue.rev}); ${annotations.join('; ')}`
          wakes.push({
            botId: current.botId,
            activityId: current.activityId,
            kind: 'matter-event',
            idempotencyKey,
            ...(observedEvent === undefined ? {} : { sourceEventId: observedEvent.eventId }),
            digestItem: this.wakeItem(next, {
              activityId: current.activityId,
              kind: reasons.length > 0 ? 'matter-status-inconsistent' : 'matter-status-observed',
              fact,
              requiredAction: reasons.length > 0
                ? `Human main status is authoritative; do not change it back. Stop workers, wind down the execution plan or clear the blocker (${annotations.join(' / ')}), then settle.`
                : 'A human changed the main status in Matter. Read the Activity and continue from the authoritative state.',
              idempotencyKey,
            }),
          })
        }
      }
    })
    await this.flushWakes(wakes)
    this.deps.metrics?.increment('matter_events_processed')
  }

  private async handleIssueTrashed(frame: MatterEventFrame): Promise<void> {
    if (frame.entityKind !== 'issue' || frame.entityId.length === 0) return
    await this.deps.activity.ensureInitialized()
    const now = this.now()
    await this.deps.queue.run(async () => {
      const domain = await this.openDomain()
      for (const current of boundSidecarsForIssue(domain, frame.entityId)) {
        if (current.matterBindingState === 'trashed') continue
        const nextRev = current.rev + 1
        const next: ActivitySidecarRecord = {
          ...current,
          matterBindingState: 'trashed',
          updatedAt: now,
          rev: nextRev,
        }
        await this.deps.activity.putSidecar(domain, next)
        await this.deps.activity.appendEvent(domain, {
          activityId: current.activityId,
          botId: current.botId,
          at: now,
          kind: 'activity/note',
          actor: { kind: 'external' },
          requestId: `issue:${frame.entityId}:trashed`,
          baseRev: current.rev,
          rev: nextRev,
          summary: `Matter issue ${frame.entityId} is trashed; binding marked invalid (not unbound)`,
          mail: 'none',
        })
        await this.deps.activity.touchRevision(domain, { scope: 'activity', botId: current.botId, activityId: current.activityId })
      }
    })
    this.log('info', 'issue-trashed', { issueId: frame.entityId })
  }

  private async handleIssueRestored(client: MatterClient, frame: MatterEventFrame): Promise<void> {
    if (frame.entityKind !== 'issue' || frame.entityId.length === 0) return
    await this.deps.activity.ensureInitialized()
    let issue: MatterIssueView | undefined
    try {
      issue = await client.getIssue(frame.entityId)
    } catch (error) {
      if (!(error instanceof MatterClientError && error.code === 'matter/not-found')) throw error
    }
    const now = this.now()
    await this.deps.queue.run(async () => {
      const domain = await this.openDomain()
      for (const current of boundSidecarsForIssue(domain, frame.entityId)) {
        const changed = current.matterBindingState === 'trashed' || issue === undefined || issue.rev !== current.matterRev || issue.status !== current.status
        if (!changed) continue
        const nextRev = current.rev + 1
        const next: ActivitySidecarRecord = {
          ...current,
          matterBindingState: 'active',
          matterStale: false,
          ...(issue === undefined ? {} : {
            status: isStatus(issue.status) ? issue.status : current.status,
            matterRev: issue.rev,
            statusConfirmedAt: now,
          }),
          updatedAt: now,
          rev: nextRev,
        }
        await this.deps.activity.putSidecar(domain, next)
        await this.deps.activity.appendEvent(domain, {
          activityId: current.activityId,
          botId: current.botId,
          at: now,
          kind: 'activity/note',
          actor: { kind: 'external' },
          requestId: `issue:${frame.entityId}:restored`,
          baseRev: current.rev,
          rev: nextRev,
          summary: issue === undefined
            ? `Matter issue ${frame.entityId} restored; binding active again`
            : `Matter issue ${frame.entityId} restored; binding active again (status=${issue.status} rev=${issue.rev})`,
          mail: 'none',
        })
        await this.deps.activity.touchRevision(domain, { scope: 'activity', botId: current.botId, activityId: current.activityId })
      }
    })
    this.log('info', 'issue-restored', { issueId: frame.entityId })
  }

  private async handleCommentCreated(client: MatterClient, frame: MatterEventFrame): Promise<void> {
    if (frame.entityKind !== 'issue' || frame.entityId.length === 0) return
    const commentId = extractCommentId(frame)
    if (commentId === undefined) return
    await this.deps.activity.ensureInitialized()
    const issueId = frame.entityId
    const initial = await this.deps.activity.openDomainForWrite()
    let candidate: ActivitySidecarRecord | undefined
    for (const current of boundSidecarsForIssue(initial, issueId)) {
      if (current.blocker?.kind !== 'human') continue
      if (current.questionCommentId === undefined) continue
      if (current.questionCommentId === commentId) continue
      candidate = current
      break
    }
    if (candidate === undefined) {
      // Replay after a previous clear may still owe the wake; enqueue is idempotent.
      await this.replayClearedCommentWake(initial, issueId, commentId)
      return
    }
    let comments: readonly MatterCommentView[]
    try {
      comments = await client.listComments({ issueId })
    } catch (error) {
      throw error
    }
    const comment = comments.find(item => item.id === commentId)
    if (comment === undefined) return
    if (comment.id === candidate.questionCommentId) return
    if (candidate.questionCommentAuthorId !== undefined && comment.authorId === candidate.questionCommentAuthorId) return
    const blocker = candidate.blocker
    if (blocker === null || blocker.kind !== 'human' || candidate.questionCommentId === undefined) return
    const questionCommentId = candidate.questionCommentId
    const isThreadReply = comment.parentId === questionCommentId
    const isTopLevelAnswer = comment.parentId === undefined
      && (comment.createdAt === undefined || comment.createdAt >= blocker.since)
    if (!isThreadReply && !isTopLevelAnswer) return
    const excerpt = truncateSummaryBytes(comment.md.replace(/\s+/g, ' ').trim(), 1024)
    const now = this.now()
    const wakes: WakeAfter[] = []
    await this.deps.queue.run(async () => {
      const domain = await this.openDomain()
      const current = domain.table('activity_sidecar').get(candidate.activityId) as unknown as ActivitySidecarRecord | undefined
      if (current === undefined || current.issueId !== issueId) return
      if (current.blocker === null || current.blocker.kind !== 'human') return
      if (current.questionCommentId !== questionCommentId) return
      const nextRev = current.rev + 1
      const next: ActivitySidecarRecord = {
        ...current,
        blocker: null,
        updatedAt: now,
        rev: nextRev,
      }
      await this.deps.activity.putSidecar(domain, next)
      const event = await this.deps.activity.appendEvent(domain, {
        activityId: current.activityId,
        botId: current.botId,
        at: now,
        kind: 'activity/blocker-cleared',
        actor: { kind: 'external', id: comment.authorId },
        requestId: `comment:${commentId}`,
        baseRev: current.rev,
        rev: nextRev,
        summary: truncateSummaryBytes(`cleared human blocker by Matter comment ${commentId}: ${excerpt}`, 4096),
        mail: 'none',
      })
      await this.deps.activity.touchRevision(domain, { scope: 'activity', botId: current.botId, activityId: current.activityId })
      const idempotencyKey = `comment:${commentId}`
      wakes.push({
        botId: current.botId,
        activityId: current.activityId,
        kind: 'question-answered',
        idempotencyKey,
        sourceEventId: event.eventId,
        digestItem: this.wakeItem(next, {
          activityId: current.activityId,
          kind: 'matter-comment-answer',
          fact: `Matter comment ${commentId} on ${issueId}: ${excerpt}`,
          requiredAction: 'The blocker was answered in Matter and cleared locally. Read the Activity and continue.',
          idempotencyKey,
        }),
      })
    })
    await this.flushWakes(wakes)
    this.deps.metrics?.increment('matter_comments_answered')
    this.log('info', 'comment-answer', { activityId: candidate.activityId, issueId, commentId })
  }

  private async replayClearedCommentWake(domain: DshBotsDomain, issueId: string, commentId: string): Promise<void> {
    for (const [, row] of domain.table('activity_events').entries()) {
      const event = row as unknown as ActivityEventRecord
      if (event.kind !== 'activity/blocker-cleared' || event.requestId !== `comment:${commentId}`) continue
      if (event.activityId === undefined) continue
      const activity = domain.table('activity_sidecar').get(event.activityId) as unknown as ActivitySidecarRecord | undefined
      if (activity?.issueId !== issueId) continue
      const idempotencyKey = `comment:${commentId}`
      await this.enqueueWake({
        botId: activity.botId,
        activityId: activity.activityId,
        kind: 'question-answered',
        idempotencyKey,
        sourceEventId: event.eventId,
        digestItem: this.wakeItem(activity, {
          activityId: activity.activityId,
          kind: 'matter-comment-answer',
          fact: `Matter comment ${commentId} on ${issueId} cleared the blocker`,
          requiredAction: 'The blocker was answered in Matter and cleared locally. Read the Activity and continue.',
          idempotencyKey,
        }),
      })
      return
    }
  }

  /** Full reread of all bound issues; clears stale after success. */
  async reconcileBoundIssues(client: MatterClient): Promise<void> {
    await this.deps.activity.ensureInitialized()
    const domain = await this.openDomain()
    const bound: ActivitySidecarRecord[] = []
    for (const [, row] of domain.table('activity_sidecar').entries()) {
      const record = row as unknown as ActivitySidecarRecord
      if (record.issueId === undefined || record.matterSupersededAt !== undefined) continue
      bound.push(record)
    }
    const results = new Map<string, MatterIssueView | 'trashed'>()
    let failed = false
    for (const record of bound) {
      const issueId = record.issueId as string
      if (results.has(issueId)) continue
      try {
        results.set(issueId, await client.getIssue(issueId))
      } catch (error) {
        if (error instanceof MatterClientError && error.code === 'matter/not-found') {
          results.set(issueId, 'trashed')
          continue
        }
        failed = true
        this.log('warn', 'reconcile-failed', { issueId, activityId: record.activityId, code: this.errorCodeOf(error) })
        break
      }
    }
    if (failed) {
      await this.markBindingsStale(true)
      throw new MatterClientError('matter/unavailable', 'Matter full reread failed', { retryable: true })
    }
    if (bound.length === 0) {
      await this.markBindingsStale(false)
      return
    }
    const now = this.now()
    const wakes: WakeAfter[] = []
    await this.deps.queue.run(async () => {
      const open = await this.openDomain()
      let touched = false
      for (const row of bound) {
        const current = open.table('activity_sidecar').get(row.activityId) as unknown as ActivitySidecarRecord | undefined
        if (current === undefined || current.issueId === undefined) continue
        const result = results.get(current.issueId)
        if (result === undefined) continue
        if (result === 'trashed') {
          if (current.matterBindingState !== 'trashed' || current.matterStale === true) {
            await open.table('activity_sidecar').put(current.activityId, {
              ...current,
              matterBindingState: 'trashed',
              matterStale: false,
            } as never)
            touched = true
          }
          continue
        }
        const execution = this.deps.activity.execution.resolve(current)
        const reasons: string[] = []
        if (isTerminalStatus(result.status) && execution !== null) {
          const dangling = result.status === 'done'
            ? execution.rollup !== 'done'
            : ['active', 'paused', 'blocked'].includes(execution.rollup)
          if (dangling) reasons.push('execution-unsettled')
        }
        if (isTerminalStatus(result.status) && current.blocker !== null) reasons.push('blocker-unsettled')
        const changed = current.status !== result.status || current.matterRev !== result.rev
          || current.matterBindingState === 'trashed'
        if (!changed) {
          if (current.matterStale === true) {
            await open.table('activity_sidecar').put(current.activityId, { ...current, matterStale: false } as never)
            touched = true
          }
          if (reasons.length > 0) {
            const idempotencyKey = `issue:${result.id}:rev:${result.rev}`
            const annotations = reasons.map(reason => reason === 'execution-unsettled' ? '执行未收尾' : '有 blocker 未清')
            wakes.push({
              botId: current.botId,
              activityId: current.activityId,
              kind: 'matter-event',
              idempotencyKey,
              digestItem: this.wakeItem(current, {
                activityId: current.activityId,
                kind: 'matter-status-inconsistent',
                fact: `Matter issue ${result.id} is ${result.status} (rev ${result.rev}); ${annotations.join('; ')}`,
                requiredAction: `Human main status is authoritative; do not change it back. Resolve (${annotations.join(' / ')}) and settle.`,
                idempotencyKey,
              }),
            })
          }
          continue
        }
        const nextRev = current.rev + 1
        const next: ActivitySidecarRecord = {
          ...current,
          status: isStatus(result.status) ? result.status : current.status,
          matterRev: result.rev,
          statusConfirmedAt: now,
          matterStale: false,
          matterBindingState: 'active',
          updatedAt: now,
          rev: nextRev,
        }
        await this.deps.activity.putSidecar(open, next)
        const labels = reasons.map(reason => reason === 'execution-unsettled' ? 'execution-unsettled(执行未收尾)' : 'blocker-unsettled(有 blocker 未清)')
        const event = await this.deps.activity.appendEvent(open, {
          activityId: current.activityId,
          botId: current.botId,
          at: now,
          kind: 'matter/status-observed',
          actor: { kind: 'system' },
          requestId: `issue:${result.id}:rev:${result.rev}`,
          baseRev: current.rev,
          rev: nextRev,
          summary: labels.length === 0
            ? `reconciled issue ${result.id} status=${result.status} rev=${result.rev}`
            : `reconciled issue ${result.id} status=${result.status} rev=${result.rev}; ${labels.join('; ')}`,
          mail: 'none',
        })
        touched = true
        const humanChanged = current.status !== result.status
        if (reasons.length > 0 || humanChanged) {
          const idempotencyKey = `issue:${result.id}:rev:${result.rev}`
          const annotations = reasons.map(reason => reason === 'execution-unsettled' ? '执行未收尾' : '有 blocker 未清')
          wakes.push({
            botId: current.botId,
            activityId: current.activityId,
            kind: 'matter-event',
            idempotencyKey,
            sourceEventId: event.eventId,
            digestItem: this.wakeItem(next, {
              activityId: current.activityId,
              kind: reasons.length > 0 ? 'matter-status-inconsistent' : 'matter-status-observed',
              fact: annotations.length === 0
                ? `Matter issue ${result.id} status changed to ${result.status} (rev ${result.rev})`
                : `Matter issue ${result.id} is ${result.status} (rev ${result.rev}); ${annotations.join('; ')}`,
              requiredAction: reasons.length > 0
                ? 'Human main status is authoritative; do not change it back. Stop workers, wind down the plan or clear the blocker, then settle.'
                : 'A human changed the main status in Matter. Read the Activity and continue from the authoritative state.',
              idempotencyKey,
            }),
          })
        }
      }
      if (touched) {
        const first = bound[0]
        await this.deps.activity.touchRevision(open, {
          scope: 'activity',
          ...(first === undefined ? {} : { botId: first.botId, activityId: first.activityId }),
        })
      }
    })
    await this.flushWakes(wakes)
    this.deps.metrics?.increment('matter_events_processed')
  }

  /** Reset handler for an SSE `reset` frame or poll reset: full reread + cache rebuild. */
  async resetProjection(client: MatterClient): Promise<void> {
    await this.markBindingsStale(true)
    await this.retryPendingIntents()
    await this.reconcileBoundIssues(client)
  }

  /** Recovery after a transport outage: full reread clears stale flags. */
  async recoverBindings(client: MatterClient): Promise<void> {
    await this.reconcileBoundIssues(client)
  }
}

function sanitizeIntent(intent: MatterIntentRecord): Record<string, unknown> {
  const out: Record<string, unknown> = {
    intentId: intent.intentId,
    kind: intent.kind,
    state: intent.state,
    attempts: intent.attempts,
    createdAt: intent.createdAt,
    updatedAt: intent.updatedAt,
  }
  for (const key of ['activityId', 'issueId', 'requestId', 'baseRev', 'askEventId', 'commentId', 'payloadSummary', 'resultSummary', 'errorCode', 'errorSummary'] as const) {
    const value = intent[key]
    if (value !== undefined) out[key] = typeof value === 'string' && (key === 'payloadSummary' || key === 'resultSummary' || key === 'errorSummary')
      ? truncateSummaryBytes(value, 1024)
      : value
  }
  return out
}

function isStatus(value: string): value is ActivityStatus {
  return ['backlog', 'todo', 'in_progress', 'in_review', 'done', 'canceled', 'duplicate'].includes(value)
}

function isTerminalStatus(value: string): boolean {
  return value === 'done' || value === 'canceled' || value === 'duplicate'
}

function boundSidecarsForIssue(domain: DshBotsDomain, issueId: string): ActivitySidecarRecord[] {
  const rows: ActivitySidecarRecord[] = []
  for (const [, row] of domain.table('activity_sidecar').entries()) {
    const record = row as unknown as ActivitySidecarRecord
    if (record.issueId !== issueId || record.matterSupersededAt !== undefined) continue
    rows.push(record)
  }
  rows.sort((left, right) => left.createdAt - right.createdAt || left.activityId.localeCompare(right.activityId))
  return rows
}

function extractCommentId(frame: MatterEventFrame): string | undefined {
  const fields = frame.fields
  if (fields !== undefined) {
    const entry = fields['commentId']
    if (entry !== undefined && typeof entry.to === 'string' && entry.to.length > 0) return entry.to
    if (entry !== undefined && typeof entry.from === 'string' && entry.from.length > 0) return entry.from
  }
  return undefined
}

function renderQuestionComment(activityId: string, askEventId: string, question: string, options?: readonly string[]): string {
  const lines = [
    '### Matter Bot question',
    '',
    question.trim(),
  ]
  if (options !== undefined && options.length > 0) {
    lines.push('', 'Options:')
    for (const option of options) lines.push(`- ${option}`)
  }
  lines.push('', `Reply in this thread to answer. Activity: \`${activityId}\` · ask: \`${askEventId}\``)
  return truncateSummaryBytes(lines.join('\n'), 8192)
}

function renderPromoteMarkdown(activity: ActivitySidecarRecord): string {
  const lines = [
    '## Traceability',
    '',
    `- Activity: \`${activity.activityId}\``,
    `- Local id: ${displayIdOf(activity)}`,
    `- Main status: ${activity.status}`,
  ]
  if (activity.blocker !== null) {
    lines.push(`- Blocker: ${activity.blocker.kind}`)
    if (activity.blocker.question !== undefined) lines.push(`  - Question: ${truncateSummaryBytes(activity.blocker.question, 512)}`)
    if (activity.blocker.reason !== undefined) lines.push(`  - Reason: ${truncateSummaryBytes(activity.blocker.reason, 512)}`)
  }
  if (activity.description !== undefined && activity.description.length > 0) {
    lines.push('', '## Description', '', truncateSummaryBytes(activity.description, 2048))
  }
  return truncateSummaryBytes(lines.join('\n'), 4096)
}
