/**
 * Cross-process lock for one Worker PAT rotation directory.
 *
 * Prepare/revoke/abort read and mutate Keychain, Worker config and authority
 * state across several steps; overlapping invocations could otherwise leave an
 * orphan PAT or revoke twice. The lock is an atomically installed directory
 * (prepared under a unique candidate name, then renamed into place) carrying
 * an owner record. Waiting is bounded, a live owner is never stolen by age,
 * and stale recovery moves the observed lock to a tombstone, verifies its
 * owner token, and restores it untouched when it turns out to be a newer lock.
 * It is held only by mutating phases; read-only `status` never waits.
 */
import { randomBytes } from "node:crypto"
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"

/** Stable failure codes for the cross-process rotation lock. */
export type WorkerPatLockErrorCode = "ROTATION_LOCK_TIMEOUT" | "ROTATION_LOCK_IO_FAILED"

/** Rotation lock refusal; `code` is the stable failure class for callers. */
export class WorkerPatLockError extends Error {
  readonly code: WorkerPatLockErrorCode

  constructor(code: WorkerPatLockErrorCode, message: string) {
    super(message)
    this.name = "WorkerPatLockError"
    this.code = code
  }
}

/** Tuning and clock overrides for acquiring one rotation lock. */
export interface AcquireWorkerPatLockOptions {
  readonly timeoutMs?: number
  readonly staleMs?: number
  readonly pollMs?: number
  readonly now?: () => number
  readonly isOwnerAlive?: (pid: number) => boolean
  readonly sleep?: (ms: number) => Promise<void>
}

/** Held rotation lock; `release()` removes it only when this owner still holds it. */
export interface WorkerPatLock {
  readonly path: string
  release(): void
}

interface LockOwner {
  readonly pid: number
  readonly token: string
  readonly acquiredAt: number
}

interface LockAttempt {
  readonly token: string
  readonly candidatePath: string
}

const LOCK_DIRECTORY_NAME = "worker-pat-rotation.lock"
const CANDIDATE_PREFIX = `${LOCK_DIRECTORY_NAME}.candidate-`
const TOMBSTONE_PREFIX = `${LOCK_DIRECTORY_NAME}.stale-`
const DEFAULT_TIMEOUT_MS = 30_000
const DEFAULT_STALE_MS = 10 * 60_000
const DEFAULT_POLL_MS = 100

function defaultIsOwnerAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid < 1) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error: unknown) {
    // Only ESRCH proves the process is gone; permission or unknown errors must not steal a live owner's lock.
    return (error as NodeJS.ErrnoException).code !== "ESRCH"
  }
}

function errorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null ? (error as NodeJS.ErrnoException).code : undefined
}

function isOccupiedError(error: unknown): boolean {
  const code = errorCode(error)
  return code === "EEXIST" || code === "ENOTEMPTY" || code === "ENOTDIR" || code === "EISDIR"
}

function isLockOwner(value: unknown): value is LockOwner {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  return typeof record["pid"] === "number" && Number.isSafeInteger(record["pid"])
    && typeof record["token"] === "string"
    && typeof record["acquiredAt"] === "number"
}

function readLockOwner(lockPath: string): LockOwner | undefined {
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(lockPath, "owner.json"), "utf8"))
    return isLockOwner(parsed) ? parsed : undefined
  } catch (_unreadableOwner) {
    // A missing or partially written owner file is treated as uninitialized; staleness then uses the directory mtime.
    return undefined
  }
}

function lockDirectoryAge(lockPath: string, now: number): number {
  try {
    return Math.max(0, now - statSync(lockPath).mtimeMs)
  } catch (_missingLock) {
    return 0
  }
}

function tombstonePaths(baseDir: string): string[] {
  try {
    return readdirSync(baseDir)
      .filter(name => name.startsWith(TOMBSTONE_PREFIX))
      .map(name => join(baseDir, name))
  } catch (_missingBaseDirectory) {
    // The base directory is created before acquisition; a concurrent removal leaves nothing to restore or clean.
    return []
  }
}

function newTombstonePath(baseDir: string): string {
  return join(baseDir, `${TOMBSTONE_PREFIX}${String(process.pid)}-${randomBytes(6).toString("hex")}`)
}

function createAttempt(baseDir: string, now: number): LockAttempt {
  const token = randomBytes(16).toString("hex")
  const candidatePath = join(baseDir, `${CANDIDATE_PREFIX}${String(process.pid)}-${randomBytes(6).toString("hex")}`)
  try {
    mkdirSync(candidatePath, { mode: 0o700 })
    writeFileSync(join(candidatePath, "owner.json"), `${JSON.stringify({ pid: process.pid, token, acquiredAt: now })}\n`, { mode: 0o600 })
  } catch (_candidateWriteFailed) {
    try {
      rmSync(candidatePath, { recursive: true, force: true })
    } catch (_candidateCleanupFailed) {
      // The candidate has a unique name and is ignored by acquisition; a leftover cannot block another process.
    }
    throw new WorkerPatLockError("ROTATION_LOCK_IO_FAILED", `rotation lock candidate could not be prepared at ${candidatePath}`)
  }
  return { token, candidatePath }
}

/**
 * Release only a lock this token still owns. Moving to a private staging path
 * first avoids deleting a newer lock installed after a concurrent restore.
 * Any staging tombstone carrying another live owner is put back or left for
 * the acquisition loop to restore; it is never deleted here.
 */
function removeOwnedArtifacts(baseDir: string, lockPath: string, token: string): void {
  const stagingPath = newTombstonePath(baseDir)
  try {
    renameSync(lockPath, stagingPath)
  } catch (error: unknown) {
    if (errorCode(error) !== "ENOENT") {
      // The canonical path may be temporarily held by a restoring process; still clean owned tombstones below.
    }
  }
  const moved = readLockOwner(stagingPath)
  if (moved !== undefined && moved.token === token) {
    try {
      rmSync(stagingPath, { recursive: true, force: true })
    } catch (_ownedCleanupFailed) {
      // The lock is already gone from its canonical path; an owned tombstone no longer blocks live owners.
    }
  } else if (moved !== undefined) {
    try {
      renameSync(stagingPath, lockPath)
    } catch (_restoreFailed) {
      // Another process rebuilt lockPath; the live tombstone remains for the restore/yield protocol.
    }
  }
  for (const tombstone of tombstonePaths(baseDir)) {
    const owner = readLockOwner(tombstone)
    if (owner?.token !== token) continue
    try {
      rmSync(tombstone, { recursive: true, force: true })
    } catch (_ownedTombstoneCleanupFailed) {
      // An owned tombstone does not block a live owner and will be reaped as dead on a later poll.
    }
  }
}

/**
 * Put displaced live locks back when the canonical path is free, and reap dead
 * tombstones. Renaming over an existing non-empty lock directory is refused by
 * the OS, so a live current holder is never overwritten.
 */
function reconcileTombstones(baseDir: string, lockPath: string, isOwnerAlive: (pid: number) => boolean): void {
  for (const tombstone of tombstonePaths(baseDir)) {
    const owner = readLockOwner(tombstone)
    if (owner === undefined || !isOwnerAlive(owner.pid)) {
      try {
        rmSync(tombstone, { recursive: true, force: true })
      } catch (_deadTombstoneCleanupFailed) {
        // A dead tombstone is ignored by acquisition even if its directory cannot be removed yet.
      }
      continue
    }
    try {
      renameSync(tombstone, lockPath)
    } catch (error: unknown) {
      const code = errorCode(error)
      if (code === "ENOENT" || isOccupiedError(error)) continue
      // Leave the live tombstone in place for the next poll; it still makes new acquirers yield.
    }
  }
}

function hasLiveTombstone(baseDir: string, isOwnerAlive: (pid: number) => boolean): boolean {
  return tombstonePaths(baseDir).some(tombstone => {
    const owner = readLockOwner(tombstone)
    return owner !== undefined && isOwnerAlive(owner.pid)
  })
}

const defaultSleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

/**
 * Acquire the rotation lock for one base directory.
 * @param baseDir - directory holding the lock beside the Worker rotation state.
 * @param options - timeout, staleness, clock and liveness overrides.
 * @returns the held lock, released through its ownership-checked `release()`.
 */
export async function acquireWorkerPatLock(baseDir: string, options: AcquireWorkerPatLockOptions = {}): Promise<WorkerPatLock> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const staleMs = options.staleMs ?? DEFAULT_STALE_MS
  const pollMs = options.pollMs ?? DEFAULT_POLL_MS
  const now = options.now ?? Date.now
  const isOwnerAlive = options.isOwnerAlive ?? defaultIsOwnerAlive
  const sleep = options.sleep ?? defaultSleep
  const lockPath = join(baseDir, LOCK_DIRECTORY_NAME)
  mkdirSync(baseDir, { recursive: true })
  const deadline = now() + timeoutMs
  let attempt: LockAttempt | undefined

  const discardAttempt = (): void => {
    if (attempt === undefined) return
    try {
      rmSync(attempt.candidatePath, { recursive: true, force: true })
    } catch (_candidateCleanupFailed) {
      // Candidate directories have unique names and are ignored by acquisition; a leftover cannot block anyone.
    }
    attempt = undefined
  }

  try {
    for (;;) {
      if (attempt === undefined) attempt = createAttempt(baseDir, now())
      reconcileTombstones(baseDir, lockPath, isOwnerAlive)

      let installed = false
      try {
        renameSync(attempt.candidatePath, lockPath)
        installed = true
      } catch (error: unknown) {
        if (errorCode(error) === "ENOENT") {
          attempt = undefined
          continue
        }
        if (!isOccupiedError(error)) {
          throw new WorkerPatLockError("ROTATION_LOCK_IO_FAILED", `rotation lock could not be installed at ${lockPath}`)
        }
      }

      if (installed) {
        if (hasLiveTombstone(baseDir, isOwnerAlive)) {
          // A stale observer displaced a live lock: yield the slot so that lock is restored before anyone proceeds.
          removeOwnedArtifacts(baseDir, lockPath, attempt.token)
          attempt = undefined
        } else {
          const acquiredToken = attempt.token
          attempt = undefined
          return {
            path: lockPath,
            release(): void {
              removeOwnedArtifacts(baseDir, lockPath, acquiredToken)
            },
          }
        }
      } else {
        const owner = readLockOwner(lockPath)
        // A live owner is never stale by age: a long rotation keeps its lock. Only a dead owner
        // (or an old uninitialized directory with no owner record) is reclaimable.
        const stale = owner === undefined
          ? lockDirectoryAge(lockPath, now()) > staleMs
          : !isOwnerAlive(owner.pid)
        if (stale) {
          const tombstone = newTombstonePath(baseDir)
          let moved = false
          try {
            renameSync(lockPath, tombstone)
            moved = true
          } catch (error: unknown) {
            if (errorCode(error) === "ENOENT") continue
            // Another process changed the path; retry after the poll delay.
          }
          if (moved) {
            const movedOwner = readLockOwner(tombstone)
            const stillStale = owner === undefined
              ? movedOwner === undefined
              : movedOwner !== undefined && movedOwner.token === owner.token
            if (stillStale) {
              try {
                rmSync(tombstone, { recursive: true, force: true })
              } catch (_staleTombstoneCleanupFailed) {
                // A verified stale tombstone no longer blocks live owners even if its cleanup fails.
              }
              continue
            }
            // We moved a newer lock: restore it when possible and never delete it.
            try {
              renameSync(tombstone, lockPath)
              continue
            } catch (error: unknown) {
              if (errorCode(error) === "ENOENT") continue
              // lockPath was rebuilt by another process; keep the live tombstone for restore/yield handling.
            }
          }
        }
      }

      if (now() >= deadline) {
        discardAttempt()
        throw new WorkerPatLockError("ROTATION_LOCK_TIMEOUT", `timed out after ${String(timeoutMs)}ms waiting for rotation lock ${lockPath}`)
      }
      await sleep(Math.max(1, Math.min(pollMs, deadline - now())))
    }
  } catch (error: unknown) {
    discardAttempt()
    throw error
  }
}
