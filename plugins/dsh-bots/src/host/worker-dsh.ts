/**
 * DshAdapter (`dsh-session`): first-phase worker execution through an
 * independent top-level DSH session using the configured worker preset
 * (default `matter-worker`), cwd = managed worktree, permission snapshot
 * narrowed through `permissionPresets`, bounded task delivery via
 * `agent.followup`, steering/stop, durable `turn/end` settlement, and
 * restart reconciliation through `sessionId` + `attach/status`.
 */
import { spawn } from 'node:child_process'
import type { Context } from '@deepseek-ai/cordis'
import { createUserMessage, type ContextFormed } from '@deepseek-ai/dsh-llm'
import { truncateSummaryBytes, type ActivityUsageRecord } from './activity.ts'
import type { Config } from './config.ts'
import { getHostService } from './home-session.ts'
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
  type WorkerResult,
  type WorkerSpec,
  type WorkerState,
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

/** Structural sessionController surface (installed DSH 0.4.0-alpha.1). */
interface DshSessionControllerLike {
  create?(request: {
    readonly cwd: string
    readonly agentPreset?: string
    readonly sessionId?: string
  }): Promise<unknown> | unknown
  createSession?(request: {
    readonly cwd: string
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
  /** Override for `git diff --stat` evidence capture in tests. */
  readonly gitDiffStat?: (worktree: string) => Promise<string | undefined>
  readonly nowMs?: () => number
}

interface WorkerRecord {
  readonly handle: WorkerHandle
  readonly sessionId: string
  state: WorkerState
  detail?: string
  result?: WorkerResult
  error?: WorkerStatus['error']
  stopReason?: string
  finishing: boolean
  readonly waiters: Array<(status: WorkerStatus) => void>
  promise: Promise<WorkerStatus>
  resolve: (status: WorkerStatus) => void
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

function isTerminalState(state: WorkerState): boolean {
  return state === 'succeeded' || state === 'failed' || state === 'canceled' || state === 'dead'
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

/** DSH internal top-level worker session adapter (`dsh-session`). */
export class DshAdapter implements WorkerAdapter {
  readonly kind: WorkerAdapterKind = 'dsh-session'
  private readonly records = new Map<string, WorkerRecord>()
  private readonly offSessionEvent: (() => void) | undefined

  /**
   * @param deps - plugin context, config, bot permission/usage lookups.
   */
  constructor(private readonly deps: DshAdapterDeps) {
    void deps.now
    void deps.nowMs
    void nowDefault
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

  /** Release the session event subscription. */
  dispose(): void {
    try {
      this.offSessionEvent?.()
    } catch {
      // Disposal continues.
    }
    for (const record of this.records.values()) {
      if (record.state !== 'succeeded' && record.state !== 'failed' && record.state !== 'canceled' && record.state !== 'dead') {
        record.state = 'canceled'
        record.detail = 'disposed'
        record.resolve({ state: 'canceled', detail: 'disposed' })
        for (const waiter of record.waiters) waiter({ state: 'canceled', detail: 'disposed' })
        record.waiters.length = 0
      }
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
    return { available: true, command: 'sessionController', detail: `preset:${presetId}` }
  }

  async start(spec: WorkerSpec, ctx: WorkerAdapterStartContext): Promise<WorkerHandle> {
    const controller = getHostService<DshSessionControllerLike>(this.deps.ctx, 'sessionController')
    if (controller === undefined) {
      throw new WorkerFailure(WORKER_ERROR_CODES.agentUnavailable, 'sessionController is unavailable', false)
    }
    const cwd = ctx.worktree
    if (cwd === undefined || cwd.length === 0) {
      throw new WorkerFailure(WORKER_ERROR_CODES.invalidArgs, 'worker session cwd is required', false)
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
    const handle: WorkerHandle = {
      externalId: sessionId,
      sessionId,
      worktree: cwd,
      ...(permissionSnapshot === undefined ? {} : { permissionSnapshot }),
    }
    const record = this.createRecord(handle, sessionId)
    try {
      await Promise.resolve(agent.followup(message))
    } catch (error) {
      const info = toWorkerErrorInfo(error)
      this.finish(record, 'failed', { error: { ...info, message: truncateSummaryBytes(info.message, 512) } })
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
    const record = this.records.get(sessionId)
    if (record !== undefined && (record.state === 'succeeded' || record.state === 'failed' || record.state === 'canceled' || record.state === 'dead')) {
      // A followup on an idle worker opens a new turn; track it as running again.
      if (resolved.agent.status !== 'running') {
        const next = this.createRecord(handle, sessionId)
        void next
      }
    }
  }

  async stop(handle: WorkerHandle, reason: string): Promise<void> {
    const sessionId = handle.sessionId ?? handle.externalId
    const record = this.records.get(sessionId)
    if (record !== undefined) record.stopReason = reason
    const controller = getHostService<DshSessionControllerLike>(this.deps.ctx, 'sessionController')
    const resolved = await this.resolveLive(controller, sessionId, undefined)
    if (resolved.agent !== undefined && typeof resolved.agent.cancel === 'function') {
      const cause = { kind: 'hook' as const, reason: truncateSummaryBytes(reason, 200) }
      try {
        await Promise.resolve(resolved.agent.cancel(cause))
      } catch (error) {
        if (record !== undefined) {
          const info = toWorkerErrorInfo(error)
          this.finish(record, 'failed', { error: { ...info, message: truncateSummaryBytes(info.message, 512) } })
        }
        return
      }
    }
    if (record !== undefined && !record.finishing && record.state !== 'succeeded' && record.state !== 'failed' && record.state !== 'canceled' && record.state !== 'dead') {
      const status = this.syntheticStopStatus(reason)
      this.finish(record, status.state, {
        ...(status.error === undefined ? {} : { error: status.error }),
        ...(status.result === undefined ? {} : { result: status.result }),
      })
    }
  }

  async status(handle: WorkerHandle): Promise<WorkerStatus> {
    const sessionId = handle.sessionId ?? handle.externalId
    const record = this.records.get(sessionId)
    if (record !== undefined) {
      if (record.state === 'succeeded' || record.state === 'failed' || record.state === 'canceled' || record.state === 'dead') {
        return this.statusOfRecord(record)
      }
      return { state: record.state, ...(record.detail === undefined ? {} : { detail: record.detail }) }
    }
    // Restart reconciliation: inspect the persisted/live session and its usage projection.
    const agents = getHostService<DshAgentsRegistryLike>(this.deps.ctx, 'agents')
    const live = agents?.get?.(sessionId)
    const controller = getHostService<DshSessionControllerLike>(this.deps.ctx, 'sessionController')
    const resolved = await this.resolveLive(controller, sessionId, agentFromValue(live))
    if (resolved.agent === undefined) {
      return {
        state: 'failed',
        error: { code: 'worker_session_lost', message: 'worker session is not available', retryable: true },
      }
    }
    const usage = await this.deps.readUsageState?.(sessionId)
    if (usage !== undefined && usage.turns > 0) {
      const summary = usage.lastAssistantText !== undefined && usage.lastAssistantText.trim().length > 0
        ? truncateSummaryBytes(usage.lastAssistantText.trim(), WORKER_SUMMARY_MAX_BYTES)
        : ''
      if (summary.length > 0) {
        return {
          state: 'succeeded',
          detail: 'reconciled',
          result: normalizeWorkerResult({ status: 'succeeded', summary }),
        }
      }
      return {
        state: 'failed',
        detail: 'reconciled',
        error: { code: WORKER_ERROR_CODES.interrupted, message: 'worker turn ended without assistant output', retryable: true },
      }
    }
    return { state: resolved.agent.status === 'running' ? 'running' : 'waiting', detail: 'reconciled' }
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
    let record = this.records.get(sessionId)
    if (record === undefined) {
      // Recreated after restart: derive status and wrap in a record for later stop/send.
      const status = await this.status(handle)
      if (status.state === 'succeeded' || status.state === 'failed' || status.state === 'canceled' || status.state === 'dead') {
        return status
      }
      record = this.createRecord(handle, sessionId)
      record.state = status.state
      if (status.detail !== undefined) record.detail = status.detail
    }
    if (record.state === 'succeeded' || record.state === 'failed' || record.state === 'canceled' || record.state === 'dead') {
      return this.statusOfRecord(record)
    }
    if (options.signal.aborted) {
      return await this.onWaitAborted(record, options)
    }
    return await new Promise<WorkerStatus>((resolve) => {
      const onAbort = (): void => {
        void this.onWaitAborted(record, options).then((status) => {
          cleanup()
          resolve(status)
        })
      }
      const cleanup = (): void => {
        options.signal.removeEventListener('abort', onAbort)
      }
      options.signal.addEventListener('abort', onAbort, { once: true })
      void record.promise.then((status) => {
        cleanup()
        resolve(status)
      })
    })
  }

  private async onWaitAborted(record: WorkerRecord, _options: WorkerWaitOptions): Promise<WorkerStatus> {
    if (record.state === 'succeeded' || record.state === 'failed' || record.state === 'canceled' || record.state === 'dead') {
      return this.statusOfRecord(record)
    }
    // Give the in-flight turn/end a microtask window before synthesizing.
    await Promise.resolve()
    if (isTerminalState(record.state)) {
      return this.statusOfRecord(record)
    }
    const status = this.syntheticStopStatus(record.stopReason ?? 'aborted')
    this.finish(record, status.state, {
      ...(status.error === undefined ? {} : { error: status.error }),
      ...(status.result === undefined ? {} : { result: status.result }),
    })
    return status
  }

  private syntheticStopStatus(reason: string): WorkerStatus {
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

  private createRecord(handle: WorkerHandle, sessionId: string): WorkerRecord {
    let resolve!: (status: WorkerStatus) => void
    const promise = new Promise<WorkerStatus>((res) => { resolve = res })
    const record: WorkerRecord = {
      handle,
      sessionId,
      state: 'running',
      finishing: false,
      waiters: [],
      promise,
      resolve,
    }
    this.records.set(sessionId, record)
    return record
  }

  private statusOfRecord(record: WorkerRecord): WorkerStatus {
    return {
      state: record.state,
      ...(record.detail === undefined ? {} : { detail: record.detail }),
      ...(record.result === undefined ? {} : { result: record.result }),
      ...(record.error === undefined ? {} : { error: record.error }),
    }
  }

  private finish(record: WorkerRecord, state: WorkerState, data: {
    readonly result?: WorkerResult
    readonly error?: WorkerStatus['error']
    readonly detail?: string
  }): void {
    if (record.state === 'succeeded' || record.state === 'failed' || record.state === 'canceled' || record.state === 'dead') return
    record.state = state
    record.detail = data.detail
    record.result = data.result
    record.error = data.error
    const status = this.statusOfRecord(record)
    record.resolve(status)
    for (const waiter of record.waiters) waiter(status)
    record.waiters.length = 0
  }

  private onSessionEvent(session: unknown, event: unknown): void {
    if (!isRecord(event) || event.type !== 'turn/end') return
    const sessionId = isRecord(session) && typeof session.id === 'string'
      ? session.id
      : isRecord(session) && isRecord(session.header) && typeof session.header.id === 'string'
        ? session.header.id
        : undefined
    if (sessionId === undefined) return
    const record = this.records.get(sessionId)
    if (record === undefined || record.finishing) return
    if (record.state === 'succeeded' || record.state === 'failed' || record.state === 'canceled' || record.state === 'dead') return
    record.finishing = true
    const data = isRecord(event.data) ? event.data : {}
    const reason = isRecord(data.reason) ? data.reason : { kind: 'completed' }
    void this.finalizeTurn(record, reason).catch((error: unknown) => {
      const info = toWorkerErrorInfo(error)
      this.finish(record, 'failed', { error: { ...info, message: truncateSummaryBytes(info.message, 512) } })
    })
  }

  private async finalizeTurn(record: WorkerRecord, reason: Record<string, unknown>): Promise<void> {
    const reasonKind = typeof reason.kind === 'string' ? reason.kind : 'completed'
    if (reasonKind === 'aborted') {
      if (record.stopReason !== undefined) {
        const status = this.syntheticStopStatus(record.stopReason)
        this.finish(record, status.state, {
          ...(status.error === undefined ? {} : { error: status.error }),
          ...(status.result === undefined ? {} : { result: status.result }),
        })
        return
      }
      const cause = isRecord(reason.reason) && typeof reason.reason.kind === 'string' ? reason.reason.kind : 'aborted'
      if (cause === 'disposed') {
        this.finish(record, 'failed', {
          error: { code: WORKER_ERROR_CODES.interrupted, message: 'worker session disposed', retryable: true },
        })
        return
      }
      this.finish(record, 'failed', {
        error: { code: 'aborted', message: 'worker turn aborted', retryable: true },
      })
      return
    }
    if (reasonKind === 'error') {
      const info = classifyTurnError(reason)
      this.finish(record, 'failed', {
        error: { code: info.code, message: truncateSummaryBytes(info.message, 512), retryable: info.retryable },
      })
      return
    }
    if (reasonKind === 'interrupted' || reasonKind === 'forked' || reasonKind === 'blocked') {
      this.finish(record, 'failed', {
        error: {
          code: reasonKind === 'interrupted' ? WORKER_ERROR_CODES.interrupted : reasonKind,
          message: `worker turn ended: ${reasonKind}`,
          retryable: reasonKind === 'interrupted',
        },
      })
      return
    }
    if (reasonKind === 'max-tokens') {
      const summary = await this.buildSummary(record)
      if (summary.length > 0) {
        const result = normalizeWorkerResult({ status: 'succeeded', summary, evidence: await this.evidenceFor(record, summary), links: extractLinks(summary) })
        this.finish(record, 'succeeded', { result, detail: 'max-tokens' })
      } else {
        this.finish(record, 'failed', {
          error: { code: 'max-tokens', message: 'worker hit max tokens without output', retryable: false },
        })
      }
      return
    }
    if (reasonKind === 'completed') {
      const summary = await this.buildSummary(record)
      const text = summary.length > 0 ? summary : 'worker completed'
      const result = normalizeWorkerResult({
        status: 'succeeded',
        summary: text,
        evidence: await this.evidenceFor(record, text),
        links: extractLinks(text),
      })
      this.finish(record, 'succeeded', { result })
      return
    }
    this.finish(record, 'failed', {
      error: { code: reasonKind, message: `worker turn ended: ${reasonKind}`, retryable: true },
    })
  }

  private async buildSummary(record: WorkerRecord): Promise<string> {
    const usage = await this.deps.readUsageState?.(record.sessionId)
    if (usage?.lastAssistantText !== undefined && usage.lastAssistantText.trim().length > 0) {
      return truncateSummaryBytes(usage.lastAssistantText.trim(), WORKER_SUMMARY_MAX_BYTES)
    }
    return ''
  }

  private async evidenceFor(record: WorkerRecord, _summary: string): Promise<WorkerEvidence[] | undefined> {
    const worktree = record.handle.worktree
    if (worktree === undefined) return undefined
    const stat = this.deps.gitDiffStat !== undefined
      ? await this.deps.gitDiffStat(worktree)
      : await gitDiffStat(worktree)
    if (stat === undefined || stat.length === 0) return undefined
    return [{ kind: 'command', ref: 'git diff --stat', note: truncateSummaryBytes(stat, 2000) }]
  }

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

/** Type-level re-export used by tests asserting usage row attribution shape. */
export type DshWorkerUsageRow = ActivityUsageRecord
