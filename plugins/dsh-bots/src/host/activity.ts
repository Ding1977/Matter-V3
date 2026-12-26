/**
 * BotActivity: durable Activity sidecars, append-only events, links, `#n`
 * counters, usage rows, derived board/detail read models, and lazy
 * registration from Bot Home timeline roots.
 */
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { BOT_ERROR_CODES } from '../shared/error-codes.ts'
import { BOTS_CHANGED_EVENT } from '../shared/constants.ts'
import type {
  ActivityBlockerDto,
  ActivityBoardColumnDto,
  ActivityBoardDto,
  ActivityDetailDto,
  ActivityEventSummaryDto,
  ActivityLinkDto,
  ActivityMatterBindingDto,
  ActivityStatus,
  ActivitySummaryDto,
  BotCountsDto,
  BotsChangedEvent,
  GetBoardOptionsDto,
} from '../shared/remote-types.ts'
import type { Config } from './config.ts'
import type { DshBotsDomain } from './domain.ts'
import { TimelineExecutionReader, type ActivityExecutionReader } from './execution.ts'
import { validateRequestId } from './home-dir.ts'
import { SerialQueue } from './queue.ts'

/** Origin of one Activity sidecar row. */
export type ActivitySource = 'timeline' | 'adopt' | 'promote' | 'orca'

/** Actor recorded on one Activity audit event. */
export interface ActivityActor {
  readonly kind: 'owner' | 'bot' | 'system' | 'external'
  readonly id?: string
}

/** Persisted Activity sidecar row. */
export interface ActivitySidecarRecord {
  readonly activityId: string
  readonly ownerSessionId: string
  readonly treeId?: string
  readonly rootTaskId?: string
  readonly number?: number
  readonly botId: string
  readonly title: string
  readonly description?: string
  readonly priority?: string | number
  readonly source: ActivitySource
  readonly status: ActivityStatus
  readonly issueId?: string
  readonly matterRev?: number
  readonly statusConfirmedAt?: number
  readonly matterStale?: boolean
  readonly matterBindingState?: 'active' | 'trashed'
  readonly questionCommentId?: string
  readonly questionCommentAuthorId?: string
  readonly matterSupersededAt?: number
  readonly blocker: ActivityBlockerDto | null
  readonly snoozeUntil?: number
  readonly budget?: { readonly maxTokens?: number; readonly maxCostMicros?: number }
  readonly createdAt: number
  readonly updatedAt: number
  readonly rev: number
}

/** Persisted Activity event kind vocabulary. */
export type ActivityEventKind =
  | 'activity/registered'
  | 'activity/transition'
  | 'activity/blocker-set'
  | 'activity/blocker-cleared'
  | 'activity/settled'
  | 'activity/promoted'
  | 'activity/adopted'
  | 'activity/linked'
  | 'activity/unlinked'
  | 'activity/wake-owed'
  | 'activity/wake-sent'
  | 'activity/wake-dead'
  | 'activity/budget-exceeded'
  | 'activity/note'
  | 'activity/reconciled'
  | 'worker/started'
  | 'worker/settled'
  | 'worker/failed'
  | 'worker/dead'
  | 'matter/status-observed'
  | 'matter/comment-observed'

/** Persisted append-only Activity event row. */
export interface ActivityEventRecord {
  readonly eventId: string
  /** Internal per-activity append ordinal; breaks same-millisecond timestamp ties. */
  readonly seq?: number
  readonly activityId?: string
  readonly botId: string
  readonly at: number
  readonly kind: ActivityEventKind
  readonly actor: ActivityActor
  readonly requestId?: string
  readonly baseRev?: number
  readonly rev?: number
  readonly summary: string
  readonly mail: 'none' | 'owed' | 'sent'
  readonly mailAttempts?: number
}

/** Supported Activity link kinds. */
export const ACTIVITY_LINK_KINDS = ['dispatch', 'pr', 'dsp', 'apr', 'url', 'file', 'automation'] as const
/** Union of supported Activity link kinds. */
export type ActivityLinkKind = (typeof ACTIVITY_LINK_KINDS)[number]

/** Persisted Activity link row. */
export interface ActivityLinkRecord {
  readonly linkId: string
  /** Internal per-activity creation ordinal; breaks same-millisecond timestamp ties. */
  readonly seq?: number
  readonly activityId: string
  readonly kind: ActivityLinkKind
  readonly value: string
  readonly label?: string
  readonly createdAt: number
  readonly createdBy: string
}

/** Persisted usage row (S2 skeleton; Worker usage completes in S5). */
export interface ActivityUsageRecord {
  readonly usageId: string
  readonly activityId?: string
  readonly botId: string
  readonly sessionId?: string
  readonly workerRunId?: string
  readonly turnId?: string
  readonly chainId?: string
  readonly roomId?: string
  readonly at: number
  readonly input: number
  readonly output: number
  readonly reasoning?: number
  readonly cacheRead: number
  readonly cacheWrite: number
  readonly toolCalls: number
  readonly costMicros?: number
  readonly currency?: string
}

/** Input accepted by lazy timeline registration. */
export interface RegisterTimelineActivityInput {
  readonly ownerSessionId: string
  readonly treeId: string
  readonly rootTaskId: string
  readonly botId: string
  readonly title: string
  readonly description?: string
}

/** Input accepted when appending an event. */
export interface AppendActivityEventInput {
  readonly eventId?: string
  readonly activityId?: string
  readonly botId: string
  readonly at: number
  readonly kind: ActivityEventKind
  readonly actor?: ActivityActor
  readonly requestId?: string
  readonly baseRev?: number
  readonly rev?: number
  readonly summary: string
  readonly mail?: 'none' | 'owed' | 'sent'
  readonly mailAttempts?: number
}

/** Input accepted when creating one link. */
export interface LinkActivityInput {
  readonly activityId: string
  readonly kind: ActivityLinkKind
  readonly value: string
  readonly label?: string
  readonly createdBy?: string
  readonly requestId?: string
}

/** Input accepted when removing one link. */
export interface UnlinkActivityInput {
  readonly activityId: string
  readonly kind: ActivityLinkKind
  readonly value: string
  readonly createdBy?: string
  readonly requestId?: string
}

/** Input accepted by the tool-facing Activity list query. */
export interface ToolListActivitiesInput {
  readonly botId: string
  readonly status?: ActivityStatus
  readonly blockerKind?: 'human' | 'external' | 'none'
  readonly limit?: number
}

/** Result of the tool-facing Activity list query. */
export interface ToolListActivitiesResult {
  readonly activities: readonly ActivitySummaryDto[]
  readonly total: number
}

/** Dependencies of one BotActivity service. */
export interface BotActivityDeps {
  readonly ready: Promise<DshBotsDomain>
  readonly now: () => number
  readonly config: Config
  readonly queue?: SerialQueue
  readonly execution?: ActivityExecutionReader
}

interface PendingIdempotency {
  readonly fingerprint: string
  readonly promise: Promise<unknown>
}

const BOARD_COLUMN_KEYS = [
  'planned',
  'in_progress',
  'waiting',
  'needs_you',
  'in_review',
  'done',
  'archived',
] as const

type BoardColumnKey = (typeof BOARD_COLUMN_KEYS)[number]

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function canonicalJson(value: unknown): string {
  if (value === null || value === undefined) return 'null'
  if (typeof value === 'string') return JSON.stringify(value)
  if (typeof value === 'number' || typeof value === 'boolean') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(item => canonicalJson(item)).join(',')}]`
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>
    const keys = Object.keys(record).sort()
    return `{${keys.map(key => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`
  }
  return JSON.stringify(String(value))
}

/** Clamp text to at most `maxBytes` UTF-8 bytes without splitting a code point. */
export function truncateSummaryBytes(text: string, maxBytes = 4096): string {
  const cleaned = text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ')
  if (Buffer.byteLength(cleaned, 'utf8') <= maxBytes) return cleaned
  let out = ''
  let bytes = 0
  for (const ch of cleaned) {
    const size = Buffer.byteLength(ch, 'utf8')
    if (bytes + size > maxBytes) break
    out += ch
    bytes += size
  }
  return out
}

/** Display id rule: bound Matter issue id wins over the local `#n` number. */
export function displayIdOf(record: Pick<ActivitySidecarRecord, 'activityId' | 'number' | 'issueId'>): string {
  if (record.issueId !== undefined && record.issueId.length > 0) return record.issueId
  if (record.number !== undefined) return `#${record.number}`
  return record.activityId
}

/** Derived board column for one main status plus optional blocker. */
export function boardColumnOf(status: ActivityStatus, blocker: ActivityBlockerDto | null): BoardColumnKey {
  if (blocker?.kind === 'external') return 'waiting'
  if (blocker?.kind === 'human') return 'needs_you'
  switch (status) {
    case 'backlog':
    case 'todo':
      return 'planned'
    case 'in_progress':
      return 'in_progress'
    case 'in_review':
      return 'in_review'
    case 'done':
      return 'done'
    case 'canceled':
    case 'duplicate':
      return 'archived'
  }
}

function columnDescriptor(key: BoardColumnKey): { readonly status: ActivityStatus; readonly blocker?: 'human' | 'external' } {
  switch (key) {
    case 'planned': return { status: 'todo' }
    case 'in_progress': return { status: 'in_progress' }
    case 'waiting': return { status: 'in_progress', blocker: 'external' }
    case 'needs_you': return { status: 'in_progress', blocker: 'human' }
    case 'in_review': return { status: 'in_review' }
    case 'done': return { status: 'done' }
    case 'archived': return { status: 'canceled' }
  }
}

function encodeCursor(offset: number): string {
  return Buffer.from(JSON.stringify({ o: offset }), 'utf8').toString('base64url')
}

function decodeCursor(cursor: string): number {
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as unknown
    if (!isRecord(parsed)) throw new Error('cursor')
    const offset = parsed.o
    if (typeof offset !== 'number' || !Number.isInteger(offset) || offset < 0) throw new Error('cursor')
    return offset
  } catch {
    throw new RemoteError(BOT_ERROR_CODES.invalid, 'invalid cursor: malformed', { field: 'cursor', reason: 'malformed' })
  }
}

function invalid(field: string, reason: string): never {
  throw new RemoteError(BOT_ERROR_CODES.invalid, `invalid ${field}: ${reason}`, { field, reason })
}

/** Durable Activity domain service. */
export class BotActivity {
  readonly queue: SerialQueue
  readonly execution: ActivityExecutionReader
  private readonly initialization: Promise<void>
  private readonly idempotencyInflight = new Map<string, PendingIdempotency>()
  private readonly eventSeqByActivity = new Map<string, number>()
  private indexedDomain: DshBotsDomain | undefined

  /**
   * @param ctx - owning Cordis context for changed events and structural reads.
   * @param deps - domain readiness, clock, config, shared queue, execution reader.
   */
  constructor(private readonly ctx: Context, private readonly deps: BotActivityDeps) {
    this.queue = deps.queue ?? new SerialQueue()
    this.execution = deps.execution ?? new TimelineExecutionReader(ctx)
    this.initialization = this.initialize()
    this.initialization.catch(() => undefined)
  }

  /** Resolve after the domain opens and crash-recovery reconciliation runs. */
  async ensureInitialized(): Promise<void> {
    try {
      await this.initialization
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

  /** Read one sidecar row, or undefined. */
  async getSidecar(activityId: string): Promise<ActivitySidecarRecord | undefined> {
    await this.ensureInitialized()
    const domain = await this.openDomain()
    return domain.table('activity_sidecar').get(activityId) as unknown as ActivitySidecarRecord | undefined
  }

  /** Read one sidecar row or reject with `bots/not-found`. */
  async requireSidecar(activityId: string): Promise<ActivitySidecarRecord> {
    const found = await this.getSidecar(activityId)
    if (found === undefined) {
      throw new RemoteError(BOT_ERROR_CODES.notFound, `activity "${activityId}" does not exist`, { activityId })
    }
    return found
  }

  /** Look up one sidecar by issueId. */
  async findByIssueId(issueId: string): Promise<ActivitySidecarRecord | undefined> {
    await this.ensureInitialized()
    const domain = await this.openDomain()
    for (const [, row] of domain.table('activity_sidecar').entries()) {
      const record = row as unknown as ActivitySidecarRecord
      if (record.issueId === issueId) return record
    }
    return undefined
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

  /** List every Bot's bound Home session for lazy registration scans. */
  async homeSessions(): Promise<readonly { readonly botId: string; readonly sessionId: string }[]> {
    await this.ensureInitialized()
    const domain = await this.openDomain()
    const sessions: { botId: string; sessionId: string }[] = []
    for (const [, row] of domain.table('bots').entries()) {
      if (typeof row.homeSessionId === 'string' && row.homeSessionId.length > 0) {
        sessions.push({ botId: row.id, sessionId: row.homeSessionId })
      }
    }
    return sessions
  }

  /**
   * Emit a change notification when timeline execution may have changed for
   * already-registered Activities of one owner session. Never writes sidecars.
   */
  async noteTimelineExecutionChanged(ownerSessionId: string): Promise<void> {
    await this.ensureInitialized()
    await this.queue.run(async () => {
      const domain = await this.openDomain()
      let botId: string | undefined
      for (const [, row] of domain.table('activity_sidecar').entries()) {
        if (row.ownerSessionId === ownerSessionId) {
          botId = row.botId
          break
        }
      }
      if (botId === undefined) return
      await this.touchRevision(domain, { scope: 'activity', botId })
    })
  }

  /** Return an Activity only when it belongs to the calling Bot session. */
  async requireOwnedSidecar(activityId: string, botId: string): Promise<ActivitySidecarRecord> {
    const record = await this.requireSidecar(activityId)
    if (record.botId !== botId) {
      throw new RemoteError(BOT_ERROR_CODES.forbidden, 'activity belongs to another Bot', {
        reason: 'activity-owned-by-other-bot',
      })
    }
    return record
  }

  /**
   * Lazily register one Timeline root task as an Activity.
   * Idempotent on the canonical locator `(ownerSessionId, treeId, rootTaskId)`.
   * @param input - locator and title copied from the timeline projection.
   * @returns the sidecar and whether this call inserted it.
   */
  async registerFromTimeline(input: RegisterTimelineActivityInput): Promise<{ readonly activity: ActivitySidecarRecord; readonly created: boolean }> {
    await this.ensureInitialized()
    return await this.queue.run(async () => {
      const domain = await this.openDomain()
      for (const [, row] of domain.table('activity_sidecar').entries()) {
        const existing = row as unknown as ActivitySidecarRecord
        if (
          existing.ownerSessionId === input.ownerSessionId
          && existing.treeId === input.treeId
          && existing.rootTaskId === input.rootTaskId
        ) {
          return { activity: existing, created: false }
        }
      }
      const now = this.deps.now()
      const number = await this.allocateNumber(domain, now)
      const activityId = `act_${randomUUID()}`
      const title = truncateSummaryBytes(input.title.trim() || input.rootTaskId, 120)
      const description = input.description === undefined
        ? undefined
        : truncateSummaryBytes(input.description.trim(), 320)
      const record: ActivitySidecarRecord = {
        activityId,
        ownerSessionId: input.ownerSessionId,
        treeId: input.treeId,
        rootTaskId: input.rootTaskId,
        number,
        botId: input.botId,
        title,
        ...(description === undefined || description.length === 0 ? {} : { description }),
        source: 'timeline',
        status: 'todo',
        statusConfirmedAt: now,
        blocker: null,
        createdAt: now,
        updatedAt: now,
        rev: 1,
      }
      await domain.table('activity_sidecar').put(activityId, record as never)
      await this.appendEventInDomain(domain, {
        activityId,
        botId: input.botId,
        at: now,
        kind: 'activity/registered',
        actor: { kind: 'system' },
        baseRev: 0,
        rev: 1,
        summary: `registered #${number} from timeline tree ${input.treeId} task ${input.rootTaskId}`,
        mail: 'none',
      })
      await this.touchRevision(domain, { scope: 'activity', botId: input.botId, activityId })
      return { activity: record, created: true }
    })
  }

  /**
   * Insert or replace a sidecar row during machine-driven state changes.
   * Callers are the guarded BotTransition write path or reconciliation.
   * @param domain - open domain.
   * @param next - complete next sidecar row.
   */
  async putSidecar(domain: DshBotsDomain, next: ActivitySidecarRecord): Promise<void> {
    await domain.table('activity_sidecar').put(next.activityId, next as never)
  }

  /** Append one bounded audit event; used by the guarded write path. */
  async appendEvent(domain: DshBotsDomain, input: AppendActivityEventInput): Promise<ActivityEventRecord> {
    return await this.appendEventInDomain(domain, input)
  }

  /** Append one audit event inside the already-serialized write chain. */
  private async appendEventInDomain(domain: DshBotsDomain, input: AppendActivityEventInput): Promise<ActivityEventRecord> {
    const eventId = input.eventId ?? `evt_${randomUUID()}`
    const summary = truncateSummaryBytes(input.summary, 4096)
    let seq: number | undefined
    if (input.activityId !== undefined) {
      let currentSeq = this.eventSeqByActivity.get(input.activityId)
      if (currentSeq === undefined) {
        currentSeq = this.maxEventSeqInDomain(domain, input.activityId)
      }
      seq = currentSeq + 1
      this.eventSeqByActivity.set(input.activityId, seq)
    }
    const record: ActivityEventRecord = {
      eventId,
      ...(seq === undefined ? {} : { seq }),
      ...(input.activityId === undefined ? {} : { activityId: input.activityId }),
      botId: input.botId,
      at: input.at,
      kind: input.kind,
      actor: input.actor ?? { kind: 'system' },
      ...(input.requestId === undefined ? {} : { requestId: input.requestId }),
      ...(input.baseRev === undefined ? {} : { baseRev: input.baseRev }),
      ...(input.rev === undefined ? {} : { rev: input.rev }),
      summary,
      mail: input.mail ?? 'none',
      ...(input.mailAttempts === undefined ? {} : { mailAttempts: input.mailAttempts }),
    }
    await domain.table('activity_events').put(eventId, record as never)
    return record
  }

  /** Increment the global revision and emit `dshBots/changed`. */
  async touchRevision(
    domain: DshBotsDomain,
    change: { readonly scope: 'bot' | 'activity' | 'worker' | 'group'; readonly botId?: string; readonly activityId?: string },
  ): Promise<number> {
    const global = domain.global.get()
    const nextRevision = global.revision + 1
    await domain.global.set({ ...global, revision: nextRevision })
    this.emitChanged({
      revision: nextRevision,
      scope: change.scope,
      ...(change.botId === undefined ? {} : { botId: change.botId }),
      ...(change.activityId === undefined ? {} : { activityId: change.activityId }),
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

  /** Allocate the next local `#n` number atomically inside the write chain. */
  private async allocateNumber(domain: DshBotsDomain, at: number): Promise<number> {
    const existing = domain.table('counters').get('activity')
    const raw = existing !== undefined && typeof existing.value === 'number' && Number.isInteger(existing.value) && existing.value >= 0
      ? existing.value
      : 0
    const next = raw + 1
    await domain.table('counters').put('activity', { name: 'activity', value: next, updatedAt: at })
    return next
  }

  /** Build a summary DTO for one sidecar row. */
  buildSummary(domain: DshBotsDomain, record: ActivitySidecarRecord): ActivitySummaryDto {
    const execution = this.execution.resolve(record)
    const bot = domain.table('bots').get(record.botId)
    const hostId = bot !== undefined && typeof bot.hostId === 'string' && bot.hostId.length > 0 ? bot.hostId : 'local'
    const kinds = new Set<string>()
    for (const [, link] of domain.table('activity_links').entries()) {
      if (link.activityId === record.activityId) kinds.add(link.kind)
    }
    const linkKinds = [...kinds].sort()
    return {
      activityId: record.activityId,
      displayId: displayIdOf(record),
      ...(record.number === undefined ? {} : { number: record.number }),
      ...(record.issueId === undefined ? {} : { issueId: record.issueId }),
      botId: record.botId,
      hostId,
      title: record.title,
      status: record.status,
      blocker: record.blocker === null ? null : { ...record.blocker },
      execution,
      rev: record.rev,
      updatedAt: record.updatedAt,
      ...(linkKinds.length === 0 ? {} : { linkKinds }),
      ...(record.issueId === undefined ? {} : { matter: this.matterBindingDto(record) }),
    }
  }

  /** Project cached Matter binding metadata for one bound sidecar. */
  private matterBindingDto(record: ActivitySidecarRecord): ActivityMatterBindingDto {
    return {
      issueId: record.issueId as string,
      ...(record.matterRev === undefined ? {} : { rev: record.matterRev }),
      ...(record.statusConfirmedAt === undefined ? {} : { statusConfirmedAt: record.statusConfirmedAt }),
      stale: record.matterStale === true,
      bindingState: record.matterBindingState === 'trashed' ? 'trashed' : 'active',
      ...(record.questionCommentId === undefined ? {} : { questionCommentId: record.questionCommentId }),
    }
  }

  /** Build the full detail DTO for one sidecar row. */
  buildDetail(domain: DshBotsDomain, record: ActivitySidecarRecord, recentLimit = 20): ActivityDetailDto {
    const summary = this.buildSummary(domain, record)
    const links = this.linksInDomain(domain, record.activityId)
    const events = this.recentEventsInDomain(domain, record.activityId, recentLimit)
    return {
      ...summary,
      ...(record.description === undefined || record.description.length === 0 ? {} : { description: record.description }),
      links,
      recentEvents: events,
    }
  }

  private linksInDomain(domain: DshBotsDomain, activityId: string): readonly ActivityLinkDto[] {
    const records: ActivityLinkRecord[] = []
    for (const [, row] of domain.table('activity_links').entries()) {
      if (row.activityId !== activityId) continue
      records.push(row as unknown as ActivityLinkRecord)
    }
    records.sort((left, right) =>
      left.createdAt - right.createdAt
      || (left.seq ?? 0) - (right.seq ?? 0)
      || left.linkId.localeCompare(right.linkId))
    return records.map(link => this.linkDto(link))
  }

  private recentEventsInDomain(domain: DshBotsDomain, activityId: string, limit: number): readonly ActivityEventSummaryDto[] {
    const records: ActivityEventRecord[] = []
    for (const [, row] of domain.table('activity_events').entries()) {
      if (row.activityId !== activityId) continue
      records.push(row as unknown as ActivityEventRecord)
    }
    records.sort((left, right) =>
      left.at - right.at
      || (left.seq ?? 0) - (right.seq ?? 0)
      || left.eventId.localeCompare(right.eventId))
    return records.slice(Math.max(0, records.length - Math.max(1, limit))).map(event => ({
      eventId: event.eventId,
      at: event.at,
      kind: event.kind,
      ...(typeof event.summary === 'string' && event.summary.length > 0 ? { summary: event.summary } : {}),
    }))
  }

  private maxEventSeqInDomain(domain: DshBotsDomain, activityId: string): number {
    let max = 0
    for (const [, event] of domain.table('activity_events').entries()) {
      if (event.activityId !== activityId) continue
      if (typeof event.seq === 'number' && event.seq > max) max = event.seq
    }
    return max
  }

  /** Read one Activity detail DTO; missing reject with `bots/not-found`. */
  async getActivityDetail(activityId: string): Promise<ActivityDetailDto> {
    await this.ensureInitialized()
    const domain = await this.openDomain()
    const record = domain.table('activity_sidecar').get(activityId) as unknown as ActivitySidecarRecord | undefined
    if (record === undefined) {
      throw new RemoteError(BOT_ERROR_CODES.notFound, `activity "${activityId}" does not exist`, { activityId })
    }
    return this.buildDetail(domain, record)
  }

  /** Read the derived Home board with cursor/limit pagination. */
  async getBoard(options?: GetBoardOptionsDto): Promise<ActivityBoardDto> {
    const parsed = this.validateBoardOptions(options)
    await this.ensureInitialized()
    const domain = await this.openDomain()
    const archivedBots = new Set<string>()
    for (const [, bot] of domain.table('bots').entries()) {
      if (bot.archivedAt !== undefined) archivedBots.add(bot.id)
    }
    const sidecars: ActivitySidecarRecord[] = []
    for (const [, row] of domain.table('activity_sidecar').entries()) {
      const record = row as unknown as ActivitySidecarRecord
      if (archivedBots.has(record.botId)) continue
      if (parsed.botId !== undefined && record.botId !== parsed.botId) continue
      sidecars.push(record)
    }
    const total = sidecars.length
    sidecars.sort((left, right) => right.updatedAt - left.updatedAt || left.activityId.localeCompare(right.activityId))
    const page = sidecars.slice(parsed.offset, parsed.offset + parsed.limit)
    const columnActivities = new Map<BoardColumnKey, ActivitySummaryDto[]>()
    for (const key of BOARD_COLUMN_KEYS) columnActivities.set(key, [])
    for (const record of page) {
      const summary = this.buildSummary(domain, record)
      const key = boardColumnOf(record.status, record.blocker)
      columnActivities.get(key)?.push(summary)
    }
    const columns: ActivityBoardColumnDto[] = BOARD_COLUMN_KEYS.map((key) => {
      const descriptor = columnDescriptor(key)
      return {
        key,
        status: descriptor.status,
        ...(descriptor.blocker === undefined ? {} : { blocker: descriptor.blocker }),
        activities: columnActivities.get(key) ?? [],
      }
    })
    const nextOffset = parsed.offset + parsed.limit
    return {
      revision: domain.global.get().revision,
      generatedAt: this.deps.now(),
      ...(parsed.botId === undefined ? {} : { botId: parsed.botId }),
      columns,
      total,
      ...(nextOffset < total ? { nextCursor: encodeCursor(nextOffset) } : {}),
    }
  }

  /** List Activities for one Bot as tool-facing summaries. */
  async listForTool(input: ToolListActivitiesInput): Promise<ToolListActivitiesResult> {
    await this.ensureInitialized()
    const domain = await this.openDomain()
    const matches: ActivitySidecarRecord[] = []
    for (const [, row] of domain.table('activity_sidecar').entries()) {
      const record = row as unknown as ActivitySidecarRecord
      if (record.botId !== input.botId) continue
      if (input.status !== undefined && record.status !== input.status) continue
      if (input.blockerKind !== undefined) {
        if (input.blockerKind === 'none') {
          if (record.blocker !== null) continue
        } else if (record.blocker?.kind !== input.blockerKind) continue
      }
      matches.push(record)
    }
    matches.sort((left, right) => right.updatedAt - left.updatedAt || left.activityId.localeCompare(right.activityId))
    const total = matches.length
    const limit = input.limit ?? 20
    return {
      activities: matches.slice(0, limit).map(record => this.buildSummary(domain, record)),
      total,
    }
  }

  /** Create one link idempotently on `(activityId, kind, value)`. */
  async link(input: LinkActivityInput): Promise<{ readonly link: ActivityLinkDto; readonly created: boolean }> {
    this.validateLinkInput(input)
    await this.ensureInitialized()
    return await this.queue.run(async () => {
      const domain = await this.openDomain()
      const record = domain.table('activity_sidecar').get(input.activityId) as unknown as ActivitySidecarRecord | undefined
      if (record === undefined) {
        throw new RemoteError(BOT_ERROR_CODES.notFound, `activity "${input.activityId}" does not exist`, { activityId: input.activityId })
      }
      for (const [, row] of domain.table('activity_links').entries()) {
        if (row.activityId === input.activityId && row.kind === input.kind && row.value === input.value) {
          return { link: this.linkDto(row as unknown as ActivityLinkRecord), created: false }
        }
      }
      const now = this.deps.now()
      const createdBy = input.createdBy ?? record.botId
      const linkId = `link_${randomUUID()}`
      let maxSeq = 0
      for (const [, row] of domain.table('activity_links').entries()) {
        if (row.activityId !== input.activityId) continue
        if (typeof row.seq === 'number' && row.seq > maxSeq) maxSeq = row.seq
      }
      const link: ActivityLinkRecord = {
        linkId,
        seq: maxSeq + 1,
        activityId: input.activityId,
        kind: input.kind,
        value: input.value,
        ...(input.label === undefined ? {} : { label: truncateSummaryBytes(input.label, 512) }),
        createdAt: now,
        createdBy,
      }
      await domain.table('activity_links').put(linkId, link as never)
      await this.appendEventInDomain(domain, {
        activityId: record.activityId,
        botId: record.botId,
        at: now,
        kind: 'activity/linked',
        actor: input.createdBy === undefined ? { kind: 'bot', id: record.botId } : { kind: 'bot', id: input.createdBy },
        ...(input.requestId === undefined ? {} : { requestId: input.requestId }),
        baseRev: record.rev,
        rev: record.rev,
        summary: `linked ${input.kind} ${input.value}`,
        mail: 'none',
      })
      await this.touchRevision(domain, { scope: 'activity', botId: record.botId, activityId: record.activityId })
      return { link: this.linkDto(link), created: true }
    })
  }

  /** Remove one link idempotently on `(activityId, kind, value)`. */
  async unlink(input: UnlinkActivityInput): Promise<{ readonly removed: boolean }> {
    this.validateUnlinkInput(input)
    await this.ensureInitialized()
    return await this.queue.run(async () => {
      const domain = await this.openDomain()
      const record = domain.table('activity_sidecar').get(input.activityId) as unknown as ActivitySidecarRecord | undefined
      if (record === undefined) {
        throw new RemoteError(BOT_ERROR_CODES.notFound, `activity "${input.activityId}" does not exist`, { activityId: input.activityId })
      }
      let foundKey: string | undefined
      for (const [key, row] of domain.table('activity_links').entries()) {
        if (row.activityId === input.activityId && row.kind === input.kind && row.value === input.value) {
          foundKey = key
          break
        }
      }
      if (foundKey === undefined) return { removed: false }
      await domain.table('activity_links').delete(foundKey)
      const now = this.deps.now()
      await this.appendEventInDomain(domain, {
        activityId: record.activityId,
        botId: record.botId,
        at: now,
        kind: 'activity/unlinked',
        actor: input.createdBy === undefined ? { kind: 'bot', id: record.botId } : { kind: 'bot', id: input.createdBy },
        ...(input.requestId === undefined ? {} : { requestId: input.requestId }),
        baseRev: record.rev,
        rev: record.rev,
        summary: `unlinked ${input.kind} ${input.value}`,
        mail: 'none',
      })
      await this.touchRevision(domain, { scope: 'activity', botId: record.botId, activityId: record.activityId })
      return { removed: true }
    })
  }

  /** Read one Activity's links. */
  async listLinks(activityId: string): Promise<readonly ActivityLinkDto[]> {
    await this.ensureInitialized()
    const domain = await this.openDomain()
    return this.linksInDomain(domain, activityId)
  }

  /** Write one usage row collected from a Home/Worker session projection. */
  async appendUsage(input: {
    readonly activityId?: string
    readonly botId: string
    readonly sessionId?: string
    readonly workerRunId?: string
    readonly turnId?: string
    readonly chainId?: string
    readonly roomId?: string
    readonly at: number
    readonly input: number
    readonly output: number
    readonly reasoning?: number
    readonly cacheRead: number
    readonly cacheWrite: number
    readonly toolCalls: number
    readonly costMicros?: number
    readonly currency?: string
  }): Promise<ActivityUsageRecord> {
    await this.ensureInitialized()
    return await this.queue.run(async () => {
      const domain = await this.openDomain()
      const usageId = `usage_${randomUUID()}`
      const record: ActivityUsageRecord = {
        usageId,
        ...(input.activityId === undefined ? {} : { activityId: input.activityId }),
        botId: input.botId,
        ...(input.sessionId === undefined ? {} : { sessionId: input.sessionId }),
        ...(input.workerRunId === undefined ? {} : { workerRunId: input.workerRunId }),
        ...(input.turnId === undefined ? {} : { turnId: input.turnId }),
        ...(input.chainId === undefined ? {} : { chainId: input.chainId }),
        ...(input.roomId === undefined ? {} : { roomId: input.roomId }),
        at: input.at,
        input: Math.max(0, input.input),
        output: Math.max(0, input.output),
        ...(input.reasoning === undefined ? {} : { reasoning: Math.max(0, input.reasoning) }),
        cacheRead: Math.max(0, input.cacheRead),
        cacheWrite: Math.max(0, input.cacheWrite),
        toolCalls: Math.max(0, Math.trunc(input.toolCalls)),
        ...(input.costMicros === undefined ? {} : { costMicros: Math.max(0, input.costMicros) }),
        ...(input.currency === undefined ? {} : { currency: input.currency }),
      }
      await domain.table('activity_usage').put(usageId, record as never)
      await this.touchRevision(domain, { scope: 'bot', botId: input.botId })
      return record
    })
  }

  /** Read usage rows (optionally filtered) for skeleton verification. */
  async listUsage(filter?: { readonly botId?: string; readonly activityId?: string; readonly chainId?: string; readonly roomId?: string }): Promise<readonly ActivityUsageRecord[]> {
    await this.ensureInitialized()
    const domain = await this.openDomain()
    const rows: ActivityUsageRecord[] = []
    for (const [, row] of domain.table('activity_usage').entries()) {
      const record = row as unknown as ActivityUsageRecord
      if (filter?.botId !== undefined && record.botId !== filter.botId) continue
      if (filter?.activityId !== undefined && record.activityId !== filter.activityId) continue
      if (filter?.chainId !== undefined && record.chainId !== filter.chainId) continue
      if (filter?.roomId !== undefined && record.roomId !== filter.roomId) continue
      rows.push(record)
    }
    rows.sort((left, right) => left.at - right.at || left.usageId.localeCompare(right.usageId))
    return rows
  }

  /** Derive Bot row counts from real Activity/Worker state. */
  countsForBot(domain: DshBotsDomain, botId: string): BotCountsDto {
    let needsYou = 0
    let waiting = 0
    let inProgress = 0
    let total = 0
    for (const [, row] of domain.table('activity_sidecar').entries()) {
      if (row.botId !== botId) continue
      total += 1
      if (row.blocker?.kind === 'human') needsYou += 1
      else if (row.blocker?.kind === 'external') waiting += 1
      else if (row.status === 'in_progress') inProgress += 1
    }
    let runningWorkers = 0
    for (const [, run] of domain.table('worker_runs').entries()) {
      if (run.botId !== botId) continue
      if (run.status === 'starting' || run.status === 'running' || run.status === 'waiting') runningWorkers += 1
    }
    return { needsYou, waiting, inProgress, total, runningWorkers }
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

  private linkDto(link: ActivityLinkRecord): ActivityLinkDto {
    return {
      linkId: link.linkId,
      activityId: link.activityId,
      kind: link.kind,
      value: link.value,
      ...(link.label === undefined ? {} : { label: link.label }),
      createdAt: link.createdAt,
      createdBy: link.createdBy,
    }
  }

  private validateLinkInput(input: LinkActivityInput): void {
    if (typeof input.activityId !== 'string' || input.activityId.length === 0) invalid('activityId', 'invalid')
    if (!(ACTIVITY_LINK_KINDS as readonly string[]).includes(input.kind)) invalid('kind', 'invalid')
    if (typeof input.value !== 'string' || input.value.trim().length === 0 || input.value.length > 2048) invalid('value', 'invalid')
    if (input.label !== undefined && (typeof input.label !== 'string' || input.label.length > 512)) invalid('label', 'invalid')
  }

  private validateUnlinkInput(input: UnlinkActivityInput): void {
    if (typeof input.activityId !== 'string' || input.activityId.length === 0) invalid('activityId', 'invalid')
    if (!(ACTIVITY_LINK_KINDS as readonly string[]).includes(input.kind)) invalid('kind', 'invalid')
    if (typeof input.value !== 'string' || input.value.trim().length === 0 || input.value.length > 2048) invalid('value', 'invalid')
  }

  private validateBoardOptions(options: GetBoardOptionsDto | undefined): {
    readonly botId?: string
    readonly limit: number
    readonly offset: number
  } {
    if (options === undefined) return { limit: 50, offset: 0 }
    if (!isRecord(options)) invalid('options', 'must-be-object')
    const allowed = new Set(['botId', 'cursor', 'limit'])
    for (const key of Object.keys(options)) {
      if (!allowed.has(key)) invalid(`options.${key}`, 'unknown-field')
    }
    let botId: string | undefined
    if (options.botId !== undefined) {
      if (typeof options.botId !== 'string' || options.botId.length === 0 || options.botId.length > 200) invalid('botId', 'invalid')
      botId = options.botId
    }
    let limit = 50
    if (options.limit !== undefined) {
      if (typeof options.limit !== 'number' || !Number.isInteger(options.limit) || options.limit < 1 || options.limit > 200) {
        invalid('limit', 'invalid')
      }
      limit = options.limit
    }
    let offset = 0
    if (options.cursor !== undefined) {
      if (typeof options.cursor !== 'string' || options.cursor.length === 0 || options.cursor.length > 512) invalid('cursor', 'invalid')
      offset = decodeCursor(options.cursor)
    }
    return {
      ...(botId === undefined ? {} : { botId }),
      limit,
      offset,
    }
  }

  private async initialize(): Promise<void> {
    const domain = await this.openDomain()
    await this.queue.run(async () => {
      await this.reconcileDomain(domain)
    })
  }

  private async reconcileDomain(domain: DshBotsDomain): Promise<void> {
    const maxRevByActivity = new Map<string, number | undefined>()
    this.eventSeqByActivity.clear()
    for (const [, event] of domain.table('activity_events').entries()) {
      if (event.activityId === undefined) continue
      if (typeof event.seq === 'number' && Number.isInteger(event.seq) && event.seq > 0) {
        const previousSeq = this.eventSeqByActivity.get(event.activityId) ?? 0
        if (event.seq > previousSeq) this.eventSeqByActivity.set(event.activityId, event.seq)
      }
      if (typeof event.rev !== 'number') continue
      const current = maxRevByActivity.get(event.activityId)
      maxRevByActivity.set(event.activityId, current === undefined || event.rev > current ? event.rev : current)
    }
    for (const [, row] of domain.table('activity_sidecar').entries()) {
      const record = row as unknown as ActivitySidecarRecord
      const maxEventRev = maxRevByActivity.get(record.activityId)
      if (maxEventRev !== undefined && maxEventRev === record.rev) continue
      const target = maxEventRev !== undefined && maxEventRev > record.rev ? maxEventRev : record.rev
      if (target > record.rev) {
        await domain.table('activity_sidecar').put(record.activityId, { ...record, rev: target } as never)
      }
      await this.appendEventInDomain(domain, {
        activityId: record.activityId,
        botId: record.botId,
        at: this.deps.now(),
        kind: 'activity/reconciled',
        actor: { kind: 'system' },
        baseRev: record.rev,
        rev: target,
        summary: `reconciled sidecar rev ${record.rev} with event max rev ${maxEventRev === undefined ? 'none' : String(maxEventRev)}`,
        mail: 'none',
      })
    }
  }

  private async openDomain(): Promise<DshBotsDomain> {
    try {
      const domain = await this.deps.ready
      if (this.indexedDomain !== domain) this.indexedDomain = domain
      return domain
    } catch {
      throw new RemoteError(BOT_ERROR_CODES.notReady, 'Matter Bots storage domain is not ready', {
        service: 'storageDomain',
      })
    }
  }
}

/** @deprecated S0 alias kept while callers migrate to BotActivity. */
export type ActivitySidecarRecordLegacy = ActivitySidecarRecord

/** Contract boundary alias used by S0 docs/tests. */
export type { BotActivity as BotActivityContract }
