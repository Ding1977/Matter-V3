/**
 * Project repository over Matter's SQLite schema.
 *
 * Every write is a single statement guarded by `rev`, so a stale caller gets a
 * typed conflict instead of a lost update. Soft delete keeps the row and leaves
 * the `(workspace_id, key)` unique index free for a replacement project.
 *
 * @module @matter/storage-sqlite/projects
 */

import type { StatementSync } from "node:sqlite"
import { StorageError, type ProjectInsert, type ProjectPatch, type ProjectRecord, type ProjectStore } from "@matter/storage"

/** Access to the statement cache owned by the connection. */
export type Prepare = (sql: string) => StatementSync

const COLUMNS = `
  id, workspace_id, key, title, status, priority, lead_id, dsh_workspace_id,
  rev, props_json, deleted_at, created_at, updated_at
`

const INSERT = `
INSERT INTO project (id, workspace_id, key, title, status, priority, lead_id, dsh_workspace_id, rev, props_json, created_at, updated_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
`

const GET = `SELECT ${COLUMNS} FROM project WHERE id = ?`

const LIST = `SELECT ${COLUMNS} FROM project WHERE workspace_id = ? ORDER BY created_at ASC, id ASC`

const LIST_LIVE = `
SELECT ${COLUMNS} FROM project WHERE workspace_id = ? AND deleted_at IS NULL ORDER BY created_at ASC, id ASC
`

const WRITE = `
UPDATE project
SET title = ?, status = ?, priority = ?, lead_id = ?, dsh_workspace_id = ?, props_json = ?,
    rev = rev + 1, updated_at = ?
WHERE id = ? AND rev = ?
`

/**
 * Build the project repository.
 * @param prepare - statement cache accessor.
 * @returns the repository.
 */
export function createProjectStore(prepare: Prepare): ProjectStore {
  return {
    insert: (record) => {
      prepare(INSERT).run(
        record.id,
        record.workspaceId,
        record.key,
        record.title,
        record.status,
        record.priority ?? null,
        record.leadId ?? null,
        record.dshWorkspaceId ?? null,
        serialize(record.props),
        record.createdAt,
        record.createdAt,
      )
    },
    get: (id) => {
      const row = prepare(GET).get(id)
      return row === undefined ? undefined : projectRow(row)
    },
    list: (workspaceId, options) => {
      const rows = options?.includeDeleted === true
        ? prepare(LIST).all(workspaceId)
        : prepare(LIST_LIVE).all(workspaceId)
      return rows.map(row => projectRow(row))
    },
    update: (id, baseRev, patch, updatedAt) => {
      const current = requireProject(prepare, id)
      if (current.rev !== baseRev) throw conflict(current, baseRev)
      const next = merge(current, patch)
      const changes = Number(prepare(WRITE).run(
        next.title,
        next.status,
        next.priority ?? null,
        next.leadId ?? null,
        next.dshWorkspaceId ?? null,
        serialize(next.props),
        updatedAt,
        id,
        baseRev,
      ).changes)
      if (changes === 0) throw conflict(requireProject(prepare, id), baseRev)
      return requireProject(prepare, id)
    },
  }
}

/**
 * Read one project or fail.
 * @param prepare - statement cache accessor.
 * @param id - project id.
 * @returns the row.
 */
function requireProject(prepare: Prepare, id: string): ProjectRecord {
  const row = prepare(GET).get(id)
  if (row === undefined) throw new StorageError("storage/not-found", `no project ${id}`)
  return projectRow(row)
}

/**
 * Merge a patch into the current row.
 * @param current - stored row.
 * @param patch - requested changes.
 * @returns the row to write.
 */
function merge(current: ProjectRecord, patch: ProjectPatch): ProjectRecord {
  return {
    ...current,
    ...(patch.title === undefined ? {} : { title: patch.title }),
    ...(patch.status === undefined ? {} : { status: patch.status }),
    ...(patch.priority === undefined
      ? {}
      : patch.priority === null
        ? { priority: undefined }
        : { priority: patch.priority }),
    ...(patch.leadId === undefined ? {} : patch.leadId === null ? { leadId: undefined } : { leadId: patch.leadId }),
    ...(patch.dshWorkspaceId === undefined
      ? {}
      : patch.dshWorkspaceId === null
        ? { dshWorkspaceId: undefined }
        : { dshWorkspaceId: patch.dshWorkspaceId }),
    ...(patch.props === undefined ? {} : { props: patch.props }),
  }
}

/**
 * Build the conflict failure for one row.
 * @param current - stored row.
 * @param baseRev - revision the caller claimed.
 * @returns the failure.
 */
function conflict(current: ProjectRecord, baseRev: number): StorageError {
  return new StorageError(
    "storage/conflict",
    `project ${current.id} is at rev ${String(current.rev)}, not ${String(baseRev)}`,
    { cause: { id: current.id, rev: current.rev, baseRev } },
  )
}

/**
 * Map a raw row.
 * @param row - driver row.
 * @returns typed project record.
 */
function projectRow(row: Record<string, unknown>): ProjectRecord {
  const priority = optionalStr(row, "priority")
  const leadId = optionalStr(row, "lead_id")
  const dshWorkspaceId = optionalStr(row, "dsh_workspace_id")
  const props = optionalStr(row, "props_json")
  const deletedAt = optionalNum(row, "deleted_at")
  return {
    id: str(row, "id"),
    workspaceId: str(row, "workspace_id"),
    key: str(row, "key"),
    title: str(row, "title"),
    status: str(row, "status"),
    rev: num(row, "rev"),
    createdAt: num(row, "created_at"),
    updatedAt: num(row, "updated_at"),
    ...(priority === undefined ? {} : { priority }),
    ...(leadId === undefined ? {} : { leadId }),
    ...(dshWorkspaceId === undefined ? {} : { dshWorkspaceId }),
    ...(props === undefined ? {} : { props: JSON.parse(props) }),
    ...(deletedAt === undefined ? {} : { deletedAt }),
  }
}

/**
 * Serialize optional extension fields.
 * @param value - extension value.
 * @returns JSON text or `null`.
 */
function serialize(value: unknown): string | null {
  return value === undefined ? null : JSON.stringify(value)
}

/**
 * Read a numeric column.
 * @param row - driver row.
 * @param key - column name.
 * @returns the number.
 */
function num(row: Record<string, unknown>, key: string): number {
  return Number(Reflect.get(row, key))
}

/**
 * Read a string column.
 * @param row - driver row.
 * @param key - column name.
 * @returns the string.
 */
function str(row: Record<string, unknown>, key: string): string {
  const value = Reflect.get(row, key)
  return typeof value === "string" ? value : String(value)
}

/**
 * Read an optional string column.
 * @param row - driver row.
 * @param key - column name.
 * @returns the string, or `undefined` for SQL NULL.
 */
function optionalStr(row: Record<string, unknown>, key: string): string | undefined {
  const value = Reflect.get(row, key)
  return typeof value === "string" ? value : undefined
}

/**
 * Read an optional numeric column.
 * @param row - driver row.
 * @param key - column name.
 * @returns the number, or `undefined` for SQL NULL.
 */
function optionalNum(row: Record<string, unknown>, key: string): number | undefined {
  const value = Reflect.get(row, key)
  return typeof value === "number" ? value : undefined
}

/** Re-exported input shapes for callers building rows directly. */
export type { ProjectInsert, ProjectPatch }
