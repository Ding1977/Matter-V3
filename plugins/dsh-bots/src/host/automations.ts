/**
 * R5 Automations: thin owner-managed automation rules and associations.
 *
 * Task timing and delivery history authority is the DSH Host `ctx.schedule`
 * service (`create/list/view/run/history/catalog`); the `automations` row only
 * stores the rule (`name`, `enabled`, `trigger`, `issueId`, `channelId`,
 * `targetSessionId`) and the `scheduleId` reference. No task mirror, no run
 * history copy, no `webhookSecretHash`. When `ctx.schedule` is absent the
 * schedule rules stay readable but cannot be created or changed.
 *
 * External events have two thin sources:
 * - the experimental `ctx.webhookRuntime` rule (`AUTOMATION_WEBHOOK_KIND`)
 *   when that service is mounted: verified deliveries are validated, bounded
 *   and deduplicated here (the runtime owns provider authentication);
 * - the Matter Agent Channel event stream (`channel/*` frames from the shared
 *   Matter SSE consumer), matching rules by `channelId`, subscribed event
 *   types, or `webhookSubscriptionId` against `channel/webhook-delivery`
 *   frames, with a durable per-channel cursor in `event_cursors`.
 *
 * The legacy `POST /api/dsh-bots/automations/events` route with its
 * Bots-owned bearer credential is removed (W1); no anonymous route and no
 * self-made bearer auth exists here. Repeated events never trigger twice: the
 * wake outbox deduplicates on its stable idempotency key.
 *
 * No model tools are registered for Automations: creating, editing, or
 * deleting an automation is an owner authorization/confirmation action.
 */
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { AUTOMATION_CHANNEL_CURSOR_PREFIX, AUTOMATION_WEBHOOK_KIND } from '../shared/constants.ts'
import { BOT_ERROR_CODES } from '../shared/error-codes.ts'
import type {
  AutomationDto,
  AutomationRunDto,
  AutomationTimingDto,
  AutomationTriggerDto,
  CreateAutomationRequestDto,
  DeleteAutomationRequestDto,
  DeleteAutomationResultDto,
  ListAutomationsOptionsDto,
  RunAutomationRequestDto,
  UpdateAutomationPatchDto,
  UpdateAutomationRequestDto,
} from '../shared/remote-types.ts'
import type { BotsStore } from './store.ts'
import type { Config } from './config.ts'
import type { DshBotsDomain } from './domain.ts'
import type { BotScheduler } from './scheduler.ts'
import { getHostService } from './home-session.ts'
import type { BotsLogger, BotsMetrics } from './metrics.ts'
import { SerialQueue } from './queue.ts'
import { classifyFailure } from './retry.ts'
import type { BotWake } from './wake.ts'

/** Bot projection needed to resolve an Automation target session. */
export interface AutomationBotView {
  readonly id: string
  readonly homeSessionId?: string
  readonly archivedAt?: number
  readonly agentPreset?: string
}

/** Structural `ctx.schedule` service surface used by Automations (DSH 0.4 `ScheduleService`). */
export interface ScheduleServiceLike {
  create(request: {
    readonly title: string
    readonly prompt: string
    readonly timing: AutomationTimingDto
    readonly target?: { readonly kind: 'session'; readonly sessionId: string }
  }, actorSessionId?: string, signal?: AbortSignal): Promise<unknown> | unknown
  edit(request: {
    readonly id: string
    readonly action: 'update' | 'delete'
    readonly patch?: {
      readonly title?: string
      readonly prompt?: string
      readonly timing?: AutomationTimingDto
      readonly target?: { readonly kind: 'session'; readonly sessionId: string }
      readonly active?: boolean
    }
    readonly expectedUpdatedAt?: string | null
  }, actorSessionId?: string, signal?: AbortSignal): Promise<unknown> | unknown
  run(request: { readonly id: string }, signal?: AbortSignal): Promise<unknown> | unknown
  view?(request: { readonly id: string }): Promise<unknown> | unknown
  history?(request: { readonly id: string; readonly limit?: number; readonly before?: string }): Promise<unknown> | unknown
  list?(request?: unknown): Promise<unknown> | unknown
}

/** Structural experimental `ctx.webhookRuntime` surface (`@deepseek-ai/dsh-webhook`). */
export interface WebhookRuntimeLike {
  register(rule: {
    readonly id: string
    readonly kind: string
    run(delivery: Readonly<{
      readonly kind: string
      readonly source: string
      readonly deliveryId: string
      readonly event: unknown
      readonly receivedAt: number
    }>, signal: AbortSignal): null | Promise<null>
  }): () => Promise<void> | void
}

/** Stored AutomationRecord trigger (schedule timing or Agent Channel webhook reference). */
export type AutomationTriggerRecord =
  | { readonly kind: 'schedule'; readonly timing: AutomationTimingDto }
  | { readonly kind: 'webhook'; readonly subscriptionId?: string; readonly events: readonly string[] }

/** Normalized input trigger before normalization to the stored trigger. */
type AutomationTriggerInput =
  | { readonly kind: 'schedule'; readonly timing: AutomationTimingDto }
  | { readonly kind: 'webhook'; readonly subscriptionId?: string; readonly events: readonly string[] }

/** Persisted `automations` row: rule and associations only (no mirrors, no secrets). */
export interface AutomationRecord {
  readonly automationId: string
  readonly botId: string
  readonly name: string
  readonly enabled: boolean
  readonly trigger: AutomationTriggerRecord
  readonly scheduleId?: string
  readonly targetSessionId?: string
  readonly issueId?: string
  readonly channelId?: string
  readonly webhookSubscriptionId?: string
  readonly rev: number
  readonly createdAt: number
  readonly updatedAt: number
}

/** One bounded inbound event delivered through a thin entry. */
export interface AutomationInboundEvent {
  /** Stable source identity for deduplication (provider delivery id or channel event key). */
  readonly sourceEventId: string
  readonly eventType: string
  readonly channelId?: string
  readonly subscriptionId?: string
  readonly summary?: string
}

/** Outcome of one thin-entry ingestion (used for diagnostics and tests). */
export interface AutomationIngressResult {
  readonly matched: number
  readonly triggered: number
  readonly skipped: number
}

/** Cleanup summary returned by `BotAutomations.runCleanup`. */
export interface AutomationCleanupResult {
  readonly idempotencyKeysDeleted: number
  readonly outboxDeleted: number
  readonly workerRunsDeleted: number
  readonly botEventsDeleted: number
}

/** Dependencies of `BotAutomations`. */
export interface BotAutomationsDeps {
  readonly ctx: Context
  readonly ready: Promise<DshBotsDomain>
  readonly now: () => number
  readonly config: Config
  readonly queue: SerialQueue
  readonly store: BotsStore
  readonly wake?: BotWake
  readonly scheduler?: Pick<BotScheduler, 'registerHandler'>
  readonly metrics?: BotsMetrics
  readonly logger?: BotsLogger
  /** Test/deployment Bot lookup override; defaults to reading the Bot row from the domain. */
  readonly getBot?: (botId: string) => Promise<AutomationBotView | undefined>
  /** Test/deployment Home-session repair override (BotRegistry.ensureHomeSession). */
  readonly ensureHomeSession?: (botId: string) => Promise<AutomationBotView | undefined>
  /** Disable the daily cleanup timer in deterministic tests. */
  readonly enableCleanupTimer?: boolean
}

const DEFAULT_WEBHOOK_EVENTS = ['*'] as const
const MAX_INBOUND_EVENTS_PER_FRAME = 20
const CURATED_CRON_KINDS = ['after', 'at', 'every', 'daily', 'weekly', 'cron', 'rrule'] as const

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function invalid(field: string, reason: string): never {
  throw new RemoteError(BOT_ERROR_CODES.invalid, `invalid ${field}: ${reason}`, { field, reason })
}

function requiredString(value: unknown, field: string, maxLength = 200): string {
  if (typeof value !== 'string') invalid(field, 'invalid')
  const trimmed = value.trim()
  if (trimmed.length === 0 || trimmed.length > maxLength || /[\u0000-\u001f\u007f]/.test(trimmed)) invalid(field, 'invalid')
  return trimmed
}

function optionalString(value: unknown, field: string, maxLength = 200): string | undefined {
  if (value === undefined) return undefined
  return requiredString(value, field, maxLength)
}

function boolValue(value: unknown, field: string): boolean {
  if (typeof value !== 'boolean') invalid(field, 'invalid')
  return value
}

function truncate(text: string, maxBytes: number): string {
  const trimmed = text.trim()
  if (Buffer.byteLength(trimmed, 'utf8') <= maxBytes) return trimmed
  let out = ''
  for (const ch of trimmed) {
    if (Buffer.byteLength(out + ch, 'utf8') > maxBytes) break
    out += ch
  }
  return out
}

function errorCodeOf(error: unknown): string {
  return isRecord(error) && typeof error.code === 'string' && error.code.length > 0 ? error.code : 'unknown'
}

function errorRetryable(error: unknown): boolean {
  if (isRecord(error) && typeof error.retryable === 'boolean') return error.retryable
  return classifyFailure(error).retryable
}

function sanitizeCode(code: string): string {
  return code.replace(/[^A-Za-z0-9_.:/-]/g, '_').slice(0, 100)
}

function normalizeScheduleTiming(value: unknown): AutomationTimingDto {
  if (!isRecord(value)) invalid('trigger.timing', 'must-be-object')
  const kind = value.kind
  if (typeof kind !== 'string' || !(CURATED_CRON_KINDS as readonly string[]).includes(kind)) invalid('trigger.timing.kind', 'invalid')
  if (kind === 'after') {
    const seconds = value.after_seconds
    if (typeof seconds !== 'number' || !Number.isSafeInteger(seconds) || seconds <= 0) invalid('trigger.timing.after_seconds', 'invalid')
    return { kind: 'after', after_seconds: seconds }
  }
  if (kind === 'every') {
    const seconds = value.every_seconds
    if (typeof seconds !== 'number' || !Number.isSafeInteger(seconds) || seconds < 60) invalid('trigger.timing.every_seconds', 'invalid')
    return { kind: 'every', every_seconds: seconds }
  }
  if (kind === 'at') {
    const at = requiredString(value.at, 'trigger.timing.at', 128)
    return { kind: 'at', at }
  }
  if (kind === 'daily') {
    const daily = value.daily
    if (!isRecord(daily)) invalid('trigger.timing.daily', 'must-be-object')
    const time = requiredString(daily.time, 'trigger.timing.daily.time', 32)
    const timeZone = requiredString(daily.time_zone, 'trigger.timing.daily.time_zone', 64)
    return { kind: 'daily', daily: { time, time_zone: timeZone } }
  }
  if (kind === 'weekly') {
    const weekly = value.weekly
    if (!isRecord(weekly)) invalid('trigger.timing.weekly', 'must-be-object')
    const time = requiredString(weekly.time, 'trigger.timing.weekly.time', 32)
    const timeZone = requiredString(weekly.time_zone, 'trigger.timing.weekly.time_zone', 64)
    if (!Array.isArray(weekly.weekdays) || weekly.weekdays.length === 0
      || weekly.weekdays.some(day => typeof day !== 'number' || !Number.isInteger(day) || day < 1 || day > 7)) {
      invalid('trigger.timing.weekly.weekdays', 'invalid')
    }
    return { kind: 'weekly', weekly: { time, time_zone: timeZone, weekdays: weekly.weekdays as number[] } }
  }
  if (kind === 'cron') {
    const cron = value.cron
    if (!isRecord(cron)) invalid('trigger.timing.cron', 'must-be-object')
    const expression = requiredString(cron.expression, 'trigger.timing.cron.expression', 128)
    const timeZone = requiredString(cron.time_zone, 'trigger.timing.cron.time_zone', 64)
    return { kind: 'cron', cron: { expression, time_zone: timeZone } }
  }
  const rrule = requiredString(value.rrule, 'trigger.timing.rrule', 1024)
  return { kind: 'rrule', rrule }
}

function normalizeWebhookEvents(value: unknown): string[] {
  if (value === undefined) return [...DEFAULT_WEBHOOK_EVENTS]
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_INBOUND_EVENTS_PER_FRAME) invalid('trigger.events', 'invalid')
  const out: string[] = []
  for (const item of value) {
    const event = requiredString(item, 'trigger.events', 80)
    if (!out.includes(event)) out.push(event)
  }
  return out
}

function normalizeTriggerInput(value: unknown): AutomationTriggerInput {
  if (!isRecord(value)) invalid('trigger', 'must-be-object')
  if (value.kind === 'schedule') {
    return { kind: 'schedule', timing: normalizeScheduleTiming(value.timing) }
  }
  if (value.kind === 'webhook') {
    const subscriptionId = optionalString(value.subscriptionId, 'trigger.subscriptionId', 80)
    if (subscriptionId !== undefined && !/^WHK-[A-Za-z0-9._-]+$/.test(subscriptionId)) {
      invalid('trigger.subscriptionId', 'invalid')
    }
    return {
      kind: 'webhook',
      ...(subscriptionId === undefined ? {} : { subscriptionId }),
      events: normalizeWebhookEvents(value.events),
    }
  }
  invalid('trigger.kind', 'invalid')
}

function normalizeTriggerDto(trigger: AutomationTriggerRecord): AutomationTriggerDto {
  return trigger.kind === 'schedule'
    ? { kind: 'schedule', timing: trigger.timing }
    : {
        kind: 'webhook',
        ...(trigger.subscriptionId === undefined ? {} : { subscriptionId: trigger.subscriptionId }),
        events: [...trigger.events],
      }
}

function recordFromRow(row: Record<string, unknown>): AutomationRecord | undefined {
  const automationId = typeof row.automationId === 'string' ? row.automationId : undefined
  const botId = typeof row.botId === 'string' ? row.botId : undefined
  const name = typeof row.name === 'string' && row.name.length > 0
    ? row.name
    : typeof row.title === 'string' && row.title.length > 0
      ? row.title
      : undefined
  const rawTrigger = isRecord(row.trigger) ? row.trigger : undefined
  if (automationId === undefined || botId === undefined || name === undefined || rawTrigger === undefined) {
    return undefined
  }
  let trigger: AutomationTriggerRecord
  try {
    if (rawTrigger.kind === 'schedule') {
      trigger = { kind: 'schedule', timing: normalizeScheduleTiming(rawTrigger.timing) }
    } else if (rawTrigger.kind === 'webhook') {
      const subscriptionId = typeof rawTrigger.subscriptionId === 'string' && rawTrigger.subscriptionId.length > 0
        ? rawTrigger.subscriptionId
        : typeof row.webhookSubscriptionId === 'string' && row.webhookSubscriptionId.length > 0
          ? row.webhookSubscriptionId
          : undefined
      const events = Array.isArray(rawTrigger.events)
        ? rawTrigger.events.filter((item): item is string => typeof item === 'string' && item.length > 0)
        : [...DEFAULT_WEBHOOK_EVENTS]
      trigger = {
        kind: 'webhook',
        ...(subscriptionId === undefined ? {} : { subscriptionId }),
        events: events.length === 0 ? ['*'] : events,
      }
    } else {
      return undefined
    }
  } catch {
    return undefined
  }
  const createdAt = typeof row.createdAt === 'number' ? row.createdAt : 0
  const updatedAt = typeof row.updatedAt === 'number' ? row.updatedAt : createdAt
  const rev = typeof row.rev === 'number' && Number.isInteger(row.rev) && row.rev >= 0 ? row.rev : 1
  const scheduleId = typeof row.scheduleId === 'string' && row.scheduleId.length > 0 ? row.scheduleId : undefined
  const targetSessionId = typeof row.targetSessionId === 'string' && row.targetSessionId.length > 0 ? row.targetSessionId : undefined
  const issueId = typeof row.issueId === 'string' && row.issueId.length > 0 ? row.issueId : undefined
  const channelId = typeof row.channelId === 'string' && row.channelId.length > 0 ? row.channelId : undefined
  const webhookSubscriptionId = trigger.kind === 'webhook' ? trigger.subscriptionId : undefined
  return {
    automationId,
    botId,
    name,
    enabled: row.enabled === true,
    trigger,
    ...(scheduleId === undefined ? {} : { scheduleId }),
    ...(targetSessionId === undefined ? {} : { targetSessionId }),
    ...(issueId === undefined ? {} : { issueId }),
    ...(channelId === undefined ? {} : { channelId }),
    ...(webhookSubscriptionId === undefined ? {} : { webhookSubscriptionId }),
    rev,
    createdAt,
    updatedAt,
  }
}

function rowFromRecord(record: AutomationRecord): Record<string, unknown> {
  return {
    automationId: record.automationId,
    botId: record.botId,
    name: truncate(record.name, 120),
    enabled: record.enabled,
    trigger: record.trigger.kind === 'schedule'
      ? { kind: 'schedule', timing: record.trigger.timing }
      : {
          kind: 'webhook',
          ...(record.trigger.subscriptionId === undefined ? {} : { subscriptionId: record.trigger.subscriptionId }),
          events: [...record.trigger.events],
        },
    ...(record.scheduleId === undefined ? {} : { scheduleId: record.scheduleId }),
    ...(record.targetSessionId === undefined ? {} : { targetSessionId: record.targetSessionId }),
    ...(record.issueId === undefined ? {} : { issueId: record.issueId }),
    ...(record.channelId === undefined ? {} : { channelId: record.channelId }),
    ...(record.webhookSubscriptionId === undefined ? {} : { webhookSubscriptionId: record.webhookSubscriptionId }),
    rev: record.rev,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  }
}

function parseScheduleReturnedId(raw: unknown): string | undefined {
  if (!isRecord(raw)) return undefined
  const direct = raw.id ?? raw.scheduleId ?? raw.taskId
  if (typeof direct === 'string' && direct.length > 0) return direct
  if (isRecord(raw.task) && typeof raw.task.id === 'string' && raw.task.id.length > 0) return raw.task.id
  if (isRecord(raw.record) && typeof raw.record.id === 'string' && raw.record.id.length > 0) return raw.record.id
  return undefined
}

function parseScheduleUpdatedAt(raw: unknown): string | undefined {
  if (!isRecord(raw)) return undefined
  if (typeof raw.updatedAt === 'string' && raw.updatedAt.length > 0) return raw.updatedAt
  if (isRecord(raw.task) && typeof raw.task.updatedAt === 'string') return raw.task.updatedAt
  return undefined
}

function parseSchedulePrompt(raw: unknown): string | undefined {
  if (!isRecord(raw)) return undefined
  if (typeof raw.prompt === 'string') return raw.prompt
  if (isRecord(raw.task) && typeof raw.task.prompt === 'string') return raw.task.prompt
  if (isRecord(raw.record) && typeof raw.record.prompt === 'string') return raw.record.prompt
  return undefined
}

/** Durable thin Automations rule service with ctx.schedule and Agent Channel thin entries. */
export class BotAutomations {
  private readonly logger?: BotsLogger
  private readonly metrics?: BotsMetrics
  private cleanupTimer: ReturnType<typeof setInterval> | undefined
  private cleanupHandlerOff: (() => void) | undefined
  private webhookRuleOff: (() => Promise<void> | void) | undefined
  private webhookRuntimeRequested = false

  /**
   * @param deps - storage readiness, clock, config, queue, Bots store, wake, registry seams.
   */
  constructor(private readonly deps: BotAutomationsDeps) {
    this.logger = deps.logger ?? (deps.ctx as unknown as { readonly logger?: BotsLogger }).logger
    this.metrics = deps.metrics
  }

  private get ctx(): Context {
    return this.deps.ctx
  }

  private scheduleService(): ScheduleServiceLike | undefined {
    const schedule = getHostService<ScheduleServiceLike>(this.ctx, 'schedule')
    if (schedule === undefined || typeof schedule.create !== 'function' || typeof schedule.edit !== 'function' || typeof schedule.run !== 'function') {
      return undefined
    }
    return schedule
  }

  private webhookRuntime(): WebhookRuntimeLike | undefined {
    const runtime = getHostService<WebhookRuntimeLike>(this.ctx, 'webhookRuntime')
    return runtime !== undefined && typeof runtime.register === 'function' ? runtime : undefined
  }

  /** Whether the experimental `ctx.webhookRuntime` is mounted right now. */
  isWebhookRuntimeAvailable(): boolean {
    return this.webhookRuntime() !== undefined
  }

  private log(level: 'info' | 'warn' | 'debug', event: string, fields: Record<string, unknown> = {}): void {
    const parts = [`dsh-bots automation ${event}`]
    for (const key of ['automationId', 'botId', 'scheduleId', 'channelId', 'code']) {
      const value = fields[key]
      if (value !== undefined) parts.push(`${key}=${String(value)}`)
    }
    const text = parts.join(' ')
    try {
      if (level === 'warn') this.logger?.warn?.(text)
      else if (level === 'info') this.logger?.info?.(text)
      else this.logger?.debug?.(text)
    } catch {
      // Logging must never fail an automation operation.
    }
  }

  private mapScheduleError(error: unknown, context: { readonly automationId?: string } = {}): RemoteError {
    const code = errorCodeOf(error)
    if (isRecord(error) && typeof error.code === 'string') {
      if (code === 'schedule/input-invalid') {
        const detailCode = isRecord(error.details) && typeof error.details.code === 'string' ? error.details.code : 'schedule-input-invalid'
        return new RemoteError(BOT_ERROR_CODES.invalid, 'invalid trigger.timing: schedule input rejected', { field: 'trigger.timing', reason: detailCode })
      }
      if (code === 'schedule/target-archived') {
        return new RemoteError(BOT_ERROR_CODES.notReady, 'schedule target session is archived', { service: 'schedule', reason: 'target-archived' })
      }
      if (code === 'schedule/conflict' || code === 'schedule_conflict') {
        return new RemoteError(BOT_ERROR_CODES.conflict, 'schedule task changed concurrently', {
          entity: 'schedule',
          ...(context.automationId === undefined ? {} : { automationId: context.automationId }),
        })
      }
      if (errorRetryable(error)) {
        return new RemoteError(BOT_ERROR_CODES.upstreamUnavailable, 'Host schedule service is temporarily unavailable', { causeCode: sanitizeCode(code) })
      }
      return new RemoteError(BOT_ERROR_CODES.notReady, `Host schedule operation failed: ${truncate(error instanceof Error ? error.message : 'schedule failed', 240)}`, {
        service: 'schedule',
        reason: sanitizeCode(code),
      })
    }
    return new RemoteError(BOT_ERROR_CODES.notReady, `Host schedule operation failed: ${truncate(error instanceof Error ? error.message : 'schedule failed', 240)}`, {
      service: 'schedule',
      reason: sanitizeCode(code),
    })
  }

  private scheduleUnavailable(automationId?: string): RemoteError {
    return new RemoteError(BOT_ERROR_CODES.notReady, 'Host schedule service is unavailable; schedule rules are read-only until it is mounted', {
      service: 'schedule',
      reason: 'schedule-unavailable',
      ...(automationId === undefined ? {} : { automationId }),
    } as never)
  }

  private async getBotView(botId: string): Promise<AutomationBotView | undefined> {
    if (this.deps.getBot !== undefined) return await this.deps.getBot(botId)
    const domain = await this.deps.store.openDomainForWrite()
    const row = domain.table('bots').get(botId) as unknown as Record<string, unknown> | undefined
    if (row === undefined) return undefined
    return {
      id: typeof row.id === 'string' ? row.id : botId,
      ...(typeof row.homeSessionId === 'string' && row.homeSessionId.length > 0 ? { homeSessionId: row.homeSessionId } : {}),
      ...(typeof row.archivedAt === 'number' ? { archivedAt: row.archivedAt } : {}),
      ...(typeof row.agentPreset === 'string' ? { agentPreset: row.agentPreset } : {}),
    }
  }

  private async resolveTargetSession(botId: string, explicit: string | undefined, requireForSchedule: boolean): Promise<string | undefined> {
    if (explicit !== undefined) return explicit
    let bot = await this.getBotView(botId)
    if (bot === undefined || bot.archivedAt !== undefined) {
      throw new RemoteError(BOT_ERROR_CODES.notFound, `bot "${botId}" does not exist`, { botId })
    }
    if (bot.homeSessionId !== undefined && bot.homeSessionId.length > 0) return bot.homeSessionId
    if (this.deps.ensureHomeSession !== undefined) {
      try {
        bot = await this.deps.ensureHomeSession(botId)
      } catch {
        bot = undefined
      }
      if (bot?.homeSessionId !== undefined && bot.homeSessionId.length > 0) return bot.homeSessionId
    }
    if (requireForSchedule) {
      throw new RemoteError(BOT_ERROR_CODES.notReady, 'Bot Home session is not ready for scheduled automation', {
        service: 'home-session',
        reason: 'home-session-missing',
      })
    }
    return undefined
  }

  private async schedulePromptFor(record: AutomationRecord): Promise<string | undefined> {
    if (record.trigger.kind !== 'schedule' || record.scheduleId === undefined) return undefined
    const schedule = this.scheduleService()
    if (schedule === undefined || typeof schedule.view !== 'function') return undefined
    try {
      return parseSchedulePrompt(await schedule.view({ id: record.scheduleId }))
    } catch {
      return undefined
    }
  }

  private async automationDto(record: AutomationRecord): Promise<AutomationDto> {
    const scheduleAvailable = this.scheduleService() !== undefined
    const webhookRuntimeAvailable = this.isWebhookRuntimeAvailable()
    let degradedReason: string | undefined
    if (record.trigger.kind === 'schedule') {
      if (!scheduleAvailable) degradedReason = 'schedule-unavailable'
      else if (record.scheduleId === undefined) degradedReason = 'schedule-not-registered'
    } else if (!webhookRuntimeAvailable) {
      degradedReason = 'webhook-runtime-unavailable'
    }
    const prompt = await this.schedulePromptFor(record)
    return {
      automationId: record.automationId,
      botId: record.botId,
      title: record.name,
      ...(prompt === undefined ? {} : { prompt }),
      trigger: normalizeTriggerDto(record.trigger),
      enabled: record.enabled,
      ...(record.scheduleId === undefined ? {} : { scheduleId: record.scheduleId }),
      ...(record.targetSessionId === undefined ? {} : { targetSessionId: record.targetSessionId }),
      ...(record.webhookSubscriptionId === undefined ? {} : { webhookSubscriptionId: record.webhookSubscriptionId }),
      ...(record.channelId === undefined ? {} : { channelId: record.channelId }),
      ...(record.issueId === undefined ? {} : { issueId: record.issueId }),
      scheduleAvailable,
      webhookRuntimeAvailable,
      ...(degradedReason === undefined ? {} : { degradedReason }),
      rev: record.rev,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    }
  }

  private async writeRecordInDomain(domain: DshBotsDomain, record: AutomationRecord): Promise<void> {
    await domain.table('automations').put(record.automationId, rowFromRecord(record) as never)
    await this.deps.store.touchRevision(domain, { scope: 'bot', botId: record.botId })
  }

  private async loadRecord(automationId: string): Promise<AutomationRecord | undefined> {
    await this.deps.store.ensureInitialized()
    const domain = await this.deps.ready
    const row = domain.table('automations').get(automationId) as unknown as Record<string, unknown> | undefined
    return row === undefined ? undefined : recordFromRow(row)
  }

  private async currentRowInDomain(domain: DshBotsDomain, automationId: string): Promise<AutomationRecord | undefined> {
    const row = domain.table('automations').get(automationId) as unknown as Record<string, unknown> | undefined
    return row === undefined ? undefined : recordFromRow(row)
  }

  /** Whether an enabled automation is linked to one Matter issue (transition gate input). */
  async hasActiveForIssue(issueId: string): Promise<boolean> {
    await this.deps.store.ensureInitialized()
    const domain = await this.deps.ready
    for (const [, row] of domain.table('automations').entries()) {
      const record = recordFromRow(row as unknown as Record<string, unknown>)
      if (record === undefined) continue
      if (record.issueId !== issueId || !record.enabled) continue
      if (record.trigger.kind === 'webhook') return true
      if (record.trigger.kind === 'schedule' && record.scheduleId !== undefined) return true
    }
    return false
  }

  /** Create one automation rule; owner-only and `requestId` idempotent. */
  async createAutomation(request: CreateAutomationRequestDto): Promise<AutomationDto> {
    await this.deps.store.ensureInitialized()
    if (!isRecord(request)) invalid('request', 'must-be-object')
    const requestId = this.deps.store.validateRequestId(request.requestId)
    const botId = requiredString(request.botId, 'botId', 200)
    const title = requiredString(request.title, 'title', 120)
    const trigger = normalizeTriggerInput(request.trigger)
    const enabled = request.enabled === undefined ? true : boolValue(request.enabled, 'enabled')
    const targetSessionId = optionalString(request.targetSessionId, 'targetSessionId', 200)
    const issueId = optionalString(request.issueId, 'issueId', 200)
    const channelId = optionalString(request.channelId, 'channelId', 80)
    if (channelId !== undefined && !/^CHN-\d+$/.test(channelId)) invalid('channelId', 'invalid')
    const schedulePrompt = trigger.kind === 'schedule'
      ? requiredString(request.prompt, 'prompt', 4096)
      : undefined
    const prompt = trigger.kind === 'schedule'
      ? schedulePrompt
      : optionalString(request.prompt, 'prompt', 4096)
    if (prompt !== undefined && Buffer.byteLength(prompt, 'utf8') > 4096) invalid('prompt', 'too-large')
    if (trigger.kind === 'webhook' && channelId === undefined && trigger.subscriptionId === undefined) {
      invalid('channelId', 'channel-or-subscription-required')
    }
    const fingerprint = { botId, title, prompt, trigger, enabled, targetSessionId, issueId, channelId }
    return await this.deps.store.runIdempotent('remote:automation.create', requestId, fingerprint, async () => {
      const bot = await this.getBotView(botId)
      if (bot === undefined || bot.archivedAt !== undefined) {
        throw new RemoteError(BOT_ERROR_CODES.notFound, `bot "${botId}" does not exist`, { botId })
      }
      const now = this.deps.now()
      const automationId = `aut_${randomUUID()}`
      let scheduleId: string | undefined
      let resolvedTargetSessionId: string | undefined
      let storedTrigger: AutomationTriggerRecord
      if (trigger.kind === 'schedule') {
        storedTrigger = { kind: 'schedule', timing: trigger.timing }
        const schedule = this.scheduleService()
        if (schedule === undefined) throw this.scheduleUnavailable()
        const sessionId = await this.resolveTargetSession(botId, targetSessionId, true)
        if (sessionId === undefined) {
          throw new RemoteError(BOT_ERROR_CODES.notReady, 'Bot Home session is not ready for scheduled automation', {
            service: 'home-session',
            reason: 'home-session-missing',
          })
        }
        resolvedTargetSessionId = sessionId
        let result: unknown
        try {
          result = await schedule.create({
            title,
            prompt: schedulePrompt as string,
            timing: trigger.timing,
            target: { kind: 'session', sessionId },
          })
        } catch (error) {
          throw this.mapScheduleError(error, { automationId })
        }
        scheduleId = parseScheduleReturnedId(result)
        if (scheduleId === undefined) {
          throw new RemoteError(BOT_ERROR_CODES.notReady, 'Host schedule create returned no task id', { service: 'schedule', reason: 'schedule-invalid-response' })
        }
        if (!enabled) {
          try {
            await schedule.edit({ id: scheduleId, action: 'update', patch: { active: false } })
          } catch (error) {
            try { await schedule.edit({ id: scheduleId, action: 'delete' }) } catch { /* rollback best effort */ }
            throw this.mapScheduleError(error, { automationId })
          }
        }
      } else {
        storedTrigger = {
          kind: 'webhook',
          ...(trigger.subscriptionId === undefined ? {} : { subscriptionId: trigger.subscriptionId }),
          events: trigger.events,
        }
        resolvedTargetSessionId = await this.resolveTargetSession(botId, targetSessionId, false)
      }
      const record: AutomationRecord = {
        automationId,
        botId,
        name: title,
        trigger: storedTrigger,
        enabled,
        ...(scheduleId === undefined ? {} : { scheduleId }),
        ...(resolvedTargetSessionId === undefined ? {} : { targetSessionId: resolvedTargetSessionId }),
        ...(issueId === undefined ? {} : { issueId }),
        ...(channelId === undefined ? {} : { channelId }),
        ...(storedTrigger.kind === 'webhook' && storedTrigger.subscriptionId !== undefined ? { webhookSubscriptionId: storedTrigger.subscriptionId } : {}),
        rev: 1,
        createdAt: now,
        updatedAt: now,
      }
      try {
        await this.deps.queue.run(async () => {
          const domain = await this.deps.store.openDomainForWrite()
          await this.writeRecordInDomain(domain, record)
        })
      } catch (error) {
        if (scheduleId !== undefined) {
          const schedule = this.scheduleService()
          try { await schedule?.edit?.({ id: scheduleId, action: 'delete' }) } catch { /* rollback best effort */ }
        }
        throw error
      }
      this.metrics?.increment('automation_create_total', 1, { trigger: record.trigger.kind })
      this.log('info', 'created', { automationId, botId, scheduleId: record.scheduleId })
      return await this.automationDto(record)
    })
  }

  /** Update one automation rule with `expectedRev` optimistic locking and `requestId` idempotency. */
  async updateAutomation(request: UpdateAutomationRequestDto): Promise<AutomationDto> {
    await this.deps.store.ensureInitialized()
    if (!isRecord(request)) invalid('request', 'must-be-object')
    const requestId = this.deps.store.validateRequestId(request.requestId)
    const automationId = requiredString(request.automationId, 'automationId', 200)
    const expectedRev = request.expectedRev === undefined ? undefined : request.expectedRev
    if (expectedRev !== undefined && (typeof expectedRev !== 'number' || !Number.isInteger(expectedRev) || expectedRev < 0)) {
      invalid('expectedRev', 'invalid')
    }
    if (!isRecord(request.patch)) invalid('patch', 'must-be-object')
    const patchRaw = request.patch as Record<string, unknown>
    const allowedKeys = ['title', 'prompt', 'trigger', 'enabled', 'targetSessionId', 'issueId', 'channelId']
    for (const key of Object.keys(patchRaw)) {
      if (!allowedKeys.includes(key)) invalid(`patch.${key}`, 'unknown')
    }
    const patch: UpdateAutomationPatchDto = {
      ...(patchRaw.title === undefined ? {} : { title: requiredString(patchRaw.title, 'patch.title', 120) }),
      ...(patchRaw.prompt === undefined ? {} : { prompt: requiredString(patchRaw.prompt, 'patch.prompt', 4096) }),
      ...(patchRaw.trigger === undefined ? {} : { trigger: normalizeTriggerDto(normalizeTriggerInput(patchRaw.trigger) as AutomationTriggerRecord) }),
      ...(patchRaw.enabled === undefined ? {} : { enabled: boolValue(patchRaw.enabled, 'patch.enabled') }),
      ...(patchRaw.targetSessionId === undefined ? {} : { targetSessionId: optionalString(patchRaw.targetSessionId, 'patch.targetSessionId', 200) }),
      ...(patchRaw.issueId === undefined ? {} : { issueId: optionalString(patchRaw.issueId, 'patch.issueId', 200) }),
      ...(patchRaw.channelId === undefined ? {} : { channelId: optionalString(patchRaw.channelId, 'patch.channelId', 80) }),
    }
    if (patch.channelId !== undefined && !/^CHN-\d+$/.test(patch.channelId)) invalid('patch.channelId', 'invalid')
    if (Object.keys(patch).length === 0) invalid('patch', 'empty')
    if (typeof patch.prompt === 'string' && Buffer.byteLength(patch.prompt, 'utf8') > 4096) invalid('patch.prompt', 'too-large')
    const triggerPatch = patchRaw.trigger === undefined ? undefined : normalizeTriggerInput(patchRaw.trigger)
    const fingerprint = { automationId, expectedRev, patch: { ...patch, ...(triggerPatch === undefined ? {} : { trigger: triggerPatch }) } }
    return await this.deps.store.runIdempotent('remote:automation.update', requestId, fingerprint, async () => {
      const current = await this.loadRecord(automationId)
      if (current === undefined) throw new RemoteError(BOT_ERROR_CODES.notFound, `automation "${automationId}" does not exist`, { automationId })
      if (expectedRev !== undefined && expectedRev !== current.rev) {
        throw new RemoteError(BOT_ERROR_CODES.conflict, 'automation revision conflict', {
          rev: current.rev,
          entity: 'automation',
          automationId,
          requestId,
        })
      }
      const bot = await this.getBotView(current.botId)
      if (bot === undefined || bot.archivedAt !== undefined) {
        throw new RemoteError(BOT_ERROR_CODES.notFound, `bot "${current.botId}" does not exist`, { botId: current.botId })
      }
      const nextTitle = patch.title ?? current.name
      const nextEnabled = patch.enabled ?? current.enabled
      const nextIssueId = patch.issueId === undefined ? current.issueId : patch.issueId
      const nextChannelId = patch.channelId === undefined ? current.channelId : patch.channelId
      const schedule = this.scheduleService()
      let nextTrigger: AutomationTriggerRecord
      let nextScheduleId = current.scheduleId
      let nextTargetSessionId = patch.targetSessionId ?? current.targetSessionId
      const targetChanged = patch.targetSessionId !== undefined
      if (triggerPatch !== undefined && triggerPatch.kind === 'schedule') {
        if (schedule === undefined) throw this.scheduleUnavailable(automationId)
        const sessionId = await this.resolveTargetSession(current.botId, nextTargetSessionId, true)
        if (sessionId === undefined) {
          throw new RemoteError(BOT_ERROR_CODES.notReady, 'Bot Home session is not ready for scheduled automation', {
            service: 'home-session',
            reason: 'home-session-missing',
          })
        }
        nextTargetSessionId = sessionId
        nextTrigger = { kind: 'schedule', timing: triggerPatch.timing }
        // Prompt is read through from `ctx.schedule` when omitted; schedule.edit keeps the stored prompt.
        if (current.trigger.kind === 'schedule' && current.scheduleId !== undefined) {
          await this.editSchedule(schedule, current, automationId, {
            title: nextTitle,
            ...(patch.prompt === undefined ? {} : { prompt: patch.prompt }),
            timing: triggerPatch.timing,
            target: { kind: 'session', sessionId },
            ...(nextEnabled !== current.enabled ? { active: nextEnabled } : {}),
          }).then((result) => {
            nextScheduleId = result.scheduleId ?? nextScheduleId
          })
        } else {
          if (current.scheduleId !== undefined) {
            try { await schedule.edit({ id: current.scheduleId, action: 'delete' }) } catch (error) { throw this.mapScheduleError(error, { automationId }) }
          }
          const prompt = patch.prompt ?? await this.schedulePromptFor(current)
          if (prompt === undefined) invalid('patch.prompt', 'required')
          const created = await schedule.create({ title: nextTitle, prompt, timing: triggerPatch.timing, target: { kind: 'session', sessionId } })
          const createdId = parseScheduleReturnedId(created)
          if (createdId === undefined) throw new RemoteError(BOT_ERROR_CODES.notReady, 'Host schedule create returned no task id', { service: 'schedule', reason: 'schedule-invalid-response' })
          nextScheduleId = createdId
          if (!nextEnabled) {
            try { await schedule.edit({ id: createdId, action: 'update', patch: { active: false } }) } catch (error) { throw this.mapScheduleError(error, { automationId }) }
          }
        }
      } else if (triggerPatch !== undefined && triggerPatch.kind === 'webhook') {
        if (current.scheduleId !== undefined) {
          if (schedule === undefined) throw this.scheduleUnavailable(automationId)
          try { await schedule.edit({ id: current.scheduleId, action: 'delete' }) } catch (error) { throw this.mapScheduleError(error, { automationId }) }
          nextScheduleId = undefined
        }
        nextTrigger = {
          kind: 'webhook',
          ...(triggerPatch.subscriptionId === undefined ? {} : { subscriptionId: triggerPatch.subscriptionId }),
          events: triggerPatch.events,
        }
      } else {
        nextTrigger = current.trigger
        if (nextTrigger.kind === 'schedule') {
          if (schedule === undefined) {
            if (patch.title !== undefined || patch.prompt !== undefined || targetChanged || nextEnabled !== current.enabled) {
              throw this.scheduleUnavailable(automationId)
            }
          } else {
            const sessionId = await this.resolveTargetSession(current.botId, targetChanged ? nextTargetSessionId : current.targetSessionId, true)
            if (sessionId === undefined) {
              throw new RemoteError(BOT_ERROR_CODES.notReady, 'Bot Home session is not ready for scheduled automation', {
                service: 'home-session',
                reason: 'home-session-missing',
              })
            }
            nextTargetSessionId = sessionId
            if (current.scheduleId === undefined) {
              const prompt = patch.prompt ?? await this.schedulePromptFor(current)
              if (prompt === undefined) invalid('patch.prompt', 'required')
              const created = await schedule.create({ title: nextTitle, prompt, timing: nextTrigger.timing, target: { kind: 'session', sessionId } })
              const createdId = parseScheduleReturnedId(created)
              if (createdId === undefined) throw new RemoteError(BOT_ERROR_CODES.notReady, 'Host schedule create returned no task id', { service: 'schedule', reason: 'schedule-invalid-response' })
              nextScheduleId = createdId
            } else if (patch.title !== undefined || patch.prompt !== undefined || targetChanged || nextEnabled !== current.enabled) {
              await this.editSchedule(schedule, current, automationId, {
                title: nextTitle,
                ...(patch.prompt === undefined ? {} : { prompt: patch.prompt }),
                target: { kind: 'session', sessionId },
                active: nextEnabled,
              })
            }
          }
        }
      }
      if (nextTrigger.kind === 'webhook' && nextChannelId === undefined && nextTrigger.subscriptionId === undefined) {
        invalid('channelId', 'channel-or-subscription-required')
      }
      const now = this.deps.now()
      const next: AutomationRecord = {
        automationId: current.automationId,
        botId: current.botId,
        name: nextTitle,
        trigger: nextTrigger,
        enabled: nextEnabled,
        ...(nextScheduleId === undefined ? {} : { scheduleId: nextScheduleId }),
        ...(nextTargetSessionId === undefined ? {} : { targetSessionId: nextTargetSessionId }),
        ...(nextIssueId === undefined ? {} : { issueId: nextIssueId }),
        ...(nextChannelId === undefined ? {} : { channelId: nextChannelId }),
        ...(nextTrigger.kind === 'webhook' && nextTrigger.subscriptionId !== undefined ? { webhookSubscriptionId: nextTrigger.subscriptionId } : {}),
        rev: current.rev + 1,
        createdAt: current.createdAt,
        updatedAt: now,
      }
      await this.deps.queue.run(async () => {
        const domain = await this.deps.store.openDomainForWrite()
        const latest = await this.currentRowInDomain(domain, automationId)
        if (latest === undefined) throw new RemoteError(BOT_ERROR_CODES.notFound, `automation "${automationId}" does not exist`, { automationId })
        if (latest.rev !== current.rev) {
          throw new RemoteError(BOT_ERROR_CODES.conflict, 'automation revision conflict', { rev: latest.rev, entity: 'automation', automationId, requestId })
        }
        await this.writeRecordInDomain(domain, next)
      })
      this.log('info', 'updated', { automationId, botId: current.botId })
      return await this.automationDto(next)
    })
  }

  private async editSchedule(
    schedule: ScheduleServiceLike,
    current: AutomationRecord,
    automationId: string,
    patch: NonNullable<Parameters<ScheduleServiceLike['edit']>[0]['patch']>,
  ): Promise<{ readonly scheduleId?: string }> {
    let edited: unknown
    const updatedAt = await this.scheduleUpdatedAtFor(current)
    try {
      edited = await schedule.edit({
        id: current.scheduleId as string,
        action: 'update',
        patch,
        ...(updatedAt === undefined ? {} : { expectedUpdatedAt: updatedAt }),
      })
    } catch (error) {
      throw this.mapScheduleError(error, { automationId })
    }
    if (isRecord(edited) && edited.code === 'schedule_conflict') {
      throw new RemoteError(BOT_ERROR_CODES.conflict, 'schedule task changed concurrently', { entity: 'schedule', automationId })
    }
    if (isRecord(edited) && edited.code === 'schedule_not_found') {
      // The referenced task was removed outside Bots: recreate it from the rule.
      const prompt = patch.prompt ?? await this.schedulePromptFor(current)
      if (prompt === undefined || patch.timing === undefined) {
        throw this.scheduleUnavailable(automationId)
      }
      const created = await schedule.create({
        title: patch.title ?? current.name,
        prompt,
        timing: patch.timing,
        ...(patch.target === undefined ? {} : { target: patch.target }),
      })
      const createdId = parseScheduleReturnedId(created)
      if (createdId === undefined) throw new RemoteError(BOT_ERROR_CODES.notReady, 'Host schedule create returned no task id', { service: 'schedule', reason: 'schedule-invalid-response' })
      if (patch.active === false) {
        try { await schedule.edit({ id: createdId, action: 'update', patch: { active: false } }) } catch (error) { throw this.mapScheduleError(error, { automationId }) }
      }
      return { scheduleId: createdId }
    }
    return {}
  }

  private async scheduleUpdatedAtFor(record: AutomationRecord): Promise<string | undefined> {
    if (record.scheduleId === undefined) return undefined
    const schedule = this.scheduleService()
    if (schedule === undefined || typeof schedule.view !== 'function') return undefined
    try {
      return parseScheduleUpdatedAt(await schedule.view({ id: record.scheduleId }))
    } catch {
      return undefined
    }
  }

  /** Delete one automation and its referenced Host schedule task when present. */
  async deleteAutomation(request: DeleteAutomationRequestDto): Promise<DeleteAutomationResultDto> {
    await this.deps.store.ensureInitialized()
    if (!isRecord(request)) invalid('request', 'must-be-object')
    const requestId = this.deps.store.validateRequestId(request.requestId)
    const automationId = requiredString(request.automationId, 'automationId', 200)
    const expectedRev = request.expectedRev
    if (expectedRev !== undefined && (typeof expectedRev !== 'number' || !Number.isInteger(expectedRev) || expectedRev < 0)) {
      invalid('expectedRev', 'invalid')
    }
    return await this.deps.store.runIdempotent('remote:automation.delete', requestId, { automationId, expectedRev }, async () => {
      const current = await this.loadRecord(automationId)
      if (current === undefined) throw new RemoteError(BOT_ERROR_CODES.notFound, `automation "${automationId}" does not exist`, { automationId })
      if (expectedRev !== undefined && expectedRev !== current.rev) {
        throw new RemoteError(BOT_ERROR_CODES.conflict, 'automation revision conflict', {
          rev: current.rev,
          entity: 'automation',
          automationId,
          requestId,
        })
      }
      if (current.scheduleId !== undefined) {
        const schedule = this.scheduleService()
        if (schedule === undefined || typeof schedule.edit !== 'function') throw this.scheduleUnavailable(automationId)
        try {
          const removed = await schedule.edit({ id: current.scheduleId, action: 'delete' })
          if (isRecord(removed) && removed.code === 'schedule_conflict') {
            throw new RemoteError(BOT_ERROR_CODES.conflict, 'schedule task changed concurrently', { entity: 'schedule', automationId })
          }
        } catch (error) {
          if (error instanceof RemoteError) throw error
          if (errorCodeOf(error) !== 'schedule_not_found') throw this.mapScheduleError(error, { automationId })
        }
      }
      await this.deps.queue.run(async () => {
        const domain = await this.deps.store.openDomainForWrite()
        const latest = await this.currentRowInDomain(domain, automationId)
        if (latest === undefined) return
        if (latest.rev !== current.rev) {
          throw new RemoteError(BOT_ERROR_CODES.conflict, 'automation revision conflict', {
            rev: latest.rev,
            entity: 'automation',
            automationId,
            requestId,
          })
        }
        await domain.table('automations').delete(automationId)
        await this.deps.store.touchRevision(domain, { scope: 'bot', botId: current.botId })
      })
      this.log('info', 'deleted', { automationId, botId: current.botId })
      return { automationId, deleted: true }
    })
  }

  /** List automation rules, newest updated first, optionally filtered by Bot. */
  async listAutomations(options?: ListAutomationsOptionsDto): Promise<AutomationDto[]> {
    await this.deps.store.ensureInitialized()
    const botId = options?.botId === undefined ? undefined : requiredString(options.botId, 'botId', 200)
    const domain = await this.deps.ready
    const records: AutomationRecord[] = []
    for (const [, row] of domain.table('automations').entries()) {
      const record = recordFromRow(row as unknown as Record<string, unknown>)
      if (record === undefined) continue
      if (botId !== undefined && record.botId !== botId) continue
      records.push(record)
    }
    records.sort((left, right) => right.updatedAt - left.updatedAt || right.createdAt - left.createdAt || left.automationId.localeCompare(right.automationId))
    const out: AutomationDto[] = []
    for (const record of records) out.push(await this.automationDto(record))
    return out
  }

  /** Read one automation rule. */
  async getAutomation(automationId: string): Promise<AutomationDto> {
    await this.deps.store.ensureInitialized()
    const id = requiredString(automationId, 'automationId', 200)
    const record = await this.loadRecord(id)
    if (record === undefined) throw new RemoteError(BOT_ERROR_CODES.notFound, `automation "${id}" does not exist`, { automationId: id })
    return await this.automationDto(record)
  }

  /**
   * Manually run one automation now: schedule rules call `ctx.schedule.run({id})`
   * and return the schedule receipt reference; webhook rules enqueue one bounded
   * wake. No run history is written locally.
   */
  async runAutomation(request: RunAutomationRequestDto): Promise<AutomationRunDto> {
    await this.deps.store.ensureInitialized()
    if (!isRecord(request)) invalid('request', 'must-be-object')
    const requestId = this.deps.store.validateRequestId(request.requestId)
    const automationId = requiredString(request.automationId, 'automationId', 200)
    return await this.deps.store.runIdempotent('remote:automation.run', requestId, { automationId }, async () => {
      const record = await this.loadRecord(automationId)
      if (record === undefined) throw new RemoteError(BOT_ERROR_CODES.notFound, `automation "${automationId}" does not exist`, { automationId })
      const now = this.deps.now()
      if (record.trigger.kind === 'schedule') {
        const schedule = this.scheduleService()
        if (schedule === undefined) throw this.scheduleUnavailable(automationId)
        if (record.scheduleId === undefined) {
          return {
            runId: `run_${randomUUID()}`,
            automationId,
            trigger: 'manual',
            status: 'failed',
            at: now,
            errorCode: 'schedule-missing',
            summary: 'manual run failed: automation has no Host schedule task',
          }
        }
        let raw: unknown
        try {
          raw = await schedule.run({ id: record.scheduleId })
        } catch (error) {
          throw this.mapScheduleError(error, { automationId })
        }
        if (isRecord(raw) && typeof raw.code === 'string') {
          if (raw.code === 'schedule_execution_pending') {
            return { runId: `run_${randomUUID()}`, automationId, trigger: 'manual', status: 'scheduled', at: now, errorCode: 'schedule-execution-pending', summary: 'manual run already queued or running for this schedule task' }
          }
          if (raw.code === 'schedule_not_found') {
            return { runId: `run_${randomUUID()}`, automationId, trigger: 'manual', status: 'failed', at: now, errorCode: 'schedule_not_found', summary: 'manual run failed: Host schedule task is missing' }
          }
          return { runId: `run_${randomUUID()}`, automationId, trigger: 'manual', status: 'failed', at: now, errorCode: sanitizeCode(raw.code), summary: 'manual run refused by Host schedule' }
        }
        const lastDelivery = isRecord(raw) && isRecord(raw.lastDelivery) ? raw.lastDelivery : undefined
        const messageId = lastDelivery !== undefined && typeof lastDelivery.messageId === 'string' ? lastDelivery.messageId : undefined
        return {
          runId: `run_${randomUUID()}`,
          automationId,
          trigger: 'manual',
          status: 'delivered',
          at: now,
          ...(messageId === undefined ? {} : { scheduleMessageId: messageId }),
          summary: 'manual schedule run delivered',
        }
      }
      await this.enqueueAutomationWake(record, `automation:${automationId}:run:${requestId}`, 'automation-manual', {
        eventSummary: 'manual run requested',
      })
      return { runId: `run_${randomUUID()}`, automationId, trigger: 'manual', status: 'triggered', at: now, summary: 'manual wake queued' }
    })
  }

  private async enqueueAutomationWake(
    record: AutomationRecord,
    idempotencyKey: string,
    kind: 'automation-manual' | 'automation-webhook' | 'automation-channel-event',
    context: {
      readonly channelId?: string
      readonly eventType?: string
      readonly eventSeq?: string
      readonly eventSummary?: string
      readonly subscriptionId?: string
    },
  ): Promise<void> {
    if (this.deps.wake === undefined) {
      throw new RemoteError(BOT_ERROR_CODES.notReady, 'wake outbox service is unavailable', { service: 'wake', reason: 'wake-unavailable' })
    }
    const eventPart = context.eventSummary === undefined
      ? (context.eventType === undefined ? '' : ` Event ${context.eventType}${context.eventSeq === undefined ? '' : ` #${context.eventSeq}`}`)
      : ` Event ${context.eventType ?? 'webhook'} #${context.eventSeq ?? '?'}: ${context.eventSummary}`
    const fact = truncate(`Automation ${record.name}${eventPart}`, 280)
    const requiredAction = truncate(
      `Review the automation event ${context.eventType ?? 'webhook'}:${context.eventSeq ?? '?'} in Matter Agent Channel and act when needed.`,
      200,
    )
    try {
      await this.deps.wake.enqueue({
        botId: record.botId,
        ...(record.issueId === undefined ? {} : { issueId: record.issueId }),
        ...(record.channelId === undefined ? {} : { channelId: record.channelId }),
        kind: 'wake',
        idempotencyKey,
        digestItem: {
          ...(record.issueId === undefined ? {} : { issueId: record.issueId }),
          kind,
          fact,
          requiredAction,
          idempotencyKey,
        },
      })
    } catch (error) {
      if (error instanceof RemoteError) throw error
      const code = errorCodeOf(error)
      throw new RemoteError(BOT_ERROR_CODES.notReady, `automation wake enqueue failed: ${truncate(error instanceof Error ? error.message : 'wake failed', 200)}`, {
        service: 'wake',
        reason: sanitizeCode(code),
      })
    }
  }

  /** Whether one webhook rule matches an inbound event (channel, subscription and type filters). */
  private webhookRuleMatches(record: AutomationRecord, event: AutomationInboundEvent): boolean {
    if (record.trigger.kind !== 'webhook') return false
    const trigger = record.trigger
    if (trigger.subscriptionId !== undefined) {
      if (event.subscriptionId !== trigger.subscriptionId) return false
    } else if (record.channelId !== undefined) {
      if (event.channelId !== record.channelId) return false
    } else {
      return false
    }
    if (trigger.events.includes('*')) return true
    return trigger.events.includes(event.eventType)
  }

  /**
   * Ingest one bounded event from a thin entry (experimental webhook runtime or
   * Matter Channel SSE). Matched enabled webhook rules enqueue one wake each;
   * the wake outbox idempotency key (`<automationId>:<sourceEventId>`) makes
   * repeated deliveries of the same source event a no-op.
   */
  async ingressInboundEvent(event: AutomationInboundEvent): Promise<AutomationIngressResult> {
    const sourceEventId = requiredString(event.sourceEventId, 'sourceEventId', 200)
    const eventType = requiredString(event.eventType, 'eventType', 120)
    const channelId = event.channelId === undefined ? undefined : requiredString(event.channelId, 'channelId', 80)
    const subscriptionId = event.subscriptionId === undefined ? undefined : requiredString(event.subscriptionId, 'subscriptionId', 80)
    const summary = event.summary === undefined ? undefined : truncate(event.summary, 1024)
    await this.deps.store.ensureInitialized()
    const domain = await this.deps.ready
    const normalized: AutomationInboundEvent = {
      sourceEventId,
      eventType,
      ...(channelId === undefined ? {} : { channelId }),
      ...(subscriptionId === undefined ? {} : { subscriptionId }),
      ...(summary === undefined ? {} : { summary }),
    }
    let matched = 0
    let triggered = 0
    let skipped = 0
    for (const [, row] of domain.table('automations').entries()) {
      const record = recordFromRow(row as unknown as Record<string, unknown>)
      if (record === undefined || record.trigger.kind !== 'webhook') continue
      if (!this.webhookRuleMatches(record, normalized)) continue
      matched += 1
      if (!record.enabled) {
        skipped += 1
        continue
      }
      const idempotencyKey = `automation:${record.automationId}:event:${sourceEventId}`
      await this.enqueueAutomationWake(record, idempotencyKey, 'automation-webhook', {
        ...(normalized.channelId === undefined ? {} : { channelId: normalized.channelId }),
        ...(normalized.subscriptionId === undefined ? {} : { subscriptionId: normalized.subscriptionId }),
        eventType: normalized.eventType,
        eventSeq: sourceEventId,
        ...(normalized.summary === undefined ? {} : { eventSummary: normalized.summary }),
      })
      triggered += 1
      this.metrics?.increment('automation_event_triggered', 1, { automationId: record.automationId })
    }
    if (matched > 0) this.log('info', 'event-ingested', { code: `${eventType}:matched=${matched} triggered=${triggered} skipped=${skipped}` })
    return { matched, triggered, skipped }
  }

  /**
   * Map one experimental `ctx.webhookRuntime` delivery into the thin entry.
   * The runtime owns provider authentication; this validates only the bounded
   * event summary and deduplicates on the provider `source` + `deliveryId`.
   */
  async handleWebhookDelivery(delivery: Readonly<{
    readonly kind: string
    readonly source: string
    readonly deliveryId: string
    readonly event: unknown
    readonly receivedAt: number
  }>): Promise<AutomationIngressResult | undefined> {
    if (!isRecord(delivery)) return undefined
    const source = typeof delivery.source === 'string' && delivery.source.length > 0 ? delivery.source : undefined
    const deliveryId = typeof delivery.deliveryId === 'string' && delivery.deliveryId.length > 0 ? delivery.deliveryId : undefined
    if (source === undefined || deliveryId === undefined) return undefined
    const raw = isRecord(delivery.event) ? delivery.event : {}
    const eventType = typeof raw['eventType'] === 'string' && raw['eventType'].length > 0
      ? raw['eventType']
      : typeof raw['type'] === 'string' && raw['type'].length > 0
        ? raw['type']
        : 'event/received'
    const channelId = typeof raw['channelId'] === 'string' && raw['channelId'].length > 0 ? raw['channelId'] : undefined
    const subscriptionId = typeof raw['subscriptionId'] === 'string' && raw['subscriptionId'].length > 0
      ? raw['subscriptionId']
      : typeof raw['webhookId'] === 'string' && raw['webhookId'].length > 0
        ? raw['webhookId']
        : undefined
    const summarySource = typeof raw['summary'] === 'string' ? raw['summary'] : undefined
    return await this.ingressInboundEvent({
      sourceEventId: `${source}:${deliveryId}`,
      eventType,
      ...(channelId === undefined ? {} : { channelId }),
      ...(subscriptionId === undefined ? {} : { subscriptionId }),
      ...(summarySource === undefined ? {} : { summary: summarySource }),
    })
  }

  /**
   * Route one Matter `channel/*` frame from the shared SSE consumer into the
   * webhook rules (Matter Channel event source). The per-channel cursor in
   * `event_cursors` records the last observed frame seq; repeated frames are
   * deduplicated by the wake outbox idempotency key.
   */
  async handleChannelFrame(frame: {
    readonly seq: number
    readonly type: string
    readonly entityKind?: string
    readonly entityId?: string
    readonly fields?: Readonly<Record<string, { readonly from?: unknown; readonly to?: unknown }>>
  }): Promise<AutomationIngressResult | undefined> {
    if (!frame.type.startsWith('channel/')) return undefined
    if (frame.type === 'channel/webhook-alert') return undefined
    const fields = frame.fields ?? {}
    const valueOf = (key: string): string | undefined => {
      const raw = fields[key]?.to
      return typeof raw === 'string' && raw.length > 0 ? raw : undefined
    }
    const channelId = valueOf('channelId') ?? (frame.entityKind === 'channel' ? frame.entityId : undefined)
    const subscriptionId = frame.type === 'channel/webhook-delivery' ? valueOf('webhookId') : undefined
    if (channelId === undefined && subscriptionId === undefined) return undefined
    const summary = truncate(
      [
        valueOf('status') ?? valueOf('kind') ?? '',
        valueOf('eventType') ?? '',
        valueOf('deliveryId') ?? valueOf('messageId') ?? frame.entityId ?? '',
      ].filter(part => part.length > 0).join(' '),
      256,
    )
    const result = await this.ingressInboundEvent({
      sourceEventId: `channel:${frame.seq}`,
      eventType: frame.type,
      ...(channelId === undefined ? {} : { channelId }),
      ...(subscriptionId === undefined ? {} : { subscriptionId }),
      ...(summary.length === 0 ? {} : { summary }),
    })
    if (channelId !== undefined && frame.seq > 0) {
      await this.deps.queue.run(async () => {
        const domain = await this.deps.store.openDomainForWrite()
        const key = `${AUTOMATION_CHANNEL_CURSOR_PREFIX}${channelId}`
        const current = domain.table('event_cursors').get(key) as unknown as { readonly cursor?: number; readonly updatedAt?: number } | undefined
        if (current !== undefined && typeof current.cursor === 'number' && current.cursor >= frame.seq) return
        await domain.table('event_cursors').put(key, { cursorKey: key, cursor: frame.seq, updatedAt: this.deps.now() } as never)
      })
    }
    return result
  }

  /** Read one thin-entry cursor for diagnostics/tests. */
  async eventCursor(cursorKey: string): Promise<number | undefined> {
    await this.deps.store.ensureInitialized()
    const domain = await this.deps.ready
    const row = domain.table('event_cursors').get(cursorKey) as unknown as { readonly cursor?: number } | undefined
    return typeof row?.cursor === 'number' ? row.cursor : undefined
  }

  /**
   * Retention cleanup: expire idempotency keys, sent/dead outbox rows, old
   * terminal worker runs, and old `bot_events` audit rows (`eventsDays`).
   * Rules and schedule history are never pruned here (`ctx.schedule` owns task
   * retention; frozen legacy directories are untouched). Updates `global.lastCleanupAt`.
   */
  async runCleanup(nowArg?: number): Promise<AutomationCleanupResult> {
    await this.deps.store.ensureInitialized()
    const now = nowArg ?? this.deps.now()
    const retention = this.deps.config.retention
    const day = 86_400_000
    const outboxSentCutoff = now - Math.max(0, retention.outboxSentDays) * day
    const outboxDeadCutoff = now - Math.max(0, retention.outboxDeadDays) * day
    const workerRunsCutoff = now - Math.max(0, retention.workerRunsDays) * day
    const eventsCutoff = now - Math.max(0, retention.eventsDays) * day
    return await this.deps.queue.run(async () => {
      const domain = await this.deps.store.openDomainForWrite()
      let idempotencyKeysDeleted = 0
      for (const [key, row] of [...domain.table('idempotency_keys').entries()]) {
        if (typeof row.expiresAt === 'number' && row.expiresAt <= now) {
          await domain.table('idempotency_keys').delete(key)
          idempotencyKeysDeleted += 1
        }
      }
      let outboxDeleted = 0
      for (const [key, row] of [...domain.table('mail_outbox').entries()]) {
        if (row.state === 'sent' && typeof row.sentAt === 'number' && row.sentAt < outboxSentCutoff) {
          await domain.table('mail_outbox').delete(key)
          outboxDeleted += 1
        } else if (row.state === 'dead' && typeof row.updatedAt === 'number' && row.updatedAt < outboxDeadCutoff) {
          await domain.table('mail_outbox').delete(key)
          outboxDeleted += 1
        }
      }
      let workerRunsDeleted = 0
      for (const [key, row] of [...domain.table('worker_runs').entries()]) {
        const state = typeof row.state === 'string' ? row.state : typeof row.status === 'string' ? row.status : undefined
        if (state !== 'succeeded' && state !== 'failed' && state !== 'canceled' && state !== 'dead') continue
        const finishedAt = typeof row.finishedAt === 'number' ? row.finishedAt : typeof row.updatedAt === 'number' ? row.updatedAt : undefined
        if (finishedAt !== undefined && finishedAt < workerRunsCutoff) {
          await domain.table('worker_runs').delete(key)
          workerRunsDeleted += 1
        }
      }
      let botEventsDeleted = 0
      for (const [key, row] of [...domain.table('bot_events').entries()]) {
        if (typeof row.at === 'number' && row.at < eventsCutoff) {
          await domain.table('bot_events').delete(key)
          botEventsDeleted += 1
        }
      }
      const global = domain.global.get()
      await domain.global.set({ ...global, lastCleanupAt: now })
      this.log('info', 'cleanup', {
        code: `idempotency=${idempotencyKeysDeleted} outbox=${outboxDeleted} workerRuns=${workerRunsDeleted} botEvents=${botEventsDeleted}`,
      })
      return { idempotencyKeysDeleted, outboxDeleted, workerRunsDeleted, botEventsDeleted }
    })
  }

  /**
   * Register the experimental `ctx.webhookRuntime` rule when that service is
   * mounted; absent, the thin entry degrades to the Matter Channel event source
   * and `automationDto.degradedReason` reports `webhook-runtime-unavailable`.
   * Mounting is observed through `ctx.inject(['webhookRuntime'], ...)`.
   */
  private installWebhookRuntimeRule(): void {
    if (this.webhookRuntimeRequested) return
    this.webhookRuntimeRequested = true
    const registerNow = (scope: Context): (() => void) => {
      const runtime = getHostService<WebhookRuntimeLike>(scope, 'webhookRuntime')
      if (runtime === undefined || typeof runtime.register !== 'function') return () => {}
      try {
        const dispose = runtime.register({
          id: 'dsh-bots-automations',
          kind: AUTOMATION_WEBHOOK_KIND,
          run: async (delivery) => {
            try {
              await this.handleWebhookDelivery(delivery)
            } catch (error) {
              this.log('warn', 'webhook-delivery-failed', { code: errorCodeOf(error) })
            }
            return null
          },
        })
        this.log('info', 'webhook-runtime-registered', {})
        return () => {
          try { void dispose?.() } catch { /* rule may already be gone */ }
        }
      } catch (error) {
        this.log('warn', 'webhook-runtime-register-failed', { code: errorCodeOf(error) })
        return () => {}
      }
    }
    if (typeof this.ctx.inject === 'function') {
      try {
        this.ctx.inject(['webhookRuntime'], (scope) => {
          const dispose = registerNow(scope)
          const effect = (scope as unknown as { readonly effect?: (cb: () => () => void, label?: string) => unknown }).effect
          if (typeof effect === 'function') {
            try {
              effect.call(scope, () => dispose, 'dsh-bots: automation webhook runtime rule')
              return
            } catch { /* fall through to immediate cleanup ownership */ }
          }
          dispose()
        })
        return
      } catch {
        // Fall through to the synchronous lookup below.
      }
    }
    this.webhookRuleOff = registerNow(this.ctx)
  }

  /** Register the scheduler `cleanup` handler and daily cleanup timer (owned by ctx.effect). */
  start(): void {
    if (this.cleanupHandlerOff === undefined && this.deps.scheduler !== undefined && typeof this.deps.scheduler.registerHandler === 'function') {
      this.cleanupHandlerOff = this.deps.scheduler.registerHandler('cleanup', async () => {
        await this.runCleanup()
      }, { silent: true })
    }
    if (this.cleanupTimer === undefined && this.deps.enableCleanupTimer !== false) {
      const timer = setInterval(() => {
        void this.runCleanupIfDue().catch(() => undefined)
      }, 3_600_000)
      timer.unref?.()
      this.cleanupTimer = timer
    }
    this.installWebhookRuntimeRule()
    const effect = (this.ctx as unknown as { readonly effect?: (cb: () => () => void, label?: string) => unknown }).effect
    if (typeof effect === 'function') {
      effect.call(this.ctx, () => () => {
        this.dispose()
      }, 'dsh-bots: automations')
    }
    void this.runCleanupIfDue().catch(() => undefined)
  }

  private async runCleanupIfDue(): Promise<void> {
    try {
      const domain = await this.deps.ready
      const last = domain.global.get().lastCleanupAt
      if (last > 0 && this.deps.now() - last < 86_400_000) return
      await this.runCleanup()
    } catch (error) {
      this.log('warn', 'cleanup-failed', { code: errorCodeOf(error) })
    }
  }

  /** Stop the cleanup timer, scheduler handler registration, and webhook runtime rule. */
  dispose(): void {
    if (this.cleanupTimer !== undefined) {
      clearInterval(this.cleanupTimer)
      this.cleanupTimer = undefined
    }
    if (this.webhookRuleOff !== undefined) {
      try { void this.webhookRuleOff() } catch { /* rule may already be gone */ }
      this.webhookRuleOff = undefined
    }
    if (this.cleanupHandlerOff !== undefined) {
      try { this.cleanupHandlerOff() } catch { /* handler may already be gone */ }
      this.cleanupHandlerOff = undefined
    }
  }
}
