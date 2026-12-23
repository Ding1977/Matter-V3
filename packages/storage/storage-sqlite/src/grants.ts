/**
 * Per-resource explicit grant repository over Matter's SQLite schema.
 *
 * A grant opens one authorization action on one resource instance for one
 * member (for example `document.viewPrivate` on a private document). Grants
 * only widen `granted` cells within the workspace role and token scope, never
 * the other way around.
 *
 * @module @matter/storage-sqlite/grants
 */

import type { ResourceGrantRecord, ResourceGrantStore } from "@matter/storage"
import type { Prepare } from "./projects.ts"

const GRANT_COLUMNS = "workspace_id, resource_kind, resource_id, member_id, action, granted_by, created_at"

const GRANT_UPSERT = `
INSERT INTO resource_grant (${GRANT_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?)
ON CONFLICT (workspace_id, resource_kind, resource_id, member_id, action)
DO UPDATE SET granted_by = excluded.granted_by, created_at = excluded.created_at
`

const GRANT_REVOKE = `
DELETE FROM resource_grant
WHERE workspace_id = ? AND resource_kind = ? AND resource_id = ? AND member_id = ? AND action = ?
`

const GRANT_HAS = `
SELECT 1 AS present FROM resource_grant
WHERE workspace_id = ? AND resource_kind = ? AND resource_id = ? AND member_id = ? AND action = ?
`

const GRANT_LIST = `
SELECT ${GRANT_COLUMNS} FROM resource_grant
WHERE workspace_id = ? AND resource_kind = ? AND resource_id = ?
ORDER BY created_at ASC, member_id ASC, action ASC
`

/** Map one raw grant row. */
function grantRow(row: Record<string, unknown>): ResourceGrantRecord {
  return {
    workspaceId: String(row["workspace_id"]),
    resourceKind: String(row["resource_kind"]),
    resourceId: String(row["resource_id"]),
    memberId: String(row["member_id"]),
    action: String(row["action"]),
    grantedBy: String(row["granted_by"]),
    createdAt: Number(row["created_at"]),
  }
}

/**
 * Build the resource-grant repository.
 * @param prepare - statement cache accessor.
 * @returns the repository.
 */
export function createResourceGrantStore(prepare: Prepare): ResourceGrantStore {
  return {
    grant: (record) => {
      prepare(GRANT_UPSERT).run(
        record.workspaceId,
        record.resourceKind,
        record.resourceId,
        record.memberId,
        record.action,
        record.grantedBy,
        record.createdAt,
      )
    },
    revoke: (workspaceId, resourceKind, resourceId, memberId, action) => Number(
      prepare(GRANT_REVOKE).run(workspaceId, resourceKind, resourceId, memberId, action).changes,
    ) > 0,
    has: (workspaceId, resourceKind, resourceId, memberId, action) =>
      prepare(GRANT_HAS).get(workspaceId, resourceKind, resourceId, memberId, action) !== undefined,
    listForResource: (workspaceId, resourceKind, resourceId) => prepare(GRANT_LIST)
      .all(workspaceId, resourceKind, resourceId)
      .map(row => grantRow(row as Record<string, unknown>)),
  }
}
