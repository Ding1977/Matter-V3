/**
 * Document repository over Matter's SQLite schema.
 *
 * Metadata writes are guarded by `rev`; content writes by `contentRev`, so a
 * title edit and a body edit never block each other. Repository-mapped
 * documents keep `blocks_json` null: their Markdown file stays the truth.
 *
 * @module @matter/storage-sqlite/documents
 */

import type { StatementSync } from "node:sqlite"
import {
  StorageError,
  type DocumentInsert,
  type DocumentMetaPatch,
  type DocumentRecord,
  type DocumentStore,
} from "@matter/storage"

/** Access to the statement cache owned by the connection. */
type Prepare = (sql: string) => StatementSync

const COLUMNS = `
  id, workspace_id, project_id, team_id, parent_id, kind, source, repo_id, repo_path, repo_ref,
  doc_tier, lifecycle, content_hash, repo_modified_at, path, sort_key, title, status, labels_json, visibility, created_by,
  rev, content_rev, props_json, md, blocks_json, deleted_at, created_at, updated_at
`

const INSERT = `
INSERT INTO document (
  id, workspace_id, project_id, team_id, parent_id, kind, source, repo_id, repo_path, repo_ref,
  doc_tier, lifecycle, content_hash, repo_modified_at, path, sort_key, title, status, labels_json, visibility, created_by,
  rev, content_rev, props_json, md, blocks_json, created_at, updated_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, ?, ?, ?, ?, ?)
`

const GET = `SELECT ${COLUMNS} FROM document WHERE id = ?`

const LIST = `SELECT ${COLUMNS} FROM document WHERE workspace_id = ? ORDER BY path ASC, sort_key ASC`

const LIST_LIVE = `
SELECT ${COLUMNS} FROM document
WHERE workspace_id = ? AND deleted_at IS NULL
ORDER BY path ASC, sort_key ASC
`

const WRITE_META = `
UPDATE document
SET title = ?, status = ?, labels_json = ?, visibility = ?, path = ?, sort_key = ?, project_id = ?, team_id = ?,
    props_json = ?, content_hash = ?, repo_modified_at = ?, repo_ref = ?, repo_path = ?, doc_tier = ?, lifecycle = ?,
    rev = rev + 1, updated_at = ?
WHERE id = ? AND rev = ?
`

const LIST_BY_REPO = `
SELECT ${COLUMNS} FROM document
WHERE workspace_id = ? AND repo_id = ? AND deleted_at IS NULL
ORDER BY repo_path ASC
`

const FIND_BY_REPO_PATH = `
SELECT ${COLUMNS} FROM document
WHERE workspace_id = ? AND repo_id = ? AND repo_path = ? AND deleted_at IS NULL
`

const WRITE_CONTENT = `
UPDATE document SET md = ?, blocks_json = ?, content_rev = content_rev + 1, updated_at = ?
WHERE id = ? AND content_rev = ?
`

const SOFT_DELETE = `UPDATE document SET deleted_at = ?, updated_at = ? WHERE id = ?`

const PATH_WRITE = `UPDATE document SET path = ? WHERE id = ?`

/**
 * Build the document repository.
 * @param prepare - statement cache accessor.
 * @returns the repository.
 */
export function createDocumentStore(prepare: Prepare): DocumentStore {
  return {
    insert: (record) => {
      prepare(INSERT).run(
        record.id,
        record.workspaceId,
        record.projectId ?? null,
        record.teamId ?? null,
        null,
        record.kind,
        record.source,
        record.repoId ?? null,
        record.repoPath ?? null,
        record.repoRef ?? null,
        record.docTier ?? null,
        record.lifecycle ?? null,
        record.contentHash ?? null,
        record.repoModifiedAt ?? null,
        record.path,
        record.sortKey,
        record.title,
        record.status ?? null,
        JSON.stringify(record.labels ?? []),
        record.visibility,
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
      return row === undefined ? undefined : documentRow(row)
    },
    listByRepo: (workspaceId, repoId) => prepare(LIST_BY_REPO)
      .all(workspaceId, repoId)
      .map(row => documentRow(row)),
    findByRepoPath: (workspaceId, repoId, repoPath) => {
      const row = prepare(FIND_BY_REPO_PATH).get(workspaceId, repoId, repoPath)
      return row === undefined ? undefined : documentRow(row)
    },
    list: (workspaceId, options) => {
      const rows = options?.includeDeleted === true
        ? prepare(LIST).all(workspaceId)
        : prepare(LIST_LIVE).all(workspaceId)
      return rows.map(row => documentRow(row))
    },
    updateMeta: (id, baseRev, patch, updatedAt) => {
      const current = requireDocument(prepare, id)
      if (current.rev !== baseRev) throw conflict(current, baseRev)
      const next = mergeMeta(current, patch)
      const changes = Number(prepare(WRITE_META).run(
        next.title,
        next.status ?? null,
        JSON.stringify(next.labels),
        next.visibility,
        next.path,
        next.sortKey,
        next.projectId ?? null,
        next.teamId ?? null,
        serialize(next.props),
        next.contentHash ?? null,
        next.repoModifiedAt ?? null,
        next.repoRef ?? null,
        next.repoPath ?? null,
        next.docTier ?? null,
        next.lifecycle ?? null,
        updatedAt,
        id,
        baseRev,
      ).changes)
      if (changes === 0) throw conflict(requireDocument(prepare, id), baseRev)
      return requireDocument(prepare, id)
    },
    updateContent: (id, baseContentRev, content, updatedAt) => {
      const current = requireDocument(prepare, id)
      if (current.contentRev !== baseContentRev) {
        throw new StorageError(
          "storage/conflict",
          `document ${id} is at contentRev ${String(current.contentRev)}, not ${String(baseContentRev)}`,
          { cause: { id, contentRev: current.contentRev, baseContentRev } },
        )
      }
      if (current.source === "repo" && content.blocks !== undefined) {
        throw new StorageError("storage/invalid-request", `document ${id} is repository-owned and carries no blocks`)
      }
      const changes = Number(prepare(WRITE_CONTENT).run(
        content.md,
        content.blocks === undefined ? null : JSON.stringify(content.blocks),
        updatedAt,
        id,
        baseContentRev,
      ).changes)
      if (changes === 0) throw conflict(requireDocument(prepare, id), baseContentRev)
      return requireDocument(prepare, id)
    },
    softDelete: (id, deletedAt) => {
      prepare(SOFT_DELETE).run(deletedAt, deletedAt, id)
    },
    writePaths: (updates) => {
      const statement = prepare(PATH_WRITE)
      for (const update of updates) statement.run(update.path, update.id)
    },
  }
}

/**
 * Read one node or fail.
 * @param prepare - statement cache accessor.
 * @param id - document id.
 * @returns the node.
 */
function requireDocument(prepare: Prepare, id: string): DocumentRecord {
  const row = prepare(GET).get(id)
  if (row === undefined) throw new StorageError("storage/not-found", `no document ${id}`)
  return documentRow(row)
}

/**
 * Merge a metadata patch into the stored node.
 * @param current - stored node.
 * @param patch - requested changes.
 * @returns the node to write.
 */
function mergeMeta(current: DocumentRecord, patch: DocumentMetaPatch): DocumentRecord {
  return {
    ...current,
    ...(patch.title === undefined ? {} : { title: patch.title }),
    ...(patch.status === undefined ? {} : patch.status === null ? { status: undefined } : { status: patch.status }),
    ...(patch.labels === undefined ? {} : { labels: patch.labels }),
    ...(patch.visibility === undefined ? {} : { visibility: patch.visibility }),
    ...(patch.path === undefined ? {} : { path: patch.path }),
    ...(patch.sortKey === undefined ? {} : { sortKey: patch.sortKey }),
    ...(patch.projectId === undefined ? {} : patch.projectId === null ? { projectId: undefined } : { projectId: patch.projectId }),
    ...(patch.teamId === undefined ? {} : patch.teamId === null ? { teamId: undefined } : { teamId: patch.teamId }),
    ...(patch.props === undefined ? {} : { props: patch.props }),
    ...(patch.contentHash === undefined ? {} : { contentHash: patch.contentHash }),
    ...(patch.repoModifiedAt === undefined ? {} : patch.repoModifiedAt === null ? { repoModifiedAt: undefined } : { repoModifiedAt: patch.repoModifiedAt }),
    ...(patch.repoRef === undefined ? {} : { repoRef: patch.repoRef }),
    ...(patch.repoPath === undefined ? {} : { repoPath: patch.repoPath }),
    ...(patch.docTier === undefined ? {} : patch.docTier === null ? { docTier: undefined } : { docTier: patch.docTier }),
    ...(patch.lifecycle === undefined ? {} : patch.lifecycle === null ? { lifecycle: undefined } : { lifecycle: patch.lifecycle }),
  }
}

/**
 * Build the conflict failure for one node.
 * @param current - stored node.
 * @param baseRev - revision the caller claimed.
 * @returns the failure.
 */
function conflict(current: DocumentRecord, baseRev: number): StorageError {
  return new StorageError(
    "storage/conflict",
    `document ${current.id} is at rev ${String(current.rev)}, not ${String(baseRev)}`,
    { cause: { id: current.id, rev: current.rev, baseRev } },
  )
}

/**
 * Map a raw row.
 * @param row - driver row.
 * @returns typed document record.
 */
function documentRow(row: Record<string, unknown>): DocumentRecord {
  const projectId = optionalStr(row, "project_id")
  const teamId = optionalStr(row, "team_id")
  const repoId = optionalStr(row, "repo_id")
  const repoPath = optionalStr(row, "repo_path")
  const repoRef = optionalStr(row, "repo_ref")
  const docTier = optionalStr(row, "doc_tier")
  const lifecycle = optionalStr(row, "lifecycle")
  const contentHash = optionalStr(row, "content_hash")
  const repoModifiedAt = optionalNum(row, "repo_modified_at")
  const status = optionalStr(row, "status")
  const props = optionalStr(row, "props_json")
  const md = optionalStr(row, "md")
  const blocks = optionalStr(row, "blocks_json")
  const deletedAt = optionalNum(row, "deleted_at")
  return {
    id: str(row, "id"),
    workspaceId: str(row, "workspace_id"),
    kind: str(row, "kind"),
    source: str(row, "source"),
    path: str(row, "path"),
    sortKey: str(row, "sort_key"),
    title: str(row, "title"),
    labels: parseList(row, "labels_json"),
    visibility: str(row, "visibility"),
    createdBy: str(row, "created_by"),
    rev: num(row, "rev"),
    contentRev: num(row, "content_rev"),
    createdAt: num(row, "created_at"),
    updatedAt: num(row, "updated_at"),
    ...(projectId === undefined ? {} : { projectId }),
    ...(teamId === undefined ? {} : { teamId }),

    ...(repoId === undefined ? {} : { repoId }),
    ...(repoPath === undefined ? {} : { repoPath }),
    ...(repoRef === undefined ? {} : { repoRef }),
    ...(docTier === undefined ? {} : { docTier }),
    ...(lifecycle === undefined ? {} : { lifecycle }),
    ...(contentHash === undefined ? {} : { contentHash }),
    ...(repoModifiedAt === undefined ? {} : { repoModifiedAt }),
    ...(status === undefined ? {} : { status }),
    ...(props === undefined ? {} : { props: JSON.parse(props) }),
    ...(md === undefined ? {} : { md }),
    ...(blocks === undefined ? {} : { blocks: JSON.parse(blocks) }),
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
 * Parse a JSON string-list column.
 * @param row - driver row.
 * @param key - column name.
 * @returns strings, or an empty list for SQL NULL.
 */
function parseList(row: Record<string, unknown>, key: string): readonly string[] {
  const raw = optionalStr(row, key)
  if (raw === undefined) return []
  const parsed: unknown = JSON.parse(raw)
  return Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === "string") : []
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
export type { DocumentInsert, DocumentMetaPatch }
