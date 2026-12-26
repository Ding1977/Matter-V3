/**
 * Private data-directory helpers: 0700 directories, 0600 atomic JSON writes,
 * and defensive reads for derived state.
 *
 * @module @matter/llm-gateway/atomic
 */

import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs"
import { randomBytes } from "node:crypto"
import { dirname } from "node:path"

/** Owner-only directory mode. */
export const PRIVATE_DIR_MODE = 0o700

/** Owner-only file mode. */
export const PRIVATE_FILE_MODE = 0o600

/**
 * Ensure a directory exists and is owner-only.
 * @param dir - directory path.
 */
export function ensurePrivateDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: PRIVATE_DIR_MODE })
  try {
    chmodSync(dir, PRIVATE_DIR_MODE)
  } catch {
    // Best effort on filesystems without POSIX modes.
  }
}

/**
 * Write a file atomically with owner-only permissions. The temporary file is
 * created with the final mode before rename so the mode is not lost when the
 * inode is replaced.
 * @param path - destination path.
 * @param data - complete file contents.
 * @param mode - file mode, defaults to 0600.
 */
export function writeFileAtomic(path: string, data: string, mode: number = PRIVATE_FILE_MODE): void {
  const dir = dirname(path)
  ensurePrivateDir(dir)
  const temporary = `${path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`
  writeFileSync(temporary, data, { mode })
  try {
    chmodSync(temporary, mode)
  } catch {
    // Best effort; rename still happens.
  }
  renameSync(temporary, path)
}

/**
 * Read a JSON file; a missing or unreadable file returns undefined.
 * @param path - file path.
 * @param strict - rethrow parse/read errors instead of returning undefined.
 */
export function readJsonIfExists(path: string, strict = false): unknown {
  if (!existsSync(path)) return undefined
  try {
    return JSON.parse(readFileSync(path, "utf8")) as unknown
  } catch (error) {
    if (strict) throw error
    return undefined
  }
}

/**
 * Whether a file has no group/world permission bits.
 * @param path - file path.
 */
export function isOwnerOnlyFile(path: string): boolean {
  try {
    const mode = statSync(path).mode & 0o777
    return (mode & 0o077) === 0
  } catch {
    return false
  }
}

/**
 * Write owner-only JSON with a trailing newline.
 * @param path - destination path.
 * @param value - JSON-serializable value.
 */
export function writeJsonAtomic(path: string, value: unknown): void {
  writeFileAtomic(path, `${JSON.stringify(value, null, 2)}\n`)
}
