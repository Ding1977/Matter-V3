/**
 * Gap worktree adapter (`worktree-adapter`).
 *
 * R4 prefers DSH native `ctx.worktrees` for local workers; this manager stays
 * as the degraded gap adapter used when the native service is absent or
 * rejects the request (`WORKTREE_*`, `worktree_native_rejected`), and for
 * remote execution hosts. It creates, lists, preflights, and removes linked
 * git worktrees under `Config.worktree.basePath`, serializing mutating
 * operations per repository with an in-process queue plus a 0600 lock marker.
 * Git (`git worktree list --porcelain`) is the only authority for what exists;
 * the manager keeps no durable worktree state machine. The legacy `worktrees`
 * table declaration was removed in #186; legacy rows stay on disk untouched and
 * are read directly from the per-record directory for frozen export only. v1
 * intentionally omits CoW/sparse/setup hooks/submodule recursion/Windows long
 * paths/WSL/cross-host lineage.
 */
import { createHash, randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { chmod, mkdir, readFile, realpath, rm, stat, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, posix, resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { LOCAL_HOST_ID, normalizeHostId, worktreeIdentityKey } from '../shared/host-identity.ts'
import type { Config } from './config.ts'
import type { DshBotsDomain } from './domain.ts'
import {
  ExecHostOperations,
  mapExecHostFailure,
  resolveHost,
} from './exec-host.ts'
import type { BotsLogger } from './metrics.ts'
import { SerialQueue } from './queue.ts'

/** Stable error codes raised by WorktreeManager. */
export type WorktreeErrorCode =
  | 'worktree/git-unavailable'
  | 'worktree/not-a-repository'
  | 'worktree/invalid-name'
  | 'worktree/locked'
  | 'worktree/branch-exists'
  | 'worktree/base-not-found'
  | 'worktree/create-failed'
  | 'worktree/not-found'
  | 'worktree/preflight-failed'
  | 'worktree/branch-not-merged'
  | 'worktree/remove-failed'
  | 'worktree/invalid-request'
  | 'worktree/host-unsupported'
  | 'worktree/host-unavailable'

/** Typed worktree failure with a stable code and bounded details. */
export class WorktreeError extends Error {
  /**
   * @param code - stable failure code.
   * @param message - bounded diagnostic.
   * @param details - structured detail safe for logs.
   */
  constructor(readonly code: WorktreeErrorCode, message: string, readonly details?: Record<string, unknown>) {
    super(message)
    this.name = 'WorktreeError'
  }
}

/** Public worktree information merged from git and `worktrees` metadata. */
export interface WorktreeInfo {
  readonly worktreeId: string
  readonly instanceId: string
  readonly hostId: string
  /** Host-qualified stable identity key (`wt2:<hostId>:<instanceId>`). */
  readonly identity: string
  readonly repoPath: string
  readonly path: string
  readonly branch: string
  readonly head: string
  readonly isMain: boolean
  readonly locked?: { readonly reason?: string }
  readonly prunable?: boolean
  readonly state: 'active' | 'removed'
  readonly ownerBotId?: string
  readonly ownerIssueId?: string
  readonly workerRunId?: string
  readonly parentWorktreeId?: string
  readonly createdAt: number
  readonly baseBranch?: string
  readonly baseOid?: string
  readonly updatedAt?: number
  readonly removedAt?: number
  readonly preservedRef?: string
}

/** Request accepted by `WorktreeManager.create`. */
export interface CreateWorktreeRequest {
  readonly repoPath: string
  readonly name?: string
  readonly baseBranch?: string
  readonly branch?: string
  readonly ownerBotId?: string
  readonly ownerIssueId?: string
  readonly workerRunId?: string
  readonly hostId?: string
  readonly parentWorktreeId?: string
}

/** Preflight report before removing one worktree. */
export interface WorktreePreflight {
  readonly clean: boolean
  readonly dirty?: boolean
  readonly submoduleModified?: boolean
  readonly atRiskLocalFiles?: { readonly count: number; readonly samplePaths: readonly string[]; readonly complete: boolean }
  readonly unpushedCommits?: boolean
  readonly reasons: readonly string[]
}

/** Request accepted by `WorktreeManager.remove`. */
export interface RemoveWorktreeRequest {
  readonly worktreeId: string
  readonly force?: boolean
  readonly deleteBranch?: boolean
  /** Execution host id; defaults to `local` for legacy calls. */
  readonly hostId?: string
}

/** Dependencies injected into WorktreeManager. */
export interface WorktreeManagerDeps {
  /** Legacy domain readiness; kept for signature compatibility (no table reads/writes anymore). */
  readonly ready?: Promise<DshBotsDomain>
  readonly now: () => number
  readonly config: Config
  readonly queue?: SerialQueue
  readonly logger?: BotsLogger
}

interface PersistedWorktreeRecord {
  readonly worktreeId: string
  readonly instanceId?: string
  readonly hostId?: string
  readonly repoId: string
  readonly repoPath?: string
  readonly path: string
  readonly branch?: string
  readonly head?: string
  readonly isMain?: boolean
  readonly state?: 'active' | 'removed'
  readonly ownerBotId?: string
  readonly ownerIssueId?: string
  readonly workerRunId?: string
  readonly parentWorktreeId?: string
  readonly baseBranch?: string
  readonly baseOid?: string
  readonly createdAt: number
  readonly updatedAt: number
  readonly removedAt?: number
  readonly preservedRef?: string
  readonly rev?: number
}

interface RawWorktreeEntry {
  readonly path: string
  readonly head?: string
  readonly branch?: string
  readonly detached?: boolean
  readonly bare?: boolean
  readonly locked?: { readonly reason?: string }
  readonly prunable?: boolean
  readonly prunableReason?: string
}

interface GitResult {
  readonly ok: boolean
  readonly code: number | null
  readonly stdout: string
  readonly stderr: string
  readonly stdoutTruncated: boolean
}

interface LockMarker {
  readonly pid: number
  readonly createdAt: number
  readonly owner: string
  readonly repoId: string
  readonly target?: string
}

const AT_RISK_PATTERNS: readonly RegExp[] = [
  /(^|\/)\.env($|\.)/i,
  /\.env$/i,
  /\.local$/i,
  /\.pem$/i,
  /\.key$/i,
  /\.p12$/i,
  /\.secret(s)?$/i,
  /(^|\/)id_rsa/i,
  /(^|\/)\.dev\.vars$/i,
  /credential/i,
]

const AT_RISK_SAMPLE_LIMIT = 20
const AT_RISK_SCAN_LIMIT = 1000
const AT_RISK_BYTES_LIMIT = 5 * 1024 * 1024
const GIT_TIMEOUT_MS = 30_000
const OUTPUT_LIMIT_BYTES = 1024 * 1024

function expandHome(input: string): string {
  if (input === '~') return homedir()
  if (input.startsWith('~/')) return join(homedir(), input.slice(2))
  return input
}

function sha256Hex(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

function stableInstanceId(hostId: string, worktreeId: string): string {
  const normalized = normalizeHostId(hostId)
  const seed = normalized === LOCAL_HOST_ID ? worktreeId : `${normalized}|${worktreeId}`
  return `wt_${sha256Hex(seed).slice(0, 16)}`
}

/**
 * Per-record storage keys must match `[a-zA-Z0-9_-]+`; the semantic
 * `<repoId>::<path>` identifier stays on the row while the physical key is a
 * stable hash. Local keeps the legacy key; remote worktrees add the host id so
 * the same repo/path on two hosts stays two rows.
 */
function storageKeyOf(hostId: string, worktreeId: string): string {
  const normalized = normalizeHostId(hostId)
  const seed = normalized === LOCAL_HOST_ID ? worktreeId : `${normalized}|${worktreeId}`
  return `wt_${sha256Hex(seed).slice(0, 32)}`
}

interface WorktreeRuntime {
  readonly hostId: string
  readonly remote: boolean
  git(cwd: string, args: readonly string[], timeoutMs?: number): Promise<GitResult>
  exists(target: string): Promise<boolean>
  statSize(target: string): Promise<number | undefined>
  realpath(target: string): Promise<string>
  mkdir(dir: string): Promise<void>
  chmod(dir: string, mode: number): Promise<void>
  readFile(target: string): Promise<string>
  writeFileExclusive(target: string, content: string): Promise<void>
  unlink(target: string): Promise<void>
  rmRecursive(target: string): Promise<void>
  basePath(): Promise<string>
  expandPath(input: string): Promise<string>
}

function asWorktreeHostError(error: unknown): never {
  if (error instanceof WorktreeError) throw error
  const mapped = mapExecHostFailure(error)
  if (mapped !== undefined) {
    throw new WorktreeError('worktree/host-unavailable', mapped.message, {
      reason: mapped.reason,
      causeCode: mapped.reason,
    })
  }
  const code = typeof error === 'object' && error !== null && typeof (error as { readonly code?: unknown }).code === 'string'
    ? (error as { readonly code: string }).code
    : undefined
  if (code === 'ENOENT' || code === 'EEXIST' || code === 'EACCES' || code === 'EPERM') throw error
  throw new WorktreeError('worktree/host-unavailable', error instanceof Error ? error.message : 'execution host is unavailable', {
    ...(code === undefined ? {} : { causeCode: code }),
  })
}

function expandRemotePath(input: string, home: string): string {
  if (input === '~') return home
  if (input.startsWith('~/')) return posix.join(home, input.slice(2))
  return posix.resolve(input)
}

function sanitizeReason(text: string): string {
  return text.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 512)
}

function isAtRiskPath(relativePath: string): boolean {
  return AT_RISK_PATTERNS.some(pattern => pattern.test(relativePath))
}

async function git(cwd: string, args: readonly string[], timeoutMs = GIT_TIMEOUT_MS): Promise<GitResult> {
  return await new Promise<GitResult>((resolveResult) => {
    const stdoutChunks: Buffer[] = []
    const stderrChunks: Buffer[] = []
    let stdoutBytes = 0
    let stderrBytes = 0
    let truncated = false
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const finish = (result: GitResult): void => {
      if (settled) return
      settled = true
      if (timer !== undefined) clearTimeout(timer)
      resolveResult(result)
    }
    let child: ReturnType<typeof spawn>
    try {
      child = spawn('git', ['-C', cwd, ...args], {
        cwd,
        env: process.env,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch {
      finish({ ok: false, code: null, stdout: '', stderr: 'git spawn failed', stdoutTruncated: false })
      return
    }
    const killTimer = (): void => {
      try {
        child.kill('SIGTERM')
      } catch {
        // Process already exited.
      }
      const hard = setTimeout(() => {
        try {
          child.kill('SIGKILL')
        } catch {
          // Process already exited.
        }
      }, 1000)
      hard.unref?.()
    }
    timer = setTimeout(killTimer, timeoutMs)
    timer.unref?.()
    child.stdout?.on('data', (chunk: Buffer) => {
      stdoutBytes += chunk.length
      if (stdoutBytes > OUTPUT_LIMIT_BYTES) {
        truncated = true
        const room = Math.max(0, OUTPUT_LIMIT_BYTES - (stdoutBytes - chunk.length))
        if (room > 0) stdoutChunks.push(chunk.subarray(0, room))
        return
      }
      stdoutChunks.push(chunk)
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      stderrBytes += chunk.length
      if (stderrBytes > OUTPUT_LIMIT_BYTES) {
        const room = Math.max(0, OUTPUT_LIMIT_BYTES - (stderrBytes - chunk.length))
        if (room > 0) stderrChunks.push(chunk.subarray(0, room))
        return
      }
      stderrChunks.push(chunk)
    })
    child.on('error', (error: NodeJS.ErrnoException) => {
      finish({
        ok: false,
        code: null,
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: error.code === 'ENOENT' ? 'git-not-found' : sanitizeReason(error.message),
        stdoutTruncated: truncated,
      })
    })
    child.on('close', (code) => {
      finish({
        ok: code === 0,
        code,
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: Buffer.concat(stderrChunks).toString('utf8'),
        stdoutTruncated: truncated,
      })
    })
  })
}

/**
 * Parse `git worktree list --porcelain` output.
 * @param text - stdout text.
 * @returns parsed entries in git order.
 */
export function parseWorktreePorcelain(text: string): RawWorktreeEntry[] {
  const entries: RawWorktreeEntry[] = []
  let current: {
    path?: string
    head?: string
    branch?: string
    detached?: boolean
    bare?: boolean
    locked?: { reason?: string }
    prunable?: boolean
    prunableReason?: string
  } | undefined
  const flush = (): void => {
    if (current?.path !== undefined) {
      entries.push({
        path: resolve(current.path),
        ...(current.head === undefined ? {} : { head: current.head }),
        ...(current.branch === undefined ? {} : { branch: current.branch }),
        ...(current.detached === true ? { detached: true } : {}),
        ...(current.bare === true ? { bare: true } : {}),
        ...(current.locked === undefined ? {} : { locked: current.locked }),
        ...(current.prunable === true ? { prunable: true } : {}),
        ...(current.prunableReason === undefined ? {} : { prunableReason: current.prunableReason }),
      })
    }
    current = undefined
  }
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trimEnd()
    if (line.length === 0) {
      flush()
      continue
    }
    const space = line.indexOf(' ')
    const key = space === -1 ? line : line.slice(0, space)
    const value = space === -1 ? '' : line.slice(space + 1)
    if (key === 'worktree') {
      if (current !== undefined && current.path !== undefined) flush()
      if (current === undefined) current = {}
      current.path = value
    } else if (current === undefined) {
      continue
    } else if (key === 'HEAD') {
      current.head = value
    } else if (key === 'branch') {
      current.branch = value.replace(/^refs\/heads\//, '')
    } else if (key === 'detached') {
      current.detached = true
    } else if (key === 'bare') {
      current.bare = true
    } else if (key === 'locked') {
      current.locked = { ...(value.length === 0 ? {} : { reason: sanitizeReason(value) }) }
    } else if (key === 'prunable') {
      current.prunable = true
      if (value.length > 0) current.prunableReason = sanitizeReason(value)
    }
  }
  flush()
  return entries
}

function parseWorktreePlain(text: string): RawWorktreeEntry[] {
  const entries: RawWorktreeEntry[] = []
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (trimmed.length === 0) continue
    const match = /^(.*?)\s+([0-9a-f]{7,40})\s+(?:\[(.*)\]|\(detached HEAD\))?\s*$/.exec(trimmed)
    if (match === null) continue
    const path = match[1]?.trim()
    if (path === undefined || path.length === 0) continue
    const ref = match[3]
    entries.push({
      path: resolve(path),
      ...(match[2] === undefined ? {} : { head: match[2] }),
      ...(ref !== undefined && ref.length > 0 ? { branch: ref.replace(/^refs\/heads\//, '') } : { detached: true }),
    })
  }
  return entries
}

/** Git-backed managed worktree service. */
export class WorktreeManager {
  private readonly queue: SerialQueue
  private readonly execHosts: ExecHostOperations
  /** Non-authoritative process-local index of worktrees created by this manager (paths/branch/base). */
  private readonly records = new Map<string, PersistedWorktreeRecord>()

  /**
   * @param ctx - owning Cordis context for optional execution-host access.
   * @param deps - domain readiness, clock, config, shared queue.
   */
  constructor(private readonly ctx: Context, private readonly deps: WorktreeManagerDeps) {
    // Keep an independent queue:
    // shared mutation queue, so sharing that queue here would deadlock.
    this.queue = new SerialQueue()
    this.execHosts = new ExecHostOperations(ctx)
  }

  /** Resolve `Config.worktree.basePath` to a local absolute directory. */
  basePath(): string {
    return resolve(expandHome(this.deps.config.worktree.basePath ?? '~/.dsh/bots/worktrees'))
  }

  private localRuntime(): WorktreeRuntime {
    return {
      hostId: LOCAL_HOST_ID,
      remote: false,
      git: async (cwd, args, timeoutMs) => await git(cwd, args, timeoutMs),
      exists: async (target) => {
        try {
          await stat(target)
          return true
        } catch {
          return false
        }
      },
      statSize: async (target) => {
        try {
          const info = await stat(target)
          return info.isFile() ? info.size : 0
        } catch {
          return undefined
        }
      },
      realpath: async (target) => {
        try {
          return await realpath(target)
        } catch {
          return target
        }
      },
      mkdir: async (dir) => {
        await mkdir(dir, { recursive: true, mode: 0o700 })
        try {
          await chmod(dir, 0o700)
        } catch {
          // Best-effort permission tightening.
        }
      },
      chmod: async (dir, mode) => { await chmod(dir, mode) },
      readFile: async (target) => await readFile(target, 'utf8'),
      writeFileExclusive: async (target, content) => {
        await writeFile(target, content, { flag: 'wx', mode: 0o600 })
      },
      unlink: async (target) => { await unlink(target) },
      rmRecursive: async (target) => { await rm(target, { recursive: true, force: true }) },
      basePath: async () => resolve(expandHome(this.deps.config.worktree.basePath ?? '~/.dsh/bots/worktrees')),
      expandPath: async (input) => resolve(expandHome(input)),
    }
  }

  private async runtimeFor(hostIdInput: string | undefined): Promise<WorktreeRuntime> {
    const hostId = normalizeHostId(hostIdInput)
    if (hostId === LOCAL_HOST_ID) return this.localRuntime()
    let host
    try {
      host = resolveHost(this.ctx, this.deps.config, hostId)
    } catch (error) {
      const mapped = mapExecHostFailure(error)
      if (mapped !== undefined) {
        throw new WorktreeError('worktree/host-unavailable', mapped.message, {
          reason: mapped.reason,
          causeCode: mapped.reason,
        })
      }
      throw error
    }
    if (host.kind !== 'ssh') {
      throw new WorktreeError('worktree/host-unsupported', `execution host "${hostId}" is not supported for managed worktrees`)
    }
    const handle = host.handle
    let capabilities
    try {
      capabilities = await this.execHosts.capabilities(handle)
    } catch (error) {
      asWorktreeHostError(error)
    }
    if (capabilities.platform === 'win32' || capabilities.home.includes('\\')) {
      throw new WorktreeError('worktree/host-unsupported', 'Windows execution hosts are not supported for managed worktrees')
    }
    const remoteHome = capabilities.home
    const ops = this.execHosts
    return {
      hostId,
      remote: true,
      git: async (cwd, args, timeoutMs) => {
        try {
          return await ops.git(handle, cwd, args, timeoutMs)
        } catch (error) {
          asWorktreeHostError(error)
        }
      },
      exists: async (target) => {
        try {
          const info = await ops.stat(handle, target)
          return info.exists
        } catch (error) {
          asWorktreeHostError(error)
        }
      },
      statSize: async (target) => {
        try {
          const info = await ops.stat(handle, target)
          return info.exists ? (info.size ?? 0) : undefined
        } catch (error) {
          asWorktreeHostError(error)
        }
      },
      realpath: async (target) => {
        try {
          return await ops.realpath(handle, target)
        } catch (error) {
          asWorktreeHostError(error)
        }
      },
      mkdir: async (dir) => {
        try {
          await ops.ensureDirectory(handle, dir, 0o700)
        } catch (error) {
          asWorktreeHostError(error)
        }
      },
      chmod: async (dir, mode) => {
        try {
          await ops.chmod(handle, dir, mode)
        } catch (error) {
          asWorktreeHostError(error)
        }
      },
      readFile: async (target) => {
        try {
          return await ops.readText(handle, target)
        } catch (error) {
          asWorktreeHostError(error)
        }
      },
      writeFileExclusive: async (target, content) => {
        try {
          await ops.writeExclusive(handle, target, content)
        } catch (error) {
          asWorktreeHostError(error)
        }
      },
      unlink: async (target) => {
        try {
          await ops.unlink(handle, target)
        } catch (error) {
          asWorktreeHostError(error)
        }
      },
      rmRecursive: async (target) => {
        try {
          await ops.remove(handle, target)
        } catch (error) {
          asWorktreeHostError(error)
        }
      },
      basePath: async () => expandRemotePath(this.deps.config.worktree.basePath ?? '~/.dsh/bots/worktrees', remoteHome),
      expandPath: async (input) => expandRemotePath(input, remoteHome),
    }
  }

  /**
   * List git worktrees for a repository merged with durable metadata.
   * @param repoPath - repository path or any worktree inside it.
   * @returns worktree rows with metadata; git order is preserved.
   */
  async list(repoPath: string, options: { readonly hostId?: string } = {}): Promise<WorktreeInfo[]> {
    const hostId = normalizeHostId(options.hostId)
    const runtime = await this.runtimeFor(hostId)
    const repoRoot = await this.resolveRepo(repoPath, runtime)
    const rawEntries = await this.listRaw(repoRoot, runtime)
    const infos: WorktreeInfo[] = []
    for (const entry of rawEntries) {
      const entryPath = runtime.remote ? posix.resolve(entry.path) : resolve(entry.path)
      const worktreeId = `${repoRoot}::${entryPath}`
      const row = this.recordFor(worktreeId, hostId)
      const pathExists = await runtime.exists(entry.path)
      const repoPathResolved = runtime.remote ? posix.resolve(repoRoot) : resolve(repoRoot)
      const isMain = entryPath === repoPathResolved
      const prunable = entry.prunable === true || (!pathExists && !isMain && entry.bare !== true)
      const instanceId = row?.instanceId ?? stableInstanceId(hostId, worktreeId)
      infos.push({
        worktreeId,
        instanceId,
        hostId,
        identity: worktreeIdentityKey(hostId, instanceId),
        repoPath: repoRoot,
        path: entryPath,
        branch: entry.branch ?? '',
        head: entry.head ?? row?.head ?? '',
        isMain,
        ...(entry.locked === undefined ? {} : { locked: entry.locked }),
        ...(prunable ? { prunable: true } : {}),
        state: 'active',
        ...(row?.ownerBotId === undefined ? {} : { ownerBotId: row.ownerBotId }),
        ...(row?.ownerIssueId === undefined ? {} : { ownerIssueId: row.ownerIssueId }),
        ...(row?.workerRunId === undefined ? {} : { workerRunId: row.workerRunId }),
        ...(row?.parentWorktreeId === undefined ? {} : { parentWorktreeId: row.parentWorktreeId }),
        createdAt: row?.createdAt ?? 0,
        ...(row?.baseBranch === undefined ? {} : { baseBranch: row.baseBranch }),
        ...(row?.baseOid === undefined ? {} : { baseOid: row.baseOid }),
        ...(row?.updatedAt === undefined ? {} : { updatedAt: row.updatedAt }),
        ...(row?.removedAt === undefined ? {} : { removedAt: row.removedAt }),
        ...(row?.preservedRef === undefined ? {} : { preservedRef: row.preservedRef }),
      })
    }
    return infos
  }

  /**
   * Create one linked worktree and persist its metadata.
   * @param request - repository, optional name/base/branch, owners and lineage.
   * @returns the created worktree info.
   */
  async create(request: CreateWorktreeRequest): Promise<WorktreeInfo> {
    this.validateCreate(request)
    const hostId = normalizeHostId(request.hostId)
    const runtime = await this.runtimeFor(hostId)
    const repoRoot = await this.resolveRepo(request.repoPath, runtime)
    return await this.queue.run(async () => {
      const lock = await this.acquireLock(runtime, repoRoot, request.name)
      try {
        const base = await this.resolveBase(runtime, repoRoot, request.baseBranch)
        const rows = [...this.records.values()]
          .filter(row => row.repoId === repoRoot && normalizeHostId(row.hostId) === hostId)
        const rawEntries = await this.listRaw(repoRoot, runtime)
        const keepRemoved = this.deps.config.worktree.keepRemovedNames !== false
        const basePath = await runtime.basePath()
        const repoName = basename(repoRoot) || 'repo'
        const repoDir = join(basePath, repoName)
        const nameSeed = request.name ?? `bot-${randomUUID().slice(0, 8)}`
        const branchPrefix = this.deps.config.worktree.branchPrefix || 'bot/'
        const normalize = (value: string): string => runtime.remote ? posix.resolve(value) : resolve(value)
        let chosenName: string | undefined
        let chosenPath: string | undefined
        let chosenBranch: string | undefined
        for (let tier = 1; tier <= 999; tier += 1) {
          const candidateName = tier === 1 ? nameSeed : `${nameSeed}-${tier}`
          const candidatePath = normalize(join(repoDir, candidateName))
          const candidateBranch = request.branch ?? `${branchPrefix}${candidateName}`
          if (tier > 1 && request.branch !== undefined) break
          if (isAbsolute(candidateBranch) || candidateBranch.includes('..') || candidateBranch.trim() !== candidateBranch) {
            throw new WorktreeError('worktree/invalid-request', 'invalid branch name')
          }
          const pathTaken = rows.some(row => normalize(row.path) === candidatePath && (keepRemoved || row.state !== 'removed'))
            || rawEntries.some(entry => normalize(entry.path) === candidatePath)
            || await runtime.exists(candidatePath)
          const branchTaken = rows.some(row => row.branch === candidateBranch && (keepRemoved || row.state !== 'removed'))
            || rawEntries.some(entry => entry.branch === candidateBranch)
            || await this.refExists(runtime, repoRoot, `refs/heads/${candidateBranch}`)
          if (pathTaken || branchTaken) continue
          chosenName = candidateName
          chosenPath = candidatePath
          chosenBranch = candidateBranch
          break
        }
        if (chosenName === undefined || chosenPath === undefined || chosenBranch === undefined) {
          throw new WorktreeError('worktree/branch-exists', 'requested branch or worktree path is already taken', {
            repoPath: repoRoot,
            ...(request.branch === undefined ? {} : { branch: request.branch }),
          })
        }
        const chosenDir = runtime.remote ? posix.dirname(chosenPath) : dirname(chosenPath)
        await runtime.mkdir(chosenDir)
        try {
          await runtime.chmod(chosenDir, 0o700)
        } catch {
          // Best-effort permission tightening.
        }
        const added = await runtime.git(repoRoot, ['worktree', 'add', '--no-track', '-b', chosenBranch, chosenPath, base.oid])
        if (!added.ok) {
          await this.safeRemovePartial(runtime, chosenPath, repoRoot, chosenBranch)
          throw new WorktreeError('worktree/create-failed', sanitizeReason(added.stderr) || 'git worktree add failed', {
            repoPath: repoRoot,
            branch: chosenBranch,
          })
        }
        let canonicalPath = chosenPath
        try {
          canonicalPath = await runtime.realpath(chosenPath)
        } catch {
          canonicalPath = chosenPath
        }
        const headResult = await runtime.git(canonicalPath, ['rev-parse', 'HEAD'])
        const head = headResult.ok ? headResult.stdout.trim() : base.oid
        const now = this.deps.now()
        const worktreeId = `${repoRoot}::${canonicalPath}`
        const instanceId = stableInstanceId(hostId, worktreeId)
        const record: PersistedWorktreeRecord = {
          worktreeId,
          instanceId,
          hostId,
          repoId: repoRoot,
          repoPath: repoRoot,
          path: canonicalPath,
          branch: chosenBranch,
          head,
          isMain: false,
          state: 'active',
          ...(request.ownerBotId === undefined ? {} : { ownerBotId: request.ownerBotId }),
          ...(request.ownerIssueId === undefined ? {} : { ownerIssueId: request.ownerIssueId }),
          ...(request.workerRunId === undefined ? {} : { workerRunId: request.workerRunId }),
          ...(request.parentWorktreeId === undefined ? {} : { parentWorktreeId: request.parentWorktreeId }),
          baseBranch: base.branch,
          baseOid: base.oid,
          createdAt: now,
          updatedAt: now,
          rev: 1,
        }
        this.records.set(storageKeyOf(hostId, worktreeId), record)
        return this.infoFromRecord(record)
      } finally {
        await this.releaseLock(runtime, lock)
      }
    })
  }

  /**
   * Inspect a worktree before removal: dirty tree, unpushed commits, submodule
   * changes, and ignored local-only at-risk files.
   * @param worktreeId - `<repoId>::<path>` identifier.
   * @param options - `force` ignores blocking reasons while still reporting them.
   * @returns preflight report.
   */
  async preflightRemove(worktreeId: string, options: { readonly force?: boolean; readonly hostId?: string } = {}): Promise<WorktreePreflight> {
    const hostId = normalizeHostId(options.hostId)
    const runtime = await this.runtimeFor(hostId)
    const { row, repoRoot, path } = await this.resolveWorktree(worktreeId, hostId, runtime)
    const force = options.force === true
    const pathExists = await runtime.exists(path)
    if (!pathExists) return { clean: true, reasons: [] }
    const reasons: string[] = []

    const status = await runtime.git(path, ['status', '--porcelain'])
    const dirty = status.ok && status.stdout.trim().length > 0
    if (dirty && !force) reasons.push('dirty-worktree')

    let submoduleModified = false
    const submodules = await runtime.git(path, ['submodule', 'status', '--recursive'])
    if (submodules.ok) {
      submoduleModified = submodules.stdout.split(/\r?\n/).some(line => {
        const trimmed = line.trim()
        return trimmed.length > 0 && !line.startsWith(' ')
      })
    }
    if (submoduleModified && !force) reasons.push('submodule-modified')

    let unpushedCommits = false
    const headResult = await runtime.git(path, ['rev-parse', 'HEAD'])
    const baseOid = row?.baseOid ?? (row?.baseBranch === undefined ? undefined : await this.resolveOid(runtime, repoRoot, row.baseBranch))
    if (headResult.ok && baseOid !== undefined) {
      const head = headResult.stdout.trim()
      if (head !== baseOid) {
        const revList = await runtime.git(path, ['rev-list', '--count', `${baseOid}..HEAD`])
        if (revList.ok) {
          const count = Number.parseInt(revList.stdout.trim(), 10)
          unpushedCommits = Number.isFinite(count) && count > 0
        }
      }
    }
    if (unpushedCommits && !force) reasons.push('unpushed-commits')

    const atRisk = await this.scanAtRiskFiles(runtime, path, repoRoot)
    if (atRisk.count > 0 && !force) reasons.push('at-risk-local-files')

    return {
      clean: reasons.length === 0,
      dirty,
      submoduleModified,
      atRiskLocalFiles: atRisk,
      unpushedCommits,
      reasons,
    }
  }

  /**
   * Remove one worktree after preflight, preserving detached HEAD as a ref and
   * guarding branch deletion against unmerged commits.
   * @param request - worktree id, force, and deleteBranch flags.
   * @returns whether the worktree and branch were removed.
   */
  async remove(request: RemoveWorktreeRequest): Promise<{ readonly removed: boolean; readonly branchDeleted?: boolean; readonly preservedRef?: string }> {
    if (typeof request.worktreeId !== 'string' || request.worktreeId.length === 0) {
      throw new WorktreeError('worktree/invalid-request', 'worktreeId is required')
    }
    const hostId = normalizeHostId(request.hostId)
    const runtime = await this.runtimeFor(hostId)
    const initial = await this.resolveWorktree(request.worktreeId, hostId, runtime)
    const repoRoot = initial.repoRoot
    const normalize = (value: string): string => runtime.remote ? posix.resolve(value) : resolve(value)
    return await this.queue.run(async () => {
      const lock = await this.acquireLock(runtime, repoRoot, request.worktreeId)
      try {
        const { row, path, branch: rowBranch } = await this.resolveWorktree(request.worktreeId, hostId, runtime)
        const force = request.force === true
        const preflight = await this.preflightRemove(request.worktreeId, { force, hostId })
        if (!preflight.clean && !force) {
          throw new WorktreeError('worktree/preflight-failed', `worktree is not safe to remove: ${preflight.reasons.join(', ')}`, {
            reasons: preflight.reasons,
            ...(preflight.atRiskLocalFiles === undefined ? {} : { atRiskLocalFiles: preflight.atRiskLocalFiles }),
            ...(preflight.unpushedCommits === undefined ? {} : { unpushedCommits: preflight.unpushedCommits }),
          })
        }
        const pathExists = await runtime.exists(path)
        const rawEntries = await this.listRaw(repoRoot, runtime)
        const registered = rawEntries.some(entry => normalize(entry.path) === normalize(path))
        let branch = row?.branch ?? rowBranch
        const symbolic = pathExists ? await runtime.git(path, ['symbolic-ref', '-q', '--short', 'HEAD']) : undefined
        const currentBranch = symbolic?.ok === true && symbolic.stdout.trim().length > 0 ? symbolic.stdout.trim() : undefined
        if (currentBranch !== undefined) branch = currentBranch
        let preservedRef: string | undefined
        const headResult = pathExists ? await runtime.git(path, ['rev-parse', 'HEAD']) : undefined
        const detached = pathExists && currentBranch === undefined
        if (detached && headResult?.ok === true) {
          const pathName = runtime.remote ? posix.basename(path) : basename(path)
          const namePart = pathName.replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 80)
          preservedRef = `refs/dsh-bots/preserved/${namePart}-${this.deps.now()}`
          const updated = await runtime.git(repoRoot, ['update-ref', preservedRef, headResult.stdout.trim()])
          if (!updated.ok) {
            throw new WorktreeError('worktree/remove-failed', sanitizeReason(updated.stderr) || 'failed to preserve detached HEAD')
          }
        }
        if (request.deleteBranch === true && branch !== undefined && branch.length > 0) {
          const baseOid = row?.baseOid ?? (row?.baseBranch === undefined ? undefined : await this.resolveOid(runtime, repoRoot, row.baseBranch))
          if (baseOid === undefined) {
            throw new WorktreeError('worktree/branch-not-merged', 'cannot verify branch merge without a base commit', { branch })
          }
          const ancestor = await runtime.git(repoRoot, ['merge-base', '--is-ancestor', `refs/heads/${branch}`, baseOid])
          if (!ancestor.ok) {
            throw new WorktreeError('worktree/branch-not-merged', `branch "${branch}" is not fully merged into base`, {
              branch,
              baseOid,
            })
          }
        }
        if (pathExists && registered) {
          const removed = await runtime.git(repoRoot, force
            ? ['worktree', 'remove', '--force', path]
            : ['worktree', 'remove', path])
          if (!removed.ok) {
            const stillExists = await runtime.exists(path)
            const stillRegistered = (await this.listRaw(repoRoot, runtime)).some(entry => normalize(entry.path) === normalize(path))
            if (stillExists && stillRegistered) {
              throw new WorktreeError('worktree/remove-failed', sanitizeReason(removed.stderr) || 'git worktree remove failed')
            }
            if (stillExists) await runtime.rmRecursive(path)
            await runtime.git(repoRoot, ['worktree', 'prune'])
          }
        } else if (pathExists) {
          await runtime.rmRecursive(path)
          await runtime.git(repoRoot, ['worktree', 'prune'])
        } else if (registered) {
          await runtime.git(repoRoot, ['worktree', 'prune'])
        }
        let branchDeleted = false
        if (request.deleteBranch === true && branch !== undefined && branch.length > 0) {
          const deleted = await runtime.git(repoRoot, ['branch', '-D', branch])
          branchDeleted = deleted.ok
        }
        this.records.delete(storageKeyOf(hostId, request.worktreeId))
        return {
          removed: true,
          branchDeleted,
          ...(preservedRef === undefined ? {} : { preservedRef }),
        }
      } finally {
        await this.releaseLock(runtime, lock)
      }
    })
  }

  private validateCreate(request: CreateWorktreeRequest): void {
    if (typeof request.repoPath !== 'string' || request.repoPath.trim().length === 0) {
      throw new WorktreeError('worktree/invalid-request', 'repoPath is required')
    }
    if (request.name !== undefined) {
      if (typeof request.name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(request.name)) {
        throw new WorktreeError('worktree/invalid-name', 'name must be 1-64 characters of letters, digits, dot, underscore, or dash')
      }
    }
    if (request.baseBranch !== undefined && (typeof request.baseBranch !== 'string' || request.baseBranch.length === 0 || /\s/.test(request.baseBranch))) {
      throw new WorktreeError('worktree/invalid-request', 'invalid baseBranch')
    }
  }

  private async resolveRepo(repoPath: string, runtime: WorktreeRuntime): Promise<string> {
    if (typeof repoPath !== 'string' || repoPath.trim().length === 0) {
      throw new WorktreeError('worktree/invalid-request', 'repoPath is required')
    }
    const absolute = await runtime.expandPath(repoPath)
    if (!await runtime.exists(absolute)) {
      throw new WorktreeError('worktree/not-a-repository', 'repository path does not exist')
    }
    const top = await runtime.git(absolute, ['rev-parse', '--show-toplevel'])
    const normalize = (value: string): string => runtime.remote ? posix.resolve(value) : resolve(value)
    if (top.ok && top.stdout.trim().length > 0) {
      const candidate = top.stdout.trim()
      try {
        return await runtime.realpath(candidate)
      } catch {
        return normalize(candidate)
      }
    }
    const bare = await runtime.git(absolute, ['rev-parse', '--is-bare-repository'])
    if (bare.ok && bare.stdout.trim() === 'true') {
      try {
        return await runtime.realpath(absolute)
      } catch {
        return absolute
      }
    }
    if (top.stderr.includes('git-not-found') || bare.stderr.includes('git-not-found')) {
      throw new WorktreeError('worktree/git-unavailable', 'git is not available on PATH')
    }
    throw new WorktreeError('worktree/not-a-repository', 'path is not inside a git repository')
  }

  private async listRaw(repoRoot: string, runtime: WorktreeRuntime): Promise<RawWorktreeEntry[]> {
    const porcelain = await runtime.git(repoRoot, ['worktree', 'list', '--porcelain'])
    if (porcelain.ok) return parseWorktreePorcelain(porcelain.stdout)
    if (porcelain.stderr.includes('git-not-found')) {
      throw new WorktreeError('worktree/git-unavailable', 'git is not available on PATH')
    }
    const plain = await runtime.git(repoRoot, ['worktree', 'list'])
    if (plain.ok) return parseWorktreePlain(plain.stdout)
    throw new WorktreeError('worktree/create-failed', sanitizeReason(plain.stderr) || 'git worktree list failed')
  }

  private async resolveBase(runtime: WorktreeRuntime, repoRoot: string, explicit: string | undefined): Promise<{ readonly branch: string; readonly oid: string }> {
    if (explicit !== undefined) {
      const oid = await this.resolveOid(runtime, repoRoot, explicit)
      if (oid === undefined) {
        throw new WorktreeError('worktree/base-not-found', `base branch "${explicit}" does not resolve`)
      }
      return { branch: explicit, oid }
    }
    const originHead = await runtime.git(repoRoot, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'])
    if (originHead.ok && originHead.stdout.trim().length > 0) {
      const branch = originHead.stdout.trim()
      const oid = await this.resolveOid(runtime, repoRoot, branch)
      if (oid !== undefined) return { branch, oid }
    }
    for (const candidate of ['main', 'master']) {
      const oid = await this.resolveOid(runtime, repoRoot, candidate)
      if (oid !== undefined) {
        const headCheck = await runtime.git(repoRoot, ['rev-parse', '--verify', '--quiet', `refs/heads/${candidate}`])
        if (headCheck.ok) return { branch: candidate, oid }
      }
    }
    throw new WorktreeError('worktree/base-not-found', 'no base branch resolved from origin/HEAD, main, or master')
  }

  private async resolveOid(runtime: WorktreeRuntime, repoRoot: string, ref: string): Promise<string | undefined> {
    const result = await runtime.git(repoRoot, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])
    if (!result.ok) return undefined
    const oid = result.stdout.trim()
    return oid.length > 0 ? oid : undefined
  }

  private async refExists(runtime: WorktreeRuntime, repoRoot: string, ref: string): Promise<boolean> {
    const result = await runtime.git(repoRoot, ['show-ref', '--verify', '--quiet', ref])
    return result.ok
  }

  private async resolveWorktree(worktreeId: string, hostId: string, runtime: WorktreeRuntime): Promise<{
    readonly row?: PersistedWorktreeRecord
    readonly repoRoot: string
    readonly path: string
    readonly branch?: string
  }> {
    if (typeof worktreeId !== 'string' || worktreeId.length === 0) {
      throw new WorktreeError('worktree/invalid-request', 'worktreeId is required')
    }
    const row = this.recordFor(worktreeId, hostId)
    if (row === undefined && [...this.records.values()].some(record => record.worktreeId === worktreeId && normalizeHostId(record.hostId) !== hostId)) {
      throw new WorktreeError('worktree/not-found', `worktree "${worktreeId}" does not exist on host "${hostId}"`, { hostId })
    }
    const normalize = (value: string): string => runtime.remote ? posix.resolve(value) : resolve(value)
    if (row !== undefined) {
      const repoRoot = row.repoPath ?? row.repoId
      return {
        row,
        repoRoot,
        path: normalize(row.path),
        ...(row.branch === undefined ? {} : { branch: row.branch }),
      }
    }
    if (!runtime.remote) {
      const separator = worktreeId.indexOf('::')
      if (separator <= 0) throw new WorktreeError('worktree/not-found', 'worktree not found')
      const repoRoot = worktreeId.slice(0, separator)
      const path = normalize(worktreeId.slice(separator + 2))
      if (!await runtime.exists(repoRoot) || !await runtime.exists(path)) {
        throw new WorktreeError('worktree/not-found', 'worktree not found')
      }
      return { repoRoot, path }
    }
    throw new WorktreeError('worktree/not-found', 'worktree not found')
  }

  private recordFor(worktreeId: string, hostId: string): PersistedWorktreeRecord | undefined {
    return this.records.get(storageKeyOf(hostId, worktreeId))
  }

  private infoFromRecord(record: PersistedWorktreeRecord): WorktreeInfo {
    const hostId = normalizeHostId(record.hostId)
    const instanceId = record.instanceId ?? stableInstanceId(hostId, record.worktreeId)
    return {
      worktreeId: record.worktreeId,
      instanceId,
      hostId,
      identity: worktreeIdentityKey(hostId, instanceId),
      repoPath: record.repoPath ?? record.repoId,
      path: record.path,
      branch: record.branch ?? '',
      head: record.head ?? '',
      isMain: false,
      state: record.state ?? 'active',
      ...(record.ownerBotId === undefined ? {} : { ownerBotId: record.ownerBotId }),
      ...(record.ownerIssueId === undefined ? {} : { ownerIssueId: record.ownerIssueId }),
      ...(record.workerRunId === undefined ? {} : { workerRunId: record.workerRunId }),
      ...(record.parentWorktreeId === undefined ? {} : { parentWorktreeId: record.parentWorktreeId }),
      createdAt: record.createdAt,
      ...(record.baseBranch === undefined ? {} : { baseBranch: record.baseBranch }),
      ...(record.baseOid === undefined ? {} : { baseOid: record.baseOid }),
      ...(record.updatedAt === undefined ? {} : { updatedAt: record.updatedAt }),
      ...(record.removedAt === undefined ? {} : { removedAt: record.removedAt }),
      ...(record.preservedRef === undefined ? {} : { preservedRef: record.preservedRef }),
    }
  }

  private async scanAtRiskFiles(
    runtime: WorktreeRuntime,
    worktreePath: string,
    mainPath: string,
  ): Promise<{ readonly count: number; readonly samplePaths: readonly string[]; readonly complete: boolean }> {
    const localResult = await runtime.git(worktreePath, ['ls-files', '--others', '--ignored', '--exclude-standard', '-z'])
    if (!localResult.ok) return { count: 0, samplePaths: [], complete: true }
    const mainResult = await runtime.git(mainPath, ['ls-files', '--others', '--ignored', '--exclude-standard', '-z'])
    const mainSet = new Set(mainResult.ok ? mainResult.stdout.split('\0').filter(Boolean) : [])
    const local = localResult.stdout.split('\0').filter(Boolean)
    let complete = !localResult.stdoutTruncated && local.length <= AT_RISK_SCAN_LIMIT
    const samplePaths: string[] = []
    let count = 0
    let totalBytes = 0
    for (const relativePath of local) {
      if (!isAtRiskPath(relativePath)) continue
      if (mainSet.has(relativePath)) continue
      const filePath = runtime.remote ? posix.join(worktreePath, relativePath) : join(worktreePath, relativePath)
      const size = await runtime.statSize(filePath)
      if (size === undefined) continue
      if (mainSet.has(relativePath)) continue
      if (count >= AT_RISK_SCAN_LIMIT || totalBytes + size > AT_RISK_BYTES_LIMIT) {
        complete = false
        break
      }
      totalBytes += size
      count += 1
      if (samplePaths.length < AT_RISK_SAMPLE_LIMIT) samplePaths.push(relativePath)
    }
    return { count, samplePaths, complete }
  }

  private async acquireLock(runtime: WorktreeRuntime, repoRoot: string, target?: string): Promise<string> {
    const basePath = await runtime.basePath()
    const dir = join(basePath, '.locks')
    await runtime.mkdir(dir)
    try {
      await runtime.chmod(dir, 0o700)
    } catch {
      // Best-effort permission tightening.
    }
    const lockPath = join(dir, `${sha256Hex(runtime.remote ? `${runtime.hostId}:${repoRoot}` : repoRoot).slice(0, 24)}.lock`)
    const now = this.deps.now()
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const existing = await runtime.readFile(lockPath)
        let marker: Partial<LockMarker> | undefined
        try {
          marker = JSON.parse(existing) as Partial<LockMarker>
        } catch {
          marker = undefined
        }
        const createdAt = typeof marker?.createdAt === 'number' ? marker.createdAt : 0
        const ttl = Math.max(1, this.deps.config.worktree.lockTtlMs ?? 300_000)
        const expired = now - createdAt > ttl
        if (!expired) {
          throw new WorktreeError('worktree/locked', 'worktree operation already in progress', {
            ...(typeof marker?.owner === 'string' ? { owner: marker.owner } : {}),
            createdAt,
          })
        }
        await runtime.unlink(lockPath).catch(() => undefined)
      } catch (error) {
        if (error instanceof WorktreeError) throw error
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
      const marker: LockMarker = {
        pid: process.pid,
        createdAt: now,
        owner: `dsh-bots:${process.pid}`,
        repoId: repoRoot,
        ...(target === undefined ? {} : { target }),
      }
      try {
        await runtime.writeFileExclusive(lockPath, JSON.stringify(marker))
        return lockPath
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue
        throw error
      }
    }
    throw new WorktreeError('worktree/locked', 'worktree operation already in progress')
  }

  private async releaseLock(runtime: WorktreeRuntime, lockPath: string): Promise<void> {
    try {
      await runtime.unlink(lockPath)
    } catch {
      // Lock already expired/released.
    }
  }

  private async safeRemovePartial(runtime: WorktreeRuntime, path: string, repoRoot: string, branch: string): Promise<void> {
    try {
      await runtime.rmRecursive(path)
    } catch {
      // Best-effort rollback.
    }
    await runtime.git(repoRoot, ['worktree', 'prune'])
    await runtime.git(repoRoot, ['branch', '-D', branch])
  }

}

/**
 * Read legacy rows from the frozen `worktrees` table directory for read-only
 * export. The table declaration was removed in #186, so the rows are read
 * directly from `<dsh_bots-dir>/worktrees/<key>.json`; missing or unreadable
 * documents are skipped and nothing is written or deleted.
 * @param domainDir - `dsh_bots` per-record storage directory (e.g. `$DSH_HOME/storages/dsh_bots`).
 * @returns legacy rows (key + record) sorted by key.
 */
export function exportLegacyWorktreeRows(domainDir: string): Array<{ readonly key: string; readonly value: Record<string, unknown> }> {
  const rows: Array<{ readonly key: string; readonly value: Record<string, unknown> }> = []
  const tableDir = join(domainDir, 'worktrees')
  if (!existsSync(tableDir)) return rows
  for (const name of readdirSync(tableDir).sort()) {
    if (!name.endsWith('.json')) continue
    try {
      const parsed = JSON.parse(readFileSync(join(tableDir, name), 'utf8')) as { record?: unknown }
      if (typeof parsed !== 'object' || parsed === null) continue
      const record = parsed.record
      if (typeof record !== 'object' || record === null || Array.isArray(record)) continue
      rows.push({ key: name.slice(0, -'.json'.length), value: record as Record<string, unknown> })
    } catch {
      // Best-effort read-only export: malformed legacy documents are skipped.
    }
  }
  return rows
}
