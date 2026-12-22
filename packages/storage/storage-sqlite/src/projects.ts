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
  id, workspace_id, team_id, key, title, status, priority, lead_id, dsh_workspace_id,
  labels_json, summary, icon, color, update_cadence,
  start_date, start_resolution, target_date, target_resolution,
  started_at, completed_at, canceled_at, archived_at, overview_document_id,
  rev, props_json, deleted_at, created_at, updated_at
`

const INSERT = `
INSERT INTO project (
  id, workspace_id, team_id, key, title, status, priority, lead_id, dsh_workspace_id,
  labels_json, summary, icon, color, update_cadence,
  start_date, start_resolution, target_date, target_resolution,
  started_at, completed_at, canceled_at, archived_at, overview_document_id,
  rev, props_json, created_at, updated_at
)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
`

const GET = `SELECT ${COLUMNS} FROM project WHERE id = ?`

const LIST = `SELECT ${COLUMNS} FROM project WHERE workspace_id = ? ORDER BY created_at ASC, id ASC`

const LIST_LIVE = `
SELECT ${COLUMNS} FROM project WHERE workspace_id = ? AND deleted_at IS NULL ORDER BY created_at ASC, id ASC
`

const LIST_ACTIVE = `
SELECT ${COLUMNS} FROM project
WHERE workspace_id = ? AND deleted_at IS NULL AND archived_at IS NULL
ORDER BY created_at ASC, id ASC
`

const WRITE = `
UPDATE project
SET title = ?, status = ?, priority = ?, lead_id = ?, dsh_workspace_id = ?, labels_json = ?,
    summary = ?, icon = ?, color = ?, update_cadence = ?,
    start_date = ?, start_resolution = ?, target_date = ?, target_resolution = ?,
    started_at = ?, completed_at = ?, canceled_at = ?, archived_at = ?, overview_document_id = ?,
    deleted_at = ?, props_json = ?, team_id = ?, rev = rev + 1, updated_at = ?
WHERE id = ? AND rev = ?
`

const DELETE = "DELETE FROM project WHERE id = ?"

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
        record.teamId ?? null,
        record.key,
        record.title,
        record.status,
        record.priority ?? null,
        record.leadId ?? null,
        record.dshWorkspaceId ?? null,
        JSON.stringify(record.labels ?? []),
        record.summary ?? null,
        record.icon ?? null,
        record.color ?? null,
        record.updateCadence ?? null,
        record.startDate ?? null,
        record.startDate === undefined ? null : record.startResolution ?? "day",
        record.targetDate ?? null,
        record.targetDate === undefined ? null : record.targetResolution ?? "day",
        record.startedAt ?? null,
        record.completedAt ?? null,
        record.canceledAt ?? null,
        record.archivedAt ?? null,
        record.overviewDocumentId ?? null,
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
        : options?.includeArchived === false
          ? prepare(LIST_ACTIVE).all(workspaceId)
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
        JSON.stringify(next.labels),
        next.summary ?? null,
        next.icon ?? null,
        next.color ?? null,
        next.updateCadence ?? null,
        next.startDate ?? null,
        next.startDate === undefined ? null : next.startResolution ?? "day",
        next.targetDate ?? null,
        next.targetDate === undefined ? null : next.targetResolution ?? "day",
        next.startedAt ?? null,
        next.completedAt ?? null,
        next.canceledAt ?? null,
        next.archivedAt ?? null,
        next.overviewDocumentId ?? null,
        next.deletedAt ?? null,
        serialize(next.props),
        next.teamId ?? null,
        updatedAt,
        id,
        baseRev,
      ).changes)
      if (changes === 0) throw conflict(requireProject(prepare, id), baseRev)
      return requireProject(prepare, id)
    },
    delete: (id) => {
      prepare(DELETE).run(id)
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
  const start = mergeDate("startDate", "startResolution", current.startDate, current.startResolution, patch.startDate, patch.startResolution)
  const target = mergeDate("targetDate", "targetResolution", current.targetDate, current.targetResolution, patch.targetDate, patch.targetResolution)
  return {
    ...current,
    ...(patch.title === undefined ? {} : { title: patch.title }),
    ...(patch.teamId === undefined ? {} : patch.teamId === null ? { teamId: undefined } : { teamId: patch.teamId }),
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
    ...(patch.labels === undefined ? {} : { labels: [...patch.labels] }),
    ...(patch.summary === undefined ? {} : patch.summary === null ? { summary: undefined } : { summary: patch.summary }),
    ...(patch.icon === undefined ? {} : patch.icon === null ? { icon: undefined } : { icon: patch.icon }),
    ...(patch.color === undefined ? {} : patch.color === null ? { color: undefined } : { color: patch.color }),
    ...(patch.updateCadence === undefined ? {} : patch.updateCadence === null ? { updateCadence: undefined } : { updateCadence: patch.updateCadence }),
    ...mergeInstant("deletedAt", current.deletedAt, patch.deletedAt),
    ...start,
    ...target,
    ...mergeInstant("startedAt", current.startedAt, patch.startedAt),
    ...mergeInstant("completedAt", current.completedAt, patch.completedAt),
    ...mergeInstant("canceledAt", current.canceledAt, patch.canceledAt),
    ...mergeInstant("archivedAt", current.archivedAt, patch.archivedAt),
    ...(patch.overviewDocumentId === undefined
      ? {}
      : patch.overviewDocumentId === null
        ? { overviewDocumentId: undefined }
        : { overviewDocumentId: patch.overviewDocumentId }),
    ...(patch.props === undefined ? {} : { props: patch.props }),
  }
}

/**
 * Merge one plan date and its resolution.
 * @param dateKey - record key for the date.
 * @param resolutionKey - record key for the resolution.
 * @param currentDate - stored date.
 * @param currentResolution - stored resolution.
 * @param patchDate - requested date (`null` clears both).
 * @param patchResolution - requested resolution (`null` resets to day when a date exists).
 * @returns partial record fields to overwrite.
 */
function mergeDate(
  dateKey: "startDate" | "targetDate",
  resolutionKey: "startResolution" | "targetResolution",
  currentDate: string | undefined,
  currentResolution: string | undefined,
  patchDate: string | null | undefined,
  patchResolution: string | null | undefined,
): Partial<ProjectRecord> {
  if (patchDate === null) {
    return { [dateKey]: undefined, [resolutionKey]: undefined } as unknown as Partial<ProjectRecord>
  }
  if (patchDate === undefined) {
    if (patchResolution === undefined) return {}
    if (currentDate === undefined) {
      return currentResolution === undefined
        ? {}
        : ({ [resolutionKey]: undefined } as unknown as Partial<ProjectRecord>)
    }
    const resolution = patchResolution === null ? "day" : patchResolution
    return { [resolutionKey]: resolution } as unknown as Partial<ProjectRecord>
  }
  const resolution = patchResolution === null || patchResolution === undefined ? "day" : patchResolution
  return { [dateKey]: patchDate, [resolutionKey]: resolution } as unknown as Partial<ProjectRecord>
}

/**
 * Merge one nullable instant.
 * @param key - record key.
 * @param current - stored instant.
 * @param patch - requested instant; `null` clears.
 * @returns partial record.
 */
function mergeInstant<K extends "startedAt" | "completedAt" | "canceledAt" | "archivedAt" | "deletedAt">(
  key: K,
  current: number | undefined,
  patch: number | null | undefined,
): Partial<Pick<ProjectRecord, K>> {
  if (patch === undefined) return {}
  const value = patch === null ? undefined : patch
  return (value === current ? {} : { [key]: value }) as Partial<Pick<ProjectRecord, K>>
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
  const teamId = optionalStr(row, "team_id")
  const priority = optionalStr(row, "priority")
  const leadId = optionalStr(row, "lead_id")
  const dshWorkspaceId = optionalStr(row, "dsh_workspace_id")
  const startDate = optionalStr(row, "start_date")
  const startResolution = optionalStr(row, "start_resolution")
  const targetDate = optionalStr(row, "target_date")
  const targetResolution = optionalStr(row, "target_resolution")
  const startedAt = optionalNum(row, "started_at")
  const completedAt = optionalNum(row, "completed_at")
  const canceledAt = optionalNum(row, "canceled_at")
  const archivedAt = optionalNum(row, "archived_at")
  const overviewDocumentId = optionalStr(row, "overview_document_id")
  const props = optionalStr(row, "props_json")
  const deletedAt = optionalNum(row, "deleted_at")
  const labels = parseLabels(optionalStr(row, "labels_json"))
  const summary = optionalStr(row, "summary")
  const icon = optionalStr(row, "icon")
  const color = optionalStr(row, "color")
  const updateCadence = optionalStr(row, "update_cadence")
  return {
    id: str(row, "id"),
    workspaceId: str(row, "workspace_id"),
    ...(teamId === undefined ? {} : { teamId }),
    key: str(row, "key"),
    title: str(row, "title"),
    status: str(row, "status"),
    labels,
    rev: num(row, "rev"),
    createdAt: num(row, "created_at"),
    updatedAt: num(row, "updated_at"),
    ...(priority === undefined ? {} : { priority }),
    ...(leadId === undefined ? {} : { leadId }),
    ...(dshWorkspaceId === undefined ? {} : { dshWorkspaceId }),
    ...(summary === undefined ? {} : { summary }),
    ...(icon === undefined ? {} : { icon }),
    ...(color === undefined ? {} : { color }),
    ...(updateCadence === undefined ? {} : { updateCadence }),
    ...(startDate === undefined ? {} : { startDate }),
    ...(startResolution === undefined ? {} : { startResolution }),
    ...(targetDate === undefined ? {} : { targetDate }),
    ...(targetResolution === undefined ? {} : { targetResolution }),
    ...(startedAt === undefined ? {} : { startedAt }),
    ...(completedAt === undefined ? {} : { completedAt }),
    ...(canceledAt === undefined ? {} : { canceledAt }),
    ...(archivedAt === undefined ? {} : { archivedAt }),
    ...(overviewDocumentId === undefined ? {} : { overviewDocumentId }),
    ...(props === undefined ? {} : { props: JSON.parse(props) }),
    ...(deletedAt === undefined ? {} : { deletedAt }),
  }
}

/**
 * Parse stored labels, ignoring malformed legacy payloads.
 * @param raw - JSON column.
 * @returns string labels.
 */
function parseLabels(raw: string | undefined): readonly string[] {
  if (raw === undefined) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((value): value is string => typeof value === "string") : []
  } catch {
    return []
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
