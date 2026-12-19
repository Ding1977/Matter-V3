/**
 * Project progress-update repository over Matter's SQLite schema.
 *
 * Updates are append-oriented reports: metadata (`health`) uses `rev`, body uses
 * `contentRev`, and the progress snapshot is immutable JSON captured at insert.
 * Soft delete lets the latest live report roll back health to the previous one.
 *
 * @module @matter/storage-sqlite/project-updates
 */

import {
  StorageError,
  type ProjectUpdateRecord,
  type ProjectUpdateStore,
} from "@matter/storage"
import type { Prepare } from "./projects.ts"

const COLUMNS = `
  id, workspace_id, project_id, author_id, health, blocks_json, md,
  content_rev, rev, snapshot_json, edited_at, deleted_at, created_at, updated_at
`

const INSERT = `
INSERT INTO project_update (
  id, workspace_id, project_id, author_id, health, blocks_json, md,
  content_rev, rev, snapshot_json, edited_at, deleted_at, created_at, updated_at
) VALUES (?, ?, ?, ?, ?, ?, ?, 1, 1, ?, NULL, NULL, ?, ?)
`

const GET = `SELECT ${COLUMNS} FROM project_update WHERE id = ?`

const LIST_LIVE = `
SELECT ${COLUMNS} FROM project_update
WHERE workspace_id = ? AND project_id = ? AND deleted_at IS NULL
ORDER BY created_at DESC, id DESC
`

const LIST_ALL = `
SELECT ${COLUMNS} FROM project_update
WHERE workspace_id = ? AND project_id = ?
ORDER BY created_at DESC, id DESC
`

const WRITE_HEALTH = `
UPDATE project_update SET health = ?, edited_at = ?, rev = rev + 1, updated_at = ?
WHERE id = ? AND rev = ?
`

const WRITE_CONTENT = `
UPDATE project_update SET md = ?, blocks_json = ?, edited_at = ?, content_rev = content_rev + 1, updated_at = ?
WHERE id = ? AND content_rev = ?
`

const WRITE_DELETE = `
UPDATE project_update SET deleted_at = ?, rev = rev + 1, updated_at = ?
WHERE id = ? AND rev = ?
`

/**
 * Build the progress-update repository.
 * @param prepare - statement cache accessor.
 * @returns the repository.
 */
export function createProjectUpdateStore(prepare: Prepare): ProjectUpdateStore {
  return {
    insert: (record) => {
      prepare(INSERT).run(
        record.id,
        record.workspaceId,
        record.projectId,
        record.authorId,
        record.health,
        record.blocks === undefined ? null : JSON.stringify(record.blocks),
        record.md ?? "",
        JSON.stringify(record.snapshot),
        record.createdAt,
        record.createdAt,
      )
    },
    get: (id) => {
      const row = prepare(GET).get(id)
      return row === undefined ? undefined : updateRow(row)
    },
    list: (workspaceId, projectId, options) => {
      const rows = options?.includeDeleted === true
        ? prepare(LIST_ALL).all(workspaceId, projectId)
        : prepare(LIST_LIVE).all(workspaceId, projectId)
      return rows.map(row => updateRow(row))
    },
    updateHealth: (id, baseRev, health, editedAt, updatedAt) => {
      const current = requireUpdate(prepare, id)
      if (current.rev !== baseRev) throw conflict(current, baseRev)
      const changes = Number(prepare(WRITE_HEALTH).run(health, editedAt, updatedAt, id, baseRev).changes)
      if (changes === 0) throw conflict(requireUpdate(prepare, id), baseRev)
      return requireUpdate(prepare, id)
    },
    updateContent: (id, baseContentRev, content, editedAt, updatedAt) => {
      const current = requireUpdate(prepare, id)
      if (current.contentRev !== baseContentRev) {
        throw new StorageError(
          "storage/conflict",
          `project update ${id} is at contentRev ${String(current.contentRev)}, not ${String(baseContentRev)}`,
          { cause: { id, contentRev: current.contentRev, baseContentRev } },
        )
      }
      const changes = Number(prepare(WRITE_CONTENT).run(
        content.md,
        content.blocks === undefined ? null : JSON.stringify(content.blocks),
        editedAt,
        updatedAt,
        id,
        baseContentRev,
      ).changes)
      if (changes === 0) throw conflict(requireUpdate(prepare, id), baseContentRev)
      return requireUpdate(prepare, id)
    },
    softDelete: (id, baseRev, deletedAt, updatedAt) => {
      const current = requireUpdate(prepare, id)
      if (current.rev !== baseRev) throw conflict(current, baseRev)
      const changes = Number(prepare(WRITE_DELETE).run(deletedAt, updatedAt, id, baseRev).changes)
      if (changes === 0) throw conflict(requireUpdate(prepare, id), baseRev)
      return requireUpdate(prepare, id)
    },
  }
}

/**
 * Read one update or fail.
 * @param prepare - statement cache accessor.
 * @param id - update id.
 * @returns row.
 */
function requireUpdate(prepare: Prepare, id: string): ProjectUpdateRecord {
  const row = prepare(GET).get(id)
  if (row === undefined) throw new StorageError("storage/not-found", `no project update ${id}`, { cause: { updateId: id } })
  return updateRow(row)
}

/**
 * Build revision conflict.
 * @param current - stored row.
 * @param baseRev - claimed revision.
 * @returns failure.
 */
function conflict(current: ProjectUpdateRecord, baseRev: number): StorageError {
  return new StorageError(
    "storage/conflict",
    `project update ${current.id} is at rev ${String(current.rev)}, not ${String(baseRev)}`,
    { cause: { id: current.id, rev: current.rev, baseRev } },
  )
}

/**
 * Map raw row.
 * @param row - driver row.
 * @returns typed record.
 */
function updateRow(row: Record<string, unknown>): ProjectUpdateRecord {
  const blocks = optionalStr(row, "blocks_json")
  const md = optionalStr(row, "md")
  const editedAt = optionalNum(row, "edited_at")
  const deletedAt = optionalNum(row, "deleted_at")
  return {
    id: String(Reflect.get(row, "id")),
    workspaceId: String(Reflect.get(row, "workspace_id")),
    projectId: String(Reflect.get(row, "project_id")),
    authorId: String(Reflect.get(row, "author_id")),
    health: String(Reflect.get(row, "health")),
    contentRev: Number(Reflect.get(row, "content_rev")),
    rev: Number(Reflect.get(row, "rev")),
    snapshot: JSON.parse(String(Reflect.get(row, "snapshot_json"))),
    createdAt: Number(Reflect.get(row, "created_at")),
    updatedAt: Number(Reflect.get(row, "updated_at")),
    ...(blocks === undefined ? {} : { blocks: JSON.parse(blocks) }),
    ...(md === undefined ? {} : { md }),
    ...(editedAt === undefined ? {} : { editedAt }),
    ...(deletedAt === undefined ? {} : { deletedAt }),
  }
}

/**
 * Read optional string.
 * @param row - driver row.
 * @param key - column.
 * @returns value or undefined.
 */
function optionalStr(row: Record<string, unknown>, key: string): string | undefined {
  const value = Reflect.get(row, key)
  return typeof value === "string" ? value : undefined
}

/**
 * Read optional number.
 * @param row - driver row.
 * @param key - column.
 * @returns value or undefined.
 */
function optionalNum(row: Record<string, unknown>, key: string): number | undefined {
  const value = Reflect.get(row, key)
  return typeof value === "number" ? value : undefined
}
