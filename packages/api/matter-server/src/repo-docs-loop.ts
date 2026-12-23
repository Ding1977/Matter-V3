/**
 * Built-in repository documentation sync loop for the standalone Matter service.
 *
 * Each tick asks git for the current HEAD and, when it moved since the last
 * tick, for rename pairs (`git diff -M --name-status`), then reconciles the
 * checkout through `@matter/repo-docs`. The last HEAD lives in process memory
 * only; a restart starts without rename history and falls back to the
 * indexer's semantic-key and content-hash move detection.
 *
 * Ticks never overlap: a scheduled tick is skipped while one is in flight, and
 * a manual trigger answers `sync_in_progress` instead of stacking another run.
 *
 * @module @matter/matter-server/repo-docs-loop
 */

import { execFileSync } from "node:child_process"
import { discoverRepoDocs, syncRepoDocs, type RepoSyncReport } from "@matter/repo-docs"
import type { MatterDb } from "@matter/storage"

/** One repository configured for built-in syncing. */
export interface MatterRepo {
  /** Repository identity stored on every synced document row. */
  readonly repoId: string
  /** Absolute checkout path on this host. */
  readonly root: string
}

/** Options for one repository documentation loop. */
export interface RepoDocsLoopOptions {
  /** Open database owned by this server. */
  readonly db: MatterDb
  /** Workspace every synced row belongs to. */
  readonly workspaceId: string
  /** Repositories to sync in order on each tick. */
  readonly repos: readonly MatterRepo[]
  /** Clock override passed to the indexer. */
  readonly now?: () => number
  /** Milliseconds between scheduled ticks; defaults to five minutes. */
  readonly intervalMs?: number
  /** Delay before the first tick after start; defaults to 1.5 seconds. */
  readonly initialDelayMs?: number
  /** One-line tick summary sink; defaults to `console.info`. */
  readonly log?: (line: string) => void
  /** Warning sink for git or sync failures; defaults to `console.warn`. */
  readonly warn?: (line: string) => void
}

/** Raised when a manual trigger arrives while a tick is already running. */
export class RepoSyncInProgressError extends Error {
  /** Stable wire code for the manual endpoint. */
  readonly code = "sync_in_progress"
  constructor() {
    super("repo-docs sync is already running")
    this.name = "RepoSyncInProgressError"
  }
}

/** Handle over a running repository documentation loop. */
export interface RepoDocsLoop {
  /** Begin the initial delayed tick and the periodic timer; idempotent. */
  start(): void
  /** Stop timers and wait for an in-flight tick to settle. */
  stop(): Promise<void>
  /** Run one tick immediately, or throw {@link RepoSyncInProgressError} when busy. */
  runOnce(): Promise<RepoSyncReport | undefined>
  /** Whether a tick is currently in flight. */
  readonly running: boolean
}

/** Default periodic interval: five minutes. */
export const DEFAULT_REPO_DOCS_INTERVAL_MS = 5 * 60 * 1000
/** Default first-tick delay: 1.5 seconds so HTTP is reachable first. */
export const DEFAULT_REPO_DOCS_INITIAL_DELAY_MS = 1500

/** Read the checkout's current HEAD commit, or `undefined` when git cannot. */
function gitHead(root: string): string | undefined {
  try {
    const head = execFileSync("git", ["-C", root, "rev-parse", "HEAD"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim()
    return head === "" ? undefined : head
  } catch {
    return undefined
  }
}

/** Parse `git diff -M --name-status` output into rename pairs. */
function gitRenames(root: string, from: string, to: string): readonly { readonly from: string; readonly to: string }[] {
  const output = execFileSync("git", ["-C", root, "diff", "-M", "--name-status", from, to], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  })
  const renames: { from: string; to: string }[] = []
  for (const line of output.split(/\r?\n/)) {
    if (!line.startsWith("R")) continue
    const parts = line.split("\t")
    const oldPath = parts[1]
    const newPath = parts[2]
    if (oldPath !== undefined && newPath !== undefined && oldPath !== "" && newPath !== "") {
      renames.push({ from: oldPath, to: newPath })
    }
  }
  return renames
}

/**
 * Create one sync loop over the configured repositories.
 * @param options - database, workspace, repositories, timer and logger settings.
 * @returns the loop handle.
 */
export function createRepoDocsLoop(options: RepoDocsLoopOptions): RepoDocsLoop {
  const intervalMs = options.intervalMs ?? DEFAULT_REPO_DOCS_INTERVAL_MS
  const initialDelayMs = options.initialDelayMs ?? DEFAULT_REPO_DOCS_INITIAL_DELAY_MS
  const log = options.log ?? ((line: string) => { console.info(line) })
  const warn = options.warn ?? ((line: string) => { console.warn(line) })
  const now = options.now ?? Date.now
  const lastHead = new Map<string, string>()
  let interval: ReturnType<typeof setInterval> | undefined
  let initial: ReturnType<typeof setTimeout> | undefined
  let active: Promise<RepoSyncReport | undefined> | undefined
  let started = false
  let stopped = false

  const tick = async (): Promise<RepoSyncReport | undefined> => {
    let last: RepoSyncReport | undefined
    for (const repo of options.repos) {
      const head = gitHead(repo.root)
      let renames: readonly { readonly from: string; readonly to: string }[] | undefined
      if (head === undefined) {
        warn(`repo-docs: ${repo.repoId} git unavailable at ${repo.root}; syncing without renames`)
      } else {
        const previous = lastHead.get(repo.repoId)
        if (previous !== undefined && previous !== head) {
          try {
            renames = gitRenames(repo.root, previous, head)
          } catch (error) {
            warn(`repo-docs: ${repo.repoId} git diff failed: ${error instanceof Error ? error.message : String(error)}`)
          }
        }
        lastHead.set(repo.repoId, head)
      }
      const candidates = discoverRepoDocs(repo.root).length
      const report = syncRepoDocs({
        db: options.db,
        workspaceId: options.workspaceId,
        repoId: repo.repoId,
        root: repo.root,
        actor: { kind: "service", actorId: "repo-docs", workspaceId: options.workspaceId },
        ...(renames === undefined ? {} : { renames }),
        now,
      })
      log(`repo-docs: ${repo.repoId} ${String(candidates)} candidates created=${String(report.created)} updated=${String(report.updated)} moved=${String(report.moved)} removed=${String(report.removed)} unchanged=${String(report.unchanged)}`)
      last = report
    }
    return last
  }

  const safeTick = async (): Promise<RepoSyncReport | undefined> => {
    try {
      return await tick()
    } catch (error) {
      warn(`repo-docs: sync failed: ${error instanceof Error ? error.message : String(error)}`)
      return undefined
    }
  }

  const fire = (): void => {
    if (stopped || active !== undefined) return
    const promise = safeTick()
    active = promise
    void promise.finally(() => { if (active === promise) active = undefined })
  }

  return {
    start() {
      if (started) return
      started = true
      stopped = false
      if (initialDelayMs <= 0) {
        fire()
      } else {
        initial = setTimeout(() => {
          initial = undefined
          fire()
        }, initialDelayMs)
        if (typeof initial === "object" && initial !== null && "unref" in initial) initial.unref()
      }
      interval = setInterval(fire, intervalMs)
      if (typeof interval === "object" && interval !== null && "unref" in interval) interval.unref()
    },
    async stop() {
      stopped = true
      if (initial !== undefined) {
        clearTimeout(initial)
        initial = undefined
      }
      if (interval !== undefined) {
        clearInterval(interval)
        interval = undefined
      }
      const pending = active
      if (pending !== undefined) await pending.catch(() => undefined)
    },
    async runOnce() {
      if (active !== undefined) throw new RepoSyncInProgressError()
      const promise = tick()
      active = promise
      try {
        return await promise
      } finally {
        if (active === promise) active = undefined
      }
    },
    get running() {
      return active !== undefined
    },
  }
}
