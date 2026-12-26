/**
 * BotScheduler base (§16.7): durable `scheduler_jobs` queue with lease,
 * heartbeat, dependency gating, host/per-Bot worker capacity, retry/dead
 * transitions, restart recovery, injectable job handlers, and budget
 * circuit-breaking from `activity_usage` against `activity_sidecar.budget`.
 *
 * Worker adapters are S5; this slice ships the durable job machine and a
 * handler injection point. Budget/dead wakes go through the S3 outbox.
 */
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { BOT_ERROR_CODES } from '../shared/error-codes.ts'
import type {
  ActivityEventRecord,
  ActivitySidecarRecord,
  ActivityUsageRecord,
  BotActivity,
} from './activity.ts'
import type { Config } from './config.ts'
import type { DshBotsDomain } from './domain.ts'
import type { BotsLogger, BotsMetrics } from './metrics.ts'
import { SerialQueue } from './queue.ts'
import { classifyFailure, retryBackoffMs } from './retry.ts'
import { normalizeIdempotencyKey, wakeDigestItemFromEvent, type BotWake, type WakeEnqueueInput } from './wake.ts'

/** Supported scheduler job kinds (worker adapters arrive in S5). */
export const SCHEDULER_JOB_KINDS = [
  'worker_start',
  'worker_retry',
  'adapter_sync',
  'group_deliver',
  'cleanup',
] as const

/** Union of supported scheduler job kinds. */
export type SchedulerJobKind = (typeof SCHEDULER_JOB_KINDS)[number]

/** Scheduler job states. `waiting` is reserved for future adapters. */
export const SCHEDULER_JOB_STATES = [
  'queued',
  'leased',
  'running',
  'waiting',
  'done',
  'dead',
  'canceled',
] as const

/** Union of scheduler job states. */
export type SchedulerJobState = (typeof SCHEDULER_JOB_STATES)[number]

/** Persisted scheduler job row. */
export interface SchedulerJobRecord {
  readonly jobId: string
  readonly kind: SchedulerJobKind
  readonly botId: string
  readonly activityId?: string
  readonly workerRunId?: string
  readonly idempotencyKey: string
  readonly priority: number
  readonly state: SchedulerJobState
  readonly runAt: number
  readonly dependsOn?: readonly string[]
  readonly attempts: number
  readonly maxAttempts: number
  readonly leaseOwner?: string
  readonly leaseUntil?: number
  readonly lastError?: string
  readonly payload: string
  readonly replayCount: number
  readonly rev: number
  readonly createdAt: number
  readonly updatedAt: number
}

/** Input accepted when submitting a scheduler job. */
export interface SubmitJobInput {
  readonly kind: SchedulerJobKind
  readonly botId: string
  readonly activityId?: string
  readonly workerRunId?: string
  readonly idempotencyKey: string
  readonly priority?: number
  readonly runAt?: number
  readonly dependsOn?: readonly string[]
  readonly maxAttempts?: number
  /** Job input stored bounded as JSON text (≤ 4 KiB); never logged or surfaced to models. */
  readonly payload?: unknown
}

/** Context passed to an injected job handler. */
export interface SchedulerJobContext {
  readonly job: SchedulerJobRecord
  readonly signal: AbortSignal
  readonly now: () => number
  /** True when the budget circuit breaker already aborted this execution. */
  budgetExceeded(): boolean
}

/** Injected fake or future Worker adapter job handler. */
export type SchedulerJobHandler = (job: SchedulerJobRecord, context: SchedulerJobContext) => Promise<void> | void

/** Typed handler failure carrying a stable code and optional retryability. */
export class SchedulerJobError extends Error {
  /**
   * @param code - stable error code.
   * @param message - short diagnostic not surfaced to models.
   * @param retryable - explicit retryability override.
   * @param budget - optional budget snapshot for `budget-exceeded` dead-lettering.
   */
  constructor(
    readonly code: string,
    message = 'scheduler job failed',
    readonly retryable?: boolean,
    readonly budget?: BudgetState,
  ) {
    super(message)
    this.name = 'SchedulerJobError'
  }
}

/** Timer surface injected by tests; the default uses unref'd Node intervals. */
export interface SchedulerTimers {
  setInterval(callback: () => void, ms: number): unknown
  clearInterval(handle: unknown): void
}

const DEFAULT_SCHEDULER_TIMERS: SchedulerTimers = {
  setInterval(callback, ms) {
    const handle = setInterval(callback, ms)
    if (typeof (handle as { unref?: () => void }).unref === 'function') (handle as { unref(): void }).unref()
    return handle
  },
  clearInterval(handle) {
    clearInterval(handle as ReturnType<typeof setInterval>)
  },
}

function unrefInterval(callback: () => void, ms: number): ReturnType<typeof setInterval> {
  const handle = setInterval(callback, ms)
  if (typeof (handle as { unref?: () => void }).unref === 'function') {
    ;(handle as unknown as { unref(): void }).unref()
  }
  return handle
}

/** Dependencies of one BotScheduler service. */
export interface BotSchedulerDeps {
  readonly ready: Promise<DshBotsDomain>
  readonly now: () => number
  readonly config: Config
  readonly queue: SerialQueue
  readonly activity: BotActivity
  readonly wake?: BotWake
  readonly metrics?: BotsMetrics
  readonly logger?: BotsLogger
  readonly timers?: SchedulerTimers
  readonly rng?: () => number
  readonly instanceId?: string
  readonly handlers?: Partial<Record<SchedulerJobKind, SchedulerJobHandler>>
}

/** Budget snapshot for one Activity/job. */
export interface BudgetState {
  readonly activityId: string
  readonly tokens: number
  readonly costMicros: number
  readonly maxTokens?: number
  readonly maxCostMicros?: number
  readonly exceeded: boolean
  readonly reason?: string
}

interface PendingWake {
  readonly input: WakeEnqueueInput
}

type JobFinish =
  | { readonly kind: 'done' }
  | { readonly kind: 'requeue'; readonly code: string; readonly delayMs?: number; readonly immediate?: boolean }
  | { readonly kind: 'dead'; readonly code: string; readonly budget?: BudgetState }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function safeCode(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0) return 'unknown'
  if (value.length > 100 || !/^[A-Za-z0-9_.:/-]+$/.test(value)) return 'unknown'
  return value
}

function isWorkerJob(kind: SchedulerJobKind): boolean {
  return kind === 'worker_start' || kind === 'worker_retry'
}

function optionalString(value: unknown, field: string, max = 200): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > max) {
    throw new RemoteError(BOT_ERROR_CODES.invalid, `invalid ${field}: invalid`, { field, reason: 'invalid' })
  }
  return value
}

function normalizeKind(value: unknown): SchedulerJobKind {
  if (typeof value !== 'string' || !(SCHEDULER_JOB_KINDS as readonly string[]).includes(value)) {
    throw new RemoteError(BOT_ERROR_CODES.invalid, 'invalid kind: invalid', { field: 'kind', reason: 'invalid' })
  }
  return value as SchedulerJobKind
}

function serializePayload(value: unknown): string {
  if (value === undefined) return ''
  let text: string
  if (typeof value === 'string') text = value
  else {
    try {
      const encoded = JSON.stringify(value)
      text = encoded === undefined ? '' : encoded
    } catch {
      throw new RemoteError(BOT_ERROR_CODES.invalid, 'invalid payload: unserializable', { field: 'payload', reason: 'invalid' })
    }
  }
  if (Buffer.byteLength(text, 'utf8') > 4096) {
    throw new RemoteError(BOT_ERROR_CODES.invalid, 'invalid payload: too-large', { field: 'payload', reason: 'too-large' })
  }
  return text
}

function sanitizeJobRow(row: SchedulerJobRecord): Record<string, unknown> {
  return {
    jobId: row.jobId,
    kind: row.kind,
    botId: row.botId,
    ...(row.activityId === undefined ? {} : { activityId: row.activityId }),
    ...(row.workerRunId === undefined ? {} : { workerRunId: row.workerRunId }),
    idempotencyKey: row.idempotencyKey,
    priority: row.priority,
    state: row.state,
    runAt: row.runAt,
    ...(row.dependsOn === undefined ? {} : { dependsOn: row.dependsOn }),
    attempts: row.attempts,
    maxAttempts: row.maxAttempts,
    ...(row.leaseOwner === undefined ? {} : { leaseOwner: row.leaseOwner }),
    ...(row.leaseUntil === undefined ? {} : { leaseUntil: row.leaseUntil }),
    ...(row.lastError === undefined ? {} : { lastError: row.lastError }),
    payload: row.payload,
    replayCount: row.replayCount,
    rev: row.rev,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

/** Durable base scheduler with injectable handlers. */
export class BotScheduler {
  private readonly metrics?: BotsMetrics
  private readonly logger?: BotsLogger
  private readonly timers: SchedulerTimers
  private readonly rng: () => number
  private readonly instanceId: string
  private readonly handlers = new Map<SchedulerJobKind, SchedulerJobHandler>()
  private readonly silentHandlers = new Set<SchedulerJobKind>()
  private readonly active = new Map<string, Promise<void>>()
  private readonly controllers = new Map<string, AbortController>()
  private timerHandle: unknown
  private stopped = false
  private loopRegistered = false
  private preparing: Promise<void> | undefined

  /**
   * @param ctx - owning Cordis context for logger and optional wake service.
   * @param deps - storage, clock, config, serialized queue, Activity, wake hooks.
   */
  constructor(private readonly ctx: Context, private readonly deps: BotSchedulerDeps) {
    this.metrics = deps.metrics
    this.logger = deps.logger ?? (ctx as unknown as { readonly logger?: BotsLogger }).logger
    this.timers = deps.timers ?? DEFAULT_SCHEDULER_TIMERS
    this.rng = deps.rng ?? Math.random
    this.instanceId = deps.instanceId ?? `sched_${randomUUID()}`
    if (deps.handlers !== undefined) {
      for (const [kind, handler] of Object.entries(deps.handlers)) {
        if (handler !== undefined) this.handlers.set(kind as SchedulerJobKind, handler)
      }
    }
  }

  /**
   * Register or replace the handler for one job kind; returns a disposer.
   * `options.silent` suppresses the scheduler's generic Activity events and
   * outbox wake so a worker runner can emit its own richer settlement events.
   */
  registerHandler(kind: SchedulerJobKind, handler: SchedulerJobHandler, options: { readonly silent?: boolean } = {}): () => void {
    const normalized = normalizeKind(kind)
    this.handlers.set(normalized, handler)
    if (options.silent === true) this.silentHandlers.add(normalized)
    else this.silentHandlers.delete(normalized)
    return () => {
      if (this.handlers.get(normalized) === handler) {
        this.handlers.delete(normalized)
        this.silentHandlers.delete(normalized)
      }
    }
  }

  /** Begin polling `scheduler.pollMs` with effect-owned cleanup. */
  start(): void {
    if (this.stopped || this.timerHandle !== undefined) return
    const handle = this.timers.setInterval(() => {
      void this.tick().catch((error: unknown) => {
        this.log('warn', 'tick-failed', { code: safeCode(isRecord(error) ? error.code : undefined) })
      })
    }, this.deps.config.scheduler.pollMs)
    if (typeof (handle as { unref?: () => void } | undefined)?.unref === 'function') {
      ;(handle as { unref(): void }).unref()
    }
    this.timerHandle = handle
    if (typeof this.ctx.effect === 'function' && !this.loopRegistered) {
      this.loopRegistered = true
      this.ctx.effect(() => {
        return () => {
          this.stop()
          for (const controller of this.controllers.values()) controller.abort()
          return this.whenIdle()
        }
      }, 'dsh-bots: scheduler loop')
    }
  }

  /** Stop polling; running handlers receive abort through their context signal. */
  stop(): void {
    this.stopped = true
    if (this.timerHandle !== undefined) {
      this.timers.clearInterval(this.timerHandle)
      this.timerHandle = undefined
    }
  }

  /** Wait until all currently launched handlers settle. */
  async whenIdle(): Promise<void> {
    while (this.active.size > 0) {
      await Promise.allSettled([...this.active.values()])
    }
  }

  /** Submit one durable job; duplicate `idempotencyKey` returns the existing row. */
  async submitJob(input: SubmitJobInput): Promise<{ readonly job: SchedulerJobRecord; readonly created: boolean }> {
    if (!isRecord(input)) {
      throw new RemoteError(BOT_ERROR_CODES.invalid, 'invalid job input: must-be-object', { field: 'input', reason: 'must-be-object' })
    }
    const kind = normalizeKind(input.kind)
    const botId = optionalString(input.botId, 'botId') as string
    if (botId === undefined) {
      throw new RemoteError(BOT_ERROR_CODES.invalid, 'invalid botId: invalid', { field: 'botId', reason: 'invalid' })
    }
    const activityId = optionalString(input.activityId, 'activityId')
    const workerRunId = optionalString(input.workerRunId, 'workerRunId')
    const idempotencyKey = normalizeIdempotencyKey(input.idempotencyKey)
    const priority = input.priority === undefined ? 0 : input.priority
    if (typeof priority !== 'number' || !Number.isInteger(priority)) {
      throw new RemoteError(BOT_ERROR_CODES.invalid, 'invalid priority: invalid', { field: 'priority', reason: 'invalid' })
    }
    const now = this.deps.now()
    const runAt = input.runAt === undefined ? now : input.runAt
    if (typeof runAt !== 'number' || !Number.isFinite(runAt) || runAt < 0) {
      throw new RemoteError(BOT_ERROR_CODES.invalid, 'invalid runAt: invalid', { field: 'runAt', reason: 'invalid' })
    }
    const maxAttempts = input.maxAttempts === undefined ? this.deps.config.scheduler.maxAttempts : input.maxAttempts
    if (typeof maxAttempts !== 'number' || !Number.isInteger(maxAttempts) || maxAttempts < 1) {
      throw new RemoteError(BOT_ERROR_CODES.invalid, 'invalid maxAttempts: invalid', { field: 'maxAttempts', reason: 'invalid' })
    }
    let dependsOn: string[] | undefined
    if (input.dependsOn !== undefined) {
      if (!Array.isArray(input.dependsOn) || input.dependsOn.length > 50) {
        throw new RemoteError(BOT_ERROR_CODES.invalid, 'invalid dependsOn: invalid', { field: 'dependsOn', reason: 'invalid' })
      }
      const seen = new Set<string>()
      dependsOn = []
      for (const dep of input.dependsOn) {
        if (typeof dep !== 'string' || dep.length === 0 || dep.length > 200) {
          throw new RemoteError(BOT_ERROR_CODES.invalid, 'invalid dependsOn: invalid', { field: 'dependsOn', reason: 'invalid' })
        }
        if (seen.has(dep)) continue
        seen.add(dep)
        dependsOn.push(dep)
      }
    }
    const payload = serializePayload(input.payload)
    await this.deps.activity.ensureInitialized()
    const result = await this.deps.queue.run(async () => {
      const domain = await this.deps.activity.openDomainForWrite()
      for (const [, row] of domain.table('scheduler_jobs').entries()) {
        const existing = row as unknown as SchedulerJobRecord
        if (existing.idempotencyKey === idempotencyKey) return { job: existing, created: false }
      }
      const jobId = `job_${randomUUID()}`
      const job: SchedulerJobRecord = {
        jobId,
        kind,
        botId,
        ...(activityId === undefined ? {} : { activityId }),
        ...(workerRunId === undefined ? {} : { workerRunId }),
        idempotencyKey,
        priority,
        state: 'queued',
        runAt,
        ...(dependsOn === undefined ? {} : { dependsOn }),
        attempts: 0,
        maxAttempts,
        payload,
        replayCount: 0,
        rev: 1,
        createdAt: now,
        updatedAt: now,
      }
      await domain.table('scheduler_jobs').put(jobId, sanitizeJobRow(job) as never)
      await this.deps.activity.touchRevision(domain, {
        scope: 'worker',
        botId,
        ...(activityId === undefined ? {} : { activityId }),
      })
      this.refreshQueueDepth(domain)
      this.log('info', 'submitted', {
        botId,
        ...(activityId === undefined ? {} : { activityId }),
        jobId,
      })
      return { job, created: true }
    })
    if (result.created && this.timerHandle !== undefined) void this.tick().catch(() => undefined)
    return result
  }

  /** Read one job by id. */
  async getJob(jobId: string): Promise<SchedulerJobRecord | undefined> {
    if (typeof jobId !== 'string' || jobId.length === 0 || jobId.length > 200) {
      throw new RemoteError(BOT_ERROR_CODES.invalid, 'invalid jobId: invalid', { field: 'jobId', reason: 'invalid' })
    }
    await this.deps.activity.ensureInitialized()
    const domain = await this.openDomain()
    return domain.table('scheduler_jobs').get(jobId) as unknown as SchedulerJobRecord | undefined
  }

  /** List jobs sorted by priority desc then creation order. */
  async listJobs(filter?: {
    readonly botId?: string
    readonly state?: SchedulerJobState
    readonly kind?: SchedulerJobKind
  }): Promise<readonly SchedulerJobRecord[]> {
    await this.deps.activity.ensureInitialized()
    const domain = await this.openDomain()
    const jobs: SchedulerJobRecord[] = []
    for (const [, row] of domain.table('scheduler_jobs').entries()) {
      const job = row as unknown as SchedulerJobRecord
      if (filter?.botId !== undefined && job.botId !== filter.botId) continue
      if (filter?.state !== undefined && job.state !== filter.state) continue
      if (filter?.kind !== undefined && job.kind !== filter.kind) continue
      jobs.push(job)
    }
    jobs.sort((left, right) =>
      right.priority - left.priority
      || left.createdAt - right.createdAt
      || left.jobId.localeCompare(right.jobId))
    return jobs
  }

  /**
   * Renew one owned running/leased job's lease. Exposed for heartbeat tests.
   * @param jobId - job to renew.
   * @returns true when the lease was renewed.
   */
  async heartbeat(jobId: string): Promise<boolean> {
    await this.deps.activity.ensureInitialized()
    return await this.deps.queue.run(async () => {
      const domain = await this.deps.activity.openDomainForWrite()
      const current = domain.table('scheduler_jobs').get(jobId) as unknown as SchedulerJobRecord | undefined
      if (current === undefined) return false
      if (current.state !== 'running' && current.state !== 'leased') return false
      if (current.leaseOwner !== this.instanceId) return false
      const now = this.deps.now()
      await domain.table('scheduler_jobs').put(jobId, sanitizeJobRow({
        ...current,
        leaseUntil: now + this.deps.config.scheduler.leaseMs,
        updatedAt: now,
      }) as never)
      return true
    })
  }

  /**
   * One scheduler pass: recover expired leases, cancel jobs of archived Bots,
   * claim eligible queued jobs within capacity, and launch handlers.
   */
  async tick(): Promise<void> {
    if (this.stopped) return
    if (this.preparing !== undefined) return await this.preparing
    this.preparing = (async () => {
      await this.deps.activity.ensureInitialized()
      let result: { readonly claims: readonly SchedulerJobRecord[]; readonly wakes: readonly PendingWake[] }
      try {
        result = await this.prepareTick()
      } catch (error) {
        this.log('warn', 'prepare-failed', { code: safeCode(isRecord(error) ? error.code : undefined) })
        return
      }
      for (const pending of result.wakes) {
        await this.enqueueWake(pending)
      }
      for (const job of result.claims) this.launchJob(job)
    })()
    const pending = this.preparing
    try {
      await pending
    } finally {
      if (this.preparing === pending) this.preparing = undefined
    }
  }

  /**
   * Settle every non-terminal scheduler job bound to one WorkerRun without
   * emitting generic job events or wakes (the worker runner owns settlement).
   * @param workerRunId - worker run whose jobs should settle.
   * @param state - terminal job state.
   * @param code - optional lastError code.
   * @returns number of updated jobs.
   */
  async settleWorkerJobs(workerRunId: string, state: 'done' | 'dead' | 'canceled', code?: string): Promise<number> {
    if (typeof workerRunId !== 'string' || workerRunId.length === 0) return 0
    await this.deps.activity.ensureInitialized()
    return await this.deps.queue.run(async () => {
      const domain = await this.deps.activity.openDomainForWrite()
      const now = this.deps.now()
      let changed = 0
      for (const [, row] of domain.table('scheduler_jobs').entries()) {
        const job = row as unknown as SchedulerJobRecord
        if (job.workerRunId !== workerRunId) continue
        if (job.state === 'done' || job.state === 'dead' || job.state === 'canceled') continue
        const next: SchedulerJobRecord = {
          ...job,
          state,
          leaseOwner: undefined,
          leaseUntil: undefined,
          ...(code === undefined ? {} : { lastError: code }),
          updatedAt: now,
          rev: job.rev + 1,
        }
        await domain.table('scheduler_jobs').put(job.jobId, sanitizeJobRow(next) as never)
        await this.deps.activity.touchRevision(domain, {
          scope: 'worker',
          botId: next.botId,
          ...(next.activityId === undefined ? {} : { activityId: next.activityId }),
        })
        changed += 1
      }
      if (changed > 0) this.refreshQueueDepth(domain)
      return changed
    })
  }

  /**
   * Archive hook invoked inside the registry write chain: cancel queued and
   * waiting jobs for one Bot.
   */
  async handleBotArchivedInDomain(domain: DshBotsDomain, botId: string, now: number): Promise<number> {
    let changed = 0
    for (const [, row] of domain.table('scheduler_jobs').entries()) {
      const job = row as unknown as SchedulerJobRecord
      if (job.botId !== botId) continue
      if (job.state !== 'queued' && job.state !== 'waiting') continue
      const next: SchedulerJobRecord = {
        ...job,
        state: 'canceled',
        lastError: 'bot-archived',
        updatedAt: now,
        rev: job.rev + 1,
      }
      await domain.table('scheduler_jobs').put(job.jobId, sanitizeJobRow(next) as never)
      changed += 1
    }
    if (changed > 0) this.refreshQueueDepth(domain)
    return changed
  }

  private async prepareTick(): Promise<{ readonly claims: readonly SchedulerJobRecord[]; readonly wakes: readonly PendingWake[] }> {
    return await this.deps.queue.run(async () => {
      const domain = await this.deps.activity.openDomainForWrite()
      const now = this.deps.now()
      const wakes: PendingWake[] = []
      await this.recoverExpiredJobs(domain, now, wakes)
      const bots = new Map<string, { readonly archivedAt?: number }>()
      for (const [, row] of domain.table('bots').entries()) {
        if (row.id !== undefined) bots.set(row.id, row)
      }
      const jobs = new Map<string, SchedulerJobRecord>()
      for (const [, row] of domain.table('scheduler_jobs').entries()) {
        const job = row as unknown as SchedulerJobRecord
        jobs.set(job.jobId, job)
      }
      const canceledBots = new Set<string>()
      for (const job of jobs.values()) {
        if (job.state !== 'queued' && job.state !== 'waiting') continue
        if (bots.get(job.botId)?.archivedAt === undefined) continue
        const next: SchedulerJobRecord = {
          ...job,
          state: 'canceled',
          lastError: 'bot-archived',
          updatedAt: now,
          rev: job.rev + 1,
        }
        await domain.table('scheduler_jobs').put(job.jobId, sanitizeJobRow(next) as never)
        jobs.set(job.jobId, next)
        canceledBots.add(job.botId)
      }
      for (const botId of canceledBots) {
        await this.deps.activity.touchRevision(domain, { scope: 'worker', botId })
      }
      let hostRunning = 0
      const perBot = new Map<string, number>()
      for (const job of jobs.values()) {
        if (!isWorkerJob(job.kind)) continue
        if (job.state !== 'leased' && job.state !== 'running') continue
        hostRunning += 1
        perBot.set(job.botId, (perBot.get(job.botId) ?? 0) + 1)
      }
      const candidates = [...jobs.values()]
        .filter((job) => {
          if (job.state !== 'queued') return false
          if (job.runAt > now) return false
          if (bots.get(job.botId)?.archivedAt !== undefined) return false
          if (!dependenciesDone(job, jobs)) return false
          return true
        })
        .sort((left, right) =>
          right.priority - left.priority
          || left.createdAt - right.createdAt
          || left.jobId.localeCompare(right.jobId))
      const config = this.deps.config.scheduler
      const claims: SchedulerJobRecord[] = []
      for (const candidate of candidates) {
        if (isWorkerJob(candidate.kind)) {
          if (hostRunning >= config.maxConcurrentWorkersPerHost) continue
          if ((perBot.get(candidate.botId) ?? 0) >= config.maxConcurrentWorkersPerBot) continue
        }
        const claimed: SchedulerJobRecord = {
          ...candidate,
          state: 'leased',
          attempts: candidate.attempts + 1,
          leaseOwner: this.instanceId,
          leaseUntil: now + config.leaseMs,
          updatedAt: now,
          rev: candidate.rev + 1,
        }
        await domain.table('scheduler_jobs').put(candidate.jobId, sanitizeJobRow(claimed) as never)
        jobs.set(candidate.jobId, claimed)
        claims.push(claimed)
        if (isWorkerJob(candidate.kind)) {
          hostRunning += 1
          perBot.set(candidate.botId, (perBot.get(candidate.botId) ?? 0) + 1)
        }
        this.log('info', 'leased', {
          botId: claimed.botId,
          ...(claimed.activityId === undefined ? {} : { activityId: claimed.activityId }),
          jobId: claimed.jobId,
          attempts: claimed.attempts,
        })
      }
      this.refreshQueueDepth(domain)
      return { claims, wakes }
    })
  }

  private async recoverExpiredJobs(domain: DshBotsDomain, now: number, wakes: PendingWake[]): Promise<void> {
    for (const [, row] of domain.table('scheduler_jobs').entries()) {
      const job = row as unknown as SchedulerJobRecord
      if (job.state !== 'leased' && job.state !== 'running') continue
      if ((job.leaseUntil ?? Number.POSITIVE_INFINITY) >= now) continue
      if (job.attempts >= job.maxAttempts) {
        const next: SchedulerJobRecord = {
          ...job,
          state: 'dead',
          lastError: 'lease-expired',
          leaseOwner: undefined,
          leaseUntil: undefined,
          updatedAt: now,
          rev: job.rev + 1,
        }
        await domain.table('scheduler_jobs').put(job.jobId, sanitizeJobRow(next) as never)
        const event = this.silentHandlers.has(job.kind)
          ? undefined
          : await this.appendJobEvent(domain, next, 'worker/dead', `job ${job.jobId} dead code=lease-expired attempts=${job.attempts}`, 'owed', now)
        const pending = event === undefined ? undefined : this.pendingWakeFor(domain, next, event)
        if (pending !== undefined) wakes.push(pending)
        if (event !== undefined) {
          await this.deps.activity.touchRevision(domain, {
            scope: 'worker',
            botId: next.botId,
            ...(next.activityId === undefined ? {} : { activityId: next.activityId }),
          })
        }
        this.metrics?.increment('scheduler_jobs_dead', 1, { reason: 'lease-expired' })
        this.log('warn', 'dead', {
          botId: next.botId,
          ...(next.activityId === undefined ? {} : { activityId: next.activityId }),
          jobId: next.jobId,
          code: 'lease-expired',
          attempts: next.attempts,
        })
      } else {
        const next: SchedulerJobRecord = {
          ...job,
          state: 'queued',
          runAt: now,
          lastError: 'lease-expired',
          leaseOwner: undefined,
          leaseUntil: undefined,
          updatedAt: now,
          rev: job.rev + 1,
        }
        await domain.table('scheduler_jobs').put(job.jobId, sanitizeJobRow(next) as never)
        const event = this.silentHandlers.has(job.kind)
          ? undefined
          : await this.appendJobEvent(domain, next, 'worker/failed', `job ${job.jobId} lease expired, requeued attempts=${job.attempts}`, 'none', now)
        if (event !== undefined) {
          await this.deps.activity.touchRevision(domain, {
            scope: 'worker',
            botId: next.botId,
            ...(next.activityId === undefined ? {} : { activityId: next.activityId }),
          })
        }
        this.log('info', 'recovered', {
          botId: next.botId,
          ...(next.activityId === undefined ? {} : { activityId: next.activityId }),
          jobId: next.jobId,
          code: 'lease-expired',
          attempts: next.attempts,
        })
      }
    }
  }

  private launchJob(job: SchedulerJobRecord): void {
    const promise = this.runJob(job)
      .catch((error: unknown) => {
        this.log('warn', 'job-crashed', {
          botId: job.botId,
          ...(job.activityId === undefined ? {} : { activityId: job.activityId }),
          jobId: job.jobId,
          code: safeCode(isRecord(error) ? error.code : undefined),
        })
      })
      .finally(() => {
        if (this.active.get(job.jobId) === promise) this.active.delete(job.jobId)
      })
    this.active.set(job.jobId, promise)
  }

  private async runJob(snapshot: SchedulerJobRecord): Promise<void> {
    const now = this.deps.now()
    const silent = this.silentHandlers.has(snapshot.kind)
    const running = await this.deps.queue.run(async () => {
      const domain = await this.deps.activity.openDomainForWrite()
      const current = domain.table('scheduler_jobs').get(snapshot.jobId) as unknown as SchedulerJobRecord | undefined
      if (current === undefined) return undefined
      if (current.state !== 'leased' || current.leaseOwner !== this.instanceId) return undefined
      const currentNow = this.deps.now()
      const next: SchedulerJobRecord = {
        ...current,
        state: 'running',
        leaseUntil: currentNow + this.deps.config.scheduler.leaseMs,
        updatedAt: currentNow,
        rev: current.rev + 1,
      }
      await domain.table('scheduler_jobs').put(next.jobId, sanitizeJobRow(next) as never)
      if (!silent) await this.appendJobEvent(domain, next, 'worker/started', `job ${next.jobId} started kind=${next.kind} attempt=${next.attempts}`, 'none', currentNow)
      await this.deps.activity.touchRevision(domain, {
        scope: 'worker',
        botId: next.botId,
        ...(next.activityId === undefined ? {} : { activityId: next.activityId }),
      })
      return next
    })
    if (running === undefined) return
    void now
    const controller = new AbortController()
    this.controllers.set(running.jobId, controller)
    const startedAt = this.deps.now()
    let budgetHit: BudgetState | undefined
    let heartbeatHandle: ReturnType<typeof setInterval> | undefined
    let heartbeatBusy = false
    try {
      const preBudget = await this.checkBudget(running)
      if (preBudget?.exceeded === true && !silent) {
        const pending = await this.finishJob(running, { kind: 'dead', code: 'budget-exceeded', budget: preBudget }, startedAt, silent)
        if (pending !== undefined) await this.enqueueWake(pending)
        return
      }
      if (preBudget?.exceeded === true && silent) {
        // Silent (worker) jobs still reach their runner so the runner can
        // settle the WorkerRun and emit the budget settlement event/wake.
        budgetHit = preBudget
        controller.abort(new Error('budget-exceeded'))
      }
      const handler = this.handlers.get(running.kind)
      if (handler === undefined) {
        const pending = await this.finishJob(running, { kind: 'dead', code: 'no-handler' }, startedAt, silent)
        if (pending !== undefined) await this.enqueueWake(pending)
        return
      }
      const heartbeatMs = Math.max(1, Math.min(this.deps.config.scheduler.heartbeatMs, Math.max(1, Math.floor(this.deps.config.scheduler.leaseMs / 3))))
      heartbeatHandle = unrefInterval(() => {
        if (heartbeatBusy) return
        heartbeatBusy = true
        void this.heartbeatJob(running)
          .then(async (active) => {
            if (!active) return
            const budget = await this.checkBudget(running)
            if (budget?.exceeded === true && budgetHit === undefined) {
              budgetHit = budget
              controller.abort(new Error('budget-exceeded'))
            }
          })
          .catch(() => undefined)
          .finally(() => {
            heartbeatBusy = false
          })
      }, heartbeatMs)
      let failed: unknown
      let threw = false
      try {
        await Promise.resolve(handler(running, {
          job: running,
          signal: controller.signal,
          now: () => this.deps.now(),
          budgetExceeded: () => budgetHit !== undefined || controller.signal.aborted,
        }))
      } catch (error) {
        threw = true
        failed = error
      }
      if (heartbeatHandle !== undefined) {
        clearInterval(heartbeatHandle)
        heartbeatHandle = undefined
      }
      const postBudget = budgetHit ?? await this.checkBudget(running)
      if (postBudget?.exceeded === true) {
        const pending = await this.finishJob(running, { kind: 'dead', code: 'budget-exceeded', budget: postBudget }, startedAt, silent)
        if (pending !== undefined) await this.enqueueWake(pending)
        return
      }
      if (threw) {
        if (this.stopped || (controller.signal.aborted && failed instanceof Error && failed.name === 'AbortError')) {
          await this.finishJob(running, { kind: 'requeue', code: 'interrupted', immediate: true }, startedAt, silent)
          return
        }
        const classification = classifyFailure(failed)
        const code = safeCode(classification.code)
        const explicitBudget = failed instanceof SchedulerJobError ? failed.budget : undefined
        if (classification.retryable && running.attempts < running.maxAttempts) {
          const delayMs = retryBackoffMs(running.attempts, { rng: this.rng })
          await this.finishJob(running, { kind: 'requeue', code, delayMs }, startedAt, silent)
        } else if (explicitBudget !== undefined) {
          const pending = await this.finishJob(running, { kind: 'dead', code, budget: explicitBudget }, startedAt, silent)
          if (pending !== undefined) await this.enqueueWake(pending)
        } else {
          const pending = await this.finishJob(running, { kind: 'dead', code }, startedAt, silent)
          if (pending !== undefined) await this.enqueueWake(pending)
        }
        return
      }
      const pending = await this.finishJob(running, { kind: 'done' }, startedAt, silent)
      if (pending !== undefined) await this.enqueueWake(pending)
    } finally {
      if (heartbeatHandle !== undefined) clearInterval(heartbeatHandle)
      this.controllers.delete(running.jobId)
    }
  }

  private async heartbeatJob(running: SchedulerJobRecord): Promise<boolean> {
    return await this.deps.queue.run(async () => {
      const domain = await this.deps.activity.openDomainForWrite()
      const current = domain.table('scheduler_jobs').get(running.jobId) as unknown as SchedulerJobRecord | undefined
      if (current === undefined) return false
      if (current.state !== 'running' || current.leaseOwner !== this.instanceId) return false
      const now = this.deps.now()
      await domain.table('scheduler_jobs').put(current.jobId, sanitizeJobRow({
        ...current,
        leaseUntil: now + this.deps.config.scheduler.leaseMs,
        updatedAt: now,
      }) as never)
      return true
    })
  }

  private async finishJob(job: SchedulerJobRecord, finish: JobFinish, startedAt: number, silent = false): Promise<PendingWake | undefined> {
    return await this.deps.queue.run(async () => {
      const domain = await this.deps.activity.openDomainForWrite()
      const current = domain.table('scheduler_jobs').get(job.jobId) as unknown as SchedulerJobRecord | undefined
      if (current === undefined) return undefined
      if (current.leaseOwner !== this.instanceId) return undefined
      if (current.state !== 'running' && current.state !== 'leased') return undefined
      const now = this.deps.now()
      const durationMs = Math.max(0, now - startedAt)
      if (finish.kind === 'done') {
        const next: SchedulerJobRecord = {
          ...current,
          state: 'done',
          leaseOwner: undefined,
          leaseUntil: undefined,
          lastError: undefined,
          updatedAt: now,
          rev: current.rev + 1,
        }
        await domain.table('scheduler_jobs').put(next.jobId, sanitizeJobRow(next) as never)
        if (!silent) await this.appendJobEvent(domain, next, 'worker/settled', `job ${next.jobId} done attempts=${next.attempts}`, 'none', now)
        await this.deps.activity.touchRevision(domain, {
          scope: 'worker',
          botId: next.botId,
          ...(next.activityId === undefined ? {} : { activityId: next.activityId }),
        })
        this.refreshQueueDepth(domain)
        this.metrics?.increment('scheduler_jobs_done')
        this.log('info', 'done', {
          botId: next.botId,
          ...(next.activityId === undefined ? {} : { activityId: next.activityId }),
          jobId: next.jobId,
          durationMs,
          attempts: next.attempts,
        })
        return undefined
      }
      if (finish.kind === 'requeue') {
        const delayMs = finish.immediate === true ? 0 : (finish.delayMs ?? retryBackoffMs(current.attempts, { rng: this.rng }))
        const next: SchedulerJobRecord = {
          ...current,
          state: 'queued',
          runAt: now + delayMs,
          lastError: finish.code,
          leaseOwner: undefined,
          leaseUntil: undefined,
          updatedAt: now,
          rev: current.rev + 1,
        }
        await domain.table('scheduler_jobs').put(next.jobId, sanitizeJobRow(next) as never)
        const event = silent ? undefined : await this.appendJobEvent(domain, next, 'worker/failed', `job ${next.jobId} failed code=${finish.code} retry in ${delayMs}ms`, 'none', now)
        if (event !== undefined) {
          await this.deps.activity.touchRevision(domain, {
            scope: 'worker',
            botId: next.botId,
            ...(next.activityId === undefined ? {} : { activityId: next.activityId }),
          })
        }
        this.refreshQueueDepth(domain)
        this.metrics?.increment('scheduler_jobs_retried')
        this.log('info', 'retried', {
          botId: next.botId,
          ...(next.activityId === undefined ? {} : { activityId: next.activityId }),
          jobId: next.jobId,
          code: finish.code,
          durationMs,
          attempts: next.attempts,
        })
        return undefined
      }
      const next: SchedulerJobRecord = {
        ...current,
        state: 'dead',
        lastError: finish.code,
        leaseOwner: undefined,
        leaseUntil: undefined,
        updatedAt: now,
        rev: current.rev + 1,
      }
      await domain.table('scheduler_jobs').put(next.jobId, sanitizeJobRow(next) as never)
      let event: ActivityEventRecord | undefined
      if (silent) {
        event = undefined
      } else if (finish.budget !== undefined) {
        const budget = finish.budget
        const summary = `budget exceeded job=${next.jobId} tokens=${budget.tokens}${budget.maxTokens === undefined ? '' : ` maxTokens=${budget.maxTokens}`} costMicros=${budget.costMicros}${budget.maxCostMicros === undefined ? '' : ` maxCostMicros=${budget.maxCostMicros}`}`
        event = await this.appendJobEvent(domain, next, 'activity/budget-exceeded', summary, 'owed', now)
      } else {
        event = await this.appendJobEvent(domain, next, 'worker/dead', `job ${next.jobId} dead code=${finish.code} attempts=${next.attempts}`, 'owed', now)
      }
      await this.deps.activity.touchRevision(domain, {
        scope: 'worker',
        botId: next.botId,
        ...(next.activityId === undefined ? {} : { activityId: next.activityId }),
      })
      this.refreshQueueDepth(domain)
      this.metrics?.increment('scheduler_jobs_dead', 1, { reason: safeCode(finish.code) })
      this.log('warn', 'dead', {
        botId: next.botId,
        ...(next.activityId === undefined ? {} : { activityId: next.activityId }),
        jobId: next.jobId,
        code: finish.code,
        durationMs,
        attempts: next.attempts,
      })
      return this.pendingWakeFor(domain, next, event)
    })
  }

  private async appendJobEvent(
    domain: DshBotsDomain,
    job: SchedulerJobRecord,
    kind: 'worker/started' | 'worker/settled' | 'worker/failed' | 'worker/dead' | 'activity/budget-exceeded',
    summary: string,
    mail: 'none' | 'owed',
    at: number,
  ): Promise<ActivityEventRecord | undefined> {
    if (job.activityId === undefined) return undefined
    const sidecar = domain.table('activity_sidecar').get(job.activityId) as unknown as ActivitySidecarRecord | undefined
    if (sidecar === undefined) return undefined
    return await this.deps.activity.appendEvent(domain, {
      activityId: job.activityId,
      botId: job.botId,
      at,
      kind,
      actor: { kind: 'system' },
      baseRev: sidecar.rev,
      rev: sidecar.rev,
      summary,
      mail,
    })
  }

  private pendingWakeFor(domain: DshBotsDomain, job: SchedulerJobRecord, event: ActivityEventRecord | undefined): PendingWake | undefined {
    if (job.activityId === undefined || event === undefined) return undefined
    const sidecar = domain.table('activity_sidecar').get(job.activityId) as unknown as ActivitySidecarRecord | undefined
    const idempotencyKey = `activity:${job.activityId}:event:${event.eventId}`
    return {
      input: {
        botId: job.botId,
        activityId: job.activityId,
        kind: 'wake',
        idempotencyKey,
        digestItem: wakeDigestItemFromEvent(event, sidecar, idempotencyKey),
        sourceEventId: event.eventId,
      },
    }
  }

  private async enqueueWake(pending: PendingWake): Promise<void> {
    if (this.deps.wake === undefined) return
    try {
      await this.deps.wake.enqueue(pending.input)
    } catch (error) {
      this.log('warn', 'wake-enqueue-failed', {
        botId: pending.input.botId,
        ...(pending.input.activityId === undefined ? {} : { activityId: pending.input.activityId }),
        code: safeCode(isRecord(error) ? error.code : undefined),
      })
    }
  }

  private async checkBudget(job: SchedulerJobRecord): Promise<BudgetState | undefined> {
    if (job.activityId === undefined) return undefined
    await this.deps.activity.ensureInitialized()
    return await this.deps.queue.run(async () => {
      const domain = await this.deps.activity.openDomainForWrite()
      return this.checkBudgetInDomain(domain, job)
    })
  }

  private checkBudgetInDomain(domain: DshBotsDomain, job: SchedulerJobRecord): BudgetState | undefined {
    if (job.activityId === undefined) return undefined
    const sidecar = domain.table('activity_sidecar').get(job.activityId) as unknown as ActivitySidecarRecord | undefined
    if (sidecar === undefined) return undefined
    const budget = sidecar.budget
    if (budget === undefined || (budget.maxTokens === undefined && budget.maxCostMicros === undefined)) return undefined
    let tokens = 0
    let costMicros = 0
    for (const [, row] of domain.table('activity_usage').entries()) {
      const usage = row as unknown as ActivityUsageRecord
      const matchesActivity = usage.activityId === job.activityId
      const matchesRun = job.workerRunId !== undefined && usage.workerRunId === job.workerRunId
      if (!matchesActivity && !matchesRun) continue
      tokens += (usage.input ?? 0) + (usage.output ?? 0) + (usage.reasoning ?? 0) + (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0)
      costMicros += usage.costMicros ?? 0
    }
    const tokenExceeded = budget.maxTokens !== undefined && tokens > budget.maxTokens
    const costExceeded = budget.maxCostMicros !== undefined && costMicros > budget.maxCostMicros
    const exceeded = tokenExceeded || costExceeded
    return {
      activityId: job.activityId,
      tokens,
      costMicros,
      ...(budget.maxTokens === undefined ? {} : { maxTokens: budget.maxTokens }),
      ...(budget.maxCostMicros === undefined ? {} : { maxCostMicros: budget.maxCostMicros }),
      exceeded,
      ...(exceeded ? { reason: tokenExceeded && costExceeded ? 'tokens+cost' : tokenExceeded ? 'tokens' : 'cost' } : {}),
    }
  }

  private refreshQueueDepth(domain: DshBotsDomain): void {
    let queued = 0
    for (const [, row] of domain.table('scheduler_jobs').entries()) {
      if (row.state === 'queued' || row.state === 'waiting') queued += 1
    }
    this.metrics?.set('scheduler_queue_depth', queued)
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
    const parts = [`dsh-bots scheduler ${event}`]
    for (const key of ['botId', 'activityId', 'jobId', 'code', 'durationMs']) {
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
      // Logging must not fail jobs.
    }
  }
}

function dependenciesDone(job: SchedulerJobRecord, jobs: ReadonlyMap<string, SchedulerJobRecord>): boolean {
  if (job.dependsOn === undefined || job.dependsOn.length === 0) return true
  for (const depId of job.dependsOn) {
    if (depId === job.jobId) return false
    const dep = jobs.get(depId)
    if (dep === undefined || dep.state !== 'done') return false
  }
  return true
}
