/**
 * Timeline repository over Matter's SQLite schema.
 *
 * The table is a projection: `(source_kind, source_id)` is unique, so replaying a
 * rebuild inserts nothing twice and history never forks. `clearWorkspace` is the
 * other half of a rebuild — it drops the workspace's rows before the projection
 * runs, which keeps the cursor dense instead of leaving holes.
 *
 * @module @matter/storage-sqlite/timeline
 */

import type { StatementSync } from "node:sqlite"
import type { TimelineEntry, TimelineInsert, TimelineStore } from "@matter/storage"

/** Access to the statement cache owned by the connection. */
export type Prepare = (sql: string) => StatementSync

const COLUMNS = `
  seq, workspace_id, subject_kind, subject_id, kind, actor_id, session_id, at,
  payload_json, visibility, source_kind, source_id
`

const INSERT = `
INSERT INTO timeline_entry
  (workspace_id, subject_kind, subject_id, kind, actor_id, session_id, at, payload_json, visibility, source_kind, source_id)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT (source_kind, source_id) DO NOTHING
`

const LIST = `SELECT ${COLUMNS} FROM timeline_entry WHERE subject_kind = ? AND subject_id = ? ORDER BY seq ASC`
const LIST_SINCE = `SELECT ${COLUMNS} FROM timeline_entry WHERE subject_kind = ? AND subject_id = ? AND seq > ? ORDER BY seq ASC`
const LIST_WORKSPACE = `SELECT ${COLUMNS} FROM timeline_entry WHERE workspace_id = ? AND subject_kind = ? AND subject_id = ? ORDER BY seq ASC`
const LIST_WORKSPACE_SINCE = `SELECT ${COLUMNS} FROM timeline_entry WHERE workspace_id = ? AND subject_kind = ? AND subject_id = ? AND seq > ? ORDER BY seq ASC`
const CLEAR = `DELETE FROM timeline_entry WHERE workspace_id = ?`

/** Default page size for a timeline read. */
const DEFAULT_LIMIT = 100

/**
 * Build the timeline repository.
 * @param prepare - statement cache accessor.
 * @returns the repository.
 */
export function createTimelineStore(prepare: Prepare): TimelineStore {
  return {
    insert: (entry: TimelineInsert) => {
      const changes = Number(prepare(INSERT).run(
        entry.workspaceId,
        entry.subjectKind,
        entry.subjectId,
        entry.kind,
        entry.actorId,
        entry.sessionId ?? null,
        entry.at,
        entry.payload === undefined ? null : JSON.stringify(entry.payload),
        entry.visibility,
        entry.sourceKind,
        entry.sourceId,
      ).changes)
      return changes > 0
    },
    list: (subjectKind, subjectId, options) => {
      const since = options?.since ?? 0
      const limit = options?.limit ?? DEFAULT_LIMIT
      const workspaceId = options?.workspaceId
      const rows = workspaceId === undefined
        ? (since === 0
          ? prepare(LIST).all(subjectKind, subjectId)
          : prepare(LIST_SINCE).all(subjectKind, subjectId, since))
        : (since === 0
          ? prepare(LIST_WORKSPACE).all(workspaceId, subjectKind, subjectId)
          : prepare(LIST_WORKSPACE_SINCE).all(workspaceId, subjectKind, subjectId, since))
      return rows.slice(0, limit).map((row) => timelineRow(row as Record<string, unknown>))
    },
    clearWorkspace: (workspaceId) => Number(prepare(CLEAR).run(workspaceId).changes),
  }
}

/**
 * Map a raw timeline row.
 * @param row - raw row.
 * @returns the entry.
 */
function timelineRow(row: Record<string, unknown>): TimelineEntry {
  return {
    seq: Number(row["seq"]),
    workspaceId: String(row["workspace_id"]),
    subjectKind: String(row["subject_kind"]),
    subjectId: String(row["subject_id"]),
    kind: String(row["kind"]),
    actorId: String(row["actor_id"]),
    sessionId: typeof row["session_id"] === "string" ? row["session_id"] : undefined,
    at: Number(row["at"]),
    payload: typeof row["payload_json"] === "string"
      ? (JSON.parse(row["payload_json"]) as Readonly<Record<string, unknown>>)
      : undefined,
    visibility: String(row["visibility"]),
    sourceKind: String(row["source_kind"]),
    sourceId: String(row["source_id"]),
  }
}
