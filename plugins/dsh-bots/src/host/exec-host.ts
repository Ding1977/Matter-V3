/**
 * DSH execution-host (SSH) integration for `@matter/dsh-bots` (§16.19 L2).
 *
 * All remote file and command work goes through the installed DSH
 * `ctx.execHosts` registry (`@deepseek-ai/dsh-exec-host`) and
 * `ExecHostFiles` (`@deepseek-ai/dsh-fs-exec-host`). This module never spawns
 * ssh itself and never fakes a remote connection. Origin state (Bots,
 * Activity, outbox, worker runs, worktree metadata) stays in the origin
 * `dsh_bots` domain; only remote file access, git worktree work, and session
 * execution placement use the execution host.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { ExecHostCapabilities, ExecHostContext, ExecHostRegistry } from '@deepseek-ai/dsh-exec-host'
import { ExecHostFiles, type ExecHostFileOperations } from '@deepseek-ai/dsh-fs-exec-host'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { posix, win32 } from 'node:path'
import { z } from 'zod'
import { BOT_ERROR_CODES } from '../shared/error-codes.ts'
import type { BotSkillDto } from '../shared/remote-types.ts'
import {
  LOCAL_HOST_ID,
  normalizeHostId,
  parseHostId,
  type ParsedHostId,
} from '../shared/host-identity.ts'
import type { Config } from './config.ts'
import {
  BOT_FOLDER_PATTERN,
  BOT_HOME_SKILL_SOURCE,
  BOT_SKILL_NAME_PATTERN,
  BotValidationError,
  countMemoryTopics,
  extractPurpose,
  parseSkillFrontmatter,
  renderBotContextText,
  truncateText,
} from './home-dir.ts'

/** Stable failure kinds raised by the execution-host integration. */
export type ExecHostFailureKind =
  | 'invalid'
  | 'disabled'
  | 'denied'
  | 'not-ready'
  | 'upstream-unavailable'

/** Typed failure carrying a stable reason and safe details. */
export class ExecHostFailure extends Error {
  /**
   * @param kind - broad failure classification for Remote/Worker mapping.
   * @param reason - stable machine-readable reason.
   * @param message - bounded diagnostic.
   * @param details - safe structured details.
   */
  constructor(
    readonly kind: ExecHostFailureKind,
    readonly reason: string,
    message: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message)
    this.name = 'ExecHostFailure'
  }
}

/** Minimal structural view of the installed exec-host-policy service. */
export type AllowedHostLike =
  | { readonly kind: 'local' }
  | { readonly kind: 'exec-host'; readonly id: string; readonly cwd: string }

export interface ExecHostPolicyLike {
  readonly localAlias?: string
  allowedHosts?(session: unknown): readonly AllowedHostLike[]
  currentHost?(session: unknown): AllowedHostLike
  setAllowedHosts?(session: unknown, hosts: readonly AllowedHostLike[]): void
  setCurrentHost?(agent: unknown, host: AllowedHostLike, signal?: AbortSignal): Promise<void> | void
}

/** Minimal structural view of the installed `execHostOption` workspace service. */
export interface ExecHostOptionLike {
  createWorkspace?(handle: string, cwd: string, signal?: AbortSignal): Promise<{ readonly path: string }> | { readonly path: string }
}

/** Read a Cordis service by name without declaring a compile-time dependency. */
export function getCtxService<T>(ctx: Context | unknown, name: string): T | undefined {
  const getter = (ctx as { readonly get?: (serviceName: string) => unknown } | undefined)?.get
  if (typeof getter !== 'function') return undefined
  try {
    return getter.call(ctx, name) as T | undefined
  } catch {
    return undefined
  }
}

/** Registered exec-host registry, when the DSH exec-host bundle is active. */
export function getExecHostRegistry(ctx: Context | unknown): ExecHostRegistry | undefined {
  return getCtxService<ExecHostRegistry>(ctx, 'execHosts')
}

/** Exec-host-policy service, when the DSH exec-host bundle is active. */
export function getExecHostPolicy(ctx: Context | unknown): ExecHostPolicyLike | undefined {
  return getCtxService<ExecHostPolicyLike>(ctx, 'execHostPolicy')
}

/** Exec-host remote workspace service, when the DSH exec-host bundle is active. */
export function getExecHostOption(ctx: Context | unknown): ExecHostOptionLike | undefined {
  return getCtxService<ExecHostOptionLike>(ctx, 'execHostOption')
}

/** Resolved local host (no SSH execution). */
export interface LocalResolvedHost {
  readonly kind: 'local'
  readonly hostId: typeof LOCAL_HOST_ID
}

/** Resolved SSH execution host backed by one registered DSH handle. */
export interface SshResolvedHost {
  readonly kind: 'ssh'
  readonly hostId: string
  readonly alias: string
  readonly handle: string
  readonly displayName: string
  readonly registry: ExecHostRegistry
}

/** One validated Bot execution host. */
export type ResolvedHost = LocalResolvedHost | SshResolvedHost

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Validate `hostId` against Config and the registered DSH execution hosts.
 * @param ctx - plugin context.
 * @param config - resolved plugin config.
 * @param hostIdInput - persisted or requested host id (`local` / `ssh:<alias>`).
 * @returns the resolved host; throws `ExecHostFailure` when disabled or unsupported.
 */
export function resolveHost(ctx: Context | unknown, config: Config, hostIdInput: string | undefined | null): ResolvedHost {
  if (hostIdInput === undefined || hostIdInput === null || hostIdInput === '') {
    return { kind: 'local', hostId: LOCAL_HOST_ID }
  }
  const parsed = parseHostId(hostIdInput)
  if (!parsed.ok) {
    throw new ExecHostFailure('invalid', parsed.reason, `invalid hostId: ${parsed.reason}`)
  }
  if (parsed.parsed.kind === 'local') return { kind: 'local', hostId: LOCAL_HOST_ID }
  const host = parsed.parsed
  const execHost = config.execHost ?? { enabled: false, aliases: [] }
  if (!execHost.enabled) {
    throw new ExecHostFailure(
      'disabled',
      'exec-host-disabled',
      `execution host "${parsed.hostId}" requires Config.execHost.enabled=true`,
      { alias: host.alias },
    )
  }
  const aliases = execHost.aliases ?? []
  if (aliases.length > 0 && !aliases.includes(host.alias)) {
    throw new ExecHostFailure(
      'denied',
      'alias-not-allowed',
      `SSH alias "${host.alias}" is not listed in Config.execHost.aliases`,
      { alias: host.alias },
    )
  }
  const registry = getExecHostRegistry(ctx)
  if (registry === undefined) {
    throw new ExecHostFailure(
      'not-ready',
      'exec-host-unavailable',
      'DSH execution-host registry (execHosts) is unavailable; enable the exec-host bundle in the profile',
      { service: 'execHosts', alias: host.alias },
    )
  }
  let hosts: readonly { readonly handle: string; readonly displayName: string }[]
  try {
    hosts = registry.list()
  } catch (error) {
    throw new ExecHostFailure('not-ready', 'exec-host-unavailable', `execution-host registry failed: ${messageOf(error)}`, {
      service: 'execHosts',
      alias: host.alias,
    })
  }
  const found = hosts.find(entry => entry.handle === host.handle)
  if (found === undefined) {
    throw new ExecHostFailure(
      'not-ready',
      'host-not-registered',
      `execution host handle "${host.handle}" is not registered; configure ~/.ssh/config alias "${host.alias}" and enable @deepseek-ai/dsh-client-ui-exec-host`,
      { service: 'execHosts', alias: host.alias, handle: host.handle },
    )
  }
  return {
    kind: 'ssh',
    hostId: parsed.hostId,
    alias: host.alias,
    handle: host.handle,
    displayName: found.displayName,
    registry,
  }
}

/** Require the exec-host policy and workspace services for remote Sessions. */
export function requireRemoteSessionServices(ctx: Context | unknown): void {
  if (getExecHostPolicy(ctx) === undefined) {
    throw new ExecHostFailure(
      'not-ready',
      'exec-host-policy-unavailable',
      'DSH exec-host-policy is unavailable; enable the exec-host bundle for remote Bot/Worker sessions',
      { service: 'execHostPolicy' },
    )
  }
  if (getExecHostOption(ctx) === undefined) {
    throw new ExecHostFailure(
      'not-ready',
      'exec-host-option-unavailable',
      'DSH execHostOption workspace service is unavailable; enable @deepseek-ai/dsh-client-ui-exec-host',
      { service: 'execHostOption' },
    )
  }
}

/** Map an execution-host failure to a stable `dshBots` Remote error. */
export function execHostFailureToRemoteError(error: ExecHostFailure): RemoteError {
  switch (error.kind) {
    case 'invalid':
    case 'disabled':
    case 'denied':
      return new RemoteError(BOT_ERROR_CODES.invalid, error.message, { field: 'hostId', reason: error.reason })
    case 'not-ready':
      return new RemoteError(BOT_ERROR_CODES.notReady, error.message, {
        service: typeof error.details.service === 'string' ? error.details.service : 'execHosts',
        reason: error.reason,
      })
    case 'upstream-unavailable':
      return new RemoteError(BOT_ERROR_CODES.upstreamUnavailable, error.message, {
        causeCode: error.reason,
        reason: error.message,
      })
  }
}

/** Map an execution-host failure to a bounded Worker failure classification. */
export function execHostFailureToWorkerInfo(error: ExecHostFailure): { readonly code: string; readonly message: string; readonly retryable: boolean } {
  const bounded = error.message.length > 512 ? error.message.slice(0, 512) : error.message
  return { code: 'exec_host_unavailable', message: bounded, retryable: error.kind === 'upstream-unavailable' }
}

function remoteCodeOf(error: unknown): string | undefined {
  const seen = new Set<unknown>()
  let current: unknown = error
  while (current !== null && current !== undefined && !seen.has(current)) {
    seen.add(current)
    if (typeof current === 'object') {
      const record = current as { readonly code?: unknown; readonly remote?: { readonly code?: unknown }; readonly cause?: unknown }
      if (typeof record.remote?.code === 'string' && record.remote.code.length > 0) return record.remote.code
      if (typeof record.code === 'string' && record.code.length > 0) return record.code
      current = record.cause
    } else {
      break
    }
  }
  return undefined
}

/**
 * Recognize an execution-host failure anywhere in a cause chain.
 * @param error - thrown value from home/session/worktree integration.
 * @returns typed failure when the cause carries an `EXEC_HOST_*` code or is an `ExecHostFailure`.
 */
export function mapExecHostFailure(error: unknown): ExecHostFailure | undefined {
  if (error instanceof ExecHostFailure) return error
  const seen = new Set<unknown>()
  let current: unknown = error
  while (current !== null && current !== undefined && !seen.has(current)) {
    seen.add(current)
    if (current instanceof ExecHostFailure) return current
    const record = typeof current === 'object' ? current as { readonly code?: unknown; readonly message?: unknown; readonly cause?: unknown } : undefined
    const code = typeof record?.code === 'string' ? record.code : undefined
    if (code !== undefined && code.startsWith('EXEC_HOST_')) {
      const message = typeof record?.message === 'string' && record.message.length > 0 ? record.message : 'execution host is unavailable'
      return new ExecHostFailure('upstream-unavailable', code, message, { causeCode: code })
    }
    current = record?.cause
  }
  return undefined
}

interface RemoteFsResult {
  readonly text?: string
  readonly path?: string
  readonly exists?: boolean
  readonly isFile?: boolean
  readonly isDirectory?: boolean
  readonly size?: number
}

type RemoteFsOp = 'mkdir' | 'chmod' | 'stat' | 'realpath' | 'rm' | 'unlink' | 'readText' | 'writeExclusive'

interface RemoteFsArgs {
  readonly op: RemoteFsOp
  readonly path: string
  readonly mode?: number
  readonly content?: string
}

const remoteFsResultSchema: z.ZodType<RemoteFsResult> = z.object({
  text: z.string().optional(),
  path: z.string().optional(),
  exists: z.boolean().optional(),
  isFile: z.boolean().optional(),
  isDirectory: z.boolean().optional(),
  size: z.number().optional(),
})

/** Self-contained remote function: the execution daemon runs only this source text. */
async function remoteFsOp(args: RemoteFsArgs, host: ExecHostContext): Promise<RemoteFsResult> {
  if (args.op === 'mkdir') {
    const mode = args.mode ?? 0o700
    await host.fs.mkdir(args.path, { recursive: true, mode })
    try {
      await host.fs.chmod(args.path, mode)
    } catch {
      // Permission tightening is best effort on file systems without chmod.
    }
    return { path: args.path }
  }
  if (args.op === 'chmod') {
    await host.fs.chmod(args.path, args.mode ?? 0o700)
    return { path: args.path }
  }
  if (args.op === 'stat') {
    try {
      const info = await host.fs.stat(args.path)
      return { exists: true, isFile: info.isFile(), isDirectory: info.isDirectory(), size: info.size }
    } catch (error) {
      const code = (error as { readonly code?: unknown } | null)?.code
      if (code === 'ENOENT' || code === 'ENOTDIR') return { exists: false }
      throw error
    }
  }
  if (args.op === 'realpath') {
    return { path: await host.fs.realpath(args.path) }
  }
  if (args.op === 'rm') {
    await host.fs.rm(args.path, { recursive: true, force: true })
    return {}
  }
  if (args.op === 'unlink') {
    await host.fs.unlink(args.path)
    return {}
  }
  if (args.op === 'readText') {
    return { text: await host.fs.readFile(args.path, 'utf8') }
  }
  await host.fs.writeFile(args.path, args.content ?? '', {
    encoding: 'utf8',
    flag: 'wx',
    mode: args.mode ?? 0o600,
  })
  return { path: args.path }
}

interface RemoteGitResult {
  readonly ok: boolean
  readonly code: number | null
  readonly stdout: string
  readonly stderr: string
  readonly stdoutTruncated: boolean
}

interface RemoteGitArgs {
  readonly cwd: string
  readonly args: readonly string[]
}

const remoteGitResultSchema: z.ZodType<RemoteGitResult> = z.object({
  ok: z.boolean(),
  code: z.number().nullable(),
  stdout: z.string(),
  stderr: z.string(),
  stdoutTruncated: z.boolean(),
})

/** Self-contained remote function running one argv-array git command without a shell. */
async function remoteGitOp(args: RemoteGitArgs, host: ExecHostContext): Promise<RemoteGitResult> {
  const result = await host.exec(['git', '-C', args.cwd, ...args.args])
  return {
    ok: result.exitCode === 0,
    code: result.exitCode,
    stdout: result.stdout,
    stderr: result.stderr,
    stdoutTruncated: result.stdoutTruncated,
  }
}

function remotePathApi(home: string): typeof posix {
  return home.includes('\\') ? win32 as unknown as typeof posix : posix
}

const GIT_TIMEOUT_MS = 30_000

/** Official DSH execution-host operations used by Bot homes, sessions, and worktrees. */
export class ExecHostOperations {
  private filesRegistry: ExecHostRegistry | undefined
  private filesInstance: ExecHostFiles | undefined
  private fsRunner: ((handle: string, args: RemoteFsArgs, options: { readonly signal: AbortSignal }) => Promise<RemoteFsResult>) | undefined
  private fsRunnerRegistry: ExecHostRegistry | undefined
  private gitRunner: ((handle: string, args: RemoteGitArgs, options: { readonly signal: AbortSignal }) => Promise<RemoteGitResult>) | undefined
  private gitRunnerRegistry: ExecHostRegistry | undefined
  private readonly capabilitiesCache = new Map<string, Promise<ExecHostCapabilities>>()

  /** @param ctx - plugin context containing the optional `execHosts` service. */
  constructor(private readonly ctx: Context | unknown) {}

  private registry(): ExecHostRegistry {
    const registry = getExecHostRegistry(this.ctx)
    if (registry === undefined) {
      throw new ExecHostFailure(
        'not-ready',
        'exec-host-unavailable',
        'DSH execution-host registry (execHosts) is unavailable',
        { service: 'execHosts' },
      )
    }
    return registry
  }

  /** `ExecHostFiles` operations bound to one registered handle. */
  files(handle: string): ExecHostFileOperations {
    const registry = this.registry()
    if (this.filesRegistry !== registry || this.filesInstance === undefined) {
      this.filesInstance = new ExecHostFiles(registry)
      this.filesRegistry = registry
    }
    return this.filesInstance.files(registry.handle(handle))
  }

  /** Open or reuse the execution host connection and read its capabilities. */
  async capabilities(handle: string, signal?: AbortSignal): Promise<ExecHostCapabilities> {
    const cached = this.capabilitiesCache.get(handle)
    if (cached !== undefined) return await cached
    const promise = (async (): Promise<ExecHostCapabilities> => {
      try {
        const registry = this.registry()
        const openSignal = signal ?? new AbortController().signal
        return await registry.capabilities(registry.handle(handle), { signal: openSignal })
      } catch (error) {
        this.capabilitiesCache.delete(handle)
        if (error instanceof ExecHostFailure) throw error
        const mapped = mapExecHostFailure(error)
        if (mapped !== undefined) throw mapped
        const code = remoteCodeOf(error) ?? 'exec-host-open-failed'
        throw new ExecHostFailure('upstream-unavailable', code, messageOf(error), { causeCode: code, handle, service: 'execHosts' })
      }
    })()
    this.capabilitiesCache.set(handle, promise)
    try {
      return await promise
    } catch (error) {
      if (this.capabilitiesCache.get(handle) === promise) this.capabilitiesCache.delete(handle)
      throw error
    }
  }

  private fsRunnerFor(registry: ExecHostRegistry): (handle: string, args: RemoteFsArgs, options: { readonly signal: AbortSignal }) => Promise<RemoteFsResult> {
    if (this.fsRunner !== undefined && this.fsRunnerRegistry === registry) return this.fsRunner
    const runner = registry.define<RemoteFsArgs, RemoteFsResult>(remoteFsOp, { result: remoteFsResultSchema })
    const wrapped = async (handle: string, args: RemoteFsArgs, options: { readonly signal: AbortSignal }): Promise<RemoteFsResult> =>
      await runner(registry.handle(handle), args, { signal: options.signal })
    this.fsRunner = wrapped
    this.fsRunnerRegistry = registry
    return wrapped
  }

  private gitRunnerFor(registry: ExecHostRegistry): (handle: string, args: RemoteGitArgs, options: { readonly signal: AbortSignal }) => Promise<RemoteGitResult> {
    if (this.gitRunner !== undefined && this.gitRunnerRegistry === registry) return this.gitRunner
    const runner = registry.define<RemoteGitArgs, RemoteGitResult>(remoteGitOp, { result: remoteGitResultSchema })
    const wrapped = async (handle: string, args: RemoteGitArgs, options: { readonly signal: AbortSignal }): Promise<RemoteGitResult> =>
      await runner(registry.handle(handle), args, { signal: options.signal })
    this.gitRunner = wrapped
    this.gitRunnerRegistry = registry
    return wrapped
  }

  private async callFs(handle: string, args: RemoteFsArgs, signal?: AbortSignal): Promise<RemoteFsResult> {
    const registry = this.registry()
    const runner = this.fsRunnerFor(registry)
    try {
      return await runner(handle, args, { signal: signal ?? new AbortController().signal })
    } catch (error) {
      if (error instanceof ExecHostFailure) throw error
      const code = remoteCodeOf(error)
      if (code !== undefined && (/^(ENOENT|ENOTDIR|EEXIST|EACCES|EPERM|EROFS|ENOSPC)$/.test(code) || code.startsWith('FS_'))) {
        const wrapped = Object.assign(new Error(messageOf(error)), { code })
        throw wrapped
      }
      if (code !== undefined && code.startsWith('EXEC_HOST_') && code !== 'EXEC_HOST_RUN_FAILED') {
        throw new ExecHostFailure('upstream-unavailable', code, messageOf(error), { causeCode: code, handle, service: 'execHosts' })
      }
      const mapped = mapExecHostFailure(error)
      if (mapped !== undefined) throw mapped
      const failureCode = code ?? 'exec-host-fs-failed'
      throw new ExecHostFailure('upstream-unavailable', failureCode, messageOf(error), { causeCode: failureCode, handle, service: 'execHosts' })
    }
  }

  async ensureDirectory(handle: string, path: string, mode = 0o700, signal?: AbortSignal): Promise<void> {
    await this.callFs(handle, { op: 'mkdir', path, mode }, signal)
  }

  async chmod(handle: string, path: string, mode: number): Promise<void> {
    await this.callFs(handle, { op: 'chmod', path, mode })
  }

  async stat(handle: string, path: string, signal?: AbortSignal): Promise<{ readonly exists: boolean; readonly isFile?: boolean; readonly isDirectory?: boolean; readonly size?: number }> {
    const result = await this.callFs(handle, { op: 'stat', path }, signal)
    return {
      exists: result.exists === true,
      ...(result.isFile === undefined ? {} : { isFile: result.isFile }),
      ...(result.isDirectory === undefined ? {} : { isDirectory: result.isDirectory }),
      ...(result.size === undefined ? {} : { size: result.size }),
    }
  }

  async realpath(handle: string, path: string, signal?: AbortSignal): Promise<string> {
    const result = await this.callFs(handle, { op: 'realpath', path }, signal)
    if (typeof result.path !== 'string' || result.path.length === 0) {
      throw new ExecHostFailure('upstream-unavailable', 'exec-host-invalid-result', 'execution host realpath returned no path', { handle })
    }
    return result.path
  }

  async remove(handle: string, path: string): Promise<void> {
    await this.callFs(handle, { op: 'rm', path })
  }

  async unlink(handle: string, path: string): Promise<void> {
    await this.callFs(handle, { op: 'unlink', path })
  }

  async readText(handle: string, path: string): Promise<string> {
    const result = await this.callFs(handle, { op: 'readText', path })
    return typeof result.text === 'string' ? result.text : ''
  }

  async writeExclusive(handle: string, path: string, content: string, mode = 0o600): Promise<void> {
    await this.callFs(handle, { op: 'writeExclusive', path, content, mode })
  }

  async git(handle: string, cwd: string, args: readonly string[], timeoutMs = GIT_TIMEOUT_MS): Promise<RemoteGitResult> {
    const registry = this.registry()
    const runner = this.gitRunnerFor(registry)
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    timer.unref?.()
    try {
      const result = await runner(handle, { cwd, args }, { signal: controller.signal })
      return result
    } catch (error) {
      const code = remoteCodeOf(error)
      const message = messageOf(error)
      if (code === 'ENOENT' || /ENOENT|not found/i.test(message)) {
        return { ok: false, code: null, stdout: '', stderr: 'git-not-found', stdoutTruncated: false }
      }
      if (controller.signal.aborted) {
        throw new ExecHostFailure('upstream-unavailable', 'git-timeout', 'remote git command timed out', { causeCode: 'git-timeout', handle })
      }
      if (error instanceof ExecHostFailure) throw error
      if (code !== undefined && code.startsWith('EXEC_HOST_') && code !== 'EXEC_HOST_RUN_FAILED') {
        throw new ExecHostFailure('upstream-unavailable', code, message, { causeCode: code, handle, service: 'execHosts' })
      }
      const mapped = mapExecHostFailure(error)
      if (mapped !== undefined) throw mapped
      throw new ExecHostFailure('upstream-unavailable', code ?? 'exec-host-git-failed', message, {
        causeCode: code ?? 'exec-host-git-failed',
        handle,
        service: 'execHosts',
      })
    } finally {
      clearTimeout(timer)
    }
  }
}

/** Create the local placeholder standing for a remote directory via DSH `execHostOption`. */
export async function createRemoteWorkspacePlaceholder(
  ctx: Context | unknown,
  host: SshResolvedHost,
  remoteCwd: string,
  signal?: AbortSignal,
): Promise<{ readonly placeholderDir: string; readonly remoteCwd: string }> {
  const option = getExecHostOption(ctx)
  if (option === undefined || typeof option.createWorkspace !== 'function') {
    throw new ExecHostFailure(
      'not-ready',
      'exec-host-option-unavailable',
      'DSH execHostOption workspace service is unavailable; enable @deepseek-ai/dsh-client-ui-exec-host',
      { service: 'execHostOption' },
    )
  }
  const openSignal = signal ?? new AbortController().signal
  try {
    const created = await option.createWorkspace(host.handle, remoteCwd, openSignal)
    const placeholderDir = typeof created?.path === 'string' && created.path.length > 0 ? created.path : undefined
    if (placeholderDir === undefined) {
      throw new ExecHostFailure('upstream-unavailable', 'exec-host-workspace-failed', 'execHostOption.createWorkspace returned no local directory', {
        handle: host.handle,
      })
    }
    return { placeholderDir, remoteCwd }
  } catch (error) {
    if (error instanceof ExecHostFailure) throw error
    const code = remoteCodeOf(error) ?? 'exec-host-workspace-failed'
    if (code === 'execHostOption/not-a-directory') {
      throw new ExecHostFailure('invalid', 'remote-not-a-directory', messageOf(error), { causeCode: code, handle: host.handle })
    }
    if (code === 'execHostOption/unknown-host') {
      throw new ExecHostFailure('not-ready', 'host-not-registered', messageOf(error), { service: 'execHosts', reason: code, handle: host.handle })
    }
    const mapped = mapExecHostFailure(error)
    if (mapped !== undefined) throw mapped
    throw new ExecHostFailure('upstream-unavailable', code, messageOf(error), { causeCode: code, handle: host.handle, service: 'execHostOption' })
  }
}

/**
 * Record remote execution placement on one Session Agent through `execHostPolicy`.
 * Never falls back to local execution: if the host cannot be selected this fails.
 */
export async function applyRemoteSessionPlacement(
  ctx: Context | unknown,
  agent: unknown,
  handle: string,
  remoteCwd: string,
  signal?: AbortSignal,
): Promise<void> {
  const policy = getExecHostPolicy(ctx)
  if (policy === undefined || typeof policy.setAllowedHosts !== 'function' || typeof policy.setCurrentHost !== 'function') {
    throw new ExecHostFailure(
      'not-ready',
      'exec-host-policy-unavailable',
      'DSH exec-host-policy is unavailable; remote Sessions cannot select an execution host',
      { service: 'execHostPolicy' },
    )
  }
  const session = (agent as { readonly session?: unknown } | undefined)?.session
  if (session === undefined || session === null || typeof session !== 'object') {
    throw new ExecHostFailure('not-ready', 'session-unavailable', 'Session Agent has no session to place on an execution host', {
      service: 'execHostPolicy',
    })
  }
  const host: AllowedHostLike = { kind: 'exec-host', id: handle, cwd: remoteCwd }
  try {
    policy.setAllowedHosts(session, [host])
  } catch (error) {
    throw new ExecHostFailure('not-ready', 'exec-host-placement-refused', messageOf(error), { service: 'execHostPolicy', handle })
  }
  let current: AllowedHostLike | undefined
  try {
    current = typeof policy.currentHost === 'function' ? policy.currentHost(session) : undefined
  } catch {
    current = undefined
  }
  if (current?.kind === 'exec-host' && current.id === handle && current.cwd === remoteCwd) return
  try {
    await policy.setCurrentHost(agent, host, signal)
  } catch (error) {
    const mapped = mapExecHostFailure(error)
    if (mapped !== undefined) throw mapped
    throw new ExecHostFailure('not-ready', 'exec-host-placement-refused', messageOf(error), {
      service: 'execHostPolicy',
      handle,
    })
  }
  if (typeof policy.currentHost === 'function') {
    let verified: AllowedHostLike | undefined
    try {
      verified = policy.currentHost(session)
    } catch {
      verified = undefined
    }
    if (verified?.kind !== 'exec-host' || verified.id !== handle || verified.cwd !== remoteCwd) {
      throw new ExecHostFailure('not-ready', 'remote-host-not-selected', 'Session tool calls did not select the execution host; refusing local fallback', {
        service: 'execHostPolicy',
        handle,
      })
    }
  }
}

/** Stable shape for remote home files and skill listings. */
export interface RemoteHomeProjection {
  readonly soulPreview?: string
  readonly purpose?: string
  readonly memoryTopicCount: number
  readonly skills: readonly BotSkillDto[]
}

function fsErrorCode(error: unknown): string | undefined {
  const seen = new Set<unknown>()
  let current: unknown = error
  while (current !== null && current !== undefined && !seen.has(current)) {
    seen.add(current)
    if (typeof current === 'object') {
      const record = current as { readonly code?: unknown; readonly cause?: unknown }
      if (typeof record.code === 'string' && record.code.length > 0) return record.code
      current = record.cause
    } else break
  }
  return undefined
}

/** Remote Bot home directory and home-file operations for one SSH host. */
export class RemoteBotHome {
  /**
   * @param ops - shared exec-host operations.
   * @param host - resolved SSH host.
   */
  constructor(
    private readonly ops: ExecHostOperations,
    readonly host: SshResolvedHost,
  ) {}

  /** Remote bots root: `<exec-host home>/.dsh/bots`. */
  async botsRoot(signal?: AbortSignal): Promise<string> {
    const capabilities = await this.ops.capabilities(this.host.handle, signal)
    if (typeof capabilities.home !== 'string' || capabilities.home.length === 0) {
      throw new ExecHostFailure('upstream-unavailable', 'exec-host-home-unavailable', 'execution host reported no home directory', {
        handle: this.host.handle,
      })
    }
    const api = remotePathApi(capabilities.home)
    return api.join(capabilities.home, '.dsh', 'bots')
  }

  private async pathApi(signal?: AbortSignal): Promise<typeof posix> {
    const capabilities = await this.ops.capabilities(this.host.handle, signal)
    return remotePathApi(typeof capabilities.home === 'string' ? capabilities.home : '')
  }

  /** Check whether one folder exists under the remote bots root (no symlink follow). */
  async folderExists(folder: string, signal?: AbortSignal): Promise<boolean> {
    const root = await this.botsRoot(signal)
    const api = await this.pathApi(signal)
    const files = this.ops.files(this.host.handle)
    try {
      const info = await files.lstat(api.join(root, folder), undefined, signal)
      return info !== undefined
    } catch (error) {
      const code = fsErrorCode(error)
      if (code === 'FS_NOT_FOUND' || code === 'ENOENT') return false
      const mapped = mapExecHostFailure(error)
      if (mapped !== undefined) throw mapped
      throw error
    }
  }

  /** Allocate a free folder name on the remote host. */
  async allocateFolder(base: string, takenFolders: ReadonlySet<string>, signal?: AbortSignal): Promise<string> {
    for (let index = 1; index < 10_000; index += 1) {
      const candidate = index === 1 ? base : `${base}-${index}`
      if (takenFolders.has(candidate)) continue
      if (!await this.folderExists(candidate, signal)) return candidate
    }
    throw new BotValidationError('folder', 'exhausted')
  }

  /**
   * Prepare the remote Bot home directory and initial files without overwriting existing ones.
   * @param folder - validated folder name.
   * @param signal - cancellation.
   * @returns canonical remote home directory path.
   */
  async prepareBotHome(folder: string, signal?: AbortSignal): Promise<string> {
    if (!BOT_FOLDER_PATTERN.test(folder)) throw new BotValidationError('folder', 'pattern')
    const root = await this.botsRoot(signal)
    const api = await this.pathApi(signal)
    const homeCandidate = api.join(root, folder)
    const files = this.ops.files(this.host.handle)
    let canonicalRoot: string
    let canonicalHome: string
    try {
      await this.ops.ensureDirectory(this.host.handle, root, 0o700, signal)
      await this.ops.ensureDirectory(this.host.handle, homeCandidate, 0o700, signal)
      const rootTarget = await files.resolve(root, signal === undefined ? undefined : { signal })
      const homeTarget = await files.resolve(homeCandidate, signal === undefined ? undefined : { signal })
      canonicalRoot = files.processPath(rootTarget)
      canonicalHome = files.processPath(homeTarget)
    } catch (error) {
      if (error instanceof BotValidationError) throw error
      const mapped = mapExecHostFailure(error)
      if (mapped !== undefined) throw mapped
      const code = fsErrorCode(error)
      if (code === 'FS_NOT_REGULAR_FILE' || code === 'ENOTDIR') throw new BotValidationError('folder', 'not-a-directory')
      throw error
    }
    const relative = api.relative(canonicalRoot, canonicalHome)
    if (relative === '' || relative.startsWith('..') || api.isAbsolute(relative)) {
      throw new BotValidationError('folder', 'symlink-outside-root')
    }
    try {
      await this.ops.ensureDirectory(this.host.handle, api.join(canonicalHome, 'skills'), 0o700, signal)
      await this.ops.ensureDirectory(this.host.handle, api.join(canonicalHome, 'memory'), 0o700, signal)
    } catch (error) {
      const mapped = mapExecHostFailure(error)
      if (mapped !== undefined) throw mapped
      throw error
    }
    await this.writeIfMissing(api.join(canonicalHome, 'AGENTS.md'), '# Agent Instructions\n', signal)
    await this.writeIfMissing(api.join(canonicalHome, 'SOUL.md'), '# Soul\n', signal)
    await this.writeIfMissing(api.join(canonicalHome, 'MEMORY.md'), '# Memory\n', signal)
    return canonicalHome
  }

  private async writeIfMissing(filePath: string, content: string, signal?: AbortSignal): Promise<void> {
    const files = this.ops.files(this.host.handle)
    try {
      const target = await files.resolve(filePath, signal === undefined ? undefined : { signal })
      await files.writeText(target, content, { kind: 'createIfAbsent' }, signal)
    } catch (error) {
      const code = fsErrorCode(error)
      if (code === 'FS_NOT_OBSERVED') return
      const mapped = mapExecHostFailure(error)
      if (mapped !== undefined) throw mapped
      throw error
    }
  }

  /** Read one text file inside the remote home; missing/errors degrade to undefined like local. */
  async readHomeFile(homeDir: string, relativePath: string, signal?: AbortSignal): Promise<string | undefined> {
    const api = await this.pathApi(signal)
    const files = this.ops.files(this.host.handle)
    try {
      const target = await files.resolve(api.join(homeDir, relativePath), signal === undefined ? undefined : { signal })
      return await files.readText(target, signal)
    } catch {
      return undefined
    }
  }

  /** List remote native-format `skills/` entries (SKILL.md/flat with frontmatter). */
  async listSkills(homeDir: string, signal?: AbortSignal): Promise<readonly BotSkillDto[]> {
    const api = await this.pathApi(signal)
    const files = this.ops.files(this.host.handle)
    try {
      const skillsPath = api.join(homeDir, 'skills')
      const target = await files.resolve(skillsPath, signal === undefined ? undefined : { signal })
      const info = await files.stat(target, signal)
      if (info?.type !== 'directory') return []
      const entries = await files.listDir(target, signal)
      const skills: BotSkillDto[] = []
      for (const entry of entries) {
        if (entry.name.startsWith('.')) continue
        let filePath: string | undefined
        if (entry.type === 'directory') filePath = api.join(skillsPath, entry.name, 'SKILL.md')
        else if (entry.type === 'file' && entry.name.endsWith('.md')) filePath = api.join(skillsPath, entry.name)
        if (filePath === undefined) continue
        try {
          const fileTarget = await files.resolve(filePath, signal === undefined ? undefined : { signal })
          const content = await files.readText(fileTarget, signal)
          const parsed = parseSkillFrontmatter(content)
          if (parsed.name === undefined || parsed.description === undefined) continue
          if (!BOT_SKILL_NAME_PATTERN.test(parsed.name) || parsed.description.length === 0) continue
          if (skills.some(existing => existing.name === parsed.name)) continue
          skills.push({ name: parsed.name, description: parsed.description, source: BOT_HOME_SKILL_SOURCE })
        } catch {
          // One unreadable skill entry is skipped; siblings remain available.
        }
      }
      return skills.sort((left, right) => left.name.localeCompare(right.name))
    } catch {
      return []
    }
  }

  /** Read the remote SOUL/MEMORY/skills projection for Bot DTOs. */
  async readProjection(homeDir: string, signal?: AbortSignal): Promise<RemoteHomeProjection> {
    const [soul, memory, skills] = await Promise.all([
      this.readHomeFile(homeDir, 'SOUL.md', signal),
      this.readHomeFile(homeDir, 'MEMORY.md', signal),
      this.listSkills(homeDir, signal),
    ])
    const soulTrimmed = soul?.trim()
    const purpose = extractPurpose(soulTrimmed)
    const soulPreview = soulTrimmed === undefined || soulTrimmed.length === 0 ? undefined : truncateText(soulTrimmed, 500)
    return {
      ...(soulPreview === undefined ? {} : { soulPreview }),
      ...(purpose === undefined ? {} : { purpose }),
      memoryTopicCount: countMemoryTopics(memory),
      skills,
    }
  }

  /** Render bounded read-only Bot context (SOUL summary + MEMORY index). */
  async renderPrompt(homeDir: string, signal?: AbortSignal): Promise<string> {
    const [soul, memory] = await Promise.all([
      this.readHomeFile(homeDir, 'SOUL.md', signal),
      this.readHomeFile(homeDir, 'MEMORY.md', signal),
    ])
    return renderBotContextText(soul, memory)
  }

  /** Listing helper for remote worktrees base path (`~` expands against the remote home). */
  async expandRemotePath(input: string, signal?: AbortSignal): Promise<string> {
    const capabilities = await this.ops.capabilities(this.host.handle, signal)
    const home = capabilities.home
    const api = remotePathApi(home)
    if (input === '~') return home
    if (input.startsWith('~/')) return api.join(home, input.slice(2))
    return api.resolve(input)
  }
}

/** Build a `RemoteBotHome` for a resolved SSH host. */
export function remoteHomeFor(ops: ExecHostOperations, host: SshResolvedHost): RemoteBotHome {
  return new RemoteBotHome(ops, host)
}

/** Convenience: resolve a host id and require remote session services when needed. */
export function resolveBotHost(
  ctx: Context | unknown,
  config: Config,
  hostIdInput: string | undefined | null,
  options: { readonly requireSession?: boolean } = {},
): ResolvedHost {
  const host = resolveHost(ctx, config, hostIdInput)
  if (options.requireSession === true && host.kind === 'ssh') requireRemoteSessionServices(ctx)
  return host
}

export { normalizeHostId, parseHostId, type ParsedHostId }
