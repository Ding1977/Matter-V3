/**
 * Work-item and document-link repositories over Matter's SQLite schema.
 *
 * Metadata writes are guarded by `rev`, content writes by `contentRev`, so a
 * status change never fights a body edit. Assignees and document links are
 * separate rows, which is what lets one item carry a human owner and an
 * executing agent without inventing a second identity.
 *
 * @module @matter/storage-sqlite/issues
 */

import type { StatementSync } from "node:sqlite"
import {
  StorageError,
  type DocumentLinkRecord,
  type DocumentLinkStore,
  type IssueInsert,
  type IssuePatch,
  type IssueRecord,
  type IssueStore,
} from "@matter/storage"

/** Access to the statement cache owned by the connection. */
type Prepare = (sql: string) => StatementSync

const COLUMNS = `
  id, workspace_id, project_id, team_id, parent_id, title, status, issue_type, kind, priority,
  areas_json, labels_json, milestone, milestone_id, start_date, due_date, sort_key, created_by,
  no_deliverable_reason, rev, content_rev, props_json, md, blocks_json, deleted_at,
  created_at, updated_at
`

const INSERT = `
INSERT INTO issue (
  id, workspace_id, project_id, team_id, parent_id, title, status, issue_type, kind, priority,
  areas_json, labels_json, milestone, milestone_id, start_date, due_date, sort_key, created_by,
  rev, content_rev, props_json, md, blocks_json, created_at, updated_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, ?, ?, ?, ?, ?)
`

const GET = `SELECT ${COLUMNS} FROM issue WHERE id = ?`

const LIST = `SELECT ${COLUMNS} FROM issue WHERE workspace_id = ? ORDER BY created_at ASC, id ASC`

const LIST_LIVE = `
SELECT ${COLUMNS} FROM issue WHERE workspace_id = ? AND deleted_at IS NULL
ORDER BY created_at ASC, id ASC
`

const LIST_LIVE_PROJECT = `
SELECT ${COLUMNS} FROM issue
WHERE workspace_id = ? AND deleted_at IS NULL AND project_id = ?
ORDER BY created_at ASC, id ASC
`

const LIST_LIVE_PROJECT_MILESTONE = `
SELECT ${COLUMNS} FROM issue
WHERE workspace_id = ? AND deleted_at IS NULL AND project_id = ? AND milestone_id = ?
ORDER BY created_at ASC, id ASC
`

const LIST_LIVE_MILESTONE = `
SELECT ${COLUMNS} FROM issue
WHERE workspace_id = ? AND deleted_at IS NULL AND milestone_id = ?
ORDER BY created_at ASC, id ASC
`

const WRITE_META = `
UPDATE issue
SET title = ?, status = ?, issue_type = ?, start_date = ?, kind = ?, priority = ?, areas_json = ?,
    labels_json = ?, milestone = ?, milestone_id = ?, due_date = ?, project_id = ?, team_id = ?, parent_id = ?, sort_key = ?,
    no_deliverable_reason = ?, props_json = ?, rev = rev + 1, updated_at = ?
WHERE id = ? AND rev = ?
`

const WRITE_CONTENT = `
UPDATE issue SET md = ?, blocks_json = ?, content_rev = content_rev + 1, updated_at = ?
WHERE id = ? AND content_rev = ?
`

const ASSIGNEE_DELETE = "DELETE FROM issue_assignee WHERE issue_id = ?"
const ASSIGNEE_INSERT = `
INSERT INTO issue_assignee (issue_id, member_id, assigned_at) VALUES (?, ?, ?)
ON CONFLICT (issue_id, member_id) DO NOTHING
`
const ASSIGNEE_LIST = `
SELECT member_id FROM issue_assignee WHERE issue_id = ? ORDER BY rowid ASC
`

const TOUCH = "UPDATE issue SET rev = rev + 1, updated_at = ? WHERE id = ?"

const SET_DELETED = "UPDATE issue SET deleted_at = ?, rev = rev + 1, updated_at = ? WHERE id = ?"

const LINK_ADD = `
INSERT INTO document_link (issue_id, document_id, role, created_by, created_at)
VALUES (?, ?, ?, ?, ?) ON CONFLICT (issue_id, document_id, role) DO NOTHING
`

const LINK_REMOVE = "DELETE FROM document_link WHERE issue_id = ? AND document_id = ? AND role = ?"

const LINK_LIST = `
SELECT issue_id, document_id, role, created_by, created_at
FROM document_link WHERE issue_id = ? ORDER BY created_at ASC, document_id ASC, role ASC
`

const LINK_LIST_BY_DOCUMENT = `
SELECT issue_id, document_id, role, created_by, created_at
FROM document_link WHERE document_id = ? ORDER BY created_at ASC, issue_id ASC, role ASC
`

/**
 * Build the work-item repository.
 * @param prepare - statement cache accessor.
 * @returns the repository.
 */
export function createIssueStore(prepare: Prepare): IssueStore {
  return {
    insert: (record) => {
      prepare(INSERT).run(
        record.id,
        record.workspaceId,
        record.projectId ?? null,
        record.teamId ?? null,
        record.parentId ?? null,
        record.title,
        record.status,
        record.issueType,
        record.kind ?? null,
        record.priority ?? null,
        JSON.stringify(record.areas ?? []),
        JSON.stringify(record.labels ?? []),
        record.milestone ?? null,
        record.milestoneId ?? null,
        record.startDate ?? null,
        record.dueDate ?? null,
        record.sortKey,
        record.createdBy,
        serialize(record.props),
        record.md ?? null,
        record.blocks === undefined ? null : JSON.stringify(record.blocks),
        record.createdAt,
        record.createdAt,
      )
    },
    get: (id) => {
      const row = prepare(GET).get(id)
      return row === undefined ? undefined : issueRow(row)
    },
    list: (workspaceId, options) => {
      if (options?.includeDeleted === true) {
        const projectId = options.projectId
        const milestoneId = options.milestoneId
        return prepare(LIST).all(workspaceId)
          .map(row => issueRow(row))
          .filter(record => (projectId === undefined || record.projectId === projectId)
            && (milestoneId === undefined || record.milestoneId === milestoneId))
      }
      const rows = options?.projectId !== undefined && options.milestoneId !== undefined
        ? prepare(LIST_LIVE_PROJECT_MILESTONE).all(workspaceId, options.projectId, options.milestoneId)
        : options?.projectId !== undefined
          ? prepare(LIST_LIVE_PROJECT).all(workspaceId, options.projectId)
          : options?.milestoneId !== undefined
            ? prepare(LIST_LIVE_MILESTONE).all(workspaceId, options.milestoneId)
            : prepare(LIST_LIVE).all(workspaceId)
      return rows.map(row => issueRow(row))
    },
    update: (id, baseRev, patch, updatedAt) => {
      const current = requireIssue(prepare, id)
      if (current.rev !== baseRev) throw conflict(current, baseRev)
      const next = mergeIssue(current, patch)
      const changes = Number(prepare(WRITE_META).run(
        next.title,
        next.status,
        next.issueType,
        next.startDate ?? null,
        next.kind ?? null,
        next.priority ?? null,
        JSON.stringify(next.areas),
        JSON.stringify(next.labels),
        next.milestone ?? null,
        next.milestoneId ?? null,
        next.dueDate ?? null,
        next.projectId ?? null,
        next.teamId ?? null,
        next.parentId ?? null,
        next.sortKey,
        next.noDeliverableReason ?? null,
        serialize(next.props),
        updatedAt,
        id,
        baseRev,
      ).changes)
      if (changes === 0) throw conflict(requireIssue(prepare, id), baseRev)
      return requireIssue(prepare, id)
    },
    updateContent: (id, baseContentRev, content, updatedAt) => {
      const current = requireIssue(prepare, id)
      if (current.contentRev !== baseContentRev) {
        throw new StorageError(
          "storage/conflict",
          `issue ${id} is at contentRev ${String(current.contentRev)}, not ${String(baseContentRev)}`,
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
      if (changes === 0) throw conflict(requireIssue(prepare, id), baseContentRev)
      return requireIssue(prepare, id)
    },
    touch: (id, updatedAt) => {
      prepare(TOUCH).run(updatedAt, id)
      return requireIssue(prepare, id)
    },
    setAssignees: (issueId, memberIds, at) => {
      prepare(ASSIGNEE_DELETE).run(issueId)
      const insert = prepare(ASSIGNEE_INSERT)
      for (const memberId of memberIds) insert.run(issueId, memberId, at)
    },
    assignees: (issueId) => prepare(ASSIGNEE_LIST).all(issueId).map(row => str(row, "member_id")),
    setDeleted: (id, deletedAt, updatedAt) => {
      prepare(SET_DELETED).run(deletedAt, updatedAt, id)
    },
  }
}

/**
 * Build the document-link repository.
 * @param prepare - statement cache accessor.
 * @returns the repository.
 */
export function createDocumentLinkStore(prepare: Prepare): DocumentLinkStore {
  return {
    add: (link) => {
      prepare(LINK_ADD).run(link.issueId, link.documentId, link.role, link.createdBy, link.createdAt)
    },
    remove: (issueId, documentId, role) => Number(prepare(LINK_REMOVE).run(issueId, documentId, role).changes),
    list: (issueId) => prepare(LINK_LIST).all(issueId).map(row => ({
      issueId: str(row, "issue_id"),
      documentId: str(row, "document_id"),
      role: str(row, "role"),
      createdBy: str(row, "created_by"),
      createdAt: num(row, "created_at"),
    })),
    listByDocument: (documentId) => prepare(LINK_LIST_BY_DOCUMENT).all(documentId).map(row => ({
      issueId: str(row, "issue_id"),
      documentId: str(row, "document_id"),
      role: str(row, "role"),
      createdBy: str(row, "created_by"),
      createdAt: num(row, "created_at"),
    })),
  }
}

/**
 * Read one work item or fail.
 * @param prepare - statement cache accessor.
 * @param id - work-item id.
 * @returns the row.
 */
function requireIssue(prepare: Prepare, id: string): IssueRecord {
  const row = prepare(GET).get(id)
  if (row === undefined) throw new StorageError("storage/not-found", `no issue ${id}`)
  return issueRow(row)
}

/**
 * Merge a patch into the stored row.
 * @param current - stored row.
 * @param patch - requested changes.
 * @returns the row to write.
 */
function mergeIssue(current: IssueRecord, patch: IssuePatch): IssueRecord {
  return {
    ...current,
    ...(patch.title === undefined ? {} : { title: patch.title }),
    ...(patch.status === undefined ? {} : { status: patch.status }),
    ...(patch.issueType === undefined ? {} : { issueType: patch.issueType }),
    ...(patch.startDate === undefined ? {} : patch.startDate === null ? { startDate: undefined } : { startDate: patch.startDate }),
    ...(patch.kind === undefined ? {} : patch.kind === null ? { kind: undefined } : { kind: patch.kind }),
    ...(patch.priority === undefined ? {} : patch.priority === null ? { priority: undefined } : { priority: patch.priority }),
    ...(patch.areas === undefined ? {} : { areas: patch.areas }),
    ...(patch.labels === undefined ? {} : { labels: patch.labels }),
    ...(patch.milestone === undefined ? {} : patch.milestone === null ? { milestone: undefined } : { milestone: patch.milestone }),
    ...(patch.milestoneId === undefined ? {} : patch.milestoneId === null ? { milestoneId: undefined } : { milestoneId: patch.milestoneId }),
    ...(patch.dueDate === undefined ? {} : patch.dueDate === null ? { dueDate: undefined } : { dueDate: patch.dueDate }),
    ...(patch.projectId === undefined ? {} : patch.projectId === null ? { projectId: undefined } : { projectId: patch.projectId }),
    ...(patch.teamId === undefined ? {} : patch.teamId === null ? { teamId: undefined } : { teamId: patch.teamId }),
    ...(patch.parentId === undefined ? {} : patch.parentId === null ? { parentId: undefined } : { parentId: patch.parentId }),
    ...(patch.sortKey === undefined ? {} : { sortKey: patch.sortKey }),
    ...(patch.noDeliverableReason === undefined
      ? {}
      : patch.noDeliverableReason === null
        ? { noDeliverableReason: undefined }
        : { noDeliverableReason: patch.noDeliverableReason }),
    ...(patch.props === undefined ? {} : { props: patch.props }),
  }
}

/**
 * Build the conflict failure for one row.
 * @param current - stored row.
 * @param baseRev - revision the caller claimed.
 * @returns the failure.
 */
function conflict(current: IssueRecord, baseRev: number): StorageError {
  return new StorageError(
    "storage/conflict",
    `issue ${current.id} is at rev ${String(current.rev)}, not ${String(baseRev)}`,
    { cause: { id: current.id, rev: current.rev, baseRev } },
  )
}

/**
 * Map a raw row.
 * @param row - driver row.
 * @returns typed work item.
 */
function issueRow(row: Record<string, unknown>): IssueRecord {
  const projectId = optionalStr(row, "project_id")
  const teamId = optionalStr(row, "team_id")
  const parentId = optionalStr(row, "parent_id")
  const kind = optionalStr(row, "kind")
  const priority = optionalStr(row, "priority")
  const milestone = optionalStr(row, "milestone")
  const milestoneId = optionalStr(row, "milestone_id")
  const startDate = optionalStr(row, "start_date")
  const dueDate = optionalStr(row, "due_date")
  const noDeliverableReason = optionalStr(row, "no_deliverable_reason")
  const props = optionalStr(row, "props_json")
  const md = optionalStr(row, "md")
  const blocks = optionalStr(row, "blocks_json")
  const deletedAt = optionalNum(row, "deleted_at")
  return {
    id: str(row, "id"),
    workspaceId: str(row, "workspace_id"),
    title: str(row, "title"),
    status: str(row, "status"),
    issueType: str(row, "issue_type"),
    areas: parseList(row, "areas_json"),
    labels: parseList(row, "labels_json"),
    sortKey: str(row, "sort_key"),
    createdBy: str(row, "created_by"),
    rev: num(row, "rev"),
    contentRev: num(row, "content_rev"),
    createdAt: num(row, "created_at"),
    updatedAt: num(row, "updated_at"),
    ...(projectId === undefined ? {} : { projectId }),
    ...(teamId === undefined ? {} : { teamId }),
    ...(parentId === undefined ? {} : { parentId }),
    ...(kind === undefined ? {} : { kind }),
    ...(priority === undefined ? {} : { priority }),
    ...(milestone === undefined ? {} : { milestone }),
    ...(milestoneId === undefined ? {} : { milestoneId }),
    ...(startDate === undefined ? {} : { startDate }),
    ...(dueDate === undefined ? {} : { dueDate }),
    ...(noDeliverableReason === undefined ? {} : { noDeliverableReason }),
    ...(props === undefined ? {} : { props: JSON.parse(props) }),
    ...(md === undefined ? {} : { md }),
    ...(blocks === undefined ? {} : { blocks: JSON.parse(blocks) }),
    ...(deletedAt === undefined ? {} : { deletedAt }),
  }
}

/**
 * Parse a JSON array column.
 * @param row - driver row.
 * @param key - column name.
 * @returns the string list.
 */
function parseList(row: Record<string, unknown>, key: string): readonly string[] {
  const raw = optionalStr(row, key)
  if (raw === undefined) return []
  const parsed: unknown = JSON.parse(raw)
  return Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === "string") : []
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
export type { DocumentLinkRecord, IssueInsert, IssuePatch }
