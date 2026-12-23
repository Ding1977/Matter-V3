/**
 * One-time Agent registration code repository over Matter's SQLite schema.
 *
 * @module @matter/storage-sqlite/registration-codes
 */

import type { AgentRegistrationCodeRecord, AgentRegistrationCodeStore } from "@matter/storage"
import type { Prepare } from "./projects.ts"

const COLUMNS = "id, workspace_id, channel_id, channel_role, role, scopes_json, token_name, token_hash, created_by, expires_at, used_at, used_by, created_at"

function codeRow(row: Record<string, unknown>): AgentRegistrationCodeRecord {
  return {
    id: String(row["id"]),
    workspaceId: String(row["workspace_id"]),
    channelId: String(row["channel_id"]),
    channelRole: String(row["channel_role"]),
    role: String(row["role"]),
    scopes: JSON.parse(String(row["scopes_json"])) as readonly string[],
    tokenName: String(row["token_name"]),
    tokenHash: String(row["token_hash"]),
    createdBy: String(row["created_by"]),
    expiresAt: Number(row["expires_at"]),
    ...(row["used_at"] === null || row["used_at"] === undefined ? {} : { usedAt: Number(row["used_at"]) }),
    ...(row["used_by"] === null || row["used_by"] === undefined ? {} : { usedBy: String(row["used_by"]) }),
    createdAt: Number(row["created_at"]),
  }
}

/**
 * Build the Agent registration code repository.
 * @param prepare - statement cache accessor.
 * @returns the repository.
 */
export function createAgentRegistrationCodeStore(prepare: Prepare): AgentRegistrationCodeStore {
  return {
    insert: (record) => {
      prepare(`INSERT INTO agent_registration_code (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(record.id, record.workspaceId, record.channelId, record.channelRole, record.role,
          JSON.stringify(record.scopes), record.tokenName, record.tokenHash, record.createdBy,
          record.expiresAt, null, null, record.createdAt)
    },
    findByHash: (tokenHash) => {
      const row = prepare(`SELECT ${COLUMNS} FROM agent_registration_code WHERE token_hash = ?`).get(tokenHash)
      return row === undefined ? undefined : codeRow(row as Record<string, unknown>)
    },
    markUsed: (id, usedAt, usedBy) => Number(
      prepare("UPDATE agent_registration_code SET used_at = ?, used_by = ? WHERE id = ? AND used_at IS NULL")
        .run(usedAt, usedBy, id).changes,
    ) > 0,
  }
}
