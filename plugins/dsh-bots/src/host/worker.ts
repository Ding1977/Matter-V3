/**
 * WorkerRun lifecycle service: durable `worker_runs` rows, scheduler
 * `worker_start`/`worker_retry` handlers, adapter orchestration with managed
 * worktrees, budget enforcement from WorkerSpec caps plus the DSH usage
 * projection, failure classification/retry/dead-letter, idempotent settlement
 * with outbox wake + Matter Timeline report projection, and restart
 * reconciliation via `adapter.attach/status`.
 *
 * R3 removed the retired Activity sidecar/event/usage coupling: runs carry an
 * optional Matter `issueId` and settle by writing `worker_runs`, enqueueing a
 * `worker-settled` outbox digest, and firing the TaskProjection report write
 * without blocking settlement.
 */
import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import type { Context } from '@deepseek-ai/cordis'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import type { Config } from './config.ts'
import type { DshBotsDomain } from './domain.ts'
import {
  ExecHostFailure,
  createRemoteWorkspacePlaceholder,
  execHostFailureToWorkerInfo,
  mapExecHostFailure,
  requireRemoteSessionServices,
  resolveBotHost,
  type SshResolvedHost,
} from './exec-host.ts'
import { LOCAL_HOST_ID, normalizeHostId } from '../shared/host-identity.ts'
import { getHostService } from './home-session.ts'
import type { BotRecord } from './registry.ts'
import type { BotsLogger, BotsMetrics } from './metrics.ts'
import { SerialQueue } from './queue.ts'
import { SchedulerJobError, type BudgetState, type BotScheduler, type SchedulerJobContext, type SchedulerJobRecord } from './scheduler.ts'
import type { BotWake } from './wake.ts'
import { WorktreeError, type WorktreeManager, type WorktreeInfo } from './worktree.ts'
import {
  formatWorkerLog,
  isTerminalWorkerState,
  normalizeWorkerResult,
  toWorkerErrorInfo,
  WORKER_ACCEPTANCE_MAX_BYTES,
  WORKER_ADAPTER_KINDS,
  WORKER_ERROR_CODES,
  WORKER_GOAL_MAX_BYTES,
  WORKER_INSTRUCTIONS_MAX_BYTES,
  WORKER_SUMMARY_MAX_BYTES,
  normalizeEvidence,
  type WorkerAdapter,
  type WorkerAdapterKind,
  type WorkerBudgets,
  type WorkerErrorInfo,
  type WorkerEvidence,
  type WorkerHandle,
  type WorkerLink,
  type WorkerModelSpec,
  type WorkerPermissionSnapshot,
  type WorkerResult,
  type WorkerSpec,
  type WorkerState,
  type WorkerStatus,
  type WorkerWorktreeSpec,
} from './worker-types.ts'
import type { DshBotsUsageCollector } from './usage.ts'
import type { BotsStore } from './store.ts'
import { botOwnsIssue, type TaskProjection } from './task-projection.ts'
import { truncateSummaryBytes } from './text.ts'

/** Stable worker-run service error carrying a Remote/tool error code. */
export class WorkerRunError extends Error {
  /**
   * @param code - stable error code (e.g. `agent_unavailable`, `bots/forbidden`).
   * @param message - bounded diagnostic.
   * @param details - structured detail safe for logs.
   */
  constructor(readonly code: string, message: string, readonly details?: Record<string, unknown>) {
    super(message)
    this.name = 'WorkerRunError'
  }
}

/** Persisted worker run row. */
export interface WorkerRunRecord {
  readonly workerRunId: string
  /** Matter issue this run executes, when bound; replaces the retired Activity id. */
  readonly issueId?: string
  readonly botId: string
  readonly hostId: string
  readonly adapter: WorkerAdapterKind
  readonly state: WorkerState
  /** §2.2 `status` mirror of `state`; kept on the row for projection consumers. */
  readonly status?: WorkerState
  readonly attempt: number
  readonly maxAttempts: number
  readonly spec: WorkerSpec
  readonly handle?: WorkerHandle
  readonly result?: WorkerResult
  readonly error?: WorkerErrorInfo
  readonly permissionSnapshot?: WorkerPermissionSnapshot
  readonly leaseOwner?: string
  readonly leaseUntil?: number
  readonly heartbeatAt?: number
  readonly createdAt: number
  readonly startedAt?: number
  readonly finishedAt?: number
  readonly rev: number
  readonly updatedAt: number
  readonly sessionId?: string
  readonly worktree?: string
  /** Which worktree path produced the worker cwd (`dsh-worktrees` native or `worktree-adapter` gap). */
  readonly worktreeAdapter?: 'dsh-worktrees' | 'worktree-adapter'
  readonly worktreeId?: string
  /** Bounded terminal summary (≤ WORKER_SUMMARY_MAX_BYTES) mirrored from `result.summary`. */
  readonly summary?: string
  /** First PR link reported by the terminal result. */
  readonly prUrl?: string
  readonly jobId?: string
  readonly requestId?: string
  readonly replayCount?: number
}

/** Input accepted by the tool/Host `startRun` service method. */
export interface StartWorkerRunInput {
  readonly botId: string
  /** Matter issue this run executes; omit to use the Bot's bound issue when any. */
  readonly issueId?: string
  readonly goal: string
  readonly instructions?: string
  readonly acceptance?: string
  readonly adapter?: WorkerAdapterKind
  readonly repo?: string
  readonly worktree?: WorkerWorktreeSpec
  readonly model?: WorkerModelSpec
  readonly permissionMode?: string
  readonly budgets?: WorkerBudgets
  readonly requestId?: string
}

/** Dependencies injected into the worker run service. */
export interface WorkerRunsDeps {
  readonly ctx: Context
  readonly ready: Promise<DshBotsDomain>
  readonly now: () => number
  readonly config: Config
  readonly queue: SerialQueue
  readonly store: BotsStore
  readonly wake: BotWake
  readonly scheduler: BotScheduler
  /** Timeline report projection; failures never block settlement. */
  readonly projection?: Pick<TaskProjection, 'observeWorkerTerminal'>
  readonly metrics?: BotsMetrics
  readonly logger?: BotsLogger
  readonly worktree?: WorktreeManager
  readonly adapters: ReadonlyMap<WorkerAdapterKind, WorkerAdapter>
  readonly usage?: Pick<DshBotsUsageCollector, 'peek' | 'whenCaptured'>
  /** Usage projection cache used for WorkerSpec budget checks. */
  readonly usageProjection?: Pick<DshBotsUsageCollector, 'peek'>
  readonly graceMs?: number
}

interface ActiveWorker {
  readonly workerRunId: string
  readonly adapter: WorkerAdapter
  handle: WorkerHandle
  stopRequested: boolean
  stopReason?: string
  stopKind?: 'user' | 'timeout' | 'budget' | 'aborted'
}

const PERMISSION_PRESETS_SERVICE = 'permissionPresets'

interface PermissionPresetsLike {
  resolve?(name: string): { readonly sandbox?: string; readonly approval?: string }
  set?(session: unknown, name: string): unknown
  setPreset?(request: { readonly sessionId: string; readonly preset: string }): unknown
  current?(session: unknown): string
  readonly defaultPreset?: string
}

const SANDBOX_RANK: Record<string, number> = {
  'read-only': 0,
  'workspace-write': 1,
  'danger-full-access': 2,
}

const APPROVAL_RANK: Record<string, number> = {
  ask: 0,
  never: 1,
}

const WORKER_JOB_KINDS = ['worker_start', 'worker_retry'] as const

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function byteLength(text: string): number {
  return Buffer.byteLength(text, 'utf8')
}

function optionalBoundedString(value: unknown, field: string, maxBytes: number): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string') {
    throw new WorkerRunError('bots/invalid', `invalid ${field}: invalid`, { field, reason: 'invalid' })
  }
  if (byteLength(value) > maxBytes) {
    throw new WorkerRunError('bots/invalid', `invalid ${field}: too-large`, { field, reason: 'too-large' })
  }
  return value
}

function parseNonNegativeInt(value: unknown, field: string): number | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new WorkerRunError('bots/invalid', `invalid ${field}: invalid`, { field, reason: 'invalid' })
  }
  return value
}

function isWider(requested: { readonly sandbox?: string; readonly approval?: string }, baseline: { readonly sandbox?: string; readonly approval?: string }): boolean {
  const reqSandbox = requested.sandbox === undefined ? 0 : SANDBOX_RANK[requested.sandbox] ?? 0
  const baseSandbox = baseline.sandbox === undefined ? 0 : SANDBOX_RANK[baseline.sandbox] ?? 0
  const reqApproval = requested.approval === undefined ? 0 : APPROVAL_RANK[requested.approval] ?? 0
  const baseApproval = baseline.approval === undefined ? 0 : APPROVAL_RANK[baseline.approval] ?? 0
  return reqSandbox > baseSandbox || reqApproval > baseApproval
}

function budgetSummary(budget: BudgetState): string {
  return `budget exceeded tokens=${budget.tokens}${budget.maxTokens === undefined ? '' : ` maxTokens=${budget.maxTokens}`} costMicros=${budget.costMicros}${budget.maxCostMicros === undefined ? '' : ` maxCostMicros=${budget.maxCostMicros}`}`
}

/** Durable WorkerRun service and scheduler runner. */
export class WorkerRuns {
  private readonly active = new Map<string, ActiveWorker>()
  private readonly adapters = new Map<WorkerAdapterKind, WorkerAdapter>()
  private readonly logger?: BotsLogger
  private readonly cleanupHandlers: Array<() => void> = []
  private reconciling: Promise<void> | undefined
  private disposed = false

  /**
   * @param deps - domain, clock, config, shared queue, Bots store/wake/scheduler, projection, adapters, worktree.
   */
  constructor(private readonly deps: WorkerRunsDeps) {
    for (const [kind, adapter] of deps.adapters.entries()) this.adapters.set(kind, adapter)
    this.logger = deps.logger ?? (deps.ctx as unknown as { readonly logger?: BotsLogger }).logger
    const handler = async (job: SchedulerJobRecord, context: SchedulerJobContext): Promise<void> => {
      await this.executeJob(job, context)
    }
    for (const kind of WORKER_JOB_KINDS) {
      this.cleanupHandlers.push(deps.scheduler.registerHandler(kind, handler, { silent: true }))
    }
    const effect = (deps.ctx as unknown as { readonly effect?: (cb: () => () => void, label?: string) => unknown }).effect
    if (typeof effect === 'function') {
      effect.call(deps.ctx, () => () => {
        this.dispose()
      }, 'dsh-bots: worker runs')
    }
  }

  /** Stop handlers from accepting new work and request stop on active adapters. */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    for (const active of this.active.values()) {
      active.stopRequested = true
      active.stopKind = 'aborted'
      active.stopReason = 'disposed'
      try {
        void Promise.resolve(active.adapter.stop?.(active.handle, 'disposed')).catch(() => undefined)
      } catch {
        // Best-effort stop while unloading.
      }
    }
    for (const off of this.cleanupHandlers) {
      try {
        off()
      } catch {
        // Disposal continues.
      }
    }
    this.cleanupHandlers.length = 0
  }

  /** Register or replace one adapter implementation; returns a disposer restoring the previous one. */
  registerAdapter(adapter: WorkerAdapter): () => void {
    const previous = this.adapters.get(adapter.kind)
    this.adapters.set(adapter.kind, adapter)
    return () => {
      if (previous === undefined) this.adapters.delete(adapter.kind)
      else this.adapters.set(adapter.kind, previous)
    }
  }

  /** Detect availability of every registered adapter (diagnostics and isolated verification). */
  async detectAdapters(): Promise<Record<string, { readonly available: boolean; readonly command?: string; readonly version?: string; readonly detail?: string }>> {
    const out: Record<string, { readonly available: boolean; readonly command?: string; readonly version?: string; readonly detail?: string }> = {}
    for (const kind of WORKER_ADAPTER_KINDS) {
      const adapter = this.adapters.get(kind)
      if (adapter === undefined) {
        out[kind] = { available: false, detail: 'adapter-not-implemented' }
        continue
      }
      try {
        out[kind] = await adapter.detect()
      } catch (error) {
        out[kind] = { available: false, detail: error instanceof Error ? error.name : 'detect-failed' }
      }
    }
    return out
  }

  /** Resolve a worker run attribution for a live worker session (usage collector hook). */
  async resolveWorkerSession(sessionId: string): Promise<{ readonly botId: string; readonly issueId?: string; readonly workerRunId: string } | undefined> {
    if (typeof sessionId !== 'string' || sessionId.length === 0) return undefined
    try {
      const domain = await this.deps.ready
      let fallback: WorkerRunRecord | undefined
      for (const [, row] of domain.table('worker_runs').entries()) {
        const run = row as unknown as WorkerRunRecord
        const matches = run.sessionId === sessionId || run.handle?.sessionId === sessionId
        if (!matches) continue
        if (!isTerminalWorkerState(run.state)) {
          return { botId: run.botId, ...(run.issueId === undefined ? {} : { issueId: run.issueId }), workerRunId: run.workerRunId }
        }
        fallback = run
      }
      return fallback === undefined ? undefined : { botId: fallback.botId, ...(fallback.issueId === undefined ? {} : { issueId: fallback.issueId }), workerRunId: fallback.workerRunId }
    } catch {
      return undefined
    }
  }

  /** Read one worker run by id. */
  async getRun(workerRunId: string): Promise<WorkerRunRecord | undefined> {
    if (typeof workerRunId !== 'string' || workerRunId.length === 0 || workerRunId.length > 200) {
      throw new WorkerRunError('bots/invalid', 'invalid workerRunId: invalid', { field: 'workerRunId', reason: 'invalid' })
    }
    await this.deps.store.ensureInitialized()
    const domain = await this.deps.ready
    return domain.table('worker_runs').get(workerRunId) as unknown as WorkerRunRecord | undefined
  }

  /** List worker runs sorted newest first. */
  async listRuns(filter?: {
    readonly botId?: string
    readonly issueId?: string
    readonly state?: WorkerState
    readonly adapter?: WorkerAdapterKind
  }): Promise<WorkerRunRecord[]> {
    await this.deps.store.ensureInitialized()
    const domain = await this.deps.ready
    const rows: WorkerRunRecord[] = []
    for (const [, row] of domain.table('worker_runs').entries()) {
      const run = row as unknown as WorkerRunRecord
      if (filter?.botId !== undefined && run.botId !== filter.botId) continue
      if (filter?.issueId !== undefined && run.issueId !== filter.issueId) continue
      if (filter?.state !== undefined && run.state !== filter.state) continue
      if (filter?.adapter !== undefined && run.adapter !== filter.adapter) continue
      rows.push(run)
    }
    rows.sort((left, right) => right.createdAt - left.createdAt || left.workerRunId.localeCompare(right.workerRunId))
    return rows
  }

  /** Read one worker run enforcing Bot ownership. */
  async requireOwnedRun(workerRunId: string, botId: string): Promise<WorkerRunRecord> {
    const run = await this.getRun(workerRunId)
    if (run === undefined) {
      throw new WorkerRunError('bots/not-found', `worker run "${workerRunId}" does not exist`, { workerRunId })
    }
    if (run.botId !== botId) {
      throw new WorkerRunError('bots/forbidden', 'worker run belongs to another Bot', { reason: 'worker-owned-by-other-bot' })
    }
    return run
  }

  /**
   * Create a queued WorkerRun for one owned Matter issue (or the Bot's bound
   * issue) and enqueue its `worker_start` scheduler job. Adapter availability
   * is checked eagerly so callers get `agent_unavailable` without creating a run.
   */
  async startRun(input: StartWorkerRunInput): Promise<WorkerRunRecord> {
    if (!isRecord(input)) throw new WorkerRunError('bots/invalid', 'invalid worker input: must-be-object', { field: 'input', reason: 'must-be-object' })
    const botId = input.botId
    if (typeof botId !== 'string' || botId.length === 0 || botId.length > 200) {
      throw new WorkerRunError('bots/invalid', 'invalid botId: invalid', { field: 'botId', reason: 'invalid' })
    }
    const goal = typeof input.goal === 'string' ? input.goal.trim() : ''
    if (goal.length === 0) throw new WorkerRunError('bots/invalid', 'invalid goal: required', { field: 'goal', reason: 'required' })
    if (byteLength(goal) > WORKER_GOAL_MAX_BYTES) {
      throw new WorkerRunError('bots/invalid', 'invalid goal: too-large', { field: 'goal', reason: 'too-large' })
    }
    const instructions = optionalBoundedString(input.instructions, 'instructions', WORKER_INSTRUCTIONS_MAX_BYTES)
    const acceptance = optionalBoundedString(input.acceptance, 'acceptance', WORKER_ACCEPTANCE_MAX_BYTES)
    const repo = optionalBoundedString(input.repo, 'repo', 1024)
    if (repo !== undefined && repo.trim().length === 0) {
      throw new WorkerRunError('bots/invalid', 'invalid repo: invalid', { field: 'repo', reason: 'invalid' })
    }
    const adapterKind = this.normalizeAdapter(input.adapter)
    const model = this.normalizeModel(input.model)
    const worktree = this.normalizeWorktree(input.worktree)
    const budgets = this.normalizeBudgets(input.budgets)
    const permissionMode = optionalBoundedString(input.permissionMode, 'permissionMode', 100)
    await this.deps.store.ensureInitialized()
    const bot = await this.loadBot(botId)
    if (bot === undefined || bot.archivedAt !== undefined) {
      throw new WorkerRunError('bots/not-found', `bot "${botId}" does not exist`, { botId })
    }
    const hostId = normalizeHostId(bot.hostId)
    if (hostId !== LOCAL_HOST_ID) {
      try {
        resolveBotHost(this.deps.ctx, this.deps.config, hostId)
      } catch (error) {
        const mapped = mapExecHostFailure(error)
        if (mapped !== undefined) throw this.execHostRunError(mapped)
        throw error
      }
      if (adapterKind !== 'dsh-session') {
        throw new WorkerRunError(
          WORKER_ERROR_CODES.execHostUnsupported,
          `worker adapter "${adapterKind}" does not support execution host "${hostId}"`,
          { adapter: adapterKind, hostId, reason: 'adapter-host-unsupported' },
        )
      }
      try {
        requireRemoteSessionServices(this.deps.ctx)
      } catch (error) {
        const mapped = mapExecHostFailure(error)
        if (mapped !== undefined) throw this.execHostRunError(mapped)
        throw error
      }
    }
    const domain = await this.deps.ready
    let issueId = typeof input.issueId === 'string' && input.issueId.length > 0 ? input.issueId : undefined
    if (issueId === undefined) {
      // Use the Bot's most recently bound Matter issue from bot_links/worker_runs.
      const bound = boundIssueOf(domain, botId)
      if (bound === undefined) {
        throw new WorkerRunError('bots/not-found', 'no Matter issue is bound to this Bot', { botId })
      }
      issueId = bound
    }
    if (!botOwnsIssue(domain, botId, issueId)) {
      throw new WorkerRunError('bots/forbidden', 'issue is not bound to this Bot', { reason: 'issue-not-bound', issueId })
    }
    const adapter = this.adapters.get(adapterKind)
    if (adapter === undefined) {
      throw new WorkerRunError(
        WORKER_ERROR_CODES.agentUnavailable,
        `worker adapter "${adapterKind}" is not implemented in this build`,
        { adapter: adapterKind, reason: 'adapter-not-implemented' },
      )
    }
    let detected
    try {
      detected = await adapter.detect()
    } catch (error) {
      detected = { available: false, detail: error instanceof Error ? error.name : 'detect-failed' }
    }
    if (!detected.available) {
      throw new WorkerRunError(
        WORKER_ERROR_CODES.agentUnavailable,
        `worker adapter "${adapterKind}" is unavailable${detected.detail === undefined ? '' : `: ${detected.detail}`}`,
        { adapter: adapterKind, ...(detected.detail === undefined ? {} : { detail: detected.detail }) },
      )
    }
    const spec: WorkerSpec = {
      issueId,
      goal,
      ...(instructions === undefined ? {} : { instructions }),
      ...(acceptance === undefined ? {} : { acceptance }),
      ...(repo === undefined ? {} : { repo }),
      ...(worktree === undefined ? {} : { worktree }),
      adapter: adapterKind,
      ...(model === undefined ? {} : { model }),
      ...(permissionMode === undefined ? {} : { permissionMode }),
      ...(budgets === undefined ? {} : { budgets }),
    }
    const now = this.deps.now()
    const workerRunId = `wr_${randomUUID()}`
    const maxAttempts = Math.max(1, this.deps.config.scheduler.maxAttempts)
    let run: WorkerRunRecord | undefined
    await this.deps.queue.run(async () => {
      const domain = await this.deps.store.openDomainForWrite()
      run = {
        workerRunId,
        issueId,
        botId,
        hostId,
        adapter: adapterKind,
        state: 'queued',
        status: 'queued',
        attempt: 0,
        maxAttempts,
        spec,
        createdAt: now,
        updatedAt: now,
        rev: 1,
        ...(typeof input.requestId === 'string' ? { requestId: input.requestId } : {}),
      }
      await domain.table('worker_runs').put(workerRunId, run as never)
      await this.deps.store.touchRevision(domain, { scope: 'worker', botId, issueId, workerRunId })
    })
    const created = run as unknown as WorkerRunRecord
    try {
      const submitted = await this.deps.scheduler.submitJob({
        kind: 'worker_start',
        botId,
        ...(created.issueId === undefined ? {} : { issueId: created.issueId }),
        workerRunId: created.workerRunId,
        idempotencyKey: `worker:${created.workerRunId}:start`,
        maxAttempts,
        payload: { workerRunId: created.workerRunId },
      })
      await this.deps.queue.run(async () => {
        const domain = await this.deps.store.openDomainForWrite()
        const current = domain.table('worker_runs').get(created.workerRunId) as unknown as WorkerRunRecord | undefined
        if (current === undefined) return
        await domain.table('worker_runs').put(created.workerRunId, { ...current, jobId: submitted.job.jobId, updatedAt: this.deps.now(), rev: current.rev + 1 } as never)
      })
    } catch (error) {
      this.log('warn', 'enqueue-failed', {
        botId,
        ...(created.issueId === undefined ? {} : { issueId: created.issueId }),
        workerRunId: created.workerRunId,
        code: isRecord(error) && typeof error.code === 'string' ? error.code : 'unknown',
      })
    }
    const refreshed = await this.getRun(created.workerRunId)
    return refreshed ?? created
  }

  /** Request cancellation of a worker run; active adapters receive `stop`. */
  async stopRun(botId: string, workerRunId: string, reason?: string): Promise<WorkerRunRecord> {
    const run = await this.requireOwnedRun(workerRunId, botId)
    if (isTerminalWorkerState(run.state)) return run
    const safeReason = truncateSummaryBytes(reason?.trim() || 'stopped by Bot', 200)
    const active = this.active.get(workerRunId)
    if (active !== undefined) {
      active.stopRequested = true
      active.stopReason = safeReason
      active.stopKind = 'user'
      try {
        await active.adapter.stop?.(active.handle, safeReason)
      } catch (error) {
        this.log('warn', 'stop-failed', {
          botId,
          ...(run.issueId === undefined ? {} : { issueId: run.issueId }),
          workerRunId,
          code: isRecord(error) && typeof error.code === 'string' ? error.code : 'unknown',
        })
      }
      // If the adapter stop resolves but no wait is active, settle canceled directly.
      if (!this.active.has(workerRunId) || active.handle.sessionId === undefined) {
        await this.settleCanceled(run, safeReason)
      }
      return (await this.getRun(workerRunId)) ?? run
    }
    // Non-active (queued) or persisted run: settle directly and cancel scheduler jobs.
    if (run.handle !== undefined) {
      const adapter = this.adapters.get(run.adapter)
      try {
        await adapter?.stop?.(run.handle, safeReason)
      } catch {
        // Best-effort stop for a persisted handle.
      }
    }
    await this.settleCanceled(run, safeReason)
    await this.deps.scheduler.settleWorkerJobs(workerRunId, 'canceled', 'worker-canceled')
    return (await this.getRun(workerRunId)) ?? run
  }

  /** Deliver a steering message to an active worker session. */
  async sendRun(botId: string, workerRunId: string, text: string): Promise<{ readonly workerRunId: string; readonly accepted: true }> {
    const run = await this.requireOwnedRun(workerRunId, botId)
    if (typeof text !== 'string' || text.trim().length === 0 || byteLength(text) > 8192) {
      throw new WorkerRunError('bots/invalid', 'invalid text: required or too-large', { field: 'text', reason: 'invalid' })
    }
    if (run.state !== 'running' && run.state !== 'waiting') {
      throw new WorkerRunError('bots/locked', 'worker run is not active', { reason: `worker-state-${run.state}` })
    }
    const adapter = this.adapters.get(run.adapter)
    if (adapter === undefined) {
      throw new WorkerRunError(WORKER_ERROR_CODES.agentUnavailable, `worker adapter "${run.adapter}" is unavailable`, { adapter: run.adapter })
    }
    if (typeof adapter.send !== 'function') {
      throw new WorkerRunError('bots/locked', 'worker adapter does not support follow-up messages', { reason: 'send-unsupported' })
    }
    const active = this.active.get(workerRunId)
    const handle = active?.handle ?? run.handle
    if (handle === undefined) {
      throw new WorkerRunError('bots/locked', 'worker run has no live handle', { reason: 'handle-missing' })
    }
    try {
      await adapter.send(handle, { kind: 'steer', text })
    } catch (error) {
      if (error instanceof RemoteError) throw error
      const info = toWorkerErrorInfo(error)
      if (info.code === 'send_unsupported' || info.code === 'worker_not_active') {
        throw new WorkerRunError('bots/locked', info.message, {
          reason: info.code === 'send_unsupported' ? 'send-unsupported' : 'send-inactive',
          workerRunId,
        })
      }
      throw new WorkerRunError(info.code, info.message, { workerRunId })
    }
    return { workerRunId, accepted: true }
  }

  /** Replay a terminal worker run by resetting attempts and submitting `worker_retry`. */
  async retryRun(workerRunId: string): Promise<WorkerRunRecord> {
    const run = await this.getRun(workerRunId)
    if (run === undefined) throw new WorkerRunError('bots/not-found', `worker run "${workerRunId}" does not exist`, { workerRunId })
    if (!isTerminalWorkerState(run.state)) {
      throw new WorkerRunError('bots/locked', 'worker run is not terminal', { reason: `worker-state-${run.state}` })
    }
    const now = this.deps.now()
    const maxAttempts = Math.max(1, this.deps.config.scheduler.maxAttempts)
    await this.deps.queue.run(async () => {
      const domain = await this.deps.store.openDomainForWrite()
      const current = domain.table('worker_runs').get(workerRunId) as unknown as WorkerRunRecord | undefined
      if (current === undefined) throw new WorkerRunError('bots/not-found', `worker run "${workerRunId}" does not exist`, { workerRunId })
      const next: WorkerRunRecord = {
        ...current,
        state: 'queued',
        status: 'queued',
        attempt: 0,
        maxAttempts,
        error: undefined,
        result: undefined,
        finishedAt: undefined,
        handle: undefined,
        sessionId: undefined,
        leaseOwner: undefined,
        leaseUntil: undefined,
        replayCount: (current.replayCount ?? 0) + 1,
        updatedAt: now,
        rev: current.rev + 1,
      }
      await domain.table('worker_runs').put(workerRunId, next as never)
      await this.deps.store.touchRevision(domain, { scope: 'worker', botId: next.botId, ...(next.issueId === undefined ? {} : { issueId: next.issueId }), workerRunId: next.workerRunId })
    })
    const submitted = await this.deps.scheduler.submitJob({
      kind: 'worker_retry',
      botId: run.botId,
      ...(run.issueId === undefined ? {} : { issueId: run.issueId }),
      workerRunId,
      idempotencyKey: `worker:${workerRunId}:retry:${(run.replayCount ?? 0) + 1}`,
      maxAttempts,
      payload: { workerRunId },
    })
    await this.deps.queue.run(async () => {
      const domain = await this.deps.store.openDomainForWrite()
      const current = domain.table('worker_runs').get(workerRunId) as unknown as WorkerRunRecord | undefined
      if (current === undefined) return
      await domain.table('worker_runs').put(workerRunId, { ...current, jobId: submitted.job.jobId, updatedAt: this.deps.now(), rev: current.rev + 1 } as never)
    })
    return (await this.getRun(workerRunId)) as WorkerRunRecord
  }

  /**
   * Reconcile non-terminal worker runs after a Host restart: attach by
   * session id / pid, settle terminal runs, and requeue interrupted ones.
   */
  async reconcile(): Promise<void> {
    if (this.reconciling !== undefined) return await this.reconciling
    this.reconciling = (async () => {
      await this.deps.store.ensureInitialized()
      const domain = await this.deps.ready
      const runs = [...domain.table('worker_runs').entries()]
        .map(([, row]) => row as unknown as WorkerRunRecord)
        .filter(run => !isTerminalWorkerState(run.state))
      for (const run of runs) {
        try {
          await this.reconcileRun(run)
        } catch (error) {
          this.log('warn', 'reconcile-failed', {
            botId: run.botId,
            ...(run.issueId === undefined ? {} : { issueId: run.issueId }),
            workerRunId: run.workerRunId,
            code: isRecord(error) && typeof error.code === 'string' ? error.code : 'unknown',
          })
        }
      }
    })()
    try {
      await this.reconciling
    } finally {
      this.reconciling = undefined
    }
  }

  private async reconcileRun(run: WorkerRunRecord): Promise<void> {
    if (run.state === 'queued') {
      const jobs = await this.deps.scheduler.listJobs({ kind: 'worker_start' })
      const retryJobs = await this.deps.scheduler.listJobs({ kind: 'worker_retry' })
      const active = [...jobs, ...retryJobs].some(job =>
        job.workerRunId === run.workerRunId && (job.state === 'queued' || job.state === 'leased' || job.state === 'running' || job.state === 'waiting'))
      if (!active) await this.requeueRun(run, 'worker-missing-job')
      return
    }
    const adapter = this.adapters.get(run.adapter)
    const handle = run.handle
    if (adapter === undefined || handle === undefined) {
      await this.reconcileFailed(run, {
        code: WORKER_ERROR_CODES.interrupted,
        message: 'worker handle is missing after restart',
        retryable: true,
      })
      return
    }
    let attached: WorkerHandle | undefined
    try {
      attached = adapter.attach === undefined
        ? handle
        : await adapter.attach({
          ...(handle.sessionId === undefined ? {} : { sessionId: handle.sessionId }),
          workerId: handle.externalId,
          ...(handle.handoffId === undefined ? {} : { handoffId: handle.handoffId }),
          ...(handle.dispatchId === undefined ? {} : { dispatchId: handle.dispatchId }),
        })
    } catch {
      attached = undefined
    }
    if (attached === undefined) {
      await this.reconcileFailed(run, {
        code: 'worker_session_lost',
        message: 'worker session or process could not be attached after restart',
        retryable: true,
      })
      return
    }
    const merged: WorkerHandle = { ...handle, ...attached }
    let status: WorkerStatus | undefined
    try {
      status = await adapter.status(merged)
    } catch {
      status = undefined
    }
    if (status === undefined) {
      await this.reconcileFailed(run, {
        code: 'worker_status_unavailable',
        message: 'worker status could not be read after restart',
        retryable: true,
      })
      return
    }
    if (status.state === 'succeeded') {
      const result = normalizeWorkerResult(status.result ?? { status: 'succeeded', summary: 'worker completed before restart' })
      await this.settleTerminal(run, {
        state: 'succeeded',
        result: { ...result, status: 'succeeded' },
        eventKind: 'worker/settled',
        wakeKind: 'worker-settled',
        requiredAction: 'Review the settled worker result in Matter ISS/Timeline and update the issue or Timeline report.',
      })
      await this.deps.scheduler.settleWorkerJobs(run.workerRunId, 'done')
      return
    }
    if (status.state === 'canceled') {
      await this.settleTerminal(run, {
        state: 'canceled',
        error: { code: WORKER_ERROR_CODES.canceled, message: 'worker canceled', retryable: false },
        eventKind: 'worker/failed',
        wakeKind: 'worker-settled',
        requiredAction: 'Inspect the canceled worker in Matter ISS/Timeline and decide the next step.',
      })
      await this.deps.scheduler.settleWorkerJobs(run.workerRunId, 'canceled', 'worker-canceled')
      return
    }
    if (status.state === 'failed' || status.state === 'dead') {
      const info = status.error ?? { code: 'worker_failed', message: 'worker failed after restart', retryable: false }
      if (status.state === 'dead') {
        await this.settleTerminal(run, {
          state: 'dead',
          error: { ...info, retryable: false, message: truncateSummaryBytes(info.message, 512) },
          eventKind: 'worker/dead',
          wakeKind: 'worker-settled',
          requiredAction: 'Inspect the dead-lettered worker result in Matter ISS/Timeline and decide the next step.',
        })
        await this.deps.scheduler.settleWorkerJobs(run.workerRunId, 'dead', info.code)
        return
      }
      await this.reconcileFailed(run, info)
      return
    }
    // Still running/waiting after a Host restart: no live driver is attached here,
    // so treat as interrupted and retry within the attempt budget.
    await this.reconcileFailed(run, {
      code: WORKER_ERROR_CODES.interrupted,
      message: 'worker was interrupted by a Host restart',
      retryable: true,
    })
  }

  private async reconcileFailed(run: WorkerRunRecord, info: WorkerErrorInfo): Promise<void> {
    if (info.retryable && run.attempt < run.maxAttempts) {
      await this.requeueRun(run, info.code)
      return
    }
    const dead = info.retryable
    await this.settleTerminal(run, {
      state: dead ? 'dead' : 'failed',
      error: { ...info, message: truncateSummaryBytes(info.message, 512) },
      eventKind: dead ? 'worker/dead' : 'worker/failed',
      wakeKind: 'worker-settled',
      requiredAction: 'Inspect the failed worker result in Matter ISS/Timeline and decide the next step.',
    })
    await this.deps.scheduler.settleWorkerJobs(run.workerRunId, 'dead', info.code)
  }

  private async requeueRun(run: WorkerRunRecord, code: string): Promise<void> {
    const now = this.deps.now()
    await this.deps.queue.run(async () => {
      const domain = await this.deps.store.openDomainForWrite()
      const current = domain.table('worker_runs').get(run.workerRunId) as unknown as WorkerRunRecord | undefined
      if (current === undefined || isTerminalWorkerState(current.state)) return
      const next: WorkerRunRecord = {
        ...current,
        state: 'queued',
        status: 'queued',
        error: { code, message: 'requeued after interruption', retryable: true },
        leaseOwner: undefined,
        leaseUntil: undefined,
        updatedAt: now,
        rev: current.rev + 1,
      }
      await domain.table('worker_runs').put(run.workerRunId, next as never)
      await this.deps.store.touchRevision(domain, { scope: 'worker', botId: next.botId, ...(next.issueId === undefined ? {} : { issueId: next.issueId }), workerRunId: next.workerRunId })
    })
    if (run.attempt >= run.maxAttempts) return
    const remaining = Math.max(1, run.maxAttempts - run.attempt)
    await this.deps.scheduler.submitJob({
      kind: 'worker_retry',
      botId: run.botId,
      ...(run.issueId === undefined ? {} : { issueId: run.issueId }),
      workerRunId: run.workerRunId,
      idempotencyKey: `worker:${run.workerRunId}:reconcile:${run.attempt}:${run.rev}`,
      maxAttempts: remaining,
      payload: { workerRunId: run.workerRunId },
    })
  }

  /** Archive hook: cancel queued worker runs of an archived Bot inside the domain write chain. */
  async handleBotArchivedInDomain(domain: DshBotsDomain, botId: string, now: number): Promise<number> {
    let changed = 0
    for (const [, row] of domain.table('worker_runs').entries()) {
      const run = row as unknown as WorkerRunRecord
      if (run.botId !== botId) continue
      if (run.state !== 'queued' && run.state !== 'waiting') continue
      const next: WorkerRunRecord = {
        ...run,
        state: 'canceled',
        status: 'canceled',
        error: { code: 'bot-archived', message: 'bot archived', retryable: false },
        finishedAt: now,
        updatedAt: now,
        rev: run.rev + 1,
      }
      await domain.table('worker_runs').put(run.workerRunId, next as never)
      changed += 1
    }
    return changed
  }

  private async executeJob(job: SchedulerJobRecord, context: SchedulerJobContext): Promise<void> {
    const workerRunId = this.extractWorkerRunId(job)
    if (workerRunId === undefined) return
    const initial = await this.getRun(workerRunId)
    if (initial === undefined || isTerminalWorkerState(initial.state)) return
    if (this.disposed) return
    const bot = await this.loadBot(initial.botId)
    if (bot === undefined || bot.archivedAt !== undefined) {
      await this.settleTerminal(initial, {
        state: 'canceled',
        error: { code: 'bot-archived', message: 'bot archived', retryable: false },
        eventKind: 'worker/failed',
        wakeKind: 'worker-settled',
        requiredAction: 'The Bot was archived; no further worker action is needed.',
      })
      await this.deps.scheduler.settleWorkerJobs(workerRunId, 'canceled', 'bot-archived')
      return
    }
    void this.deps.now()
    const attempt = Math.max(initial.attempt + 1, job.attempts)
    const hostId = normalizeHostId(initial.hostId)
    let remoteHost: SshResolvedHost | undefined
    if (hostId !== LOCAL_HOST_ID) {
      try {
        const resolved = resolveBotHost(this.deps.ctx, this.deps.config, hostId)
        if (resolved.kind !== 'ssh') throw new ExecHostFailure('invalid', 'unsupported-host', `unsupported execution host "${hostId}"`)
        if (initial.adapter !== 'dsh-session') {
          await this.failAttempt(initial, {
            code: WORKER_ERROR_CODES.execHostUnsupported,
            message: `worker adapter "${initial.adapter}" does not support execution host "${hostId}"`,
            retryable: false,
          }, job, attempt)
          return
        }
        requireRemoteSessionServices(this.deps.ctx)
        remoteHost = resolved
      } catch (error) {
        const mapped = mapExecHostFailure(error)
        const info = mapped !== undefined ? execHostFailureToWorkerInfo(mapped) : toWorkerErrorInfo(error)
        await this.failAttempt(initial, info, job, attempt)
        return
      }
    }
    const adapter = this.adapters.get(initial.adapter)
    if (adapter === undefined) {
      await this.failAttempt(initial, { code: WORKER_ERROR_CODES.agentUnavailable, message: `worker adapter "${initial.adapter}" is unavailable`, retryable: false }, job, attempt)
      return
    }
    // Pre-run budget check (WorkerSpec caps against the DSH usage projection).
    const preBudget = await this.checkBudgets(initial)
    if (preBudget.exceeded) {
      await this.settleBudgetExceeded(initial, preBudget, context, attempt)
      return
    }
    let detected
    try {
      detected = await adapter.detect()
    } catch (error) {
      detected = { available: false, detail: error instanceof Error ? error.name : 'detect-failed' }
    }
    if (!detected.available) {
      await this.failAttempt(initial, {
        code: WORKER_ERROR_CODES.agentUnavailable,
        message: `worker adapter "${initial.adapter}" is unavailable${detected.detail === undefined ? '' : `: ${detected.detail}`}`,
        retryable: false,
      }, job, attempt)
      return
    }
    let permissionSnapshot: WorkerPermissionSnapshot | undefined
    try {
      permissionSnapshot = await this.computePermissionSnapshot(bot, initial.spec)
    } catch (error) {
      const info = error instanceof WorkerRunError
        ? { code: error.code, message: error.message, retryable: false }
        : toWorkerErrorInfo(error)
      await this.failAttempt(initial, { ...info, retryable: false }, job, attempt)
      return
    }
    // Resolve the worker cwd. The local path prefers DSH native `ctx.worktrees`
    // (created by the adapter on the worker session); the `WorktreeManager` gap
    // adapter is used when the native service is absent, rejected, or for remote
    // execution hosts. S5b adapters (Orca/Matter) hand worktree creation to their
    // external surface; they never create a local worktree.
    let worktree = initial.worktree
    let worktreeId = initial.worktreeId
    let worktreeStrategy: 'dsh-worktrees' | 'worktree-adapter' | undefined
    const externalS5bAdapter = initial.adapter === 'orca-orcad' || initial.adapter === 'matter-channel'
    const repo = initial.spec.repo
    const wantsWorktree = repo !== undefined && this.deps.config.worktree.enabled && !externalS5bAdapter
    if (worktree === undefined && !externalS5bAdapter) {
      if (wantsWorktree && remoteHost === undefined && initial.adapter === 'dsh-session' && this.hasNativeWorktrees()) {
        // The worker session itself is created in the repository checkout and the
        // adapter creates/enters the DSH worktree through `ctx.worktrees.create`.
        worktreeStrategy = 'dsh-worktrees'
      } else {
        try {
          const resolved = await this.prepareWorktree(initial, hostId)
          worktree = resolved.path
          worktreeId = resolved.worktreeId
          if (wantsWorktree) worktreeStrategy = 'worktree-adapter'
        } catch (error) {
          const info = error instanceof WorktreeError
            ? { code: error.code, message: error.message, retryable: error.code === 'worktree/locked' || error.code === 'worktree/host-unavailable' }
            : toWorkerErrorInfo(error)
          await this.failAttempt(initial, info, job, attempt)
          return
        }
      }
    }
    let sessionCwd: string
    let remoteCwd: string | undefined
    if (remoteHost !== undefined) {
      const targetRemoteDir = worktree ?? bot.homeDir
      try {
        const prepared = await createRemoteWorkspacePlaceholder(this.deps.ctx, remoteHost, targetRemoteDir, context.signal)
        sessionCwd = prepared.placeholderDir
        remoteCwd = prepared.remoteCwd
      } catch (error) {
        const mapped = mapExecHostFailure(error)
        const info = mapped !== undefined ? execHostFailureToWorkerInfo(mapped) : toWorkerErrorInfo(error)
        await this.failAttempt(initial, info, job, attempt)
        return
      }
    } else if (worktreeStrategy === 'dsh-worktrees') {
      sessionCwd = repo as string
    } else {
      sessionCwd = worktree ?? bot.homeDir
    }
    // Mark the run starting and emit worker/started for this attempt.
    const startingNow = this.deps.now()
    const started = await this.deps.queue.run(async () => {
      const domain = await this.deps.store.openDomainForWrite()
      const current = domain.table('worker_runs').get(workerRunId) as unknown as WorkerRunRecord | undefined
      if (current === undefined || isTerminalWorkerState(current.state)) return undefined
      const next: WorkerRunRecord = {
        ...current,
        state: 'starting',
        status: 'starting',
        attempt,
        ...(worktree === undefined ? {} : { worktree }),
        ...(worktreeId === undefined ? {} : { worktreeId }),
        leaseOwner: job.leaseOwner,
        leaseUntil: job.leaseUntil,
        heartbeatAt: startingNow,
        startedAt: current.startedAt ?? startingNow,
        error: undefined,
        updatedAt: startingNow,
        rev: current.rev + 1,
      }
      await domain.table('worker_runs').put(workerRunId, next as never)
      await this.deps.store.touchRevision(domain, { scope: 'worker', botId: next.botId, ...(next.issueId === undefined ? {} : { issueId: next.issueId }), workerRunId: next.workerRunId })
      return next
    })
    if (started === undefined) return
    this.deps.metrics?.increment('worker_start_total', 1, { adapter: started.adapter })
    if (hostId === LOCAL_HOST_ID) {
      try {
        await mkdir(sessionCwd, { recursive: true, mode: 0o700 })
      } catch {
        // Adapter start reports cwd failures through its own error classification.
      }
    }
    const startCtx = {
      workerRunId,
      botId: started.botId,
      signal: context.signal,
      worktree: sessionCwd,
      ...(repo === undefined ? {} : { repo }),
      ...(worktreeStrategy === undefined ? {} : { worktreeStrategy }),
      hostId,
      ...(remoteHost === undefined ? {} : { execHostHandle: remoteHost.handle, remoteCwd: remoteCwd ?? worktree ?? bot.homeDir }),
      attempt,
      ...(initial.handle === undefined ? {} : { previousHandle: initial.handle }),
      ...(permissionSnapshot === undefined ? {} : { permissionSnapshot }),
    }
    let handle: WorkerHandle
    try {
      try {
        handle = await adapter.start(started.spec, startCtx)
      } catch (error) {
        const code = isRecord(error) && typeof error.code === 'string' ? error.code : undefined
        if (worktreeStrategy === 'dsh-worktrees' && (code === 'worktree_native_rejected' || code === 'worktree_native_unavailable')) {
          // §3.4 degradation: record the gap, then retry once through the gap adapter.
          this.log('warn', 'worktree-native-fallback', {
            botId: started.botId,
            ...(started.issueId === undefined ? {} : { issueId: started.issueId }),
            workerRunId: started.workerRunId,
            code,
          })
          const fallback = await this.prepareWorktree(initial, hostId)
          worktree = fallback.path
          worktreeId = fallback.worktreeId
          worktreeStrategy = 'worktree-adapter'
          const retryCtx = {
            ...startCtx,
            worktree: fallback.path,
            worktreeStrategy: 'worktree-adapter' as const,
          }
          handle = { ...(await adapter.start(started.spec, retryCtx)), worktreeAdapter: 'worktree-adapter' }
          await this.persistWorktreeSelection(started.workerRunId, fallback.path, fallback.worktreeId, 'worktree-adapter')
        } else {
          throw error
        }
      }
    } catch (error) {
      if (context.budgetExceeded()) {
        const budget = await this.checkBudgets(started)
        await this.settleBudgetExceeded(started, budget.exceeded ? budget : this.fallbackBudget(started), context, attempt)
        return
      }
      const info = toWorkerErrorInfo(error)
      await this.failAttempt(started, info, job, attempt)
      return
    }
    const effectiveSnapshot = handle.permissionSnapshot ?? permissionSnapshot
    const runningNow = this.deps.now()
    const running = await this.deps.queue.run(async () => {
      const domain = await this.deps.store.openDomainForWrite()
      const current = domain.table('worker_runs').get(workerRunId) as unknown as WorkerRunRecord | undefined
      if (current === undefined || isTerminalWorkerState(current.state)) return undefined
      const next: WorkerRunRecord = {
        ...current,
        state: 'running',
        status: 'running',
        handle,
        ...(handle.sessionId === undefined ? {} : { sessionId: handle.sessionId }),
        ...(worktreeStrategy === 'dsh-worktrees' && handle.worktree !== undefined && handle.worktree !== repo ? { worktree: handle.worktree } : handle.worktree === undefined ? {} : { worktree: handle.worktree }),
        ...(worktreeStrategy === 'worktree-adapter'
          ? { worktreeAdapter: 'worktree-adapter' as const }
          : (handle.worktreeAdapter === undefined ? {} : { worktreeAdapter: handle.worktreeAdapter })),
        ...(handle.worktreeId === undefined ? {} : { worktreeId: handle.worktreeId }),
        ...(effectiveSnapshot === undefined ? {} : { permissionSnapshot: effectiveSnapshot }),
        heartbeatAt: runningNow,
        updatedAt: runningNow,
        rev: current.rev + 1,
      }
      await domain.table('worker_runs').put(workerRunId, next as never)
      await this.deps.store.touchRevision(domain, { scope: 'worker', botId: next.botId, ...(next.issueId === undefined ? {} : { issueId: next.issueId }), workerRunId: next.workerRunId })
      return next
    })
    if (running === undefined) {
      try {
        await adapter.stop?.(handle, 'canceled-during-start')
      } catch {
        // Ignore stop errors for a canceled run.
      }
      return
    }
    const active: ActiveWorker = {
      workerRunId,
      adapter,
      handle,
      stopRequested: false,
    }
    this.active.set(workerRunId, active)
    const status = await this.awaitResult(running, active, adapter, handle, context)
    this.active.delete(workerRunId)
    const stopRequested = active.stopRequested
    const stopReason = active.stopReason
    const stopKind = active.stopKind
    // Ensure usage attribution is captured before final budget checks/result.
    try {
      await this.deps.usage?.whenCaptured()
    } catch {
      // Usage capture failure does not block settlement.
    }
    if (status.kind === 'budget') {
      await this.settleBudgetExceeded(running, status.budget, context, attempt)
      return
    }
    if (context.budgetExceeded()) {
      const budget = await this.checkBudgets(running)
      await this.settleBudgetExceeded(running, budget.exceeded ? budget : this.fallbackBudget(running), context, attempt)
      return
    }
    const postBudget = await this.checkBudgets(running)
    if (postBudget.exceeded) {
      await this.settleBudgetExceeded(running, postBudget, context, attempt)
      return
    }
    const workerStatus = status.status
    if (stopRequested && stopKind === 'user') {
      const canceled = await this.settleTerminal(running, {
        state: 'canceled',
        error: { code: WORKER_ERROR_CODES.canceled, message: truncateSummaryBytes(stopReason ?? 'worker canceled', 512), retryable: false },
        eventKind: 'worker/failed',
        wakeKind: 'worker-settled',
        requiredAction: 'Inspect the canceled worker in Matter ISS/Timeline and decide the next step.',
      })
      if (canceled) await this.deps.scheduler.settleWorkerJobs(workerRunId, 'canceled', 'worker-canceled')
      return
    }
    if (stopRequested && stopKind === 'aborted') {
      await this.failAttempt(running, {
        code: WORKER_ERROR_CODES.interrupted,
        message: 'worker interrupted by scheduler stop',
        retryable: true,
      }, job, attempt)
      return
    }
    if (stopRequested && stopKind === 'timeout') {
      await this.failAttempt(running, {
        code: WORKER_ERROR_CODES.timeout,
        message: 'worker timed out',
        retryable: true,
      }, job, attempt)
      return
    }
    if (workerStatus.state === 'succeeded') {
      const result = normalizeWorkerResult({
        status: 'succeeded',
        summary: workerStatus.result?.summary ?? 'worker completed',
        ...(workerStatus.result?.evidence === undefined ? {} : { evidence: workerStatus.result.evidence }),
        ...(workerStatus.result?.artifacts === undefined ? {} : { artifacts: workerStatus.result.artifacts }),
        ...(workerStatus.result?.links === undefined ? {} : { links: workerStatus.result.links }),
      })
      await this.settleTerminal(running, {
        state: 'succeeded',
        result: { ...result, status: 'succeeded' },
        eventKind: 'worker/settled',
        wakeKind: 'worker-settled',
        requiredAction: 'Review the settled worker result in Matter ISS/Timeline and update the issue or Timeline report.',
      })
      return
    }
    if (workerStatus.state === 'canceled') {
      const canceled = await this.settleTerminal(running, {
        state: 'canceled',
        error: { code: WORKER_ERROR_CODES.canceled, message: 'worker canceled', retryable: false },
        eventKind: 'worker/failed',
        wakeKind: 'worker-settled',
        requiredAction: 'Inspect the canceled worker in Matter ISS/Timeline and decide the next step.',
      })
      if (canceled) await this.deps.scheduler.settleWorkerJobs(workerRunId, 'canceled', 'worker-canceled')
      return
    }
    const info = workerStatus.error ?? {
      code: 'worker_failed',
      message: workerStatus.detail ?? 'worker failed',
      retryable: false,
    }
    if (info.code === WORKER_ERROR_CODES.budgetExceeded) {
      const budget = await this.checkBudgets(running)
      await this.settleBudgetExceeded(running, budget.exceeded ? budget : this.fallbackBudget(running), context, attempt)
      return
    }
    if (workerStatus.state === 'dead') {
      const deadInfo: WorkerErrorInfo = {
        code: info.code,
        message: truncateSummaryBytes(info.message, 512),
        retryable: false,
      }
      await this.settleTerminal(running, {
        state: 'dead',
        error: deadInfo,
        eventKind: 'worker/dead',
        wakeKind: 'worker-settled',
        requiredAction: 'Inspect the dead-lettered worker result in Matter ISS/Timeline and decide the next step.',
        attempt,
        jobId: job.jobId,
      })
      throw new SchedulerJobError(deadInfo.code, deadInfo.message, false)
    }
    const result = workerStatus.result === undefined
      ? undefined
      : normalizeWorkerResult({ ...workerStatus.result, status: 'failed' })
    await this.failAttempt(running, info, job, attempt, result)
  }

  private extractWorkerRunId(job: SchedulerJobRecord): string | undefined {
    if (typeof job.workerRunId === 'string' && job.workerRunId.length > 0) return job.workerRunId
    if (job.payload.length > 0) {
      try {
        const parsed = JSON.parse(job.payload) as unknown
        if (isRecord(parsed) && typeof parsed.workerRunId === 'string' && parsed.workerRunId.length > 0) return parsed.workerRunId
      } catch {
        return undefined
      }
    }
    return undefined
  }

  private async awaitResult(
    run: WorkerRunRecord,
    active: ActiveWorker,
    adapter: WorkerAdapter,
    handle: WorkerHandle,
    context: SchedulerJobContext,
  ): Promise<{ readonly kind: 'status'; readonly status: WorkerStatus } | { readonly kind: 'budget'; readonly budget: BudgetState }> {
    const waitAbort = new AbortController()
    let timedOut = false
    let budgetStop: BudgetState | undefined
    let abortedBySignal = false
    let fallbackResolve!: (status: WorkerStatus) => void
    const fallback = new Promise<WorkerStatus>((resolve) => { fallbackResolve = resolve })
    const timeoutMs = Math.max(1, this.deps.config.workers.timeoutMs)
    const graceMs = Math.max(1, this.deps.graceMs ?? 2000)
    let graceTimer: ReturnType<typeof setTimeout> | undefined
    const armFallback = (ms: number, status: () => WorkerStatus): void => {
      if (graceTimer !== undefined) return
      graceTimer = setTimeout(() => {
        fallbackResolve(status())
      }, ms)
      graceTimer.unref?.()
    }
    const requestStop = (reason: 'timeout' | 'budget-exceeded' | 'aborted'): void => {
      active.stopRequested = true
      active.stopReason = reason
      active.stopKind = reason === 'timeout' ? 'timeout' : reason === 'budget-exceeded' ? 'budget' : 'aborted'
      try {
        void Promise.resolve(adapter.stop?.(handle, reason)).catch(() => undefined)
      } catch {
        // Stop is best-effort; the fallback status still settles the run.
      }
      waitAbort.abort()
    }
    const timeoutTimer = setTimeout(() => {
      timedOut = true
      requestStop('timeout')
      armFallback(graceMs, () => ({
        state: 'failed',
        error: { code: WORKER_ERROR_CODES.timeout, message: 'worker timed out', retryable: true },
      }))
    }, timeoutMs)
    timeoutTimer.unref?.()
    const heartbeatMs = Math.max(1, Math.min(this.deps.config.scheduler.heartbeatMs, Math.max(1, Math.floor(this.deps.config.scheduler.leaseMs / 3))))
    let budgetBusy = false
    const budgetTimer = setInterval(() => {
      if (budgetBusy) return
      budgetBusy = true
      void this.checkBudgets(run)
        .then((budget) => {
          if (!budget.exceeded || budgetStop !== undefined) return
          budgetStop = budget
          requestStop('budget-exceeded')
          armFallback(graceMs, () => ({
            state: 'failed',
            error: { code: WORKER_ERROR_CODES.budgetExceeded, message: 'worker stopped: budget exceeded', retryable: false },
          }))
        })
        .catch(() => undefined)
        .finally(() => {
          budgetBusy = false
        })
    }, heartbeatMs)
    budgetTimer.unref?.()
    const onSchedulerAbort = (): void => {
      if (abortedBySignal) return
      abortedBySignal = true
      const reason = context.budgetExceeded() ? 'budget-exceeded' : 'aborted'
      requestStop(reason)
      armFallback(graceMs, () => reason === 'budget-exceeded'
        ? { state: 'failed', error: { code: WORKER_ERROR_CODES.budgetExceeded, message: 'worker stopped: budget exceeded', retryable: false } }
        : { state: 'canceled', detail: 'worker stop requested' })
    }
    if (context.signal.aborted) onSchedulerAbort()
    else context.signal.addEventListener('abort', onSchedulerAbort, { once: true })
    try {
      let waitPromise: Promise<WorkerStatus>
      if (typeof adapter.wait === 'function') {
        waitPromise = adapter.wait(handle, { signal: waitAbort.signal, timeoutMs })
      } else {
        waitPromise = this.pollAdapterStatus(adapter, handle, waitAbort.signal)
      }
      const status = await Promise.race([waitPromise.catch((error: unknown): WorkerStatus => {
        const info = toWorkerErrorInfo(error)
        return { state: 'failed', error: info }
      }), fallback])
      if (timedOut) {
        return { kind: 'status', status: { state: 'failed', error: { code: WORKER_ERROR_CODES.timeout, message: 'worker timed out', retryable: true } } }
      }
      if (budgetStop !== undefined) return { kind: 'budget', budget: budgetStop }
      if (abortedBySignal && status.state !== 'canceled' && status.state !== 'succeeded') {
        if (context.budgetExceeded()) {
          return { kind: 'budget', budget: await this.checkBudgets(run) }
        }
      }
      return { kind: 'status', status }
    } finally {
      clearTimeout(timeoutTimer)
      clearInterval(budgetTimer)
      if (graceTimer !== undefined) clearTimeout(graceTimer)
      context.signal.removeEventListener('abort', onSchedulerAbort)
    }
  }

  private async pollAdapterStatus(adapter: WorkerAdapter, handle: WorkerHandle, signal: AbortSignal): Promise<WorkerStatus> {
    while (true) {
      const status = await adapter.status(handle)
      if (isTerminalWorkerStatus(status) || signal.aborted) return status
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 50)
        timer.unref?.()
      })
    }
  }

  private async failAttempt(
    run: WorkerRunRecord,
    info: WorkerErrorInfo,
    job: SchedulerJobRecord,
    attempt: number,
    result?: WorkerResult,
  ): Promise<void> {
    const safeInfo: WorkerErrorInfo = {
      code: info.code.length > 0 && info.code.length <= 100 ? info.code : 'worker_failed',
      message: truncateSummaryBytes(info.message, 512),
      retryable: info.retryable,
    }
    const canRetry = safeInfo.retryable && attempt < run.maxAttempts
    if (canRetry) {
      const now = this.deps.now()
      await this.deps.queue.run(async () => {
        const domain = await this.deps.store.openDomainForWrite()
        const current = domain.table('worker_runs').get(run.workerRunId) as unknown as WorkerRunRecord | undefined
        if (current === undefined || isTerminalWorkerState(current.state)) return
        const next: WorkerRunRecord = {
          ...current,
          state: 'queued',
          status: 'queued',
          attempt,
          error: safeInfo,
          leaseOwner: undefined,
          leaseUntil: undefined,
          updatedAt: now,
          rev: current.rev + 1,
        }
        await domain.table('worker_runs').put(run.workerRunId, next as never)
        await this.deps.store.touchRevision(domain, { scope: 'worker', botId: next.botId, ...(next.issueId === undefined ? {} : { issueId: next.issueId }), workerRunId: next.workerRunId })
      })
      throw new SchedulerJobError(safeInfo.code, safeInfo.message, true)
    }
    const dead = safeInfo.retryable
    await this.settleTerminal(run, {
      state: dead ? 'dead' : 'failed',
      error: safeInfo,
      ...(result === undefined ? {} : { result }),
      eventKind: dead ? 'worker/dead' : 'worker/failed',
      wakeKind: 'worker-settled',
      requiredAction: 'Inspect the failed worker result in Matter ISS/Timeline and decide the next step.',
      attempt,
      jobId: job.jobId,
    })
    throw new SchedulerJobError(safeInfo.code, safeInfo.message, false)
  }

  private async settleCanceled(run: WorkerRunRecord, reason: string): Promise<boolean> {
    return await this.settleTerminal(run, {
      state: 'canceled',
      error: { code: WORKER_ERROR_CODES.canceled, message: truncateSummaryBytes(reason, 512), retryable: false },
      eventKind: 'worker/failed',
      wakeKind: 'worker-settled',
      requiredAction: 'Inspect the canceled worker in Matter ISS/Timeline and decide the next step.',
    })
  }

  private async settleBudgetExceeded(
    run: WorkerRunRecord,
    budget: BudgetState,
    context: SchedulerJobContext,
    attempt: number,
  ): Promise<void> {
    const summary = budgetSummary(budget)
    await this.settleTerminal(run, {
      state: 'dead',
      error: { code: WORKER_ERROR_CODES.budgetExceeded, message: summary, retryable: false },
      eventKind: 'activity/budget-exceeded',
      wakeKind: 'worker-settled',
      requiredAction: 'Review the worker budget from the DSH usage projection and decide the next step.',
      attempt,
      eventSummaryOverride: summary,
    })
    const schedulerWillSettle = context.budgetExceeded()
    if (schedulerWillSettle) return
    throw new SchedulerJobError(WORKER_ERROR_CODES.budgetExceeded, summary, false, budget)
  }

  private fallbackBudget(run: WorkerRunRecord): BudgetState {
    return {
      ...(run.issueId === undefined ? {} : { issueId: run.issueId }),
      tokens: 0,
      costMicros: 0,
      ...(run.spec.budgets?.maxTokens === undefined ? {} : { maxTokens: run.spec.budgets.maxTokens }),
      ...(run.spec.budgets?.maxCostMicros === undefined ? {} : { maxCostMicros: run.spec.budgets.maxCostMicros }),
      exceeded: true,
      reason: 'budget',
    }
  }

  private async settleTerminal(run: WorkerRunRecord, settle: {
    readonly state: WorkerState
    readonly result?: WorkerResult
    readonly error?: WorkerErrorInfo
    readonly eventKind: 'worker/settled' | 'worker/failed' | 'worker/dead' | 'activity/budget-exceeded'
    readonly wakeKind: 'worker-settled'
    readonly requiredAction: string
    readonly attempt?: number
    readonly jobId?: string
    readonly eventSummaryOverride?: string
  }): Promise<boolean> {
    const now = this.deps.now()
    const outcome = await this.deps.queue.run(async () => {
      const domain = await this.deps.store.openDomainForWrite()
      const current = domain.table('worker_runs').get(run.workerRunId) as unknown as WorkerRunRecord | undefined
      if (current === undefined) return undefined
      // Idempotent settlement: a terminal row is never rewritten.
      if (isTerminalWorkerState(current.state)) return undefined
      const summaryValue = settle.result?.summary === undefined
        ? undefined
        : truncateSummaryBytes(settle.result.summary, WORKER_SUMMARY_MAX_BYTES)
      const prLink = settle.result?.links?.find(link => link.kind === 'pr')?.value
      const next: WorkerRunRecord = {
        ...current,
        state: settle.state,
        status: settle.state,
        ...(settle.result === undefined ? {} : { result: settle.result }),
        ...(summaryValue === undefined ? {} : { summary: summaryValue }),
        ...(prLink === undefined ? {} : { prUrl: truncateSummaryBytes(prLink, 1024) }),
        error: settle.error,
        finishedAt: now,
        leaseOwner: undefined,
        leaseUntil: undefined,
        updatedAt: now,
        rev: current.rev + 1,
        ...(settle.attempt === undefined ? {} : { attempt: settle.attempt }),
      }
      await domain.table('worker_runs').put(current.workerRunId, next as never)
      const evidence = normalizeEvidence(next.result?.evidence) ?? []
      const evidenceRefs = evidence.slice(0, 5).map(item => truncateSummaryBytes(`${item.kind}:${item.ref}${item.note === undefined ? '' : ` (${item.note})`}`, 1024))
      const summaryText = settle.eventSummaryOverride ?? (() => {
        const parts = [
          `worker ${next.state} run=${next.workerRunId} adapter=${next.adapter} attempt=${next.attempt}`,
        ]
        if (next.error !== undefined) parts.push(`code=${next.error.code}`)
        if (next.result !== undefined && next.result.summary.length > 0) parts.push(`summary=${truncateSummaryBytes(next.result.summary, 512)}`)
        return parts.join(' ')
      })()
      await this.deps.store.touchRevision(domain, { scope: 'worker', botId: next.botId, ...(next.issueId === undefined ? {} : { issueId: next.issueId }), workerRunId: next.workerRunId })
      this.deps.metrics?.increment('worker_settle_total', 1, { adapter: next.adapter, status: next.state })
      this.log('info', 'settled', {
        botId: next.botId,
        ...(next.issueId === undefined ? {} : { issueId: next.issueId }),
        workerRunId: next.workerRunId,
        adapter: next.adapter,
        code: next.error?.code,
        durationMs: next.startedAt === undefined ? undefined : Math.max(0, now - next.startedAt),
      })
      return { next, evidenceRefs, summaryText }
    })
    if (outcome === undefined) return false
    const { next, evidenceRefs, summaryText } = outcome
    const factSource = settle.eventSummaryOverride
      ?? (next.result?.summary !== undefined && next.result.summary.length > 0
        ? next.result.summary
        : next.error === undefined
          ? `worker ${next.state} run=${next.workerRunId}`
          : `worker ${next.state} run=${next.workerRunId} code=${next.error.code}`)
    try {
      await this.deps.wake.enqueue({
        botId: next.botId,
        ...(next.issueId === undefined ? {} : { issueId: next.issueId }),
        workerRunId: next.workerRunId,
        kind: settle.wakeKind,
        idempotencyKey: `worker:${next.workerRunId}:settle`,
        digestItem: {
          ...(next.issueId === undefined ? {} : { issueId: next.issueId }),
          workerRunId: next.workerRunId,
          kind: settle.eventKind,
          fact: truncateSummaryBytes(factSource, 280),
          requiredAction: settle.requiredAction,
          ...(evidenceRefs.length === 0 ? {} : { completedSteps: evidenceRefs }),
        },
      })
    } catch (error) {
      this.log('warn', 'wake-enqueue-failed', {
        botId: next.botId,
        ...(next.issueId === undefined ? {} : { issueId: next.issueId }),
        workerRunId: next.workerRunId,
        code: isRecord(error) && typeof error.code === 'string' ? error.code : 'unknown',
      })
    }
    // Task projection is fire-and-forget: a Matter failure keeps its retry
    // intent in matter_intents and never blocks settlement or BotWake.
    try {
      await this.deps.projection?.observeWorkerTerminal({
        workerRunId: next.workerRunId,
        botId: next.botId,
        ...(next.issueId === undefined ? {} : { issueId: next.issueId }),
        ...(next.sessionId === undefined && next.handle?.sessionId === undefined ? {} : { sessionId: next.sessionId ?? next.handle?.sessionId }),
        status: next.state === 'succeeded' ? 'succeeded' : next.state === 'canceled' ? 'canceled' : next.state === 'dead' ? 'dead' : 'failed',
        summary: next.result?.summary ?? truncateSummaryBytes(summaryText, 4096),
        ...(next.result?.evidence === undefined ? {} : { evidence: next.result.evidence }),
        ...(next.result?.links === undefined ? {} : { links: next.result.links }),
        at: now,
      })
    } catch (error) {
      this.log('warn', 'projection-failed', {
        botId: next.botId,
        ...(next.issueId === undefined ? {} : { issueId: next.issueId }),
        workerRunId: next.workerRunId,
        code: isRecord(error) && typeof error.code === 'string' ? error.code : 'unknown',
      })
    }
    return true
  }

  /** Whether DSH native `ctx.worktrees` is mounted and exposes `create`. */
  private hasNativeWorktrees(): boolean {
    const worktrees = getHostService<{ readonly create?: unknown }>(this.deps.ctx, 'worktrees')
    return worktrees !== undefined && typeof worktrees.create === 'function'
  }

  /** Persist the worktree path selected by a native fallback retry on the starting run row. */
  private async persistWorktreeSelection(
    workerRunId: string,
    path: string,
    worktreeId: string | undefined,
    adapter: 'dsh-worktrees' | 'worktree-adapter',
  ): Promise<void> {
    await this.deps.queue.run(async () => {
      const domain = await this.deps.store.openDomainForWrite()
      const current = domain.table('worker_runs').get(workerRunId) as unknown as WorkerRunRecord | undefined
      if (current === undefined || isTerminalWorkerState(current.state)) return
      await domain.table('worker_runs').put(workerRunId, {
        ...current,
        worktree: path,
        ...(worktreeId === undefined ? {} : { worktreeId }),
        worktreeAdapter: adapter,
        updatedAt: this.deps.now(),
        rev: current.rev + 1,
      } as never)
    })
  }

  private async prepareWorktree(run: WorkerRunRecord, hostId: string): Promise<{ readonly path: string; readonly worktreeId?: string }> {
    const bot = await this.loadBot(run.botId)
    const repo = run.spec.repo
    if (repo === undefined) {
      if (bot === undefined) throw new WorkerRunError('bots/not-found', `bot "${run.botId}" does not exist`, { botId: run.botId })
      return { path: bot.homeDir }
    }
    if (!this.deps.config.worktree.enabled || this.deps.worktree === undefined) {
      return { path: repo }
    }
    const created: WorktreeInfo = await this.deps.worktree.create({
      repoPath: repo,
      ...(run.spec.worktree?.base === undefined ? {} : { baseBranch: run.spec.worktree.base }),
      ...(run.spec.worktree?.branch === undefined ? {} : { branch: run.spec.worktree.branch }),
      ownerBotId: run.botId,
      ...(run.issueId === undefined ? {} : { ownerIssueId: run.issueId }),
      workerRunId: run.workerRunId,
      hostId,
      name: `worker-${run.workerRunId.slice(3, 11)}`,
    })
    return { path: created.path, worktreeId: created.worktreeId }
  }

  private execHostRunError(error: ExecHostFailure): WorkerRunError {
    if (error.kind === 'upstream-unavailable') {
      return new WorkerRunError('bots/upstream-unavailable', error.message, { causeCode: error.reason, reason: error.message, field: 'hostId' })
    }
    if (error.kind === 'not-ready') {
      return new WorkerRunError('bots/not-ready', error.message, {
        service: typeof error.details.service === 'string' ? error.details.service : 'execHosts',
        reason: error.reason,
        field: 'hostId',
      })
    }
    return new WorkerRunError('bots/invalid', error.message, { field: 'hostId', reason: error.reason })
  }

  private async loadBot(botId: string): Promise<BotRecord | undefined> {
    const domain = await this.deps.ready
    return domain.table('bots').get(botId) as unknown as BotRecord | undefined
  }

  private async computePermissionSnapshot(bot: BotRecord, spec: WorkerSpec): Promise<WorkerPermissionSnapshot | undefined> {
    const presets = getHostService<PermissionPresetsLike>(this.deps.ctx, PERMISSION_PRESETS_SERVICE)
    const baselineName = bot.permissionMode ?? this.deps.config.defaultPermissionMode
    if (presets === undefined) {
      if (spec.permissionMode !== undefined) {
        throw new WorkerRunError('permission_presets_unavailable', 'permissionPresets service is unavailable', { reason: 'permission-presets-unavailable' })
      }
      if (baselineName === undefined) return undefined
      return { preset: baselineName, sandbox: 'host-default', approval: 'host-default' }
    }
    const resolveSpec = (name: string): { readonly sandbox?: string; readonly approval?: string } | undefined => {
      if (typeof presets.resolve !== 'function') return undefined
      try {
        return presets.resolve(name)
      } catch {
        return undefined
      }
    }
    const baselineSpec = baselineName === undefined ? undefined : resolveSpec(baselineName)
    let effectiveName = spec.permissionMode ?? baselineName
    let effectiveSpec = effectiveName === undefined ? undefined : resolveSpec(effectiveName)
    if (spec.permissionMode !== undefined && typeof presets.resolve === 'function' && effectiveSpec === undefined) {
      throw new WorkerRunError('permission_preset_unknown', `unknown permission preset "${spec.permissionMode}"`, { field: 'permissionMode', reason: 'unknown' })
    }
    if (spec.permissionMode !== undefined && baselineSpec !== undefined && effectiveSpec !== undefined && effectiveName !== undefined
      && isWider(effectiveSpec, baselineSpec)) {
      effectiveName = baselineName
      effectiveSpec = baselineSpec
    }
    if (effectiveName === undefined) return undefined
    return {
      preset: effectiveName,
      sandbox: effectiveSpec?.sandbox ?? 'host-default',
      approval: effectiveSpec?.approval ?? 'host-default',
    }
  }

  /**
   * Check WorkerSpec budget caps against the DSH usage projection of the
   * worker's session. The retired `activity_usage` ledger no longer feeds
   * budgets; the usage collector's cached projection state is the token source
   * (cost is unavailable, so only token caps can trip).
   */
  private async checkBudgets(run: WorkerRunRecord): Promise<BudgetState> {
    const maxTokens = run.spec.budgets?.maxTokens
    const maxCostMicros = run.spec.budgets?.maxCostMicros
    if (maxTokens === undefined && maxCostMicros === undefined) {
      return { ...(run.issueId === undefined ? {} : { issueId: run.issueId }), tokens: 0, costMicros: 0, exceeded: false }
    }
    const sessionId = run.sessionId ?? run.handle?.sessionId
    const state = sessionId === undefined ? undefined : this.deps.usageProjection?.peek(sessionId)?.state
    const tokens = state === undefined ? 0 : state.inputTokens + state.outputTokens + state.cacheRead + state.cacheWrite
    const costMicros = 0
    const tokenExceeded = maxTokens !== undefined && tokens > maxTokens
    const costExceeded = maxCostMicros !== undefined && costMicros > maxCostMicros
    return {
      ...(run.issueId === undefined ? {} : { issueId: run.issueId }),
      tokens,
      costMicros,
      ...(maxTokens === undefined ? {} : { maxTokens }),
      ...(maxCostMicros === undefined ? {} : { maxCostMicros }),
      exceeded: tokenExceeded || costExceeded,
      ...(tokenExceeded || costExceeded
        ? { reason: tokenExceeded && costExceeded ? 'tokens+cost' : tokenExceeded ? 'tokens' : 'cost' }
        : {}),
    }
  }

  private normalizeAdapter(value: unknown): WorkerAdapterKind {
    if (value === undefined) return this.deps.config.workers.defaultAdapter
    if (typeof value !== 'string' || !(WORKER_ADAPTER_KINDS as readonly string[]).includes(value)) {
      throw new WorkerRunError('bots/invalid', 'invalid adapter: invalid', { field: 'adapter', reason: 'invalid' })
    }
    return value as WorkerAdapterKind
  }

  private normalizeModel(value: unknown): WorkerModelSpec | undefined {
    if (value === undefined) return undefined
    if (!isRecord(value)) throw new WorkerRunError('bots/invalid', 'invalid model: invalid', { field: 'model', reason: 'invalid' })
    const provider = optionalBoundedString(value.provider, 'model.provider', 120)
    const model = optionalBoundedString(value.model, 'model.model', 200)
    const reasoningEffort = optionalBoundedString(value.reasoningEffort, 'model.reasoningEffort', 60)
    if (provider === undefined && model === undefined && reasoningEffort === undefined) return undefined
    return {
      ...(provider === undefined ? {} : { provider }),
      ...(model === undefined ? {} : { model }),
      ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
    }
  }

  private normalizeWorktree(value: unknown): WorkerWorktreeSpec | undefined {
    if (value === undefined) return undefined
    if (!isRecord(value)) throw new WorkerRunError('bots/invalid', 'invalid worktree: invalid', { field: 'worktree', reason: 'invalid' })
    const base = optionalBoundedString(value.base, 'worktree.base', 200)
    const branch = optionalBoundedString(value.branch, 'worktree.branch', 200)
    if (base === undefined && branch === undefined) return undefined
    return {
      ...(base === undefined ? {} : { base }),
      ...(branch === undefined ? {} : { branch }),
    }
  }

  private normalizeBudgets(value: unknown): WorkerBudgets | undefined {
    if (value === undefined) return undefined
    if (!isRecord(value)) throw new WorkerRunError('bots/invalid', 'invalid budgets: invalid', { field: 'budgets', reason: 'invalid' })
    const maxTokens = parseNonNegativeInt(value.maxTokens, 'budgets.maxTokens')
    const maxCostMicros = parseNonNegativeInt(value.maxCostMicros, 'budgets.maxCostMicros')
    if (maxTokens === undefined && maxCostMicros === undefined) return undefined
    return {
      ...(maxTokens === undefined ? {} : { maxTokens }),
      ...(maxCostMicros === undefined ? {} : { maxCostMicros }),
    }
  }

  private log(level: 'info' | 'warn' | 'debug', event: string, fields: Parameters<typeof formatWorkerLog>[1]): void {
    const logger = this.logger
    if (logger === undefined) return
    const text = formatWorkerLog(event, fields)
    try {
      if (level === 'warn') logger.warn?.(text)
      else if (level === 'info') logger.info?.(text)
      else logger.debug?.(text)
    } catch {
      // Logging must not fail worker execution.
    }
  }
}

/** Latest Matter issue bound to a Bot through `bot_links` or its worker runs. */
function boundIssueOf(domain: DshBotsDomain, botId: string): string | undefined {
  let best: { readonly at: number; readonly issueId: string } | undefined
  for (const [, row] of domain.table('bot_links').entries()) {
    if (row.botId !== botId || typeof row.issueId !== 'string' || row.issueId.length === 0) continue
    const at = typeof row.createdAt === 'number' ? row.createdAt : 0
    if (best === undefined || at > best.at) best = { at, issueId: row.issueId }
  }
  if (best !== undefined) return best.issueId
  for (const [, row] of domain.table('worker_runs').entries()) {
    if (row.botId !== botId || typeof row.issueId !== 'string' || row.issueId.length === 0) continue
    const at = typeof row.updatedAt === 'number' ? row.updatedAt : 0
    if (best === undefined || at > best.at) best = { at, issueId: row.issueId }
  }
  return best?.issueId
}

function isTerminalWorkerStatus(status: WorkerStatus): boolean {
  return status.state === 'succeeded' || status.state === 'failed' || status.state === 'canceled' || status.state === 'dead'
}

/** Convert a worker run row to the bounded Remote/tool DTO. */
export function workerRunDto(run: WorkerRunRecord): {
  readonly workerRunId: string
  readonly issueId?: string
  readonly botId: string
  readonly hostId?: string
  readonly adapter: WorkerAdapterKind
  readonly status: WorkerState
  readonly sessionId?: string
  readonly worktree?: string
  readonly worktreeAdapter?: 'dsh-worktrees' | 'worktree-adapter'
  readonly attempt: number
  readonly maxAttempts?: number
  readonly startedAt?: number
  readonly finishedAt?: number
  readonly summary?: string
  readonly evidence?: readonly WorkerEvidence[]
  readonly links?: readonly WorkerLink[]
  readonly error?: WorkerErrorInfo
  readonly updatedAt?: number
} {
  const sessionId = run.sessionId ?? run.handle?.sessionId
  const worktree = run.worktree ?? run.handle?.worktree
  return {
    workerRunId: run.workerRunId,
    ...(run.issueId === undefined ? {} : { issueId: run.issueId }),
    botId: run.botId,
    ...(run.hostId === undefined ? {} : { hostId: run.hostId }),
    adapter: run.adapter,
    status: run.status ?? run.state,
    ...(sessionId === undefined ? {} : { sessionId }),
    ...(worktree === undefined ? {} : { worktree }),
    ...(run.worktreeAdapter === undefined ? {} : { worktreeAdapter: run.worktreeAdapter }),
    ...(run.prUrl === undefined ? {} : { prUrl: run.prUrl }),
    attempt: run.attempt,
    maxAttempts: run.maxAttempts,
    ...(run.startedAt === undefined ? {} : { startedAt: run.startedAt }),
    ...(run.finishedAt === undefined ? {} : { finishedAt: run.finishedAt }),
    ...(run.result?.summary === undefined ? {} : { summary: truncateSummaryBytes(run.result.summary, 1024) }),
    ...(run.result?.evidence === undefined ? {} : { evidence: run.result.evidence.slice(0, 10).map(item => ({
      kind: item.kind,
      ref: truncateSummaryBytes(item.ref, 512),
      ...(item.note === undefined ? {} : { note: truncateSummaryBytes(item.note, 1024) }),
    })) }),
    ...(run.result?.links === undefined ? {} : { links: run.result.links.slice(0, 10).map(item => ({ kind: item.kind, value: truncateSummaryBytes(item.value, 1024) })) }),
    ...(run.error === undefined ? {} : { error: { ...run.error, message: truncateSummaryBytes(run.error.message, 512) } }),
    updatedAt: run.updatedAt,
  }
}

/** Re-exported helper for tests constructing evidence lists. */
export type WorkerEvidenceList = readonly WorkerEvidence[]
