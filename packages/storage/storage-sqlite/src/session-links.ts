/**
 * Worker session link repository over Matter's SQLite schema.
 *
 * @module @matter/storage-sqlite/session-links
 */

import type { SessionLinkRecord, SessionLinkStore } from "@matter/storage"
import type { Prepare } from "./projects.ts"

const COLUMNS = "workspace_id, issue_id, session_id, provider, worker_id, handoff_id, created_at"

function linkRow(row: Record<string, unknown>): SessionLinkRecord {
  return {
    workspaceId: String(row["workspace_id"]),
    issueId: String(row["issue_id"]),
    sessionId: String(row["session_id"]),
    provider: String(row["provider"]),
    workerId: String(row["worker_id"]),
    handoffId: String(row["handoff_id"]),
    createdAt: Number(row["created_at"]),
  }
}

/**
 * Build the worker session link repository.
 * @param prepare - statement cache accessor.
 * @returns the repository.
 */
export function createSessionLinkStore(prepare: Prepare): SessionLinkStore {
  return {
    insert: (record) => Number(prepare(`
INSERT OR IGNORE INTO session_link (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?)
`).run(record.workspaceId, record.issueId, record.sessionId, record.provider, record.workerId, record.handoffId, record.createdAt).changes) > 0,
    listByIssue: (workspaceId, issueId) => prepare(`SELECT ${COLUMNS} FROM session_link WHERE workspace_id = ? AND issue_id = ? ORDER BY created_at ASC, session_id ASC`)
      .all(workspaceId, issueId).map(row => linkRow(row as Record<string, unknown>)),
    listByHandoff: (workspaceId, handoffId) => prepare(`SELECT ${COLUMNS} FROM session_link WHERE workspace_id = ? AND handoff_id = ? ORDER BY created_at ASC, session_id ASC`)
      .all(workspaceId, handoffId).map(row => linkRow(row as Record<string, unknown>)),
  }
}
