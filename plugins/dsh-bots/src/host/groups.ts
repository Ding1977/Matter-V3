/**
 * Matter Bots S6: BotGroups room, message, request, and Matter Channel mapping.
 *
 * Rooms are owner-created; each member is an existing Bot whose Home session
 * receives group mentions through the shared wake outbox digest (bounded
 * before/after excerpt, never full room history). Bot-to-bot handoff/peer
 * requests are durable with an idempotent requestId, a bounded retry budget,
 * depth limits, and per-chain budgets recorded in `activity_usage`, and every
 * reached guardrail writes an audit trace in `activity_events`.
 */
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { BOT_ERROR_CODES } from '../shared/error-codes.ts'
import type {
  GroupChainBudgetsDto,
  GroupMessageAuthorDto,
  GroupMessageDeliveryDto,
  GroupMessageDto,
  GroupRequestDto,
  GroupRequestKind,
  GroupRequestState,
  GroupRoomDto,
  GroupRoomSettingsDto,
  GroupRoomSettingsInputDto,
  GroupSendResultDto,
  WakeDigestGroupContextDto,
} from '../shared/remote-types.ts'
import type { ActivityUsageRecord, BotActivity } from './activity.ts'
import type { Config } from './config.ts'
import { resolveCredential } from './credentials.ts'
import type { DshBotsDomain } from './domain.ts'
import { getHostService } from './home-session.ts'
import { HttpMatterChannelClient, type MatterChannelClient } from './matter-channel-client.ts'
import { MatterClientError, type MatterEventFrame } from './matter-client.ts'
import type { BotsLogger, BotsMetrics } from './metrics.ts'
import type { SerialQueue } from './queue.ts'
import { classifyFailure } from './retry.ts'
import type { WakeOutboxRecord, WakeEnqueueInput } from './wake.ts'

/** Hard upper bound for one group message body (UTF-8 bytes). */
export const GROUP_MESSAGE_MAX_BYTES = 8192
/** Characters of message context kept before the addressed mention. */
export const GROUP_EXCERPT_BEFORE_CHARS = 1000
/** Characters of message context kept after the addressed mention. */
export const GROUP_EXCERPT_AFTER_CHARS = 3000
/** Maximum explicit retries for one failed/unknown group request. */
export const GROUP_REQUEST_MAX_RETRIES = 3
/** Default forwarding timeout before a `sending` request becomes `unknown`. */
export const GROUP_REQUEST_SEND_TIMEOUT_MS = 30_000
/** Default max request depth when neither room nor config overrides it. */
export const GROUP_REQUEST_MAX_DEPTH = 4

/** One room member used for mention name resolution. */
export interface GroupMentionMember {
  readonly id: string
  readonly name: string
}

/** One ambiguous `@name` that matched multiple room members. */
export interface GroupAmbiguousMention {
  readonly token: string
  readonly candidateBotIds: readonly string[]
}

/** Parsed mention result for one text plus optional explicit mentions. */
export interface ParsedGroupMentions {
  readonly mentionedBotIds: readonly string[]
  readonly ambiguous: readonly GroupAmbiguousMention[]
  readonly unknown: readonly string[]
  readonly explicitUnknown: readonly string[]
  readonly explicitAmbiguous: readonly GroupAmbiguousMention[]
  /** First code-point offset of each resolved bot mention in the text. */
  readonly positions: ReadonlyMap<string, number>
}

/** Bounded before/after excerpt around a mention. */
export interface BoundedMentionExcerpt {
  readonly excerpt: string
  readonly beforeChars: number
  readonly afterChars: number
  readonly truncatedBefore: boolean
  readonly truncatedAfter: boolean
}

/** Stored room record (complete fields on writes; old placeholder rows normalize on read). */
interface GroupRoomRecord {
  readonly roomId: string
  readonly name: string
  readonly memberBotIds?: readonly string[]
  readonly channelId?: string
  readonly settings?: GroupRoomSettingsDto
  readonly createdBy?: string
  readonly createdAt: number
  readonly updatedAt: number
  readonly rev?: number
}

interface GroupMessageRecord {
  readonly messageId: string
  readonly roomId: string
  readonly seq: number
  readonly senderId?: string
  readonly threadId?: string
  readonly author?: GroupMessageAuthorDto
  readonly text?: string
  readonly mentions?: readonly string[]
  readonly followUps?: 'steer' | 'queue'
  readonly effectiveFollowUps?: 'steer' | 'queue'
  readonly replyTo?: string
  readonly requestId?: string
  readonly chainId?: string
  readonly depth?: number
  readonly ambiguousMentions?: readonly string[]
  readonly deliveredTo?: readonly GroupMessageDeliveryDto[]
  readonly createdAt: number
}

interface GroupRequestRecord {
  readonly requestId: string
  readonly roomId: string
  readonly fromBotId: string
  readonly toBotId: string
  readonly kind: GroupRequestKind
  readonly state: GroupRequestState
  readonly payload?: string
  readonly depth: number
  readonly chainId: string
  readonly retries: number
  readonly messageId?: string
  readonly lastError?: string
  readonly createdAt: number
  readonly updatedAt: number
  readonly rev: number
}

interface GroupMatterLinkRecord {
  readonly linkId: string
  readonly roomId: string
  readonly direction?: 'out' | 'in'
  readonly matterChannelId?: string
  readonly matterMessageId?: string
  readonly roomMessageId?: string
  readonly createdAt: number
}

interface BotRowLike {
  readonly id?: string
  readonly name?: string
  readonly homeSessionId?: string
  readonly paused?: boolean
  readonly archivedAt?: number
  readonly matters?: { readonly memberId?: string; readonly channelIds?: readonly string[] }
}

/** Result of one outbound Matter Channel mapping attempt. */
export interface GroupMatterOutboundResult {
  readonly linked: boolean
  readonly matterChannelId?: string
  readonly matterMessageId?: string
  readonly errorCode?: string
}

/** Input accepted when creating one room. */
export interface CreateGroupRoomInput {
  readonly name: string
  readonly memberBotIds: readonly string[]
  readonly channelId?: string
  readonly settings?: GroupRoomSettingsInputDto
  readonly createdBy?: string
}

/** Partial update accepted when changing one room. */
export interface UpdateGroupRoomInput {
  readonly roomId: string
  readonly patch: {
    readonly name?: string
    readonly memberBotIds?: readonly string[]
    readonly channelId?: string | null
    readonly settings?: GroupRoomSettingsInputDto
  }
  readonly expectedRev?: number
}

/** Input accepted when sending one room message (owner, system, or bot). */
export interface SendGroupMessageInput {
  readonly roomId: string
  readonly author: GroupMessageAuthorDto
  readonly text: string
  readonly mentions?: readonly string[]
  readonly followUps?: 'steer' | 'queue'
  readonly threadId?: string
  readonly replyTo?: string
  readonly requestId?: string
  readonly chainId?: string
  readonly depth?: number
  /** Inbound Matter messages skip outbound channel post mapping. */
  readonly skipMatterOutbound?: boolean
}

/** Input accepted when creating one bot-to-bot request. */
export interface RequestBotInput {
  readonly roomId: string
  readonly fromBotId: string
  readonly toBotId: string
  readonly text: string
  readonly requestId: string
  readonly kind: GroupRequestKind
}

/** Input accepted when ingesting one inbound channel message. */
export interface IngestInboundInput {
  readonly roomId: string
  readonly channelId: string
  readonly matterMessageId: string
  readonly matterSeq: number
  readonly senderId?: string
  readonly senderName?: string
  readonly replyToMatterMessageId?: string
  readonly bodyMd: string
}

/** Dependencies of the BotGroups service. */
export interface BotGroupsDeps {
  readonly ready: Promise<DshBotsDomain>
  readonly now: () => number
  readonly config: Config
  readonly queue: SerialQueue
  readonly activity: BotActivity
  readonly wake: {
    enqueue(input: WakeEnqueueInput): Promise<{ readonly outbox: WakeOutboxRecord; readonly created: boolean }>
  }
  readonly metrics?: BotsMetrics
  readonly logger?: BotsLogger
  /** Injected Matter channel client override for deterministic tests. */
  readonly channelClient?: MatterChannelClient
  readonly resolveCredential?: (ref: string) => Promise<string | undefined> | string | undefined
  readonly fetch?: typeof globalThis.fetch
  readonly requestTimeoutMs?: number
  readonly requestSendTimeoutMs?: number
  /** Optional running-state override for steer eligibility. */
  readonly isBotRunning?: (botId: string) => Promise<boolean> | boolean
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function invalid(field: string, reason: string, extra: Record<string, unknown> = {}): never {
  throw new RemoteError(BOT_ERROR_CODES.invalid, `invalid ${field}: ${reason}`, {
    field,
    reason,
    ...extra,
  } as never)
}

function notFound(message: string, details: Record<string, unknown>): never {
  throw new RemoteError(BOT_ERROR_CODES.notFound, message, details as never)
}

function forbidden(reason: string): never {
  throw new RemoteError(BOT_ERROR_CODES.forbidden, `group access refused: ${reason}`, { reason })
}

function limitExceeded(reason: string, details: Record<string, unknown> = {}): never {
  throw new RemoteError(BOT_ERROR_CODES.limitExceeded, `group guardrail refused: ${reason}`, {
    reason,
    ...details,
  } as never)
}

function isControlChar(value: string): boolean {
  return /[\u0000-\u001f\u007f]/.test(value)
}

function validateRoomName(value: unknown): string {
  if (typeof value !== 'string') invalid('name', 'invalid')
  const name = value.trim()
  if (name.length === 0 || name.length > 120 || isControlChar(name)) invalid('name', 'invalid')
  return name
}

function validateChannelId(value: unknown): string {
  if (typeof value !== 'string') invalid('channelId', 'invalid')
  const trimmed = value.trim()
  if (!/^CHN-\d+$/.test(trimmed)) invalid('channelId', 'invalid')
  return trimmed
}

function validateRequestId(value: unknown): string {
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > 200 || isControlChar(value)) {
    invalid('requestId', 'invalid')
  }
  return value
}

function validateChatText(value: unknown, field: string): string {
  if (typeof value !== 'string') invalid(field, 'invalid')
  if (value.trim().length === 0) invalid(field, 'empty')
  if (Buffer.byteLength(value, 'utf8') > GROUP_MESSAGE_MAX_BYTES) invalid(field, 'text-too-large')
  return value
}

function truncateUtf8Bytes(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text
  let out = ''
  for (const ch of text) {
    if (Buffer.byteLength(out + ch, 'utf8') > maxBytes) break
    out += ch
  }
  return out
}

function normalizeChainBudgets(value: unknown): GroupChainBudgetsDto | undefined {
  if (value === null || value === undefined) return undefined
  if (!isRecord(value)) invalid('settings.chainBudgets', 'invalid')
  const pick = (key: 'maxTokens' | 'maxToolCalls' | 'maxCostMicros', integer: boolean): number | undefined => {
    const raw = value[key]
    if (raw === undefined) return undefined
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0 || (integer && !Number.isInteger(raw))) {
      invalid(`settings.chainBudgets.${key}`, 'invalid')
    }
    return raw
  }
  const maxTokens = pick('maxTokens', false)
  const maxToolCalls = pick('maxToolCalls', true)
  const maxCostMicros = pick('maxCostMicros', false)
  if (maxTokens === undefined && maxToolCalls === undefined && maxCostMicros === undefined) return undefined
  return {
    ...(maxTokens === undefined ? {} : { maxTokens }),
    ...(maxToolCalls === undefined ? {} : { maxToolCalls }),
    ...(maxCostMicros === undefined ? {} : { maxCostMicros }),
  }
}

function normalizeRoomSettings(
  input: GroupRoomSettingsInputDto | undefined,
  fallback: { readonly replyMode: 'mentions' | 'all'; readonly maxRequestDepth: number; readonly chainBudgets?: GroupChainBudgetsDto },
): GroupRoomSettingsDto {
  const raw = input === undefined ? {} : isRecord(input) ? input : invalid('settings', 'invalid')
  const replyModeRaw = (raw as GroupRoomSettingsInputDto).replyMode
  if (replyModeRaw !== undefined && replyModeRaw !== 'mentions' && replyModeRaw !== 'all') invalid('settings.replyMode', 'invalid')
  const replyMode = replyModeRaw ?? fallback.replyMode
  const maxDepthRaw = (raw as GroupRoomSettingsInputDto).maxRequestDepth
  if (maxDepthRaw !== undefined && (typeof maxDepthRaw !== 'number' || !Number.isInteger(maxDepthRaw) || maxDepthRaw < 0 || maxDepthRaw > 100)) {
    invalid('settings.maxRequestDepth', 'invalid')
  }
  const maxRequestDepth = maxDepthRaw ?? fallback.maxRequestDepth
  const hasChainBudgets = Object.prototype.hasOwnProperty.call(raw, 'chainBudgets')
  const chainBudgets = hasChainBudgets
    ? normalizeChainBudgets((raw as GroupRoomSettingsInputDto).chainBudgets)
    : normalizeChainBudgets(fallback.chainBudgets)
  return {
    replyMode,
    maxRequestDepth,
    ...(chainBudgets === undefined ? {} : { chainBudgets }),
  }
}

function normalizeRoomRecord(raw: GroupRoomRecord): GroupRoomDto {
  const settings = normalizeRoomSettings(undefined, {
    replyMode: raw.settings?.replyMode ?? 'mentions',
    maxRequestDepth: raw.settings?.maxRequestDepth ?? GROUP_REQUEST_MAX_DEPTH,
    ...(raw.settings?.chainBudgets === undefined ? {} : { chainBudgets: raw.settings.chainBudgets }),
  })
  const merged: GroupRoomSettingsDto = {
    replyMode: settings.replyMode,
    maxRequestDepth: settings.maxRequestDepth,
    ...(raw.settings?.chainBudgets === undefined ? {} : { chainBudgets: raw.settings.chainBudgets }),
  }
  return {
    roomId: raw.roomId,
    name: raw.name,
    memberBotIds: [...(raw.memberBotIds ?? [])],
    ...(raw.channelId === undefined || raw.channelId.length === 0 ? {} : { channelId: raw.channelId }),
    settings: merged,
    ...(raw.createdBy === undefined ? {} : { createdBy: raw.createdBy }),
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt,
    rev: raw.rev ?? 1,
  }
}

/** Whether a bot output text is the quiet reply marker and must not be forwarded. */
export function isQuietGroupReply(text: string): boolean {
  const trimmed = text.trim()
  if (trimmed === 'NO_REPLY') return true
  return /^(?:\*\*|__)NO_REPLY(?:\*\*|__)$/.test(trimmed)
}

/**
 * Build a bounded excerpt around the first occurrence of `mention` in `text`.
 * At most {@link GROUP_EXCERPT_BEFORE_CHARS} characters precede the mention and
 * at most {@link GROUP_EXCERPT_AFTER_CHARS} follow it.
 */
export function buildBoundedMentionExcerpt(
  text: string,
  mention?: string,
  options: { readonly beforeChars?: number; readonly afterChars?: number } = {},
): BoundedMentionExcerpt {
  const beforeMax = Math.max(0, options.beforeChars ?? GROUP_EXCERPT_BEFORE_CHARS)
  const afterMax = Math.max(0, options.afterChars ?? GROUP_EXCERPT_AFTER_CHARS)
  const chars = Array.from(text)
  const mentionChars = mention === undefined || mention.length === 0 ? [] : Array.from(mention)
  let start = 0
  if (mentionChars.length > 0) {
    const lowered = chars.map(ch => ch.toLocaleLowerCase())
    const needle = mentionChars.map(ch => ch.toLocaleLowerCase())
    for (let index = 0; index + needle.length <= lowered.length; index += 1) {
      let matched = true
      for (let offset = 0; offset < needle.length; offset += 1) {
        if (lowered[index + offset] !== needle[offset]) {
          matched = false
          break
        }
      }
      if (matched) {
        start = index
        break
      }
    }
  }
  const beforeStart = Math.max(0, start - beforeMax)
  const before = chars.slice(beforeStart, start)
  const afterEnd = Math.min(chars.length, start + afterMax)
  const after = chars.slice(start, afterEnd)
  return {
    excerpt: before.join('') + after.join(''),
    beforeChars: before.length,
    afterChars: after.length,
    truncatedBefore: beforeStart > 0,
    truncatedAfter: afterEnd < chars.length,
  }
}

function resolveMentionToken(token: string, members: readonly GroupMentionMember[]): string[] {
  const cleaned = token.startsWith('@') ? token.slice(1) : token
  if (cleaned.length === 0) return []
  const byId = members.filter(member => member.id === cleaned)
  if (byId.length > 0) return byId.map(member => member.id)
  const lowered = cleaned.toLocaleLowerCase()
  const byName = members.filter(member => member.name.trim().toLocaleLowerCase() === lowered)
  return byName.map(member => member.id)
}

function isCjkEnding(ch: string | undefined): boolean {
  return ch !== undefined && /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}]/u.test(ch)
}

function isMentionBoundary(next: string | undefined, last: string | undefined): boolean {
  if (next === undefined) return true
  if (/[\s,.:;!?()[\]{}，、。：；！？）】]/u.test(next)) return true
  if (isCjkEnding(last)) return true
  return false
}

/**
 * Resolve mentions in message text plus optional explicit mentions by Bot id
 * or unique display name; ambiguous names never resolve to any member.
 */
export function parseGroupMentions(
  text: string,
  members: readonly GroupMentionMember[],
  explicit?: readonly string[],
): ParsedGroupMentions {
  const mentioned = new Set<string>()
  const ambiguous: GroupAmbiguousMention[] = []
  const unknown: string[] = []
  const explicitUnknown: string[] = []
  const explicitAmbiguous: GroupAmbiguousMention[] = []
  const positions = new Map<string, number>()

  const addResolved = (id: string, start?: number): void => {
    mentioned.add(id)
    if (start !== undefined && !positions.has(id)) positions.set(id, start)
  }

  for (const tokenRaw of explicit ?? []) {
    if (typeof tokenRaw !== 'string') continue
    const token = tokenRaw.trim()
    if (token.length === 0) continue
    const ids = resolveMentionToken(token, members)
    if (ids.length === 1 && ids[0] !== undefined) {
      addResolved(ids[0])
    } else if (ids.length > 1) {
      const entry = { token, candidateBotIds: ids }
      explicitAmbiguous.push(entry)
      ambiguous.push(entry)
    } else {
      explicitUnknown.push(token)
      unknown.push(token)
    }
  }

  const chars = Array.from(text)
  const lowers = chars.map(ch => ch.toLocaleLowerCase())
  const mentionAt: number[] = []
  for (let index = 0; index < chars.length; index += 1) {
    if (chars[index] !== '@') continue
    const previous = index === 0 ? undefined : chars[index - 1]
    if (previous !== undefined && /[\p{L}\p{N}_.@\\/=-]/u.test(previous)) continue
    mentionAt.push(index)
  }
  for (const at of mentionAt) {
    const rest = lowers.slice(at + 1)
    if (rest.length === 0) continue
    let bestLength = 0
    let bestIds: string[] = []
    const consider = (rawKey: string, botId: string): void => {
      const keyChars = Array.from(rawKey.toLocaleLowerCase())
      if (keyChars.length === 0 || keyChars.length > rest.length) return
      for (let offset = 0; offset < keyChars.length; offset += 1) {
        if (keyChars[offset] !== rest[offset]) return
      }
      const last = chars[at + keyChars.length]
      const next = chars[at + 1 + keyChars.length]
      if (!isMentionBoundary(next, last)) return
      if (keyChars.length > bestLength) {
        bestLength = keyChars.length
        bestIds = [botId]
      } else if (keyChars.length === bestLength && !bestIds.includes(botId)) {
        bestIds.push(botId)
      }
    }
    for (const member of members) {
      consider(member.id, member.id)
      consider(member.name.trim(), member.id)
    }
    if (bestIds.length === 1 && bestIds[0] !== undefined) {
      addResolved(bestIds[0], at)
      continue
    }
    if (bestIds.length > 1) {
      const token = '@' + chars.slice(at + 1, at + 1 + bestLength).join('')
      if (!ambiguous.some(entry => entry.token === token)) ambiguous.push({ token, candidateBotIds: bestIds })
      continue
    }
    // Unknown @word up to the next whitespace/separator.
    let end = at + 1
    while (end < chars.length && !/[\s,.:;!?()[\]{}]/u.test(chars[end] ?? '')) end += 1
    unknown.push(chars.slice(at, end).join(''))
  }

  return {
    mentionedBotIds: [...mentioned],
    ambiguous,
    unknown,
    explicitUnknown,
    explicitAmbiguous,
    positions,
  }
}

/** Per-record counter key for a room's monotonic seq. */
export function groupCounterStorageKey(name: string): string {
  if (/^[a-zA-Z0-9_-]+$/.test(name)) return name
  return `cnt_${Buffer.from(name, 'utf8').toString('base64url')}`
}

function toMessageAuthor(row: GroupMessageRecord): GroupMessageAuthorDto {
  if (row.author !== undefined) return row.author
  return { kind: 'bot', id: row.senderId ?? 'unknown' }
}

function messageMentions(row: GroupMessageRecord): readonly string[] {
  return [...(row.mentions ?? [])]
}

/** BotGroups service: rooms, messages, requests, guardrails, and Matter Channel mapping. */
export class BotGroups {
  private readonly logger?: BotsLogger
  private readonly metrics?: BotsMetrics
  private channelClient: MatterChannelClient | undefined
  private readonly requestTimeoutMs: number
  private readonly sendTimeoutMs: number

  /**
   * @param ctx - owning Cordis context for optional host services.
   * @param deps - durable domain, clock, config, queue, Activity, wake, and optional overrides.
   */
  constructor(private readonly ctx: Context, private readonly deps: BotGroupsDeps) {
    this.logger = deps.logger ?? (ctx as unknown as { readonly logger?: BotsLogger }).logger
    this.metrics = deps.metrics
    this.channelClient = deps.channelClient
    this.requestTimeoutMs = deps.requestTimeoutMs ?? 15_000
    this.sendTimeoutMs = deps.requestSendTimeoutMs ?? GROUP_REQUEST_SEND_TIMEOUT_MS
  }

  private now(): number {
    return this.deps.now()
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
    const parts = [`dsh-bots groups ${event}`]
    for (const key of ['roomId', 'messageId', 'requestId', 'botId', 'state', 'code']) {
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
      // Logging must never fail a group operation.
    }
  }

  private async recordRejection(domain: DshBotsDomain, input: {
    readonly botId: string
    readonly roomId: string
    readonly requestId?: string
    readonly chainId?: string
    readonly reason: string
    readonly summary: string
  }): Promise<void> {
    const at = this.now()
    await this.deps.activity.appendEvent(domain, {
      botId: input.botId,
      at,
      kind: 'activity/note',
      actor: { kind: 'system' },
      ...(input.requestId === undefined ? {} : { requestId: input.requestId }),
      summary: truncateUtf8Bytes(input.summary, 2048),
      mail: 'none',
    })
    if (input.roomId.length > 0) {
      await this.deps.activity.touchRevision(domain, { scope: 'group' })
    }
    this.metrics?.increment('group_requests_rejected', 1, { reason: input.reason })
    this.log('warn', 'request-rejected', {
      roomId: input.roomId,
      requestId: input.requestId,
      botId: input.botId,
      code: input.reason,
    })
  }

  /** List all rooms in creation order. */
  async listRooms(): Promise<readonly GroupRoomDto[]> {
    await this.deps.activity.ensureInitialized()
    const domain = await this.openDomain()
    const rooms: GroupRoomDto[] = []
    for (const [, row] of domain.table('group_rooms').entries()) {
      rooms.push(normalizeRoomRecord(row as unknown as GroupRoomRecord))
    }
    rooms.sort((left, right) => left.createdAt - right.createdAt || left.roomId.localeCompare(right.roomId))
    return rooms
  }

  /** Read one room or reject with `bots/not-found`. */
  async getRoom(roomId: string): Promise<GroupRoomDto> {
    const room = await this.readRoom(roomId)
    return normalizeRoomRecord(room)
  }

  private async readRoom(roomId: string): Promise<GroupRoomRecord> {
    if (typeof roomId !== 'string' || roomId.length === 0 || roomId.length > 200) invalid('roomId', 'invalid')
    await this.deps.activity.ensureInitialized()
    const domain = await this.openDomain()
    const row = domain.table('group_rooms').get(roomId) as unknown as GroupRoomRecord | undefined
    if (row === undefined) notFound(`group room "${roomId}" does not exist`, { roomId })
    return row
  }

  private requireRoomMember(room: GroupRoomRecord, botId: string, context: 'access' | 'target' = 'access'): void {
    const members = room.memberBotIds ?? []
    if (!members.includes(botId)) {
      forbidden(context === 'target' ? 'target-not-member' : 'not-room-member')
    }
  }

  private async requireBotsExist(domain: DshBotsDomain, botIds: readonly string[], field: string): Promise<string[]> {
    const unique: string[] = []
    const seen = new Set<string>()
    for (const raw of botIds) {
      if (typeof raw !== 'string' || raw.trim().length === 0 || raw.length > 200 || isControlChar(raw)) {
        invalid(field, 'invalid')
      }
      if (seen.has(raw)) continue
      seen.add(raw)
      const bot = domain.table('bots').get(raw) as unknown as BotRowLike | undefined
      if (bot === undefined) invalid(field, 'unknown-bot')
      unique.push(raw)
    }
    return unique
  }

  /** Create one room as the owner. */
  async createRoom(input: CreateGroupRoomInput): Promise<GroupRoomDto> {
    const name = validateRoomName(input.name)
    if (!Array.isArray(input.memberBotIds) || input.memberBotIds.length === 0) invalid('memberBotIds', 'empty')
    const channelId = input.channelId === undefined ? undefined : validateChannelId(input.channelId)
    const fallback = {
      replyMode: this.deps.config.groups.replyMode ?? 'mentions',
      maxRequestDepth: this.deps.config.groups.maxRequestDepth ?? GROUP_REQUEST_MAX_DEPTH,
      ...(this.deps.config.groups.chainBudgets === undefined ? {} : { chainBudgets: this.deps.config.groups.chainBudgets }),
    }
    const settings = normalizeRoomSettings(input.settings, fallback)
    await this.deps.activity.ensureInitialized()
    return await this.deps.queue.run(async () => {
      const domain = await this.openDomain()
      const memberBotIds = await this.requireBotsExist(domain, input.memberBotIds, 'memberBotIds')
      const at = this.now()
      const roomId = `room_${randomUUID()}`
      const record: GroupRoomRecord = {
        roomId,
        name,
        memberBotIds,
        ...(channelId === undefined ? {} : { channelId }),
        settings,
        createdBy: input.createdBy ?? 'owner',
        createdAt: at,
        updatedAt: at,
        rev: 1,
      }
      await domain.table('group_rooms').put(roomId, record as never)
      await this.deps.activity.touchRevision(domain, { scope: 'group' })
      return normalizeRoomRecord(record)
    })
  }

  /** Update one room's name, members, channel binding, or settings with optimistic rev. */
  async updateRoom(input: UpdateGroupRoomInput): Promise<GroupRoomDto> {
    return await this.deps.queue.run(async () => {
      const domain = await this.openDomain()
      const current = domain.table('group_rooms').get(input.roomId) as unknown as GroupRoomRecord | undefined
      if (current === undefined) notFound(`group room "${input.roomId}" does not exist`, { roomId: input.roomId })
      const currentRev = current.rev ?? 1
      if (input.expectedRev !== undefined && input.expectedRev !== currentRev) {
        throw new RemoteError(BOT_ERROR_CODES.conflict, 'group room rev is stale', {
          rev: currentRev,
          entity: 'group_room',
          roomId: input.roomId,
        } as never)
      }
      const patch = input.patch
      const name = patch.name === undefined ? current.name : validateRoomName(patch.name)
      const memberBotIds = patch.memberBotIds === undefined
        ? [...(current.memberBotIds ?? [])]
        : await this.requireBotsExist(domain, patch.memberBotIds, 'memberBotIds')
      if (memberBotIds.length === 0) invalid('memberBotIds', 'empty')
      let channelId = current.channelId
      if (patch.channelId === null) channelId = undefined
      else if (patch.channelId !== undefined) channelId = validateChannelId(patch.channelId)
      const fallback = {
        replyMode: current.settings?.replyMode ?? this.deps.config.groups.replyMode ?? 'mentions',
        maxRequestDepth: current.settings?.maxRequestDepth ?? this.deps.config.groups.maxRequestDepth ?? GROUP_REQUEST_MAX_DEPTH,
        ...(current.settings?.chainBudgets === undefined ? {} : { chainBudgets: current.settings.chainBudgets }),
      }
      const settings = patch.settings === undefined
        ? normalizeRoomSettings(undefined, fallback)
        : normalizeRoomSettings(patch.settings, fallback)
      const at = this.now()
      const next: GroupRoomRecord = {
        ...current,
        name,
        memberBotIds,
        ...(channelId === undefined ? {} : { channelId }),
        settings,
        updatedAt: at,
        rev: currentRev + 1,
      }
      if (channelId === undefined) delete (next as { channelId?: string }).channelId
      await domain.table('group_rooms').put(input.roomId, next as never)
      await this.deps.activity.touchRevision(domain, { scope: 'group' })
      return normalizeRoomRecord(next)
    })
  }

  private async mentionMembers(domain: DshBotsDomain, room: GroupRoomRecord): Promise<GroupMentionMember[]> {
    const members: GroupMentionMember[] = []
    for (const botId of room.memberBotIds ?? []) {
      const bot = domain.table('bots').get(botId) as unknown as BotRowLike | undefined
      members.push({ id: botId, name: typeof bot?.name === 'string' && bot.name.length > 0 ? bot.name : botId })
    }
    return members
  }

  private isAgentRunning(agent: unknown): boolean {
    if (!isRecord(agent)) return false
    if (agent.running === true) return true
    const status = typeof agent.status === 'string' ? agent.status.toLowerCase() : ''
    return status === 'running' || status === 'busy' || status === 'working' || status === 'active'
  }

  private async checkBotRunning(botId: string): Promise<boolean> {
    if (this.deps.isBotRunning !== undefined) return await this.deps.isBotRunning(botId)
    const domain = await this.openDomain()
    const bot = domain.table('bots').get(botId) as unknown as BotRowLike | undefined
    const sessionId = typeof bot?.homeSessionId === 'string' && bot.homeSessionId.length > 0 ? bot.homeSessionId : undefined
    if (sessionId === undefined) return false
    const agents = getHostService<{ get?(id: string): unknown }>(this.ctx, 'agents')
    if (agents?.get === undefined) return false
    try {
      return this.isAgentRunning(agents.get(sessionId))
    } catch {
      return false
    }
  }

  private async findParentMessage(domain: DshBotsDomain, roomId: string, botId: string): Promise<GroupMessageRecord | undefined> {
    let best: GroupMessageRecord | undefined
    for (const [, row] of domain.table('group_messages').entries()) {
      const message = row as unknown as GroupMessageRecord
      if (message.roomId !== roomId) continue
      const mentioned = (message.mentions ?? []).includes(botId)
      const delivered = (message.deliveredTo ?? []).some(delivery => delivery.botId === botId)
      if (!mentioned && !delivered) continue
      if (best === undefined || message.seq > best.seq) best = message
    }
    return best
  }

  private async allocateRoomSeq(domain: DshBotsDomain, roomId: string, at: number): Promise<number> {
    const name = `room:${roomId}`
    const key = groupCounterStorageKey(name)
    const existing = domain.table('counters').get(key) as unknown as { readonly value?: number } | undefined
    const current = typeof existing?.value === 'number' && Number.isInteger(existing.value) && existing.value >= 0
      ? existing.value
      : 0
    const next = current + 1
    await domain.table('counters').put(key, { name, value: next, updatedAt: at } as never)
    return next
  }

  private async allocateMessageId(): Promise<string> {
    return `gm_${randomUUID()}`
  }

  private async toMessageDto(domain: DshBotsDomain, row: GroupMessageRecord): Promise<GroupMessageDto> {
    const outLink = this.findMatterLink(domain, { direction: 'out', roomMessageId: row.messageId })
    const author = toMessageAuthor(row)
    return {
      messageId: row.messageId,
      roomId: row.roomId,
      ...(row.threadId === undefined ? {} : { threadId: row.threadId }),
      seq: row.seq,
      author,
      text: row.text ?? '',
      mentions: messageMentions(row),
      followUps: row.followUps ?? 'queue',
      ...(row.effectiveFollowUps === undefined ? {} : { effectiveFollowUps: row.effectiveFollowUps }),
      ...(row.replyTo === undefined ? {} : { replyTo: row.replyTo }),
      ...(row.requestId === undefined ? {} : { requestId: row.requestId }),
      ...(row.chainId === undefined ? {} : { chainId: row.chainId }),
      ...(row.depth === undefined ? {} : { depth: row.depth }),
      createdAt: row.createdAt,
      deliveredTo: [...(row.deliveredTo ?? [])],
      ...(row.ambiguousMentions === undefined || row.ambiguousMentions.length === 0 ? {} : { ambiguousMentions: row.ambiguousMentions }),
      ...(outLink === undefined
        ? {}
        : {
            matter: {
              linked: true,
              ...(outLink.matterChannelId === undefined ? {} : { matterChannelId: outLink.matterChannelId }),
              ...(outLink.matterMessageId === undefined ? {} : { matterMessageId: outLink.matterMessageId }),
            },
          }),
    }
  }

  private findMatterLink(
    domain: DshBotsDomain,
    query: { readonly direction?: 'out' | 'in'; readonly matterMessageId?: string; readonly roomMessageId?: string },
  ): GroupMatterLinkRecord | undefined {
    for (const [, row] of domain.table('group_matter_links').entries()) {
      const link = row as unknown as GroupMatterLinkRecord
      if (query.direction !== undefined && link.direction !== query.direction) continue
      if (query.matterMessageId !== undefined && link.matterMessageId !== query.matterMessageId) continue
      if (query.roomMessageId !== undefined && link.roomMessageId !== query.roomMessageId) continue
      return link
    }
    return undefined
  }

  private triggerTargets(input: {
    readonly room: GroupRoomRecord
    readonly author: GroupMessageAuthorDto
    readonly resolvedMentions: readonly string[]
    readonly ambiguous: readonly GroupAmbiguousMention[]
  }): readonly string[] {
    const members = input.room.memberBotIds ?? []
    const authorId = input.author.kind === 'bot' ? input.author.id : undefined
    const eligible = members.filter(memberId => memberId !== authorId)
    if (input.resolvedMentions.length > 0) {
      return [...new Set(input.resolvedMentions.filter(id => members.includes(id) && id !== authorId))]
    }
    if (input.ambiguous.length > 0) return []
    const replyMode = input.room.settings?.replyMode ?? this.deps.config.groups.replyMode ?? 'mentions'
    if (replyMode === 'all') return eligible
    return []
  }

  private expandExplicitMentions(
    parsed: ParsedGroupMentions,
    domain: DshBotsDomain,
    room: GroupRoomRecord,
    explicit: readonly string[],
  ): void {
    if (parsed.explicitAmbiguous.length > 0) invalid('mentions', 'ambiguous-mention')
    for (const token of parsed.explicitUnknown) {
      const cleaned = token.startsWith('@') ? token.slice(1) : token
      let existingBot = false
      for (const [, row] of domain.table('bots').entries()) {
        const bot = row as unknown as BotRowLike
        if (bot.id === cleaned || bot.name === cleaned) {
          existingBot = true
          break
        }
      }
      if (existingBot && !(room.memberBotIds ?? []).includes(cleaned)) forbidden('mention-not-member')
      invalid('mentions', 'unknown-mention')
    }
    void explicit
  }

  private buildGroupDigestItem(input: {
    readonly room: GroupRoomRecord
    readonly message: GroupMessageRecord
    readonly author: GroupMessageAuthorDto
    readonly targetBotId: string
    readonly text: string
    readonly mentionToken?: string
    readonly mentionStart?: number
    readonly chainId?: string
    readonly depth?: number
    readonly followUps: 'steer' | 'queue'
  }): WakeEnqueueInput['digestItem'] {
    const excerpt = buildBoundedMentionExcerpt(input.text, input.mentionToken)
    const authorLabel = input.author.name !== undefined && input.author.name.length > 0
      ? input.author.name
      : `${input.author.kind}:${input.author.id}`
    const context: WakeDigestGroupContextDto = {
      roomId: input.room.roomId,
      messageId: input.message.messageId,
      seq: input.message.seq,
      ...(input.message.threadId === undefined ? {} : { threadId: input.message.threadId }),
      author: authorLabel,
      ...(input.mentionToken === undefined ? {} : { mention: input.mentionToken }),
      excerpt: excerpt.excerpt,
      excerptBeforeChars: excerpt.beforeChars,
      excerptAfterChars: excerpt.afterChars,
      ...(input.chainId === undefined ? {} : { chainId: input.chainId }),
      ...(input.depth === undefined ? {} : { depth: input.depth }),
      followUps: input.followUps,
      ...(input.message.replyTo === undefined ? {} : { replyTo: input.message.replyTo }),
    }
    const fact = truncateUtf8Bytes(
      `Group room "${input.room.name}" (${input.room.roomId}) message #${input.message.seq} from ${authorLabel}: ${excerpt.excerpt}`,
      280,
    )
    const idempotencyKey = `group:${input.room.roomId}:msg:${input.message.messageId}:bot:${input.targetBotId}`
    return {
      kind: 'group-mention',
      fact,
      requiredAction: `Review this group message; use bot_group_send or a bot_group_ask/handoff when needed. Reply ${'NO_REPLY'} if nothing should be shared.`,
      idempotencyKey,
      groupContext: context,
    }
  }

  private async deliverMessage(input: {
    readonly room: GroupRoomRecord
    readonly message: GroupMessageRecord
    readonly author: GroupMessageAuthorDto
    readonly targetBotIds: readonly string[]
    readonly text: string
    readonly parsed: ParsedGroupMentions
    readonly effectiveFollowUps: 'steer' | 'queue'
  }): Promise<void> {
    for (const targetBotId of input.targetBotIds) {
      const mentionStart = input.parsed.positions.get(targetBotId)
      const mentionToken = mentionStart === undefined ? undefined : this.findMentionToken(input.text, input.parsed, targetBotId)
      const digestItem = this.buildGroupDigestItem({
        room: input.room,
        message: input.message,
        author: input.author,
        targetBotId,
        text: input.text,
        ...(mentionToken === undefined ? {} : { mentionToken }),
        ...(mentionStart === undefined ? {} : { mentionStart }),
        ...(input.message.chainId === undefined ? {} : { chainId: input.message.chainId }),
        ...(input.message.depth === undefined ? {} : { depth: input.message.depth }),
        followUps: input.effectiveFollowUps,
      })
      try {
        await this.deps.wake.enqueue({
          botId: targetBotId,
          kind: 'group-mention',
          idempotencyKey: digestItem.idempotencyKey ?? `group:${input.room.roomId}:msg:${input.message.messageId}:bot:${targetBotId}`,
          followUps: input.effectiveFollowUps,
          digestItem,
        })
      } catch (error) {
        const classification = classifyFailure(error)
        this.log('warn', 'deliver-failed', {
          roomId: input.room.roomId,
          messageId: input.message.messageId,
          botId: targetBotId,
          code: classification.code,
        })
      }
    }
  }

  private findMentionToken(text: string, parsed: ParsedGroupMentions, botId: string): string | undefined {
    const start = parsed.positions.get(botId)
    if (start === undefined) return undefined
    const chars = Array.from(text)
    let end = start + 1
    while (end < chars.length && !/[\s,.:;!?()[\]{}，、。：；！？）】]/u.test(chars[end] ?? '')) end += 1
    return chars.slice(start, end).join('')
  }

  /**
   * Send one room message as owner, system, or a Bot member. Bot quiet replies
   * (`NO_REPLY`) are suppressed without writing a room message or Matter post.
   */
  async sendMessage(input: SendGroupMessageInput): Promise<GroupSendResultDto> {
    if (input.author.kind !== 'owner' && input.author.kind !== 'bot' && input.author.kind !== 'system') {
      invalid('author.kind', 'invalid')
    }
    if (typeof input.author.id !== 'string' || input.author.id.length === 0) invalid('author.id', 'invalid')
    const text = validateChatText(input.text, 'text')
    if (input.followUps !== undefined && input.followUps !== 'queue' && input.followUps !== 'steer') {
      invalid('followUps', 'invalid')
    }
    if (input.author.kind === 'bot' && isQuietGroupReply(text)) {
      return { quiet: true, effectiveFollowUps: 'queue', deliveredTo: [], ambiguousMentions: [] }
    }
    const mentionsInput = input.mentions
    if (mentionsInput !== undefined && (!Array.isArray(mentionsInput) || mentionsInput.length > 50)) invalid('mentions', 'invalid')
    await this.deps.activity.ensureInitialized()

    const prepared = await this.deps.queue.run(async () => {
      const domain = await this.openDomain()
      const room = domain.table('group_rooms').get(input.roomId) as unknown as GroupRoomRecord | undefined
      if (room === undefined) notFound(`group room "${input.roomId}" does not exist`, { roomId: input.roomId })
      if (input.author.kind === 'bot') this.requireRoomMember(room, input.author.id, 'access')
      const authorBotRow = input.author.kind === 'bot'
        ? domain.table('bots').get(input.author.id) as unknown as BotRowLike | undefined
        : undefined
      const author: GroupMessageAuthorDto = {
        kind: input.author.kind,
        id: input.author.id,
        ...(input.author.name !== undefined
          ? { name: input.author.name }
          : input.author.kind === 'bot' && typeof authorBotRow?.name === 'string'
            ? { name: authorBotRow.name }
            : {}),
      }
      const members = await this.mentionMembers(domain, room)
      const parsed = parseGroupMentions(text, members, mentionsInput)
      this.expandExplicitMentions(parsed, domain, room, mentionsInput ?? [])
      let replyToRecord: GroupMessageRecord | undefined
      if (input.replyTo !== undefined) {
        const candidate = domain.table('group_messages').get(input.replyTo) as unknown as GroupMessageRecord | undefined
        if (candidate === undefined || candidate.roomId !== room.roomId) invalid('replyTo', 'invalid')
        replyToRecord = candidate
      }
      const parent = replyToRecord ?? (input.author.kind === 'bot'
        ? await this.findParentMessage(domain, room.roomId, input.author.id)
        : undefined)
      const messageId = await this.allocateMessageId()
      const at = this.now()
      const depth = input.depth ?? (parent === undefined ? (input.author.kind === 'bot' ? 1 : 0) : (parent.depth ?? 0) + 1)
      const chainId = input.chainId ?? parent?.chainId ?? `msg:${messageId}`
      const seq = await this.allocateRoomSeq(domain, room.roomId, at)
      const requestedFollowUps = input.followUps ?? 'queue'
      const targets = this.triggerTargets({ room, author, resolvedMentions: parsed.mentionedBotIds, ambiguous: parsed.ambiguous })
      let effectiveFollowUps: 'steer' | 'queue' = requestedFollowUps
      if (requestedFollowUps === 'steer') {
        if (targets.length === 0) {
          effectiveFollowUps = 'queue'
        } else {
          let allRunning = true
          for (const targetId of targets) {
            if (!(await this.checkBotRunning(targetId))) {
              allRunning = false
              break
            }
          }
          effectiveFollowUps = allRunning ? 'steer' : 'queue'
        }
      }
      const ambiguousTokens = parsed.ambiguous.map(entry => entry.token)
      const record: GroupMessageRecord = {
        messageId,
        roomId: room.roomId,
        seq,
        senderId: author.id,
        ...(input.threadId === undefined ? {} : { threadId: input.threadId }),
        author,
        text,
        mentions: [...parsed.mentionedBotIds],
        followUps: requestedFollowUps,
        effectiveFollowUps,
        ...(input.replyTo === undefined ? {} : { replyTo: input.replyTo }),
        ...(input.requestId === undefined ? {} : { requestId: input.requestId }),
        chainId,
        depth,
        ...(ambiguousTokens.length === 0 ? {} : { ambiguousMentions: ambiguousTokens }),
        deliveredTo: [],
        createdAt: at,
      }
      await domain.table('group_messages').put(messageId, record as never)
      await this.deps.activity.touchRevision(domain, { scope: 'group' })
      return {
        room,
        message: record,
        author,
        text,
        parsed,
        targets,
        effectiveFollowUps,
        ambiguousTokens,
        skipMatterOutbound: input.skipMatterOutbound === true,
      }
    })

    await this.deliverMessage({
      room: prepared.room,
      message: prepared.message,
      author: prepared.author,
      targetBotIds: prepared.targets,
      text: prepared.text,
      parsed: prepared.parsed,
      effectiveFollowUps: prepared.effectiveFollowUps,
    })

    let matterInfo: GroupMessageDto['matter']
    if (!prepared.skipMatterOutbound) {
      const outbound = await this.syncOutboundMessage(prepared.message.messageId)
      if (outbound.linked) {
        matterInfo = {
          linked: true,
          ...(outbound.matterChannelId === undefined ? {} : { matterChannelId: outbound.matterChannelId }),
          ...(outbound.matterMessageId === undefined ? {} : { matterMessageId: outbound.matterMessageId }),
        }
      } else if (outbound.errorCode !== undefined) {
        matterInfo = { linked: false, errorCode: outbound.errorCode }
      }
    }
    const domain = await this.openDomain()
    const stored = domain.table('group_messages').get(prepared.message.messageId) as unknown as GroupMessageRecord | undefined
    const dtoBase = await this.toMessageDto(domain, stored ?? prepared.message)
    const messageDto: GroupMessageDto = {
      ...dtoBase,
      ...(matterInfo === undefined ? {} : { matter: matterInfo }),
    }
    return {
      quiet: false,
      message: messageDto,
      effectiveFollowUps: prepared.effectiveFollowUps,
      deliveredTo: messageDto.deliveredTo,
      ambiguousMentions: [...prepared.ambiguousTokens],
    }
  }

  /**
   * Best-effort idempotent outbound Matter Channel mirror: `requestId` is
   * `room:<roomId>:msg:<seq>`, and the resulting link is recorded once.
   */
  async syncOutboundMessage(messageId: string): Promise<GroupMatterOutboundResult> {
    await this.deps.activity.ensureInitialized()
    const domain = await this.openDomain()
    const message = domain.table('group_messages').get(messageId) as unknown as GroupMessageRecord | undefined
    if (message === undefined) notFound(`group message "${messageId}" does not exist`, { roomId: '', messageId } as never)
    const room = domain.table('group_rooms').get(message.roomId) as unknown as GroupRoomRecord | undefined
    if (room === undefined) notFound(`group room "${message.roomId}" does not exist`, { roomId: message.roomId })
    const channelId = room.channelId
    if (channelId === undefined || channelId.length === 0) return { linked: false }
    const existing = this.findMatterLink(domain, { direction: 'out', roomMessageId: message.messageId })
    if (existing !== undefined) {
      return {
        linked: true,
        matterChannelId: existing.matterChannelId ?? channelId,
        ...(existing.matterMessageId === undefined ? {} : { matterMessageId: existing.matterMessageId }),
      }
    }
    let client: MatterChannelClient | undefined
    try {
      client = await this.getChannelClient()
    } catch {
      client = undefined
    }
    if (client === undefined) {
      const baseUrl = (this.deps.config.matter.baseUrl ?? '').trim()
      if (baseUrl.length === 0 && this.deps.channelClient === undefined) return { linked: false }
      return { linked: false, matterChannelId: channelId, errorCode: 'matter-not-ready' }
    }
    const requestId = `room:${message.roomId}:msg:${message.seq}`
    try {
      const posted = await client.postMessage({ channelId, bodyMd: message.text ?? '', requestId })
      return await this.deps.queue.run(async () => {
        const writeDomain = await this.openDomain()
        const linkedNow = this.findMatterLink(writeDomain, { direction: 'out', roomMessageId: message.messageId })
        if (linkedNow !== undefined) {
          return {
            linked: true,
            matterChannelId: linkedNow.matterChannelId ?? channelId,
            ...(linkedNow.matterMessageId === undefined ? {} : { matterMessageId: linkedNow.matterMessageId }),
          }
        }
        const at = this.now()
        const link: GroupMatterLinkRecord = {
          linkId: `gml_${randomUUID()}`,
          roomId: message.roomId,
          direction: 'out',
          matterChannelId: channelId,
          matterMessageId: posted.id,
          roomMessageId: message.messageId,
          createdAt: at,
        }
        await writeDomain.table('group_matter_links').put(link.linkId, link as never)
        await this.deps.activity.touchRevision(writeDomain, { scope: 'group' })
        this.metrics?.increment('group_matter_outbound')
        return { linked: true, matterChannelId: channelId, matterMessageId: posted.id }
      })
    } catch (error) {
      const errorCode = error instanceof MatterClientError
        ? error.code
        : isRecord(error) && typeof error.code === 'string'
          ? error.code
          : 'matter-post-failed'
      this.log('warn', 'matter-outbound-failed', {
        roomId: message.roomId,
        messageId: message.messageId,
        code: errorCode,
      })
      return { linked: false, matterChannelId: channelId, errorCode }
    }
  }

  private async getChannelClient(): Promise<MatterChannelClient | undefined> {
    if (this.channelClient !== undefined) return this.channelClient
    const baseUrl = (this.deps.config.matter.baseUrl ?? '').trim()
    if (baseUrl.length === 0) return undefined
    const token = await resolveCredential(this.ctx, this.deps.config.matter.credentialRef, this.deps.resolveCredential)
    if (token === undefined) return undefined
    this.channelClient = new HttpMatterChannelClient({
      baseUrl,
      token: async () => await resolveCredential(this.ctx, this.deps.config.matter.credentialRef, this.deps.resolveCredential),
      ...(this.deps.fetch === undefined ? {} : { fetch: this.deps.fetch }),
      requestTimeoutMs: this.requestTimeoutMs,
    })
    return this.channelClient
  }

  /** Handle one inbound `channel/*` SSE frame matched by `group_rooms.channelId`. */
  async handleMatterChannelFrame(frame: MatterEventFrame): Promise<void> {
    if (!frame.type.startsWith('channel/')) return
    if (frame.type !== 'channel/message') return
    const channelIdRaw = frame.fields?.channelId?.to
    const channelId = typeof channelIdRaw === 'string' && channelIdRaw.length > 0 ? channelIdRaw : undefined
    if (channelId === undefined) return
    await this.deps.activity.ensureInitialized()
    const domain = await this.openDomain()
    let targetRoom: GroupRoomRecord | undefined
    for (const [, row] of domain.table('group_rooms').entries()) {
      const room = row as unknown as GroupRoomRecord
      if (room.channelId === channelId) {
        targetRoom = room
        break
      }
    }
    if (targetRoom === undefined) return
    const fields = frame.fields ?? {}
    const messageIdRaw = fields.messageId?.to
    const matterMessageId = typeof messageIdRaw === 'string' && messageIdRaw.length > 0 ? messageIdRaw : frame.entityId
    if (matterMessageId.length === 0) return
    if (this.findMatterLink(domain, { direction: 'in', matterMessageId }) !== undefined) return
    if (this.findMatterLink(domain, { direction: 'out', matterMessageId }) !== undefined) return
    const seqRaw = fields.seq?.to
    const matterSeq = typeof seqRaw === 'number' && Number.isFinite(seqRaw) ? Math.max(0, Math.trunc(seqRaw)) : 0
    const senderIdRaw = fields.senderId?.to
    const senderId = typeof senderIdRaw === 'string' && senderIdRaw.length > 0 ? senderIdRaw : undefined
    const replyToRaw = fields.replyToMessageId?.to
    const replyToMatterMessageId = typeof replyToRaw === 'string' && replyToRaw.length > 0 ? replyToRaw : undefined
    let bodyMd: string | undefined = typeof fields.bodyMd?.to === 'string' ? fields.bodyMd?.to : undefined
    if (bodyMd === undefined) {
      const client = await this.getChannelClient()
      if (client === undefined) {
        throw new MatterClientError('matter/not-ready', 'Matter channel client is not available', { retryable: false })
      }
      let found: { readonly id: string; readonly bodyMd: string } | undefined
      try {
        const since = matterSeq > 0 ? matterSeq - 1 : 0
        const page = await client.readMessages({ channelId, since, limit: 1 })
        found = page.messages.find(message => message.id === matterMessageId)
        if (found === undefined) {
          const wide = await client.readMessages({ channelId, since: 0, limit: 100 })
          found = wide.messages.find(message => message.id === matterMessageId)
        }
      } catch (error) {
        if (error instanceof MatterClientError) throw error
        throw new MatterClientError('matter/unavailable', 'Matter channel message read failed', { retryable: true, causeCode: 'channel-read-failed' })
      }
      if (found === undefined) {
        throw new MatterClientError('matter/unavailable', 'Matter channel message body was not readable', {
          retryable: true,
          causeCode: 'channel-message-missing',
        })
      }
      bodyMd = found.bodyMd
    }
    await this.ingestInboundMessage({
      roomId: targetRoom.roomId,
      channelId,
      matterMessageId,
      matterSeq,
      ...(senderId === undefined ? {} : { senderId }),
      ...(replyToMatterMessageId === undefined ? {} : { replyToMatterMessageId }),
      bodyMd,
    })
  }

  /** Convert one inbound Matter Channel message into a room message with a direction=in link. */
  async ingestInboundMessage(input: IngestInboundInput): Promise<GroupSendResultDto | undefined> {
    if (typeof input.matterMessageId !== 'string' || input.matterMessageId.length === 0) invalid('matterMessageId', 'invalid')
    const text = truncateUtf8Bytes(input.bodyMd, GROUP_MESSAGE_MAX_BYTES)
    await this.deps.activity.ensureInitialized()
    const prepared = await this.deps.queue.run(async () => {
      const domain = await this.openDomain()
      const room = domain.table('group_rooms').get(input.roomId) as unknown as GroupRoomRecord | undefined
      if (room === undefined) notFound(`group room "${input.roomId}" does not exist`, { roomId: input.roomId })
      if (room.channelId !== input.channelId) return undefined
      if (this.findMatterLink(domain, { direction: 'in', matterMessageId: input.matterMessageId }) !== undefined) return undefined
      if (this.findMatterLink(domain, { direction: 'out', matterMessageId: input.matterMessageId }) !== undefined) return undefined
      let author: GroupMessageAuthorDto = {
        kind: input.senderId === 'system' ? 'system' : input.senderId === undefined ? 'system' : 'owner',
        id: input.senderId ?? 'matter',
        ...(input.senderName === undefined ? {} : { name: input.senderName }),
      }
      if (input.senderId !== undefined) {
        for (const [, row] of domain.table('bots').entries()) {
          const bot = row as unknown as BotRowLike
          if (bot.id === input.senderId || bot.matters?.memberId === input.senderId) {
            if (typeof bot.id === 'string' && (room.memberBotIds ?? []).includes(bot.id)) {
              author = {
                kind: 'bot',
                id: bot.id,
                ...(typeof bot.name === 'string' && bot.name.length > 0 ? { name: bot.name } : {}),
              }
            }
            break
          }
        }
      }
      let replyToRoomMessageId: string | undefined
      if (input.replyToMatterMessageId !== undefined) {
        for (const [, row] of domain.table('group_matter_links').entries()) {
          const link = row as unknown as GroupMatterLinkRecord
          if (link.matterMessageId === input.replyToMatterMessageId && link.roomMessageId !== undefined) {
            replyToRoomMessageId = link.roomMessageId
            break
          }
        }
      }
      const members = await this.mentionMembers(domain, room)
      const parsed = parseGroupMentions(text, members)
      const at = this.now()
      const messageId = await this.allocateMessageId()
      const parent = replyToRoomMessageId === undefined
        ? undefined
        : domain.table('group_messages').get(replyToRoomMessageId) as unknown as GroupMessageRecord | undefined
      const depth = parent === undefined ? (author.kind === 'bot' ? 1 : 0) : (parent.depth ?? 0) + 1
      const chainId = parent?.chainId ?? `msg:${messageId}`
      const seq = await this.allocateRoomSeq(domain, room.roomId, at)
      const targets = this.triggerTargets({ room, author, resolvedMentions: parsed.mentionedBotIds, ambiguous: parsed.ambiguous })
      const ambiguousTokens = parsed.ambiguous.map(entry => entry.token)
      const record: GroupMessageRecord = {
        messageId,
        roomId: room.roomId,
        seq,
        senderId: author.id,
        author,
        text,
        mentions: [...parsed.mentionedBotIds],
        followUps: 'queue',
        effectiveFollowUps: 'queue',
        ...(replyToRoomMessageId === undefined ? {} : { replyTo: replyToRoomMessageId }),
        chainId,
        depth,
        ...(ambiguousTokens.length === 0 ? {} : { ambiguousMentions: ambiguousTokens }),
        deliveredTo: [],
        createdAt: at,
      }
      await domain.table('group_messages').put(messageId, record as never)
      const link: GroupMatterLinkRecord = {
        linkId: `gml_${randomUUID()}`,
        roomId: room.roomId,
        direction: 'in',
        matterChannelId: input.channelId,
        matterMessageId: input.matterMessageId,
        roomMessageId: messageId,
        createdAt: at,
      }
      await domain.table('group_matter_links').put(link.linkId, link as never)
      await this.deps.activity.touchRevision(domain, { scope: 'group' })
      this.metrics?.increment('group_matter_inbound')
      return { room, message: record, author, text, parsed, targets, ambiguousTokens }
    })
    if (prepared === undefined) return undefined
    await this.deliverMessage({
      room: prepared.room,
      message: prepared.message,
      author: prepared.author,
      targetBotIds: prepared.targets,
      text: prepared.text,
      parsed: prepared.parsed,
      effectiveFollowUps: 'queue',
    })
    const domain = await this.openDomain()
    const stored = domain.table('group_messages').get(prepared.message.messageId) as unknown as GroupMessageRecord | undefined
    const message = await this.toMessageDto(domain, stored ?? prepared.message)
    return {
      quiet: false,
      message,
      effectiveFollowUps: 'queue',
      deliveredTo: message.deliveredTo,
      ambiguousMentions: [...prepared.ambiguousTokens],
    }
  }

  private chainUsage(rows: readonly ActivityUsageRecord[]): { tokens: number; toolCalls: number; costMicros: number } {
    let tokens = 0
    let toolCalls = 0
    let costMicros = 0
    for (const row of rows) {
      tokens += (row.input ?? 0) + (row.output ?? 0) + (row.reasoning ?? 0) + (row.cacheRead ?? 0) + (row.cacheWrite ?? 0)
      toolCalls += row.toolCalls ?? 0
      costMicros += row.costMicros ?? 0
    }
    return { tokens, toolCalls, costMicros }
  }

  private checkChainBudget(
    room: GroupRoomRecord,
    chainId: string,
    usage: readonly ActivityUsageRecord[],
  ): { readonly reason: string; readonly summary: string } | undefined {
    const budgets = room.settings?.chainBudgets ?? this.deps.config.groups.chainBudgets
    if (budgets === undefined) return undefined
    const total = this.chainUsage(usage)
    if (budgets.maxTokens !== undefined && total.tokens > budgets.maxTokens) {
      return {
        reason: 'chain-budget-exceeded',
        summary: `group request rejected for chain ${chainId}: maxTokens ${budgets.maxTokens} exceeded (used ${total.tokens})`,
      }
    }
    if (budgets.maxToolCalls !== undefined && total.toolCalls + 1 > budgets.maxToolCalls) {
      return {
        reason: 'chain-budget-exceeded',
        summary: `group request rejected for chain ${chainId}: maxToolCalls ${budgets.maxToolCalls} exceeded (used ${total.toolCalls})`,
      }
    }
    if (budgets.maxCostMicros !== undefined && total.costMicros > budgets.maxCostMicros) {
      return {
        reason: 'chain-budget-exceeded',
        summary: `group request rejected for chain ${chainId}: maxCostMicros ${budgets.maxCostMicros} exceeded (used ${total.costMicros})`,
      }
    }
    return undefined
  }

  /**
   * Create or retry one bot-to-bot peer ask or handoff. The request starts in
   * `sending`; a successful outbox enqueue transitions it to `sent`, a
   * retryable/unknown transport failure to `unknown` (no automatic retry), and
   * a permanent failure to `failed`. `requestId` is idempotent; failed/unknown
   * requests may be explicitly retried at most three times.
   */
  async requestBot(input: RequestBotInput): Promise<GroupRequestDto> {
    const requestId = validateRequestId(input.requestId)
    if (input.kind !== 'peer' && input.kind !== 'handoff') invalid('kind', 'invalid')
    const text = validateChatText(input.text, input.kind === 'peer' ? 'question' : 'task')
    await this.deps.activity.ensureInitialized()

    type Phase = {
      readonly state: 'existing' | 'retry' | 'fresh'
      readonly request: GroupRequestRecord
      readonly message?: GroupMessageRecord
      readonly room: GroupRoomRecord
      readonly toBotId: string
      readonly fromBotId: string
      readonly retryAttempt: number
      readonly dto?: GroupRequestDto
    }

    const phase = await this.deps.queue.run(async (): Promise<Phase> => {
      const domain = await this.openDomain()
      const room = domain.table('group_rooms').get(input.roomId) as unknown as GroupRoomRecord | undefined
      if (room === undefined) notFound(`group room "${input.roomId}" does not exist`, { roomId: input.roomId })
      this.requireRoomMember(room, input.fromBotId, 'access')
      this.requireRoomMember(room, input.toBotId, 'target')
      if (input.fromBotId === input.toBotId) invalid('toBotId', 'self-request')
      const fromBotRow = domain.table('bots').get(input.fromBotId) as unknown as BotRowLike | undefined
      const fromName = typeof fromBotRow?.name === 'string' && fromBotRow.name.length > 0 ? fromBotRow.name : input.fromBotId
      const existing = domain.table('group_requests').get(requestId) as unknown as GroupRequestRecord | undefined
      const at = this.now()
      if (existing !== undefined) {
        if (existing.roomId !== input.roomId || existing.fromBotId !== input.fromBotId || existing.toBotId !== input.toBotId || existing.kind !== input.kind
          || (existing.payload !== undefined && existing.payload !== text)) {
          throw new RemoteError(BOT_ERROR_CODES.conflict, 'requestId was already used with different parameters', {
            requestId,
            entity: 'group_request',
          })
        }
        if (existing.state === 'done' || existing.state === 'sent') {
          return {
            state: 'existing',
            request: existing,
            room,
            toBotId: input.toBotId,
            fromBotId: input.fromBotId,
            retryAttempt: existing.retries,
            dto: this.requestDto(existing),
          }
        }
        if (existing.state === 'sending') {
          throw new RemoteError(BOT_ERROR_CODES.conflict, 'group request is still sending', {
            requestId,
            entity: 'group_request',
          })
        }
        // failed or unknown -> explicit bounded retry.
        if (existing.retries >= GROUP_REQUEST_MAX_RETRIES) {
          await this.recordRejection(domain, {
            botId: input.fromBotId,
            roomId: room.roomId,
            requestId,
            chainId: existing.chainId,
            reason: 'retry-limit-exceeded',
            summary: `group request ${requestId} rejected: retry limit ${GROUP_REQUEST_MAX_RETRIES} exceeded`,
          })
          limitExceeded('retry-limit-exceeded', { requestId })
        }
        const usage = await this.deps.activity.listUsage({ chainId: existing.chainId })
        const budgetReject = this.checkChainBudget(room, existing.chainId, usage)
        if (budgetReject !== undefined) {
          await this.recordRejection(domain, {
            botId: input.fromBotId,
            roomId: room.roomId,
            requestId,
            chainId: existing.chainId,
            reason: budgetReject.reason,
            summary: budgetReject.summary,
          })
          limitExceeded(budgetReject.reason, { requestId, chainId: existing.chainId })
        }
        const retryAttempt = existing.retries + 1
        const next: GroupRequestRecord = {
          ...existing,
          state: 'sending',
          retries: retryAttempt,
          updatedAt: at,
          rev: existing.rev + 1,
        }
        delete (next as { lastError?: string }).lastError
        await domain.table('group_requests').put(requestId, next as never)
        const message = existing.messageId === undefined
          ? undefined
          : domain.table('group_messages').get(existing.messageId) as unknown as GroupMessageRecord | undefined
        await this.deps.activity.touchRevision(domain, { scope: 'group' })
        return {
          state: 'retry',
          request: next,
          ...(message === undefined ? {} : { message }),
          room,
          toBotId: input.toBotId,
          fromBotId: input.fromBotId,
          retryAttempt,
        }
      }

      const parent = await this.findParentMessage(domain, room.roomId, input.fromBotId)
      const depth = parent === undefined ? 1 : (parent.depth ?? 0) + 1
      const chainId = parent?.chainId ?? requestId
      const maxDepth = room.settings?.maxRequestDepth ?? this.deps.config.groups.maxRequestDepth ?? GROUP_REQUEST_MAX_DEPTH
      if (depth > maxDepth) {
        await this.recordRejection(domain, {
          botId: input.fromBotId,
          roomId: room.roomId,
          requestId,
          chainId,
          reason: 'max-request-depth',
          summary: `group request ${requestId} rejected: depth ${depth} exceeds maxRequestDepth ${maxDepth} (chain ${chainId})`,
        })
        limitExceeded('max-request-depth', { requestId, depth, chainId })
      }
      const usage = await this.deps.activity.listUsage({ chainId })
      const budgetReject = this.checkChainBudget(room, chainId, usage)
      if (budgetReject !== undefined) {
        await this.recordRejection(domain, {
          botId: input.fromBotId,
          roomId: room.roomId,
          requestId,
          chainId,
          reason: budgetReject.reason,
          summary: budgetReject.summary,
        })
        limitExceeded(budgetReject.reason, { requestId, chainId })
      }
      const messageId = await this.allocateMessageId()
      const seq = await this.allocateRoomSeq(domain, room.roomId, at)
      const message: GroupMessageRecord = {
        messageId,
        roomId: room.roomId,
        seq,
        senderId: input.fromBotId,
        author: { kind: 'bot', id: input.fromBotId, name: fromName },
        text,
        mentions: [input.toBotId],
        followUps: 'queue',
        effectiveFollowUps: 'queue',
        requestId,
        chainId,
        depth,
        deliveredTo: [],
        createdAt: at,
      }
      await domain.table('group_messages').put(messageId, message as never)
      const request: GroupRequestRecord = {
        requestId,
        roomId: room.roomId,
        fromBotId: input.fromBotId,
        toBotId: input.toBotId,
        kind: input.kind,
        state: 'sending',
        payload: text,
        depth,
        chainId,
        retries: 0,
        messageId,
        createdAt: at,
        updatedAt: at,
        rev: 1,
      }
      await domain.table('group_requests').put(requestId, request as never)
      await this.deps.activity.touchRevision(domain, { scope: 'group' })
      return {
        state: 'fresh',
        request,
        message,
        room,
        toBotId: input.toBotId,
        fromBotId: input.fromBotId,
        retryAttempt: 0,
      }
    })

    if (phase.state === 'existing') return phase.dto as GroupRequestDto
    const message = phase.message
    if (message === undefined) {
      // Retry without an original message row (should not happen for S6 rows): fail adjacently.
      return await this.finishRequestState(phase.request, 'failed', 'message-missing')
    }
    const idempotencyKey = phase.state === 'retry'
      ? `group:${phase.room.roomId}:request:${requestId}:retry:${phase.retryAttempt}`
      : `group:${phase.room.roomId}:msg:${message.messageId}:bot:${phase.toBotId}`
    const digestItem = this.buildGroupDigestItem({
      room: phase.room,
      message,
      author: toMessageAuthor(message),
      targetBotId: phase.toBotId,
      text: message.text ?? text,
      mentionToken: `@${phase.toBotId}`,
      chainId: message.chainId,
      ...(message.depth === undefined ? {} : { depth: message.depth }),
      followUps: 'queue',
    })
    const deliveredDigest: WakeEnqueueInput['digestItem'] = {
      ...digestItem,
      idempotencyKey,
      requiredAction: `A peer ${input.kind === 'peer' ? 'question' : 'handoff task'} was sent to your Bot in group room "${phase.room.name}". Reply in the room when done and acknowledge request ${requestId}.`,
    }
    let outcome: 'sent' | 'failed' | 'unknown' = 'sent'
    let lastError: string | undefined
    try {
      await this.deps.wake.enqueue({
        botId: phase.toBotId,
        kind: 'group-mention',
        idempotencyKey,
        followUps: 'queue',
        digestItem: deliveredDigest,
      })
    } catch (error) {
      const classification = classifyFailure(error)
      outcome = classification.retryable ? 'unknown' : 'failed'
      lastError = classification.code
    }
    await this.recordChainUsage({
      botId: phase.fromBotId,
      chainId: phase.request.chainId,
      roomId: phase.room.roomId,
      requestId,
      at: this.now(),
      toolCalls: 1,
    })
    const updated = await this.finishRequestState(phase.request, outcome, lastError, message.messageId)
    return updated
  }

  private async finishRequestState(
    request: GroupRequestRecord,
    state: GroupRequestState,
    lastError?: string,
    messageId?: string,
  ): Promise<GroupRequestDto> {
    return await this.deps.queue.run(async () => {
      const domain = await this.openDomain()
      const at = this.now()
      const next: GroupRequestRecord = {
        ...request,
        ...(messageId === undefined ? {} : { messageId }),
        state,
        ...(lastError === undefined ? {} : { lastError }),
        updatedAt: at,
        rev: request.rev + 1,
      }
      if (lastError === undefined) delete (next as { lastError?: string }).lastError
      await domain.table('group_requests').put(request.requestId, next as never)
      if (state !== 'sent') {
        await this.deps.activity.appendEvent(domain, {
          botId: request.fromBotId,
          at,
          kind: 'activity/note',
          actor: { kind: 'system' },
          requestId: request.requestId,
          summary: `group request ${request.requestId} state=${state}${lastError === undefined ? '' : ` code=${lastError}`}`,
          mail: 'none',
        })
      }
      await this.deps.activity.touchRevision(domain, { scope: 'group' })
      return this.requestDto(next)
    })
  }

  private requestDto(record: GroupRequestRecord): GroupRequestDto {
    return {
      requestId: record.requestId,
      roomId: record.roomId,
      fromBotId: record.fromBotId,
      toBotId: record.toBotId,
      kind: record.kind,
      state: record.state,
      ...(record.payload === undefined ? {} : { payload: record.payload }),
      depth: record.depth,
      chainId: record.chainId,
      retries: record.retries,
      ...(record.messageId === undefined ? {} : { messageId: record.messageId }),
      ...(record.lastError === undefined ? {} : { lastError: record.lastError }),
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      rev: record.rev,
    }
  }

  /** Acknowledge a target Bot's confirmation/result and move the request to `done`. */
  async acknowledgeRequest(groupRequestId: string, options: { readonly byBotId?: string; readonly result?: string } = {}): Promise<GroupRequestDto> {
    const requestId = validateRequestId(groupRequestId)
    return await this.deps.queue.run(async () => {
      const domain = await this.openDomain()
      const current = domain.table('group_requests').get(requestId) as unknown as GroupRequestRecord | undefined
      if (current === undefined) notFound(`group request "${requestId}" does not exist`, { requestId } as never)
      if (options.byBotId !== undefined && current.toBotId !== options.byBotId) forbidden('not-request-target')
      if (options.byBotId === undefined && options.result === undefined) {
        // Owner acknowledgement is allowed as the local owner.
      }
      if (current.state === 'done') return this.requestDto(current)
      if (current.state === 'sending') {
        throw new RemoteError(BOT_ERROR_CODES.locked, 'group request is still sending', { reason: 'request-sending' })
      }
      const at = this.now()
      const next: GroupRequestRecord = {
        ...current,
        state: 'done',
        updatedAt: at,
        rev: current.rev + 1,
      }
      delete (next as { lastError?: string }).lastError
      await domain.table('group_requests').put(requestId, next as never)
      await this.deps.activity.appendEvent(domain, {
        botId: current.fromBotId,
        at,
        kind: 'activity/note',
        actor: { kind: 'bot', id: options.byBotId ?? current.toBotId },
        requestId,
        summary: truncateUtf8Bytes(
          `group request ${requestId} done${options.result === undefined || options.result.length === 0 ? '' : `: ${options.result}`}`,
          2048,
        ),
        mail: 'none',
      })
      await this.deps.activity.touchRevision(domain, { scope: 'group' })
      return this.requestDto(next)
    })
  }

  /** Move timed-out `sending` requests to `unknown` without automatic retry. */
  async sweepStaleRequests(nowArg?: number): Promise<number> {
    const now = nowArg ?? this.now()
    return await this.deps.queue.run(async () => {
      const domain = await this.openDomain()
      let moved = 0
      for (const [key, row] of [...domain.table('group_requests').entries()]) {
        const request = row as unknown as GroupRequestRecord
        if (request.state !== 'sending') continue
        if (now - request.updatedAt < this.sendTimeoutMs) continue
        const next: GroupRequestRecord = {
          ...request,
          state: 'unknown',
          lastError: 'send-timeout',
          updatedAt: now,
          rev: request.rev + 1,
        }
        await domain.table('group_requests').put(key, next as never)
        await this.deps.activity.appendEvent(domain, {
          botId: request.fromBotId,
          at: now,
          kind: 'activity/note',
          actor: { kind: 'system' },
          requestId: request.requestId,
          summary: `group request ${request.requestId} timed out and became unknown (no automatic retry)`,
          mail: 'none',
        })
        moved += 1
      }
      if (moved > 0) await this.deps.activity.touchRevision(domain, { scope: 'group' })
      return moved
    })
  }

  /** Read group requests, optionally filtered by room or state. */
  async listRequests(options: { readonly roomId?: string; readonly state?: GroupRequestState; readonly limit?: number } = {}): Promise<readonly GroupRequestDto[]> {
    await this.deps.activity.ensureInitialized()
    const domain = await this.openDomain()
    const rows: GroupRequestDto[] = []
    for (const [, row] of domain.table('group_requests').entries()) {
      const request = row as unknown as GroupRequestRecord
      if (options.roomId !== undefined && request.roomId !== options.roomId) continue
      if (options.state !== undefined && request.state !== options.state) continue
      rows.push(this.requestDto(request))
    }
    rows.sort((left, right) => right.updatedAt - left.updatedAt || right.requestId.localeCompare(left.requestId))
    const limit = options.limit === undefined ? rows.length : Math.max(1, Math.min(500, options.limit))
    return rows.slice(0, limit)
  }

  /** Read room messages, newest last, optionally filtered by thread and minimum seq. */
  async listMessages(options: {
    readonly roomId: string
    readonly threadId?: string
    readonly sinceSeq?: number
    readonly limit?: number
  }): Promise<readonly GroupMessageDto[]> {
    if (typeof options.roomId !== 'string' || options.roomId.length === 0) invalid('roomId', 'invalid')
    const limit = options.limit === undefined ? 100 : Math.max(1, Math.min(500, Math.trunc(options.limit)))
    await this.deps.activity.ensureInitialized()
    const domain = await this.openDomain()
    const room = domain.table('group_rooms').get(options.roomId) as unknown as GroupRoomRecord | undefined
    if (room === undefined) notFound(`group room "${options.roomId}" does not exist`, { roomId: options.roomId })
    const records: GroupMessageRecord[] = []
    for (const [, row] of domain.table('group_messages').entries()) {
      const message = row as unknown as GroupMessageRecord
      if (message.roomId !== options.roomId) continue
      if (options.threadId !== undefined && message.threadId !== options.threadId) continue
      if (options.sinceSeq !== undefined && message.seq <= options.sinceSeq) continue
      records.push(message)
    }
    records.sort((left, right) => left.seq - right.seq || left.createdAt - right.createdAt)
    const sliced = records.slice(-limit)
    const dtos: GroupMessageDto[] = []
    for (const record of sliced) dtos.push(await this.toMessageDto(domain, record))
    return dtos
  }

  /** Record token / tool / cost usage attributed to one request chain. */
  async recordChainUsage(input: {
    readonly botId: string
    readonly chainId: string
    readonly roomId: string
    readonly requestId?: string
    readonly at?: number
    readonly input?: number
    readonly output?: number
    readonly reasoning?: number
    readonly cacheRead?: number
    readonly cacheWrite?: number
    readonly toolCalls?: number
    readonly costMicros?: number
    readonly currency?: string
  }): Promise<ActivityUsageRecord> {
    return await this.deps.activity.appendUsage({
      botId: input.botId,
      chainId: input.chainId,
      roomId: input.roomId,
      ...(input.requestId === undefined ? {} : { turnId: `group:${input.requestId}` }),
      at: input.at ?? this.now(),
      input: input.input ?? 0,
      output: input.output ?? 0,
      ...(input.reasoning === undefined ? {} : { reasoning: input.reasoning }),
      cacheRead: input.cacheRead ?? 0,
      cacheWrite: input.cacheWrite ?? 0,
      toolCalls: input.toolCalls ?? 0,
      ...(input.costMicros === undefined ? {} : { costMicros: input.costMicros }),
      ...(input.currency === undefined ? {} : { currency: input.currency }),
    })
  }

  /**
   * Delivery hook invoked inside the wake write chain after a digest message is
   * committed to a member Home session: append `{ botId, messageId }` to the
   * originating group message's `deliveredTo`.
   */
  async handleOutboxDelivered(domain: DshBotsDomain, row: WakeOutboxRecord, messageId: string, at: number): Promise<void> {
    if (row.kind !== 'group-mention' && row.digestItem.groupContext === undefined) return
    const ctxData = row.digestItem.groupContext
    let sourceMessageId = ctxData?.messageId
    if (sourceMessageId === undefined) {
      const match = /^group:[^:]+:msg:([^:]+):bot:/.exec(row.idempotencyKey)
      if (match?.[1] !== undefined) sourceMessageId = match[1]
    }
    if (sourceMessageId === undefined) return
    const message = domain.table('group_messages').get(sourceMessageId) as unknown as GroupMessageRecord | undefined
    if (message === undefined) return
    const deliveries = [...(message.deliveredTo ?? [])]
    const existing = deliveries.findIndex(delivery => delivery.botId === row.botId)
    const nextDelivery: GroupMessageDeliveryDto = { botId: row.botId, messageId }
    if (existing >= 0) {
      const current = deliveries[existing]
      if (current?.messageId === messageId) return
      deliveries[existing] = nextDelivery
    } else {
      deliveries.push(nextDelivery)
    }
    await domain.table('group_messages').put(sourceMessageId, { ...message, deliveredTo: deliveries } as never)
    await this.deps.activity.touchRevision(domain, { scope: 'group' })
    void at
  }
}
