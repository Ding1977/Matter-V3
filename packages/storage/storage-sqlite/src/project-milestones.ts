/**
 * Project milestone repository over Matter's SQLite schema.
 *
 * Metadata is guarded by `rev`, description content by `contentRev`, mirroring
 * the work-item split. Live titles are unique inside one project; soft delete
 * keeps history and frees the title for a replacement.
 *
 * @module @matter/storage-sqlite/project-milestones
 */

import type { StatementSync } from "node:sqlite"
import {
  StorageError,
  type ProjectMilestoneInsert,
  type ProjectMilestonePatch,
  type ProjectMilestoneRecord,
  type ProjectMilestoneStore,
} from "@matter/storage"
import type { Prepare } from "./projects.ts"

const COLUMNS = `
  id, workspace_id, project_id, title, blocks_json, md, content_rev, rev,
  sort_key, target_date, created_by, deleted_at, created_at, updated_at
`

const INSERT = `
INSERT INTO project_milestone (
  id, workspace_id, project_id, title, blocks_json, md, content_rev, rev,
  sort_key, target_date, created_by, deleted_at, created_at, updated_at
) VALUES (?, ?, ?, ?, ?, ?, 1, 1, ?, ?, ?, NULL, ?, ?)
`

const GET = `SELECT ${COLUMNS} FROM project_milestone WHERE id = ?`

const LIST_LIVE = `
SELECT ${COLUMNS} FROM project_milestone
WHERE workspace_id = ? AND project_id = ? AND deleted_at IS NULL
ORDER BY sort_key ASC, id ASC
`

const LIST_ALL = `
SELECT ${COLUMNS} FROM project_milestone
WHERE workspace_id = ? AND project_id = ?
ORDER BY sort_key ASC, id ASC
`

const WRITE_META = `
UPDATE project_milestone SET title = ?, target_date = ?, rev = rev + 1, updated_at = ?
WHERE id = ? AND rev = ?
`

const WRITE_CONTENT = `
UPDATE project_milestone SET md = ?, blocks_json = ?, content_rev = content_rev + 1, updated_at = ?
WHERE id = ? AND content_rev = ?
`

const WRITE_DELETE = `
UPDATE project_milestone SET deleted_at = ?, rev = rev + 1, updated_at = ?
WHERE id = ? AND rev = ?
`

const WRITE_ORDER = `
UPDATE project_milestone SET sort_key = ?, rev = rev + 1, updated_at = ?
WHERE id = ? AND project_id = ? AND deleted_at IS NULL
`

/**
 * Build the milestone repository.
 * @param prepare - statement cache accessor.
 * @returns the repository.
 */
export function createProjectMilestoneStore(prepare: Prepare): ProjectMilestoneStore {
  return {
    insert: (record: ProjectMilestoneInsert) => {
      prepare(INSERT).run(
        record.id,
        record.workspaceId,
        record.projectId,
        record.title,
        record.blocks === undefined ? null : JSON.stringify(record.blocks),
        record.md ?? "",
        record.sortKey,
        record.targetDate ?? null,
        record.createdBy,
        record.createdAt,
        record.createdAt,
      )
    },
    get: (id) => {
      const row = prepare(GET).get(id)
      return row === undefined ? undefined : milestoneRow(row)
    },
    list: (workspaceId, projectId, options) => {
      const rows = options?.includeDeleted === true
        ? prepare(LIST_ALL).all(workspaceId, projectId)
        : prepare(LIST_LIVE).all(workspaceId, projectId)
      return rows.map(row => milestoneRow(row))
    },
    update: (id, baseRev, patch, updatedAt) => {
      const current = requireMilestone(prepare, id)
      if (current.rev !== baseRev) throw conflict(current, baseRev)
      const next = merge(current, patch)
      const changes = Number(prepare(WRITE_META).run(next.title, next.targetDate ?? null, updatedAt, id, baseRev).changes)
      if (changes === 0) throw conflict(requireMilestone(prepare, id), baseRev)
      return requireMilestone(prepare, id)
    },
    updateContent: (id, baseContentRev, content, updatedAt) => {
      const current = requireMilestone(prepare, id)
      if (current.contentRev !== baseContentRev) {
        throw new StorageError(
          "storage/conflict",
          `milestone ${id} is at contentRev ${String(current.contentRev)}, not ${String(baseContentRev)}`,
          { cause: { id, contentRev: current.contentRev, baseContentRev } },
        )
      }
      const changes = Number(prepare(WRITE_CONTENT).run(
        content.md,
        content.blocks === undefined ? null : JSON.stringify(content.blocks),
        updatedAt,
        id,
        baseContentRev,
      ).changes)
      if (changes === 0) throw conflict(requireMilestone(prepare, id), baseContentRev)
      return requireMilestone(prepare, id)
    },
    softDelete: (id, baseRev, deletedAt, updatedAt) => {
      const current = requireMilestone(prepare, id)
      if (current.rev !== baseRev) throw conflict(current, baseRev)
      const changes = Number(prepare(WRITE_DELETE).run(deletedAt, updatedAt, id, baseRev).changes)
      if (changes === 0) throw conflict(requireMilestone(prepare, id), baseRev)
      return requireMilestone(prepare, id)
    },
    reorder: (projectId, ids, updatedAt) => {
      const statement = prepare(WRITE_ORDER)
      for (let index = 0; index < ids.length; index += 1) {
        const sortKey = String((index + 1) * 1000).padStart(10, "0")
        statement.run(sortKey, updatedAt, ids[index] ?? "", projectId)
      }
    },
  }
}

/**
 * Read one milestone or fail.
 * @param prepare - statement cache accessor.
 * @param id - milestone id.
 * @returns the row.
 */
function requireMilestone(prepare: Prepare, id: string): ProjectMilestoneRecord {
  const row = prepare(GET).get(id)
  if (row === undefined) throw new StorageError("storage/not-found", `no milestone ${id}`)
  return milestoneRow(row)
}

/**
 * Merge metadata patch into a row.
 * @param current - stored row.
 * @param patch - requested fields.
 * @returns next row values.
 */
function merge(current: ProjectMilestoneRecord, patch: ProjectMilestonePatch): ProjectMilestoneRecord {
  return {
    ...current,
    ...(patch.title === undefined ? {} : { title: patch.title }),
    ...(patch.targetDate === undefined
      ? {}
      : patch.targetDate === null
        ? { targetDate: undefined }
        : { targetDate: patch.targetDate }),
  }
}

/**
 * Build one revision conflict.
 * @param current - stored row.
 * @param baseRev - claimed revision.
 * @returns failure.
 */
function conflict(current: ProjectMilestoneRecord, baseRev: number): StorageError {
  return new StorageError(
    "storage/conflict",
    `milestone ${current.id} is at rev ${String(current.rev)}, not ${String(baseRev)}`,
    { cause: { id: current.id, rev: current.rev, baseRev } },
  )
}

/**
 * Map a raw row.
 * @param row - driver row.
 * @returns typed record.
 */
function milestoneRow(row: Record<string, unknown>): ProjectMilestoneRecord {
  const blocks = optionalStr(row, "blocks_json")
  const md = optionalStr(row, "md")
  const targetDate = optionalStr(row, "target_date")
  const deletedAt = optionalNum(row, "deleted_at")
  return {
    id: String(Reflect.get(row, "id")),
    workspaceId: String(Reflect.get(row, "workspace_id")),
    projectId: String(Reflect.get(row, "project_id")),
    title: String(Reflect.get(row, "title")),
    contentRev: Number(Reflect.get(row, "content_rev")),
    rev: Number(Reflect.get(row, "rev")),
    sortKey: String(Reflect.get(row, "sort_key")),
    createdBy: String(Reflect.get(row, "created_by")),
    createdAt: Number(Reflect.get(row, "created_at")),
    updatedAt: Number(Reflect.get(row, "updated_at")),
    ...(blocks === undefined ? {} : { blocks: JSON.parse(blocks) }),
    ...(md === undefined ? {} : { md }),
    ...(targetDate === undefined ? {} : { targetDate }),
    ...(deletedAt === undefined ? {} : { deletedAt }),
  }
}

/**
 * Read optional string column.
 * @param row - driver row.
 * @param key - column.
 * @returns value or undefined.
 */
function optionalStr(row: Record<string, unknown>, key: string): string | undefined {
  const value = Reflect.get(row, key)
  return typeof value === "string" ? value : undefined
}

/**
 * Read optional numeric column.
 * @param row - driver row.
 * @param key - column.
 * @returns value or undefined.
 */
function optionalNum(row: Record<string, unknown>, key: string): number | undefined {
  const value = Reflect.get(row, key)
  return typeof value === "number" ? value : undefined
}

/** Re-export statement cache type for sibling repositories. */
export type { StatementSync }
