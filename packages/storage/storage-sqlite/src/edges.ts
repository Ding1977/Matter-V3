/**
 * SQLite port for derived citation edges.
 *
 * The store only exposes reads, inserts and clears. Nothing outside the rebuilder
 * is expected to call the write side; there is no update, and a caller can never
 * hand-write an edge through a domain service.
 *
 * @module @matter/storage-sqlite/edges
 */

import type { StatementSync } from "node:sqlite"
import type { EntityEdgeRecord, EntityEdgeStore } from "@matter/storage"

/** Access to the statement cache owned by the connection. */
type Prepare = (sql: string) => StatementSync

/** Column list shared by every read. */
const COLUMNS = `
  workspace_id, source_kind, source_id, target_kind, target_id, anchor, origin,
  locator, author_text, snippet, line, ordinal
`

/** Stable order: source, then position in source, then target. */
const ORDER = "ORDER BY source_kind ASC, source_id ASC, line ASC, locator ASC, ordinal ASC, target_kind ASC, target_id ASC, anchor ASC"

const INSERT = `
INSERT INTO entity_edge (${COLUMNS})
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`
const LIST = `SELECT ${COLUMNS} FROM entity_edge WHERE workspace_id = ? ${ORDER}`
const LIST_BY_TARGET = `SELECT ${COLUMNS} FROM entity_edge WHERE workspace_id = ? AND target_kind = ? AND target_id = ? ${ORDER}`
const LIST_BY_SOURCE = `SELECT ${COLUMNS} FROM entity_edge WHERE workspace_id = ? AND source_kind = ? AND source_id = ? ${ORDER}`
const CLEAR_SOURCE = "DELETE FROM entity_edge WHERE workspace_id = ? AND source_kind = ? AND source_id = ?"
const CLEAR_ALL = "DELETE FROM entity_edge WHERE workspace_id = ?"

function str(row: Record<string, unknown>, column: string): string {
  return String(row[column])
}

function edgeOf(row: Record<string, unknown>): EntityEdgeRecord {
  return {
    workspaceId: str(row, "workspace_id"),
    sourceKind: str(row, "source_kind"),
    sourceId: str(row, "source_id"),
    targetKind: str(row, "target_kind"),
    targetId: str(row, "target_id"),
    anchor: str(row, "anchor"),
    origin: str(row, "origin"),
    locator: str(row, "locator"),
    authorText: str(row, "author_text"),
    snippet: str(row, "snippet"),
    line: Number(row.line),
    ordinal: Number(row.ordinal),
  }
}

/**
 * Build the derived citation-edge repository.
 * @param prepare - statement cache accessor.
 * @returns the repository.
 */
export function createEntityEdgeStore(prepare: Prepare): EntityEdgeStore {
  return {
    insert: (edge) => {
      prepare(INSERT).run(
        edge.workspaceId, edge.sourceKind, edge.sourceId, edge.targetKind, edge.targetId,
        edge.anchor, edge.origin, edge.locator, edge.authorText, edge.snippet, edge.line, edge.ordinal,
      )
    },
    list: workspaceId => prepare(LIST).all(workspaceId).map(edgeOf),
    listByTarget: (workspaceId, targetKind, targetId) =>
      prepare(LIST_BY_TARGET).all(workspaceId, targetKind, targetId).map(edgeOf),
    listBySource: (workspaceId, sourceKind, sourceId) => prepare(LIST_BY_SOURCE).all(workspaceId, sourceKind, sourceId).map(edgeOf),
    clearSource: (workspaceId, sourceKind, sourceId) => Number(prepare(CLEAR_SOURCE).run(workspaceId, sourceKind, sourceId).changes),
    clearAll: workspaceId => Number(prepare(CLEAR_ALL).run(workspaceId).changes),
  }
}
