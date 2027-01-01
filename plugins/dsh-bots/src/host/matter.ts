/**
 * BotMatter: Matter client provider, issue-centric intent log, and the event
 * loop sink for the Bots Host.
 *
 * R3 removed the Activity binding/transition/promote/adopt machinery: the
 * Matter ISS is the task authority, so this service only keeps the Things the
 * session layer still owns:
 * - resolving the credentialed `MatterClient` (credentials never logged or
 *   persisted; Bearer is resolved per request through `ctx.credentials`);
 * - an `matter_intents` retry log keyed by `(kind, requestId)` with
 *   `issueId`/`baseRev`/`sourceId`, states `pending/confirmed/stale/failed`;
 * - controlled issue writes (status, assignees, comment) with `baseRev`
 *   optimistic locking, conflict-does-not-overwrite re-read, and gate checks
 *   delegated to `evaluateTransitionGate`;
 * - the Matter SSE/poll consumer sink: channel frames forward to BotGroups,
 *   other issue frames are informational since issue state is read from
 *   Matter on demand;
 * - retrying pending intents for the event loop and the TaskProjection.
 */
import type { Context } from '@deepseek-ai/cordis'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { BOT_ERROR_CODES } from '../shared/error-codes.ts'
import type { BotRecord } from './registry.ts'
import type { BotWake } from './wake.ts'
import type { Config } from './config.ts'
import type { DshBotsDomain } from './domain.ts'
import { botOwnsIssue, boundIssueForBot, ensureBotIssueLink } from './task-projection.ts'
import { evaluateTransitionGate, type TransitionGateResult } from './gates.ts'
import type { BotsStore } from './store.ts'
import { getHostService } from './home-session.ts'
import { truncateSummaryBytes } from './text.ts'
import {
  HttpMatterClient,
  MatterClientError,
  type MatterActivityPage,
  type MatterAnswerAskInput,
  type MatterAnswerAskResult,
  type MatterBotStateView,
  type MatterClient,
  type MatterEventFrame,
  type MatterGetActivityInput,
  type MatterIssueView,
  type MatterListBotStatesInput,
} from './matter-client.ts'
import { MatterEventConsumer, type MatterEventConsumerMode, type MatterEventTimers } from './matter-events.ts'
import type { BotsLogger, BotsMetrics } from './metrics.ts'
import { SerialQueue } from './queue.ts'

/** Outward issue write intent kinds recorded in `matter_intents` (R3). */
export type MatterIntentKind = 'assign' | 'set-status' | 'comment' | 'timeline-step' | 'timeline-report'

/** Intent state machine: pending → confirmed, or stale/failed. */
export type MatterIntentState = 'pending' | 'confirmed' | 'stale' | 'failed'

/** Persisted `matter_intents` row (R3: issueId-centric, no activityId). */
export interface MatterIntentRecord {
  readonly intentId: string
  readonly kind: MatterIntentKind | string
  readonly state: MatterIntentState
  readonly attempts: number
  readonly issueId?: string
  readonly requestId?: string
  readonly sourceId?: string
  readonly baseRev?: number
  readonly commentId?: string
  readonly payloadSummary?: string
  readonly resultSummary?: string
  readonly errorCode?: string
  readonly errorSummary?: string
  readonly nextAttemptAt?: number
  readonly createdAt: number
  readonly updatedAt: number
}

/** Input for one controlled assignee write. */
export interface AssignIssueInput {
  readonly issueId: string
  readonly requestId: string
  /** Explicit member ids; mutually exclusive with `toBotId`/`clear`. */
  readonly memberIds?: readonly string[]
  /** Reassign to one Bot's Matter member id (`matterMemberId`). */
  readonly toBotId?: string
  /** Clear assignees. */
  readonly clear?: boolean
  /** Revision the caller read; stale revisions conflict without overwriting. */
  readonly expectedRev?: number
  /** Calling Bot id; when present the issue must be bound to this Bot. */
  readonly botId?: string
}

/** Input for one controlled status write. */
export interface SetIssueStatusInput {
  readonly issueId: string
  readonly requestId: string
  readonly status: string
  readonly baseRev: number
  readonly noDeliverableReason?: string
  /** Calling Bot id; when present the issue must be bound to this Bot. */
  readonly botId?: string
  /** Force a guarded close (active worker/automation) with a recorded reason. */
  readonly force?: boolean
  readonly forceReason?: string
}

/** Input for one controlled comment write. */
export interface AddIssueCommentInput {
  readonly issueId: string
  readonly requestId: string
  readonly md: string
  readonly botId?: string
}

/** Result of one controlled issue write. */
export interface IssueWriteResult {
  readonly issue: MatterIssueView
  readonly intent: MatterIntentRecord
  readonly duplicate: boolean
  readonly gate?: TransitionGateResult
}

/** Dependencies of one `BotMatter` service. */
export interface BotMatterDeps {
  readonly ready: Promise<DshBotsDomain>
  readonly now: () => number
  readonly config: Config
  readonly queue: SerialQueue
  readonly store: BotsStore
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
  /** Forwards `channel/*` frames to the group chat service for channel-bound rooms. */
  readonly onChannelEvent?: (frame: MatterEventFrame) => Promise<void> | void
  /** Active automation check for the active-automation gate. */
  readonly hasActiveAutomation?: (issueId: string) => Promise<boolean> | boolean
}

interface CredentialsLike {
  resolve?(ref: string): Promise<{ readonly value?: string } | string | undefined> | { readonly value?: string } | string | undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function notReady(reason: string, credentialRef?: string): RemoteError {
  return new RemoteError(BOT_ERROR_CODES.notReady, 'Matter binding is not available', {
    service: 'matter',
    reason,
    ...(credentialRef === undefined ? {} : { credentialRef }),
  })
}

/** Active worker states that trigger the active-worker gate. */
const ACTIVE_WORKER_STATES = new Set(['queued', 'starting', 'running', 'waiting'])

/** Count active WorkerRuns for one Matter issue. */
export function activeWorkerCount(domain: DshBotsDomain, issueId: string): number {
  let count = 0
  for (const [, row] of domain.table('worker_runs').entries()) {
    if (row.issueId !== issueId) continue
    const state = String(row.state ?? row.status ?? '')
    if (ACTIVE_WORKER_STATES.has(state)) count += 1
  }
  return count
}

/** BotMatter coordinates issue writes, intents, and the Matter event loop. */
export class BotMatter {
  private readonly logger?: BotsLogger
  private httpClient: MatterClient | undefined
  private ownerHttpClient: MatterClient | undefined
  private events: MatterEventConsumer | undefined

  /**
   * @param ctx - owning Cordis context for optional credential service access.
   * @param deps - domain readiness, clock, config, shared queue, store, wake and metrics.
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
        processFrame: async (_client, frame) => { await this.processFrame(frame) },
        resetProjection: async () => { void 0 },
        recoverBindings: async () => { await this.retryPendingIntents() },
        markBindingsStale: async () => { void 0 },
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
    await this.deps.store.ensureInitialized()
    const domain = await this.deps.store.openDomainForWrite()
    return domain.table('matter_intents').get(intentId) as unknown as MatterIntentRecord | undefined
  }

  /** List intent rows in creation order, optionally filtered by issue/state/kind. */
  async listIntents(filter?: {
    readonly issueId?: string
    readonly activityId?: string
    readonly state?: MatterIntentState
    readonly kind?: string
  }): Promise<readonly MatterIntentRecord[]> {
    await this.deps.store.ensureInitialized()
    const domain = await this.deps.store.openDomainForWrite()
    const rows: MatterIntentRecord[] = []
    for (const [, row] of domain.table('matter_intents').entries()) {
      const record = row as unknown as MatterIntentRecord
      if (filter?.issueId !== undefined && record.issueId !== filter.issueId) continue
      if (filter?.activityId !== undefined) continue
      if (filter?.state !== undefined && record.state !== filter.state) continue
      if (filter?.kind !== undefined && record.kind !== filter.kind) continue
      rows.push(record)
    }
    rows.sort((left, right) => left.createdAt - right.createdAt || left.intentId.localeCompare(right.intentId))
    return rows
  }

  /** Resolve one credential reference without ever logging the value. */
  private async resolveTokenRef(ref: string): Promise<string | undefined> {
    if (this.deps.resolveCredential !== undefined) {
      const value = await this.deps.resolveCredential(ref)
      return typeof value === 'string' ? value : undefined
    }
    const credentials = getHostService<CredentialsLike>(this.ctx, 'credentials')
    if (credentials?.resolve === undefined) return undefined
    try {
      const resolved = await credentials.resolve(ref)
      if (typeof resolved === 'string') return resolved
      if (isRecord(resolved) && typeof resolved.value === 'string') return resolved.value
      return undefined
    } catch {
      return undefined
    }
  }

  /** Resolve the optional Matter Bot credentials value without ever logging it. */
  private async resolveToken(): Promise<string | undefined> {
    return await this.resolveTokenRef(this.deps.config.matter.credentialRef)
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

  /**
   * Build or return the client for owner-only Matter writes (`answerAsk`).
   * Uses `matter.ownerCredentialRef` (default `MATTER_TOKEN`, the owner PAT
   * already configured for the Matter controllers) and falls back to the Bot
   * credential when that reference is unavailable.
   */
  async getOwnerClient(): Promise<MatterClient> {
    if (this.deps.client !== undefined) return this.deps.client
    if (this.ownerHttpClient !== undefined) return this.ownerHttpClient
    if (!this.isConfigured()) {
      throw notReady('matter-not-configured')
    }
    this.ownerHttpClient = new HttpMatterClient({
      baseUrl: this.deps.config.matter.baseUrl ?? '',
      eventsPath: this.deps.config.matter.eventsPath,
      token: async () => {
        const owner = await this.resolveTokenRef(this.deps.config.matter.ownerCredentialRef)
        const value = owner !== undefined && owner.trim().length > 0 ? owner : await this.resolveToken()
        if (value === undefined || value.trim().length === 0) {
          throw new MatterClientError('matter/not-ready', 'Matter owner credential is not available')
        }
        return value.trim()
      },
      ...(this.deps.fetch === undefined ? {} : { fetch: this.deps.fetch }),
    })
    return this.ownerHttpClient
  }

  private log(level: 'info' | 'warn' | 'debug', event: string, fields: Record<string, unknown>): void {
    const parts = [`dsh-bots matter ${event}`]
    for (const key of ['issueId', 'intentId', 'commentId', 'kind', 'state', 'cursor', 'code', 'durationMs']) {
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
  private mapMatterError(error: unknown, context: { readonly issueId?: string; readonly requestId?: string } = {}): RemoteError {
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
          return new RemoteError(BOT_ERROR_CODES.forbidden, 'Matter denied this Bot operation', { reason: 'matter-forbidden' })
        case 'matter/unauthorized':
          return new RemoteError(BOT_ERROR_CODES.forbidden, 'Matter rejected the Bot credential', { reason: 'matter-unauthorized' })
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
          return new RemoteError(BOT_ERROR_CODES.invalid, 'Matter tool call failed', { field: 'matter', reason: 'matter-tool-error' })
        case 'matter/unavailable':
          return new RemoteError(BOT_ERROR_CODES.upstreamUnavailable, 'Matter is temporarily unavailable', {
            causeCode: error.causeCode ?? (error.status === undefined ? 'network' : `http/${error.status}`),
          })
      }
    }
    return new RemoteError(BOT_ERROR_CODES.upstreamUnavailable, 'Matter operation failed', { causeCode: 'unknown' })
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

  private isRetryable(error: unknown): boolean {
    return error instanceof MatterClientError && error.retryable
  }

  // -------------------------------------------------------------------------
  // Intent persistence helpers (called inside the shared serial queue)
  // -------------------------------------------------------------------------

  private findIntentInDomain(domain: DshBotsDomain, query: { readonly requestId: string; readonly kind: string }): MatterIntentRecord | undefined {
    for (const [, row] of domain.table('matter_intents').entries()) {
      const record = row as unknown as MatterIntentRecord
      if (record.requestId === query.requestId && record.kind === query.kind) return record
    }
    return undefined
  }

  private async writeIntent(domain: DshBotsDomain, intent: MatterIntentRecord): Promise<void> {
    await domain.table('matter_intents').put(intent.intentId, {
      intentId: intent.intentId,
      kind: intent.kind,
      state: intent.state,
      attempts: intent.attempts,
      ...(intent.issueId === undefined ? {} : { issueId: intent.issueId }),
      ...(intent.requestId === undefined ? {} : { requestId: intent.requestId }),
      ...(intent.sourceId === undefined ? {} : { sourceId: intent.sourceId }),
      ...(intent.baseRev === undefined ? {} : { baseRev: intent.baseRev }),
      ...(intent.commentId === undefined ? {} : { commentId: intent.commentId }),
      ...(intent.payloadSummary === undefined ? {} : { payloadSummary: truncateSummaryBytes(intent.payloadSummary, 1024) }),
      ...(intent.resultSummary === undefined ? {} : { resultSummary: truncateSummaryBytes(intent.resultSummary, 1024) }),
      ...(intent.errorCode === undefined ? {} : { errorCode: intent.errorCode }),
      ...(intent.errorSummary === undefined ? {} : { errorSummary: truncateSummaryBytes(intent.errorSummary, 1024) }),
      ...(intent.nextAttemptAt === undefined ? {} : { nextAttemptAt: intent.nextAttemptAt }),
      createdAt: intent.createdAt,
      updatedAt: intent.updatedAt,
    } as never)
  }

  private nextIntentId(kind: string, requestId: string): string {
    return `mi_${kind}_${Buffer.from(requestId, 'utf8').toString('base64url').slice(0, 32)}`
  }

  /** Retry delay before the next attempt of a pending intent. */
  private backoffMs(attempts: number): number {
    return Math.min(300_000, 2_000 * 2 ** Math.max(0, attempts - 1))
  }

  /** Reject writes aimed at an issue that is not bound to the calling Bot. */
  private assertOwnership(domain: DshBotsDomain, botId: string | undefined, issueId: string): void {
    if (botId === undefined) return
    if (!botOwnsIssue(domain, botId, issueId)) {
      throw new RemoteError(BOT_ERROR_CODES.forbidden, 'Matter issue is not bound to this Bot', {
        reason: `issue-not-bound:${issueId}`,
      })
    }
  }

  /** Create or reuse the intent for one write and return it. */
  private async prepareIntent(input: {
    readonly kind: MatterIntentKind
    readonly issueId: string
    readonly requestId: string
    readonly baseRev?: number
    readonly payloadSummary?: string
  }): Promise<{ readonly intent: MatterIntentRecord; readonly duplicate: boolean }> {
    return await this.deps.queue.run(async () => {
      const domain = await this.deps.store.openDomainForWrite()
      const existing = this.findIntentInDomain(domain, { requestId: input.requestId, kind: input.kind })
      if (existing !== undefined) {
        if (existing.issueId !== input.issueId) {
          throw new RemoteError(BOT_ERROR_CODES.conflict, 'requestId was already used for another issue', {
            requestId: input.requestId,
            entity: input.kind,
            ...(existing.issueId === undefined ? {} : { issueId: existing.issueId }),
          })
        }
        if (existing.state === 'confirmed' || existing.state === 'stale' || existing.state === 'failed') {
          return { intent: existing, duplicate: true }
        }
        const next: MatterIntentRecord = {
          ...existing,
          state: 'pending',
          attempts: existing.attempts + 1,
          ...(input.baseRev === undefined ? {} : { baseRev: input.baseRev }),
          ...(input.payloadSummary === undefined ? {} : { payloadSummary: input.payloadSummary }),
          errorCode: undefined,
          errorSummary: undefined,
          nextAttemptAt: undefined,
          updatedAt: this.now(),
        }
        await this.writeIntent(domain, next)
        return { intent: next, duplicate: false }
      }
      const now = this.now()
      const intent: MatterIntentRecord = {
        intentId: this.nextIntentId(input.kind, input.requestId),
        kind: input.kind,
        state: 'pending',
        attempts: 1,
        issueId: input.issueId,
        requestId: input.requestId,
        ...(input.baseRev === undefined ? {} : { baseRev: input.baseRev }),
        ...(input.payloadSummary === undefined ? {} : { payloadSummary: input.payloadSummary }),
        createdAt: now,
        updatedAt: now,
      }
      await this.writeIntent(domain, intent)
      return { intent, duplicate: false }
    })
  }

  private async updateIntent(intent: MatterIntentRecord, patch: Partial<Pick<MatterIntentRecord, 'state' | 'commentId' | 'resultSummary' | 'errorCode' | 'errorSummary' | 'nextAttemptAt' | 'baseRev'>>): Promise<MatterIntentRecord> {
    return await this.deps.queue.run(async () => {
      const domain = await this.deps.store.openDomainForWrite()
      const next: MatterIntentRecord = { ...intent, ...patch, updatedAt: this.now() }
      await this.writeIntent(domain, next)
      return next
    })
  }

  private async recordIntentFailure(intent: MatterIntentRecord, error: unknown): Promise<MatterIntentRecord> {
    const retryable = this.isRetryable(error)
    const attempts = intent.attempts
    const exhausted = attempts >= this.deps.config.scheduler.maxAttempts
    const state: MatterIntentState = retryable
      ? (exhausted ? 'failed' : 'pending')
      : (error instanceof MatterClientError && error.code === 'matter/conflict' ? 'stale' : 'failed')
    if (state === 'stale') this.deps.metrics?.increment('matter_intents_stale')
    if (state === 'failed') this.deps.metrics?.increment('matter_intents_failed')
    if (state === 'pending') this.deps.metrics?.increment('matter_intents_retry')
    return await this.updateIntent(intent, {
      state,
      errorCode: this.errorCodeOf(error),
      errorSummary: this.errorSummaryOf(error),
      ...(state === 'pending' ? { nextAttemptAt: this.now() + this.backoffMs(attempts) } : { nextAttemptAt: undefined }),
    })
  }

  // -------------------------------------------------------------------------
  // Controlled issue writes (assign / status / comment)
  // -------------------------------------------------------------------------

  /** Read the current Matter issue (for conflict re-read and assignee checks). */
  async readIssue(issueId: string): Promise<MatterIssueView> {
    const client = await this.getClient()
    try {
      return await client.getIssue(issueId)
    } catch (error) {
      throw this.mapMatterError(error, { issueId })
    }
  }

  /**
   * Replace or reassign the Matter assignee set for one issue. Uses the calling
   * Bot's `matterMemberId` or another Bot's member id; a stale `expectedRev`
   * conflicts without overwriting (caller re-reads).
   */
  async assignIssue(input: AssignIssueInput): Promise<IssueWriteResult> {
    const domain = await this.deps.ready
    this.assertOwnership(domain, input.botId, input.issueId)
    let memberIds: readonly string[]
    if (input.clear === true) {
      memberIds = []
    } else if (input.toBotId !== undefined) {
      const target = domain.table('bots').get(input.toBotId) as unknown as BotRecord | undefined
      if (target === undefined || target.archivedAt !== undefined) {
        throw new RemoteError(BOT_ERROR_CODES.notFound, `bot "${input.toBotId}" does not exist`, { botId: input.toBotId })
      }
      const memberId = typeof target.matterMemberId === 'string' && target.matterMemberId.length > 0
        ? target.matterMemberId
        : undefined
      if (memberId === undefined) {
        throw new RemoteError(BOT_ERROR_CODES.locked, 'target Bot has no Matter member id', { reason: 'matter-member-missing' })
      }
      memberIds = [memberId]
    } else if (input.memberIds !== undefined) {
      memberIds = input.memberIds
    } else {
      throw new RemoteError(BOT_ERROR_CODES.invalid, 'invalid assign: nothing-to-change', { field: 'memberIds', reason: 'required' })
    }
    const prepared = await this.prepareIntent({
      kind: 'assign',
      issueId: input.issueId,
      requestId: input.requestId,
      payloadSummary: `assignees=${memberIds.join(',')}${input.toBotId === undefined ? '' : ` bot=${input.toBotId}`}`,
    })
    if (prepared.duplicate) {
      return {
        issue: await this.readIssue(input.issueId),
        intent: prepared.intent,
        duplicate: true,
      }
    }
    const client = await this.getClient()
    if (typeof client.setAssignees !== 'function') {
      const failed = await this.recordIntentFailure(prepared.intent, new MatterClientError('matter/unsupported', 'Matter client does not support setAssignees'))
      throw new RemoteError(BOT_ERROR_CODES.upstreamUnavailable, 'Matter client does not support setAssignees', { causeCode: 'matter/unsupported' })
      void failed
    }
    if (input.expectedRev !== undefined) {
      const current = await this.readIssue(input.issueId)
      if (current.rev !== input.expectedRev) {
        const stale = await this.updateIntent(prepared.intent, {
          state: 'stale',
          baseRev: current.rev,
          errorCode: 'matter/conflict',
          errorSummary: `expectedRev ${String(input.expectedRev)} does not match rev ${String(current.rev)}`,
        })
        throw new RemoteError(BOT_ERROR_CODES.conflict, 'Matter revision conflict; re-read the issue before deciding', {
          rev: current.rev,
          requestId: input.requestId,
          issueId: input.issueId,
          entity: 'issue',
        })
        void stale
      }
    }
    try {
      await client.setAssignees({ issueId: input.issueId, memberIds, requestId: input.requestId })
      const confirmed = await this.updateIntent(prepared.intent, { state: 'confirmed', resultSummary: `assignees=${memberIds.join(',')}` })
      // Assigning or reassigning to a Bot binds that Bot to the issue and wakes it.
      if (input.toBotId !== undefined) {
        await this.deps.queue.run(async () => {
          const open = await this.deps.store.openDomainForWrite()
          await ensureBotIssueLink(open, { botId: input.toBotId as string, issueId: input.issueId, at: this.now() })
        })
        if (input.toBotId !== input.botId) {
          await this.wakeIssue(input.toBotId, input.issueId, `assigned to bot ${input.toBotId}`, input.requestId)
        }
      }
      const issue = await this.readIssue(input.issueId)
      return { issue, intent: confirmed, duplicate: false }
    } catch (error) {
      const recorded = await this.recordIntentFailure(prepared.intent, error)
      if (recorded.state === 'stale') {
        // Conflict: never overwrite; re-read current issue revision and surface conflict.
        const current = await this.readIssue(input.issueId).catch(() => undefined)
        throw new RemoteError(BOT_ERROR_CODES.conflict, 'Matter revision conflict; re-read the issue before deciding', {
          ...(current === undefined ? {} : { rev: current.rev }),
          requestId: input.requestId,
          issueId: input.issueId,
          entity: 'issue',
        })
      }
      throw this.mapMatterError(error, { issueId: input.issueId, requestId: input.requestId })
    }
  }

  /**
   * Change one issue's status with the Bots gate mapping: evidence/deliverable
   * is Matter's close gate, plus active-worker and active-automation guards
   * (force requires forceReason), `baseRev` optimistic lock, and conflict
   * re-read.
   */
  async setIssueStatus(input: SetIssueStatusInput): Promise<IssueWriteResult> {
    const domain = await this.deps.ready
    this.assertOwnership(domain, input.botId, input.issueId)
    if (input.force === true && (input.forceReason === undefined || input.forceReason.trim().length === 0)) {
      throw new RemoteError(BOT_ERROR_CODES.invalid, 'invalid forceReason: required', { field: 'forceReason', reason: 'required' })
    }
    const activeWorkers = activeWorkerCount(domain, input.issueId)
    let activeAutomation = false
    try {
      activeAutomation = this.deps.hasActiveAutomation === undefined ? false : await this.deps.hasActiveAutomation(input.issueId)
    } catch {
      activeAutomation = false
    }
    const gate = evaluateTransitionGate({
      issueId: input.issueId,
      targetStatus: input.status,
      hasDeliverable: false,
      ...(input.noDeliverableReason === undefined ? {} : { noDeliverableReason: input.noDeliverableReason }),
      ...(input.force === undefined ? {} : { force: input.force }),
      ...(input.forceReason === undefined ? {} : { forceReason: input.forceReason }),
      activeWorkers,
      activeAutomation,
      allowDeliverableDefer: true,
    })
    if (!gate.allowed) {
      const intent = await this.prepareIntent({
        kind: 'set-status',
        issueId: input.issueId,
        requestId: input.requestId,
        baseRev: input.baseRev,
        payloadSummary: `status=${input.status} gate=${gate.code}`,
      })
      const failed = await this.updateIntent(intent.intent, {
        state: 'failed',
        errorCode: `bots/gate-${gate.code}`,
        errorSummary: gate.reason,
      })
      void failed
      throw new RemoteError(BOT_ERROR_CODES.locked, `issue gate refused: ${gate.reason}`, {
        reason: gate.code,
        ...(gate.activeWorkers === undefined ? {} : { activeWorkers: gate.activeWorkers }),
      })
    }
    const prepared = await this.prepareIntent({
      kind: 'set-status',
      issueId: input.issueId,
      requestId: input.requestId,
      baseRev: input.baseRev,
      payloadSummary: `status=${input.status}`,
    })
    if (prepared.duplicate) {
      return {
        issue: await this.readIssue(input.issueId),
        intent: prepared.intent,
        duplicate: true,
        gate,
      }
    }
    const client = await this.getClient()
    try {
      await client.setStatus({
        issueId: input.issueId,
        status: input.status,
        baseRev: input.baseRev,
        requestId: input.requestId,
        ...(input.noDeliverableReason === undefined ? {} : { noDeliverableReason: input.noDeliverableReason }),
      })
      const confirmed = await this.updateIntent(prepared.intent, { state: 'confirmed', resultSummary: `status=${input.status}` })
      const issue = await this.readIssue(input.issueId)
      return { issue, intent: confirmed, duplicate: false, gate }
    } catch (error) {
      const recorded = await this.recordIntentFailure(prepared.intent, error)
      if (recorded.state === 'stale' || (error instanceof MatterClientError && error.code === 'matter/conflict')) {
        const current = await this.readIssue(input.issueId).catch(() => undefined)
        throw new RemoteError(BOT_ERROR_CODES.conflict, 'Matter revision conflict; re-read the issue before deciding', {
          ...(current === undefined ? {} : { rev: current.rev }),
          requestId: input.requestId,
          issueId: input.issueId,
          entity: 'issue',
        })
      }
      throw this.mapMatterError(error, { issueId: input.issueId, requestId: input.requestId })
    }
  }

  /** Post one issue comment through Matter (`requestId` idempotent). */
  async addIssueComment(input: AddIssueCommentInput): Promise<IssueWriteResult> {
    const domain = await this.deps.ready
    this.assertOwnership(domain, input.botId, input.issueId)
    if (typeof input.md !== 'string' || input.md.trim().length === 0 || Buffer.byteLength(input.md, 'utf8') > 8192) {
      throw new RemoteError(BOT_ERROR_CODES.invalid, 'invalid md: required or too-large', { field: 'md', reason: 'invalid' })
    }
    const prepared = await this.prepareIntent({
      kind: 'comment',
      issueId: input.issueId,
      requestId: input.requestId,
      payloadSummary: truncateSummaryBytes(input.md.replace(/\s+/g, ' ').trim(), 200),
    })
    if (prepared.duplicate) {
      return {
        issue: await this.readIssue(input.issueId),
        intent: prepared.intent,
        duplicate: true,
      }
    }
    const client = await this.getClient()
    try {
      const comment = await client.createComment({ issueId: input.issueId, md: input.md, requestId: input.requestId })
      const confirmed = await this.updateIntent(prepared.intent, {
        state: 'confirmed',
        commentId: comment.id,
        resultSummary: `comment=${comment.id}`,
      })
      const issue = await this.readIssue(input.issueId)
      return { issue, intent: confirmed, duplicate: false }
    } catch (error) {
      await this.recordIntentFailure(prepared.intent, error)
      throw this.mapMatterError(error, { issueId: input.issueId, requestId: input.requestId })
    }
  }

  /** Require the configured client, mapping an unconfigured backend to `bots/not-ready`. */
  private async requireClient(): Promise<MatterClient> {
    if (!this.isConfigured()) throw notReady('matter-not-configured')
    return await this.getClient().catch((error: unknown) => { throw this.mapMatterError(error) })
  }

  /**
   * List Matter's per-issue secondary states and unanswered asks.
   * @param input - optional result cap (Matter defaults to 100).
   * @returns rows ordered by most recent bot activity, newest first.
   */
  async listBotStates(input: MatterListBotStatesInput = {}): Promise<readonly MatterBotStateView[]> {
    const client = await this.requireClient()
    if (typeof client.listBotStates !== 'function') {
      throw new RemoteError(BOT_ERROR_CODES.upstreamUnavailable, 'Matter client does not support listBotStates', { causeCode: 'matter/unsupported' })
    }
    try {
      return await client.listBotStates(input)
    } catch (error) {
      throw this.mapMatterError(error)
    }
  }

  /**
   * Answer one open `bots/ask` through Matter's owner-only `answerAsk`.
   * Failure codes come back in the result (`ask-not-found`, `invalid`,
   * `forbidden`, `matter-unavailable`) instead of throwing, so callers map one
   * stable shape to `AnswerAskResultDto`; a first answer already recorded for
   * the ask returns `{ok:false, code:'ask-already-answered', duplicate:true}`.
   * @param input - requestId, issue, ask, choices and/or text.
   * @returns Matter's answer result (`ok`, `code`, `answeredAt`, `duplicate`).
   */
  async answerAsk(input: MatterAnswerAskInput): Promise<MatterAnswerAskResult> {
    if (!this.isConfigured()) return { ok: false, code: 'matter-unavailable' }
    let client: MatterClient
    try {
      client = await this.getOwnerClient()
    } catch (error) {
      const mapped = this.mapMatterError(error)
      if (mapped.code === BOT_ERROR_CODES.forbidden) return { ok: false, code: 'forbidden' }
      return { ok: false, code: 'matter-unavailable' }
    }
    if (typeof client.answerAsk !== 'function') return { ok: false, code: 'matter-unavailable' }
    try {
      return await client.answerAsk(input)
    } catch (error) {
      if (error instanceof MatterClientError) {
        switch (error.code) {
          case 'matter/invalid':
          case 'matter/conflict':
          case 'matter/unsupported':
          case 'matter/tool':
            return { ok: false, code: error.details?.reason === 'ask-not-found' ? 'ask-not-found' : 'invalid' }
          case 'matter/not-found':
            return { ok: false, code: 'ask-not-found' }
          case 'matter/forbidden':
          case 'matter/unauthorized':
            return { ok: false, code: 'forbidden' }
          case 'matter/unavailable':
          case 'matter/not-ready':
            return { ok: false, code: 'matter-unavailable' }
        }
      }
      return { ok: false, code: 'matter-unavailable' }
    }
  }

  /**
   * Read one issue's local activity page, newest first.
   * @param input - issue id, page size, and exclusive sequence cursor.
   * @returns normalized activity items.
   */
  async getIssueActivity(input: MatterGetActivityInput): Promise<MatterActivityPage> {
    const client = await this.requireClient()
    if (typeof client.getActivity !== 'function') {
      throw new RemoteError(BOT_ERROR_CODES.upstreamUnavailable, 'Matter client does not support getActivity', { causeCode: 'matter/unsupported' })
    }
    try {
      return await client.getActivity(input)
    } catch (error) {
      throw this.mapMatterError(error, { issueId: input.issueId })
    }
  }

  /**
   * Append one bot timeline row (step, report, state, ask, answer, or wait)
   * directly through Matter's `appendBotTimeline`; `requestId` and uid are
   * idempotent on the Matter side.
   */
  async appendBotTimeline(input: Parameters<NonNullable<MatterClient['appendBotTimeline']>>[0]): Promise<{ readonly seq: number; readonly eventType: string; readonly duplicate: boolean }> {
    const client = await this.requireClient()
    if (typeof client.appendBotTimeline !== 'function') {
      throw new RemoteError(BOT_ERROR_CODES.upstreamUnavailable, 'Matter client does not support appendBotTimeline', { causeCode: 'matter/unsupported' })
    }
    try {
      return await client.appendBotTimeline(input)
    } catch (error) {
      throw this.mapMatterError(error, { issueId: input.issueId, requestId: input.requestId })
    }
  }

  /** Enqueue a wake digest telling a Bot about one issue event. */
  private async wakeIssue(botId: string, issueId: string, fact: string, requestId: string): Promise<void> {
    if (this.deps.wake === undefined) return
    try {
      await this.deps.wake.enqueue({
        botId,
        issueId,
        kind: 'wake',
        idempotencyKey: `issue:${issueId}:assign:${requestId}`,
        digestItem: {
          issueId,
          kind: 'issue/assigned',
          fact: truncateSummaryBytes(fact, 280),
          requiredAction: 'Read the Matter issue and its Timeline before deciding the next step.',
        },
      })
    } catch (error) {
      this.log('warn', 'wake-enqueue-failed', { issueId, code: this.errorCodeOf(error) })
    }
  }

  /** Retry pending assign/status/comment intents with backoff; stale/failed are left as-is. */
  async retryPendingIntents(): Promise<{ readonly retried: number; readonly confirmed: number; readonly failed: number }> {
    await this.deps.store.ensureInitialized()
    const domain = await this.deps.store.openDomainForWrite()
    const now = this.now()
    const pending: MatterIntentRecord[] = []
    for (const [, row] of domain.table('matter_intents').entries()) {
      const record = row as unknown as MatterIntentRecord
      if (record.state !== 'pending') continue
      if (record.kind !== 'assign' && record.kind !== 'set-status' && record.kind !== 'comment') continue
      if ((record.nextAttemptAt ?? 0) > now) continue
      pending.push(record)
    }
    pending.sort((left, right) => left.createdAt - right.createdAt || left.intentId.localeCompare(right.intentId))
    let retried = 0
    let confirmed = 0
    let failed = 0
    for (const intent of pending) {
      if (intent.requestId === undefined || intent.issueId === undefined) continue
      retried += 1
      const next: MatterIntentRecord = { ...intent, attempts: intent.attempts + 1, updatedAt: now }
      await this.writeIntent(domain, next)
      try {
        const client = await this.getClient()
        if (intent.kind === 'set-status' && intent.baseRev !== undefined) {
          const status = /status=([^\s]+)/.exec(intent.payloadSummary ?? '')?.[1]
          if (status === undefined) throw new MatterClientError('matter/invalid', 'set-status intent is missing its status')
          await client.setStatus({ issueId: intent.issueId, status, baseRev: intent.baseRev, requestId: intent.requestId })
        } else if (intent.kind === 'comment') {
          throw new MatterClientError('matter/invalid', 'comment intent cannot be replayed without its body')
        } else if (intent.kind === 'assign') {
          if (typeof client.setAssignees !== 'function') throw new MatterClientError('matter/unsupported', 'Matter client does not support setAssignees')
          const memberIds = /assignees=([^\s]*)/.exec(intent.payloadSummary ?? '')?.[1]
          const list = memberIds === undefined || memberIds.length === 0 ? [] : memberIds.split(',')
          await client.setAssignees({ issueId: intent.issueId, memberIds: list, requestId: intent.requestId })
        }
        await this.writeIntent(domain, { ...next, state: 'confirmed', resultSummary: 'retry-confirmed', errorCode: undefined, errorSummary: undefined, nextAttemptAt: undefined, updatedAt: this.now() })
        confirmed += 1
      } catch (error) {
        const updated = await this.recordIntentFailure(next, error)
        if (updated.state === 'failed' || updated.state === 'stale') failed += 1
      }
    }
    return { retried, confirmed, failed }
  }

  /** Handle one filtered Matter event frame; channel frames forward to groups. */
  async processFrame(frame: MatterEventFrame): Promise<void> {
    if (frame.type.startsWith('channel/') && this.deps.onChannelEvent !== undefined) {
      await this.deps.onChannelEvent(frame)
    }
  }

  /** Reset hook: retries pending intents after an event-cursor reset. */
  async resetProjection(): Promise<void> {
    await this.retryPendingIntents()
  }

  /** Recovery hook after a transport outage. */
  async recoverBindings(): Promise<void> {
    await this.retryPendingIntents()
  }

  /** Bindings are no longer cached locally; stale marking is a no-op. */
  async markBindingsStale(_stale: boolean): Promise<void> {
    void _stale
  }
}

/** Whether one Bot has a Matter member id mapped (diagnostics). */
export function botMatterMemberOf(bot: BotRecord): string | undefined {
  return typeof bot.matterMemberId === 'string' && bot.matterMemberId.length > 0 ? bot.matterMemberId : undefined
}

/** Resolve the Matter issue bound to a Bot (latest `bot_links`/`worker_runs`). */
export async function issueForBot(domain: DshBotsDomain, botId: string): Promise<string | undefined> {
  return boundIssueForBot(domain, botId)
}
