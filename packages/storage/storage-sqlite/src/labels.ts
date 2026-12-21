/**
 * Workspace-defined custom label repository over Matter's SQLite schema.
 * Archived labels stay in the table so historical issue values keep their
 * palette color while disappearing from pickers.
 *
 * @module @matter/storage-sqlite/labels
 */

import type { StatementSync } from "node:sqlite"
import type { LabelRecord, LabelStore } from "@matter/storage"

/** Access to the statement cache owned by the connection. */
type Prepare = (sql: string) => StatementSync

const INSERT = `
INSERT INTO label (id, workspace_id, name, color, archived_at, created_at, updated_at)
VALUES (?, ?, ?, ?, ?, ?, ?)
`
const LIST = `
SELECT id, workspace_id, name, color, archived_at, created_at, updated_at
FROM label WHERE workspace_id = ? ORDER BY created_at ASC, id ASC
`
const GET = `SELECT id, workspace_id, name, color, archived_at, created_at, updated_at FROM label WHERE id = ?`
const UPDATE_COLOR = `
UPDATE label SET color = ?, updated_at = ? WHERE workspace_id = ? AND id = ? AND archived_at IS NULL
`
const ARCHIVE = `UPDATE label SET archived_at = ?, updated_at = ? WHERE workspace_id = ? AND id = ? AND archived_at IS NULL`

function str(row: Record<string, unknown>, column: string): string {
  const value = row[column]
  if (typeof value !== "string") throw new Error(`labels: expected text ${column}`)
  return value
}

function num(row: Record<string, unknown>, column: string): number {
  const value = row[column]
  if (typeof value !== "number") throw new Error(`labels: expected number ${column}`)
  return value
}

function labelRow(row: Record<string, unknown>): LabelRecord {
  const archivedAt = row["archived_at"]
  return {
    id: str(row, "id"),
    workspaceId: str(row, "workspace_id"),
    name: str(row, "name"),
    color: str(row, "color"),
    ...(typeof archivedAt === "number" ? { archivedAt } : {}),
    createdAt: num(row, "created_at"),
    updatedAt: num(row, "updated_at"),
  }
}

/**
 * Build the custom-label repository.
 * @param prepare - statement cache accessor.
 * @returns the repository.
 */
export function createLabelStore(prepare: Prepare): LabelStore {
  return {
    list: workspaceId => prepare(LIST).all(workspaceId).map(row => labelRow(row as Record<string, unknown>)),
    get: (id) => {
      const row = prepare(GET).get(id)
      return row === undefined ? undefined : labelRow(row as Record<string, unknown>)
    },
    insert: (record) => {
      prepare(INSERT).run(
        record.id,
        record.workspaceId,
        record.name,
        record.color,
        record.archivedAt ?? null,
        record.createdAt,
        record.updatedAt,
      )
    },
    updateColor: (workspaceId, id, color, updatedAt) =>
      Number(prepare(UPDATE_COLOR).run(color, updatedAt, workspaceId, id).changes) > 0,
    archive: (workspaceId, id, archivedAt) =>
      Number(prepare(ARCHIVE).run(archivedAt, archivedAt, workspaceId, id).changes) > 0,
  }
}
