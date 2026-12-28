/**
 * DshAdapter (`dsh-session`): worker execution through an independent
 * top-level DSH session using the configured worker preset (default
 * `matter-worker`), cwd = managed worktree (or a DSH native worktree created
 * through `ctx.worktrees`), permission snapshot narrowed through
 * `permissionPresets`, bounded task delivery via `agent.followup`,
 * steering/stop, and restart reconciliation through `sessionId` +
 * `attach/status`.
 *
 * R4 removed the adapter's self-maintained WorkerRecord / session-event state
 * machine: the worker session's running/idle/terminal phase and last turn-end
 * reason are derived by the host-only `dsh-bots-worker` session projection
 * (see `worker-projection.ts`), read through `handle.stateOf(session)`.
 * `status`/`wait` only wait for the turn/end notification and translate the
 * projected state into a WorkerStatus (summary/evidence/links from the DSH
 * usage projection and the worktree diff). When `sessionProjections` is
 * unavailable the adapter falls back to a minimal last-turn-end observation
 * and reports `projection:degraded` from `detect()`.
 */
import { spawn } from 'node:child_process'
import type { Context } from '@deepseek-ai/cordis'
import { createUserMessage, type ContextFormed } from '@deepseek-ai/dsh-llm'
import { truncateSummaryBytes } from './text.ts'
import type { Config } from './config.ts'
import { execHostFailureToWorkerInfo, mapExecHostFailure, applyRemoteSessionPlacement } from './exec-host.ts'
import { getHostService } from './home-session.ts'
import {
  registerDshBotsWorkerProjection,
  type DshBotsWorkerState,
  type WorkerProjectionHandle,
} from './worker-projection.ts'
import {
  buildWorkerTaskPrompt,
  normalizeWorkerResult,
  toWorkerErrorInfo,
  WORKER_ERROR_CODES,
  WORKER_SUMMARY_MAX_BYTES,
  WorkerFailure,
  type WorkerAdapter,
  type WorkerAdapterKind,
  type WorkerAdapterStartContext,
  type WorkerDetectResult,
  type WorkerEvidence,
  type WorkerHandle,
  type WorkerLink,
  type WorkerPermissionSnapshot,
  type WorkerSpec,
  type WorkerStatus,
  type WorkerWaitOptions,
} from './worker-types.ts'

declare module '@deepseek-ai/dsh-llm/types' {
  interface MessageSourceMap {
    'dsh-bots-worker': { kind: 'dsh-bots-worker' } & ContextFormed
  }
}

/** Minimal structural Agent view used by DshAdapter. */
export interface DshAgentLike {
  readonly id: string
  readonly status?: 'idle' | 'running'
  readonly session?: {
    readonly id?: string
    readonly header?: {
      readonly cwd?: string
      readonly agentPreset?: string
      readonly origin?: string
    }
  }
  readonly model?: {
    select?(selection: { readonly provider: string; readonly model: string; readonly reasoningEffort?: string }): unknown
    current?(): { readonly provider?: string; readonly model?: string; readonly reasoningEffort?: string } | undefined
  }
  followup?(message: unknown): void
  steer?(message: unknown): void
  cancel?(cause: unknown, options?: { readonly keepInbox?: boolean }): void
}

/** Structural `sessionController` surface (installed DSH 0.4.0-rc.1). */
interface DshSessionControllerLike {
  create?(request: {
    readonly cwd?: string
    readonly workspaceId?: string
    readonly agentPreset?: string
    readonly sessionId?: string
  }): Promise<unknown> | unknown
  createSession?(request: {
    readonly cwd?: string
    readonly agentPreset?: string
    readonly sessionId?: string
    readonly reusable?: (sessionId: string) => boolean
  }): Promise<unknown> | unknown
  resolveAgent?(sessionId: string): Promise<unknown> | unknown
  selectModel?(request: {
    readonly sessionId: string
    readonly provider: string
    readonly model: string
    readonly reasoningEffort?: string
  }): Promise<unknown> | unknown
  list?(request?: unknown, signal?: AbortSignal): Promise<unknown> | unknown
}

/** Structural `ctx.worktrees` (`@deepseek-ai/dsh-experimental-worktree`) surface. */
export interface DshWorktreesLike {
  create?(
    agent: unknown,
    request?: { readonly name?: string; readonly from?: string; readonly fetch?: boolean },
    signal?: AbortSignal,
  ): Promise<{ readonly path: string; readonly branch: string; readonly baseCommit?: string; readonly repositoryRoot?: string }> | { readonly path: string; readonly branch: string; readonly baseCommit?: string; readonly repositoryRoot?: string }
  sessionState?(session: unknown): { readonly created?: { readonly path?: string } | null } | undefined
}

interface DshAgentPresetsLike {
  list?(): Promise<readonly { readonly id: string; readonly broken?: string }[]>
  resolve?(id?: string): Promise<{ readonly id: string; readonly broken?: string }>
  composedPreset?(agentCtx: unknown): string | undefined
  presetForSession?(session: unknown): string | null
}

interface DshPermissionPresetsLike {
  resolve?(name: string): { readonly sandbox?: string; readonly approval?: string }
  current?(session: unknown): string
  set?(session: unknown, name: string): unknown
  setPreset?(request: { readonly sessionId: string; readonly preset: string }): unknown
  readonly defaultPreset?: string
}

interface DshAgentsRegistryLike {
  get?(sessionId: string): unknown
  resume?(options: { readonly resumeSessionId: string }): Promise<unknown> | unknown
}

interface DshUsageStateLike {
  readonly turns: number
  readonly lastAssistantText?: string
}

/** Dependencies injected into DshAdapter. */
export interface DshAdapterDeps {
  readonly ctx: Context
  readonly config: Config
  readonly now?: () => number
  /** BotRecord.permissionMode lookup used as the worker permission ceiling. */
  readonly botPermission?: (botId: string) => Promise<string | undefined>
  /** Awaited usage projection snapshot for a worker session. */
  readonly readUsageState?: (sessionId: string) => Promise<DshUsageStateLike | undefined>
  /** TaskProjection Timeline adapter: observes `todo/write` and worker terminal reports. */
  readonly projection?: {
    observeTodoWrite(input: {
      readonly sessionId: string
      readonly todos: readonly { readonly content: string; readonly status: string }[]
      readonly seq: number
      readonly turn?: number
      readonly at?: number
      readonly botId?: string
      readonly workerRunId?: string
      readonly issueId?: string
    }): Promise<void>
    observeWorkerTerminal(input: {
      readonly workerRunId: string
      readonly botId: string
      readonly issueId?: string
      readonly sessionId?: string
      readonly status: 'succeeded' | 'failed' | 'dead' | 'canceled'
      readonly summary: string
      readonly evidence?: readonly WorkerEvidence[]
      readonly links?: readonly WorkerLink[]
      readonly at?: number
    }): Promise<void>
  }
  /**
   * Shared host-only `dsh-bots-worker` projection registration. Omitted
   * registers a private handle from `ctx` (tests, standalone use); the plugin
   * entry passes the plugin-owned registration.
   */
  readonly workerProjection?: Promise<WorkerProjectionHandle | undefined>
  /** Override for `git diff --stat` evidence capture in tests. */
  readonly gitDiffStat?: (worktree: string) => Promise<string | undefined>
  readonly nowMs?: () => number
}

/** Native worktree fallback codes the orchestrator retries through the gap adapter. */
export const WORKTREE_NATIVE_FALLBACK_CODES = ['worktree_native_rejected', 'worktree_native_unavailable'] as const

interface WaitWaiter {
  resolve(status: WorkerStatus): void
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isAgentLike(value: unknown): value is DshAgentLike {
  return isRecord(value) && typeof value.id === 'string' && value.id.length > 0
}

function agentFromValue(value: unknown): DshAgentLike | undefined {
  if (isAgentLike(value)) return value
  if (isRecord(value) && isAgentLike(value.agent)) return value.agent
  return undefined
}

function sessionIdFromValue(value: unknown): string | undefined {
  if (typeof value === 'string' && value.length > 0) return value
  if (isRecord(value)) {
    if (typeof value.sessionId === 'string' && value.sessionId.length > 0) return value.sessionId
    if (typeof value.id === 'string' && value.id.length > 0) return value.id
    const agent = agentFromValue(value)
    if (agent !== undefined) return agent.id
  }
  return undefined
}

function errorCodeOf(error: unknown): string | undefined {
  if (!isRecord(error)) return undefined
  const code = error.code
  return typeof code === 'string' ? code : undefined
}

function sessionIdOfSession(value: unknown): string | undefined {
  if (!isRecord(value)) return undefined
  if (typeof value.id === 'string' && value.id.length > 0) return value.id
  if (isRecord(value.header) && typeof value.header.id === 'string' && value.header.id.length > 0) return value.header.id
  return undefined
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

function isWider(requested: { readonly sandbox?: string; readonly approval?: string }, baseline: { readonly sandbox?: string; readonly approval?: string }): boolean {
  const reqSandbox = requested.sandbox === undefined ? 0 : SANDBOX_RANK[requested.sandbox] ?? 0
  const baseSandbox = baseline.sandbox === undefined ? 0 : SANDBOX_RANK[baseline.sandbox] ?? 0
  const reqApproval = requested.approval === undefined ? 0 : APPROVAL_RANK[requested.approval] ?? 0
  const baseApproval = baseline.approval === undefined ? 0 : APPROVAL_RANK[baseline.approval] ?? 0
  return reqSandbox > baseSandbox || reqApproval > baseApproval
}

function nowDefault(): number {
  return Date.now()
}

function isTerminalStatus(status: WorkerStatus): boolean {
  return status.state === 'succeeded' || status.state === 'failed' || status.state === 'canceled' || status.state === 'dead'
}

async function gitDiffStat(worktree: string): Promise<string | undefined> {
  return await new Promise<string | undefined>((resolve) => {
    let child: ReturnType<typeof spawn>
    try {
      child = spawn('git', ['-C', worktree, 'diff', '--stat'], {
        cwd: worktree,
        env: process.env,
        stdio: ['ignore', 'pipe', 'ignore'],
      })
    } catch {
      resolve(undefined)
      return
    }
    const chunks: Buffer[] = []
    let bytes = 0
    let settled = false
    const finish = (): void => {
      if (settled) return
      settled = true
      const text = Buffer.concat(chunks).toString('utf8').trim()
      resolve(text.length === 0 ? undefined : truncateSummaryBytes(text, 2000))
    }
    const timer = setTimeout(() => {
      try {
        child.kill('SIGTERM')
      } catch {
        // Process already gone.
      }
      finish()
    }, 5000)
    timer.unref?.()
    child.stdout?.on('data', (chunk: Buffer) => {
      if (bytes >= 4096) return
      const room = 4096 - bytes
      chunks.push(chunk.subarray(0, room))
      bytes += chunk.length
    })
    child.on('error', () => {
      clearTimeout(timer)
      finish()
    })
    child.on('close', () => {
      clearTimeout(timer)
      finish()
    })
  })
}

function extractLinks(summary: string): WorkerLink[] {
  const links: WorkerLink[] = []
  const seen = new Set<string>()
  const pattern = /https?:\/\/[^\s)\]>'"`]+/g
  let match: RegExpExecArray | null
  while ((match = pattern.exec(summary)) !== null && links.length < 5) {
    const url = match[0].replace(/[.,;:]$/, '')
    if (seen.has(url)) continue
    seen.add(url)
    const kind: WorkerLink['kind'] = /\/(pull|merge_requests|pr)\//.test(url) ? 'pr' : 'url'
    links.push({ kind, value: url })
  }
  return links
}

function classifyTurnError(reason: Record<string, unknown>): { readonly code: string; readonly message: string; readonly retryable: boolean } {
  const failure = isRecord(reason.error) ? reason.error : undefined
  const rawCode = typeof failure?.code === 'string' ? failure.code : 'worker_turn_error'
  const message = typeof failure?.message === 'string' && failure.message.length > 0 ? failure.message : 'worker turn failed'
  const normalized = rawCode.toLowerCase()
  const permanent = /(auth|invalid|permission|approval|forbidden|unauthor|bad[-_]?request|400|403|404|422)/.test(normalized)
  if (permanent) return { code: rawCode, message: truncateSummaryBytes(message, 512), retryable: false }
  return { code: rawCode, message: truncateSummaryBytes(message, 512), retryable: true }
}

function syntheticStopStatus(reason: string): WorkerStatus {
  if (reason === 'timeout') {
    return {
      state: 'failed',
      error: { code: WORKER_ERROR_CODES.timeout, message: 'worker timed out', retryable: true },
    }
  }
  if (reason === 'budget-exceeded') {
    return {
      state: 'failed',
      error: { code: WORKER_ERROR_CODES.budgetExceeded, message: 'worker stopped: budget exceeded', retryable: false },
    }
  }
  return { state: 'canceled', detail: truncateSummaryBytes(reason, 200) }
}

function branchNameFor(spec: WorkerSpec, ctx: WorkerAdapterStartContext): string | undefined {
  const explicit = spec.worktree?.branch
  if (typeof explicit === 'string' && explicit.trim().length > 0) return explicit.trim()
  const short = ctx.workerRunId.replace(/^wr_/, '').slice(0, 8)
  return short.length > 0 ? `worker-${short}` : undefined
}

/** DSH internal top-level worker session adapter (`dsh-session`). */
export class DshAdapter implements WorkerAdapter {
  readonly kind: WorkerAdapterKind = 'dsh-session'
  private readonly handleReady: Promise<WorkerProjectionHandle | undefined>
  private readonly ownsRegistration: boolean
  private readonly waiters = new Map<string, Set<WaitWaiter>>()
  private readonly stopReasons = new Map<string, string>()
  /** Terminal outcome decided by `stop()` (cancel/timeout/budget) until the turn/end commits. */
  private readonly stopOutcomes = new Map<string, WorkerStatus>()
  private readonly remoteSessions = new Map<string, boolean>()
  private readonly todoSeq = new Map<string, number>()
  /** Degraded fallback (no `sessionProjections`): last observed turn/end reason per session. */
  private readonly lastTurnEnd = new Map<string, Record<string, unknown>>()
  /** Degraded fallback: sessions started in this adapter lifetime and not yet ended. */
  private readonly degradedActive = new Set<string>()
  private readonly offSessionEvent: (() => void) | undefined
  private disposed = false

  /**
   * @param deps - plugin context, config, bot permission/usage lookups, optional projection registration.
   */
  constructor(private readonly deps: DshAdapterDeps) {
    void deps.now
    void deps.nowMs
    void nowDefault
    if (deps.workerProjection !== undefined) {
      this.ownsRegistration = false
      this.handleReady = Promise.resolve(deps.workerProjection).then(
        handle => handle,
        () => undefined,
      )
    } else {
      this.ownsRegistration = true
      this.handleReady = registerDshBotsWorkerProjection(deps.ctx)
    }
    const on = (deps.ctx as unknown as {
      readonly on?: (name: string, listener: (...args: unknown[]) => unknown, options?: unknown) => (() => void) | undefined
    }).on
    if (typeof on === 'function') {
      try {
        this.offSessionEvent = on.call(deps.ctx, 'session/event', (session: unknown, event: unknown) => {
          this.onSessionEvent(session, event)
        })
      } catch {
        this.offSessionEvent = undefined
      }
    }
  }

  /** Release the session event subscription, waiters, and a privately owned projection registration. */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    try {
      this.offSessionEvent?.()
    } catch {
      // Disposal continues.
    }
    for (const sessionId of [...this.waiters.keys()]) {
      this.resolveWaiters(sessionId, { state: 'canceled', detail: 'disposed' })
    }
    if (this.ownsRegistration) {
      void this.handleReady.then((handle) => {
        try {
          const result = handle?.dispose?.()
          if (result !== undefined && typeof (result as PromiseLike<unknown>).then === 'function') {
            void Promise.resolve(result).catch(() => undefined)
          }
        } catch {
          // Disposal continues.
        }
      })
    }
  }

  async detect(): Promise<WorkerDetectResult> {
    const missing: string[] = []
    const agents = getHostService<DshAgentsRegistryLike>(this.deps.ctx, 'agents')
    if (agents === undefined || typeof agents.get !== 'function') missing.push('agents')
    const controller = getHostService<DshSessionControllerLike>(this.deps.ctx, 'sessionController')
    if (controller === undefined || (typeof controller.create !== 'function' && typeof controller.createSession !== 'function')) {
      missing.push('sessionController')
    }
    const presets = getHostService<DshAgentPresetsLike>(this.deps.ctx, 'agentPresets')
    if (presets === undefined || (typeof presets.resolve !== 'function' && typeof presets.list !== 'function')) {
      missing.push('agentPresets')
    }
    if (missing.length > 0) {
      return { available: false, detail: `missing:${missing.join(',')}` }
    }
    const presetId = this.deps.config.workerPreset
    try {
      if (presets !== undefined && typeof presets.resolve === 'function') {
        const resolved = await presets.resolve(presetId)
        if (resolved.broken !== undefined) return { available: false, detail: `preset-broken:${presetId}` }
        if (resolved.id !== presetId) return { available: false, detail: `preset-missing:${presetId}` }
      } else if (presets !== undefined && typeof presets.list === 'function') {
        const rows = await presets.list()
        const row = rows.find(item => item.id === presetId)
        if (row === undefined) return { available: false, detail: `preset-missing:${presetId}` }
        if (row.broken !== undefined) return { available: false, detail: `preset-broken:${presetId}` }
      }
    } catch (error) {
      const code = errorCodeOf(error)
      return { available: false, detail: code === 'agent-preset/not-found' ? `preset-missing:${presetId}` : `preset-unavailable:${presetId}` }
    }
    const projection = await this.handleReady
    return {
      available: true,
      command: 'sessionController',
      detail: projection === undefined ? `preset:${presetId} projection:degraded` : `preset:${presetId}`,
    }
  }

  async start(spec: WorkerSpec, ctx: WorkerAdapterStartContext): Promise<WorkerHandle> {
    const controller = getHostService<DshSessionControllerLike>(this.deps.ctx, 'sessionController')
    if (controller === undefined) {
      throw new WorkerFailure(WORKER_ERROR_CODES.agentUnavailable, 'sessionController is unavailable', false)
    }
    const remoteHostId = ctx.hostId ?? 'local'
    const nativeStrategy = ctx.worktreeStrategy === 'dsh-worktrees'
    let worktreePath = ctx.worktree
    const worktrees = nativeStrategy ? getHostService<DshWorktreesLike>(this.deps.ctx, 'worktrees') : undefined
    if (nativeStrategy && (worktrees === undefined || typeof worktrees.create !== 'function')) {
      throw new WorkerFailure('worktree_native_unavailable', 'ctx.worktrees.create is unavailable', false)
    }
    let cwd: string
    if (nativeStrategy) {
      if (ctx.repo === undefined || ctx.repo.length === 0) {
        throw new WorkerFailure(WORKER_ERROR_CODES.invalidArgs, 'native worktree requires a repository path', false)
      }
      cwd = ctx.repo
    } else {
      cwd = ctx.worktree ?? ''
      if (cwd.length === 0) {
        throw new WorkerFailure(WORKER_ERROR_CODES.invalidArgs, 'worker session cwd is required', false)
      }
    }
    const workerPreset = this.deps.config.workerPreset
    let created: unknown
    try {
      if (typeof controller.create === 'function') {
        created = await controller.create({ cwd, agentPreset: workerPreset })
      } else if (typeof controller.createSession === 'function') {
        created = await controller.createSession({ cwd, agentPreset: workerPreset, reusable: () => false })
      } else {
        throw new WorkerFailure(WORKER_ERROR_CODES.agentUnavailable, 'sessionController.create is unavailable', false)
      }
    } catch (error) {
      if (error instanceof WorkerFailure) throw error
      const code = errorCodeOf(error)
      if (code === 'agent-preset/not-found' || code === 'agent-preset/invalid') {
        throw new WorkerFailure(WORKER_ERROR_CODES.agentUnavailable, `worker preset unavailable: ${workerPreset}`, false)
      }
      throw new WorkerFailure(WORKER_ERROR_CODES.agentUnavailable, `worker session creation failed: ${code ?? 'unknown'}`, false)
    }
    const sessionId = sessionIdFromValue(created)
    if (sessionId === undefined) {
      throw new WorkerFailure(WORKER_ERROR_CODES.agentUnavailable, 'worker session creation returned no session id', false)
    }
    const resolved = await this.resolveLive(controller, sessionId, agentFromValue(created))
    if (resolved.agent === undefined) {
      throw new WorkerFailure(WORKER_ERROR_CODES.agentUnavailable, `worker session "${sessionId}" could not be resolved`, false)
    }
    const agent = resolved.agent
    let worktreeAdapter: WorkerHandle['worktreeAdapter']
    if (nativeStrategy) {
      const name = branchNameFor(spec, ctx)
      try {
        const createdWorktree = await Promise.resolve(worktrees?.create?.(agent, {
          ...(name === undefined ? {} : { name }),
          ...(spec.worktree?.base === undefined ? {} : { from: spec.worktree.base }),
        }, ctx.signal))
        const path = createdWorktree !== undefined && typeof createdWorktree.path === 'string' && createdWorktree.path.length > 0
          ? createdWorktree.path
          : undefined
        if (path === undefined) throw new WorkerFailure('worktree_native_rejected', 'ctx.worktrees.create returned no path', false)
        worktreePath = path
        worktreeAdapter = 'dsh-worktrees'
      } catch (error) {
        if (error instanceof WorkerFailure) throw error
        const code = errorCodeOf(error)
        throw new WorkerFailure(
          'worktree_native_rejected',
          `ctx.worktrees.create failed: ${code ?? 'unknown'}`,
          false,
          { worktreeErrorCode: code ?? 'unknown' },
        )
      }
    } else if (ctx.repo !== undefined && ctx.worktreeStrategy === 'worktree-adapter') {
      worktreeAdapter = 'worktree-adapter'
    }
    if (remoteHostId !== 'local') {
      if (ctx.execHostHandle === undefined || ctx.remoteCwd === undefined) {
        throw new WorkerFailure(
          WORKER_ERROR_CODES.execHostUnavailable,
          'remote worker session requires an execution-host handle and remote workspace directory',
          false,
        )
      }
      try {
        await applyRemoteSessionPlacement(this.deps.ctx, agent, ctx.execHostHandle, ctx.remoteCwd, ctx.signal)
      } catch (error) {
        const mapped = mapExecHostFailure(error)
        if (mapped !== undefined) {
          const info = execHostFailureToWorkerInfo(mapped)
          throw new WorkerFailure(info.code, info.message, info.retryable)
        }
        const code = errorCodeOf(error) ?? WORKER_ERROR_CODES.execHostUnavailable
        throw new WorkerFailure(code, `remote worker session placement failed: ${error instanceof Error ? error.message : 'unknown'}`, false)
      }
    }
    if (spec.model !== undefined) {
      await this.applyModel(spec, controller, sessionId, agent)
    }
    const permissionSnapshot = await this.applyPermission(spec, ctx, sessionId, agent)
    const prompt = buildWorkerTaskPrompt(spec)
    const message = createUserMessage({
      content: [{ type: 'text', text: prompt }],
      source: { kind: 'dsh-bots-worker' },
    })
    if (typeof agent.followup !== 'function') {
      throw new WorkerFailure(WORKER_ERROR_CODES.agentUnavailable, 'worker agent does not support followup', false)
    }
    const effectiveWorktree = remoteHostId !== 'local'
      ? (ctx.remoteCwd ?? worktreePath ?? cwd)
      : (worktreePath ?? cwd)
    const handle: WorkerHandle = {
      externalId: sessionId,
      sessionId,
      workerRunId: ctx.workerRunId,
      botId: ctx.botId,
      ...(spec.issueId === undefined ? {} : { issueId: spec.issueId }),
      worktree: effectiveWorktree,
      ...(worktreeAdapter === undefined ? {} : { worktreeAdapter }),
      ...(permissionSnapshot === undefined ? {} : { permissionSnapshot }),
    }
    this.remoteSessions.set(sessionId, remoteHostId !== 'local')
    this.degradedActive.add(sessionId)
    this.worktrees.set(sessionId, effectiveWorktree)
    this.identities.set(sessionId, {
      botId: ctx.botId,
      ...(handle.workerRunId === undefined ? {} : { workerRunId: handle.workerRunId }),
      ...(handle.issueId === undefined ? {} : { issueId: handle.issueId }),
    })
    try {
      await Promise.resolve(agent.followup(message))
    } catch (error) {
      const info = toWorkerErrorInfo(error)
      this.resolveWaiters(sessionId, { state: 'failed', error: { ...info, message: truncateSummaryBytes(info.message, 512) } })
      throw new WorkerFailure(info.code, info.message, info.retryable)
    }
    return handle
  }

  async send(handle: WorkerHandle, input: { readonly kind: 'steer'; readonly text: string }): Promise<void> {
    const sessionId = handle.sessionId ?? handle.externalId
    const controller = getHostService<DshSessionControllerLike>(this.deps.ctx, 'sessionController')
    const resolved = await this.resolveLive(controller, sessionId, undefined)
    if (resolved.agent === undefined) {
      throw new WorkerFailure('worker_not_active', 'worker session is not live', false)
    }
    const text = truncateSummaryBytes(input.text, 8192)
    const message = createUserMessage({
      content: [{ type: 'text', text }],
      source: { kind: 'dsh-bots-worker' },
    })
    try {
      if (resolved.agent.status === 'running' && typeof resolved.agent.steer === 'function') {
        await Promise.resolve(resolved.agent.steer(message))
      } else if (typeof resolved.agent.followup === 'function') {
        await Promise.resolve(resolved.agent.followup(message))
      } else {
        throw new WorkerFailure('worker_not_active', 'worker agent supports neither steer nor followup', false)
      }
    } catch (error) {
      if (error instanceof WorkerFailure) throw error
      const info = toWorkerErrorInfo(error)
      throw new WorkerFailure(info.code, info.message, info.retryable)
    }
  }

  async stop(handle: WorkerHandle, reason: string): Promise<void> {
    const sessionId = handle.sessionId ?? handle.externalId
    this.stopReasons.set(sessionId, reason)
    const outcome = syntheticStopStatus(reason)
    this.stopOutcomes.set(sessionId, outcome)
    const controller = getHostService<DshSessionControllerLike>(this.deps.ctx, 'sessionController')
    const resolved = await this.resolveLive(controller, sessionId, undefined)
    if (resolved.agent !== undefined && typeof resolved.agent.cancel === 'function') {
      const cause = { kind: 'hook' as const, reason: truncateSummaryBytes(reason, 200) }
      try {
        await Promise.resolve(resolved.agent.cancel(cause))
      } catch (error) {
        const info = toWorkerErrorInfo(error)
        this.resolveWaiters(sessionId, { state: 'failed', error: { ...info, message: truncateSummaryBytes(info.message, 512) } })
        return
      }
    }
    this.degradedActive.delete(sessionId)
    // Waiters that were awaiting this turn settle with the stop classification
    // (the later turn/end notification is ignored once no waiter remains).
    this.resolveWaiters(sessionId, outcome)
  }

  async status(handle: WorkerHandle): Promise<WorkerStatus> {
    const sessionId = handle.sessionId ?? handle.externalId
    const agents = getHostService<DshAgentsRegistryLike>(this.deps.ctx, 'agents')
    const live = agents?.get?.(sessionId)
    const controller = getHostService<DshSessionControllerLike>(this.deps.ctx, 'sessionController')
    const resolved = await this.resolveLive(controller, sessionId, agentFromValue(live))
    return await this.statusFromObservation(sessionId, resolved.agent)
  }

  async attach(ref: { readonly sessionId?: string; readonly workerId?: string }): Promise<WorkerHandle | undefined> {
    const sessionId = ref.sessionId ?? ref.workerId
    if (sessionId === undefined || sessionId.length === 0) return undefined
    const agents = getHostService<DshAgentsRegistryLike>(this.deps.ctx, 'agents')
    const controller = getHostService<DshSessionControllerLike>(this.deps.ctx, 'sessionController')
    let agent = agentFromValue(agents?.get?.(sessionId))
    if (agent === undefined) {
      const resolved = await this.resolveViaController(controller, sessionId)
      agent = resolved.agent
      if (agent === undefined && resolved.errorCode === 'session/not-found' && agents !== undefined && typeof agents.resume === 'function') {
        try {
          const resumed = await agents.resume({ resumeSessionId: sessionId })
          agent = agentFromValue(resumed)
        } catch {
          agent = undefined
        }
      }
    }
    if (agent === undefined) return undefined
    const cwd = agent.session?.header?.cwd
    return {
      externalId: sessionId,
      sessionId,
      ...(cwd === undefined ? {} : { worktree: cwd }),
    }
  }

  async wait(handle: WorkerHandle, options: WorkerWaitOptions): Promise<WorkerStatus> {
    const sessionId = handle.sessionId ?? handle.externalId
    const current = await this.status(handle)
    if (isTerminalStatus(current)) return current
    if (options.signal.aborted) return await this.onWaitAborted(handle, options)
    let settled = false
    let resolveOnce!: (status: WorkerStatus) => void
    const promise = new Promise<WorkerStatus>((resolve) => {
      resolveOnce = (status) => {
        if (settled) return
        settled = true
        resolve(status)
      }
    })
    const waiter: WaitWaiter = { resolve: (status) => { cleanup(); resolveOnce(status) } }
    let set = this.waiters.get(sessionId)
    if (set === undefined) {
      set = new Set()
      this.waiters.set(sessionId, set)
    }
    set.add(waiter)
    const onAbort = (): void => {
      void this.onWaitAborted(handle, options).then((status) => { waiter.resolve(status) })
    }
    const cleanup = (): void => {
      options.signal.removeEventListener('abort', onAbort)
      const currentSet = this.waiters.get(sessionId)
      if (currentSet !== undefined) {
        currentSet.delete(waiter)
        if (currentSet.size === 0) this.waiters.delete(sessionId)
      }
    }
    options.signal.addEventListener('abort', onAbort, { once: true })
    // The turn may have ended between the first status read and registration.
    void (async () => {
      try {
        const again = await this.status(handle)
        if (isTerminalStatus(again)) waiter.resolve(again)
      } catch {
        // Re-check failure leaves the waiter to the next turn/end or abort.
      }
    })()
    return await promise
  }

  private async onWaitAborted(handle: WorkerHandle, _options: WorkerWaitOptions): Promise<WorkerStatus> {
    const sessionId = handle.sessionId ?? handle.externalId
    const current = await this.status(handle)
    if (isTerminalStatus(current)) return current
    const status = syntheticStopStatus(this.stopReasons.get(sessionId) ?? 'aborted')
    this.resolveWaiters(sessionId, status)
    return status
  }

  private onSessionEvent(session: unknown, event: unknown): void {
    if (this.disposed) return
    if (!isRecord(event)) return
    const sessionId = sessionIdOfSession(session)
    if (sessionId === undefined) return
    if (event.type === 'todo/write') {
      this.onTodoWrite(sessionId, event)
      return
    }
    if (event.type !== 'turn/end') return
    const data = isRecord(event.data) ? event.data : {}
    const reason = isRecord(data.reason) ? data.reason : { kind: 'completed' }
    this.lastTurnEnd.set(sessionId, reason)
    this.degradedActive.delete(sessionId)
    this.stopOutcomes.delete(sessionId)
    const waiters = this.waiters.get(sessionId)
    if (waiters === undefined || waiters.size === 0) return
    void this.flushWaiters(sessionId, session, reason).catch(() => undefined)
  }

  /** Resolve waiting `wait()` calls once a turn/end commits, deriving status from the projection. */
  private async flushWaiters(sessionId: string, session: unknown, reason: Record<string, unknown>): Promise<void> {
    const handleReady = await this.handleReady
    let status: WorkerStatus | undefined
    if (handleReady !== undefined) {
      try {
        const state = handleReady.stateOf(session)
        status = await this.statusFromState(sessionId, state)
      } catch {
        status = undefined
      }
    }
    if (status === undefined) {
      // Degraded path: classify the turn/end reason directly from the event.
      status = await this.statusFromTurnEnd(sessionId, reason)
    }
    this.resolveWaiters(sessionId, status)
  }

  private resolveWaiters(sessionId: string, status: WorkerStatus): void {
    const set = this.waiters.get(sessionId)
    if (set === undefined) return
    this.waiters.delete(sessionId)
    for (const waiter of [...set]) waiter.resolve(status)
  }

  /**
   * Build a WorkerStatus from the folded `dsh-bots-worker` state.
   * @param sessionId - worker session id.
   * @param state - folded projection state.
   * @param agentStatus - live agent status for an idle-projected session.
   * @param allowUsageReconcile - whether an idle session without a turn may read the usage projection.
   * @returns the derived status.
   */
  private async statusFromState(
    sessionId: string,
    state: DshBotsWorkerState,
    agentStatus?: 'idle' | 'running',
    allowUsageReconcile = false,
  ): Promise<WorkerStatus> {
    if (state.phase === 'running') return { state: 'running' }
    if (state.phase === 'idle') {
      if (allowUsageReconcile) return await this.reconcileFromUsage(sessionId)
      return { state: agentStatus === 'running' ? 'running' : 'waiting', detail: 'reconciled' }
    }
    const reason: Record<string, unknown> = {
      kind: state.lastTurnKind ?? 'completed',
      ...(state.lastTurnErrorCode === undefined && state.lastTurnErrorMessage === undefined
        ? {}
        : {
          error: {
            ...(state.lastTurnErrorCode === undefined ? {} : { code: state.lastTurnErrorCode }),
            ...(state.lastTurnErrorMessage === undefined ? {} : { message: state.lastTurnErrorMessage }),
          },
        }),
      ...(state.abortedCause === undefined && state.abortedReason === undefined
        ? {}
        : {
          reason: {
            ...(state.abortedCause === undefined ? {} : { kind: state.abortedCause }),
            ...(state.abortedReason === undefined ? {} : { reason: state.abortedReason }),
          },
        }),
    }
    return await this.statusFromTurnEnd(sessionId, reason, state.abortedReason)
  }

  /** Idle session reconcile: classify from the DSH usage projection. */
  private async reconcileFromUsage(sessionId: string): Promise<WorkerStatus> {
    const usage = await this.deps.readUsageState?.(sessionId)
    if (usage !== undefined && usage.turns > 0) {
      const summary = usage.lastAssistantText !== undefined && usage.lastAssistantText.trim().length > 0
        ? truncateSummaryBytes(usage.lastAssistantText.trim(), WORKER_SUMMARY_MAX_BYTES)
        : ''
      if (summary.length > 0) {
        return { state: 'succeeded', detail: 'reconciled', result: normalizeWorkerResult({ status: 'succeeded', summary }) }
      }
      return {
        state: 'failed',
        detail: 'reconciled',
        error: { code: WORKER_ERROR_CODES.interrupted, message: 'worker turn ended without assistant output', retryable: true },
      }
    }
    return { state: 'waiting', detail: 'reconciled' }
  }

  private async statusFromTurnEnd(
    sessionId: string,
    reason: Record<string, unknown>,
    abortedReasonFallback?: string,
  ): Promise<WorkerStatus> {
    const reasonKind = typeof reason.kind === 'string' ? reason.kind : 'completed'
    if (reasonKind === 'aborted') {
      const nested = isRecord(reason.reason) ? reason.reason : undefined
      const cause = typeof nested?.kind === 'string' ? nested.kind : undefined
      const hookReason = typeof nested?.reason === 'string' && nested.reason.length > 0
        ? nested.reason
        : abortedReasonFallback
      const stopReason = this.stopReasons.get(sessionId) ?? (cause === 'hook' ? hookReason : undefined)
      if (stopReason !== undefined) return syntheticStopStatus(stopReason)
      if (cause === 'disposed') {
        return {
          state: 'failed',
          error: { code: WORKER_ERROR_CODES.interrupted, message: 'worker session disposed', retryable: true },
        }
      }
      return {
        state: 'failed',
        error: { code: 'aborted', message: 'worker turn aborted', retryable: true },
      }
    }
    if (reasonKind === 'error') {
      const info = classifyTurnError(reason)
      return {
        state: 'failed',
        error: { code: info.code, message: truncateSummaryBytes(info.message, 512), retryable: info.retryable },
      }
    }
    if (reasonKind === 'interrupted' || reasonKind === 'forked' || reasonKind === 'blocked') {
      return {
        state: 'failed',
        error: {
          code: reasonKind === 'interrupted' ? WORKER_ERROR_CODES.interrupted : reasonKind,
          message: `worker turn ended: ${reasonKind}`,
          retryable: reasonKind === 'interrupted',
        },
      }
    }
    if (reasonKind === 'max-tokens') {
      const summary = await this.buildSummary(sessionId)
      if (summary.length > 0) {
        const result = normalizeWorkerResult({ status: 'succeeded', summary, evidence: await this.evidenceFor(sessionId), links: extractLinks(summary) })
        return { state: 'succeeded', detail: 'max-tokens', result }
      }
      return {
        state: 'failed',
        error: { code: 'max-tokens', message: 'worker hit max tokens without output', retryable: false },
      }
    }
    if (reasonKind === 'completed') {
      const summary = await this.buildSummary(sessionId)
      const text = summary.length > 0 ? summary : 'worker completed'
      const result = normalizeWorkerResult({
        status: 'succeeded',
        summary: text,
        evidence: await this.evidenceFor(sessionId),
        links: extractLinks(text),
      })
      return { state: 'succeeded', result }
    }
    return {
      state: 'failed',
      error: { code: reasonKind, message: `worker turn ended: ${reasonKind}`, retryable: true },
    }
  }

  /**
   * Derive status for one session from the projection, with the minimal
   * last-turn-end fallback when `sessionProjections` is unavailable.
   */
  private async statusFromObservation(sessionId: string, agent: DshAgentLike | undefined): Promise<WorkerStatus> {
    const stopped = this.stopOutcomes.get(sessionId)
    if (stopped !== undefined) return stopped
    const handle = await this.handleReady
    if (handle !== undefined && agent?.session !== undefined) {
      try {
        const state = handle.stateOf(agent.session)
        return await this.statusFromState(sessionId, state, agent.status, true)
      } catch {
        // Fall through to the degraded observation path.
      }
    }
    if (handle === undefined) {
      const last = this.lastTurnEnd.get(sessionId)
      if (last !== undefined) return await this.statusFromTurnEnd(sessionId, last)
      if (this.degradedActive.has(sessionId)) {
        return { state: agent?.status === 'running' ? 'running' : 'running', detail: 'degraded' }
      }
      if (agent !== undefined) return await this.reconcileFromUsage(sessionId)
    }
    if (agent === undefined) {
      return {
        state: 'failed',
        error: { code: 'worker_session_lost', message: 'worker session is not available', retryable: true },
      }
    }
    return { state: agent.status === 'running' ? 'running' : 'waiting', detail: 'reconciled' }
  }

  /**
   * Project one `todo/write` snapshot into Matter ISS Timeline steps. The
   * writeSeq is the session-log `seq` of the event (fallback: a per-session
   * monotonic counter), so each snapshot is a distinct last-wins batch.
   * Fire-and-forget: projection failures never disturb the worker session.
   */
  private onTodoWrite(sessionId: string, event: Record<string, unknown>): void {
    const projection = this.deps.projection
    if (projection === undefined) return
    const data = isRecord(event.data) ? event.data : undefined
    const rawTodos = data !== undefined && Array.isArray(data.todos) ? data.todos : undefined
    if (rawTodos === undefined) return
    const todos = rawTodos
      .filter((item): item is { readonly content: string; readonly status: string } =>
        isRecord(item) && typeof item.content === 'string' && typeof item.status === 'string')
      .map(item => ({ content: item.content, status: item.status }))
    const seq = typeof event.seq === 'number' && Number.isFinite(event.seq) ? Math.trunc(event.seq) : undefined
    const fallbackSeq = (this.todoSeq.get(sessionId) ?? 0) + 1
    if (seq === undefined) this.todoSeq.set(sessionId, fallbackSeq)
    const identity = this.identityFor(sessionId)
    const at = typeof event.time === 'number' && Number.isFinite(event.time) ? event.time : this.deps.now?.()
    void projection.observeTodoWrite({
      sessionId,
      todos,
      seq: seq ?? fallbackSeq,
      ...(typeof data?.turn === 'number' && Number.isFinite(data.turn) ? { turn: Math.trunc(data.turn) } : {}),
      ...(at === undefined ? {} : { at }),
      ...(identity.botId === undefined ? {} : { botId: identity.botId }),
      ...(identity.workerRunId === undefined ? {} : { workerRunId: identity.workerRunId }),
      ...(identity.issueId === undefined ? {} : { issueId: identity.issueId }),
    }).catch(() => undefined)
  }

  /** Session attribution recorded at start (workerRunId/botId/issueId) for todo projection. */
  private readonly identities = new Map<string, { readonly botId: string; readonly workerRunId?: string; readonly issueId?: string }>()

  private identityFor(sessionId: string): { readonly botId?: string; readonly workerRunId?: string; readonly issueId?: string } {
    return this.identities.get(sessionId) ?? {}
  }

  private async buildSummary(sessionId: string): Promise<string> {
    const usage = await this.deps.readUsageState?.(sessionId)
    if (usage?.lastAssistantText !== undefined && usage.lastAssistantText.trim().length > 0) {
      return truncateSummaryBytes(usage.lastAssistantText.trim(), WORKER_SUMMARY_MAX_BYTES)
    }
    return ''
  }

  private async evidenceFor(sessionId: string): Promise<WorkerEvidence[] | undefined> {
    if (this.remoteSessions.get(sessionId) === true) return undefined
    const worktree = this.worktrees.get(sessionId)
    if (worktree === undefined) return undefined
    const stat = this.deps.gitDiffStat !== undefined
      ? await this.deps.gitDiffStat(worktree)
      : await gitDiffStat(worktree)
    if (stat === undefined || stat.length === 0) return undefined
    return [{ kind: 'command', ref: 'git diff --stat', note: truncateSummaryBytes(stat, 2000) }]
  }

  private readonly worktrees = new Map<string, string>()

  private async resolveViaController(controller: DshSessionControllerLike | undefined, sessionId: string): Promise<{ readonly agent?: DshAgentLike; readonly error?: unknown; readonly errorCode?: string }> {
    if (controller !== undefined && typeof controller.resolveAgent === 'function') {
      try {
        const result = await controller.resolveAgent(sessionId)
        if (isRecord(result) && 'error' in result) {
          return { error: result.error, ...(errorCodeOf(result.error) === undefined ? {} : { errorCode: errorCodeOf(result.error) as string }) }
        }
        const agent = agentFromValue(result)
        return agent === undefined ? {} : { agent }
      } catch (error) {
        const code = errorCodeOf(error)
        return { error, ...(code === undefined ? {} : { errorCode: code }) }
      }
    }
    return {}
  }

  private async resolveLive(
    controller: DshSessionControllerLike | undefined,
    sessionId: string,
    hint: DshAgentLike | undefined,
  ): Promise<{ readonly agent?: DshAgentLike }> {
    if (hint !== undefined) return { agent: hint }
    const agents = getHostService<DshAgentsRegistryLike>(this.deps.ctx, 'agents')
    const live = agents?.get?.(sessionId)
    if (isAgentLike(live)) return { agent: live }
    const resolved = await this.resolveViaController(controller, sessionId)
    return resolved.agent === undefined ? {} : { agent: resolved.agent }
  }

  private async applyModel(
    spec: WorkerSpec,
    controller: DshSessionControllerLike,
    sessionId: string,
    agent: DshAgentLike,
  ): Promise<void> {
    const requested = spec.model
    if (requested === undefined) return
    let provider = requested.provider
    let model = requested.model
    let reasoningEffort = requested.reasoningEffort
    if (provider === undefined && model !== undefined && model.includes('/')) {
      const slash = model.indexOf('/')
      const head = model.slice(0, slash)
      const tail = model.slice(slash + 1)
      if (head.length > 0 && tail.length > 0) {
        provider = head
        model = tail
      }
    }
    if (provider === undefined || model === undefined) {
      let current: { readonly provider?: string; readonly model?: string; readonly reasoningEffort?: string } | undefined
      try {
        current = agent.model?.current?.()
      } catch {
        current = undefined
      }
      provider ??= current?.provider
      model ??= current?.model
      reasoningEffort ??= current?.reasoningEffort
    }
    if (provider === undefined || model === undefined || provider.length === 0 || model.length === 0) {
      throw new WorkerFailure('model_route_unresolved', 'worker model selection requires provider and model', false)
    }
    const selection = {
      provider,
      model,
      ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
    }
    try {
      if (agent.model !== undefined && typeof agent.model.select === 'function') {
        await Promise.resolve(agent.model.select(selection))
      } else if (typeof controller.selectModel === 'function') {
        await controller.selectModel({ sessionId, ...selection })
      } else {
        throw new WorkerFailure('model_selection_unavailable', 'no model selection surface is available', false)
      }
    } catch (error) {
      if (error instanceof WorkerFailure) throw error
      const code = errorCodeOf(error) ?? 'model_selection_failed'
      throw new WorkerFailure('model_selection_failed', `model selection failed: ${code}`, false)
    }
  }

  private async applyPermission(
    spec: WorkerSpec,
    ctx: WorkerAdapterStartContext,
    sessionId: string,
    agent: DshAgentLike,
  ): Promise<WorkerPermissionSnapshot | undefined> {
    const presets = getHostService<DshPermissionPresetsLike>(this.deps.ctx, 'permissionPresets')
    const session = (agent as { readonly session?: unknown }).session
    if (presets === undefined) {
      if (spec.permissionMode !== undefined) {
        throw new WorkerFailure('permission_presets_unavailable', 'permissionPresets service is unavailable', false)
      }
      return ctx.permissionSnapshot ?? {
        preset: this.deps.config.defaultPermissionMode ?? 'host-default',
        sandbox: 'host-default',
        approval: 'host-default',
      }
    }
    const botPermission = await this.deps.botPermission?.(ctx.botId)
    let sessionCurrent: string | undefined
    try {
      sessionCurrent = typeof presets.current === 'function' ? presets.current(session) : undefined
    } catch {
      sessionCurrent = undefined
    }
    const baselineName = botPermission ?? this.deps.config.defaultPermissionMode ?? sessionCurrent ?? presets.defaultPreset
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
      throw new WorkerFailure('permission_preset_unknown', `unknown permission preset "${spec.permissionMode}"`, false)
    }
    if (spec.permissionMode !== undefined && baselineSpec !== undefined && effectiveSpec !== undefined && effectiveName !== undefined
      && isWider(effectiveSpec, baselineSpec)) {
      effectiveName = baselineName
      effectiveSpec = baselineSpec
    }
    if (effectiveName !== undefined && effectiveName.length > 0 && effectiveName !== sessionCurrent) {
      try {
        if (typeof presets.set === 'function') {
          await Promise.resolve(presets.set(session, effectiveName))
        } else if (typeof presets.setPreset === 'function') {
          await Promise.resolve(presets.setPreset({ sessionId, preset: effectiveName }))
        } else if (spec.permissionMode !== undefined) {
          throw new WorkerFailure('permission_presets_unavailable', 'permissionPresets cannot apply a preset', false)
        }
      } catch (error) {
        if (error instanceof WorkerFailure) throw error
        const code = errorCodeOf(error) ?? 'permission_apply_failed'
        throw new WorkerFailure('permission_apply_failed', `permission preset application failed: ${code}`, false)
      }
    }
    if (effectiveName === undefined || effectiveName.length === 0) return ctx.permissionSnapshot
    return {
      preset: effectiveName,
      sandbox: effectiveSpec?.sandbox ?? 'host-default',
      approval: effectiveSpec?.approval ?? 'host-default',
    }
  }
}
