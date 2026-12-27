/**
 * Wake delivery channel (§16.3): durable `mail_outbox` ledger, per-Bot
 * `delivery_slots` single-flight lease, bounded digest composition, native
 * Bot Home session follow-up (`createUserMessage` + `resolveAgent` +
 * `agent.followup` + `sessions.flush`), retry/backoff/dead-letter, manual
 * `retryOutbox` replay, and durable `activity_events` mail markers.
 */
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { createUserMessage, type ContextFormed } from '@deepseek-ai/dsh-llm'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { BOT_ERROR_CODES } from '../shared/error-codes.ts'
import type {
  WakeDigestGroupContextDto,
  WakeDigestItemDto,
  WakeOutboxDto,
  WakeOutboxKind,
  WakeOutboxState,
} from '../shared/remote-types.ts'
import { displayIdOf, truncateSummaryBytes, type ActivityEventRecord, type BotActivity, type ActivitySidecarRecord } from './activity.ts'
import type { Config } from './config.ts'
import type { DshBotsDomain } from './domain.ts'
import { QUIET_REPLY_MARKER } from './guardrails.ts'
import { getHostService } from './home-session.ts'
import type { BotsLogger, BotsMetrics } from './metrics.ts'
import { SerialQueue } from './queue.ts'
import { classifyFailure, isSubagentOwnershipError, retryBackoffMs } from './retry.ts'

declare module '@deepseek-ai/dsh-llm/types' {
  interface MessageSourceMap {
    'dsh-bots-wake': { kind: 'dsh-bots-wake' } & ContextFormed
  }
}

/** Single-flight delivery lease duration for one Bot. */
export const WAKE_DELIVERY_LEASE_MS = 30_000
/** Maximum number of UTF-8 bytes in one digest item's fact text. */
export const DIGEST_FACT_MAX_BYTES = 280
/** Default upper bound for one digest item's requiredAction in UTF-8 bytes. */
export const DIGEST_ACTION_MAX_BYTES = 200
/** Maximum number of completedSteps entries kept in a digest item. */
export const DIGEST_COMPLETED_STEPS_MAX = 5
/** Maximum excerpt characters kept before a group mention. */
export const DIGEST_GROUP_EXCERPT_BEFORE_MAX = 1_000
/** Maximum excerpt characters kept after a group mention. */
export const DIGEST_GROUP_EXCERPT_AFTER_MAX = 3_000

/** Persisted outbox ledger row. */
export interface WakeOutboxRecord {
  readonly outboxId: string
  readonly botId: string
  readonly activityId?: string
  readonly kind: WakeOutboxKind
  readonly idempotencyKey: string
  readonly digestItem: WakeDigestItemDto
  readonly followUps?: 'steer' | 'queue'
  readonly sourceEventId?: string
  readonly wakeEventId?: string
  readonly state: WakeOutboxState
  readonly attempts: number
  readonly nextAttemptAt: number
  readonly claimedBy?: string
  readonly leaseUntil?: number
  readonly messageId?: string
  readonly sentAt?: number
  readonly lastError?: string
  readonly replayCount: number
  readonly createdAt: number
  readonly updatedAt: number
  readonly rev: number
}

/** Persisted single-flight lease per Bot. */
export interface DeliverySlotRecord {
  readonly botId: string
  readonly claimedBy?: string
  readonly leaseUntil?: number
  readonly outboxId?: string
  readonly updatedAt: number
}

/** Input accepted by the wake outbox enqueue hook. */
export interface WakeEnqueueInput {
  readonly botId: string
  readonly activityId?: string
  readonly kind?: WakeOutboxKind
  readonly idempotencyKey: string
  readonly followUps?: 'steer' | 'queue'
  readonly digestItem: {
    readonly activityId?: string
    readonly displayId?: string
    readonly kind?: string
    readonly fact?: string
    readonly requiredAction?: string
    readonly idempotencyKey?: string
    readonly completedSteps?: readonly string[]
    readonly groupContext?: WakeDigestGroupContextDto
  }
  readonly sourceEventId?: string
}

/** One normalized digest item paired with its outbox row. */
export interface WakeDigestEntry {
  readonly outboxId: string
  readonly digestItem: WakeDigestItemDto
}

/** One composed digest message and the rows that contributed lines. */
export interface BuiltWakeDigest {
  readonly text: string
  readonly includedOutboxIds: readonly string[]
  readonly overflowCount: number
  readonly bytes: number
}

/** Truncate text to a maximum number of Unicode code points. */
function truncateChars(text: string, maxChars: number): string {
  const chars = Array.from(text)
  if (chars.length <= maxChars) return text
  return chars.slice(0, Math.max(0, maxChars)).join('')
}

function optionalGroupContext(value: unknown): WakeDigestGroupContextDto | undefined {
  if (!isRecordLike(value)) return undefined
  const roomId = typeof value.roomId === 'string' && value.roomId.trim().length > 0
    ? truncateChars(value.roomId, 200)
    : undefined
  if (roomId === undefined) return undefined
  const optionalText = (key: string, maxChars: number): string | undefined => {
    const raw = value[key]
    if (typeof raw !== 'string' || raw.length === 0) return undefined
    return truncateChars(raw, maxChars)
  }
  const optionalNumber = (key: string): number | undefined => {
    const raw = value[key]
    return typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 ? Math.trunc(raw) : undefined
  }
  const messageId = optionalText('messageId', 200)
  const threadId = optionalText('threadId', 200)
  const author = optionalText('author', 120)
  const mention = optionalText('mention', 120)
  const excerptRaw = value.excerpt
  const excerpt = typeof excerptRaw === 'string' && excerptRaw.length > 0
    ? truncateChars(excerptRaw, DIGEST_GROUP_EXCERPT_BEFORE_MAX + DIGEST_GROUP_EXCERPT_AFTER_MAX)
    : undefined
  const seq = optionalNumber('seq')
  const excerptBeforeChars = optionalNumber('excerptBeforeChars')
  const excerptAfterChars = optionalNumber('excerptAfterChars')
  const depth = optionalNumber('depth')
  const chainId = optionalText('chainId', 200)
  const replyTo = optionalText('replyTo', 200)
  const followUps = value.followUps === 'steer' || value.followUps === 'queue' ? value.followUps : undefined
  return {
    roomId,
    ...(messageId === undefined ? {} : { messageId }),
    ...(seq === undefined ? {} : { seq }),
    ...(threadId === undefined ? {} : { threadId }),
    ...(author === undefined ? {} : { author }),
    ...(mention === undefined ? {} : { mention }),
    ...(excerpt === undefined ? {} : { excerpt }),
    ...(excerptBeforeChars === undefined ? {} : { excerptBeforeChars: Math.min(excerptBeforeChars, DIGEST_GROUP_EXCERPT_BEFORE_MAX) }),
    ...(excerptAfterChars === undefined ? {} : { excerptAfterChars: Math.min(excerptAfterChars, DIGEST_GROUP_EXCERPT_AFTER_MAX) }),
    ...(chainId === undefined ? {} : { chainId }),
    ...(depth === undefined ? {} : { depth }),
    ...(followUps === undefined ? {} : { followUps }),
    ...(replyTo === undefined ? {} : { replyTo }),
  }
}

/**
 * Normalize one digest item into a bounded structured fact. Unknown fields
 * (transcript, toolargs, bodies) are never copied.
 * @param outboxId - owning outbox id, used for diagnostics only.
 * @param input - caller-provided bounded fields.
 * @returns a JSON-safe item with fixed field limits.
 */
export function normalizeWakeDigestItem(outboxId: string, input: WakeEnqueueInput): WakeDigestItemDto & { readonly idempotencyKey: string } {
  const key = normalizeIdempotencyKey(input.idempotencyKey)
  const activityId = optionalBoundedString(input.digestItem.activityId, 200)
  const displayId = optionalBoundedString(input.digestItem.displayId, 200)
  const kind = truncateSummaryBytes(input.digestItem.kind ?? input.kind ?? 'wake', 80).trim() || 'wake'
  const fact = truncateSummaryBytes(input.digestItem.fact ?? '', DIGEST_FACT_MAX_BYTES).trim()
  const requiredAction = truncateSummaryBytes(input.digestItem.requiredAction ?? '', DIGEST_ACTION_MAX_BYTES).trim()
  const steps = normalizeCompletedSteps(input.digestItem.completedSteps)
  const groupContext = optionalGroupContext(input.digestItem.groupContext)
  void outboxId
  return {
    ...(activityId === undefined ? {} : { activityId }),
    ...(displayId === undefined ? {} : { displayId }),
    kind,
    fact,
    requiredAction,
    idempotencyKey: key,
    ...(steps === undefined ? {} : { completedSteps: steps }),
    ...(groupContext === undefined ? {} : { groupContext }),
  }
}

function isRecordLike(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function optionalBoundedString(value: unknown, maxBytes: number): string | undefined {
  if (typeof value !== 'string') return undefined
  const text = truncateSummaryBytes(value, maxBytes).trim()
  return text.length === 0 ? undefined : text
}

function normalizeCompletedSteps(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const steps: string[] = []
  for (const item of value.slice(0, DIGEST_COMPLETED_STEPS_MAX)) {
    if (typeof item !== 'string') continue
    const text = truncateSummaryBytes(item, 160).trim()
    if (text.length > 0) steps.push(text)
  }
  return steps.length === 0 ? undefined : steps
}

/**
 * Validate one idempotency key; keys are opaque stable strings (colons allowed).
 * @param value - caller-supplied key.
 * @returns the same key when valid.
 */
export function normalizeIdempotencyKey(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 512 || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new RemoteError(BOT_ERROR_CODES.invalid, 'invalid idempotencyKey: invalid', {
      field: 'idempotencyKey',
      reason: 'invalid',
    })
  }
  return value
}

function renderDigestLine(
  item: WakeDigestItemDto,
  factCap = DIGEST_FACT_MAX_BYTES,
  actionCap = DIGEST_ACTION_MAX_BYTES,
  groupExcerptCap?: number,
): string {
  const picked: Record<string, unknown> = {
    ...(item.activityId === undefined ? {} : { activityId: item.activityId }),
    ...(item.displayId === undefined ? {} : { displayId: item.displayId }),
    kind: item.kind,
    fact: truncateSummaryBytes(item.fact, factCap),
    requiredAction: truncateSummaryBytes(item.requiredAction, actionCap),
    idempotencyKey: item.idempotencyKey,
  }
  if (item.completedSteps !== undefined && item.completedSteps.length > 0) {
    picked.completedSteps = item.completedSteps.slice(0, DIGEST_COMPLETED_STEPS_MAX)
  }
  if (item.groupContext !== undefined) {
    const context = item.groupContext
    const excerpt = context.excerpt === undefined
      ? undefined
      : groupExcerptCap === undefined
        ? context.excerpt
        : truncateChars(context.excerpt, Math.max(0, groupExcerptCap))
    picked.groupContext = {
      roomId: context.roomId,
      ...(context.messageId === undefined ? {} : { messageId: context.messageId }),
      ...(context.seq === undefined ? {} : { seq: context.seq }),
      ...(context.threadId === undefined ? {} : { threadId: context.threadId }),
      ...(context.author === undefined ? {} : { author: context.author }),
      ...(context.mention === undefined ? {} : { mention: context.mention }),
      ...(excerpt === undefined || excerpt.length === 0 ? {} : { excerpt }),
      ...(context.excerptBeforeChars === undefined ? {} : { excerptBeforeChars: context.excerptBeforeChars }),
      ...(context.excerptAfterChars === undefined ? {} : { excerptAfterChars: context.excerptAfterChars }),
      ...(context.chainId === undefined ? {} : { chainId: context.chainId }),
      ...(context.depth === undefined ? {} : { depth: context.depth }),
      ...(context.followUps === undefined ? {} : { followUps: context.followUps }),
      ...(context.replyTo === undefined ? {} : { replyTo: context.replyTo }),
    }
  }
  return `- ${JSON.stringify(picked)}`
}

function digestBytes(text: string): number {
  return Buffer.byteLength(text, 'utf8')
}

/**
 * Compose one bounded wake digest message (§16.3): at most `digestMaxItems`
 * lines and at most `digestMaxBytes` UTF-8 bytes; omitted entries collapse
 * into "另有 k 条见活动面板". Only structured item fields are serialized.
 * @param entries - pending digest items in delivery order.
 * @param options - item and byte ceilings.
 * @returns the message text, included ids, overflow count, and UTF-8 byte length.
 */
export function buildWakeDigest(
  entries: readonly WakeDigestEntry[],
  options: { readonly maxItems: number; readonly maxBytes: number },
): BuiltWakeDigest {
  const maxItems = Math.max(1, Math.trunc(options.maxItems))
  const maxBytes = Math.max(1, Math.trunc(options.maxBytes))
  const fullHeader = `[dsh-bots wake] Structured Activity facts are below. Read current state with activity_get; never redo a completedStep. Each item carries an idempotencyKey so repeated deliveries can be skipped. If nothing needs action or reporting, reply with exactly ${QUIET_REPLY_MARKER}.`
  const compactHeader = `[dsh-bots wake] Use activity_get; reply ${QUIET_REPLY_MARKER} if nothing needs action.`
  const lines: string[] = []
  const includedOutboxIds: string[] = []
  const overflowLine = (count: number): string => `另有 ${count} 条见活动面板。`
  const header = digestBytes(`${fullHeader}\n${overflowLine(Math.max(1, entries.length))}`) <= maxBytes ? fullHeader : compactHeader
  const assemble = (): string => {
    const omitted = Math.max(0, entries.length - includedOutboxIds.length)
    const parts = [truncateSummaryBytes(header, maxBytes), ...lines]
    if (omitted > 0) parts.push(overflowLine(omitted))
    return parts.join('\n')
  }
  for (const entry of entries) {
    if (includedOutboxIds.length >= maxItems) break
    const attempts: Array<readonly [number, number, number | undefined]> = []
    const groupCaps: readonly (number | undefined)[] = entry.digestItem.groupContext?.excerpt === undefined
      ? [undefined]
      : (() => {
          const full = Array.from(entry.digestItem.groupContext?.excerpt ?? '').length
          return [...new Set([full, 1_500, 600, 200, 0])].filter(value => value <= full)
        })()
    for (const groupCap of groupCaps) {
      attempts.push([DIGEST_FACT_MAX_BYTES, DIGEST_ACTION_MAX_BYTES, groupCap])
      attempts.push([140, 120, groupCap])
      if (groupCap === undefined) {
        attempts.push([72, 64, groupCap])
        attempts.push([0, 0, groupCap])
      }
    }
    attempts.push([DIGEST_FACT_MAX_BYTES, DIGEST_ACTION_MAX_BYTES, 0])
    let accepted: string | undefined
    for (const [factCap, actionCap, groupCap] of attempts) {
      const line = renderDigestLine(entry.digestItem, factCap, actionCap, groupCap)
      const candidateLines = [...lines, line]
      const omitted = Math.max(0, entries.length - (includedOutboxIds.length + 1))
      const parts = [truncateSummaryBytes(header, maxBytes), ...candidateLines]
      if (omitted > 0) parts.push(overflowLine(omitted))
      if (digestBytes(parts.join('\n')) <= maxBytes) {
        accepted = line
        break
      }
    }
    if (accepted === undefined) break
    lines.push(accepted)
    includedOutboxIds.push(entry.outboxId)
  }
  let text = assemble()
  if (digestBytes(text) > maxBytes) text = truncateSummaryBytes(text, maxBytes)
  const overflowCount = Math.max(0, entries.length - includedOutboxIds.length)
  return {
    text,
    includedOutboxIds,
    overflowCount,
    bytes: digestBytes(text),
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function safeCode(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0) return 'unknown'
  if (value.length > 100 || !/^[A-Za-z0-9_.:/-]+$/.test(value)) return 'unknown'
  return value
}

interface AgentLike {
  readonly id?: string
  readonly status?: string
  readonly running?: boolean
  readonly session?: {
    readonly id?: string
    readonly header?: { readonly origin?: string; readonly agentPreset?: string }
  }
  followup?(message: unknown): unknown
  steer?(message: unknown): unknown
}

function isAgentRunning(agent: AgentLike): boolean {
  if (agent.running === true) return true
  const status = typeof agent.status === 'string' ? agent.status.toLowerCase() : ''
  return status === 'running' || status === 'busy' || status === 'working' || status === 'active'
}

interface SessionControllerLike {
  resolveAgent?(sessionId: string): Promise<unknown> | unknown
}

interface WorkspaceRegistryLike {
  readonly archivedSessionIds?: readonly string[] | Set<string>
  isSessionArchived?(sessionId: string): boolean
}

interface SessionsServiceLike {
  flush?(session: unknown): Promise<boolean> | boolean
}

interface AgentsServiceLike {
  get?(sessionId: string): AgentLike | undefined
}

function isAgentLike(value: unknown): value is AgentLike {
  if (!isRecord(value)) return false
  return typeof value.followup === 'function' || typeof value.id === 'string'
}

function isArchivedSession(ctx: Context, sessionId: string): boolean {
  const registry = getHostService<WorkspaceRegistryLike>(ctx, 'workspaceRegistry')
  if (registry === undefined) return false
  const ids = registry.archivedSessionIds
  if (Array.isArray(ids)) return ids.includes(sessionId)
  if (ids instanceof Set) return ids.has(sessionId)
  if (typeof registry.isSessionArchived === 'function') {
    try {
      return registry.isSessionArchived(sessionId)
    } catch {
      return false
    }
  }
  return false
}

function agentFromResolution(value: unknown): { readonly agent?: AgentLike; readonly error?: unknown } {
  if (isRecord(value) && 'error' in value) return { error: value.error }
  if (isRecord(value) && 'agent' in value && isAgentLike(value.agent)) return { agent: value.agent }
  if (isAgentLike(value)) return { agent: value }
  return { error: { code: 'bots/not-ready', details: { reason: 'resolve-agent-returned-no-agent' } } }
}

/** Timer surface injected by tests; the default uses unref'd Node intervals. */
export interface WakeTimers {
  setInterval(callback: () => void, ms: number): unknown
  clearInterval(handle: unknown): void
}

const DEFAULT_WAKE_TIMERS: WakeTimers = {
  setInterval(callback, ms) {
    const handle = setInterval(callback, ms)
    if (typeof (handle as { unref?: () => void }).unref === 'function') (handle as { unref(): void }).unref()
    return handle
  },
  clearInterval(handle) {
    clearInterval(handle as ReturnType<typeof setInterval>)
  },
}

/** Dependencies of one wake delivery service. */
export interface BotWakeDeps {
  readonly ready: Promise<DshBotsDomain>
  readonly now: () => number
  readonly config: Config
  readonly queue: SerialQueue
  readonly activity: BotActivity
  readonly metrics?: BotsMetrics
  readonly logger?: BotsLogger
  readonly timers?: WakeTimers
  readonly rng?: () => number
  readonly instanceId?: string
  /** Repair hook for a Bot whose Home session is missing; usually `BotRegistry.ensureHomeSession`. */
  readonly ensureHomeSession?: (botId: string) => Promise<{ readonly homeSessionId?: string } | undefined>
  /** Post-delivery hook invoked in the write chain for each delivered outbox row (S6 group delivery). */
  readonly onDelivered?: (
    domain: DshBotsDomain,
    row: WakeOutboxRecord,
    messageId: string,
    now: number,
  ) => Promise<void> | void
}

interface BotSnapshot {
  readonly id: string
  readonly paused?: boolean
  readonly archivedAt?: number
  readonly homeSessionId?: string
}

interface DeliveryPlan {
  readonly botId: string
  readonly homeSessionId?: string
  readonly rows: readonly WakeOutboxRecord[]
  readonly digest: BuiltWakeDigest
  readonly startedAt: number
}

type DeliveryOutcome =
  | { readonly ok: true; readonly messageId: string }
  | { readonly ok: false; readonly permanent: boolean; readonly code: string }

/** Durable wake outbox delivery service. */
export class BotWake {
  private readonly metrics?: BotsMetrics
  private readonly logger?: BotsLogger
  private readonly timers: WakeTimers
  private readonly rng: () => number
  private readonly instanceId: string
  private running: Promise<void> | undefined
  private rerunRequested = false
  private timerHandle: unknown
  private stopped = false
  private loopRegistered = false

  /**
   * @param ctx - owning Cordis context for host optional services and logger.
   * @param deps - durable domain, clock, config, serialized queue, Activity service.
   */
  constructor(private readonly ctx: Context, private readonly deps: BotWakeDeps) {
    this.metrics = deps.metrics
    this.logger = deps.logger ?? (ctx as unknown as { readonly logger?: BotsLogger }).logger
    this.timers = deps.timers ?? DEFAULT_WAKE_TIMERS
    this.rng = deps.rng ?? Math.random
    this.instanceId = deps.instanceId ?? `wake_${randomUUID()}`
  }

  /** Begin polling `wake.pollMs` with cleanup owned by the plugin effect. */
  start(): void {
    if (this.stopped || this.timerHandle !== undefined) return
    const handle = this.timers.setInterval(() => {
      void this.tick().catch((error: unknown) => {
        this.log('warn', 'tick-failed', { code: safeCode(isRecord(error) ? error.code : undefined) })
      })
    }, this.deps.config.wake.pollMs)
    if (typeof (handle as { unref?: () => void } | undefined)?.unref === 'function') {
      ;(handle as { unref(): void }).unref()
    }
    this.timerHandle = handle
    if (typeof this.ctx.effect === 'function' && !this.loopRegistered) {
      this.loopRegistered = true
      this.ctx.effect(() => {
        return () => {
          this.stop()
          return this.running ?? Promise.resolve()
        }
      }, 'dsh-bots: wake outbox loop')
    }
  }

  /** Stop polling; an in-flight tick finishes atomically. */
  stop(): void {
    this.stopped = true
    if (this.timerHandle !== undefined) {
      this.timers.clearInterval(this.timerHandle)
      this.timerHandle = undefined
    }
  }

  /** Wait for any currently running tick. */
  async whenIdle(): Promise<void> {
    await this.running
  }

  /**
   * Queue one activity event / direct fact into the outbox.
   * Duplicate `idempotencyKey` returns the existing row without a new write.
   */
  async enqueue(input: WakeEnqueueInput): Promise<{ readonly outbox: WakeOutboxRecord; readonly created: boolean }> {
    if (!isRecord(input)) {
      throw new RemoteError(BOT_ERROR_CODES.invalid, 'invalid enqueue input: must-be-object', {
        field: 'input',
        reason: 'must-be-object',
      })
    }
    const botId = requireString(input.botId, 'botId', 200)
    const activityId = optionalInputString(input.activityId, 'activityId', 200)
    const idempotencyKey = normalizeIdempotencyKey(input.idempotencyKey)
    const kind = normalizeOutboxKind(input.kind)
    const followUps = normalizeFollowUps(input.followUps)
    const digestItem = normalizeWakeDigestItem('pending', { ...input, botId, idempotencyKey, ...(activityId === undefined ? {} : { activityId }) })
    const sourceEventId = optionalInputString(input.sourceEventId, 'sourceEventId', 200)
    await this.deps.activity.ensureInitialized()
    const result = await this.deps.queue.run(async () => {
      const domain = await this.deps.activity.openDomainForWrite()
      const outcome = await this.enqueueInDomain(domain, {
        botId,
        ...(activityId === undefined ? {} : { activityId }),
        kind,
        idempotencyKey,
        digestItem,
        ...(followUps === undefined ? {} : { followUps }),
        ...(sourceEventId === undefined ? {} : { sourceEventId }),
      })
      if (outcome.created) {
        await this.deps.activity.touchRevision(domain, {
          scope: 'activity',
          botId,
          ...(activityId === undefined ? {} : { activityId }),
        })
      }
      return outcome
    })
    if (result.created) this.metrics?.increment('wake_owed')
    return result
  }

  /** List outbox rows for diagnostics and tests, sorted by creation order. */
  async listOutbox(filter?: { readonly botId?: string; readonly state?: WakeOutboxState }): Promise<readonly WakeOutboxRecord[]> {
    await this.deps.activity.ensureInitialized()
    const domain = await this.openDomain()
    const rows: WakeOutboxRecord[] = []
    for (const [, row] of domain.table('mail_outbox').entries()) {
      const record = row as unknown as WakeOutboxRecord
      if (filter?.botId !== undefined && record.botId !== filter.botId) continue
      if (filter?.state !== undefined && record.state !== filter.state) continue
      rows.push(record)
    }
    rows.sort((left, right) => left.createdAt - right.createdAt || left.outboxId.localeCompare(right.outboxId))
    return rows
  }

  /**
   * Manually replay one dead or sent outbox row: same id and idempotency key,
   * attempts reset to zero, replayCount incremented; no new business events.
   * @param outboxId - outbox row to replay.
   * @returns updated owner-visible outbox summary.
   */
  async retryOutbox(outboxId: string): Promise<WakeOutboxDto> {
    if (typeof outboxId !== 'string' || outboxId.length === 0 || outboxId.length > 200) {
      throw new RemoteError(BOT_ERROR_CODES.invalid, 'invalid outboxId: invalid', { field: 'outboxId', reason: 'invalid' })
    }
    await this.deps.activity.ensureInitialized()
    return await this.deps.queue.run(async () => {
      const domain = await this.deps.activity.openDomainForWrite()
      const current = domain.table('mail_outbox').get(outboxId) as unknown as WakeOutboxRecord | undefined
      if (current === undefined) {
        throw new RemoteError(BOT_ERROR_CODES.notFound, `outbox "${outboxId}" does not exist`, { outboxId } as never)
      }
      if (current.state !== 'sent' && current.state !== 'dead') {
        throw new RemoteError(BOT_ERROR_CODES.locked, 'outbox row is not in a replayable state', {
          reason: `outbox-state-${current.state}`,
        })
      }
      const now = this.deps.now()
      const next: WakeOutboxRecord = {
        ...current,
        state: 'owed',
        attempts: 0,
        nextAttemptAt: now,
        replayCount: (current.replayCount ?? 0) + 1,
        claimedBy: undefined,
        leaseUntil: undefined,
        messageId: undefined,
        sentAt: undefined,
        lastError: undefined,
        updatedAt: now,
        rev: current.rev + 1,
      }
      await domain.table('mail_outbox').put(outboxId, sanitizeOutboxRow(next) as never)
      await this.deps.activity.touchRevision(domain, {
        scope: 'activity',
        botId: next.botId,
        ...(next.activityId === undefined ? {} : { activityId: next.activityId }),
      })
      this.log('info', 'replayed', {
        botId: next.botId,
        outboxId,
        ...(next.activityId === undefined ? {} : { activityId: next.activityId }),
        replayCount: next.replayCount,
      })
      return outboxDto(next)
    })
  }

  /**
   * Schedule a one-shot deferred reminder through the optional `schedule`
   * service instead of writing `mail_outbox` (§16.3). Degrades cleanly when
   * the service is absent.
   */
  async scheduleDeferredReminder(input: {
    readonly botId: string
    readonly at: number
    readonly prompt: string
    readonly title?: string
  }): Promise<{ readonly scheduled: boolean; readonly reason?: string; readonly scheduleId?: string }> {
    const botId = requireString(input.botId, 'botId', 200)
    if (!Number.isFinite(input.at) || input.at <= 0) {
      throw new RemoteError(BOT_ERROR_CODES.invalid, 'invalid at: invalid', { field: 'at', reason: 'invalid' })
    }
    if (typeof input.prompt !== 'string' || input.prompt.trim().length === 0 || Buffer.byteLength(input.prompt, 'utf8') > 4096) {
      throw new RemoteError(BOT_ERROR_CODES.invalid, 'invalid prompt: invalid', { field: 'prompt', reason: 'invalid' })
    }
    await this.deps.activity.ensureInitialized()
    const domain = await this.openDomain()
    const bot = domain.table('bots').get(botId) as unknown as BotSnapshot | undefined
    if (bot === undefined) {
      throw new RemoteError(BOT_ERROR_CODES.notFound, `bot "${botId}" does not exist`, { botId })
    }
    const sessionId = typeof bot.homeSessionId === 'string' && bot.homeSessionId.length > 0 ? bot.homeSessionId : undefined
    if (sessionId === undefined) return { scheduled: false, reason: 'home-session-missing' }
    const schedule = getHostService<{ create?(request: unknown): Promise<unknown> | unknown }>(this.ctx, 'schedule')
    if (schedule === undefined || typeof schedule.create !== 'function') {
      return { scheduled: false, reason: 'schedule-unavailable' }
    }
    try {
      const entry = await schedule.create({
        title: truncateSummaryBytes(input.title ?? 'Matter Bot deferred wake', 120) || 'Matter Bot deferred wake',
        prompt: truncateSummaryBytes(input.prompt, 4096),
        timing: { kind: 'at', at: new Date(input.at).toISOString() },
        target: { kind: 'session', sessionId },
      })
      const scheduleId = isRecord(entry) && typeof entry.id === 'string' ? entry.id : undefined
      this.log('info', 'scheduled', { botId, ...(scheduleId === undefined ? {} : { outboxId: scheduleId }) })
      return { scheduled: true, ...(scheduleId === undefined ? {} : { scheduleId }) }
    } catch (error) {
      const classification = classifyFailure(error)
      this.log('warn', 'schedule-failed', { botId, code: safeCode(classification.code) })
      return { scheduled: false, reason: safeCode(classification.code) }
    }
  }

  /**
   * Archive hook invoked inside the registry write chain: cancel pending and
   * in-flight outbox rows for the Bot as dead (`bot-archived`).
   */
  async handleBotArchivedInDomain(domain: DshBotsDomain, botId: string, now: number): Promise<number> {
    let changed = 0
    for (const [, row] of domain.table('mail_outbox').entries()) {
      const record = row as unknown as WakeOutboxRecord
      if (record.botId !== botId) continue
      if (record.state !== 'owed' && record.state !== 'inflight') continue
      const next: WakeOutboxRecord = {
        ...record,
        state: 'dead',
        lastError: 'bot-archived',
        claimedBy: undefined,
        leaseUntil: undefined,
        updatedAt: now,
        rev: record.rev + 1,
      }
      await domain.table('mail_outbox').put(record.outboxId, sanitizeOutboxRow(next) as never)
      if (next.activityId !== undefined) {
        const sidecar = domain.table('activity_sidecar').get(next.activityId) as unknown as ActivitySidecarRecord | undefined
        await this.deps.activity.appendEvent(domain, {
          activityId: next.activityId,
          botId,
          at: now,
          kind: 'activity/wake-dead',
          actor: { kind: 'system' },
          ...(sidecar === undefined ? {} : { baseRev: sidecar.rev, rev: sidecar.rev }),
          summary: `wake dead outbox ${next.outboxId} code=bot-archived`,
          mail: 'none',
          mailAttempts: next.attempts,
        })
      }
      this.metrics?.increment('wake_dead', 1, { reason: 'bot-archived' })
      changed += 1
    }
    const slot = domain.table('delivery_slots').get(botId) as unknown as DeliverySlotRecord | undefined
    if (slot !== undefined && (slot.leaseUntil ?? 0) > 0) {
      await domain.table('delivery_slots').put(botId, { botId, updatedAt: now, leaseUntil: 0 } as never)
    }
    return changed
  }

  /**
   * One outbox tick: recover expired leases, enqueue pending `mail:'owed'`
   * activity events, then claim and deliver one digest per free Bot slot.
   */
  async tick(): Promise<void> {
    if (this.stopped) return
    if (this.running !== undefined) {
      this.rerunRequested = true
      while (this.running !== undefined) await this.running
      return
    }
    this.running = (async () => {
      do {
        this.rerunRequested = false
        await this.runTick()
      } while (this.rerunRequested && !this.stopped)
    })()
    try {
      await this.running
    } finally {
      this.running = undefined
    }
  }

  private async runTick(): Promise<void> {
    await this.deps.activity.ensureInitialized()
    let plans: DeliveryPlan[]
    try {
      plans = await this.prepareTick()
    } catch (error) {
      this.log('warn', 'prepare-failed', { code: safeCode(isRecord(error) ? error.code : undefined) })
      return
    }
    for (const plan of plans) {
      let outcome: DeliveryOutcome
      try {
        outcome = await this.deliverPlan(plan)
      } catch (error) {
        const classification = classifyFailure(error)
        outcome = {
          ok: false,
          permanent: !classification.retryable,
          code: safeCode(classification.code),
        }
      }
      try {
        await this.finalizePlan(plan, outcome)
      } catch (error) {
        this.log('warn', 'finalize-failed', {
          botId: plan.botId,
          code: safeCode(isRecord(error) ? error.code : undefined),
        })
      }
    }
  }

  private async prepareTick(): Promise<DeliveryPlan[]> {
    return await this.deps.queue.run(async () => {
      const domain = await this.deps.activity.openDomainForWrite()
      const now = this.deps.now()
      await this.recoverExpiredInflight(domain, now)
      await this.syncOwedEvents(domain, now)
      return await this.claimDeliveries(domain, now)
    })
  }

  private async recoverExpiredInflight(domain: DshBotsDomain, now: number): Promise<void> {
    for (const [, row] of domain.table('mail_outbox').entries()) {
      const record = row as unknown as WakeOutboxRecord
      if (record.state !== 'inflight') continue
      if ((record.leaseUntil ?? 0) >= now) continue
      const next: WakeOutboxRecord = {
        ...record,
        state: 'owed',
        nextAttemptAt: now,
        claimedBy: undefined,
        leaseUntil: undefined,
        lastError: 'lease-expired',
        updatedAt: now,
        rev: record.rev + 1,
      }
      await domain.table('mail_outbox').put(record.outboxId, sanitizeOutboxRow(next) as never)
      const slot = domain.table('delivery_slots').get(record.botId) as unknown as DeliverySlotRecord | undefined
      if (slot !== undefined && slot.claimedBy === record.claimedBy) {
        await domain.table('delivery_slots').put(record.botId, { botId: record.botId, updatedAt: now, leaseUntil: 0 } as never)
      }
      this.log('info', 'recovered', {
        botId: record.botId,
        outboxId: record.outboxId,
        ...(record.activityId === undefined ? {} : { activityId: record.activityId }),
      })
    }
  }

  private async syncOwedEvents(domain: DshBotsDomain, now: number): Promise<void> {
    const existingKeys = new Set<string>()
    for (const [, row] of domain.table('mail_outbox').entries()) {
      if (typeof row.idempotencyKey === 'string') existingKeys.add(row.idempotencyKey)
    }
    const touched = new Map<string, string | undefined>()
    for (const [, row] of domain.table('activity_events').entries()) {
      const event = row as unknown as ActivityEventRecord
      if (event.mail !== 'owed') continue
      if (event.activityId === undefined || event.activityId.length === 0) continue
      if (event.kind === 'activity/wake-owed' || event.kind === 'activity/wake-sent' || event.kind === 'activity/wake-dead') continue
      const idempotencyKey = `activity:${event.activityId}:event:${event.eventId}`
      if (existingKeys.has(idempotencyKey)) continue
      const sidecar = domain.table('activity_sidecar').get(event.activityId) as unknown as ActivitySidecarRecord | undefined
      const kind: WakeOutboxKind = event.kind === 'activity/blocker-cleared' ? 'question-answered' : 'wake'
      const built = wakeDigestItemFromEvent(event, sidecar, idempotencyKey)
      const outcome = await this.enqueueInDomain(domain, {
        botId: event.botId,
        activityId: event.activityId,
        kind,
        idempotencyKey,
        digestItem: built,
        sourceEventId: event.eventId,
      })
      if (outcome.created) {
        existingKeys.add(idempotencyKey)
        this.metrics?.increment('wake_owed')
        const previous = touched.get(event.botId)
        touched.set(event.botId, previous ?? event.activityId)
      }
    }
    for (const [botId, activityId] of touched) {
      await this.deps.activity.touchRevision(domain, {
        scope: 'activity',
        botId,
        ...(activityId === undefined ? {} : { activityId }),
      })
      this.log('info', 'owed', { botId, ...(activityId === undefined ? {} : { activityId }) })
    }
    void now
  }

  private async claimDeliveries(domain: DshBotsDomain, now: number): Promise<DeliveryPlan[]> {
    const bots = new Map<string, BotSnapshot>()
    for (const [, row] of domain.table('bots').entries()) {
      const bot = row as unknown as BotSnapshot
      bots.set(bot.id, bot)
    }
    const grouped = new Map<string, WakeOutboxRecord[]>()
    for (const [, row] of domain.table('mail_outbox').entries()) {
      const record = row as unknown as WakeOutboxRecord
      if (record.state !== 'owed') continue
      if (record.nextAttemptAt > now) continue
      const list = grouped.get(record.botId)
      if (list === undefined) grouped.set(record.botId, [record])
      else list.push(record)
    }
    const plans: DeliveryPlan[] = []
    const botIds = [...grouped.keys()].sort((left, right) => left.localeCompare(right))
    for (const botId of botIds) {
      const rows = grouped.get(botId) ?? []
      rows.sort((left, right) => left.createdAt - right.createdAt || left.outboxId.localeCompare(right.outboxId))
      const bot = bots.get(botId)
      if (bot?.archivedAt !== undefined) {
        await this.markRowsDeadInDomain(domain, botId, rows, now, 'bot-archived')
        continue
      }
      if (bot === undefined) {
        await this.markRowsDeadInDomain(domain, botId, rows, now, 'bot-not-found')
        continue
      }
      if (bot.paused === true) continue
      const slot = domain.table('delivery_slots').get(botId) as unknown as DeliverySlotRecord | undefined
      if (slot !== undefined && (slot.leaseUntil ?? 0) > now) continue
      const leaseUntil = now + WAKE_DELIVERY_LEASE_MS
      await domain.table('delivery_slots').put(botId, {
        botId,
        claimedBy: this.instanceId,
        leaseUntil,
        ...(rows[0] === undefined ? {} : { outboxId: rows[0].outboxId }),
        updatedAt: now,
      } as never)
      const claimedRows: WakeOutboxRecord[] = []
      for (const row of rows) {
        const next: WakeOutboxRecord = {
          ...row,
          state: 'inflight',
          attempts: row.attempts + 1,
          claimedBy: this.instanceId,
          leaseUntil,
          updatedAt: now,
          rev: row.rev + 1,
        }
        await domain.table('mail_outbox').put(row.outboxId, sanitizeOutboxRow(next) as never)
        claimedRows.push(next)
        this.metrics?.increment('wake_attempts')
      }
      const digest = buildWakeDigest(
        claimedRows.map(row => ({ outboxId: row.outboxId, digestItem: row.digestItem })),
        {
          maxItems: this.deps.config.wake.digestMaxItems,
          maxBytes: this.deps.config.wake.digestMaxBytes,
        },
      )
      plans.push({
        botId,
        ...(bot.homeSessionId === undefined ? {} : { homeSessionId: bot.homeSessionId }),
        rows: claimedRows,
        digest,
        startedAt: now,
      })
      this.log('info', 'inflight', { botId, ...(claimedRows[0] === undefined ? {} : { outboxId: claimedRows[0].outboxId }), attempts: claimedRows[0]?.attempts })
    }
    return plans
  }

  private async markRowsDeadInDomain(
    domain: DshBotsDomain,
    botId: string,
    rows: readonly WakeOutboxRecord[],
    now: number,
    code: string,
  ): Promise<void> {
    if (rows.length === 0) return
    for (const row of rows) {
      const next: WakeOutboxRecord = {
        ...row,
        state: 'dead',
        lastError: code,
        claimedBy: undefined,
        leaseUntil: undefined,
        updatedAt: now,
        rev: row.rev + 1,
      }
      await domain.table('mail_outbox').put(row.outboxId, sanitizeOutboxRow(next) as never)
      if (next.activityId !== undefined) {
        const sidecar = domain.table('activity_sidecar').get(next.activityId) as unknown as ActivitySidecarRecord | undefined
        await this.deps.activity.appendEvent(domain, {
          activityId: next.activityId,
          botId,
          at: now,
          kind: 'activity/wake-dead',
          actor: { kind: 'system' },
          ...(sidecar === undefined ? {} : { baseRev: sidecar.rev, rev: sidecar.rev }),
          summary: `wake dead outbox ${next.outboxId} code=${safeCode(code)}`,
          mail: 'none',
          mailAttempts: next.attempts,
        })
      }
      this.metrics?.increment('wake_dead', 1, { reason: safeCode(code) })
    }
    await this.deps.activity.touchRevision(domain, { scope: 'activity', botId })
    this.log('warn', 'dead', { botId, code: safeCode(code), attempts: rows[0]?.attempts })
  }

  private async deliverPlan(plan: DeliveryPlan): Promise<DeliveryOutcome> {
    let sessionId = plan.homeSessionId
    if (sessionId === undefined || sessionId.length === 0) {
      const repaired = await this.repairHomeSession(plan.botId)
      sessionId = repaired?.homeSessionId
      if (sessionId === undefined || sessionId.length === 0) {
        return { ok: false, permanent: true, code: 'bots/home-session-unavailable' }
      }
    }
    if (isArchivedSession(this.ctx, sessionId)) {
      return { ok: false, permanent: true, code: 'session-archived' }
    }
    let resolved = await this.resolveAgentForSession(sessionId)
    if (resolved.error !== undefined) {
      const error = resolved.error
      if (isSubagentOwnershipError(error)) return { ok: false, permanent: true, code: 'target-subagent' }
      if (errorCodeOf(error) === 'session/not-found') {
        const repaired = await this.repairHomeSession(plan.botId)
        const nextSessionId = repaired?.homeSessionId
        if (nextSessionId === undefined || nextSessionId.length === 0) {
          return { ok: false, permanent: true, code: 'bots/home-session-unavailable' }
        }
        if (isArchivedSession(this.ctx, nextSessionId)) {
          return { ok: false, permanent: true, code: 'session-archived' }
        }
        resolved = await this.resolveAgentForSession(nextSessionId)
        if (resolved.error !== undefined) {
          if (isSubagentOwnershipError(resolved.error)) return { ok: false, permanent: true, code: 'target-subagent' }
          const classification = classifyFailure(resolved.error)
          return { ok: false, permanent: !classification.retryable, code: safeCode(classification.code) }
        }
      } else {
        const classification = classifyFailure(error)
        return { ok: false, permanent: !classification.retryable, code: safeCode(classification.code) }
      }
    }
    const agent = resolved.agent
    if (agent === undefined) return { ok: false, permanent: false, code: 'bots/not-ready' }
    if (agent.session?.header?.origin === 'subagent') {
      return { ok: false, permanent: true, code: 'target-subagent' }
    }
    if (typeof agent.followup !== 'function') {
      return { ok: false, permanent: false, code: 'agent-unavailable' }
    }
    const message = createUserMessage({
      content: [{ type: 'text', text: plan.digest.text }],
      source: { kind: 'dsh-bots-wake' },
    })
    const wantsSteer = plan.rows.length > 0 && plan.rows.every(row => row.followUps === 'steer')
    const useSteer = wantsSteer && typeof agent.steer === 'function' && isAgentRunning(agent)
    try {
      if (useSteer && typeof agent.steer === 'function') await Promise.resolve(agent.steer(message))
      else await Promise.resolve(agent.followup(message))
    } catch (error) {
      if (isSubagentOwnershipError(error)) return { ok: false, permanent: true, code: 'target-subagent' }
      const classification = classifyFailure(error)
      return { ok: false, permanent: !classification.retryable, code: safeCode(classification.code) }
    }
    const sessions = getHostService<SessionsServiceLike>(this.ctx, 'sessions')
    if (sessions === undefined || typeof sessions.flush !== 'function') {
      return { ok: false, permanent: false, code: 'bots/not-ready' }
    }
    try {
      const flushed = await sessions.flush(agent.session)
      if (flushed === false) return { ok: false, permanent: false, code: 'flush-rejected' }
    } catch (error) {
      if (isSubagentOwnershipError(error)) return { ok: false, permanent: true, code: 'target-subagent' }
      const classification = classifyFailure(error)
      return { ok: false, permanent: !classification.retryable, code: safeCode(classification.code) }
    }
    const messageId = typeof (message as { readonly id?: unknown }).id === 'string'
      ? (message as { readonly id: string }).id
      : `msg_${randomUUID()}`
    return { ok: true, messageId }
  }

  private async resolveAgentForSession(sessionId: string): Promise<{ readonly agent?: AgentLike; readonly error?: unknown }> {
    const controller = getHostService<SessionControllerLike>(this.ctx, 'sessionController')
    if (controller !== undefined && typeof controller.resolveAgent === 'function') {
      try {
        const result = await controller.resolveAgent(sessionId)
        return agentFromResolution(result)
      } catch (error) {
        return { error }
      }
    }
    const agents = getHostService<AgentsServiceLike>(this.ctx, 'agents')
    if (agents !== undefined && typeof agents.get === 'function') {
      try {
        const live = agents.get(sessionId)
        if (isAgentLike(live)) return { agent: live }
      } catch {
        // Fall through to the degraded not-ready result.
      }
    }
    return { error: { code: 'bots/not-ready', details: { reason: 'session-controller-unavailable' } } }
  }

  private async repairHomeSession(botId: string): Promise<{ readonly homeSessionId?: string } | undefined> {
    if (this.deps.ensureHomeSession === undefined) return undefined
    try {
      const repaired = await this.deps.ensureHomeSession(botId)
      if (repaired !== undefined && typeof repaired.homeSessionId === 'string' && repaired.homeSessionId.length > 0) {
        return { homeSessionId: repaired.homeSessionId }
      }
      const domain = await this.openDomain()
      const bot = domain.table('bots').get(botId) as unknown as BotSnapshot | undefined
      if (bot !== undefined && typeof bot.homeSessionId === 'string' && bot.homeSessionId.length > 0) {
        return { homeSessionId: bot.homeSessionId }
      }
      return undefined
    } catch (error) {
      this.log('warn', 'repair-failed', { botId, code: safeCode(isRecord(error) ? error.code : undefined) })
      return undefined
    }
  }

  private async finalizePlan(plan: DeliveryPlan, outcome: DeliveryOutcome): Promise<void> {
    const now = this.deps.now()
    const durationMs = Math.max(0, now - plan.startedAt)
    await this.deps.queue.run(async () => {
      const domain = await this.deps.activity.openDomainForWrite()
      let terminalChanged = false
      let firstActivityId: string | undefined
      let sentCount = 0
      let deadCount = 0
      for (const snapshot of plan.rows) {
        const current = domain.table('mail_outbox').get(snapshot.outboxId) as unknown as WakeOutboxRecord | undefined
        if (current === undefined) continue
        if (current.state !== 'inflight' || current.claimedBy !== this.instanceId) continue
        if (firstActivityId === undefined && current.activityId !== undefined) firstActivityId = current.activityId
        if (outcome.ok) {
          const next: WakeOutboxRecord = {
            ...current,
            state: 'sent',
            messageId: outcome.messageId,
            sentAt: now,
            claimedBy: undefined,
            leaseUntil: undefined,
            lastError: undefined,
            updatedAt: now,
            rev: current.rev + 1,
          }
          await domain.table('mail_outbox').put(next.outboxId, sanitizeOutboxRow(next) as never)
          await this.markSourceEventsSent(domain, next, now)
          if (this.deps.onDelivered !== undefined) {
            try {
              await this.deps.onDelivered(domain, next, outcome.messageId, now)
            } catch (error) {
              this.log('warn', 'delivered-hook-failed', {
                botId: next.botId,
                outboxId: next.outboxId,
                code: safeCode(isRecord(error) ? error.code : undefined),
              })
            }
          }
          if (next.activityId !== undefined) {
            const sidecar = domain.table('activity_sidecar').get(next.activityId) as unknown as ActivitySidecarRecord | undefined
            await this.deps.activity.appendEvent(domain, {
              activityId: next.activityId,
              botId: next.botId,
              at: now,
              kind: 'activity/wake-sent',
              actor: { kind: 'system' },
              ...(sidecar === undefined ? {} : { baseRev: sidecar.rev, rev: sidecar.rev }),
              summary: `wake sent outbox ${next.outboxId} attempts=${next.attempts}`,
              mail: 'sent',
              mailAttempts: next.attempts,
            })
          }
          this.metrics?.increment('wake_sent')
          sentCount += 1
          terminalChanged = true
        } else {
          const attempts = current.attempts
          const maxAttempts = this.deps.config.wake.maxAttempts
          const dead = outcome.permanent || attempts >= maxAttempts
          if (dead) {
            const next: WakeOutboxRecord = {
              ...current,
              state: 'dead',
              lastError: outcome.code,
              claimedBy: undefined,
              leaseUntil: undefined,
              updatedAt: now,
              rev: current.rev + 1,
            }
            await domain.table('mail_outbox').put(next.outboxId, sanitizeOutboxRow(next) as never)
            if (next.activityId !== undefined) {
              const sidecar = domain.table('activity_sidecar').get(next.activityId) as unknown as ActivitySidecarRecord | undefined
              await this.deps.activity.appendEvent(domain, {
                activityId: next.activityId,
                botId: next.botId,
                at: now,
                kind: 'activity/wake-dead',
                actor: { kind: 'system' },
                ...(sidecar === undefined ? {} : { baseRev: sidecar.rev, rev: sidecar.rev }),
                summary: `wake dead outbox ${next.outboxId} code=${outcome.code} attempts=${attempts}`,
                mail: 'none',
                mailAttempts: attempts,
              })
            }
            this.metrics?.increment('wake_dead', 1, { reason: outcome.code })
            deadCount += 1
            terminalChanged = true
          } else {
            const next: WakeOutboxRecord = {
              ...current,
              state: 'owed',
              lastError: outcome.code,
              nextAttemptAt: now + retryBackoffMs(attempts, { rng: this.rng }),
              claimedBy: undefined,
              leaseUntil: undefined,
              updatedAt: now,
              rev: current.rev + 1,
            }
            await domain.table('mail_outbox').put(next.outboxId, sanitizeOutboxRow(next) as never)
          }
        }
      }
      const slot = domain.table('delivery_slots').get(plan.botId) as unknown as DeliverySlotRecord | undefined
      if (slot === undefined || slot.claimedBy === this.instanceId) {
        await domain.table('delivery_slots').put(plan.botId, { botId: plan.botId, updatedAt: now, leaseUntil: 0 } as never)
      }
      if (terminalChanged) {
        await this.deps.activity.touchRevision(domain, {
          scope: 'activity',
          botId: plan.botId,
          ...(firstActivityId === undefined ? {} : { activityId: firstActivityId }),
        })
      }
      if (outcome.ok) {
        this.log('info', 'sent', {
          botId: plan.botId,
          ...(firstActivityId === undefined ? {} : { activityId: firstActivityId }),
          durationMs,
          attempts: plan.rows[0]?.attempts,
        })
      } else if (deadCount > 0) {
        this.log('warn', 'dead', {
          botId: plan.botId,
          ...(firstActivityId === undefined ? {} : { activityId: firstActivityId }),
          code: outcome.code,
          durationMs,
          attempts: plan.rows[0]?.attempts,
        })
      } else if (sentCount === 0) {
        this.log('info', 'retry', {
          botId: plan.botId,
          ...(firstActivityId === undefined ? {} : { activityId: firstActivityId }),
          code: outcome.code,
          durationMs,
        })
      }
    })
  }

  private async markSourceEventsSent(domain: DshBotsDomain, row: WakeOutboxRecord, now: number): Promise<void> {
    void now
    for (const eventId of [row.sourceEventId, row.wakeEventId]) {
      if (eventId === undefined) continue
      const event = domain.table('activity_events').get(eventId) as unknown as ActivityEventRecord | undefined
      if (event === undefined) continue
      await domain.table('activity_events').put(eventId, { ...event, mail: 'sent', mailAttempts: row.attempts } as never)
    }
  }

  private async enqueueInDomain(
    domain: DshBotsDomain,
    input: {
      readonly botId: string
      readonly activityId?: string
      readonly kind: WakeOutboxKind
      readonly idempotencyKey: string
      readonly digestItem: WakeDigestItemDto
      readonly followUps?: 'steer' | 'queue'
      readonly sourceEventId?: string
    },
  ): Promise<{ readonly outbox: WakeOutboxRecord; readonly created: boolean }> {
    for (const [, row] of domain.table('mail_outbox').entries()) {
      const existing = row as unknown as WakeOutboxRecord
      if (existing.idempotencyKey === input.idempotencyKey) {
        return { outbox: existing, created: false }
      }
    }
    const now = this.deps.now()
    const outboxId = `outbox_${randomUUID()}`
    const sidecar = input.activityId === undefined
      ? undefined
      : domain.table('activity_sidecar').get(input.activityId) as unknown as ActivitySidecarRecord | undefined
    const wakeEvent = input.activityId === undefined
      ? undefined
      : await this.deps.activity.appendEvent(domain, {
          activityId: input.activityId,
          botId: input.botId,
          at: now,
          kind: 'activity/wake-owed',
          actor: { kind: 'system' },
          ...(sidecar === undefined ? {} : { baseRev: sidecar.rev, rev: sidecar.rev }),
          summary: `wake owed outbox ${outboxId} kind=${input.kind}${input.sourceEventId === undefined ? '' : ` sourceEvent=${input.sourceEventId}`}`,
          mail: 'owed',
        })
    const record: WakeOutboxRecord = {
      outboxId,
      botId: input.botId,
      ...(input.activityId === undefined ? {} : { activityId: input.activityId }),
      kind: input.kind,
      idempotencyKey: input.idempotencyKey,
      digestItem: input.digestItem,
      ...(input.followUps === undefined ? {} : { followUps: input.followUps }),
      ...(input.sourceEventId === undefined ? {} : { sourceEventId: input.sourceEventId }),
      ...(wakeEvent === undefined ? {} : { wakeEventId: wakeEvent.eventId }),
      state: 'owed',
      attempts: 0,
      nextAttemptAt: now,
      replayCount: 0,
      createdAt: now,
      updatedAt: now,
      rev: 1,
    }
    await domain.table('mail_outbox').put(outboxId, sanitizeOutboxRow(record) as never)
    return { outbox: record, created: true }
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

  private log(level: 'info' | 'warn' | 'debug', event: string, fields: Record<string, unknown>): void {
    const parts = [`dsh-bots wake ${event}`]
    for (const key of ['botId', 'activityId', 'outboxId', 'code', 'durationMs']) {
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
      // Logging must not fail delivery.
    }
  }
}

function errorCodeOf(error: unknown): string | undefined {
  if (!isRecord(error)) return undefined
  return typeof error.code === 'string' ? error.code : undefined
}

function requireString(value: unknown, field: string, max: number): string {
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > max) {
    throw new RemoteError(BOT_ERROR_CODES.invalid, `invalid ${field}: invalid`, { field, reason: 'invalid' })
  }
  return value
}

function optionalInputString(value: unknown, field: string, max: number): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || value.length === 0 || value.length > max) {
    throw new RemoteError(BOT_ERROR_CODES.invalid, `invalid ${field}: invalid`, { field, reason: 'invalid' })
  }
  return value
}

function normalizeFollowUps(value: unknown): 'steer' | 'queue' | undefined {
  if (value === undefined) return undefined
  if (value === 'steer' || value === 'queue') return value
  throw new RemoteError(BOT_ERROR_CODES.invalid, 'invalid followUps: invalid', { field: 'followUps', reason: 'invalid' })
}

function normalizeOutboxKind(value: unknown): WakeOutboxKind {
  if (value === undefined) return 'wake'
  const kinds: readonly WakeOutboxKind[] = ['wake', 'question-answered', 'matter-event', 'worker-settled', 'group-mention', 'human-directive']
  if (typeof value !== 'string' || !(kinds as readonly string[]).includes(value)) {
    throw new RemoteError(BOT_ERROR_CODES.invalid, 'invalid kind: invalid', { field: 'kind', reason: 'invalid' })
  }
  return value as WakeOutboxKind
}

function sanitizeOutboxRow(row: WakeOutboxRecord): Record<string, unknown> {
  return {
    outboxId: row.outboxId,
    botId: row.botId,
    ...(row.activityId === undefined ? {} : { activityId: row.activityId }),
    kind: row.kind,
    idempotencyKey: row.idempotencyKey,
    digestItem: row.digestItem,
    ...(row.followUps === undefined ? {} : { followUps: row.followUps }),
    ...(row.sourceEventId === undefined ? {} : { sourceEventId: row.sourceEventId }),
    ...(row.wakeEventId === undefined ? {} : { wakeEventId: row.wakeEventId }),
    state: row.state,
    attempts: row.attempts,
    nextAttemptAt: row.nextAttemptAt,
    ...(row.claimedBy === undefined ? {} : { claimedBy: row.claimedBy }),
    ...(row.leaseUntil === undefined ? {} : { leaseUntil: row.leaseUntil }),
    ...(row.messageId === undefined ? {} : { messageId: row.messageId }),
    ...(row.sentAt === undefined ? {} : { sentAt: row.sentAt }),
    ...(row.lastError === undefined ? {} : { lastError: row.lastError }),
    replayCount: row.replayCount,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    rev: row.rev,
  }
}

/** Convert one persisted outbox row to its owner-visible Remote DTO. */
export function outboxDto(row: WakeOutboxRecord): WakeOutboxDto {
  return {
    outboxId: row.outboxId,
    botId: row.botId,
    ...(row.activityId === undefined ? {} : { activityId: row.activityId }),
    kind: row.kind,
    idempotencyKey: row.idempotencyKey,
    digestItem: row.digestItem,
    ...(row.followUps === undefined ? {} : { followUps: row.followUps }),
    state: row.state,
    attempts: row.attempts,
    replayCount: row.replayCount,
    nextAttemptAt: row.nextAttemptAt,
    ...(row.claimedBy === undefined ? {} : { claimedBy: row.claimedBy }),
    ...(row.leaseUntil === undefined ? {} : { leaseUntil: row.leaseUntil }),
    ...(row.messageId === undefined ? {} : { messageId: row.messageId }),
    ...(row.sentAt === undefined ? {} : { sentAt: row.sentAt }),
    ...(row.lastError === undefined ? {} : { lastError: row.lastError }),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

/**
 * Derive the bounded digest item for one Activity event carrying a wake mail
 * obligation. Shared with the scheduler's budget/dead wake path.
 */
export function wakeDigestItemFromEvent(
  event: Pick<ActivityEventRecord, 'eventId' | 'activityId' | 'kind' | 'summary'>,
  sidecar: ActivitySidecarRecord | undefined,
  idempotencyKey: string,
): WakeDigestItemDto {
  const summary = truncateSummaryBytes(event.summary, 220).trim()
  let requiredAction = 'Read the Activity with activity_get and take the next step; never redo completed steps.'
  if (event.kind === 'activity/blocker-cleared') {
    requiredAction = 'Read the answer or blocker change in activity_get, then continue the Activity and update its status or next blocker.'
  } else if (event.kind === 'activity/blocker-set') {
    requiredAction = 'The Activity is waiting on a blocker. Do not poll or change state; reply NO_REPLY if nothing else needs action.'
  } else if (event.kind === 'activity/settled') {
    requiredAction = 'Review the settled Activity outcome; the main status was changed by the writer.'
  } else if (event.kind === 'activity/budget-exceeded') {
    requiredAction = 'Review the Activity budget and settle or adjust it; the worker job was stopped and the main status was not changed.'
  } else if (event.kind === 'worker/dead' || event.kind === 'worker/failed') {
    requiredAction = 'Inspect the failed worker result with activity_get and decide the next step or settle the Activity.'
  }
  const displayId = sidecar === undefined ? (event.activityId ?? '') : displayIdOf(sidecar)
  return {
    ...(event.activityId === undefined ? {} : { activityId: event.activityId }),
    ...(displayId.length === 0 ? {} : { displayId: truncateSummaryBytes(displayId, 120) }),
    kind: event.kind,
    fact: summary,
    requiredAction,
    idempotencyKey,
  }
}
