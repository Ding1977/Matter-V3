/**
 * Single-writer file lock for one Matter database.
 *
 * The server marks its database with a sibling `.server-lock` file holding its
 * pid; offline admin commands refuse to write while that pid is alive. A stale
 * lock from a dead process is reclaimed on the next server start.
 *
 * @module @matter/matter-server/lock
 */

import { readFileSync, rmSync, writeFileSync } from "node:fs"

/** Path of the lock file belonging to one database file. */
export function lockPathOf(dbFile: string): string {
  return `${dbFile}.server-lock`
}

/** Whether a process with this pid is alive. */
function pidAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return typeof error === "object" && error !== null && "code" in error && error.code === "EPERM"
  }
}

/** Read the pid recorded in an existing lock, if any. */
function recordedPid(dbFile: string): number | undefined {
  try {
    const raw = readFileSync(lockPathOf(dbFile), "utf8").trim()
    const pid = Number(raw)
    return Number.isSafeInteger(pid) && pid > 0 ? pid : undefined
  } catch {
    return undefined
  }
}

/**
 * Acquire the server lock for one database.
 * @param dbFile - database file path.
 * @throws Error when another live server already owns the database.
 */
export function acquireServerLock(dbFile: string): void {
  const pid = recordedPid(dbFile)
  if (pid !== undefined && pidAlive(pid)) {
    throw new Error(`matter-server is already running for ${dbFile} (pid ${String(pid)})`)
  }
  if (pid !== undefined) rmSync(lockPathOf(dbFile), { force: true })
  writeFileSync(lockPathOf(dbFile), `${String(process.pid)}\n`, "utf8")
}

/**
 * Release this process's server lock.
 * @param dbFile - database file path.
 */
export function releaseServerLock(dbFile: string): void {
  if (recordedPid(dbFile) === process.pid) rmSync(lockPathOf(dbFile), { force: true })
}

/**
 * Refuse an offline admin write while the server process is alive.
 * @param dbFile - database file path.
 * @throws Error when a live server owns the database.
 */
export function assertNoServerRunning(dbFile: string): void {
  const pid = recordedPid(dbFile)
  if (pid !== undefined && pidAlive(pid)) {
    throw new Error(`matter-server is running for ${dbFile} (pid ${String(pid)}); stop it before running admin commands`)
  }
}
