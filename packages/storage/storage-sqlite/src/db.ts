/**
 * Node SQLite implementation of the Matter storage ports.
 *
 * The connection is driven synchronously (`node:sqlite` `DatabaseSync`), which
 * is what makes nested transactions safe: one statement at a time, no event-loop
 * yield between them. A transaction callback that returns a promise is rejected
 * before it can interleave another request's writes into the same transaction.
 *
 * Driver failures keep their `node:sqlite` identity; only contract violations
 * become {@link StorageError}. Business domains translate either into their own
 * `RemoteError` codes.
 *
 * @module @matter/storage-sqlite/db
 */

import { mkdirSync, statSync } from "node:fs"
import { dirname } from "node:path"
import { DatabaseSync } from "node:sqlite"
import type { StatementSync } from "node:sqlite"
import {
  assertSynchronous,
  StorageError,
  type ActivityInput,
  type ActivityRow,
  type ActivityStore,
  type BackupResult,
  type CommitListener,
  type IdempotencyStore,
  type MatterDb,
  type MatterTransaction,
  type OutboxInput,
  type OutboxRow,
  type OutboxStore,
  type SearchDocument,
  type SearchHit,
  type SearchStore,
  type SequenceStore,
} from "@matter/storage"
import { createDocumentStore } from "./documents.ts"
import { createEntityRelationStore } from "./relations.ts"
import { createEntityEdgeStore } from "./edges.ts"
import {
  createExternalIdentityStore,
  createSessionStore,
  createUserStore,
  createWorkspaceStore,
} from "./identity.ts"
import { createDocumentLinkStore, createIssueStore } from "./issues.ts"
import { createIssuePropertyStore } from "./issue-properties.ts"
import { createLabelStore } from "./labels.ts"
import { createProjectStore } from "./projects.ts"
import { createProjectMemberStore } from "./project-members.ts"
import { createProjectMilestoneStore } from "./project-milestones.ts"
import { createProjectUpdateStore } from "./project-updates.ts"
import { createSavedViewStore } from "./saved-views.ts"
import { createTeamMemberStore, createTeamStore } from "./teams.ts"
import { createResourceGrantStore } from "./grants.ts"
import { createAgentRegistrationCodeStore } from "./registration-codes.ts"
import { createSessionLinkStore } from "./session-links.ts"
import { createExternalLinkStore } from "./external-links.ts"
import { createCommentStore, createNotificationStore, createWatchStore } from "./interaction.ts"
import {
  createChannelCursorStore,
  createChannelHandoffStore,
  createChannelMessageStore,
  createChannelParticipantStore,
  createChannelStore,
  createChannelApprovalStore,
  createChannelUsageStore,
  createChannelWorkerStore,
  createChannelWebhookStore,
} from "./channel.ts"
import { createTimelineStore } from "./timeline.ts"
import { MATTER_APPLICATION_ID, MATTER_SCHEMA_VERSION, MIGRATIONS } from "./schema.ts"

/** One raw row as the driver returns it. */
type Row = Record<string, unknown>

/** Options for {@link openMatterDb}. */
export interface MatterDbOptions {
  /** Database file; parent directories are created. */
  readonly file: string
  /** Workspace every write belongs to until multi-workspace lands. */
  readonly workspaceId: string
  /** Clock used for idempotency expiry and backup timestamps. */
  readonly now?: () => number
  /** Lock wait before a statement fails, in milliseconds. */
  readonly busyTimeoutMs?: number
  /** Where the pre-migration safety copy goes; defaults beside the database. */
  readonly backupDir?: string
}

const SEQUENCE_NEXT = `
INSERT INTO id_sequence (workspace_id, entity_kind, next_val)
VALUES (?, ?, 1)
ON CONFLICT (workspace_id, entity_kind)
DO UPDATE SET next_val = next_val + 1
RETURNING next_val
`

const IDEMPOTENCY_GET = `
SELECT result_json, expires_at FROM idempotency_key WHERE scope = ? AND request_id = ?
`

const IDEMPOTENCY_PUT = `
INSERT INTO idempotency_key (scope, request_id, result_json, created_at, expires_at)
VALUES (?, ?, ?, ?, ?)
ON CONFLICT (scope, request_id) DO UPDATE SET
  result_json = excluded.result_json,
  created_at = excluded.created_at,
  expires_at = excluded.expires_at
`

const IDEMPOTENCY_PRUNE = "DELETE FROM idempotency_key WHERE expires_at <= ?"

const ACTIVITY_APPEND = `
INSERT INTO activity (workspace_id, entity_kind, entity_id, event, actor_id, at, payload_json, uid)
VALUES (?, ?, ?, ?, ?, ?, ?, ?)
RETURNING seq
`

const ACTIVITY_LIST_WORKSPACE = `
SELECT seq, entity_kind, entity_id, event, actor_id, at, payload_json, uid
FROM activity
WHERE workspace_id = ? AND seq > ?
ORDER BY seq ASC
LIMIT ?
`

const ACTIVITY_FIND_BY_UID = `
SELECT seq, entity_kind, entity_id, event, actor_id, at, payload_json, uid
FROM activity
WHERE workspace_id = ? AND uid = ?
`

const ACTIVITY_LIST = `
SELECT seq, entity_kind, entity_id, event, actor_id, at, payload_json, uid
FROM activity
WHERE entity_kind = ? AND entity_id = ?
ORDER BY seq ASC
LIMIT ?
`

const ACTIVITY_LIST_NEWEST = `
SELECT seq, entity_kind, entity_id, event, actor_id, at, payload_json, uid
FROM activity
WHERE entity_kind = ? AND entity_id = ? AND seq < ?
ORDER BY seq DESC
LIMIT ?
`

const ACTIVITY_LATEST_AT = `
SELECT MAX(at) AS at
FROM activity
WHERE entity_kind = ? AND entity_id = ?
`

const OUTBOX_APPEND = `
INSERT INTO outbox (workspace_id, type, entity_kind, entity_id, rev, actor_id, at, payload_json, ids_json)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
RETURNING seq
`

const OUTBOX_SINCE = `
SELECT seq, type, entity_kind, entity_id, rev, actor_id, at, payload_json, ids_json
FROM outbox
WHERE seq > ?
ORDER BY seq ASC
LIMIT ?
`

const OUTBOX_HEAD = "SELECT COALESCE(MAX(seq), 0) AS head FROM outbox"

const OUTBOX_MIN_SEQ = "SELECT COALESCE(MIN(seq), 0) AS min FROM outbox"

const OUTBOX_PRUNE = "DELETE FROM outbox WHERE at < ?"

const FTS_DELETE = "DELETE FROM matter_fts WHERE entity_kind = ? AND entity_id = ?"
const FTS_INSERT = "INSERT INTO matter_fts (entity_kind, entity_id, title, body) VALUES (?, ?, ?, ?)"

const FTS_MATCH_ALL = `
SELECT entity_kind, entity_id, title, snippet(matter_fts, 3, '', '', '…', 10) AS excerpt
FROM matter_fts
WHERE matter_fts MATCH ?
ORDER BY rank
LIMIT ?
`

const FTS_MATCH_KIND = `
SELECT entity_kind, entity_id, title, snippet(matter_fts, 3, '', '', '…', 10) AS excerpt
FROM matter_fts
WHERE matter_fts MATCH ? AND entity_kind = ?
ORDER BY rank
LIMIT ?
`

const FTS_LIKE_ALL = `
SELECT entity_kind, entity_id, title, substr(body, 1, 120) AS excerpt
FROM matter_fts
WHERE title LIKE ? ESCAPE '\\' OR body LIKE ? ESCAPE '\\'
LIMIT ?
`

const FTS_LIKE_KIND = `
SELECT entity_kind, entity_id, title, substr(body, 1, 120) AS excerpt
FROM matter_fts
WHERE (title LIKE ? ESCAPE '\\' OR body LIKE ? ESCAPE '\\') AND entity_kind = ?
LIMIT ?
`

/**
 * Open (or create) a Matter database and bring it to the current layout.
 *
 * A file owned by another application is refused with `storage/foreign-database`
 * rather than reused; a file written by a newer build is refused with
 * `storage/version-mismatch`. Upgrading an existing Matter database writes a
 * safety copy before the first migration runs.
 * @param options - file, workspace, clock, and lock-wait settings.
 * @returns the database handle.
 */
export function openMatterDb(options: MatterDbOptions): MatterDb {
  mkdirSync(dirname(options.file), { recursive: true })
  const db = new DatabaseSync(options.file)
  db.exec("PRAGMA journal_mode = WAL")
  db.exec("PRAGMA foreign_keys = ON")
  db.exec("PRAGMA synchronous = NORMAL")
  db.exec(`PRAGMA busy_timeout = ${String(options.busyTimeoutMs ?? 5_000)}`)
  claimOwnership(db, options.file)
  migrate(db, options)

  const statements = new Map<string, StatementSync>()
  const prepare = (sql: string): StatementSync => {
    const cached = statements.get(sql)
    if (cached !== undefined) return cached
    const created = db.prepare(sql)
    statements.set(sql, created)
    return created
  }

  const now = options.now ?? (() => Date.now())
  const workspaceId = options.workspaceId
  const listeners = new Set<CommitListener>()
  let depth = 0
  let closed = false
  let pendingOutbox: number[] = []

  const ensureOpen = (): void => {
    if (closed) throw new StorageError("storage/closed", "the database handle is closed")
  }

  const run = <T>(fn: (tx: MatterTransaction) => T, begin: string): T => {
    ensureOpen()
    const top = depth === 0
    const savepoint = `matter_sp_${String(depth)}`
    const outboxFloor = pendingOutbox.length
    db.exec(top ? begin : `SAVEPOINT ${savepoint}`)
    depth += 1
    let result: T
    try {
      result = assertSynchronous(fn(transaction))
    } catch (error) {
      depth -= 1
      if (top) {
        db.exec("ROLLBACK")
        pendingOutbox = []
      } else {
        db.exec(`ROLLBACK TO ${savepoint}`)
        db.exec(`RELEASE ${savepoint}`)
        pendingOutbox = pendingOutbox.slice(0, outboxFloor)
      }
      throw error
    }
    depth -= 1
    if (top) {
      db.exec("COMMIT")
      const seqs = pendingOutbox
      pendingOutbox = []
      for (const listener of listeners) listener(seqs)
    } else {
      db.exec(`RELEASE ${savepoint}`)
    }
    return result
  }

  const sequences: SequenceStore = {
    next: (entityKind) => {
      ensureOpen()
      const row = prepare(SEQUENCE_NEXT).get(workspaceId, entityKind)
      return num(row, "next_val")
    },
  }

  const idempotency: IdempotencyStore = {
    get: (scope, requestId) => {
      ensureOpen()
      const row = prepare(IDEMPOTENCY_GET).get(scope, requestId)
      if (row === undefined) return undefined
      if (num(row, "expires_at") <= now()) return undefined
      return str(row, "result_json")
    },
    put: (scope, requestId, resultJson, at) => {
      ensureOpen()
      const ttl = IDEMPOTENCY_TTL_MS
      prepare(IDEMPOTENCY_PUT).run(scope, requestId, resultJson, at, at + ttl)
    },
    prune: (at) => {
      ensureOpen()
      return Number(prepare(IDEMPOTENCY_PRUNE).run(at).changes)
    },
  }

  const activity: ActivityStore = {
    append: (input) => {
      ensureOpen()
      const seq = num(
        prepare(ACTIVITY_APPEND).get(
          workspaceId,
          input.entityKind,
          input.entityId,
          input.event,
          input.actorId,
          input.at,
          serialize(input.payload),
          input.uid,
        ),
        "seq",
      )
      return { ...input, seq }
    },
    findByUid: (uid) => {
      ensureOpen()
      const row = prepare(ACTIVITY_FIND_BY_UID).get(workspaceId, uid)
      return row === undefined ? undefined : activityRow(row)
    },
    list: (entityKind, entityId, limit = 100) => {
      ensureOpen()
      return prepare(ACTIVITY_LIST)
        .all(entityKind, entityId, limit)
        .map(row => activityRow(row))
    },
    listNewest: (entityKind, entityId, options) => {
      ensureOpen()
      return prepare(ACTIVITY_LIST_NEWEST)
        .all(entityKind, entityId, options?.beforeSeq ?? Number.MAX_SAFE_INTEGER, options?.limit ?? 100)
        .map(row => activityRow(row))
    },
    latestAt: (entityKind, entityId) => {
      ensureOpen()
      const row = prepare(ACTIVITY_LATEST_AT).get(entityKind, entityId)
      return row === undefined ? undefined : optionalNum(row, "at")
    },
    listWorkspace: (workspace, options) => {
      ensureOpen()
      const since = options?.since ?? 0
      const limit = options?.limit ?? 100
      return prepare(ACTIVITY_LIST_WORKSPACE)
        .all(workspace, since, limit)
        .map(row => activityRow(row))
    },
  }

  const outbox: OutboxStore = {
    append: (input) => {
      ensureOpen()
      const seq = num(
        prepare(OUTBOX_APPEND).get(
          workspaceId,
          input.type,
          input.entityKind,
          input.entityId,
          input.rev ?? null,
          input.actorId,
          input.at,
          serialize(input.payload),
          input.ids === undefined ? null : JSON.stringify(input.ids),
        ),
        "seq",
      )
      if (depth > 0) pendingOutbox.push(seq)
      return { ...input, seq }
    },
    since: (seq, limit = 100) => {
      ensureOpen()
      return prepare(OUTBOX_SINCE).all(seq, limit).map(row => outboxRow(row))
    },
    minSeq: () => {
      ensureOpen()
      const min = num(prepare(OUTBOX_MIN_SEQ).get(), "min")
      // An empty outbox has no floor; head + 1 makes every cursor look valid,
      // which is correct: there is nothing to have missed.
      return min === 0 ? num(prepare(OUTBOX_HEAD).get(), "head") + 1 : min
    },
    prune: (at) => {
      ensureOpen()
      return Number(prepare(OUTBOX_PRUNE).run(at).changes)
    },
    head: () => {
      ensureOpen()
      return num(prepare(OUTBOX_HEAD).get(), "head")
    },
  }

  const search: SearchStore = {
    upsert: (document) => {
      ensureOpen()
      prepare(FTS_DELETE).run(document.entityKind, document.entityId)
      prepare(FTS_INSERT).run(document.entityKind, document.entityId, document.title, document.body)
    },
    remove: (entityKind, entityId) => {
      ensureOpen()
      prepare(FTS_DELETE).run(entityKind, entityId)
    },
    search: (query, searchOptions) => {
      ensureOpen()
      return runSearch(prepare, query, searchOptions)
    },
  }

  const projects = createProjectStore(prepare)
  const projectMembers = createProjectMemberStore(prepare)
  const projectMilestones = createProjectMilestoneStore(prepare)
  const projectUpdates = createProjectUpdateStore(prepare)
  const savedViews = createSavedViewStore(prepare)
  const teams = createTeamStore(prepare)
  const teamMembers = createTeamMemberStore(prepare)
  const documents = createDocumentStore(prepare)
  const entityRelations = createEntityRelationStore(prepare)
  const issues = createIssueStore(prepare)
  const issueProperties = createIssuePropertyStore(prepare)
  const labels = createLabelStore(prepare)
  const links = createDocumentLinkStore(prepare)
  const edges = createEntityEdgeStore(prepare)
  const users = createUserStore(prepare)
  const workspaces = createWorkspaceStore(prepare)
  const sessions = createSessionStore(prepare)
  const externalIdentities = createExternalIdentityStore(prepare)
  const resourceGrants = createResourceGrantStore(prepare)
  const timeline = createTimelineStore(prepare)
  const comments = createCommentStore(prepare)
  const watches = createWatchStore(prepare)
  const notifications = createNotificationStore(prepare)
  const externalLinks = createExternalLinkStore(prepare)
  const agentChannels = createChannelStore(prepare)
  const channelParticipants = createChannelParticipantStore(prepare)
  const channelMessages = createChannelMessageStore(prepare)
  const channelHandoffs = createChannelHandoffStore(prepare)
  const channelUsage = createChannelUsageStore(prepare)
  const channelWorkers = createChannelWorkerStore(prepare)
  const agentRegistrationCodes = createAgentRegistrationCodeStore(prepare)
  const sessionLinks = createSessionLinkStore(prepare)
  const channelWebhooks = createChannelWebhookStore(prepare)
  const channelApprovals = createChannelApprovalStore(prepare)
  const channelCursors = createChannelCursorStore(prepare)
  const transaction: MatterTransaction = {
    sequences, idempotency, activity, outbox, search, projects, projectMembers, projectMilestones, projectUpdates,
    savedViews,
    teams, teamMembers,
    documents, entityRelations, issues, issueProperties, labels, links, edges,
    users, workspaces, sessions, externalIdentities, resourceGrants, timeline, comments, watches, notifications, externalLinks,
    agentChannels, channelParticipants, channelMessages, channelHandoffs, channelUsage, channelWebhooks, channelApprovals, channelCursors, channelWorkers,
    agentRegistrationCodes, sessionLinks,
  }

  return {
    transaction: <T>(fn: (tx: MatterTransaction) => T): T => run(fn, "BEGIN IMMEDIATE"),
    read: <T>(fn: (tx: MatterTransaction) => T): T => run(fn, "BEGIN DEFERRED"),
    backup: (path, at = now()): BackupResult => {
      ensureOpen()
      return backupTo(db, path, at)
    },
    integrity: (path?: string): string => {
      if (path === undefined) {
        ensureOpen()
        return str(db.prepare("PRAGMA integrity_check").get(), "integrity_check")
      }
      const copy = new DatabaseSync(path, { readOnly: true })
      try {
        return str(copy.prepare("PRAGMA integrity_check").get(), "integrity_check")
      } finally {
        copy.close()
      }
    },
    onCommitted: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    close: () => {
      if (closed) return
      closed = true
      statements.clear()
      db.close()
    },
  }
}

/** Retention window for idempotency records. */
const IDEMPOTENCY_TTL_MS = 7 * 24 * 60 * 60 * 1_000

/**
 * Claim a fresh file or verify an existing one.
 * @param db - open connection.
 * @param file - path used in the failure message.
 */
function claimOwnership(db: DatabaseSync, file: string): void {
  const applicationId = num(db.prepare("PRAGMA application_id").get(), "application_id")
  const tables = num(
    db.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table'").get(),
    "count",
  )
  if (applicationId === 0 && tables === 0) {
    db.exec(`PRAGMA application_id = ${String(MATTER_APPLICATION_ID)}`)
    return
  }
  if (applicationId !== MATTER_APPLICATION_ID) {
    throw new StorageError(
      "storage/foreign-database",
      `${file} declares application_id ${String(applicationId)}, not ${String(MATTER_APPLICATION_ID)}`,
    )
  }
}

/**
 * Bring an open database to {@link MATTER_SCHEMA_VERSION}.
 * @param db - open connection.
 * @param options - clock and backup location.
 */
function migrate(db: DatabaseSync, options: MatterDbOptions): void {
  const hasMeta = num(
    db.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table' AND name = 'matter_meta'").get(),
    "count",
  ) > 0
  const version = hasMeta ? readVersion(db) : 0
  if (version > MATTER_SCHEMA_VERSION) {
    throw new StorageError(
      "storage/version-mismatch",
      `layout version ${String(version)} is newer than ${String(MATTER_SCHEMA_VERSION)}`,
    )
  }
  const pending = MIGRATIONS.filter(migration => migration.version > version)
  if (pending.length === 0) {
    if (version === MATTER_SCHEMA_VERSION) reconcileSchema(db)
    return
  }
  if (hasMeta) {
    const directory = options.backupDir ?? dirname(options.file)
    mkdirSync(directory, { recursive: true })
    const stamp = (options.now ?? (() => Date.now()))()
    backupTo(db, `${directory}/matter-pre-migration-v${String(version)}-${String(stamp)}.bak`, stamp)
  }
  for (const migration of pending) {
    db.exec("BEGIN IMMEDIATE")
    try {
      db.exec(migration.sql)
      if (migration.version === 11) migrateLegacyMilestones(db)
      db.prepare(
        "INSERT INTO matter_meta (singleton, version) VALUES (1, ?) ON CONFLICT (singleton) DO UPDATE SET version = excluded.version",
      ).run(migration.version)
      db.exec("COMMIT")
    } catch (error) {
      db.exec("ROLLBACK")
      throw error
    }
  }
  db.exec("BEGIN IMMEDIATE")
  try {
    reconcileSchema(db)
    db.exec("COMMIT")
  } catch (error) {
    db.exec("ROLLBACK")
    throw error
  }
}

/**
 * Idempotently converge schema fragments whose version numbers collided while
 * mainline (teams/grants/project-v3/saved views) and Agent Channel (v14-v24)
 * evolved independently. Fresh databases and every older layout end up with
 * the same columns and tables.
 * @param db - open connection before version 27 is recorded.
 */
function reconcileSchema(db: DatabaseSync): void {
  const columns = (table: string): readonly string[] =>
    db.prepare(`PRAGMA table_info(${table})`).all().map(row => String(Reflect.get(row, "name")))
  const addColumn = (table: string, column: string, definition: string): void => {
    if (!columns(table).includes(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`)
  }
  // Channel tables may be missing on mainline databases that jumped past v14-v16.
  if (columns("agent_channel").length > 0) addColumn("agent_channel", "paused_at", "INTEGER")
  if (columns("agent_channel_handoff").length > 0) {
    addColumn("agent_channel_handoff", "root_request_message_id", "TEXT")
    addColumn("agent_channel_handoff", "chain_depth", "INTEGER NOT NULL DEFAULT 1")
    db.exec("UPDATE agent_channel_handoff SET root_request_message_id = request_message_id WHERE root_request_message_id IS NULL")
  }
  const hasUsage = db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'agent_channel_usage'").get()
  if (num(hasUsage as Row, "n") === 0) {
    db.exec(`CREATE TABLE IF NOT EXISTS agent_channel_usage (
      handoff_id             TEXT NOT NULL,
      workspace_id           TEXT NOT NULL,
      channel_id             TEXT NOT NULL,
      attempt_count          INTEGER NOT NULL,
      root_request_message_id TEXT NOT NULL,
      token_units            INTEGER,
      tool_calls             INTEGER,
      source                 TEXT NOT NULL,
      recorded_at            INTEGER NOT NULL,
      cost_micros            INTEGER,
      PRIMARY KEY (handoff_id, attempt_count)
    ) STRICT`)
    db.exec("CREATE INDEX IF NOT EXISTS channel_usage_root_idx ON agent_channel_usage (workspace_id, root_request_message_id, recorded_at)")
    db.exec("CREATE INDEX IF NOT EXISTS channel_usage_channel_idx ON agent_channel_usage (workspace_id, channel_id, recorded_at)")
  } else {
    addColumn("agent_channel_usage", "cost_micros", "INTEGER")
  }
  // Mainline document labels, team attribution and project v3 fields.
  addColumn("document", "labels_json", "TEXT")
  addColumn("project", "team_id", "TEXT")
  addColumn("issue", "team_id", "TEXT")
  addColumn("document", "team_id", "TEXT")
  addColumn("project", "summary", "TEXT")
  addColumn("project", "icon", "TEXT")
  addColumn("project", "color", "TEXT")
  addColumn("project", "update_cadence", "TEXT")
  addColumn("document", "repo_modified_at", "INTEGER")
  db.exec("CREATE INDEX IF NOT EXISTS project_team_idx ON project (workspace_id, team_id)")
  db.exec("CREATE INDEX IF NOT EXISTS issue_team_idx ON issue (workspace_id, team_id)")
  db.exec("CREATE INDEX IF NOT EXISTS document_team_idx ON document (workspace_id, team_id)")
}

/**
 * Backfill project-owned milestones from the legacy `issue.milestone` text.
 *
 * Runs inside the version-11 migration transaction. With a project, each
 * distinct trimmed title becomes one milestone in that project and its issues
 * get `milestone_id` with the legacy text cleared. Issues without a project
 * keep their free text as a read-only external marker.
 * @param db - connection mid-migration.
 */
function migrateLegacyMilestones(db: DatabaseSync): void {
  const groups = db.prepare(`
    SELECT workspace_id, project_id, trim(milestone) AS title,
           MIN(created_by) AS created_by, MIN(created_at) AS created_at
    FROM issue
    WHERE milestone IS NOT NULL AND trim(milestone) <> '' AND project_id IS NOT NULL
    GROUP BY workspace_id, project_id, trim(milestone)
    ORDER BY workspace_id, project_id, MIN(created_at), trim(milestone)
  `).all()
  if (groups.length === 0) return
  const next = db.prepare(SEQUENCE_NEXT)
  const insert = db.prepare(`
    INSERT INTO project_milestone (
      id, workspace_id, project_id, title, blocks_json, md, content_rev, rev,
      sort_key, target_date, created_by, created_at, updated_at
    ) VALUES (?, ?, ?, ?, '[]', '', 1, 1, ?, NULL, ?, ?, ?)
  `)
  const link = db.prepare(`
    UPDATE issue SET milestone_id = ?, milestone = NULL
    WHERE workspace_id = ? AND project_id = ? AND trim(milestone) = ?
  `)
  const positions = new Map<string, number>()
  for (const group of groups) {
    const workspaceId = String(Reflect.get(group, "workspace_id"))
    const projectId = String(Reflect.get(group, "project_id"))
    const title = String(Reflect.get(group, "title"))
    const createdBy = String(Reflect.get(group, "created_by"))
    const createdAt = Number(Reflect.get(group, "created_at"))
    const key = `${workspaceId}\u0000${projectId}`
    const position = (positions.get(key) ?? 0) + 1
    positions.set(key, position)
    const sequence = Number(Reflect.get(next.get(workspaceId, "milestone") ?? {}, "next_val"))
    const id = `MIL-${String(sequence)}`
    const sortKey = String(position * 1000).padStart(10, "0")
    insert.run(id, workspaceId, projectId, title, sortKey, createdBy, createdAt, createdAt)
    link.run(id, workspaceId, projectId, title)
  }
}

/**
 * Read the stored layout version.
 * @param db - open connection whose `matter_meta` exists.
 * @returns the stored version, or `0` when the row is missing.
 */
function readVersion(db: DatabaseSync): number {
  const row = db.prepare("SELECT version FROM matter_meta WHERE singleton = 1").get()
  return row === undefined ? 0 : num(row, "version")
}

/**
 * Write a consistent copy through `VACUUM INTO`.
 * @param db - open connection.
 * @param path - destination file that must not exist yet.
 * @param at - completion time in epoch milliseconds.
 * @returns the backup record.
 */
function backupTo(db: DatabaseSync, path: string, at: number): BackupResult {
  mkdirSync(dirname(path), { recursive: true })
  try {
    db.prepare("VACUUM INTO ?").run(path)
  } catch (error) {
    throw new StorageError("storage/backup-failed", `cannot write backup to ${path}`, { cause: error })
  }
  return { path, bytes: statSync(path).size, at }
}

/**
 * Query the index, choosing the trigram path or the substring fallback.
 * @param prepare - statement cache accessor.
 * @param rawQuery - user text.
 * @param options - entity filter and row limit.
 * @returns ranked hits.
 */
function runSearch(
  prepare: (sql: string) => StatementSync,
  rawQuery: string,
  options?: { readonly entityKind?: string; readonly limit?: number },
): readonly SearchHit[] {
  const query = rawQuery.trim()
  if (query === "") return []
  const limit = options?.limit ?? 20
  const kind = options?.entityKind
  const rows = query.length < 3
    ? likeRows(prepare, query, kind, limit)
    : matchRows(prepare, query, kind, limit)
  return rows.map(row => ({
    entityKind: str(row, "entity_kind"),
    entityId: str(row, "entity_id"),
    title: str(row, "title"),
    excerpt: str(row, "excerpt"),
  }))
}

/**
 * Trigram match path for queries of three characters or more.
 * @param prepare - statement cache accessor.
 * @param query - user text.
 * @param kind - optional entity filter.
 * @param limit - row limit.
 * @returns raw rows.
 */
function matchRows(
  prepare: (sql: string) => StatementSync,
  query: string,
  kind: string | undefined,
  limit: number,
): readonly Row[] {
  const phrase = `"${query.replace(/"/g, "\"\"")}"`
  return kind === undefined
    ? prepare(FTS_MATCH_ALL).all(phrase, limit)
    : prepare(FTS_MATCH_KIND).all(phrase, kind, limit)
}

/**
 * Substring fallback for one- and two-character queries, which trigram cannot match.
 * @param prepare - statement cache accessor.
 * @param query - user text.
 * @param kind - optional entity filter.
 * @param limit - row limit.
 * @returns raw rows.
 */
function likeRows(
  prepare: (sql: string) => StatementSync,
  query: string,
  kind: string | undefined,
  limit: number,
): readonly Row[] {
  const escaped = query.replace(/[\\%_]/g, character => `\\${character}`)
  const pattern = `%${escaped}%`
  return kind === undefined
    ? prepare(FTS_LIKE_ALL).all(pattern, pattern, limit)
    : prepare(FTS_LIKE_KIND).all(pattern, pattern, kind, limit)
}

/**
 * Map one audit row.
 * @param row - raw driver row.
 * @returns typed audit row.
 */
function activityRow(row: Row): ActivityRow {
  const payload = optionalStr(row, "payload_json")
  return {
    seq: num(row, "seq"),
    entityKind: str(row, "entity_kind"),
    entityId: str(row, "entity_id"),
    event: str(row, "event"),
    actorId: str(row, "actor_id"),
    at: num(row, "at"),
    uid: str(row, "uid"),
    ...(payload === undefined ? {} : { payload: JSON.parse(payload) }),
  }
}

/**
 * Map one outbox row.
 * @param row - raw driver row.
 * @returns typed outbox row.
 */
function outboxRow(row: Row): OutboxRow {
  const payload = optionalStr(row, "payload_json")
  const ids = optionalStr(row, "ids_json")
  const rev = optionalNum(row, "rev")
  return {
    seq: num(row, "seq"),
    type: str(row, "type"),
    entityKind: str(row, "entity_kind"),
    entityId: str(row, "entity_id"),
    actorId: str(row, "actor_id"),
    at: num(row, "at"),
    ...(rev === undefined ? {} : { rev }),
    ...(payload === undefined ? {} : { payload: JSON.parse(payload) }),
    ...(ids === undefined ? {} : { ids: JSON.parse(ids) }),
  }
}

/**
 * Serialize an optional payload.
 * @param value - payload or `undefined`.
 * @returns JSON text or `null` for the driver.
 */
function serialize(value: unknown): string | null {
  return value === undefined ? null : JSON.stringify(value)
}

/**
 * Read a numeric column.
 * @param row - raw driver row.
 * @param key - column name.
 * @returns the value as a number.
 */
function num(row: Row | undefined, key: string): number {
  return Number(row === undefined ? undefined : Reflect.get(row, key))
}

/**
 * Read a string column.
 * @param row - raw driver row.
 * @param key - column name.
 * @returns the value as a string.
 */
function str(row: Row | undefined, key: string): string {
  const value = row === undefined ? undefined : Reflect.get(row, key)
  return typeof value === "string" ? value : String(value)
}

/**
 * Read an optional string column.
 * @param row - raw driver row.
 * @param key - column name.
 * @returns the string, or `undefined` when the column is null.
 */
function optionalStr(row: Row, key: string): string | undefined {
  const value = Reflect.get(row, key)
  return typeof value === "string" ? value : undefined
}

/**
 * Read an optional numeric column.
 * @param row - raw driver row.
 * @param key - column name.
 * @returns the number, or `undefined` when the column is null.
 */
function optionalNum(row: Row, key: string): number | undefined {
  const value = Reflect.get(row, key)
  return typeof value === "number" ? value : undefined
}

/** Re-exported for callers that build inputs without importing the port package. */
export type { ActivityInput, OutboxInput, SearchDocument }
