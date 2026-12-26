/**
 * Explicit entity relation repository over Matter's SQLite schema.
 *
 * Rows stay directed (source -> target); callers read document relations
 * undirected. Duplicates are guarded by the partial unique index on live rows,
 * while soft-deleted edges can be created again.
 *
 * @module @matter/storage-sqlite/relations
 */

import type { StatementSync } from "node:sqlite"
import {
  StorageError,
  type EntityRelationInsert,
  type EntityRelationRecord,
  type EntityRelationStore,
} from "@matter/storage"

/** Access to the statement cache owned by the connection. */
type Prepare = (sql: string) => StatementSync

const COLUMNS = `
  id, workspace_id, source_kind, source_id, target_kind, target_id,
  relation_type, role, description, origin, created_by, created_at, deleted_at
`

const INSERT = `
INSERT INTO entity_relation (
  id, workspace_id, source_kind, source_id, target_kind, target_id,
  relation_type, role, description, origin, created_by, created_at, deleted_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
`

const GET = `SELECT ${COLUMNS} FROM entity_relation WHERE id = ?`

const FIND_LIVE = `
SELECT ${COLUMNS} FROM entity_relation
WHERE workspace_id = ? AND source_kind = ? AND source_id = ? AND target_kind = ? AND target_id = ?
  AND relation_type = ? AND origin = ? AND deleted_at IS NULL
`

const LIST_FOR_ENTITY = `
SELECT ${COLUMNS} FROM entity_relation
WHERE workspace_id = ? AND deleted_at IS NULL
  AND ((source_kind = ? AND source_id = ?) OR (target_kind = ? AND target_id = ?))
ORDER BY created_at ASC, id ASC
`

const LIST = `
SELECT ${COLUMNS} FROM entity_relation
WHERE workspace_id = ? AND deleted_at IS NULL
ORDER BY created_at ASC, id ASC
`

const SOFT_DELETE = `UPDATE entity_relation SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL`

/**
 * Build the entity relation repository.
 * @param prepare - statement cache accessor.
 * @returns the repository.
 */
export function createEntityRelationStore(prepare: Prepare): EntityRelationStore {
  return {
    insert: (record: EntityRelationInsert) => {
      try {
        prepare(INSERT).run(
          record.id,
          record.workspaceId,
          record.sourceKind,
          record.sourceId,
          record.targetKind,
          record.targetId,
          record.relationType,
          record.role ?? null,
          record.description ?? null,
          record.origin,
          record.createdBy,
          record.createdAt,
        )
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        if (message.includes("UNIQUE") || message.includes("PRIMARY")) {
          throw new StorageError("storage/conflict", `entity relation ${record.id} conflicts with a live relation`, { cause: error })
        }
        throw error
      }
    },
    get: (id) => {
      const row = prepare(GET).get(id)
      return row === undefined ? undefined : relationRow(row)
    },
    findLive: (workspaceId, sourceKind, sourceId, targetKind, targetId, relationType, origin) => {
      const row = prepare(FIND_LIVE).get(workspaceId, sourceKind, sourceId, targetKind, targetId, relationType, origin)
      return row === undefined ? undefined : relationRow(row)
    },
    listForEntity: (workspaceId, kind, id) => prepare(LIST_FOR_ENTITY)
      .all(workspaceId, kind, id, kind, id)
      .map(row => relationRow(row)),
    list: workspaceId => prepare(LIST).all(workspaceId).map(row => relationRow(row)),
    softDelete: (id, deletedAt) => Number(prepare(SOFT_DELETE).run(deletedAt, id).changes) > 0,
  }
}

/**
 * Map a raw row.
 * @param row - driver row.
 * @returns typed relation record.
 */
function relationRow(row: Record<string, unknown>): EntityRelationRecord {
  const role = optionalStr(row, "role")
  const description = optionalStr(row, "description")
  const deletedAt = optionalNum(row, "deleted_at")
  return {
    id: str(row, "id"),
    workspaceId: str(row, "workspace_id"),
    sourceKind: str(row, "source_kind"),
    sourceId: str(row, "source_id"),
    targetKind: str(row, "target_kind"),
    targetId: str(row, "target_id"),
    relationType: str(row, "relation_type"),
    origin: str(row, "origin"),
    createdBy: str(row, "created_by"),
    createdAt: num(row, "created_at"),
    ...(role === undefined ? {} : { role }),
    ...(description === undefined ? {} : { description }),
    ...(deletedAt === undefined ? {} : { deletedAt }),
  }
}

function str(row: Record<string, unknown>, key: string): string {
  const value = Reflect.get(row, key)
  return typeof value === "string" ? value : String(value)
}

function num(row: Record<string, unknown>, key: string): number {
  return Number(Reflect.get(row, key))
}

function optionalStr(row: Record<string, unknown>, key: string): string | undefined {
  const value = Reflect.get(row, key)
  return typeof value === "string" ? value : undefined
}

function optionalNum(row: Record<string, unknown>, key: string): number | undefined {
  const value = Reflect.get(row, key)
  return typeof value === "number" ? value : undefined
}
