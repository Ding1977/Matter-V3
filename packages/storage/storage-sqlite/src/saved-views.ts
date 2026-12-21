/**
 * Saved-view repository over Matter's SQLite schema.
 *
 * A view row stores only a lens configuration (filter/group/sort/display) and
 * its tab order; it never owns records or query results. Metadata writes are
 * guarded by `rev`; soft delete frees the name for a replacement inside the
 * same scope.
 *
 * @module @matter/storage-sqlite/saved-views
 */

import {
  StorageError,
  type SavedViewInsert,
  type SavedViewPatch,
  type SavedViewRecord,
  type SavedViewStore,
} from "@matter/storage"
import type { Prepare } from "./projects.ts"

const COLUMNS = `
  id, workspace_id, scope_kind, scope_id, name, config_json, sort_key,
  rev, created_by, deleted_at, created_at, updated_at
`

const INSERT = `
INSERT INTO saved_view (
  id, workspace_id, scope_kind, scope_id, name, config_json, sort_key,
  rev, created_by, deleted_at, created_at, updated_at
) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, NULL, ?, ?)
`

const GET = "SELECT " + COLUMNS + " FROM saved_view WHERE id = ?"

const LIST_LIVE = `
SELECT ${COLUMNS} FROM saved_view
WHERE workspace_id = ? AND scope_kind = ? AND scope_id = ? AND deleted_at IS NULL
ORDER BY sort_key ASC, id ASC
`

const LIST_ALL = `
SELECT ${COLUMNS} FROM saved_view
WHERE workspace_id = ? AND scope_kind = ? AND scope_id = ?
ORDER BY sort_key ASC, id ASC
`

const WRITE = `
UPDATE saved_view SET name = ?, config_json = ?, sort_key = ?, rev = rev + 1, updated_at = ?
WHERE id = ? AND rev = ?
`

const WRITE_DELETE = `
UPDATE saved_view SET deleted_at = ?, rev = rev + 1, updated_at = ?
WHERE id = ? AND rev = ?
`

const WRITE_ORDER = `
UPDATE saved_view SET sort_key = ?, rev = rev + 1, updated_at = ?
WHERE id = ? AND workspace_id = ? AND scope_kind = ? AND scope_id = ? AND deleted_at IS NULL
`

const DELETE_SCOPE = `
DELETE FROM saved_view WHERE workspace_id = ? AND scope_kind = ? AND scope_id = ?
`

/**
 * Build the saved-view repository.
 * @param prepare - statement cache accessor.
 * @returns the repository.
 */
export function createSavedViewStore(prepare: Prepare): SavedViewStore {
  return {
    insert: (record: SavedViewInsert) => {
      prepare(INSERT).run(
        record.id,
        record.workspaceId,
        record.scopeKind,
        record.scopeId,
        record.name,
        JSON.stringify(record.config ?? {}),
        record.sortKey,
        record.createdBy,
        record.createdAt,
        record.createdAt,
      )
    },
    get: (id) => {
      const row = prepare(GET).get(id)
      return row === undefined ? undefined : savedViewRow(row)
    },
    list: (workspaceId, scopeKind, scopeId, options) => {
      const rows = options?.includeDeleted === true
        ? prepare(LIST_ALL).all(workspaceId, scopeKind, scopeId)
        : prepare(LIST_LIVE).all(workspaceId, scopeKind, scopeId)
      return rows.map(row => savedViewRow(row))
    },
    update: (id, baseRev, patch, updatedAt) => {
      const current = requireView(prepare, id)
      if (current.rev !== baseRev) throw conflict(current, baseRev)
      const next = {
        ...current,
        ...(patch.name === undefined ? {} : { name: patch.name }),
        ...(patch.config === undefined ? {} : { config: patch.config }),
        ...(patch.sortKey === undefined ? {} : { sortKey: patch.sortKey }),
      }
      const changes = Number(prepare(WRITE).run(
        next.name,
        JSON.stringify(next.config ?? {}),
        next.sortKey,
        updatedAt,
        id,
        baseRev,
      ).changes)
      if (changes === 0) throw conflict(requireView(prepare, id), baseRev)
      return requireView(prepare, id)
    },
    softDelete: (id, baseRev, deletedAt, updatedAt) => {
      const current = requireView(prepare, id)
      if (current.rev !== baseRev) throw conflict(current, baseRev)
      const changes = Number(prepare(WRITE_DELETE).run(deletedAt, updatedAt, id, baseRev).changes)
      if (changes === 0) throw conflict(requireView(prepare, id), baseRev)
      return requireView(prepare, id)
    },
    reorder: (workspaceId, scopeKind, scopeId, ids, updatedAt) => {
      const statement = prepare(WRITE_ORDER)
      for (let index = 0; index < ids.length; index += 1) {
        const sortKey = String((index + 1) * 1000).padStart(10, "0")
        statement.run(sortKey, updatedAt, ids[index] ?? "", workspaceId, scopeKind, scopeId)
      }
    },
    deleteForScope: (workspaceId, scopeKind, scopeId) => {
      prepare(DELETE_SCOPE).run(workspaceId, scopeKind, scopeId)
    },
  }
}

function requireView(prepare: Prepare, id: string): SavedViewRecord {
  const row = prepare(GET).get(id)
  if (row === undefined) throw new StorageError("storage/not-found", `no saved view ${id}`, { cause: { viewId: id } })
  return savedViewRow(row)
}

function conflict(current: SavedViewRecord, baseRev: number): StorageError {
  return new StorageError(
    "storage/conflict",
    `saved view ${current.id} is at rev ${String(current.rev)}, not ${String(baseRev)}`,
    { cause: { id: current.id, rev: current.rev, baseRev } },
  )
}

function savedViewRow(row: Record<string, unknown>): SavedViewRecord {
  const deletedAt = optionalNum(row, "deleted_at")
  let config: unknown = {}
  const rawConfig = optionalStr(row, "config_json")
  if (rawConfig !== undefined) {
    try {
      config = JSON.parse(rawConfig)
    } catch {
      config = {}
    }
  }
  return {
    id: str(row, "id"),
    workspaceId: str(row, "workspace_id"),
    scopeKind: str(row, "scope_kind"),
    scopeId: str(row, "scope_id"),
    name: str(row, "name"),
    config,
    sortKey: str(row, "sort_key"),
    rev: num(row, "rev"),
    createdBy: str(row, "created_by"),
    createdAt: num(row, "created_at"),
    updatedAt: num(row, "updated_at"),
    ...(deletedAt === undefined ? {} : { deletedAt }),
  }
}

function num(row: Record<string, unknown>, key: string): number {
  return Number(Reflect.get(row, key))
}

function str(row: Record<string, unknown>, key: string): string {
  const value = Reflect.get(row, key)
  return typeof value === "string" ? value : String(value)
}

function optionalStr(row: Record<string, unknown>, key: string): string | undefined {
  const value = Reflect.get(row, key)
  return typeof value === "string" ? value : undefined
}

function optionalNum(row: Record<string, unknown>, key: string): number | undefined {
  const value = Reflect.get(row, key)
  return typeof value === "number" ? value : undefined
}
