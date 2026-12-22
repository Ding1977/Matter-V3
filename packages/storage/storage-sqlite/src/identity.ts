/**
 * Identity repositories over Matter's SQLite schema.
 *
 * Four stores rather than seven: accounts, workspaces (with memberships and
 * invites), sessions (with personal tokens), and external bindings. The split
 * follows write ownership — a login writes a session, an admin writes a
 * membership — not the table list.
 *
 * Every uniqueness claim the schema makes is surfaced here as
 * `storage/conflict` with the field name in the message, so the domain layer can
 * distinguish "email taken" from "slug taken" without parsing SQLite errors.
 *
 * @module @matter/storage-sqlite/identity
 */

import type {
  ExternalIdentityRecord,
  ExternalIdentityStore,
  InviteInsert,
  InviteRecord,
  MemberInsert,
  MemberRecord,
  PersonalTokenInsert,
  PersonalTokenRecord,
  SessionInsert,
  SessionRecord,
  SessionStore,
  UserInsert,
  UserRecord,
  UserStore,
  WorkspaceInsert,
  WorkspaceRecord,
  WorkspaceStore,
} from "@matter/storage"
import { StorageError } from "@matter/storage"
import type { Prepare } from "./projects.ts"

/** Raised for a unique-index hit, tagged with the field the caller can fix. */
function conflict(field: string, value: string): StorageError {
  return new StorageError("storage/conflict", `${field} already exists: ${value}`)
}

/**
 * Serialize a JSON column.
 * @param value - object or undefined.
 * @returns the JSON text, or `null`.
 */
function serialize(value: unknown): string | null {
  return value === undefined ? null : JSON.stringify(value)
}

/**
 * Parse a JSON column.
 * @param text - stored text.
 * @returns the parsed value, or `undefined`.
 */
function parse<T>(text: unknown): T | undefined {
  return typeof text === "string" ? (JSON.parse(text) as T) : undefined
}

/**
 * Read a text column that the schema declares NOT NULL.
 * @param row - raw row.
 * @param column - column name.
 * @returns the string value.
 */
function text(row: Record<string, unknown>, column: string): string {
  const value = row[column]
  if (typeof value !== "string") throw new StorageError("storage/corrupt", `column ${column} is not text`)
  return value
}

/**
 * Read a nullable text column.
 * @param row - raw row.
 * @param column - column name.
 * @returns the string, or `undefined`.
 */
function maybeText(row: Record<string, unknown>, column: string): string | undefined {
  const value = row[column]
  return typeof value === "string" ? value : undefined
}

/**
 * Read a NOT NULL integer column.
 * @param row - raw row.
 * @param column - column name.
 * @returns the number.
 */
function integer(row: Record<string, unknown>, column: string): number {
  const value = row[column]
  if (typeof value !== "number") throw new StorageError("storage/corrupt", `column ${column} is not an integer`)
  return value
}

/**
 * Read a nullable integer column.
 * @param row - raw row.
 * @param column - column name.
 * @returns the number, or `undefined`.
 */
function maybeInteger(row: Record<string, unknown>, column: string): number | undefined {
  const value = row[column]
  return typeof value === "number" ? value : undefined
}

/** SQL for the account table. */
const USER_COLUMNS = "id, email, name, password_hash, status, kind, created_at, updated_at"

/**
 * Build the account repository.
 * @param prepare - statement cache accessor.
 * @returns the repository.
 */
export function createUserStore(prepare: Prepare): UserStore {
  return {
    insert: (record: UserInsert) => {
      try {
        prepare(`
INSERT INTO user (id, email, name, password_hash, status, kind, created_at, updated_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?)
`).run(
          record.id,
          record.email,
          record.name,
          record.passwordHash ?? null,
          record.status ?? "active",
          record.kind ?? "human",
          record.createdAt,
          record.createdAt,
        )
      } catch (error) {
        if (error instanceof Error && error.message.includes("UNIQUE")) throw conflict("email", record.email)
        throw error
      }
    },
    get: (id) => {
      const row = prepare(`SELECT ${USER_COLUMNS} FROM user WHERE id = ?`).get(id)
      return row === undefined ? undefined : userRow(row as Record<string, unknown>)
    },
    findByEmail: (email) => {
      const row = prepare(`SELECT ${USER_COLUMNS} FROM user WHERE email = ?`).get(email)
      return row === undefined ? undefined : userRow(row as Record<string, unknown>)
    },
    setPasswordHash: (id, passwordHash, updatedAt) => {
      const changes = Number(prepare("UPDATE user SET password_hash = ?, updated_at = ? WHERE id = ?")
        .run(passwordHash, updatedAt, id).changes)
      if (changes === 0) throw new StorageError("storage/not-found", `no user ${id}`)
    },
    setStatus: (id, status, updatedAt) => {
      const changes = Number(prepare("UPDATE user SET status = ?, updated_at = ? WHERE id = ?")
        .run(status, updatedAt, id).changes)
      if (changes === 0) throw new StorageError("storage/not-found", `no user ${id}`)
    },
    count: () => Number((prepare("SELECT COUNT(*) AS n FROM user").get() as { n?: number } | undefined)?.n ?? 0),
  }
}

/**
 * Map a raw account row.
 * @param row - raw row.
 * @returns the record.
 */
function userRow(row: Record<string, unknown>): UserRecord {
  return {
    id: text(row, "id"),
    email: text(row, "email"),
    name: text(row, "name"),
    passwordHash: maybeText(row, "password_hash"),
    status: text(row, "status"),
    kind: text(row, "kind"),
    createdAt: integer(row, "created_at"),
    updatedAt: integer(row, "updated_at"),
  }
}

/** SQL for the workspace table. */
const WORKSPACE_COLUMNS = "id, name, slug, settings_json, created_at, updated_at"

/**
 * Build the workspace, membership and invite repository.
 * @param prepare - statement cache accessor.
 * @returns the repository.
 */
export function createWorkspaceStore(prepare: Prepare): WorkspaceStore {
  return {
    insertWorkspace: (record: WorkspaceInsert) => {
      try {
        prepare(`
INSERT INTO workspace (id, name, slug, settings_json, created_at, updated_at)
VALUES (?, ?, ?, ?, ?, ?)
`).run(record.id, record.name, record.slug, serialize(record.settings), record.createdAt, record.createdAt)
      } catch (error) {
        if (error instanceof Error && error.message.includes("UNIQUE")) throw conflict("slug", record.slug)
        throw error
      }
    },
    getWorkspace: (id) => {
      const row = prepare(`SELECT ${WORKSPACE_COLUMNS} FROM workspace WHERE id = ?`).get(id)
      return row === undefined ? undefined : workspaceRow(row as Record<string, unknown>)
    },
    findWorkspaceBySlug: (slug) => {
      const row = prepare(`SELECT ${WORKSPACE_COLUMNS} FROM workspace WHERE slug = ?`).get(slug)
      return row === undefined ? undefined : workspaceRow(row as Record<string, unknown>)
    },
    updateWorkspace: (id, patch, updatedAt) => {
      const current = prepare(`SELECT ${WORKSPACE_COLUMNS} FROM workspace WHERE id = ?`).get(id)
      if (current === undefined) return undefined
      const existing = workspaceRow(current as Record<string, unknown>)
      const name = patch.name ?? existing.name
      const settings = patch.settings ?? existing.settings
      prepare("UPDATE workspace SET name = ?, settings_json = ?, updated_at = ? WHERE id = ?")
        .run(name, serialize(settings), updatedAt, id)
      const row = prepare(`SELECT ${WORKSPACE_COLUMNS} FROM workspace WHERE id = ?`).get(id)
      return row === undefined ? undefined : workspaceRow(row as Record<string, unknown>)
    },
    upsertMember: (record: MemberInsert) => {
      prepare(`
INSERT INTO member (workspace_id, user_id, role, created_at, updated_at)
VALUES (?, ?, ?, ?, ?)
ON CONFLICT (workspace_id, user_id) DO UPDATE SET role = excluded.role, updated_at = excluded.updated_at
`).run(record.workspaceId, record.userId, record.role, record.at, record.at)
    },
    getMember: (workspaceId, userId) => {
      const row = prepare("SELECT workspace_id, user_id, role, created_at, updated_at FROM member WHERE workspace_id = ? AND user_id = ?")
        .get(workspaceId, userId)
      return row === undefined ? undefined : memberRow(row as Record<string, unknown>)
    },
    listMembers: (workspaceId) => prepare(
      "SELECT workspace_id, user_id, role, created_at, updated_at FROM member WHERE workspace_id = ? ORDER BY created_at ASC, user_id ASC",
    ).all(workspaceId).map((row) => memberRow(row as Record<string, unknown>)),
    deleteMember: (workspaceId, userId) => Number(prepare(
      "DELETE FROM member WHERE workspace_id = ? AND user_id = ?",
    ).run(workspaceId, userId).changes) > 0,
    insertInvite: (record: InviteInsert) => {
      try {
        prepare(`
INSERT INTO invite (id, workspace_id, email, role, token_hash, expires_at, accepted_at, created_by, created_at)
VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?)
`).run(
          record.id,
          record.workspaceId,
          record.email,
          record.role,
          record.tokenHash,
          record.expiresAt,
          record.createdBy,
          record.createdAt,
        )
      } catch (error) {
        if (error instanceof Error && error.message.includes("UNIQUE")) throw conflict("invite token", record.id)
        throw error
      }
    },
    findInvite: (tokenHash) => {
      const row = prepare("SELECT * FROM invite WHERE token_hash = ?").get(tokenHash)
      return row === undefined ? undefined : inviteRow(row as Record<string, unknown>)
    },
    acceptInvite: (id, at) => {
      const changes = Number(prepare("UPDATE invite SET accepted_at = ? WHERE id = ? AND accepted_at IS NULL")
        .run(at, id).changes)
      if (changes === 0) throw new StorageError("storage/conflict", `invite ${id} is already accepted or missing`)
    },
    listInvites: (workspaceId) => prepare(
      "SELECT * FROM invite WHERE workspace_id = ? ORDER BY created_at ASC, id ASC",
    ).all(workspaceId).map((row) => inviteRow(row as Record<string, unknown>)),
    deleteInvite: (workspaceId, inviteId) => Number(prepare(
      "DELETE FROM invite WHERE workspace_id = ? AND id = ?",
    ).run(workspaceId, inviteId).changes) > 0,
  }
}

/**
 * Map a raw workspace row.
 * @param row - raw row.
 * @returns the record.
 */
function workspaceRow(row: Record<string, unknown>): WorkspaceRecord {
  return {
    id: text(row, "id"),
    name: text(row, "name"),
    slug: text(row, "slug"),
    settings: parse<Readonly<Record<string, unknown>>>(row["settings_json"]),
    createdAt: integer(row, "created_at"),
    updatedAt: integer(row, "updated_at"),
  }
}

/**
 * Map a raw membership row.
 * @param row - raw row.
 * @returns the record.
 */
function memberRow(row: Record<string, unknown>): MemberRecord {
  return {
    workspaceId: text(row, "workspace_id"),
    userId: text(row, "user_id"),
    role: text(row, "role"),
    createdAt: integer(row, "created_at"),
    updatedAt: integer(row, "updated_at"),
  }
}

/**
 * Map a raw invite row.
 * @param row - raw row.
 * @returns the record.
 */
function inviteRow(row: Record<string, unknown>): InviteRecord {
  return {
    id: text(row, "id"),
    workspaceId: text(row, "workspace_id"),
    email: text(row, "email"),
    role: text(row, "role"),
    tokenHash: text(row, "token_hash"),
    expiresAt: integer(row, "expires_at"),
    acceptedAt: maybeInteger(row, "accepted_at"),
    createdBy: text(row, "created_by"),
    createdAt: integer(row, "created_at"),
  }
}

/**
 * Build the session and personal-token repository.
 * @param prepare - statement cache accessor.
 * @returns the repository.
 */
export function createSessionStore(prepare: Prepare): SessionStore {
  return {
    insertSession: (record: SessionInsert) => {
      prepare(`
INSERT INTO auth_session (id, user_id, token_hash, expires_at, revoked_at, created_at)
VALUES (?, ?, ?, ?, NULL, ?)
`).run(record.id, record.userId, record.tokenHash, record.expiresAt, record.createdAt)
    },
    findSession: (tokenHash) => {
      const row = prepare("SELECT * FROM auth_session WHERE token_hash = ?").get(tokenHash)
      return row === undefined ? undefined : sessionRow(row as Record<string, unknown>)
    },
    revokeSession: (id, at) => {
      prepare("UPDATE auth_session SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL").run(at, id)
    },
    revokeSessionsForUser: (userId, at) => Number(prepare(
      "UPDATE auth_session SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL",
    ).run(at, userId).changes),
    insertToken: (record: PersonalTokenInsert) => {
      try {
        prepare(`
INSERT INTO personal_token (id, user_id, name, scopes_json, token_hash, expires_at, revoked_at, created_at)
VALUES (?, ?, ?, ?, ?, ?, NULL, ?)
`).run(
          record.id,
          record.userId,
          record.name,
          JSON.stringify(record.scopes),
          record.tokenHash,
          record.expiresAt ?? null,
          record.createdAt,
        )
      } catch (error) {
        if (error instanceof Error && error.message.includes("UNIQUE")) throw conflict("token", record.id)
        throw error
      }
    },
    findToken: (tokenHash) => {
      const row = prepare("SELECT * FROM personal_token WHERE token_hash = ?").get(tokenHash)
      return row === undefined ? undefined : tokenRow(row as Record<string, unknown>)
    },
    revokeToken: (id, at) => {
      prepare("UPDATE personal_token SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL").run(at, id)
    },
    listTokens: (userId) => prepare(
      "SELECT * FROM personal_token WHERE user_id = ? ORDER BY created_at ASC, id ASC",
    ).all(userId).map((row) => tokenRow(row as Record<string, unknown>)),
    listSessions: (userId) => prepare(
      "SELECT * FROM auth_session WHERE user_id = ? ORDER BY created_at ASC, id ASC",
    ).all(userId).map((row) => sessionRow(row as Record<string, unknown>)),
    revokeTokensForUser: (userId, at) => Number(prepare(
      "UPDATE personal_token SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL",
    ).run(at, userId).changes),
  }
}

/**
 * Map a raw session row.
 * @param row - raw row.
 * @returns the record.
 */
function sessionRow(row: Record<string, unknown>): SessionRecord {
  return {
    id: text(row, "id"),
    userId: text(row, "user_id"),
    tokenHash: text(row, "token_hash"),
    expiresAt: integer(row, "expires_at"),
    revokedAt: maybeInteger(row, "revoked_at"),
    createdAt: integer(row, "created_at"),
  }
}

/**
 * Map a raw personal-token row.
 * @param row - raw row.
 * @returns the record.
 */
function tokenRow(row: Record<string, unknown>): PersonalTokenRecord {
  return {
    id: text(row, "id"),
    userId: text(row, "user_id"),
    name: text(row, "name"),
    scopes: parse<readonly string[]>(row["scopes_json"]) ?? [],
    tokenHash: text(row, "token_hash"),
    expiresAt: maybeInteger(row, "expires_at"),
    revokedAt: maybeInteger(row, "revoked_at"),
    createdAt: integer(row, "created_at"),
  }
}

/**
 * Build the external-identity repository.
 * @param prepare - statement cache accessor.
 * @returns the repository.
 */
export function createExternalIdentityStore(prepare: Prepare): ExternalIdentityStore {
  return {
    upsert: (record: ExternalIdentityRecord) => {
      prepare(`
INSERT INTO external_identity (member_id, provider, external_id, login, verified_at)
VALUES (?, ?, ?, ?, ?)
ON CONFLICT (provider, external_id) DO UPDATE SET
  member_id = excluded.member_id,
  login = excluded.login,
  verified_at = excluded.verified_at
`).run(record.memberId, record.provider, record.externalId, record.login ?? null, record.verifiedAt ?? null)
    },
    get: (provider, externalId) => {
      const row = prepare("SELECT * FROM external_identity WHERE provider = ? AND external_id = ?").get(provider, externalId)
      return row === undefined ? undefined : externalIdentityRow(row as Record<string, unknown>)
    },
    listForMember: (memberId) => prepare(
      "SELECT * FROM external_identity WHERE member_id = ? ORDER BY provider ASC, external_id ASC",
    ).all(memberId).map((row) => externalIdentityRow(row as Record<string, unknown>)),
    findByLogin: (provider, login) => {
      const row = prepare(
        "SELECT * FROM external_identity WHERE provider = ? AND lower(login) = lower(?) LIMIT 1",
      ).get(provider, login)
      return row === undefined ? undefined : externalIdentityRow(row as Record<string, unknown>)
    },
    remove: (provider, externalId) => Number(prepare("DELETE FROM external_identity WHERE provider = ? AND external_id = ?").run(provider, externalId).changes) > 0,
  }
}

/**
 * Map a raw external-identity row.
 * @param row - raw row.
 * @returns the record.
 */
function externalIdentityRow(row: Record<string, unknown>): ExternalIdentityRecord {
  return {
    memberId: text(row, "member_id"),
    provider: text(row, "provider"),
    externalId: text(row, "external_id"),
    login: maybeText(row, "login"),
    verifiedAt: maybeInteger(row, "verified_at"),
  }
}
