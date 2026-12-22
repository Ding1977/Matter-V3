/**
 * Team and team-member repositories over Matter's SQLite schema.
 *
 * A team belongs to one workspace. Its roster is a plain join table whose rows
 * carry a resource-level role (`lead` or `member`); replacing a roster keeps
 * existing members' `addedAt` and only inserts or deletes changed rows.
 *
 * @module @matter/storage-sqlite/teams
 */

import type { StatementSync } from "node:sqlite"
import { StorageError, type TeamInsert, type TeamMemberInsert, type TeamMemberRecord, type TeamMemberStore, type TeamPatch, type TeamRecord, type TeamStore } from "@matter/storage"
import type { Prepare } from "./projects.ts"

const TEAM_COLUMNS = `
  id, workspace_id, name, slug, visibility, created_by, created_at, updated_at, archived_at
`

const TEAM_INSERT = `
INSERT INTO team (${TEAM_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
`

const TEAM_GET = `SELECT ${TEAM_COLUMNS} FROM team WHERE id = ?`

const TEAM_LIST = `
SELECT ${TEAM_COLUMNS} FROM team WHERE workspace_id = ? AND archived_at IS NULL
ORDER BY created_at ASC, id ASC
`

const TEAM_LIST_ALL = `
SELECT ${TEAM_COLUMNS} FROM team WHERE workspace_id = ?
ORDER BY created_at ASC, id ASC
`

const TEAM_BY_SLUG = `
SELECT ${TEAM_COLUMNS} FROM team WHERE workspace_id = ? AND slug = ? AND archived_at IS NULL
`

const TEAM_WRITE = `
UPDATE team SET name = ?, slug = ?, visibility = ?, archived_at = ?, updated_at = ?
WHERE id = ?
`

const MEMBER_COLUMNS = "team_id, member_id, role, added_by, added_at"

/**
 * Build the team repository.
 * @param prepare - statement cache accessor.
 * @returns the repository.
 */
export function createTeamStore(prepare: Prepare): TeamStore {
  return {
    insert: (record) => {
      try {
        prepare(TEAM_INSERT).run(
          record.id,
          record.workspaceId,
          record.name,
          record.slug,
          record.visibility,
          record.createdBy,
          record.createdAt,
          record.createdAt,
          null,
        )
      } catch (error) {
        if (error instanceof Error && error.message.includes("UNIQUE")) throw teamSlugConflict(record.slug)
        throw error
      }
    },
    get: (id) => {
      const row = prepare(TEAM_GET).get(id)
      return row === undefined ? undefined : teamRow(row as Record<string, unknown>)
    },
    list: (workspaceId, options) => prepare(options?.includeArchived === true ? TEAM_LIST_ALL : TEAM_LIST)
      .all(workspaceId)
      .map(row => teamRow(row as Record<string, unknown>)),
    findBySlug: (workspaceId, slug) => {
      const row = prepare(TEAM_BY_SLUG).get(workspaceId, slug)
      return row === undefined ? undefined : teamRow(row as Record<string, unknown>)
    },
    update: (id, patch, updatedAt) => {
      const current = requireTeam(prepare, id)
      const next = mergeTeam(current, patch)
      try {
        prepare(TEAM_WRITE).run(
          next.name,
          next.slug,
          next.visibility,
          next.archivedAt ?? null,
          updatedAt,
          id,
        )
      } catch (error) {
        if (error instanceof Error && error.message.includes("UNIQUE")) throw teamSlugConflict(next.slug)
        throw error
      }
      return requireTeam(prepare, id)
    },
  }
}

/**
 * Build the team roster repository.
 * @param prepare - statement cache accessor.
 * @returns the repository.
 */
export function createTeamMemberStore(prepare: Prepare): TeamMemberStore {
  const LIST = `SELECT ${MEMBER_COLUMNS} FROM team_member WHERE team_id = ? ORDER BY added_at ASC, member_id ASC`
  const INSERT = `INSERT INTO team_member (${MEMBER_COLUMNS}) VALUES (?, ?, ?, ?, ?)`
  const UPDATE_ROLE = "UPDATE team_member SET role = ? WHERE team_id = ? AND member_id = ?"
  const DELETE = "DELETE FROM team_member WHERE team_id = ? AND member_id = ?"
  return {
    list: (teamId) => prepare(LIST).all(teamId).map(row => ({
      teamId: str(row, "team_id"),
      memberId: str(row, "member_id"),
      role: str(row, "role"),
      addedBy: str(row, "added_by"),
      addedAt: Number(Reflect.get(row, "added_at")),
    })) as readonly TeamMemberRecord[],
    replace: (teamId, members: readonly TeamMemberInsert[], addedBy, at) => {
      const next = new Map(members.map(member => [member.memberId, member.role]))
      const current = prepare(LIST).all(teamId).map(row => str(row, "member_id"))
      for (const memberId of current) {
        if (!next.has(memberId)) prepare(DELETE).run(teamId, memberId)
      }
      for (const member of members) {
        if (current.includes(member.memberId)) {
          prepare(UPDATE_ROLE).run(member.role, teamId, member.memberId)
        } else {
          prepare(INSERT).run(teamId, member.memberId, member.role, addedBy, at)
        }
      }
    },
  }
}

/**
 * Read one team or fail.
 * @param prepare - statement cache accessor.
 * @param id - team id.
 * @returns the row.
 */
function requireTeam(prepare: Prepare, id: string): TeamRecord {
  const row = prepare(TEAM_GET).get(id)
  if (row === undefined) throw new StorageError("storage/not-found", `no team ${id}`)
  return teamRow(row as Record<string, unknown>)
}

/**
 * Merge a patch into one team row.
 * @param current - stored row.
 * @param patch - changes.
 * @returns the next row.
 */
function mergeTeam(current: TeamRecord, patch: TeamPatch): TeamRecord {
  return {
    ...current,
    ...(patch.name === undefined ? {} : { name: patch.name }),
    ...(patch.slug === undefined ? {} : { slug: patch.slug }),
    ...(patch.visibility === undefined ? {} : { visibility: patch.visibility }),
    ...(patch.archivedAt === undefined ? {} : patch.archivedAt === null ? { archivedAt: undefined } : { archivedAt: patch.archivedAt }),
  }
}

/**
 * Build a slug conflict failure.
 * @param slug - colliding slug.
 * @returns the storage error.
 */
function teamSlugConflict(slug: string): StorageError {
  return new StorageError("storage/conflict", `team slug already exists: ${slug}`)
}

/**
 * Map one raw team row.
 * @param row - driver row.
 * @returns typed record.
 */
function teamRow(row: Record<string, unknown>): TeamRecord {
  const archived = Reflect.get(row, "archived_at")
  return {
    id: str(row, "id"),
    workspaceId: str(row, "workspace_id"),
    name: str(row, "name"),
    slug: str(row, "slug"),
    visibility: str(row, "visibility"),
    createdBy: str(row, "created_by"),
    createdAt: Number(Reflect.get(row, "created_at")),
    updatedAt: Number(Reflect.get(row, "updated_at")),
    ...(typeof archived === "number" ? { archivedAt: archived } : {}),
  }
}

/**
 * Read a text column.
 * @param row - driver row.
 * @param key - column name.
 * @returns the string.
 */
function str(row: Record<string, unknown>, key: string): string {
  const value = Reflect.get(row, key)
  return typeof value === "string" ? value : String(value)
}

/** Re-export the insert type used by callers building rows. */
export type { TeamInsert }
