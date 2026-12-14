/**
 * Comment, watch and notification repositories over Matter's SQLite schema.
 *
 * The notification index is the interesting part: `(member_id, kind, source_id)`
 * unique means a retried comment handler inserts nothing the second time, and
 * `markRead` filters by `member_id` so one member's read state can never touch
 * another's rows.
 *
 * @module @matter/storage-sqlite/interaction
 */

import type { StatementSync } from "node:sqlite"
import type {
  CommentInsert,
  CommentRecord,
  CommentStore,
  NotificationInsert,
  NotificationRecord,
  NotificationStore,
  WatchRecord,
  WatchStore,
} from "@matter/storage"
import { StorageError } from "@matter/storage"

/** Access to the statement cache owned by the connection. */
export type Prepare = (sql: string) => StatementSync

const COMMENT_COLUMNS = `
  id, workspace_id, entity_kind, entity_id, block_id, parent_id, author_id, md, blocks_json,
  created_at, updated_at, deleted_at
`

const COMMENT_INSERT = `
INSERT INTO comment
  (id, workspace_id, entity_kind, entity_id, block_id, parent_id, author_id, md, blocks_json, created_at, updated_at, deleted_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
`

const COMMENT_GET = `SELECT ${COMMENT_COLUMNS} FROM comment WHERE id = ?`
const COMMENT_LIST = `
SELECT ${COMMENT_COLUMNS} FROM comment
WHERE entity_kind = ? AND entity_id = ? AND deleted_at IS NULL
ORDER BY created_at ASC, id ASC
`
const COMMENT_DELETE = "UPDATE comment SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL"

/**
 * Map a raw comment row.
 * @param row - raw row.
 * @returns the record.
 */
function commentRow(row: Record<string, unknown>): CommentRecord {
  return {
    id: String(row["id"]),
    workspaceId: String(row["workspace_id"]),
    entityKind: String(row["entity_kind"]),
    entityId: String(row["entity_id"]),
    blockId: typeof row["block_id"] === "string" ? row["block_id"] : undefined,
    parentId: typeof row["parent_id"] === "string" ? row["parent_id"] : undefined,
    authorId: String(row["author_id"]),
    md: String(row["md"]),
    blocksJson: String(row["blocks_json"]),
    createdAt: Number(row["created_at"]),
    updatedAt: Number(row["updated_at"]),
    deletedAt: typeof row["deleted_at"] === "number" ? row["deleted_at"] : undefined,
  }
}

/**
 * Build the comment repository.
 * @param prepare - statement cache accessor.
 * @returns the repository.
 */
export function createCommentStore(prepare: Prepare): CommentStore {
  return {
    insert: (record: CommentInsert) => {
      prepare(COMMENT_INSERT).run(
        record.id,
        record.workspaceId,
        record.entityKind,
        record.entityId,
        record.blockId ?? null,
        record.parentId ?? null,
        record.authorId,
        record.md,
        record.blocksJson,
        record.createdAt,
        record.createdAt,
      )
    },
    get: (id) => {
      const row = prepare(COMMENT_GET).get(id)
      return row === undefined ? undefined : commentRow(row as Record<string, unknown>)
    },
    list: (entityKind, entityId) => prepare(COMMENT_LIST).all(entityKind, entityId)
      .map((row) => commentRow(row as Record<string, unknown>)),
    softDelete: (id, at) => {
      const changes = Number(prepare(COMMENT_DELETE).run(at, at, id).changes)
      if (changes === 0) throw new StorageError("storage/not-found", `no live comment ${id}`)
    },
  }
}

const WATCH_INSERT = `
INSERT INTO watch (workspace_id, entity_kind, entity_id, member_id, created_at)
VALUES (?, ?, ?, ?, ?)
ON CONFLICT (workspace_id, entity_kind, entity_id, member_id) DO NOTHING
`
const WATCH_REMOVE = "DELETE FROM watch WHERE workspace_id = ? AND entity_kind = ? AND entity_id = ? AND member_id = ?"
const WATCH_LIST_ENTITY = `
SELECT workspace_id, entity_kind, entity_id, member_id, created_at FROM watch
WHERE workspace_id = ? AND entity_kind = ? AND entity_id = ?
ORDER BY created_at ASC, member_id ASC
`
const WATCH_LIST_MEMBER = `
SELECT workspace_id, entity_kind, entity_id, member_id, created_at FROM watch
WHERE workspace_id = ? AND member_id = ?
ORDER BY created_at ASC
`

/**
 * Map a raw watch row.
 * @param row - raw row.
 * @returns the record.
 */
function watchRow(row: Record<string, unknown>): WatchRecord {
  return {
    workspaceId: String(row["workspace_id"]),
    entityKind: String(row["entity_kind"]),
    entityId: String(row["entity_id"]),
    memberId: String(row["member_id"]),
    createdAt: Number(row["created_at"]),
  }
}

/**
 * Build the watch repository.
 * @param prepare - statement cache accessor.
 * @returns the repository.
 */
export function createWatchStore(prepare: Prepare): WatchStore {
  return {
    add: (record: WatchRecord) => {
      prepare(WATCH_INSERT).run(record.workspaceId, record.entityKind, record.entityId, record.memberId, record.createdAt)
    },
    remove: (workspaceId, entityKind, entityId, memberId) =>
      Number(prepare(WATCH_REMOVE).run(workspaceId, entityKind, entityId, memberId).changes) > 0,
    listWatchers: (workspaceId, entityKind, entityId) =>
      prepare(WATCH_LIST_ENTITY).all(workspaceId, entityKind, entityId)
        .map((row) => watchRow(row as Record<string, unknown>)),
    listForMember: (workspaceId, memberId) =>
      prepare(WATCH_LIST_MEMBER).all(workspaceId, memberId)
        .map((row) => watchRow(row as Record<string, unknown>)),
  }
}

const NOTIFICATION_COLUMNS = `
  id, workspace_id, member_id, kind, entity_kind, entity_id, source_id, actor_id, payload_json, read_at, created_at
`

const NOTIFICATION_INSERT = `
INSERT INTO notification
  (id, workspace_id, member_id, kind, entity_kind, entity_id, source_id, actor_id, payload_json, read_at, created_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)
ON CONFLICT (member_id, kind, source_id) DO NOTHING
`
const NOTIFICATION_LIST = `
SELECT ${NOTIFICATION_COLUMNS} FROM notification
WHERE member_id = ?
ORDER BY created_at DESC, id DESC
LIMIT ?
`
const NOTIFICATION_LIST_UNREAD = `
SELECT ${NOTIFICATION_COLUMNS} FROM notification
WHERE member_id = ? AND read_at IS NULL
ORDER BY created_at DESC, id DESC
LIMIT ?
`
const NOTIFICATION_READ_ALL = "UPDATE notification SET read_at = ? WHERE member_id = ? AND read_at IS NULL"
const NOTIFICATION_READ_ONE = "UPDATE notification SET read_at = ? WHERE member_id = ? AND id = ? AND read_at IS NULL"
const NOTIFICATION_UNREAD_COUNT = "SELECT COUNT(*) AS n FROM notification WHERE member_id = ? AND read_at IS NULL"

/**
 * Map a raw notification row.
 * @param row - raw row.
 * @returns the record.
 */
function notificationRow(row: Record<string, unknown>): NotificationRecord {
  return {
    id: String(row["id"]),
    workspaceId: String(row["workspace_id"]),
    memberId: String(row["member_id"]),
    kind: String(row["kind"]),
    entityKind: String(row["entity_kind"]),
    entityId: String(row["entity_id"]),
    sourceId: String(row["source_id"]),
    actorId: String(row["actor_id"]),
    payload: typeof row["payload_json"] === "string"
      ? (JSON.parse(row["payload_json"]) as Readonly<Record<string, unknown>>)
      : undefined,
    readAt: typeof row["read_at"] === "number" ? row["read_at"] : undefined,
    createdAt: Number(row["created_at"]),
  }
}

/**
 * Build the notification repository.
 * @param prepare - statement cache accessor.
 * @returns the repository.
 */
export function createNotificationStore(prepare: Prepare): NotificationStore {
  return {
    insert: (record: NotificationInsert) => {
      const changes = Number(prepare(NOTIFICATION_INSERT).run(
        record.id,
        record.workspaceId,
        record.memberId,
        record.kind,
        record.entityKind,
        record.entityId,
        record.sourceId,
        record.actorId,
        record.payload === undefined ? null : JSON.stringify(record.payload),
        record.createdAt,
      ).changes)
      return changes > 0
    },
    list: (memberId, options) => {
      const limit = options?.limit ?? 100
      const rows = options?.unreadOnly === true
        ? prepare(NOTIFICATION_LIST_UNREAD).all(memberId, limit)
        : prepare(NOTIFICATION_LIST).all(memberId, limit)
      return rows.map((row) => notificationRow(row as Record<string, unknown>))
    },
    markRead: (memberId, at, ids) => {
      if (ids === undefined) return Number(prepare(NOTIFICATION_READ_ALL).run(at, memberId).changes)
      let changed = 0
      for (const id of ids) changed += Number(prepare(NOTIFICATION_READ_ONE).run(at, memberId, id).changes)
      return changed
    },
    unreadCount: (memberId) => Number((prepare(NOTIFICATION_UNREAD_COUNT).get(memberId) as { n: number } | undefined)?.n ?? 0),
  }
}
