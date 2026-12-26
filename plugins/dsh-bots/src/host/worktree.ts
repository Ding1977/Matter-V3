/**
 * Managed git worktrees (§16.20, S5a minimal safe set).
 *
 * `WorktreeManager` creates, lists, preflights, and removes linked git
 * worktrees under `Config.worktree.basePath`, serializing mutating operations
 * per repository with an in-process queue plus a 0600 lock marker. Metadata
 * lives in the `worktrees` table (rows are retained as `removed` for name and
 * path avoidance). v1 intentionally omits CoW/sparse/setup hooks/submodule
 * recursion/Windows long paths/WSL/cross-host lineage.
 */
import { createHash, randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { chmod, mkdir, readFile, realpath, rm, stat, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { BotActivity } from './activity.ts'
import type { Config } from './config.ts'
import type { DshBotsDomain } from './domain.ts'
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
  readonly repoPath: string
  readonly path: string
  readonly branch: string
  readonly head: string
  readonly isMain: boolean
  readonly locked?: { readonly reason?: string }
  readonly prunable?: boolean
  readonly state: 'active' | 'removed'
  readonly ownerBotId?: string
  readonly ownerActivityId?: string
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
  readonly ownerActivityId?: string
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
}

/** Dependencies injected into WorktreeManager. */
export interface WorktreeManagerDeps {
  readonly ready: Promise<DshBotsDomain>
  readonly now: () => number
  readonly config: Config
  readonly queue?: SerialQueue
  readonly activity?: BotActivity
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
  readonly ownerActivityId?: string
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

function stableInstanceId(worktreeId: string): string {
  return `wt_${sha256Hex(worktreeId).slice(0, 16)}`
}

/**
 * Per-record storage keys must match `[a-zA-Z0-9_-]+`; the semantic
 * `<repoId>::<path>` identifier stays on the row while the physical key is a
 * stable hash.
 */
function storageKeyOf(worktreeId: string): string {
  return `wt_${sha256Hex(worktreeId).slice(0, 32)}`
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
  private readonly logger?: BotsLogger

  /**
   * @param ctx - owning Cordis context (structural reads only).
   * @param deps - domain readiness, clock, config, shared queue, optional Activity links.
   */
  constructor(ctx: Context, private readonly deps: WorktreeManagerDeps) {
    void ctx
    // Keep an independent queue: Activity link writes inside create() use the
    // shared mutation queue, so sharing that queue here would deadlock.
    this.queue = new SerialQueue()
    this.logger = deps.logger
  }

  /** Resolve `Config.worktree.basePath` to an absolute directory. */
  basePath(): string {
    return resolve(expandHome(this.deps.config.worktree.basePath ?? '~/.dsh/bots/worktrees'))
  }

  /**
   * List git worktrees for a repository merged with durable metadata.
   * @param repoPath - repository path or any worktree inside it.
   * @returns worktree rows with metadata; git order is preserved.
   */
  async list(repoPath: string): Promise<WorktreeInfo[]> {
    const repoRoot = await this.resolveRepo(repoPath)
    const rawEntries = await this.listRaw(repoRoot)
    const domain = await this.deps.ready
    const meta = new Map<string, PersistedWorktreeRecord>()
    for (const [, row] of domain.table('worktrees').entries()) {
      const record = row as unknown as PersistedWorktreeRecord
      if (record.repoId !== repoRoot) continue
      meta.set(record.worktreeId, record)
    }
    const infos: WorktreeInfo[] = []
    for (const entry of rawEntries) {
      const worktreeId = `${repoRoot}::${resolve(entry.path)}`
      const row = meta.get(worktreeId)
      const pathExists = await this.exists(entry.path)
      const isMain = resolve(entry.path) === resolve(repoRoot)
      const prunable = entry.prunable === true || (!pathExists && !isMain && entry.bare !== true)
      infos.push({
        worktreeId,
        instanceId: row?.instanceId ?? stableInstanceId(worktreeId),
        hostId: row?.hostId ?? 'local',
        repoPath: repoRoot,
        path: resolve(entry.path),
        branch: entry.branch ?? '',
        head: entry.head ?? row?.head ?? '',
        isMain,
        ...(entry.locked === undefined ? {} : { locked: entry.locked }),
        ...(prunable ? { prunable: true } : {}),
        state: row?.state === 'removed' ? 'removed' : 'active',
        ...(row?.ownerBotId === undefined ? {} : { ownerBotId: row.ownerBotId }),
        ...(row?.ownerActivityId === undefined ? {} : { ownerActivityId: row.ownerActivityId }),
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
   * Create one linked worktree and persist metadata plus an Activity file link.
   * @param request - repository, optional name/base/branch, owners and lineage.
   * @returns the created worktree info.
   */
  async create(request: CreateWorktreeRequest): Promise<WorktreeInfo> {
    this.validateCreate(request)
    const repoRoot = await this.resolveRepo(request.repoPath)
    return await this.queue.run(async () => {
      const lock = await this.acquireLock(repoRoot, request.name)
      try {
        const base = await this.resolveBase(repoRoot, request.baseBranch)
        const domain = await this.deps.ready
        const rows = [...domain.table('worktrees').entries()]
          .map(([, row]) => row as unknown as PersistedWorktreeRecord)
          .filter(row => row.repoId === repoRoot)
        const rawEntries = await this.listRaw(repoRoot)
        const keepRemoved = this.deps.config.worktree.keepRemovedNames !== false
        const basePath = this.basePath()
        const repoName = basename(repoRoot) || 'repo'
        const repoDir = join(basePath, repoName)
        const nameSeed = request.name ?? `bot-${randomUUID().slice(0, 8)}`
        const branchPrefix = this.deps.config.worktree.branchPrefix || 'bot/'
        let chosenName: string | undefined
        let chosenPath: string | undefined
        let chosenBranch: string | undefined
        for (let tier = 1; tier <= 999; tier += 1) {
          const candidateName = tier === 1 ? nameSeed : `${nameSeed}-${tier}`
          const candidatePath = resolve(join(repoDir, candidateName))
          const candidateBranch = request.branch ?? `${branchPrefix}${candidateName}`
          if (tier > 1 && request.branch !== undefined) break
          if (isAbsolute(candidateBranch) || candidateBranch.includes('..') || candidateBranch.trim() !== candidateBranch) {
            throw new WorktreeError('worktree/invalid-request', 'invalid branch name')
          }
          const pathTaken = rows.some(row => resolve(row.path) === candidatePath && (keepRemoved || row.state !== 'removed'))
            || rawEntries.some(entry => resolve(entry.path) === candidatePath)
            || await this.exists(candidatePath)
          const branchTaken = rows.some(row => row.branch === candidateBranch && (keepRemoved || row.state !== 'removed'))
            || rawEntries.some(entry => entry.branch === candidateBranch)
            || await this.refExists(repoRoot, `refs/heads/${candidateBranch}`)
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
        await mkdir(dirname(chosenPath), { recursive: true, mode: 0o700 })
        try {
          await chmod(dirname(chosenPath), 0o700)
        } catch {
          // Best-effort permission tightening.
        }
        const added = await git(repoRoot, ['worktree', 'add', '--no-track', '-b', chosenBranch, chosenPath, base.oid])
        if (!added.ok) {
          await this.safeRemovePartial(chosenPath, repoRoot, chosenBranch)
          throw new WorktreeError('worktree/create-failed', sanitizeReason(added.stderr) || 'git worktree add failed', {
            repoPath: repoRoot,
            branch: chosenBranch,
          })
        }
        let canonicalPath = chosenPath
        try {
          canonicalPath = await realpath(chosenPath)
        } catch {
          canonicalPath = chosenPath
        }
        const headResult = await git(canonicalPath, ['rev-parse', 'HEAD'])
        const head = headResult.ok ? headResult.stdout.trim() : base.oid
        const now = this.deps.now()
        const worktreeId = `${repoRoot}::${canonicalPath}`
        const record: PersistedWorktreeRecord = {
          worktreeId,
          instanceId: stableInstanceId(worktreeId),
          hostId: request.hostId ?? 'local',
          repoId: repoRoot,
          repoPath: repoRoot,
          path: canonicalPath,
          branch: chosenBranch,
          head,
          isMain: false,
          state: 'active',
          ...(request.ownerBotId === undefined ? {} : { ownerBotId: request.ownerBotId }),
          ...(request.ownerActivityId === undefined ? {} : { ownerActivityId: request.ownerActivityId }),
          ...(request.workerRunId === undefined ? {} : { workerRunId: request.workerRunId }),
          ...(request.parentWorktreeId === undefined ? {} : { parentWorktreeId: request.parentWorktreeId }),
          baseBranch: base.branch,
          baseOid: base.oid,
          createdAt: now,
          updatedAt: now,
          rev: 1,
        }
        await domain.table('worktrees').put(storageKeyOf(worktreeId), record as never)
        if (request.ownerActivityId !== undefined && this.deps.activity !== undefined) {
          try {
            await this.deps.activity.link({
              activityId: request.ownerActivityId,
              kind: 'file',
              value: canonicalPath,
              label: chosenBranch,
              createdBy: 'system',
              ...(request.workerRunId === undefined ? {} : { requestId: `worktree:${worktreeId}` }),
            })
          } catch (error) {
            this.log('warn', 'activity-link-failed', {
              code: error instanceof Error ? error.name : 'unknown',
            })
          }
        }
        return this.infoFromRecord(record)
      } finally {
        await this.releaseLock(lock)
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
  async preflightRemove(worktreeId: string, options: { readonly force?: boolean } = {}): Promise<WorktreePreflight> {
    const { row, repoRoot, path } = await this.resolveWorktree(worktreeId)
    if (row?.state === 'removed') return { clean: true, reasons: [] }
    const force = options.force === true
    const pathExists = await this.exists(path)
    if (!pathExists) return { clean: true, reasons: [] }
    const reasons: string[] = []

    const status = await git(path, ['status', '--porcelain'])
    const dirty = status.ok && status.stdout.trim().length > 0
    if (dirty && !force) reasons.push('dirty-worktree')

    let submoduleModified = false
    const submodules = await git(path, ['submodule', 'status', '--recursive'])
    if (submodules.ok) {
      submoduleModified = submodules.stdout.split(/\r?\n/).some(line => {
        const trimmed = line.trim()
        return trimmed.length > 0 && !line.startsWith(' ')
      })
    }
    if (submoduleModified && !force) reasons.push('submodule-modified')

    let unpushedCommits = false
    const headResult = await git(path, ['rev-parse', 'HEAD'])
    const baseOid = row?.baseOid ?? (row?.baseBranch === undefined ? undefined : await this.resolveOid(repoRoot, row.baseBranch))
    if (headResult.ok && baseOid !== undefined) {
      const head = headResult.stdout.trim()
      if (head !== baseOid) {
        const revList = await git(path, ['rev-list', '--count', `${baseOid}..HEAD`])
        if (revList.ok) {
          const count = Number.parseInt(revList.stdout.trim(), 10)
          unpushedCommits = Number.isFinite(count) && count > 0
        }
      }
    }
    if (unpushedCommits && !force) reasons.push('unpushed-commits')

    const atRisk = await this.scanAtRiskFiles(path, repoRoot)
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
    const initial = await this.resolveWorktree(request.worktreeId)
    const repoRoot = initial.repoRoot
    return await this.queue.run(async () => {
      const lock = await this.acquireLock(repoRoot, request.worktreeId)
      try {
        const { row, path, branch: rowBranch } = await this.resolveWorktree(request.worktreeId)
        if (row?.state === 'removed') return { removed: false }
        const force = request.force === true
        const preflight = await this.preflightRemove(request.worktreeId, { force })
        if (!preflight.clean && !force) {
          throw new WorktreeError('worktree/preflight-failed', `worktree is not safe to remove: ${preflight.reasons.join(', ')}`, {
            reasons: preflight.reasons,
            ...(preflight.atRiskLocalFiles === undefined ? {} : { atRiskLocalFiles: preflight.atRiskLocalFiles }),
            ...(preflight.unpushedCommits === undefined ? {} : { unpushedCommits: preflight.unpushedCommits }),
          })
        }
        const pathExists = await this.exists(path)
        const rawEntries = await this.listRaw(repoRoot)
        const registered = rawEntries.some(entry => resolve(entry.path) === resolve(path))
        let branch = row?.branch ?? rowBranch
        const symbolic = pathExists ? await git(path, ['symbolic-ref', '-q', '--short', 'HEAD']) : undefined
        const currentBranch = symbolic?.ok === true && symbolic.stdout.trim().length > 0 ? symbolic.stdout.trim() : undefined
        if (currentBranch !== undefined) branch = currentBranch
        let preservedRef: string | undefined
        const headResult = pathExists ? await git(path, ['rev-parse', 'HEAD']) : undefined
        const detached = pathExists && currentBranch === undefined
        if (detached && headResult?.ok === true) {
          const namePart = basename(path).replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 80)
          preservedRef = `refs/dsh-bots/preserved/${namePart}-${this.deps.now()}`
          const updated = await git(repoRoot, ['update-ref', preservedRef, headResult.stdout.trim()])
          if (!updated.ok) {
            throw new WorktreeError('worktree/remove-failed', sanitizeReason(updated.stderr) || 'failed to preserve detached HEAD')
          }
        }
        if (request.deleteBranch === true && branch !== undefined && branch.length > 0) {
          const baseOid = row?.baseOid ?? (row?.baseBranch === undefined ? undefined : await this.resolveOid(repoRoot, row.baseBranch))
          if (baseOid === undefined) {
            throw new WorktreeError('worktree/branch-not-merged', 'cannot verify branch merge without a base commit', { branch })
          }
          const ancestor = await git(repoRoot, ['merge-base', '--is-ancestor', `refs/heads/${branch}`, baseOid])
          if (!ancestor.ok) {
            throw new WorktreeError('worktree/branch-not-merged', `branch "${branch}" is not fully merged into base`, {
              branch,
              baseOid,
            })
          }
        }
        if (pathExists && registered) {
          const removed = await git(repoRoot, force
            ? ['worktree', 'remove', '--force', path]
            : ['worktree', 'remove', path])
          if (!removed.ok) {
            const stillExists = await this.exists(path)
            const stillRegistered = (await this.listRaw(repoRoot)).some(entry => resolve(entry.path) === resolve(path))
            if (stillExists && stillRegistered) {
              throw new WorktreeError('worktree/remove-failed', sanitizeReason(removed.stderr) || 'git worktree remove failed')
            }
            if (stillExists) await rm(path, { recursive: true, force: true })
            await git(repoRoot, ['worktree', 'prune'])
          }
        } else if (pathExists) {
          await rm(path, { recursive: true, force: true })
          await git(repoRoot, ['worktree', 'prune'])
        } else if (registered) {
          await git(repoRoot, ['worktree', 'prune'])
        }
        let branchDeleted = false
        if (request.deleteBranch === true && branch !== undefined && branch.length > 0) {
          const deleted = await git(repoRoot, ['branch', '-D', branch])
          branchDeleted = deleted.ok
        }
        const now = this.deps.now()
        const domain = await this.deps.ready
        if (row !== undefined) {
          const next: PersistedWorktreeRecord = {
            ...row,
            state: 'removed',
            updatedAt: now,
            removedAt: now,
            ...(preservedRef === undefined ? {} : { preservedRef }),
            ...(branchDeleted ? {} : {}),
            rev: (row.rev ?? 1) + 1,
          }
          await domain.table('worktrees').put(storageKeyOf(row.worktreeId), next as never)
        }
        return {
          removed: true,
          branchDeleted,
          ...(preservedRef === undefined ? {} : { preservedRef }),
        }
      } finally {
        await this.releaseLock(lock)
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

  private async resolveRepo(repoPath: string): Promise<string> {
    if (typeof repoPath !== 'string' || repoPath.trim().length === 0) {
      throw new WorktreeError('worktree/invalid-request', 'repoPath is required')
    }
    const absolute = resolve(expandHome(repoPath))
    if (!await this.exists(absolute)) {
      throw new WorktreeError('worktree/not-a-repository', 'repository path does not exist')
    }
    const top = await git(absolute, ['rev-parse', '--show-toplevel'])
    if (top.ok && top.stdout.trim().length > 0) {
      const candidate = top.stdout.trim()
      try {
        return await realpath(candidate)
      } catch {
        return resolve(candidate)
      }
    }
    const bare = await git(absolute, ['rev-parse', '--is-bare-repository'])
    if (bare.ok && bare.stdout.trim() === 'true') {
      try {
        return await realpath(absolute)
      } catch {
        return absolute
      }
    }
    if (top.stderr.includes('git-not-found') || bare.stderr.includes('git-not-found')) {
      throw new WorktreeError('worktree/git-unavailable', 'git is not available on PATH')
    }
    throw new WorktreeError('worktree/not-a-repository', 'path is not inside a git repository')
  }

  private async listRaw(repoRoot: string): Promise<RawWorktreeEntry[]> {
    const porcelain = await git(repoRoot, ['worktree', 'list', '--porcelain'])
    if (porcelain.ok) return parseWorktreePorcelain(porcelain.stdout)
    if (porcelain.stderr.includes('git-not-found')) {
      throw new WorktreeError('worktree/git-unavailable', 'git is not available on PATH')
    }
    const plain = await git(repoRoot, ['worktree', 'list'])
    if (plain.ok) return parseWorktreePlain(plain.stdout)
    throw new WorktreeError('worktree/create-failed', sanitizeReason(plain.stderr) || 'git worktree list failed')
  }

  private async resolveBase(repoRoot: string, explicit: string | undefined): Promise<{ readonly branch: string; readonly oid: string }> {
    if (explicit !== undefined) {
      const oid = await this.resolveOid(repoRoot, explicit)
      if (oid === undefined) {
        throw new WorktreeError('worktree/base-not-found', `base branch "${explicit}" does not resolve`)
      }
      return { branch: explicit, oid }
    }
    const originHead = await git(repoRoot, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'])
    if (originHead.ok && originHead.stdout.trim().length > 0) {
      const branch = originHead.stdout.trim()
      const oid = await this.resolveOid(repoRoot, branch)
      if (oid !== undefined) return { branch, oid }
    }
    for (const candidate of ['main', 'master']) {
      const oid = await this.resolveOid(repoRoot, candidate)
      if (oid !== undefined) {
        const headCheck = await git(repoRoot, ['rev-parse', '--verify', '--quiet', `refs/heads/${candidate}`])
        if (headCheck.ok) return { branch: candidate, oid }
      }
    }
    throw new WorktreeError('worktree/base-not-found', 'no base branch resolved from origin/HEAD, main, or master')
  }

  private async resolveOid(repoRoot: string, ref: string): Promise<string | undefined> {
    const result = await git(repoRoot, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])
    if (!result.ok) return undefined
    const oid = result.stdout.trim()
    return oid.length > 0 ? oid : undefined
  }

  private async refExists(repoRoot: string, ref: string): Promise<boolean> {
    const result = await git(repoRoot, ['show-ref', '--verify', '--quiet', ref])
    return result.ok
  }

  private async resolveWorktree(worktreeId: string): Promise<{
    readonly row?: PersistedWorktreeRecord
    readonly repoRoot: string
    readonly path: string
    readonly branch?: string
  }> {
    if (typeof worktreeId !== 'string' || worktreeId.length === 0) {
      throw new WorktreeError('worktree/invalid-request', 'worktreeId is required')
    }
    const domain = await this.deps.ready
    let row: PersistedWorktreeRecord | undefined
    for (const [, candidate] of domain.table('worktrees').entries()) {
      const record = candidate as unknown as PersistedWorktreeRecord
      if (record.worktreeId === worktreeId) {
        row = record
        break
      }
    }
    if (row !== undefined) {
      const repoRoot = row.repoPath ?? row.repoId
      return {
        row,
        repoRoot,
        path: resolve(row.path),
        ...(row.branch === undefined ? {} : { branch: row.branch }),
      }
    }
    const separator = worktreeId.indexOf('::')
    if (separator <= 0) throw new WorktreeError('worktree/not-found', 'worktree not found')
    const repoRoot = worktreeId.slice(0, separator)
    const path = resolve(worktreeId.slice(separator + 2))
    if (!await this.exists(repoRoot) || !await this.exists(path)) {
      throw new WorktreeError('worktree/not-found', 'worktree not found')
    }
    return { repoRoot, path }
  }

  private infoFromRecord(record: PersistedWorktreeRecord): WorktreeInfo {
    return {
      worktreeId: record.worktreeId,
      instanceId: record.instanceId ?? stableInstanceId(record.worktreeId),
      hostId: record.hostId ?? 'local',
      repoPath: record.repoPath ?? record.repoId,
      path: record.path,
      branch: record.branch ?? '',
      head: record.head ?? '',
      isMain: false,
      state: record.state ?? 'active',
      ...(record.ownerBotId === undefined ? {} : { ownerBotId: record.ownerBotId }),
      ...(record.ownerActivityId === undefined ? {} : { ownerActivityId: record.ownerActivityId }),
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
    worktreePath: string,
    mainPath: string,
  ): Promise<{ readonly count: number; readonly samplePaths: readonly string[]; readonly complete: boolean }> {
    const localResult = await git(worktreePath, ['ls-files', '--others', '--ignored', '--exclude-standard', '-z'])
    if (!localResult.ok) return { count: 0, samplePaths: [], complete: true }
    const mainResult = await git(mainPath, ['ls-files', '--others', '--ignored', '--exclude-standard', '-z'])
    const mainSet = new Set(mainResult.ok ? mainResult.stdout.split('\0').filter(Boolean) : [])
    const local = localResult.stdout.split('\0').filter(Boolean)
    let complete = !localResult.stdoutTruncated && local.length <= AT_RISK_SCAN_LIMIT
    const samplePaths: string[] = []
    let count = 0
    let totalBytes = 0
    for (const relativePath of local) {
      if (!isAtRiskPath(relativePath)) continue
      if (mainSet.has(relativePath)) continue
      let size = 0
      try {
        const info = await stat(join(worktreePath, relativePath))
        size = info.isFile() ? info.size : 0
      } catch {
        continue
      }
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

  private async acquireLock(repoRoot: string, target?: string): Promise<string> {
    const dir = join(this.basePath(), '.locks')
    await mkdir(dir, { recursive: true, mode: 0o700 })
    try {
      await chmod(dir, 0o700)
    } catch {
      // Best-effort permission tightening.
    }
    const lockPath = join(dir, `${sha256Hex(repoRoot).slice(0, 24)}.lock`)
    const now = this.deps.now()
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const existing = await readFile(lockPath, 'utf8')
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
        await unlink(lockPath).catch(() => undefined)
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
        await writeFile(lockPath, JSON.stringify(marker), { flag: 'wx', mode: 0o600 })
        return lockPath
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue
        throw error
      }
    }
    throw new WorktreeError('worktree/locked', 'worktree operation already in progress')
  }

  private async releaseLock(lockPath: string): Promise<void> {
    try {
      await unlink(lockPath)
    } catch {
      // Lock already expired/released.
    }
  }

  private async safeRemovePartial(path: string, repoRoot: string, branch: string): Promise<void> {
    try {
      await rm(path, { recursive: true, force: true })
    } catch {
      // Best-effort rollback.
    }
    await git(repoRoot, ['worktree', 'prune'])
    await git(repoRoot, ['branch', '-D', branch])
  }

  private async exists(path: string): Promise<boolean> {
    try {
      await stat(path)
      return true
    } catch {
      return false
    }
  }

  private log(level: 'info' | 'warn' | 'debug', event: string, fields: Record<string, unknown>): void {
    const logger = this.logger
    if (logger === undefined) return
    const parts = [`dsh-bots worktree ${event}`]
    for (const key of ['code']) {
      if (fields[key] !== undefined) parts.push(`${key}=${String(fields[key])}`)
    }
    try {
      if (level === 'warn') logger.warn?.(parts.join(' '))
      else if (level === 'info') logger.info?.(parts.join(' '))
      else logger.debug?.(parts.join(' '))
    } catch {
      // Logging must not fail worktree operations.
    }
  }
}
