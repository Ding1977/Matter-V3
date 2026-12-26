/**
 * External worker adapter alternatives (§16.8): `opencode2`, `claude-acp`,
 * `codex-acp`.
 *
 * Each adapter probes DSH `ctx.subagents` providers first when applicable
 * (`claude-code` / `codex`) and otherwise falls back to a local headless CLI
 * (configurable through `Config.workers.commands`). Commands are spawned with
 * an argv array — never a shell string — with a minimal inherited environment,
 * bounded output capture, timeout SIGTERM→SIGKILL escalation, and strict
 * permission flags that never include implicit bypasses.
 */
import { accessSync, constants as fsConstants, statSync } from 'node:fs'
import { spawn, type ChildProcess } from 'node:child_process'
import { delimiter, isAbsolute, join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { truncateSummaryBytes } from './activity.ts'
import type { Config } from './config.ts'
import { getHostService } from './home-session.ts'
import {
  buildWorkerTaskPrompt,
  normalizeWorkerResult,
  WORKER_ERROR_CODES,
  WORKER_SUMMARY_MAX_BYTES,
  WorkerFailure,
  type WorkerAdapter,
  type WorkerAdapterKind,
  type WorkerAdapterStartContext,
  type WorkerDetectResult,
  type WorkerEvidence,
  type WorkerHandle,
  type WorkerPermissionSnapshot,
  type WorkerResult,
  type WorkerSpec,
  type WorkerState,
  type WorkerStatus,
  type WorkerWaitOptions,
} from './worker-types.ts'

/** External CLI adapter kinds implemented in S5a. */
export type ExternalCliAdapterKind = 'opencode2' | 'claude-acp' | 'codex-acp'

/** DSH on-demand subagent provider names mapped to external adapter kinds. */
export const PROVIDER_NAME_BY_ADAPTER: Readonly<Record<ExternalCliAdapterKind, string | undefined>> = {
  opencode2: undefined,
  'claude-acp': 'claude-code',
  'codex-acp': 'codex',
}

/** Default executable names (overridable through `Config.workers.commands`). */
export const DEFAULT_COMMAND_BY_ADAPTER: Readonly<Record<ExternalCliAdapterKind, string>> = {
  opencode2: 'opencode2',
  'claude-acp': 'claude',
  'codex-acp': 'codex',
}

/** Environment variables inherited by external CLI workers; secrets are excluded. */
export const MINIMAL_ENV_KEYS: readonly string[] = [
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TERM',
  'TMPDIR',
  'TEMP',
  'TMP',
  'TZ',
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
  'XDG_CACHE_HOME',
  'XDG_STATE_HOME',
  'OPENCODE_CONFIG',
  'OPENCODE_CONFIG_DIR',
  'CLAUDE_CONFIG_DIR',
  'CODEX_HOME',
]

/** Forbidden permission arguments that must never appear in spawned argv. */
export const FORBIDDEN_CLI_FLAGS: readonly string[] = [
  '--dangerously-skip-permissions',
  '--allow-dangerously-skip-permissions',
  '--dangerously-bypass-approvals-and-sandbox',
  '--bypass-permissions',
]

/** Build a minimal environment whitelist for a spawned external CLI. */
export function buildMinimalCliEnv(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const key of MINIMAL_ENV_KEYS) {
    const value = base[key]
    if (value !== undefined) env[key] = value
  }
  return env
}

/** Resolve an executable through an absolute path, relative-to-cwd path, or PATH. */
export function resolveExecutable(command: string, env: NodeJS.ProcessEnv = process.env, cwd?: string): string | undefined {
  if (command.length === 0 || /[\s\0]/.test(command)) return undefined
  const check = (candidate: string): string | undefined => {
    try {
      const info = statSync(candidate)
      if (!info.isFile()) return undefined
      accessSync(candidate, fsConstants.X_OK)
      return candidate
    } catch {
      return undefined
    }
  }
  if (command.includes('/') || isAbsolute(command)) {
    const candidate = isAbsolute(command) ? command : join(cwd ?? process.cwd(), command)
    return check(candidate)
  }
  const pathValue = env.PATH ?? process.env.PATH ?? ''
  const extensions = process.platform === 'win32'
    ? ['', ...(env.PATHEXT ?? '.EXE;.CMD;.BAT').split(';').filter(Boolean)]
    : ['']
  for (const directory of pathValue.split(delimiter)) {
    if (directory.length === 0) continue
    for (const extension of extensions) {
      const found = check(join(directory, `${command}${extension}`))
      if (found !== undefined) return found
    }
  }
  return undefined
}

/** Whether the permission snapshot explicitly allows auto-approval for opencode2 `--auto`. */
export function allowsAutoApprove(snapshot: WorkerPermissionSnapshot | undefined): boolean {
  return snapshot !== undefined && snapshot.approval === 'never' && snapshot.sandbox === 'danger-full-access'
}

/** Normalize a Claude permission mode to a safe headless choice (never bypassPermissions). */
export function safeClaudePermissionMode(requested: string | undefined, snapshot: WorkerPermissionSnapshot | undefined): string {
  const candidate = requested ?? snapshot?.preset
  if (candidate === 'plan' || candidate === 'dontAsk' || candidate === 'default') return candidate
  if (candidate === 'acceptEdits' && snapshot !== undefined && snapshot.sandbox !== 'read-only') return 'acceptEdits'
  return 'dontAsk'
}

/** Model flag value for `--model`. */
export function formatModelFlag(spec: WorkerSpec): string | undefined {
  const model = spec.model
  if (model === undefined) return undefined
  const base = model.provider !== undefined && model.model !== undefined
    ? `${model.provider}/${model.model}`
    : model.model ?? model.provider
  if (base === undefined || base.length === 0) return undefined
  return model.reasoningEffort === undefined ? base : `${base}#${model.reasoningEffort}`
}

/**
 * Construct an argv array for an external CLI worker. Pure and exported for
 * contract tests asserting no shell interpolation and no forbidden flags.
 * @param kind - external adapter kind.
 * @param command - executable path.
 * @param spec - worker request.
 * @param prompt - bounded prompt text.
 * @param snapshot - permission snapshot.
 * @param continuationSessionId - optional session id for opencode2 continuation.
 * @returns argv array.
 */
export function buildCliArgv(
  kind: ExternalCliAdapterKind,
  command: string,
  spec: WorkerSpec,
  prompt: string,
  snapshot: WorkerPermissionSnapshot | undefined,
  continuationSessionId?: string,
): string[] {
  const model = formatModelFlag(spec)
  const argv: string[] = [command]
  if (kind === 'opencode2') {
    argv.push('run')
    if (continuationSessionId !== undefined) argv.push('--session', continuationSessionId)
    argv.push('--format', 'json')
    if (model !== undefined) argv.push('--model', model)
    if (allowsAutoApprove(snapshot)) argv.push('--auto')
    argv.push(prompt)
    return argv
  }
  if (kind === 'claude-acp') {
    argv.push('-p', '--output-format', 'json')
    argv.push('--permission-mode', safeClaudePermissionMode(spec.permissionMode, snapshot))
    if (model !== undefined) argv.push('--model', model)
    if (spec.model?.reasoningEffort !== undefined && ['low', 'medium', 'high'].includes(spec.model.reasoningEffort)) {
      argv.push('--effort', spec.model.reasoningEffort)
    }
    argv.push(prompt)
    return argv
  }
  argv.push('exec', '--sandbox', 'read-only', '--json')
  if (model !== undefined) argv.push('--model', model)
  argv.push(prompt)
  return argv
}

interface ProcessOutcome {
  readonly code: number | null
  readonly signal: NodeJS.Signals | null
  readonly stdout: string
  readonly stderr: string
  readonly stdoutTruncated: boolean
  readonly stderrTruncated: boolean
  readonly timedOut: boolean
  readonly aborted: boolean
  readonly spawnError?: string
}

interface RunningProcess {
  readonly child: ChildProcess
  readonly pid?: number
  readonly outcome: Promise<ProcessOutcome>
}

function spawnBounded(argv: readonly string[], options: {
  readonly cwd: string
  readonly env: NodeJS.ProcessEnv
  readonly timeoutMs: number
  readonly outputMaxBytes: number
  readonly signal?: AbortSignal
  readonly killGraceMs?: number
}): RunningProcess {
  const [command, ...args] = argv
  if (command === undefined) {
    return {
      child: undefined as unknown as ChildProcess,
      outcome: Promise.resolve({
        code: null,
        signal: null,
        stdout: '',
        stderr: 'empty argv',
        stdoutTruncated: false,
        stderrTruncated: false,
        timedOut: false,
        aborted: false,
        spawnError: 'empty argv',
      }),
    }
  }
  let child: ChildProcess
  try {
    child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: false,
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'spawn failed'
    return {
      child: undefined as unknown as ChildProcess,
      outcome: Promise.resolve({
        code: null,
        signal: null,
        stdout: '',
        stderr: message,
        stdoutTruncated: false,
        stderrTruncated: false,
        timedOut: false,
        aborted: false,
        spawnError: message,
      }),
    }
  }
  const stdoutChunks: Buffer[] = []
  const stderrChunks: Buffer[] = []
  let stdoutBytes = 0
  let stderrBytes = 0
  let stdoutTruncated = false
  let stderrTruncated = false
  let timedOut = false
  let aborted = false
  let settled = false
  let killTimer: ReturnType<typeof setTimeout> | undefined
  let hardKillTimer: ReturnType<typeof setTimeout> | undefined
  let timeoutTimer: ReturnType<typeof setTimeout> | undefined
  const kill = (): void => {
    if (settled) return
    try {
      child.kill('SIGTERM')
    } catch {
      // Process already gone.
    }
    killTimer = setTimeout(() => {
      try {
        child.kill('SIGKILL')
      } catch {
        // Process already gone.
      }
    }, options.killGraceMs ?? 2000)
    killTimer.unref?.()
  }
  const outcome = new Promise<ProcessOutcome>((resolve) => {
    const finish = (code: number | null, signal: NodeJS.Signals | null, spawnError?: string): void => {
      if (settled) return
      settled = true
      if (timeoutTimer !== undefined) clearTimeout(timeoutTimer)
      if (killTimer !== undefined) clearTimeout(killTimer)
      if (hardKillTimer !== undefined) clearTimeout(hardKillTimer)
      resolve({
        code,
        signal,
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: Buffer.concat(stderrChunks).toString('utf8'),
        stdoutTruncated,
        stderrTruncated,
        timedOut,
        aborted,
        ...(spawnError === undefined ? {} : { spawnError }),
      })
    }
    child.stdout?.on('data', (chunk: Buffer) => {
      if (stdoutBytes >= options.outputMaxBytes) {
        stdoutTruncated = true
        return
      }
      const room = options.outputMaxBytes - stdoutBytes
      if (chunk.length > room) {
        stdoutTruncated = true
        stdoutChunks.push(chunk.subarray(0, room))
        stdoutBytes = options.outputMaxBytes
      } else {
        stdoutChunks.push(chunk)
        stdoutBytes += chunk.length
      }
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderrBytes >= options.outputMaxBytes) {
        stderrTruncated = true
        return
      }
      const room = options.outputMaxBytes - stderrBytes
      if (chunk.length > room) {
        stderrTruncated = true
        stderrChunks.push(chunk.subarray(0, room))
        stderrBytes = options.outputMaxBytes
      } else {
        stderrChunks.push(chunk)
        stderrBytes += chunk.length
      }
    })
    child.on('error', (error: NodeJS.ErrnoException) => {
      finish(null, null, error.code ?? error.message)
    })
    child.on('close', (code, signal) => {
      finish(code, signal)
    })
    timeoutTimer = setTimeout(() => {
      timedOut = true
      kill()
    }, Math.max(1, options.timeoutMs))
    timeoutTimer.unref?.()
    if (options.signal !== undefined) {
      const onAbort = (): void => {
        aborted = true
        kill()
      }
      if (options.signal.aborted) onAbort()
      else options.signal.addEventListener('abort', onAbort, { once: true })
    }
  })
  return { child, ...(child.pid === undefined ? {} : { pid: child.pid }), outcome }
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

function extractTextDeep(value: unknown, depth = 0): string[] {
  if (depth > 6) return []
  if (typeof value === 'string') return []
  if (Array.isArray(value)) {
    const out: string[] = []
    for (const item of value) out.push(...extractTextDeep(item, depth + 1))
    return out
  }
  if (typeof value !== 'object' || value === null) return []
  const record = value as Record<string, unknown>
  const out: string[] = []
  for (const [key, child] of Object.entries(record)) {
    const lower = key.toLowerCase()
    if (lower.includes('tool') || lower.includes('input') || lower.includes('arg')) continue
    if ((lower === 'text' || lower === 'result' || lower === 'finaltext' || lower === 'final_text') && typeof child === 'string') {
      out.push(child)
    } else if (lower === 'message' && typeof child === 'string') {
      out.push(child)
    } else if (lower === 'content' && typeof child === 'string') {
      out.push(child)
    } else if (typeof child === 'object' && child !== null) {
      out.push(...extractTextDeep(child, depth + 1))
    }
  }
  return out
}

function findSessionId(value: unknown, depth = 0): string | undefined {
  if (depth > 5 || typeof value !== 'object' || value === null) return undefined
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findSessionId(item, depth + 1)
      if (found !== undefined) return found
    }
    return undefined
  }
  const record = value as Record<string, unknown>
  for (const key of ['sessionId', 'session_id', 'session', 'thread_id', 'threadId']) {
    const candidate = record[key]
    if (typeof candidate === 'string' && candidate.length > 0 && candidate.length <= 200) return candidate
  }
  for (const child of Object.values(record)) {
    if (typeof child === 'object' && child !== null) {
      const found = findSessionId(child, depth + 1)
      if (found !== undefined) return found
    }
  }
  return undefined
}

interface ParsedCliOutput {
  readonly summary?: string
  readonly sessionId?: string
  readonly isError?: boolean
}

/**
 * Parse stdout structured output for an external CLI worker.
 * @param kind - adapter kind.
 * @param stdout - captured stdout.
 * @returns extracted summary/session id/error flag; empty summary when none parsed.
 */
export function parseCliOutput(kind: ExternalCliAdapterKind, stdout: string): ParsedCliOutput {
  const trimmed = stdout.trim()
  if (trimmed.length === 0) return {}
  const texts: string[] = []
  let sessionId: string | undefined
  let isError = false
  const consumeJson = (value: unknown): void => {
    sessionId ??= findSessionId(value)
    if (kind === 'claude-acp' && typeof value === 'object' && value !== null && !Array.isArray(value)) {
      const record = value as Record<string, unknown>
      if (record.is_error === true || record.subtype === 'error') isError = true
      if (typeof record.result === 'string') {
        texts.push(record.result)
        return
      }
    }
    if (kind === 'codex-acp' && typeof value === 'object' && value !== null && !Array.isArray(value)) {
      const record = value as Record<string, unknown>
      const item = typeof record.item === 'object' && record.item !== null ? record.item as Record<string, unknown> : record
      if (item.type === 'agent_message' || item.type === 'assistant_message' || record.type === 'agent_message') {
        const text = item.text ?? item.message ?? record.text
        if (typeof text === 'string' && text.trim().length > 0) {
          texts.push(text)
          return
        }
      }
    }
    texts.push(...extractTextDeep(value))
  }
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      consumeJson(JSON.parse(trimmed))
    } catch {
      // Not a single JSON document; fall through to line scanning.
      let parsedAny = false
      for (const line of trimmed.split(/\r?\n/)) {
        const candidate = line.trim()
        if (!candidate.startsWith('{') && !candidate.startsWith('[')) continue
        try {
          consumeJson(JSON.parse(candidate))
          parsedAny = true
        } catch {
          // Ignore non-JSON log lines.
        }
      }
      if (!parsedAny) texts.push(trimmed)
    }
  } else {
    let parsedAny = false
    for (const line of trimmed.split(/\r?\n/)) {
      const candidate = line.trim()
      if (!candidate.startsWith('{') && !candidate.startsWith('[')) continue
      try {
        consumeJson(JSON.parse(candidate))
        parsedAny = true
      } catch {
        // Ignore non-JSON log lines.
      }
    }
    if (!parsedAny) texts.push(trimmed)
  }
  const nonEmpty = texts.map(text => text.trim()).filter(text => text.length > 0)
  const joined = kind === 'claude-acp' ? (nonEmpty[0] ?? '') : (nonEmpty[nonEmpty.length - 1] ?? '')
  return {
    ...(joined.length === 0 ? {} : { summary: truncateSummaryBytes(joined, WORKER_SUMMARY_MAX_BYTES) }),
    ...(sessionId === undefined ? {} : { sessionId }),
    ...(isError ? { isError: true } : {}),
  }
}

/** Classify a non-zero CLI exit or stderr pattern per §16.14/§16.8. */
export function classifyCliFailure(code: number | null, stderr: string, stdout: string): { readonly code: string; readonly retryable: boolean; readonly message: string } {
  const combined = `${stderr}\n${stdout}`.toLowerCase()
  const message = truncateSummaryBytes((stderr.trim() || stdout.trim() || `exit code ${code ?? 'null'}`).split(/\r?\n/)[0] ?? 'worker failed', 512)
  if (code === 127 || /command not found|not found: (claude|codex|opencode)|no such file or directory/.test(combined)) {
    return { code: WORKER_ERROR_CODES.commandNotFound, retryable: false, message }
  }
  if (/401|403|unauthoriz|authenticat|not logged in|login required|invalid api key|api key.*(missing|invalid)/.test(combined)) {
    return { code: WORKER_ERROR_CODES.authFailed, retryable: false, message }
  }
  if (/requires approval|approval (rejected|denied)|permission denied|not allowed|denied by user|tool permission/.test(combined)) {
    return { code: WORKER_ERROR_CODES.approvalRejected, retryable: false, message }
  }
  if (/unknown option|invalid option|invalid argument|usage:|unexpected argument/.test(combined)) {
    return { code: WORKER_ERROR_CODES.invalidArgs, retryable: false, message }
  }
  if (/429|rate limit|5\d\d|econnreset|etimedout|econnrefused|network|overloaded|temporarily unavailable|socket hang up/.test(combined)) {
    return { code: 'worker_transient', retryable: true, message }
  }
  return { code: `worker_exit_${code ?? 'null'}`, retryable: false, message }
}

async function gitDiffStatEvidence(worktree: string): Promise<WorkerEvidence[] | undefined> {
  return await new Promise<WorkerEvidence[] | undefined>((resolve) => {
    let child: ChildProcess
    try {
      child = spawn('git', ['-C', worktree, 'diff', '--stat'], { cwd: worktree, env: process.env, stdio: ['ignore', 'pipe', 'ignore'] })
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
      resolve(text.length === 0 ? undefined : [{ kind: 'command', ref: 'git diff --stat', note: truncateSummaryBytes(text, 2000) }])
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
    child.on('error', () => { clearTimeout(timer); finish() })
    child.on('close', () => { clearTimeout(timer); finish() })
  })
}

interface SubagentRuntimeLike {
  getProvider?(name: string): { readonly name?: string; readonly start?: unknown } | undefined
  startActivation?(spec: Record<string, unknown>): Promise<{
    readonly childId: string
    readonly result: Promise<{ readonly output?: readonly unknown[]; readonly stopReason?: string; readonly diagnostic?: string }>
    dispose(): Promise<void>
  }>
}

interface SubagentActivationRecord {
  readonly activation: Awaited<ReturnType<NonNullable<SubagentRuntimeLike['startActivation']>>>
  status?: WorkerStatus
}

interface CliRecord {
  handle: WorkerHandle
  state: WorkerState
  detail?: string
  result?: WorkerResult
  error?: WorkerStatus['error']
  sessionId?: string
  child?: ChildProcess
  pid?: number
  stopReason?: string
  stopRequested: boolean
  finishing: boolean
  readonly promise: Promise<WorkerStatus>
  resolve: (status: WorkerStatus) => void
  readonly waiters: Array<(status: WorkerStatus) => void>
  activation?: SubagentActivationRecord
}

/** Dependencies injected into external CLI adapters. */
export interface CliAdapterDeps {
  readonly ctx: Context
  readonly config: Config
  readonly kind: ExternalCliAdapterKind
  /** Resolve Bot Home session agent for the DSH subagent provider path. */
  readonly resolveParentAgent?: (botId: string) => Promise<unknown> | unknown
  /** Override for `git diff --stat` evidence capture in tests. */
  readonly gitDiffStat?: (worktree: string) => Promise<string | undefined>
  readonly killGraceMs?: number
  readonly probeTimeoutMs?: number
}

/** External worker adapter for `opencode2`, `claude-acp`, and `codex-acp`. */
export class ExternalCliAdapter implements WorkerAdapter {
  readonly kind: WorkerAdapterKind
  private readonly records = new Map<string, CliRecord>()
  private readonly probeCache = new Map<string, { readonly available: boolean; readonly path?: string; readonly version?: string }>()

  /**
   * @param deps - plugin context, config, adapter kind, optional provider parent resolver.
   */
  constructor(private readonly deps: CliAdapterDeps) {
    this.kind = deps.kind
  }

  /** Configured executable path or default command name. */
  configuredCommand(): string {
    const override = this.deps.config.workers.commands[this.kind]
    return typeof override === 'string' && override.trim().length > 0 ? override.trim() : DEFAULT_COMMAND_BY_ADAPTER[this.deps.kind]
  }

  private providerRuntime(): SubagentRuntimeLike | undefined {
    const providerName = PROVIDER_NAME_BY_ADAPTER[this.deps.kind]
    if (providerName === undefined) return undefined
    const subagents = getHostService<SubagentRuntimeLike>(this.deps.ctx, 'subagents')
    if (subagents === undefined || typeof subagents.getProvider !== 'function' || typeof subagents.startActivation !== 'function') {
      return undefined
    }
    try {
      const provider = subagents.getProvider(providerName)
      if (provider === undefined) return undefined
      return subagents
    } catch {
      return undefined
    }
  }

  private providerName(): string | undefined {
    return PROVIDER_NAME_BY_ADAPTER[this.deps.kind]
  }

  async detect(): Promise<WorkerDetectResult> {
    if (this.providerRuntime() !== undefined) {
      const providerName = this.providerName() as string
      return {
        available: true,
        command: `subagent:${providerName}`,
        detail: `provider:${providerName}`,
      }
    }
    const command = this.configuredCommand()
    const resolved = resolveExecutable(command, process.env)
    if (resolved === undefined) {
      return { available: false, command, detail: `command-not-found:${command}` }
    }
    const cached = this.probeCache.get(resolved)
    if (cached !== undefined) {
      return {
        available: true,
        command: resolved,
        ...(cached.version === undefined ? {} : { version: cached.version }),
      }
    }
    let version: string | undefined
    try {
      const probe = spawnBounded([resolved, '--version'], {
        cwd: process.cwd(),
        env: buildMinimalCliEnv(process.env),
        timeoutMs: this.deps.probeTimeoutMs ?? 5000,
        outputMaxBytes: 4096,
        killGraceMs: this.deps.killGraceMs ?? 300,
      })
      const outcome = await probe.outcome
      if (!outcome.timedOut && outcome.code === 0 && outcome.stdout.trim().length > 0) {
        version = truncateSummaryBytes(outcome.stdout.trim().split(/\r?\n/)[0] ?? '', 120)
      }
    } catch {
      version = undefined
    }
    this.probeCache.set(resolved, { available: true, path: resolved, ...(version === undefined ? {} : { version }) })
    return { available: true, command: resolved, ...(version === undefined ? {} : { version }) }
  }

  async start(spec: WorkerSpec, ctx: WorkerAdapterStartContext): Promise<WorkerHandle> {
    const cwd = ctx.worktree
    if (cwd === undefined || cwd.length === 0) {
      throw new WorkerFailure(WORKER_ERROR_CODES.invalidArgs, 'worker cwd is required', false)
    }
    const prompt = buildWorkerTaskPrompt(spec)
    const providerName = this.providerName()
    if (providerName !== undefined && this.providerRuntime() !== undefined) {
      return await this.startViaProvider(spec, ctx, prompt, cwd)
    }
    const command = this.configuredCommand()
    const executable = resolveExecutable(command, process.env, cwd)
    if (executable === undefined) {
      throw new WorkerFailure(WORKER_ERROR_CODES.agentUnavailable, `worker command not found: ${command}`, false)
    }
    const argv = buildCliArgv(this.deps.kind, executable, spec, prompt, ctx.permissionSnapshot)
    for (const flag of FORBIDDEN_CLI_FLAGS) {
      if (argv.includes(flag)) {
        throw new WorkerFailure(WORKER_ERROR_CODES.permissionEscalation, `forbidden permission flag rejected: ${flag}`, false)
      }
    }
    const env = buildMinimalCliEnv(process.env)
    const running = spawnBounded(argv, {
      cwd,
      env,
      timeoutMs: this.deps.config.workers.timeoutMs,
      outputMaxBytes: this.deps.config.workers.outputMaxBytes,
      signal: ctx.signal,
      ...(this.deps.killGraceMs === undefined ? {} : { killGraceMs: this.deps.killGraceMs }),
    })
    const record = this.createRecord({
      externalId: `pid:${running.pid ?? 0}`,
      ...(running.pid === undefined ? {} : { pid: running.pid }),
      worktree: cwd,
      command: executable,
      ...(ctx.permissionSnapshot === undefined ? {} : { permissionSnapshot: ctx.permissionSnapshot }),
    })
    record.child = running.child
    record.pid = running.pid
    record.state = 'running'
    void running.outcome.then(async (outcome) => {
      await this.finishFromOutcome(record, outcome, spec, argv, cwd)
    })
    return record.handle
  }

  async send(handle: WorkerHandle, input: { readonly kind: 'steer'; readonly text: string }): Promise<void> {
    if (this.kind !== 'opencode2') {
      throw new WorkerFailure('send_unsupported', 'this worker adapter is one-shot and does not support follow-up', false)
    }
    const record = this.findRecord(handle)
    if (record === undefined || record.sessionId === undefined) {
      throw new WorkerFailure('send_unsupported', 'worker session id is unknown; follow-up is unavailable', false)
    }
    const cwd = handle.worktree
    if (cwd === undefined) throw new WorkerFailure(WORKER_ERROR_CODES.invalidArgs, 'worker cwd is missing', false)
    const executable = resolveExecutable(this.configuredCommand(), process.env, cwd)
    if (executable === undefined) {
      throw new WorkerFailure(WORKER_ERROR_CODES.agentUnavailable, 'worker command not found', false)
    }
    const prompt = truncateSummaryBytes(input.text, 8192)
    const spec: WorkerSpec = { activityId: '', goal: prompt }
    const argv = buildCliArgv('opencode2', executable, spec, prompt, handle.permissionSnapshot, record.sessionId)
    for (const flag of FORBIDDEN_CLI_FLAGS) {
      if (argv.includes(flag)) throw new WorkerFailure(WORKER_ERROR_CODES.permissionEscalation, `forbidden permission flag rejected: ${flag}`, false)
    }
    record.state = 'running'
    record.stopRequested = false
    record.stopReason = undefined
    const running = spawnBounded(argv, {
      cwd,
      env: buildMinimalCliEnv(process.env),
      timeoutMs: this.deps.config.workers.timeoutMs,
      outputMaxBytes: this.deps.config.workers.outputMaxBytes,
      ...(this.deps.killGraceMs === undefined ? {} : { killGraceMs: this.deps.killGraceMs }),
    })
    record.child = running.child
    record.pid = running.pid
    const outcome = await running.outcome
    await this.finishFromOutcome(record, outcome, spec, argv, cwd)
  }

  async stop(handle: WorkerHandle, reason: string): Promise<void> {
    const record = this.findRecord(handle)
    if (record !== undefined) {
      record.stopReason = reason
      record.stopRequested = true
      if (record.activation !== undefined) {
        try {
          await record.activation.activation.dispose()
        } catch {
          // Teardown failure must not throw out of stop.
        }
        if (record.activation.status === undefined) {
          const status = this.syntheticStopStatus(reason)
          this.finish(record, status.state, {
            ...(status.error === undefined ? {} : { error: status.error }),
            ...(status.result === undefined ? {} : { result: status.result }),
          })
        }
        return
      }
      if (record.child !== undefined && record.child.exitCode === null && record.child.killed !== true) {
        try {
          record.child.kill('SIGTERM')
        } catch {
          // Process already gone.
        }
        const child = record.child
        const hard = setTimeout(() => {
          try {
            child.kill('SIGKILL')
          } catch {
            // Process already gone.
          }
        }, this.deps.killGraceMs ?? 2000)
        hard.unref?.()
        return
      }
    }
    const pid = record?.pid ?? handle.pid
    if (pid !== undefined && isPidAlive(pid)) {
      try {
        process.kill(pid, 'SIGTERM')
      } catch {
        // Process already gone.
      }
      const hard = setTimeout(() => {
        try {
          process.kill(pid, 'SIGKILL')
        } catch {
          // Process already gone.
        }
      }, this.deps.killGraceMs ?? 2000)
      hard.unref?.()
    }
    if (record !== undefined && !record.finishing && !this.isTerminal(record.state)) {
      const status = this.syntheticStopStatus(reason)
      this.finish(record, status.state, {
        ...(status.error === undefined ? {} : { error: status.error }),
        ...(status.result === undefined ? {} : { result: status.result }),
      })
    }
  }

  async status(handle: WorkerHandle): Promise<WorkerStatus> {
    const record = this.findRecord(handle)
    if (record !== undefined) return this.statusOfRecord(record)
    const pid = handle.pid ?? (handle.externalId.startsWith('pid:') ? Number.parseInt(handle.externalId.slice(4), 10) : undefined)
    if (pid !== undefined && isPidAlive(pid)) {
      return { state: 'running', detail: 'pid-alive' }
    }
    return {
      state: 'failed',
      detail: 'reconciled',
      error: { code: 'worker_process_lost', message: 'worker process is no longer running', retryable: true },
    }
  }

  async attach(ref: { readonly sessionId?: string; readonly workerId?: string }): Promise<WorkerHandle | undefined> {
    const workerId = ref.workerId
    if (workerId === undefined || !workerId.startsWith('pid:')) return undefined
    const pid = Number.parseInt(workerId.slice(4), 10)
    if (!isPidAlive(pid)) return undefined
    return { externalId: workerId, pid }
  }

  async wait(handle: WorkerHandle, options: WorkerWaitOptions): Promise<WorkerStatus> {
    const record = this.findRecord(handle)
    if (record === undefined) {
      const status = await this.status(handle)
      if (this.isTerminal(status.state) || status.state === 'running') return status
      return status
    }
    if (this.isTerminal(record.state)) return this.statusOfRecord(record)
    if (options.signal.aborted) return await this.waitAborted(record)
    return await new Promise<WorkerStatus>((resolve) => {
      let done = false
      const finish = (status: WorkerStatus): void => {
        if (done) return
        done = true
        options.signal.removeEventListener('abort', onAbort)
        resolve(status)
      }
      const onAbort = (): void => {
        void this.waitAborted(record).then(finish)
      }
      options.signal.addEventListener('abort', onAbort, { once: true })
      void record.promise.then(finish)
    })
  }

  private async waitAborted(record: CliRecord): Promise<WorkerStatus> {
    if (this.isTerminal(record.state)) return this.statusOfRecord(record)
    const status = this.syntheticStopStatus(record.stopReason ?? 'aborted')
    this.finish(record, status.state, {
      ...(status.error === undefined ? {} : { error: status.error }),
      ...(status.result === undefined ? {} : { result: status.result }),
    })
    return status
  }

  private async startViaProvider(spec: WorkerSpec, ctx: WorkerAdapterStartContext, prompt: string, cwd: string): Promise<WorkerHandle> {
    const runtime = this.providerRuntime()
    const providerName = this.providerName()
    if (runtime === undefined || providerName === undefined || typeof runtime.startActivation !== 'function') {
      throw new WorkerFailure(WORKER_ERROR_CODES.agentUnavailable, 'subagent provider is unavailable', false)
    }
    const parent = await this.deps.resolveParentAgent?.(ctx.botId)
    if (parent === undefined) {
      throw new WorkerFailure(WORKER_ERROR_CODES.agentUnavailable, 'Bot Home agent is unavailable for subagent provider execution', false)
    }
    let activation: Awaited<ReturnType<NonNullable<SubagentRuntimeLike['startActivation']>>>
    try {
      activation = await runtime.startActivation({
        provider: providerName,
        label: `worker-${ctx.workerRunId}`,
        parent,
        prompt: [{ type: 'text', text: prompt }],
        cwd,
        signal: ctx.signal,
        delivery: 'caller',
      })
    } catch (error) {
      const code = typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
        ? error.code
        : 'provider-start-failed'
      throw new WorkerFailure(WORKER_ERROR_CODES.agentUnavailable, `subagent provider start failed: ${code}`, false)
    }
    const handle: WorkerHandle = {
      externalId: activation.childId,
      sessionId: activation.childId,
      worktree: cwd,
      command: `subagent:${providerName}`,
      permissionSnapshot: ctx.permissionSnapshot ?? {
        preset: 'provider-default',
        sandbox: 'provider-default',
        approval: 'provider-default',
      },
    }
    const record = this.createRecord(handle)
    record.activation = { activation }
    record.state = 'running'
    void activation.result.then(async (result) => {
      const status = this.providerResultStatus(result, handle)
      if (status.result !== undefined) {
        const evidence = await this.evidenceFor(cwd)
        status.result.evidence === undefined && evidence !== undefined
          ? undefined
          : undefined
      }
      const evidence = await this.evidenceFor(cwd)
      const finalResult = status.result === undefined || evidence === undefined
        ? status.result
        : normalizeWorkerResult({ ...status.result, evidence: [...(status.result.evidence ?? []), ...evidence] })
      record.activation = { activation, status }
      this.finish(record, status.state, {
        ...(finalResult === undefined ? {} : { result: finalResult }),
        ...(status.error === undefined ? {} : { error: status.error }),
        ...(status.detail === undefined ? {} : { detail: status.detail }),
      })
      try {
        await activation.dispose()
      } catch {
        // Teardown failure does not change the captured result.
      }
    }, (error: unknown) => {
      const message = error instanceof Error ? error.message : 'provider run failed'
      this.finish(record, 'failed', {
        error: { code: 'provider_failed', message: truncateSummaryBytes(message, 512), retryable: true },
      })
    })
    return handle
  }

  private providerResultStatus(result: { readonly output?: readonly unknown[]; readonly stopReason?: string; readonly diagnostic?: string }, handle: WorkerHandle): WorkerStatus {
    const texts: string[] = []
    for (const block of result.output ?? []) {
      if (typeof block === 'object' && block !== null) {
        const record = block as Record<string, unknown>
        if (record.type === 'text' && typeof record.text === 'string') texts.push(record.text)
      }
    }
    const summary = truncateSummaryBytes(texts.join('\n').trim(), WORKER_SUMMARY_MAX_BYTES)
    const stopReason = result.stopReason ?? 'completed'
    const linkText = summary
    const links = /https?:\/\//.test(linkText) ? [...linkText.matchAll(/https?:\/\/[^\s)\]>'"`]+/g)].slice(0, 5).map(match => ({
      kind: (/\/(pull|merge_requests|pr)\//.test(match[0]) ? 'pr' : 'url') as 'pr' | 'url',
      value: match[0],
    })) : undefined
    if (stopReason === 'completed' || stopReason === 'max-tokens') {
      return {
        state: 'succeeded',
        result: normalizeWorkerResult({
          status: 'succeeded',
          summary: summary.length > 0 ? summary : 'worker completed',
          ...(links === undefined ? {} : { links }),
        }),
      }
    }
    if (stopReason === 'aborted') {
      return { state: 'canceled', detail: 'provider aborted' }
    }
    return {
      state: 'failed',
      error: {
        code: stopReason === 'refusal' ? 'provider_refusal' : 'provider_error',
        message: truncateSummaryBytes(result.diagnostic ?? `provider ended: ${stopReason}`, 512),
        retryable: stopReason === 'error',
      },
      ...(summary.length > 0 ? { result: normalizeWorkerResult({ status: 'failed', summary }) } : {}),
    }
    void handle
  }

  private async finishFromOutcome(
    record: CliRecord,
    outcome: ProcessOutcome,
    spec: WorkerSpec,
    argv: readonly string[],
    cwd: string,
  ): Promise<void> {
    if (record.finishing) return
    record.finishing = true
    const parsed = parseCliOutput(this.deps.kind, outcome.stdout)
    if (parsed.sessionId !== undefined) record.sessionId = parsed.sessionId
    const evidence = await this.evidenceFor(cwd)
    const finishWith = (status: WorkerStatus): void => {
      const evidenceResult = status.result === undefined || evidence === undefined
        ? status.result
        : normalizeWorkerResult({ ...status.result, evidence: [...(status.result.evidence ?? []), ...evidence] })
      this.finish(record, status.state, {
        ...(evidenceResult === undefined ? {} : { result: evidenceResult }),
        ...(status.error === undefined ? {} : { error: status.error }),
        ...(status.detail === undefined ? {} : { detail: status.detail }),
      })
      record.finishing = false
    }
    void spec
    void argv
    if (outcome.timedOut) {
      finishWith({ state: 'failed', error: { code: WORKER_ERROR_CODES.timeout, message: 'worker timed out', retryable: true } })
      return
    }
    if (outcome.aborted || record.stopRequested) {
      const status = this.syntheticStopStatus(record.stopReason ?? 'aborted')
      finishWith(status)
      return
    }
    if (outcome.spawnError !== undefined) {
      const missing = outcome.spawnError === 'ENOENT'
      finishWith({
        state: 'failed',
        error: {
          code: missing ? WORKER_ERROR_CODES.commandNotFound : 'worker_spawn_failed',
          message: missing ? 'worker command not found' : truncateSummaryBytes(outcome.spawnError, 512),
          retryable: false,
        },
      })
      return
    }
    if (outcome.code === 0) {
      if (parsed.isError === true) {
        finishWith({
          state: 'failed',
          error: {
            code: 'worker_reported_error',
            message: parsed.summary === undefined ? 'worker reported an error' : truncateSummaryBytes(parsed.summary, 512),
            retryable: false,
          },
        })
        return
      }
      const summary = parsed.summary !== undefined && parsed.summary.length > 0
        ? parsed.summary
        : truncateSummaryBytes(outcome.stdout.trim() || 'worker completed', WORKER_SUMMARY_MAX_BYTES)
      const links = /https?:\/\//.test(summary)
        ? [...summary.matchAll(/https?:\/\/[^\s)\]>'"`]+/g)].slice(0, 5).map(match => ({
          kind: (/\/(pull|merge_requests|pr)\//.test(match[0]) ? 'pr' : 'url') as 'pr' | 'url',
          value: match[0],
        }))
        : undefined
      finishWith({
        state: 'succeeded',
        result: normalizeWorkerResult({
          status: 'succeeded',
          summary,
          ...(links === undefined ? {} : { links }),
        }),
      })
      return
    }
    const failure = classifyCliFailure(outcome.code, outcome.stderr, outcome.stdout)
    const summary = parsed.summary !== undefined && parsed.summary.length > 0 ? parsed.summary : failure.message
    finishWith({
      state: 'failed',
      error: { code: failure.code, message: failure.message, retryable: failure.retryable },
      result: normalizeWorkerResult({ status: 'failed', summary }),
    })
  }

  private async evidenceFor(worktree: string): Promise<WorkerEvidence[] | undefined> {
    if (this.deps.gitDiffStat !== undefined) {
      const stat = await this.deps.gitDiffStat(worktree)
      if (stat === undefined || stat.length === 0) return undefined
      return [{ kind: 'command', ref: 'git diff --stat', note: truncateSummaryBytes(stat, 2000) }]
    }
    return await gitDiffStatEvidence(worktree)
  }

  private syntheticStopStatus(reason: string): WorkerStatus {
    if (reason === 'timeout') {
      return { state: 'failed', error: { code: WORKER_ERROR_CODES.timeout, message: 'worker timed out', retryable: true } }
    }
    if (reason === 'budget-exceeded') {
      return { state: 'failed', error: { code: WORKER_ERROR_CODES.budgetExceeded, message: 'worker stopped: budget exceeded', retryable: false } }
    }
    return { state: 'canceled', detail: truncateSummaryBytes(reason, 200) }
  }

  private isTerminal(state: WorkerState): boolean {
    return state === 'succeeded' || state === 'failed' || state === 'canceled' || state === 'dead'
  }

  private createRecord(handle: WorkerHandle): CliRecord {
    let resolve!: (status: WorkerStatus) => void
    const promise = new Promise<WorkerStatus>((res) => { resolve = res })
    const record: CliRecord = {
      handle,
      state: 'running',
      stopRequested: false,
      finishing: false,
      promise,
      resolve,
      waiters: [],
    }
    this.records.set(handle.externalId, record)
    if (handle.pid !== undefined) this.records.set(`pid:${handle.pid}`, record)
    return record
  }

  private findRecord(handle: WorkerHandle): CliRecord | undefined {
    const direct = this.records.get(handle.externalId)
    if (direct !== undefined) return direct
    if (handle.sessionId !== undefined) return this.records.get(handle.sessionId)
    if (handle.pid !== undefined) return this.records.get(`pid:${handle.pid}`)
    return undefined
  }

  private statusOfRecord(record: CliRecord): WorkerStatus {
    return {
      state: record.state,
      ...(record.detail === undefined ? {} : { detail: record.detail }),
      ...(record.result === undefined ? {} : { result: record.result }),
      ...(record.error === undefined ? {} : { error: record.error }),
    }
  }

  private finish(record: CliRecord, state: WorkerState, data: {
    readonly result?: WorkerResult
    readonly error?: WorkerStatus['error']
    readonly detail?: string
  }): void {
    if (this.isTerminal(record.state)) return
    record.state = state
    record.detail = data.detail
    record.result = data.result
    record.error = data.error
    const status = this.statusOfRecord(record)
    record.resolve(status)
    for (const waiter of record.waiters) waiter(status)
    record.waiters.length = 0
  }
}
