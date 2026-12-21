/**
 * External-link repository over Matter's SQLite schema.
 *
 * Two unique indexes, one per direction: an entity has at most one link per
 * provider and kind, and a remote object resolves back to at most one entity. The
 * both-ways lookup is what makes outbound idempotent and inbound attribution
 * unambiguous.
 *
 * @module @matter/storage-sqlite/external-links
 */

import type { StatementSync } from "node:sqlite"
import type {
  ExternalLinkInsert,
  ExternalLinkPatch,
  ExternalLinkRecord,
  ExternalLinkStore,
} from "@matter/storage"
import { StorageError } from "@matter/storage"

/** Access to the statement cache owned by the connection. */
export type Prepare = (sql: string) => StatementSync

const COLUMNS = `
  id, workspace_id, entity_kind, entity_id, provider, kind, external_id, url,
  state_json, sync_hash, external_updated_at, synced_at, created_at
`

const INSERT = `
INSERT INTO external_link
  (id, workspace_id, entity_kind, entity_id, provider, kind, external_id, url, state_json, sync_hash, external_updated_at, synced_at, created_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`

const BY_ENTITY = `
SELECT ${COLUMNS} FROM external_link
WHERE workspace_id = ? AND entity_kind = ? AND entity_id = ? AND provider = ? AND kind = ?
`

const BY_EXTERNAL = `
SELECT ${COLUMNS} FROM external_link
WHERE workspace_id = ? AND provider = ? AND kind = ? AND external_id = ?
`

const UPDATE = `
UPDATE external_link
SET url = ?, state_json = ?, sync_hash = ?, external_updated_at = ?, synced_at = ?
WHERE id = ?
`

const LIST = `
SELECT ${COLUMNS} FROM external_link
WHERE workspace_id = ? AND provider = ? AND kind = ?
ORDER BY created_at ASC, id ASC
`

const LIST_FOR_ENTITY = `
SELECT ${COLUMNS} FROM external_link
WHERE workspace_id = ? AND entity_kind = ? AND entity_id = ?
ORDER BY created_at ASC, id ASC
`

const DELETE_FOR_ENTITY = `
DELETE FROM external_link WHERE workspace_id = ? AND entity_kind = ? AND entity_id = ?
`

/**
 * Build the external-link repository.
 * @param prepare - statement cache accessor.
 * @returns the repository.
 */
export function createExternalLinkStore(prepare: Prepare): ExternalLinkStore {
  return {
    insert: (record: ExternalLinkInsert) => {
      try {
        prepare(INSERT).run(
          record.id,
          record.workspaceId,
          record.entityKind,
          record.entityId,
          record.provider,
          record.kind,
          record.externalId,
          record.url ?? null,
          record.state === undefined ? null : JSON.stringify(record.state),
          record.syncHash ?? null,
          record.externalUpdatedAt ?? null,
          record.syncedAt,
          record.createdAt,
        )
      } catch (error) {
        if (error instanceof Error && error.message.includes("UNIQUE")) {
          throw new StorageError("storage/conflict", `external link already exists for ${record.entityKind} ${record.entityId} ↔ ${record.provider}/${record.kind}/${record.externalId}`)
        }
        throw error
      }
    },
    findByEntity: (workspaceId, entityKind, entityId, provider, kind) => {
      const row = prepare(BY_ENTITY).get(workspaceId, entityKind, entityId, provider, kind)
      return row === undefined ? undefined : linkRow(row as Record<string, unknown>)
    },
    findByExternal: (workspaceId, provider, kind, externalId) => {
      const row = prepare(BY_EXTERNAL).get(workspaceId, provider, kind, externalId)
      return row === undefined ? undefined : linkRow(row as Record<string, unknown>)
    },
    update: (id, patch: ExternalLinkPatch) => {
      const changes = Number(prepare(UPDATE).run(
        patch.url ?? null,
        patch.state === undefined ? null : JSON.stringify(patch.state),
        patch.syncHash ?? null,
        patch.externalUpdatedAt ?? null,
        patch.syncedAt,
        id,
      ).changes)
      if (changes === 0) throw new StorageError("storage/not-found", `no external link ${id}`)
      const row = prepare(`SELECT ${COLUMNS} FROM external_link WHERE id = ?`).get(id)
      if (row === undefined) throw new StorageError("storage/not-found", `no external link ${id}`)
      return linkRow(row as Record<string, unknown>)
    },
    list: (workspaceId, provider, kind) => prepare(LIST).all(workspaceId, provider, kind)
      .map((row) => linkRow(row as Record<string, unknown>)),
    listForEntity: (workspaceId, entityKind, entityId) => prepare(LIST_FOR_ENTITY).all(workspaceId, entityKind, entityId)
      .map((row) => linkRow(row as Record<string, unknown>)),
    deleteForEntity: (workspaceId, entityKind, entityId) => {
      prepare(DELETE_FOR_ENTITY).run(workspaceId, entityKind, entityId)
    },
  }
}

/**
 * Map a raw external-link row.
 * @param row - raw row.
 * @returns the record.
 */
function linkRow(row: Record<string, unknown>): ExternalLinkRecord {
  const text = (key: string): string => String(row[key])
  const optionalText = (key: string): string | undefined =>
    typeof row[key] === "string" ? row[key] : undefined
  const optionalNumber = (key: string): number | undefined =>
    typeof row[key] === "number" ? row[key] : undefined
  return {
    id: text("id"),
    workspaceId: text("workspace_id"),
    entityKind: text("entity_kind"),
    entityId: text("entity_id"),
    provider: text("provider"),
    kind: text("kind"),
    externalId: text("external_id"),
    url: optionalText("url"),
    state: typeof row["state_json"] === "string"
      ? (JSON.parse(row["state_json"]) as Readonly<Record<string, unknown>>)
      : undefined,
    syncHash: optionalText("sync_hash"),
    externalUpdatedAt: optionalNumber("external_updated_at"),
    syncedAt: Number(row["synced_at"]),
    createdAt: Number(row["created_at"]),
  }
}
