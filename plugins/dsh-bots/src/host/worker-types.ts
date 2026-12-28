/**
 * WorkerRun contracts shared by the scheduler runner, adapter
 * implementations, tools, and settlement (§16.8).
 */
import type { WorkerAdapterName } from './config.ts'
import { truncateSummaryBytes } from './text.ts'
import { classifyFailure } from './retry.ts'

/** Worker adapter identifiers supported in S5a (S5b adapters report unavailable). */
export type WorkerAdapterKind = WorkerAdapterName

/** Every Worker adapter identifier, including the S5b placeholders. */
export const WORKER_ADAPTER_KINDS: readonly WorkerAdapterKind[] = [
  'dsh-session',
  'opencode2',
  'claude-acp',
  'codex-acp',
  'orca-orcad',
  'matter-channel',
] as const

/** Worker adapters implemented by the host plugin (S5a + S5b). */
export const IMPLEMENTED_WORKER_ADAPTERS: readonly WorkerAdapterKind[] = [
  'dsh-session',
  'opencode2',
  'claude-acp',
  'codex-acp',
  'orca-orcad',
  'matter-channel',
] as const

/** Worker execution states. */
export type WorkerState =
  | 'queued'
  | 'starting'
  | 'running'
  | 'waiting'
  | 'succeeded'
  | 'failed'
  | 'canceled'
  | 'dead'

/** Every Worker execution state. */
export const WORKER_STATES: readonly WorkerState[] = [
  'queued',
  'starting',
  'running',
  'waiting',
  'succeeded',
  'failed',
  'canceled',
  'dead',
] as const

/** States from which no further transitions are allowed. */
export const TERMINAL_WORKER_STATES: readonly WorkerState[] = [
  'succeeded',
  'failed',
  'canceled',
  'dead',
] as const

/** Whether a worker state is terminal. */
export function isTerminalWorkerState(state: WorkerState): boolean {
  return (TERMINAL_WORKER_STATES as readonly string[]).includes(state)
}

/** URL-safe worker adapter error code. */
export const WORKER_ERROR_CODES = {
  agentUnavailable: 'agent_unavailable',
  permissionEscalation: 'permission_escalation_denied',
  commandNotFound: 'command_not_found',
  authFailed: 'auth_failed',
  approvalRejected: 'approval_rejected',
  invalidArgs: 'worker_invalid_args',
  timeout: 'timeout',
  canceled: 'canceled',
  interrupted: 'interrupted',
  budgetExceeded: 'budget-exceeded',
  execHostUnavailable: 'exec_host_unavailable',
  execHostUnsupported: 'exec_host_unsupported',
} as const

/** Model selection requested for one worker run. */
export interface WorkerModelSpec {
  readonly provider?: string
  readonly model?: string
  readonly reasoningEffort?: string
}

/** Budget caps requested for one worker run (narrower than any Activity budget). */
export interface WorkerBudgets {
  readonly maxTokens?: number
  readonly maxCostMicros?: number
}

/** Worktree selection requested for one worker run. */
export interface WorkerWorktreeSpec {
  readonly base?: string
  readonly branch?: string
}

/** Complete normalized worker request. */
export interface WorkerSpec {
  /** Matter issue this run executes; `issueId` is the stable join key. */
  readonly issueId?: string
  readonly goal: string
  readonly instructions?: string
  readonly acceptance?: string
  readonly repo?: string
  readonly worktree?: WorkerWorktreeSpec
  readonly adapter?: WorkerAdapterKind
  readonly model?: WorkerModelSpec
  readonly permissionMode?: string
  readonly budgets?: WorkerBudgets
}

/** One evidence reference attached to a worker result. */
export interface WorkerEvidence {
  readonly kind: 'file' | 'command' | 'url' | 'pr' | 'dispatch'
  readonly ref: string
  readonly note?: string
}

/** One declared worker artifact. */
export interface WorkerArtifact {
  readonly path: string
  readonly sha256?: string
  readonly bytes?: number
}

/** One external link produced by a worker result. */
export interface WorkerLink {
  readonly kind: 'pr' | 'url' | 'file' | 'dsp' | 'dispatch'
  readonly value: string
}

/** Bounded result produced by one worker attempt. */
export interface WorkerResult {
  readonly status: 'succeeded' | 'failed'
  readonly summary: string
  readonly evidence?: readonly WorkerEvidence[]
  readonly artifacts?: readonly WorkerArtifact[]
  readonly links?: readonly WorkerLink[]
}

/** Stable handle identifying the live or persisted worker execution. */
export interface WorkerHandle {
  readonly externalId: string
  readonly sessionId?: string
  readonly worktree?: string
  readonly handoffId?: string
  readonly dispatchId?: string
  /** Matter channel id bound to a handoff handle (S5b adapters). */
  readonly channelId?: string
  /** WorkerRun id that owns an external dispatch/handoff (S5b adapters). */
  readonly workerRunId?: string
  /** Matter issue id for adapter settlement/links/usage (S5b adapters). */
  readonly issueId?: string
  /** Owning Bot id for adapter settlement/links/usage (S5b adapters). */
  readonly botId?: string
  /** Request message id of a Matter handoff, when known. */
  readonly requestMessageId?: string
  /** Process id for one-shot external CLI adapters. */
  readonly pid?: number
  /** Managed worktree metadata id when WorktreeManager created the directory. */
  readonly worktreeId?: string
  /** Which worktree path produced this worker cwd (`dsh-worktrees` native or `worktree-adapter` gap). */
  readonly worktreeAdapter?: 'dsh-worktrees' | 'worktree-adapter'
  /** Branch created for the managed worktree. */
  readonly branch?: string
  /** Executable path for external CLI diagnostics (never includes arguments or secrets). */
  readonly command?: string
  /** Effective permission snapshot frozen by the adapter for this run. */
  readonly permissionSnapshot?: WorkerPermissionSnapshot
}

/** Classified worker failure. */
export interface WorkerErrorInfo {
  readonly code: string
  readonly message: string
  readonly retryable: boolean
}

/** Adapter-reported status for one handle. */
export interface WorkerStatus {
  readonly state: WorkerState
  readonly detail?: string
  readonly result?: WorkerResult
  readonly error?: WorkerErrorInfo
}

/** Permission snapshot frozen when a worker session starts. */
export interface WorkerPermissionSnapshot {
  readonly preset: string
  readonly sandbox: string
  readonly approval: string
}

/** Adapter detection outcome. */
export interface WorkerDetectResult {
  readonly available: boolean
  readonly command?: string
  readonly version?: string
  readonly detail?: string
}

/** Context supplied to `WorkerAdapter.start` by the orchestrator. */
export interface WorkerAdapterStartContext {
  readonly workerRunId: string
  readonly botId: string
  readonly signal: AbortSignal
  /** Managed worktree path (or repository directory) used as the worker cwd. */
  readonly worktree?: string
  /** Repository path when a local worktree is selected (source checkout for `ctx.worktrees`). */
  readonly repo?: string
  /**
   * Worktree strategy chosen by the orchestrator:
   * - `dsh-worktrees`: create/enter through `ctx.worktrees.create(agent, …)` (native, local only);
   * - `worktree-adapter`: a worktree path already prepared by `WorktreeManager` (gap adapter);
   * - omitted: run in `worktree`/the Bot home directory without a worktree.
   */
  readonly worktreeStrategy?: 'dsh-worktrees' | 'worktree-adapter'
  /** Bot/Worker execution host id (`local` or `ssh:<alias>`). */
  readonly hostId?: string
  /** Execution-host registry handle for a remote Worker (`ssh-<alias>`). */
  readonly execHostHandle?: string
  /** Remote directory on the execution host (worktree or Bot home). */
  readonly remoteCwd?: string
  /** Permission snapshot computed by the orchestrator. */
  readonly permissionSnapshot?: WorkerPermissionSnapshot
  /** 1-based local attempt number for adapters that derive attempt-scoped idempotency keys (S5b). */
  readonly attempt?: number
  /** Previous attempt handle retained by the run when retrying a failed attempt (S5b). */
  readonly previousHandle?: WorkerHandle
}

/** Optional options for awaiting settlement. */
export interface WorkerWaitOptions {
  readonly signal: AbortSignal
  readonly timeoutMs: number
}

/** Adapter contract implemented by the first-phase execution surfaces (§16.8). */
export interface WorkerAdapter {
  readonly kind: WorkerAdapterKind
  detect(): Promise<WorkerDetectResult>
  start(spec: WorkerSpec, ctx: WorkerAdapterStartContext): Promise<WorkerHandle>
  send?(handle: WorkerHandle, input: { readonly kind: 'steer'; readonly text: string }): Promise<void>
  stop?(handle: WorkerHandle, reason: string): Promise<void>
  status(handle: WorkerHandle): Promise<WorkerStatus>
  attach?(ref: {
    readonly sessionId?: string
    readonly workerId?: string
    readonly handoffId?: string
    readonly dispatchId?: string
  }): Promise<WorkerHandle | undefined>
  /**
   * S5a extension: await the terminal status without polling. Adapters may
   * omit it; the runner then treats `start` as asynchronous and reads status.
   */
  wait?(handle: WorkerHandle, options: WorkerWaitOptions): Promise<WorkerStatus>
}

/** Typed adapter failure carrying a stable code and retryability. */
export class WorkerFailure extends Error {
  /**
   * @param code - stable worker error code.
   * @param message - bounded diagnostic not surfaced as transcript.
   * @param retryable - whether the scheduler may retry.
   * @param detail - optional structured detail safe for events/logs.
   */
  constructor(
    readonly code: string,
    message: string,
    readonly retryable: boolean,
    readonly detail?: Record<string, unknown>,
  ) {
    super(truncateSummaryBytes(message, 512))
    this.name = 'WorkerFailure'
  }
}

/** Bounded goal, instruction, acceptance, and assembled task prompt limits. */
export const WORKER_GOAL_MAX_BYTES = 2048
export const WORKER_INSTRUCTIONS_MAX_BYTES = 8192
export const WORKER_ACCEPTANCE_MAX_BYTES = 2048
export const WORKER_PROMPT_MAX_BYTES = 12 * 1024
export const WORKER_SUMMARY_MAX_BYTES = 4096

/**
 * Build the fixed bounded task prompt delivered to a worker (≤ 12 KiB).
 * @param spec - worker goal, optional instructions, and optional acceptance.
 * @returns the prompt text, truncated to the byte budget.
 */
export function buildWorkerTaskPrompt(spec: Pick<WorkerSpec, 'goal' | 'instructions' | 'acceptance'>): string {
  const sections: string[] = ['[Matter Worker Task]']
  sections.push('Goal:')
  sections.push(truncateSummaryBytes(spec.goal.trim(), WORKER_GOAL_MAX_BYTES))
  if (spec.instructions !== undefined && spec.instructions.trim().length > 0) {
    sections.push('')
    sections.push('Instructions:')
    sections.push(truncateSummaryBytes(spec.instructions.trim(), WORKER_INSTRUCTIONS_MAX_BYTES))
  }
  if (spec.acceptance !== undefined && spec.acceptance.trim().length > 0) {
    sections.push('')
    sections.push('Acceptance:')
    sections.push(truncateSummaryBytes(spec.acceptance.trim(), WORKER_ACCEPTANCE_MAX_BYTES))
  }
  sections.push('')
  sections.push('Work only inside the provided worktree. Finish with a concise result summary and any evidence or links.')
  return truncateSummaryBytes(sections.join('\n'), WORKER_PROMPT_MAX_BYTES)
}

/**
 * Normalize an arbitrary failure thrown by a worker adapter into a stable
 * error classification (§16.14): unavailable/auth/approval/validation are
 * permanent; timeouts, network, and 5xx are retryable.
 * @param error - thrown failure.
 * @returns code, bounded message, and retryability.
 */
export function toWorkerErrorInfo(error: unknown): WorkerErrorInfo {
  if (error instanceof WorkerFailure) {
    return {
      code: error.code,
      message: truncateSummaryBytes(error.message, 512),
      retryable: error.retryable,
    }
  }
  if (typeof error === 'object' && error !== null) {
    const record = error as {
      readonly code?: unknown
      readonly message?: unknown
      readonly retryable?: unknown
      readonly permanent?: unknown
    }
    const code = typeof record.code === 'string' && record.code.length > 0 && record.code.length <= 100
      ? record.code
      : undefined
    const message = typeof record.message === 'string' ? record.message : 'worker failed'
    if (code === WORKER_ERROR_CODES.agentUnavailable) {
      return { code, message: truncateSummaryBytes(message, 512), retryable: false }
    }
    if (record.retryable === false || record.permanent === true) {
      return { code: code ?? 'worker/failed', message: truncateSummaryBytes(message, 512), retryable: false }
    }
  }
  const classified = classifyFailure(error)
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : 'worker failed'
  return {
    code: classified.code,
    message: truncateSummaryBytes(message, 512),
    retryable: classified.retryable,
  }
}

/**
 * Derive one DTO-safe summary from a worker result; never includes transcript
 * or tool arguments.
 * @param result - worker result.
 * @returns bounded summary text.
 */
export function boundedWorkerSummary(result: WorkerResult): string {
  return truncateSummaryBytes(result.summary, WORKER_SUMMARY_MAX_BYTES)
}

/**
 * Normalize evidence/link arrays to bounded, deduplicated entries.
 * @param input - raw evidence entries.
 * @returns bounded evidence list.
 */
export function normalizeEvidence(input: readonly WorkerEvidence[] | undefined): WorkerEvidence[] | undefined {
  if (input === undefined) return undefined
  const out: WorkerEvidence[] = []
  const seen = new Set<string>()
  for (const item of input) {
    if (out.length >= 20) break
    if (typeof item.ref !== 'string' || item.ref.trim().length === 0) continue
    const ref = truncateSummaryBytes(item.ref.trim(), 512)
    const key = `${item.kind}:${ref}`
    if (seen.has(key)) continue
    seen.add(key)
    const note = item.note === undefined ? undefined : truncateSummaryBytes(item.note.trim(), 1024)
    out.push({ kind: item.kind, ref, ...(note === undefined || note.length === 0 ? {} : { note }) })
  }
  return out.length === 0 ? undefined : out
}

/**
 * Normalize worker links to bounded, deduplicated entries.
 * @param input - raw links.
 * @returns bounded links list.
 */
export function normalizeWorkerLinks(input: readonly WorkerLink[] | undefined): WorkerLink[] | undefined {
  if (input === undefined) return undefined
  const out: WorkerLink[] = []
  const seen = new Set<string>()
  for (const item of input) {
    if (out.length >= 20) break
    if (typeof item.value !== 'string' || item.value.trim().length === 0) continue
    const value = truncateSummaryBytes(item.value.trim(), 1024)
    const key = `${item.kind}:${value}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ kind: item.kind, value })
  }
  return out.length === 0 ? undefined : out
}

/**
 * Clamp one worker result's summary and collections to the contract bounds.
 * @param result - raw worker result.
 * @returns bounded result.
 */
export function normalizeWorkerResult(result: WorkerResult): WorkerResult {
  const summary = boundedWorkerSummary(result)
  const evidence = normalizeEvidence(result.evidence)
  const links = normalizeWorkerLinks(result.links)
  const artifacts = result.artifacts === undefined
    ? undefined
    : result.artifacts.slice(0, 20).map(item => ({
      path: truncateSummaryBytes(item.path, 512),
      ...(item.sha256 === undefined ? {} : { sha256: truncateSummaryBytes(item.sha256, 128) }),
      ...(item.bytes === undefined ? {} : { bytes: Math.max(0, Math.trunc(item.bytes)) }),
    }))
  return {
    status: result.status,
    summary,
    ...(evidence === undefined ? {} : { evidence }),
    ...(artifacts === undefined || artifacts.length === 0 ? {} : { artifacts }),
    ...(links === undefined ? {} : { links }),
  }
}

/** Minimal structural logger used by worker services. */
export interface WorkerLogFields {
  readonly botId?: string
  readonly issueId?: string
  readonly workerRunId?: string
  readonly jobId?: string
  readonly adapter?: string
  readonly code?: string
  readonly durationMs?: number
}

/**
 * Format one bounded log line containing ids and codes only.
 * @param event - event label.
 * @param fields - allow-listed fields.
 * @returns log text.
 */
export function formatWorkerLog(event: string, fields: WorkerLogFields): string {
  const parts = [`dsh-bots worker ${event}`]
  for (const key of ['botId', 'issueId', 'workerRunId', 'jobId', 'adapter', 'code', 'durationMs'] as const) {
    const value = fields[key]
    if (value !== undefined) parts.push(`${key}=${String(value)}`)
  }
  return parts.join(' ')
}
