/**
 * R5 thin group mapping: `group_rooms` keeps only the room↔Agent Channel
 * mapping and Bots-owned room policy (`replyMode`, `maxRequestDepth`,
 * `chainBudgets`).
 *
 * Group messages, requests, approvals, usage and webhooks are Matter Agent
 * Channel authority (`matterChannels` / `@matter/ui-agent-channel`); this
 * service never stores or mirrors them. The legacy `group_messages`,
 * `group_requests`, `group_matter_links` and `counters` declarations were
 * removed in #186: their directories stay on disk as frozen archives and are
 * exported read-only by `scripts/migrate-v1.mjs`. `listChannelLinks` reads the
 * mapping for the Bots `ChannelLinkTab`; writes only touch `group_rooms`.
 */
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { BOT_ERROR_CODES } from '../shared/error-codes.ts'
import type {
  ChannelLinkDto,
  GroupChainBudgetsDto,
  GroupRoomSettingsDto,
  GroupRoomSettingsInputDto,
} from '../shared/remote-types.ts'
import type { BotsStore } from './store.ts'
import type { Config } from './config.ts'
import type { DshBotsDomain } from './domain.ts'
import type { BotsLogger, BotsMetrics } from './metrics.ts'
import type { SerialQueue } from './queue.ts'

/** Default max request depth when a room has no explicit override. */
export const GROUP_REQUEST_MAX_DEPTH = 4

/** Stored room mapping row: room ↔ Agent Channel channel plus Bots room policy. */
export interface GroupRoomRecord {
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

/** Input accepted when creating one room mapping. */
export interface CreateGroupRoomInput {
  readonly name: string
  readonly memberBotIds: readonly string[]
  readonly channelId?: string
  readonly settings?: GroupRoomSettingsInputDto
  readonly createdBy?: string
}

/** Partial update accepted when changing one room mapping or its policy. */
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

/** Dependencies of the thin channel-mapping service. */
export interface BotGroupsDeps {
  readonly ready: Promise<DshBotsDomain>
  readonly now: () => number
  readonly config: Config
  readonly queue: SerialQueue
  readonly store: BotsStore
  readonly metrics?: BotsMetrics
  readonly logger?: BotsLogger
}

interface BotRowLike {
  readonly id?: string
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

function normalizeRoomRecord(raw: GroupRoomRecord): GroupRoomRecord & { readonly rev: number } {
  const settings = normalizeRoomSettings(undefined, {
    replyMode: raw.settings?.replyMode ?? 'mentions',
    maxRequestDepth: raw.settings?.maxRequestDepth ?? GROUP_REQUEST_MAX_DEPTH,
    ...(raw.settings?.chainBudgets === undefined ? {} : { chainBudgets: raw.settings.chainBudgets }),
  })
  return {
    roomId: raw.roomId,
    name: raw.name,
    memberBotIds: [...(raw.memberBotIds ?? [])],
    ...(raw.channelId === undefined || raw.channelId.length === 0 ? {} : { channelId: raw.channelId }),
    settings,
    ...(raw.createdBy === undefined ? {} : { createdBy: raw.createdBy }),
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt,
    rev: raw.rev ?? 1,
  }
}

/** Thin group mapping + policy service: rooms map to Matter Agent Channel channels. */
export class BotGroups {
  private readonly logger?: BotsLogger
  private readonly metrics?: BotsMetrics

  /**
   * @param ctx - owning Cordis context for logging.
   * @param deps - durable domain, clock, config, queue, and Bots store.
   */
  constructor(ctx: Context, private readonly deps: BotGroupsDeps) {
    this.logger = deps.logger ?? (ctx as unknown as { readonly logger?: BotsLogger }).logger
    this.metrics = deps.metrics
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
    for (const key of ['roomId', 'channelId', 'code']) {
      const value = fields[key]
      if (value !== undefined) parts.push(`${key}=${String(value)}`)
    }
    const logger = this.logger
    if (logger === undefined) return
    try {
      if (level === 'warn') logger.warn?.(parts.join(' '))
      else if (level === 'info') logger.info?.(parts.join(' '))
      else logger.debug?.(parts.join(' '))
    } catch {
      // Logging must never fail a mapping operation.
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

  /** Read-only view for the Bots `ChannelLinkTab`: room ↔ channel mapping plus room policy. */
  channelLinkDto(raw: GroupRoomRecord): ChannelLinkDto {
    const record = normalizeRoomRecord(raw)
    return {
      roomId: record.roomId,
      name: record.name,
      ...(record.channelId === undefined ? {} : { channelId: record.channelId }),
      memberBotIds: [...(record.memberBotIds ?? [])],
      replyMode: record.settings?.replyMode ?? 'mentions',
      maxRequestDepth: record.settings?.maxRequestDepth ?? GROUP_REQUEST_MAX_DEPTH,
      ...(record.settings?.chainBudgets === undefined ? {} : { chainBudgets: record.settings.chainBudgets }),
    }
  }

  /** List all room mappings in creation order (owner-only `listChannelLinks`). */
  async listChannelLinks(): Promise<readonly ChannelLinkDto[]> {
    await this.deps.store.ensureInitialized()
    const domain = await this.openDomain()
    const rooms: Array<GroupRoomRecord & { readonly rev: number }> = []
    for (const [, row] of domain.table('group_rooms').entries()) {
      rooms.push(normalizeRoomRecord(row as unknown as GroupRoomRecord))
    }
    rooms.sort((left, right) => left.createdAt - right.createdAt || left.roomId.localeCompare(right.roomId))
    return rooms.map(room => this.channelLinkDto(room))
  }

  /** Read one room mapping or reject with `bots/not-found`. */
  async getRoom(roomId: string): Promise<GroupRoomRecord & { readonly rev: number }> {
    if (typeof roomId !== 'string' || roomId.length === 0 || roomId.length > 200) invalid('roomId', 'invalid')
    await this.deps.store.ensureInitialized()
    const domain = await this.openDomain()
    const row = domain.table('group_rooms').get(roomId) as unknown as GroupRoomRecord | undefined
    if (row === undefined) notFound(`group room "${roomId}" does not exist`, { roomId })
    return normalizeRoomRecord(row)
  }

  /** Create one room mapping as the owner. */
  async createRoom(input: CreateGroupRoomInput): Promise<GroupRoomRecord & { readonly rev: number }> {
    const name = validateRoomName(input.name)
    if (!Array.isArray(input.memberBotIds) || input.memberBotIds.length === 0) invalid('memberBotIds', 'empty')
    const channelId = input.channelId === undefined ? undefined : validateChannelId(input.channelId)
    const fallback = {
      replyMode: this.deps.config.groups.replyMode ?? 'mentions',
      maxRequestDepth: this.deps.config.groups.maxRequestDepth ?? GROUP_REQUEST_MAX_DEPTH,
      ...(this.deps.config.groups.chainBudgets === undefined ? {} : { chainBudgets: this.deps.config.groups.chainBudgets }),
    }
    const settings = normalizeRoomSettings(input.settings, fallback)
    await this.deps.store.ensureInitialized()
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
      await this.deps.store.touchRevision(domain, { scope: 'group' })
      this.metrics?.increment('group_room_created', 1)
      this.log('info', 'room-created', { roomId, ...(channelId === undefined ? {} : { channelId }) })
      return normalizeRoomRecord(record)
    })
  }

  /** Update one room mapping's name, members, channel binding, or policy with optimistic rev. */
  async updateRoom(input: UpdateGroupRoomInput): Promise<GroupRoomRecord & { readonly rev: number }> {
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
      await this.deps.store.touchRevision(domain, { scope: 'group' })
      this.log('info', 'room-updated', { roomId: input.roomId, ...(channelId === undefined ? {} : { channelId }) })
      return normalizeRoomRecord(next)
    })
  }
}
