#!/usr/bin/env node
/**
 * Runnable stdio MCP entry for editors and agent runtimes such as OpenCode.
 *
 * Environment:
 * - `MATTER_DB`: SQLite database path (required).
 * - `MATTER_WORKSPACE_ID`: workspace id to operate in (default `default`).
 * - `MATTER_TOKEN`: Matter personal access token used for every request.
 *
 * The loop speaks newline-delimited JSON-RPC on stdin/stdout, so diagnostics go
 * to stderr only.
 *
 * @module @matter/mcp/cli
 */

import { openMatterDb } from "@matter/storage-sqlite"
import { serveStdio } from "./serve.ts"

/** Read one environment variable, trimming empty values. */
function envOf(name: string): string | undefined {
  const value = process.env[name]?.trim()
  return value === undefined || value === "" ? undefined : value
}

const file = envOf("MATTER_DB")
if (file === undefined) {
  console.error("matter-mcp: MATTER_DB is required")
  process.exit(1)
}
const workspaceId = envOf("MATTER_WORKSPACE_ID") ?? "default"
const db = openMatterDb({ file, workspaceId })

serveStdio({
  db,
  workspaceId,
  resolveToken: () => envOf("MATTER_TOKEN"),
})

const close = (): void => {
  try {
    db.close()
  } catch {
    // The process is exiting; a failed close must not mask the exit code.
  }
}
process.once("SIGINT", () => {
  close()
  process.exit(0)
})
process.once("SIGTERM", () => {
  close()
  process.exit(0)
})
