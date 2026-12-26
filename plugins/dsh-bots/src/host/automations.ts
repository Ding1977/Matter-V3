/**
 * Automations (§16.3 / §16.6 / §16.14): durable `automations` records,
 * owner-only CRUD via `dshBots` Remote methods, Host schedule registration
 * through `ctx.schedule`, an inbound webhook/event entry with
 * `<subscriptionId>:<eventSeq>` idempotency, bounded run history (no prompts,
 * bodies, or secrets in history/outbox/events), optimistic `rev` locking,
 * `requestId` idempotency, and retention cleanup.
 *
 * No agent tools are registered for Automations: creating, editing or deleting
 * a user's automation is an owner authorization/confirmation action (§16.14).
 */
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { BOT_ERROR_CODES } from '../shared/error-codes.ts'
import type {
  AutomationDto,
  AutomationRunDto,
  AutomationTimingDto,
  AutomationTriggerDto,
  CreateAutomationRequestDto,
  DeleteAutomationRequestDto,
  DeleteAutomationResultDto,
  ListAutomationRunsOptionsDto,
  ListAutomationsOptionsDto,
  RunAutomationRequestDto,
  UpdateAutomationPatchDto,
  UpdateAutomationRequestDto,
} from '../shared/remote-types.ts'
import type { BotActivity } from './activity.ts'
import type { Config } from './config.ts'
import { resolveCredentialRef } from './credentials.ts'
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

/** Structural `ctx.schedule` service surface used by Automations. */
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

/** Structural `ctx.webServer` route registration seam. */
export interface AutomationWebServerLike {
  register(route: {
    readonly kind: 'exact' | 'prefix'
    readonly path: string
    readonly handler: (req: IncomingMessage, res: ServerResponse, peer?: unknown) => void | Promise<void>
    readonly auth?: 'anonymous' | 'required' | 'deny'
  }): () => void
}

/** Stored AutomationRecord trigger (schedule timing or resolved WHK subscription). */
export type AutomationTriggerRecord =
  | { readonly kind: 'schedule'; readonly timing: AutomationTimingDto }
  | { readonly kind: 'webhook'; readonly subscriptionId: string; readonly events: readonly string[] }

/** Normalized input trigger before resolving a WHK subscription id. */
type AutomationTriggerInput =
  | { readonly kind: 'schedule'; readonly timing: AutomationTimingDto }
  | { readonly kind: 'webhook'; readonly subscriptionId?: string; readonly events: readonly string[] }

/** Stored automation run history entry; never carries prompts/bodies/secrets. */
export interface AutomationRunRecord {
  readonly runId: string
  readonly automationId: string
  readonly trigger: 'schedule' | 'webhook' | 'manual'
  readonly status: 'scheduled' | 'triggered' | 'delivered' | 'failed' | 'dead' | 'skipped'
  readonly at: number
  readonly eventSeq?: string
  readonly subscriptionId?: string
  readonly scheduleMessageId?: string
  readonly errorCode?: string
  readonly summary?: string
}

/** Persisted `automations` row projection. */
export interface AutomationRecord {
  readonly automationId: string
  readonly botId: string
  readonly title: string
  readonly prompt: string
  readonly trigger: AutomationTriggerRecord
  readonly enabled: boolean
  readonly scheduleId?: string
  readonly scheduleUpdatedAt?: string
  readonly targetSessionId?: string
  readonly webhookSubscriptionId?: string
  readonly activityId?: string
  readonly recentRuns: readonly AutomationRunRecord[]
  readonly createdAt: number
  readonly updatedAt: number
  readonly rev: number
}

/** Input accepted by the inbound webhook event entry. */
export interface AutomationWebhookEventInput {
  readonly subscriptionId: string
  readonly eventSeq: string
  readonly eventType?: string
  readonly summary?: string
}

/** Cleanup summary returned by `BotAutomations.runCleanup`. */
export interface AutomationCleanupResult {
  readonly automationRowsUpdated: number
  readonly runsPruned: number
  readonly idempotencyKeysDeleted: number
  readonly outboxDeleted: number
  readonly workerRunsDeleted: number
  readonly activityEventsDeleted: number
  readonly groupMessagesDeleted: number
}

/** Dependencies of `BotAutomations`. */
export interface BotAutomationsDeps {
  readonly ctx: Context
  readonly ready: Promise<DshBotsDomain>
  readonly now: () => number
  readonly config: Config
  readonly queue: SerialQueue
  readonly activity: BotActivity
  readonly wake?: BotWake
  readonly scheduler?: Pick<BotScheduler, 'registerHandler'>
  readonly metrics?: BotsMetrics
  readonly logger?: BotsLogger
  readonly resolveCredential?: (ref: string) => Promise<string | undefined> | string | undefined
  /** Test/deployment Bot lookup override; defaults to reading the Bot row from the domain. */
  readonly getBot?: (botId: string) => Promise<AutomationBotView | undefined>
  /** Test/deployment Home-session repair override (BotRegistry.ensureHomeSession). */
  readonly ensureHomeSession?: (botId: string) => Promise<AutomationBotView | undefined>
  /** Disable the daily cleanup timer in deterministic tests. */
  readonly enableCleanupTimer?: boolean
}

const DEFAULT_WEBHOOK_EVENTS = ['*'] as const
const MAX_RUNS_RETAINED = 100
const RETRYABLE_SCHEDULE_CODES = new Set(['schedule/target-archived'])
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
  if (!Array.isArray(value) || value.length === 0 || value.length > 20) invalid('trigger.events', 'invalid')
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
    : { kind: 'webhook', subscriptionId: trigger.subscriptionId, events: [...trigger.events] }
}

function normalizeRuns(value: unknown): AutomationRunRecord[] {
  if (!Array.isArray(value)) return []
  const out: AutomationRunRecord[] = []
  for (const item of value) {
    if (!isRecord(item)) continue
    if (typeof item.runId !== 'string' || typeof item.automationId !== 'string') continue
    const trigger = item.trigger === 'schedule' || item.trigger === 'webhook' || item.trigger === 'manual' ? item.trigger : 'manual'
    const statuses = ['scheduled', 'triggered', 'delivered', 'failed', 'dead', 'skipped']
    const status = typeof item.status === 'string' && statuses.includes(item.status) ? item.status as AutomationRunRecord['status'] : 'failed'
    const at = typeof item.at === 'number' && Number.isFinite(item.at) ? item.at : 0
    out.push({
      runId: item.runId,
      automationId: item.automationId,
      trigger,
      status,
      at,
      ...(typeof item.eventSeq === 'string' ? { eventSeq: item.eventSeq } : {}),
      ...(typeof item.subscriptionId === 'string' ? { subscriptionId: item.subscriptionId } : {}),
      ...(typeof item.scheduleMessageId === 'string' ? { scheduleMessageId: item.scheduleMessageId } : {}),
      ...(typeof item.errorCode === 'string' ? { errorCode: item.errorCode } : {}),
      ...(typeof item.summary === 'string' ? { summary: truncate(item.summary, 512) } : {}),
    })
  }
  return out
}

function recordFromRow(row: Record<string, unknown>): AutomationRecord | undefined {
  const automationId = typeof row.automationId === 'string' ? row.automationId : undefined
  const botId = typeof row.botId === 'string' ? row.botId : undefined
  const title = typeof row.title === 'string' ? row.title : typeof row.name === 'string' ? row.name : undefined
  const prompt = typeof row.prompt === 'string' ? row.prompt : undefined
  const rawTrigger = isRecord(row.trigger) ? row.trigger : undefined
  if (automationId === undefined || botId === undefined || title === undefined || prompt === undefined || rawTrigger === undefined) {
    return undefined
  }
  let trigger: AutomationTriggerRecord
  try {
    if (rawTrigger.kind === 'schedule') {
      trigger = { kind: 'schedule', timing: normalizeScheduleTiming(rawTrigger.timing) }
    } else if (rawTrigger.kind === 'webhook') {
      const subscriptionId = typeof rawTrigger.subscriptionId === 'string' && rawTrigger.subscriptionId.length > 0
        ? rawTrigger.subscriptionId
        : typeof row.webhookSubscriptionId === 'string' ? row.webhookSubscriptionId : ''
      if (subscriptionId.length === 0) return undefined
      const events = Array.isArray(rawTrigger.events)
        ? rawTrigger.events.filter((item): item is string => typeof item === 'string' && item.length > 0)
        : [...DEFAULT_WEBHOOK_EVENTS]
      trigger = { kind: 'webhook', subscriptionId, events: events.length === 0 ? ['*'] : events }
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
  const scheduleUpdatedAt = typeof row.scheduleUpdatedAt === 'string' && row.scheduleUpdatedAt.length > 0 ? row.scheduleUpdatedAt : undefined
  const targetSessionId = typeof row.targetSessionId === 'string' && row.targetSessionId.length > 0 ? row.targetSessionId : undefined
  const webhookSubscriptionId = trigger.kind === 'webhook' ? trigger.subscriptionId : undefined
  const activityId = typeof row.activityId === 'string' && row.activityId.length > 0 ? row.activityId : undefined
  return {
    automationId,
    botId,
    title,
    prompt,
    trigger,
    enabled: row.enabled === true,
    ...(scheduleId === undefined ? {} : { scheduleId }),
    ...(targetSessionId === undefined ? {} : { targetSessionId }),
    ...(webhookSubscriptionId === undefined ? {} : { webhookSubscriptionId }),
    ...(activityId === undefined ? {} : { activityId }),
    ...(scheduleUpdatedAt === undefined ? {} : { scheduleUpdatedAt }),
    recentRuns: normalizeRuns(row.recentRuns),
    createdAt,
    updatedAt,
    rev,
  }
}

function rowFromRecord(record: AutomationRecord): Record<string, unknown> {
  return {
    automationId: record.automationId,
    botId: record.botId,
    name: truncate(record.title, 120),
    title: truncate(record.title, 120),
    prompt: record.prompt,
    trigger: record.trigger.kind === 'schedule'
      ? { kind: 'schedule', timing: record.trigger.timing }
      : { kind: 'webhook', subscriptionId: record.trigger.subscriptionId, events: [...record.trigger.events] },
    enabled: record.enabled,
    ...(record.scheduleId === undefined ? {} : { scheduleId: record.scheduleId }),
    ...(record.scheduleUpdatedAt === undefined ? {} : { scheduleUpdatedAt: record.scheduleUpdatedAt }),
    ...(record.targetSessionId === undefined ? {} : { targetSessionId: record.targetSessionId }),
    ...(record.webhookSubscriptionId === undefined ? {} : { webhookSubscriptionId: record.webhookSubscriptionId }),
    ...(record.activityId === undefined ? {} : { activityId: record.activityId }),
    ...(record.scheduleUpdatedAt === undefined ? {} : { scheduleUpdatedAt: record.scheduleUpdatedAt }),
    recentRuns: record.recentRuns,
    rev: record.rev,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  }
}

function runDto(run: AutomationRunRecord, automationId: string): AutomationRunDto {
  return {
    runId: run.runId,
    automationId,
    trigger: run.trigger,
    status: run.status,
    at: run.at,
    ...(run.eventSeq === undefined ? {} : { eventSeq: run.eventSeq }),
    ...(run.subscriptionId === undefined ? {} : { subscriptionId: run.subscriptionId }),
    ...(run.scheduleMessageId === undefined ? {} : { scheduleMessageId: run.scheduleMessageId }),
    ...(run.errorCode === undefined ? {} : { errorCode: run.errorCode }),
    ...(run.summary === undefined ? {} : { summary: truncate(run.summary, 512) }),
  }
}

function parsePositiveLimit(value: unknown, fallback: number): number {
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 200) invalid('limit', 'invalid')
  return value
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

/** Send a bounded JSON response for the automation webhook route. */
function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': String(Buffer.byteLength(body, 'utf8')),
  })
  res.end(body)
}

async function readRequestBody(req: IncomingMessage, maxBytes = 65_536): Promise<string> {
  return await new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = []
    let total = 0
    let settled = false
    const fail = (error: Error): void => {
      if (settled) return
      settled = true
      reject(error)
    }
    req.on('data', (chunk: unknown) => {
      if (settled) return
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8')
      total += buffer.byteLength
      if (total > maxBytes) {
        fail(new RemoteError(BOT_ERROR_CODES.invalid, 'invalid webhook body: too-large', { field: 'body', reason: 'too-large' }))
        return
      }
      chunks.push(buffer)
    })
    req.on('end', () => {
      if (settled) return
      settled = true
      resolve(Buffer.concat(chunks).toString('utf8'))
    })
    req.on('error', () => {
      fail(new RemoteError(BOT_ERROR_CODES.invalid, 'webhook body could not be read', { field: 'body', reason: 'read-failed' }))
    })
  })
}

/** Durable Automations service and webhook event entry. */
export class BotAutomations {
  private readonly logger?: BotsLogger
  private readonly metrics?: BotsMetrics
  private cleanupTimer: ReturnType<typeof setInterval> | undefined
  private cleanupHandlerOff: (() => void) | undefined
  private scheduleListenerOff: (() => void) | undefined

  /**
   * @param ctx - owning Cordis context for optional services and cleanup.
   * @param deps - storage readiness, clock, config, queue, activity, wake, registry seams.
   */
  constructor(private readonly deps: BotAutomationsDeps) {
    this.logger = deps.logger ?? (deps.ctx as unknown as { readonly logger?: BotsLogger }).logger
    this.metrics = deps.metrics
  }

  private get ctx(): Context {
    return this.deps.ctx
  }

  /** Configured inbound webhook path. */
  get webhookPath(): string {
    const path = this.deps.config.automations.webhookPath.trim()
    return path.length === 0 ? '/api/dsh-bots/automations/events' : path
  }

  /** Whether the Host webServer service is available to mount the webhook route. */
  isWebhookRouteAvailable(): boolean {
    const server = getHostService<AutomationWebServerLike>(this.ctx, 'webServer')
    return server !== undefined && typeof server.register === 'function'
  }

  private scheduleService(): ScheduleServiceLike | undefined {
    const schedule = getHostService<ScheduleServiceLike>(this.ctx, 'schedule')
    if (schedule === undefined || typeof schedule.create !== 'function' || typeof schedule.edit !== 'function' || typeof schedule.run !== 'function') {
      return undefined
    }
    return schedule
  }

  private log(level: 'info' | 'warn' | 'debug', event: string, fields: Record<string, unknown> = {}): void {
    const parts = [`dsh-bots automation ${event}`]
    for (const key of ['automationId', 'botId', 'runId', 'subscriptionId', 'eventSeq', 'scheduleId', 'code']) {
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
    if (error instanceof RemoteError) {
      if (error.code === 'schedule/input-invalid') {
        const detailCode = isRecord(error.details) && typeof error.details.code === 'string' ? error.details.code : 'schedule-input-invalid'
        return new RemoteError(BOT_ERROR_CODES.invalid, 'invalid trigger.timing: schedule input rejected', { field: 'trigger.timing', reason: detailCode })
      }
      if (error.code === 'schedule/target-archived') {
        return new RemoteError(BOT_ERROR_CODES.notReady, 'schedule target session is archived', { service: 'schedule', reason: 'target-archived' })
      }
      if (RETRYABLE_SCHEDULE_CODES.has(error.code)) {
        return new RemoteError(BOT_ERROR_CODES.notReady, error.message, { service: 'schedule', reason: safeReason(error.code) })
      }
      if (error.code === 'schedule/conflict' || error.code === 'schedule_conflict') {
        return new RemoteError(BOT_ERROR_CODES.conflict, 'schedule task changed concurrently', {
          entity: 'schedule',
          ...(context.automationId === undefined ? {} : { automationId: context.automationId }),
        })
      }
      return new RemoteError(BOT_ERROR_CODES.notReady, error.message, { service: 'schedule', reason: safeReason(error.code) })
    }
    const code = errorCodeOf(error)
    if (code === 'schedule/input-invalid') {
      const detail = isRecord(error) && isRecord(error.details) && typeof error.details.code === 'string' ? error.details.code : 'schedule-input-invalid'
      return new RemoteError(BOT_ERROR_CODES.invalid, 'invalid trigger.timing: schedule input rejected', { field: 'trigger.timing', reason: detail })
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
      return new RemoteError(BOT_ERROR_CODES.upstreamUnavailable, 'Host schedule service is temporarily unavailable', { causeCode: code })
    }
    return new RemoteError(BOT_ERROR_CODES.notReady, `Host schedule operation failed: ${truncate(error instanceof Error ? error.message : 'schedule failed', 240)}`, {
      service: 'schedule',
      reason: safeReason(code),
    })
  }

  private async getBotView(botId: string): Promise<AutomationBotView | undefined> {
    if (this.deps.getBot !== undefined) return await this.deps.getBot(botId)
    const domain = await this.deps.activity.openDomainForWrite()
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

  private async allocateWebhookSubscriptionId(domain: DshBotsDomain, now: number): Promise<string> {
    const key = 'automation-webhook'
    for (let attempt = 0; attempt < 1000; attempt += 1) {
      const counter = domain.table('counters').get(key) as unknown as { value?: number } | undefined
      const next = (typeof counter?.value === 'number' ? counter.value : 0) + 1
      await domain.table('counters').put(key, { name: key, value: next, updatedAt: now } as never)
      const candidate = `WHK-${String(next)}`
      if (!this.subscriptionExists(domain, candidate)) return candidate
    }
    throw new RemoteError(BOT_ERROR_CODES.limitExceeded, 'webhook subscription id space exhausted', { reason: 'webhook-subscriptions-exhausted' })
  }

  private subscriptionExists(domain: DshBotsDomain, subscriptionId: string, exceptAutomationId?: string): boolean {
    for (const [, row] of domain.table('automations').entries()) {
      const record = recordFromRow(row as unknown as Record<string, unknown>)
      if (record === undefined || record.automationId === exceptAutomationId) continue
      if (record.trigger.kind === 'webhook' && record.trigger.subscriptionId === subscriptionId) return true
    }
    return false
  }

  private automationDto(record: AutomationRecord): AutomationDto {
    const scheduleServiceAvailable = this.scheduleService() !== undefined
    const scheduleAvailable = record.trigger.kind === 'schedule' ? scheduleServiceAvailable && record.scheduleId !== undefined : undefined
    const webhookRouteAvailable = record.trigger.kind === 'webhook' ? this.isWebhookRouteAvailable() : undefined
    let degradedReason: string | undefined
    if (record.trigger.kind === 'schedule') {
      if (!scheduleServiceAvailable) degradedReason = 'schedule-unavailable'
      else if (record.scheduleId === undefined) degradedReason = 'schedule-not-registered'
    }
    if (record.trigger.kind === 'webhook' && webhookRouteAvailable === false) degradedReason = 'webhook-route-unavailable'
    const recent = [...record.recentRuns].reverse()
    const latest = recent[0]
    return {
      automationId: record.automationId,
      botId: record.botId,
      title: record.title,
      prompt: record.prompt,
      trigger: normalizeTriggerDto(record.trigger),
      enabled: record.enabled,
      ...(record.scheduleId === undefined ? {} : { scheduleId: record.scheduleId }),
      ...(record.targetSessionId === undefined ? {} : { targetSessionId: record.targetSessionId }),
      ...(record.webhookSubscriptionId === undefined ? {} : { webhookSubscriptionId: record.webhookSubscriptionId }),
      ...(record.trigger.kind === 'webhook' && webhookRouteAvailable === true ? { webhookEndpoint: this.webhookPath } : {}),
      ...(record.activityId === undefined ? {} : { activityId: record.activityId }),
      ...(scheduleAvailable === undefined ? {} : { scheduleAvailable }),
      ...(degradedReason === undefined ? {} : { degradedReason }),
      rev: record.rev,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      ...(latest === undefined ? {} : { lastRunAt: latest.at, lastRunStatus: latest.status }),
      ...(recent.length === 0 ? {} : { recentRuns: recent.slice(0, 50).map(run => runDto(run, record.automationId)) }),
    }
  }

  private appendRun(record: AutomationRecord, run: Omit<AutomationRunRecord, 'runId' | 'automationId'>, now: number): AutomationRecord {
    const entry: AutomationRunRecord = {
      runId: `run_${randomUUID()}`,
      automationId: record.automationId,
      ...run,
    }
    return {
      ...record,
      recentRuns: [...record.recentRuns, entry].slice(-MAX_RUNS_RETAINED),
      updatedAt: now,
    }
  }

  private async writeRecordInDomain(domain: DshBotsDomain, record: AutomationRecord): Promise<void> {
    await domain.table('automations').put(record.automationId, rowFromRecord(record) as never)
    await this.deps.activity.touchRevision(domain, { scope: 'bot', botId: record.botId })
  }

  private async loadRecord(automationId: string): Promise<AutomationRecord | undefined> {
    await this.deps.activity.ensureInitialized()
    const domain = await this.deps.ready
    const row = domain.table('automations').get(automationId) as unknown as Record<string, unknown> | undefined
    return row === undefined ? undefined : recordFromRow(row)
  }

  private async nextRevInDomain(domain: DshBotsDomain, automationId: string): Promise<AutomationRecord | undefined> {
    const row = domain.table('automations').get(automationId) as unknown as Record<string, unknown> | undefined
    return row === undefined ? undefined : recordFromRow(row)
  }

  private async syncScheduleRuns(record: AutomationRecord): Promise<AutomationRecord> {
    if (record.trigger.kind !== 'schedule' || record.scheduleId === undefined) return record
    const schedule = this.scheduleService()
    if (schedule === undefined || typeof schedule.history !== 'function') return record
    let rawHistory: unknown
    try {
      rawHistory = await schedule.history({ id: record.scheduleId, limit: 20 })
    } catch {
      return record
    }
    if (!isRecord(rawHistory) || !Array.isArray(rawHistory.records)) return record
    const existingKeys = new Set(record.recentRuns.map(run => run.scheduleMessageId).filter((value): value is string => value !== undefined))
    const additions: Omit<AutomationRunRecord, 'runId' | 'automationId'>[] = []
    for (const item of rawHistory.records) {
      if (!isRecord(item)) continue
      const messageId = typeof item.messageId === 'string' && item.messageId.length > 0 ? item.messageId : undefined
      if (messageId === undefined || existingKeys.has(messageId)) continue
      existingKeys.add(messageId)
      const at = typeof item.deliveredAt === 'string' ? Date.parse(item.deliveredAt) : NaN
      additions.push({
        trigger: 'schedule',
        status: 'delivered',
        at: Number.isFinite(at) ? at : this.deps.now(),
        scheduleMessageId: messageId,
        summary: 'scheduled delivery acknowledged',
      })
    }
    if (additions.length === 0) return record
    await this.deps.queue.run(async () => {
      const domain = await this.deps.activity.openDomainForWrite()
      const current = await this.nextRevInDomain(domain, record.automationId)
      if (current === undefined) return
      if (current.trigger.kind !== 'schedule' || current.scheduleId !== record.scheduleId) return
      const seen = new Set(current.recentRuns.map(run => run.scheduleMessageId).filter((value): value is string => value !== undefined))
      let next = current
      for (const addition of additions) {
        if (addition.scheduleMessageId !== undefined && seen.has(addition.scheduleMessageId)) continue
        if (addition.scheduleMessageId !== undefined) seen.add(addition.scheduleMessageId)
        next = this.appendRun(next, addition, this.deps.now())
      }
      if (next !== current) await domain.table('automations').put(next.automationId, rowFromRecord(next) as never)
    })
    return (await this.loadRecord(record.automationId)) ?? record
  }

  private mapScheduleCallError(error: unknown, op: string): RemoteError {
    if (error instanceof RemoteError) return this.mapScheduleError(error)
    const code = errorCodeOf(error)
    if (code === 'schedule/input-invalid') return this.mapScheduleError(error)
    if (errorRetryable(error)) {
      return new RemoteError(BOT_ERROR_CODES.upstreamUnavailable, `Host schedule ${op} failed transiently`, { causeCode: sanitizeCode(code) })
    }
    return new RemoteError(BOT_ERROR_CODES.notReady, `Host schedule ${op} failed`, { service: 'schedule', reason: sanitizeCode(code) })
  }

  private async linkAutomationActivity(record: AutomationRecord, activityId: string | undefined): Promise<void> {
    if (activityId === undefined) return
    try {
      await this.deps.activity.requireOwnedSidecar(activityId, record.botId)
    } catch (error) {
      if (error instanceof RemoteError) throw error
      throw new RemoteError(BOT_ERROR_CODES.notReady, 'activity lookup failed', { service: 'activity' })
    }
    await this.deps.activity.link({
      activityId,
      kind: 'automation',
      value: `automation:${record.automationId}`,
      label: record.title,
      createdBy: record.botId,
    })
  }

  private async unlinkAutomationActivity(record: AutomationRecord, activityId: string | undefined): Promise<void> {
    if (activityId === undefined) return
    try {
      await this.deps.activity.unlink({ activityId, kind: 'automation', value: `automation:${record.automationId}`, createdBy: record.botId })
    } catch (error) {
      this.log('warn', 'activity-unlink-failed', { automationId: record.automationId, activityId, code: errorCodeOf(error) })
    }
  }

  async hasActiveForActivity(activityId: string): Promise<boolean> {
    await this.deps.activity.ensureInitialized()
    const domain = await this.deps.ready
    for (const [, row] of domain.table('automations').entries()) {
      const record = recordFromRow(row as unknown as Record<string, unknown>)
      if (record === undefined) continue
      if (record.activityId !== activityId || !record.enabled) continue
      if (record.trigger.kind === 'webhook') return true
      if (record.trigger.kind === 'schedule' && record.scheduleId !== undefined) return true
    }
    return false
  }

  /** Create one automation; owner-only and `requestId` idempotent. */
  async createAutomation(request: CreateAutomationRequestDto): Promise<AutomationDto> {
    await this.deps.activity.ensureInitialized()
    if (!isRecord(request)) invalid('request', 'must-be-object')
    const requestId = this.deps.activity.validateRequestId(request.requestId)
    const botId = requiredString(request.botId, 'botId', 200)
    const title = requiredString(request.title, 'title', 120)
    const prompt = requiredString(request.prompt, 'prompt', 64_000)
    if (Buffer.byteLength(prompt, 'utf8') > 4096) invalid('prompt', 'too-large')
    const trigger = normalizeTriggerInput(request.trigger)
    const enabled = request.enabled === undefined ? true : boolValue(request.enabled, 'enabled')
    const targetSessionId = optionalString(request.targetSessionId, 'targetSessionId', 200)
    const activityId = optionalString(request.activityId, 'activityId', 200)
    const fingerprint = { botId, title, prompt, trigger, enabled, targetSessionId, activityId }
    return await this.deps.activity.runIdempotent('remote:automation.create', requestId, fingerprint, async () => {
      const bot = await this.getBotView(botId)
      if (bot === undefined || bot.archivedAt !== undefined) {
        throw new RemoteError(BOT_ERROR_CODES.notFound, `bot "${botId}" does not exist`, { botId })
      }
      const now = this.deps.now()
      const automationId = `aut_${randomUUID()}`
      let scheduleId: string | undefined
      let scheduleUpdatedAt: string | undefined
      let storedTrigger: AutomationTriggerRecord
      if (trigger.kind === 'schedule') {
        storedTrigger = { kind: 'schedule', timing: trigger.timing }
        const schedule = this.scheduleService()
        if (schedule !== undefined) {
          const sessionId = await this.resolveTargetSession(botId, targetSessionId, true)
          if (sessionId === undefined) {
            throw new RemoteError(BOT_ERROR_CODES.notReady, 'Bot Home session is not ready for scheduled automation', {
              service: 'home-session',
              reason: 'home-session-missing',
            })
          }
          let result: unknown
          try {
            result = await schedule.create({
              title,
              prompt,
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
          scheduleUpdatedAt = parseScheduleUpdatedAt(result)
          if (!enabled) {
            try {
              const paused = await schedule.edit({ id: scheduleId, action: 'update', patch: { active: false } })
              scheduleUpdatedAt = parseScheduleUpdatedAt(paused) ?? scheduleUpdatedAt
            } catch (error) {
              try { await schedule.edit({ id: scheduleId, action: 'delete' }) } catch { /* rollback best effort */ }
              throw this.mapScheduleError(error, { automationId })
            }
          }
        }
      } else {
        storedTrigger = { kind: 'webhook', subscriptionId: trigger.subscriptionId ?? '', events: trigger.events }
      }
      if (activityId !== undefined) {
        try {
          await this.deps.activity.requireOwnedSidecar(activityId, botId)
        } catch (error) {
          if (scheduleId !== undefined) {
            const schedule = this.scheduleService()
            try { await schedule?.edit?.({ id: scheduleId, action: 'delete' }) } catch { /* rollback best effort */ }
          }
          if (error instanceof RemoteError) throw error
          throw new RemoteError(BOT_ERROR_CODES.notReady, 'activity lookup failed', { service: 'activity' })
        }
      }
      const targetSession = await this.resolveTargetSession(botId, targetSessionId, false)
      let record: AutomationRecord | undefined
      try {
        await this.deps.queue.run(async () => {
          const domain = await this.deps.activity.openDomainForWrite()
          let resolvedTrigger: AutomationTriggerRecord = storedTrigger
          if (storedTrigger.kind === 'webhook' && storedTrigger.subscriptionId.length === 0) {
            const subscriptionId = await this.allocateWebhookSubscriptionId(domain, now)
            resolvedTrigger = { kind: 'webhook', subscriptionId, events: storedTrigger.events }
          } else if (storedTrigger.kind === 'webhook' && this.subscriptionExists(domain, storedTrigger.subscriptionId)) {
            throw new RemoteError(BOT_ERROR_CODES.conflict, 'webhook subscription id already exists', {
              entity: 'automation-webhook',
              subscriptionId: storedTrigger.subscriptionId,
              requestId,
            })
          }
          record = {
            automationId,
            botId,
            title,
            prompt,
            trigger: resolvedTrigger,
            enabled,
            ...(scheduleId === undefined ? {} : { scheduleId }),
            ...(scheduleUpdatedAt === undefined ? {} : { scheduleUpdatedAt }),
            ...(targetSession === undefined ? {} : { targetSessionId: targetSession }),
            ...(resolvedTrigger.kind === 'webhook' ? { webhookSubscriptionId: resolvedTrigger.subscriptionId } : {}),
            ...(activityId === undefined ? {} : { activityId }),
            recentRuns: [],
            createdAt: now,
            updatedAt: now,
            rev: 1,
          }
          await this.writeRecordInDomain(domain, record)
        })
      } catch (error) {
        if (scheduleId !== undefined) {
          const schedule = this.scheduleService()
          try { await schedule?.edit?.({ id: scheduleId, action: 'delete' }) } catch { /* rollback best effort */ }
        }
        throw error
      }
      if (record === undefined) throw new RemoteError(BOT_ERROR_CODES.notReady, 'automation create did not persist', { service: 'storageDomain' })
      if (activityId !== undefined) {
        try {
          await this.linkAutomationActivity(record, activityId)
        } catch (error) {
          await this.deps.queue.run(async () => {
            const domain = await this.deps.activity.openDomainForWrite()
            await domain.table('automations').delete(automationId)
          })
          if (scheduleId !== undefined) {
            const schedule = this.scheduleService()
            try { await schedule?.edit?.({ id: scheduleId, action: 'delete' }) } catch { /* rollback best effort */ }
          }
          throw error
        }
      }
      this.metrics?.increment('automation_create_total', 1, { trigger: record.trigger.kind })
      this.log('info', 'created', { automationId, botId, scheduleId: record.scheduleId })
      return this.automationDto(record)
    })
  }

  /** Update one automation with `expectedRev` optimistic locking and `requestId` idempotency. */
  async updateAutomation(request: UpdateAutomationRequestDto): Promise<AutomationDto> {
    await this.deps.activity.ensureInitialized()
    if (!isRecord(request)) invalid('request', 'must-be-object')
    const requestId = this.deps.activity.validateRequestId(request.requestId)
    const automationId = requiredString(request.automationId, 'automationId', 200)
    const expectedRev = request.expectedRev === undefined ? undefined : request.expectedRev
    if (expectedRev !== undefined && (typeof expectedRev !== 'number' || !Number.isInteger(expectedRev) || expectedRev < 0)) {
      invalid('expectedRev', 'invalid')
    }
    if (!isRecord(request.patch)) invalid('patch', 'must-be-object')
    const patchRaw = request.patch as Record<string, unknown>
    const allowedKeys = ['title', 'prompt', 'trigger', 'enabled', 'targetSessionId', 'activityId']
    for (const key of Object.keys(patchRaw)) {
      if (!allowedKeys.includes(key)) invalid(`patch.${key}`, 'unknown')
    }
    const patch: UpdateAutomationPatchDto = {
      ...(patchRaw.title === undefined ? {} : { title: requiredString(patchRaw.title, 'patch.title', 120) }),
      ...(patchRaw.prompt === undefined ? {} : { prompt: requiredString(patchRaw.prompt, 'patch.prompt', 4096) }),
      ...(patchRaw.trigger === undefined ? {} : { trigger: normalizeTriggerDto(normalizeTriggerInputToStoredForDto(patchRaw.trigger)) }),
      ...(patchRaw.enabled === undefined ? {} : { enabled: boolValue(patchRaw.enabled, 'patch.enabled') }),
      ...(patchRaw.targetSessionId === undefined ? {} : { targetSessionId: optionalString(patchRaw.targetSessionId, 'patch.targetSessionId', 200) }),
      ...(patchRaw.activityId === undefined ? {} : { activityId: optionalString(patchRaw.activityId, 'patch.activityId', 200) }),
    }
    if (Object.keys(patch).length === 0) invalid('patch', 'empty')
    if (typeof patch.prompt === 'string' && Buffer.byteLength(patch.prompt, 'utf8') > 4096) invalid('patch.prompt', 'too-large')
    const triggerPatch = patchRaw.trigger === undefined ? undefined : normalizeTriggerInput(patchRaw.trigger)
    const fingerprint = { automationId, expectedRev, patch: { ...patch, ...(triggerPatch === undefined ? {} : { trigger: triggerPatch }) } }
    return await this.deps.activity.runIdempotent('remote:automation.update', requestId, fingerprint, async () => {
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
      const nextTitle = patch.title ?? current.title
      const nextPrompt = patch.prompt ?? current.prompt
      const nextEnabled = patch.enabled ?? current.enabled
      const nextActivityId = patch.activityId === undefined ? current.activityId : patch.activityId
      if (nextActivityId !== undefined && nextActivityId !== current.activityId) {
        try {
          await this.deps.activity.requireOwnedSidecar(nextActivityId, current.botId)
        } catch (error) {
          if (error instanceof RemoteError) throw error
          throw new RemoteError(BOT_ERROR_CODES.notReady, 'activity lookup failed', { service: 'activity' })
        }
      }
      const schedule = this.scheduleService()
      let nextTrigger: AutomationTriggerRecord
      let nextScheduleId = current.scheduleId
      let nextScheduleUpdatedAt = current.scheduleUpdatedAt
      let nextTargetSessionId = patch.targetSessionId ?? current.targetSessionId
      const targetChanged = patch.targetSessionId !== undefined
      const triggerChanged = triggerPatch !== undefined
      if (triggerPatch !== undefined && triggerPatch.kind === 'schedule') {
        if (schedule === undefined) {
          throw new RemoteError(BOT_ERROR_CODES.notReady, 'Host schedule service is unavailable', { service: 'schedule', reason: 'schedule-unavailable' })
        }
        const sessionId = await this.resolveTargetSession(current.botId, nextTargetSessionId, true)
        if (sessionId === undefined) {
          throw new RemoteError(BOT_ERROR_CODES.notReady, 'Bot Home session is not ready for scheduled automation', {
            service: 'home-session',
            reason: 'home-session-missing',
          })
        }
        nextTargetSessionId = sessionId
        nextTrigger = { kind: 'schedule', timing: triggerPatch.timing }
        if (current.trigger.kind === 'schedule' && current.scheduleId !== undefined) {
          const schedulePatch = {
            title: nextTitle,
            prompt: nextPrompt,
            timing: triggerPatch.timing,
            target: { kind: 'session' as const, sessionId },
            ...(nextEnabled !== current.enabled ? { active: nextEnabled } : {}),
          }
          let edited: unknown
          try {
            edited = await schedule.edit({
              id: current.scheduleId,
              action: 'update',
              patch: schedulePatch,
              ...(current.scheduleUpdatedAt === undefined ? {} : { expectedUpdatedAt: current.scheduleUpdatedAt }),
            })
          } catch (error) {
            throw this.mapScheduleError(error, { automationId })
          }
          if (isRecord(edited) && edited.code === 'schedule_conflict') {
            throw new RemoteError(BOT_ERROR_CODES.conflict, 'schedule task changed concurrently', { entity: 'schedule', automationId })
          }
          if (isRecord(edited) && edited.code === 'schedule_not_found') {
            const created = await schedule.create({ title: nextTitle, prompt: nextPrompt, timing: triggerPatch.timing, target: { kind: 'session', sessionId } })
            const createdId = parseScheduleReturnedId(created)
            if (createdId === undefined) throw new RemoteError(BOT_ERROR_CODES.notReady, 'Host schedule create returned no task id', { service: 'schedule', reason: 'schedule-invalid-response' })
            nextScheduleId = createdId
            nextScheduleUpdatedAt = parseScheduleUpdatedAt(created)
            if (!nextEnabled) {
              try { await schedule.edit({ id: createdId, action: 'update', patch: { active: false } }) } catch (error) { throw this.mapScheduleError(error, { automationId }) }
            }
          } else if (parseScheduleUpdatedAt(edited) !== undefined) {
            nextScheduleUpdatedAt = parseScheduleUpdatedAt(edited)
          }
        } else {
          if (current.scheduleId !== undefined) {
            if (schedule.edit === undefined) throw new RemoteError(BOT_ERROR_CODES.notReady, 'Host schedule service is unavailable', { service: 'schedule', reason: 'schedule-unavailable' })
            try { await schedule.edit({ id: current.scheduleId, action: 'delete' }) } catch (error) {
              throw this.mapScheduleError(error, { automationId })
            }
          }
          const created = await schedule.create({ title: nextTitle, prompt: nextPrompt, timing: triggerPatch.timing, target: { kind: 'session', sessionId } })
          const createdId = parseScheduleReturnedId(created)
          if (createdId === undefined) throw new RemoteError(BOT_ERROR_CODES.notReady, 'Host schedule create returned no task id', { service: 'schedule', reason: 'schedule-invalid-response' })
          nextScheduleId = createdId
          nextScheduleUpdatedAt = parseScheduleUpdatedAt(created)
          if (!nextEnabled) {
            try { await schedule.edit({ id: createdId, action: 'update', patch: { active: false } }) } catch (error) { throw this.mapScheduleError(error, { automationId }) }
          }
        }
      } else if (triggerPatch !== undefined && triggerPatch.kind === 'webhook') {
        let subscriptionId = triggerPatch.subscriptionId
          ?? (current.trigger.kind === 'webhook' ? current.trigger.subscriptionId : undefined)
        if (subscriptionId === undefined) {
          subscriptionId = await this.allocateSubscription(requestId, automationId)
        }
        if (current.scheduleId !== undefined) {
          if (schedule === undefined) {
            throw new RemoteError(BOT_ERROR_CODES.notReady, 'Host schedule service is unavailable', { service: 'schedule', reason: 'schedule-unavailable' })
          }
          try { await schedule.edit({ id: current.scheduleId, action: 'delete' }) } catch (error) {
            throw this.mapScheduleError(error, { automationId })
          }
          nextScheduleId = undefined
          nextScheduleUpdatedAt = undefined
        }
        nextTrigger = { kind: 'webhook', subscriptionId, events: triggerPatch.events }
      } else {
        nextTrigger = current.trigger
        if (nextTrigger.kind === 'schedule') {
          if (schedule === undefined) {
            throw new RemoteError(BOT_ERROR_CODES.notReady, 'Host schedule service is unavailable', { service: 'schedule', reason: 'schedule-unavailable' })
          }
          const sessionId = await this.resolveTargetSession(current.botId, targetChanged ? nextTargetSessionId : current.targetSessionId, true)
          if (sessionId === undefined) {
            throw new RemoteError(BOT_ERROR_CODES.notReady, 'Bot Home session is not ready for scheduled automation', {
              service: 'home-session',
              reason: 'home-session-missing',
            })
          }
          nextTargetSessionId = sessionId
          if (current.scheduleId === undefined || triggerChanged || patch.title !== undefined || patch.prompt !== undefined || targetChanged || nextEnabled !== current.enabled) {
            if (current.scheduleId === undefined) {
              const created = await schedule.create({ title: nextTitle, prompt: nextPrompt, timing: nextTrigger.timing, target: { kind: 'session', sessionId } })
              const createdId = parseScheduleReturnedId(created)
              if (createdId === undefined) throw new RemoteError(BOT_ERROR_CODES.notReady, 'Host schedule create returned no task id', { service: 'schedule', reason: 'schedule-invalid-response' })
              nextScheduleId = createdId
              nextScheduleUpdatedAt = parseScheduleUpdatedAt(created)
              if (!nextEnabled) {
                try { await schedule.edit({ id: createdId, action: 'update', patch: { active: false } }) } catch (error) { throw this.mapScheduleError(error, { automationId }) }
              }
            } else {
              let edited: unknown
              try {
                edited = await schedule.edit({
                  id: current.scheduleId,
                  action: 'update',
                  patch: {
                    title: nextTitle,
                    prompt: nextPrompt,
                    timing: nextTrigger.timing,
                    target: { kind: 'session', sessionId },
                    active: nextEnabled,
                  },
                  ...(current.scheduleUpdatedAt === undefined ? {} : { expectedUpdatedAt: current.scheduleUpdatedAt }),
                })
              } catch (error) {
                throw this.mapScheduleError(error, { automationId })
              }
              if (isRecord(edited) && edited.code === 'schedule_conflict') {
                throw new RemoteError(BOT_ERROR_CODES.conflict, 'schedule task changed concurrently', { entity: 'schedule', automationId })
              }
              if (isRecord(edited) && edited.code === 'schedule_not_found') {
                const created = await schedule.create({ title: nextTitle, prompt: nextPrompt, timing: nextTrigger.timing, target: { kind: 'session', sessionId } })
                const createdId = parseScheduleReturnedId(created)
                if (createdId === undefined) throw new RemoteError(BOT_ERROR_CODES.notReady, 'Host schedule create returned no task id', { service: 'schedule', reason: 'schedule-invalid-response' })
                nextScheduleId = createdId
                nextScheduleUpdatedAt = parseScheduleUpdatedAt(created)
              } else if (parseScheduleUpdatedAt(edited) !== undefined) {
                nextScheduleUpdatedAt = parseScheduleUpdatedAt(edited)
              }
            }
          }
        } else if (patch.enabled !== undefined && nextTrigger.kind === 'webhook') {
          // Webhook triggers only persist the enabled flag; no schedule call.
        }
      }
      const now = this.deps.now()
      const next: AutomationRecord = {
        automationId: current.automationId,
        botId: current.botId,
        title: nextTitle,
        prompt: nextPrompt,
        trigger: nextTrigger,
        enabled: nextEnabled,
        ...(nextScheduleId === undefined ? {} : { scheduleId: nextScheduleId }),
        ...(nextScheduleUpdatedAt === undefined ? {} : { scheduleUpdatedAt: nextScheduleUpdatedAt }),
        ...(nextTargetSessionId === undefined ? {} : { targetSessionId: nextTargetSessionId }),
        ...(nextTrigger.kind === 'webhook' ? { webhookSubscriptionId: nextTrigger.subscriptionId } : {}),
        ...(nextActivityId === undefined ? {} : { activityId: nextActivityId }),
        recentRuns: current.recentRuns,
        createdAt: current.createdAt,
        updatedAt: now,
        rev: current.rev + 1,
      }
      await this.deps.queue.run(async () => {
        const domain = await this.deps.activity.openDomainForWrite()
        const latest = await this.nextRevInDomain(domain, automationId)
        if (latest === undefined) throw new RemoteError(BOT_ERROR_CODES.notFound, `automation "${automationId}" does not exist`, { automationId })
        if (latest.rev !== current.rev) {
          throw new RemoteError(BOT_ERROR_CODES.conflict, 'automation revision conflict', { rev: latest.rev, entity: 'automation', automationId, requestId })
        }
        if (nextTrigger.kind === 'webhook' && this.subscriptionExists(domain, nextTrigger.subscriptionId, automationId)) {
          throw new RemoteError(BOT_ERROR_CODES.conflict, 'webhook subscription id already exists', {
            entity: 'automation-webhook',
            subscriptionId: nextTrigger.subscriptionId,
            requestId,
          })
        }
        await this.writeRecordInDomain(domain, next)
      })
      // Activity links: unlink the previous target, link the new one.
      if (current.activityId !== nextActivityId) {
        await this.unlinkAutomationActivity(current, current.activityId)
        try {
          await this.linkAutomationActivity(next, nextActivityId)
        } catch (error) {
          // Roll back the row if the new automation link could not be attached.
          await this.deps.queue.run(async () => {
            const domain = await this.deps.activity.openDomainForWrite()
            await domain.table('automations').put(current.automationId, rowFromRecord(current) as never)
            await this.deps.activity.touchRevision(domain, { scope: 'bot', botId: current.botId })
          })
          if (current.activityId !== undefined) {
            try { await this.linkAutomationActivity(current, current.activityId) } catch { /* best-effort restore */ }
          }
          throw error
        }
      }
      this.log('info', 'updated', { automationId, botId: current.botId })
      return this.automationDto(next)
    })
  }

  private async allocateSubscription(requestId: string, exceptAutomationId?: string): Promise<string> {
    return await this.deps.queue.run(async () => {
      const domain = await this.deps.activity.openDomainForWrite()
      for (let attempt = 0; attempt < 1000; attempt += 1) {
        const candidate = await this.allocateWebhookSubscriptionId(domain, this.deps.now())
        if (!this.subscriptionExists(domain, candidate, exceptAutomationId)) return candidate
      }
      throw new RemoteError(BOT_ERROR_CODES.conflict, 'could not allocate a webhook subscription id', {
        entity: 'automation-webhook',
        requestId,
      })
    })
  }

  /** Delete one automation and its Host schedule task when present. */
  async deleteAutomation(request: DeleteAutomationRequestDto): Promise<DeleteAutomationResultDto> {
    await this.deps.activity.ensureInitialized()
    if (!isRecord(request)) invalid('request', 'must-be-object')
    const requestId = this.deps.activity.validateRequestId(request.requestId)
    const automationId = requiredString(request.automationId, 'automationId', 200)
    const expectedRev = request.expectedRev
    if (expectedRev !== undefined && (typeof expectedRev !== 'number' || !Number.isInteger(expectedRev) || expectedRev < 0)) {
      invalid('expectedRev', 'invalid')
    }
    return await this.deps.activity.runIdempotent('remote:automation.delete', requestId, { automationId, expectedRev }, async () => {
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
        if (schedule === undefined || typeof schedule.edit !== 'function') {
          throw new RemoteError(BOT_ERROR_CODES.notReady, 'Host schedule service is unavailable; automation schedule task cannot be removed', {
            service: 'schedule',
            reason: 'schedule-unavailable',
          })
        }
        try {
          const removed = await schedule.edit({ id: current.scheduleId, action: 'delete' })
          if (isRecord(removed) && removed.code === 'schedule_not_found') {
            // Already removed on the Host schedule side; continue local deletion.
          } else if (isRecord(removed) && removed.code === 'schedule_conflict') {
            throw new RemoteError(BOT_ERROR_CODES.conflict, 'schedule task changed concurrently', { entity: 'schedule', automationId })
          }
        } catch (error) {
          if (error instanceof RemoteError) throw error
          const code = errorCodeOf(error)
          if (code !== 'schedule_not_found') throw this.mapScheduleError(error, { automationId })
        }
      }
      await this.deps.queue.run(async () => {
        const domain = await this.deps.activity.openDomainForWrite()
        const latest = await this.nextRevInDomain(domain, automationId)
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
        await this.deps.activity.touchRevision(domain, { scope: 'bot', botId: current.botId })
      })
      await this.unlinkAutomationActivity(current, current.activityId)
      this.log('info', 'deleted', { automationId, botId: current.botId })
      return { automationId, deleted: true }
    })
  }

  /** List automations, newest first, optionally filtered by Bot. */
  async listAutomations(options?: ListAutomationsOptionsDto): Promise<AutomationDto[]> {
    await this.deps.activity.ensureInitialized()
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
    for (const record of records) {
      const synced = await this.syncScheduleRuns(record)
      out.push(this.automationDto(synced))
    }
    return out
  }

  /** Read one automation detail including bounded recent run history. */
  async getAutomation(automationId: string): Promise<AutomationDto> {
    await this.deps.activity.ensureInitialized()
    const id = requiredString(automationId, 'automationId', 200)
    const record = await this.loadRecord(id)
    if (record === undefined) throw new RemoteError(BOT_ERROR_CODES.notFound, `automation "${id}" does not exist`, { automationId: id })
    const synced = await this.syncScheduleRuns(record)
    return this.automationDto(synced)
  }

  /** Read bounded automation run history newest first. */
  async listAutomationRuns(options?: ListAutomationRunsOptionsDto): Promise<AutomationRunDto[]> {
    await this.deps.activity.ensureInitialized()
    const limit = parsePositiveLimit(options?.limit, 20)
    const automationId = options?.automationId === undefined ? undefined : requiredString(options.automationId, 'automationId', 200)
    const botId = options?.botId === undefined ? undefined : requiredString(options.botId, 'botId', 200)
    if (automationId !== undefined) {
      const record = await this.loadRecord(automationId)
      if (record === undefined) throw new RemoteError(BOT_ERROR_CODES.notFound, `automation "${automationId}" does not exist`, { automationId })
      if (botId !== undefined && record.botId !== botId) {
        throw new RemoteError(BOT_ERROR_CODES.forbidden, 'automation belongs to another Bot', { reason: 'automation-owned-by-other-bot' })
      }
      const synced = await this.syncScheduleRuns(record)
      return [...synced.recentRuns].reverse().slice(0, limit).map(run => runDto(run, synced.automationId))
    }
    const domain = await this.deps.ready
    const all: AutomationRunRecord[] = []
    for (const [, row] of domain.table('automations').entries()) {
      const record = recordFromRow(row as unknown as Record<string, unknown>)
      if (record === undefined) continue
      if (botId !== undefined && record.botId !== botId) continue
      const synced = await this.syncScheduleRuns(record)
      all.push(...synced.recentRuns)
    }
    all.sort((left, right) => right.at - left.at || right.runId.localeCompare(left.runId))
    return all.slice(0, limit).map(run => runDto(run, run.automationId))
  }

  /**
   * Manually run one automation now: schedule automations call
   * `ctx.schedule.run({id})`; webhook automations enqueue one bounded wake.
   */
  async runAutomation(request: RunAutomationRequestDto): Promise<AutomationRunDto> {
    await this.deps.activity.ensureInitialized()
    if (!isRecord(request)) invalid('request', 'must-be-object')
    const requestId = this.deps.activity.validateRequestId(request.requestId)
    const automationId = requiredString(request.automationId, 'automationId', 200)
    return await this.deps.activity.runIdempotent('remote:automation.run', requestId, { automationId }, async () => {
      const record = await this.loadRecord(automationId)
      if (record === undefined) throw new RemoteError(BOT_ERROR_CODES.notFound, `automation "${automationId}" does not exist`, { automationId })
      const now = this.deps.now()
      if (record.trigger.kind === 'schedule') {
        const schedule = this.scheduleService()
        if (schedule === undefined) {
          throw new RemoteError(BOT_ERROR_CODES.notReady, 'Host schedule service is unavailable', { service: 'schedule', reason: 'schedule-unavailable' })
        }
        if (record.scheduleId === undefined) {
          return await this.recordAndReturnRun(record, {
            trigger: 'manual',
            status: 'failed',
            at: now,
            errorCode: 'schedule-missing',
            summary: 'manual run failed: automation has no Host schedule task',
          }, now)
        }
        let raw: unknown
        try {
          raw = await schedule.run({ id: record.scheduleId })
        } catch (error) {
          throw this.mapScheduleCallError(error, 'run')
        }
        if (isRecord(raw) && typeof raw.code === 'string') {
          if (raw.code === 'schedule_execution_pending') {
            return await this.recordAndReturnRun(record, {
              trigger: 'manual',
              status: 'scheduled',
              at: now,
              errorCode: 'schedule-execution-pending',
              summary: 'manual run already queued or running for this schedule task',
            }, now)
          }
          if (raw.code === 'schedule_not_found') {
            return await this.recordAndReturnRun(record, {
              trigger: 'manual',
              status: 'failed',
              at: now,
              errorCode: 'schedule_not_found',
              summary: 'manual run failed: Host schedule task is missing',
            }, now)
          }
          return await this.recordAndReturnRun(record, {
            trigger: 'manual',
            status: 'failed',
            at: now,
            errorCode: sanitizeCode(raw.code),
            summary: 'manual run refused by Host schedule',
          }, now)
        }
        const lastDelivery = isRecord(raw) && isRecord(raw.lastDelivery) ? raw.lastDelivery : undefined
        const messageId = lastDelivery !== undefined && typeof lastDelivery.messageId === 'string' ? lastDelivery.messageId : undefined
        return await this.recordAndReturnRun(record, {
          trigger: 'manual',
          status: 'delivered',
          at: now,
          ...(messageId === undefined ? {} : { scheduleMessageId: messageId }),
          summary: 'manual schedule run delivered',
        }, now)
      }
      const run = await this.triggerAutomationWake(record, {
        kind: 'manual-run',
        idempotencyKey: `automation:${automationId}:run:${requestId}`,
        eventSummary: undefined,
      })
      return await this.recordAndReturnRun(record, run, now)
    })
  }

  private async triggerAutomationWake(record: AutomationRecord, input: {
    readonly kind: 'webhook-event' | 'manual-run'
    readonly idempotencyKey: string
    readonly eventType?: string
    readonly eventSeq?: string
    readonly subscriptionId?: string
    readonly eventSummary?: string
  }): Promise<Omit<AutomationRunRecord, 'runId' | 'automationId'>> {
    if (this.deps.wake === undefined) {
      throw new RemoteError(BOT_ERROR_CODES.notReady, 'wake outbox service is unavailable', { service: 'wake', reason: 'wake-unavailable' })
    }
    const eventPart = input.eventSummary === undefined ? '' : ` Event ${input.eventType ?? 'webhook'} #${input.eventSeq ?? '?'}: ${input.eventSummary}`
    // The wake digest is intentionally bounded; the full prompt remains only in the autor record.
    const fact = truncate(`Automation ${record.title}: ${record.prompt}${eventPart}`, 280)
    const requiredAction = input.kind === 'webhook-event'
      ? truncate(`Review the automation event ${input.eventType ?? 'webhook'}:${input.eventSeq ?? '?'} and act on the configured prompt.`, 200)
      : 'Run the configured automation instruction and follow Activity write guards.'
    try {
      await this.deps.wake.enqueue({
        botId: record.botId,
        ...(record.activityId === undefined ? {} : { activityId: record.activityId }),
        kind: 'wake',
        idempotencyKey: input.idempotencyKey,
        digestItem: {
          ...(record.activityId === undefined ? {} : { activityId: record.activityId }),
          kind: input.kind === 'webhook-event' ? 'automation-webhook' : 'automation-manual',
          fact,
          requiredAction,
          idempotencyKey: input.idempotencyKey,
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
    return {
      trigger: input.kind === 'webhook-event' ? 'webhook' : 'manual',
      status: 'triggered',
      at: this.deps.now(),
      ...(input.subscriptionId === undefined ? {} : { subscriptionId: input.subscriptionId }),
      ...(input.eventSeq === undefined ? {} : { eventSeq: input.eventSeq }),
      ...(input.eventSummary === undefined ? {} : { summary: truncate(input.eventSummary, 512) }),
    }
  }

  private async recordAndReturnRun(
    record: AutomationRecord,
    run: Omit<AutomationRunRecord, 'runId' | 'automationId'>,
    now: number,
  ): Promise<AutomationRunDto> {
    let entry: AutomationRunRecord | undefined
    await this.deps.queue.run(async () => {
      const domain = await this.deps.activity.openDomainForWrite()
      const current = await this.nextRevInDomain(domain, record.automationId)
      if (current === undefined) throw new RemoteError(BOT_ERROR_CODES.notFound, `automation "${record.automationId}" does not exist`, { automationId: record.automationId })
      const next = this.appendRun(current, run, now)
      entry = next.recentRuns[next.recentRuns.length - 1]
      await this.writeRecordInDomain(domain, next)
    })
    if (entry === undefined) throw new RemoteError(BOT_ERROR_CODES.notReady, 'automation run was not recorded', { service: 'storageDomain' })
    this.log('info', 'run-recorded', { automationId: record.automationId, botId: record.botId, runId: entry.runId, code: entry.errorCode })
    return runDto(entry, record.automationId)
  }

  /**
   * Ingest one inbound webhook/event. Idempotent on
   * `<subscriptionId>:<eventSeq>`; stores only a bounded summary, never the
   * raw body or any secret, and never changes any Activity main status.
   */
  async handleWebhookEvent(input: AutomationWebhookEventInput): Promise<AutomationRunDto> {
    await this.deps.activity.ensureInitialized()
    if (!isRecord(input)) invalid('event', 'must-be-object')
    const subscriptionId = requiredString(input.subscriptionId, 'subscriptionId', 120)
    const eventSeqRaw = input.eventSeq
    if (typeof eventSeqRaw !== 'string' || eventSeqRaw.trim().length === 0 || eventSeqRaw.length > 120) invalid('eventSeq', 'invalid')
    const eventSeq = eventSeqRaw.trim()
    const eventType = input.eventType === undefined ? undefined : requiredString(input.eventType, 'eventType', 100)
    const summary = input.summary === undefined ? undefined : truncate(input.summary, 1024)
    const idempotencyKey = `${subscriptionId}:${eventSeq}`
    if (idempotencyKey.length > 500) invalid('eventSeq', 'invalid')
    await this.deps.activity.ensureInitialized()
    return await this.deps.activity.runIdempotent('automation:webhook', idempotencyKey, {
      subscriptionId,
      eventSeq,
      ...(eventType === undefined ? {} : { eventType }),
      ...(summary === undefined ? {} : { summary }),
    }, async () => {
      const domain = await this.deps.ready
      let matched: AutomationRecord | undefined
      for (const [, row] of domain.table('automations').entries()) {
        const record = recordFromRow(row as unknown as Record<string, unknown>)
        if (record === undefined) continue
        if (record.trigger.kind === 'webhook' && record.trigger.subscriptionId === subscriptionId) {
          matched = record
          break
        }
      }
      if (matched === undefined) {
        throw new RemoteError(BOT_ERROR_CODES.notFound, `no automation subscribes to ${subscriptionId}`, { subscriptionId })
      }
      if (matched.trigger.kind !== 'webhook') {
        throw new RemoteError(BOT_ERROR_CODES.notFound, `no automation subscribes to ${subscriptionId}`, { subscriptionId })
      }
      const now = this.deps.now()
      if (!matched.enabled) {
        const run = await this.recordAndReturnRun(matched, {
          trigger: 'webhook',
          status: 'skipped',
          at: now,
          subscriptionId,
          eventSeq,
          summary: 'automation is paused',
        }, now)
        this.metrics?.increment('automation_event_skipped', 1, { reason: 'paused' })
        return run
      }
      const events = matched.trigger.kind === 'webhook' ? matched.trigger.events : ['*']
      const typeMatches = eventType === undefined
        ? events.includes('*')
        : events.includes('*') || events.includes(eventType)
      if (!typeMatches) {
        const run = await this.recordAndReturnRun(matched, {
          trigger: 'webhook',
          status: 'skipped',
          at: now,
          subscriptionId,
          eventSeq,
          summary: 'event type not subscribed',
        }, now)
        this.metrics?.increment('automation_event_skipped', 1, { reason: 'filtered' })
        return run
      }
      const run = await this.triggerAutomationWake(matched, {
        kind: 'webhook-event',
        idempotencyKey,
        subscriptionId,
        eventSeq,
        ...(eventType === undefined ? {} : { eventType }),
        ...(summary === undefined ? {} : { eventSummary: summary }),
      })
      const dto = await this.recordAndReturnRun(matched, run, now)
      this.metrics?.increment('automation_event_triggered', 1, { automationId: matched.automationId })
      return dto
    })
  }

  /**
   * Retention cleanup: prune automation run history by `retention.eventsDays`
   * (automation rows themselves are kept until owner deletion; there is no
   * explicit retention limit in §16.15), expire idempotency keys, expire
   * outbox sent/dead rows, old terminal worker runs, and old non-active
   * Activity events. Updates `global.lastCleanupAt`.
   */
  async runCleanup(nowArg?: number): Promise<AutomationCleanupResult> {
    await this.deps.activity.ensureInitialized()
    const now = nowArg ?? this.deps.now()
    const retention = this.deps.config.retention
    const day = 86_400_000
    const eventsCutoff = now - Math.max(0, retention.eventsDays) * day
    const outboxSentCutoff = now - Math.max(0, retention.outboxSentDays) * day
    const outboxDeadCutoff = now - Math.max(0, retention.outboxDeadDays) * day
    const workerRunsCutoff = now - Math.max(0, retention.workerRunsDays) * day
    const groupMessagesCutoff = now - 180 * day
    return await this.deps.queue.run(async () => {
      const domain = await this.deps.activity.openDomainForWrite()
      let automationRowsUpdated = 0
      let runsPruned = 0
      for (const [key, row] of [...domain.table('automations').entries()]) {
        const record = recordFromRow(row as unknown as Record<string, unknown>)
        if (record === undefined) continue
        const kept = record.recentRuns.filter(run => run.at >= eventsCutoff).slice(-MAX_RUNS_RETAINED)
        if (kept.length === record.recentRuns.length) continue
        runsPruned += record.recentRuns.length - kept.length
        automationRowsUpdated += 1
        await domain.table('automations').put(key, rowFromRecord({ ...record, recentRuns: kept }) as never)
      }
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
      let activityEventsDeleted = 0
      const activeActivities = new Set<string>()
      for (const [, sidecar] of domain.table('activity_sidecar').entries()) {
        if (typeof sidecar.activityId === 'string') {
          const terminal = sidecar.status === 'done' || sidecar.status === 'canceled' || sidecar.status === 'duplicate'
          if (!terminal) activeActivities.add(sidecar.activityId)
        }
      }
      for (const [key, row] of [...domain.table('activity_events').entries()]) {
        if (typeof row.at !== 'number' || row.at >= eventsCutoff) continue
        if (typeof row.activityId === 'string' && activeActivities.has(row.activityId)) continue
        await domain.table('activity_events').delete(key)
        activityEventsDeleted += 1
      }
      const global = domain.global.get()
      let groupMessagesDeleted = 0
      for (const [key, row] of [...domain.table('group_messages').entries()]) {
        if (typeof row.createdAt === 'number' && row.createdAt < groupMessagesCutoff) {
          await domain.table('group_messages').delete(key)
          groupMessagesDeleted += 1
        }
      }
      await domain.global.set({ ...global, lastCleanupAt: now })
      this.log('info', 'cleanup', {
        count: runsPruned + idempotencyKeysDeleted + outboxDeleted + workerRunsDeleted + activityEventsDeleted + groupMessagesDeleted,
        code: `automationRows=${automationRowsUpdated}`,
      })
      return {
        automationRowsUpdated,
        runsPruned,
        idempotencyKeysDeleted,
        outboxDeleted,
        workerRunsDeleted,
        activityEventsDeleted,
        groupMessagesDeleted,
      }
    })
  }

  private async syncAllScheduleRuns(): Promise<void> {
    try {
      await this.deps.activity.ensureInitialized()
      const domain = await this.deps.ready
      for (const [, row] of domain.table('automations').entries()) {
        const record = recordFromRow(row as unknown as Record<string, unknown>)
        if (record === undefined || record.trigger.kind !== 'schedule' || record.scheduleId === undefined) continue
        await this.syncScheduleRuns(record)
      }
    } catch (error) {
      this.log('warn', 'schedule-sync-failed', { code: errorCodeOf(error) })
    }
  }

  /** Register the scheduler `cleanup` handler and daily cleanup timer (owned by ctx.effect). */
  start(): void {
    if (this.scheduleListenerOff === undefined) {
      const on = (this.ctx as unknown as { readonly on?: (name: string, listener: (...args: unknown[]) => void) => (() => void) | undefined }).on
      if (typeof on === 'function') {
        try {
          this.scheduleListenerOff = on.call(this.ctx, 'schedule/changed', () => { void this.syncAllScheduleRuns() })
        } catch {
          this.scheduleListenerOff = undefined
        }
      }
    }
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

  /** Stop the cleanup timer and scheduler handler registration. */
  dispose(): void {
    if (this.cleanupTimer !== undefined) {
      clearInterval(this.cleanupTimer)
      this.cleanupTimer = undefined
    }
    if (this.scheduleListenerOff !== undefined) {
      try { this.scheduleListenerOff() } catch { /* listener may already be gone */ }
      this.scheduleListenerOff = undefined
    }
    if (this.cleanupHandlerOff !== undefined) {
      try { this.cleanupHandlerOff() } catch { /* handler may already be gone */ }
      this.cleanupHandlerOff = undefined
    }
  }

  /**
   * Mount the inbound automation webhook route on the optional DSH webServer.
   * Returns a disposer; absent webServer keeps the durable host method
   * `handleWebhookEvent` available as the documented host extension point.
   */
  installWebhookRoute(): (() => void) | undefined {
    const server = getHostService<AutomationWebServerLike>(this.ctx, 'webServer')
    if (server === undefined || typeof server.register !== 'function') return undefined
    const tokenRef = this.deps.config.automations.webhookCredentialRef
    const handler = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
      await this.handleWebhookHttp(req, res, tokenRef)
    }
    try {
      const dispose = server.register({
        kind: 'exact',
        path: this.webhookPath,
        auth: 'anonymous',
        handler: (req, res) => { void handler(req, res) },
      })
      return () => { try { dispose() } catch { /* route may already be removed */ } }
    } catch (error) {
      this.log('warn', 'webhook-route-failed', { code: errorCodeOf(error) })
      return undefined
    }
  }

  /**
   * HTTP handler for the inbound automation webhook route. Accepts POST JSON
   * `{ subscriptionId, eventSeq, eventType?, summary? }` authenticated by a
   * Bearer token resolved from `config.automations.webhookCredentialRef`.
   */
  async handleWebhookHttp(req: IncomingMessage, res: ServerResponse, tokenRef = this.deps.config.automations.webhookCredentialRef): Promise<void> {
    try {
      if (req.method !== 'POST') {
        res.setHeader('allow', 'POST')
        sendJson(res, 405, { ok: false, error: { code: 'webhook-method-not-allowed', message: 'POST is required' } })
        return
      }
      const token = await resolveCredentialRef(this.ctx, tokenRef, this.deps.resolveCredential)
      if (token === undefined) {
        sendJson(res, 503, { ok: false, error: { code: 'webhook-not-ready', message: 'webhook credential is not available' } })
        return
      }
      const header = typeof req.headers.authorization === 'string' ? req.headers.authorization : ''
      const provided = header.startsWith('Bearer ') ? header.slice(7).trim() : ''
      const expectedHash = createHash('sha256').update(token).digest()
      const actualHash = createHash('sha256').update(provided).digest()
      if (provided.length === 0 || !timingSafeEqual(expectedHash, actualHash)) {
        sendJson(res, 401, { ok: false, error: { code: 'webhook-unauthorized', message: 'webhook bearer token is invalid' } })
        return
      }
      let rawBody: string
      try {
        rawBody = await readRequestBody(req)
      } catch (error) {
        sendJson(res, 413, { ok: false, error: { code: 'webhook-body-too-large', message: 'webhook body is too large' } })
        return
      }
      let parsed: unknown
      try {
        parsed = JSON.parse(rawBody) as unknown
      } catch {
        sendJson(res, 400, { ok: false, error: { code: 'webhook-invalid-json', message: 'webhook body must be JSON' } })
        return
      }
      if (!isRecord(parsed)) {
        sendJson(res, 400, { ok: false, error: { code: 'webhook-invalid-body', message: 'webhook body must be an object' } })
        return
      }
      const subscriptionId = typeof parsed.subscriptionId === 'string' ? parsed.subscriptionId.trim() : ''
      const eventSeq = typeof parsed.eventSeq === 'string'
        ? parsed.eventSeq.trim()
        : typeof parsed.eventSeq === 'number' && Number.isFinite(parsed.eventSeq) ? String(parsed.eventSeq) : ''
      if (subscriptionId.length === 0 || subscriptionId.length > 120 || eventSeq.length === 0 || eventSeq.length > 120) {
        sendJson(res, 400, { ok: false, error: { code: 'webhook-invalid-body', message: 'subscriptionId and eventSeq are required' } })
        return
      }
      const run = await this.handleWebhookEvent({
        subscriptionId,
        eventSeq,
        ...(typeof parsed.eventType === 'string' ? { eventType: parsed.eventType } : {}),
        ...(typeof parsed.summary === 'string' ? { summary: parsed.summary } : {}),
      })
      this.log('info', 'webhook-delivered', { runId: run.runId, subscriptionId, eventSeq })
      sendJson(res, 200, { ok: true, run })
    } catch (error) {
      if (error instanceof RemoteError) {
        const status = error.code === BOT_ERROR_CODES.notFound
          ? 404
          : error.code === BOT_ERROR_CODES.invalid
            ? 400
            : error.code === BOT_ERROR_CODES.forbidden
              ? 403
              : error.code === BOT_ERROR_CODES.conflict
                ? 409
                : error.code === BOT_ERROR_CODES.notReady || error.code === BOT_ERROR_CODES.upstreamUnavailable
                  ? 503
                  : 500
        sendJson(res, status, { ok: false, error: { code: error.code, message: error.message } })
        return
      }
      this.log('warn', 'webhook-handler-failed', { code: errorCodeOf(error) })
      sendJson(res, 500, { ok: false, error: { code: 'webhook-internal-error', message: 'webhook handling failed' } })
    }
  }
}

/**
 * Install the inbound webhook route when the optional DSH `webServer` service
 * mounts. When no webServer exists in the profile, the route is not mounted and
 * the service method `handleWebhookEvent` remains the documented host
 * extension point.
 */
export function installAutomationWebhookRoute(ctx: Context, automations: BotAutomations): void {
  ctx.inject(['webServer'], (scope) => {
    const server = getHostService<AutomationWebServerLike>(scope, 'webServer')
    if (server === undefined || typeof server.register !== 'function') return
    let dispose: (() => void) | undefined
    const installed = automations.installWebhookRoute()
    if (installed !== undefined) dispose = installed
    if (dispose === undefined) return
    const effect = (scope as unknown as { readonly effect?: (cb: () => () => void, label?: string) => unknown }).effect
    if (typeof effect === 'function') {
      try {
        effect.call(scope, () => () => { try { dispose?.() } catch { /* route already gone */ } }, 'dsh-bots: automation webhook route')
        return
      } catch {
        // Fall through to ctx-level cleanup.
      }
    }
    ctx.effect(() => () => { try { dispose?.() } catch { /* route already gone */ } }, 'dsh-bots: automation webhook route')
  })
}

/** Normalize one trigger input for patch DTO storage before final webhook id resolution. */
function normalizeTriggerInputToStoredForDto(value: unknown): AutomationTriggerRecord {
  const input = normalizeTriggerInput(value)
  if (input.kind === 'schedule') return { kind: 'schedule', timing: input.timing }
  return { kind: 'webhook', subscriptionId: input.subscriptionId ?? '', events: input.events }
}

/** Safe reason fragment for error details. */
function safeReason(code: string): string {
  return code.replace(/[^A-Za-z0-9_.:/-]/g, '_').slice(0, 100)
}
