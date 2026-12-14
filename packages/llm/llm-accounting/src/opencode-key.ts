/**
 * Resolve an active OpenCode provider key from the environment or the local
 * credential store. The SQLite row is authoritative because `auth.json` can
 * hold an expired key after a refresh.
 *
 * @module @matter/llm-accounting/opencode-key
 */

import { existsSync } from "node:fs"
import { DatabaseSync } from "node:sqlite"

/**
 * @param integration - provider integration id, default `opencode-go`.
 * @returns the session token, or `undefined` when no active token exists.
 */
export function resolveOpenCodeSessionToken(integration = "opencode"): string | undefined {
  const dbPath = `${process.env.HOME ?? ""}/.local/share/opencode/opencode.db`
  if (!existsSync(dbPath)) return undefined
  try {
    const db = new DatabaseSync(dbPath, { readOnly: true })
    try {
      const row = db.prepare("select value from credential where integration_id=? and active=1").get(integration)
      if (row === undefined || typeof row.value !== "string") return undefined
      const value = JSON.parse(row.value) as { type?: unknown; access?: unknown; expires?: unknown }
      if (value.type !== "oauth" || typeof value.access !== "string" || value.access.length === 0) return undefined
      if (typeof value.expires === "number" && value.expires < Date.now() + 60_000) return undefined
      return value.access
    } finally {
      db.close()
    }
  } catch {
    return undefined
  }
}

export function resolveOpenCodeKey(integration = "opencode-go", envName = "OPENCODE_GO_API_KEY"): string | undefined {
  const fromEnv = process.env[envName]
  if (fromEnv !== undefined && fromEnv.length > 0) return fromEnv
  const dbPath = `${process.env.HOME ?? ""}/.local/share/opencode/opencode.db`
  if (!existsSync(dbPath)) return undefined
  try {
    const db = new DatabaseSync(dbPath, { readOnly: true })
    try {
      const row = db.prepare("select value from credential where integration_id=? and active=1").get(integration)
      if (row === undefined || typeof row.value !== "string") return undefined
      const value = JSON.parse(row.value) as { type?: unknown; key?: unknown }
      return value.type === "key" && typeof value.key === "string" && value.key.length > 0 ? value.key : undefined
    } finally {
      db.close()
    }
  } catch {
    return undefined
  }
}
