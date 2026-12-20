/** SQLite repositories for Agent Channel tables. SQL lives only in this provider. */

import type { StatementSync } from "node:sqlite"
import type {
  AgentChannelRecord,
  ChannelCursorRecord,
  ChannelCursorStore,
  ChannelHandoffRecord,
  ChannelHandoffStatus,
  ChannelHandoffStore,
  ChannelMessageRecord,
  ChannelMessageStore,
  ChannelParticipantRecord,
  ChannelParticipantRole,
  ChannelParticipantStore,
  ChannelStore,
  ChannelUsageRecord,
  ChannelUsageStore,
} from "@matter/storage"

type Prepare = (sql: string) => StatementSync
type Row = Record<string, unknown>

const optStr = (row: Row, key: string): string | undefined => typeof row[key] === "string" ? row[key] as string : undefined
const numOrUndefined = (row: Row, key: string): number | undefined => typeof row[key] === "number" ? row[key] as number : undefined

const CHANNEL_COLUMNS = "id, workspace_id, name, purpose_md, policy_json, created_by, created_at, paused_at, archived_at"
const channelRow = (row: Row): AgentChannelRecord => ({
  id: String(row["id"]),
  workspaceId: String(row["workspace_id"]),
  name: String(row["name"]),
  ...(optStr(row, "purpose_md") === undefined ? {} : { purposeMd: optStr(row, "purpose_md") as string }),
  policyJson: String(row["policy_json"]),
  createdBy: String(row["created_by"]),
  createdAt: Number(row["created_at"]),
  ...(numOrUndefined(row, "paused_at") === undefined ? {} : { pausedAt: numOrUndefined(row, "paused_at") as number }),
  ...(numOrUndefined(row, "archived_at") === undefined ? {} : { archivedAt: numOrUndefined(row, "archived_at") as number }),
})

export function createChannelStore(prepare: Prepare): ChannelStore {
  return {
    insert: (record) => {
      prepare(`INSERT INTO agent_channel (${CHANNEL_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        record.id, record.workspaceId, record.name, record.purposeMd ?? null, record.policyJson,
        record.createdBy, record.createdAt, record.pausedAt ?? null, record.archivedAt ?? null,
      )
    },
    get: (id) => {
      const row = prepare(`SELECT ${CHANNEL_COLUMNS} FROM agent_channel WHERE id = ?`).get(id)
      return row === undefined ? undefined : channelRow(row as Row)
    },
    list: (workspaceId) => prepare(`SELECT ${CHANNEL_COLUMNS} FROM agent_channel WHERE workspace_id = ? ORDER BY created_at ASC, id ASC`)
      .all(workspaceId).map(row => channelRow(row as Row)),
    listForMember: (workspaceId, memberId) => prepare(`
      SELECT c.id, c.workspace_id, c.name, c.purpose_md, c.policy_json, c.created_by, c.created_at, c.paused_at, c.archived_at
      FROM agent_channel c JOIN agent_channel_participant p ON p.channel_id = c.id
      WHERE c.workspace_id = ? AND p.member_id = ?
      ORDER BY c.created_at ASC, c.id ASC
    `).all(workspaceId, memberId).map(row => channelRow(row as Row)),
    setPaused: (id, at) => {
      prepare("UPDATE agent_channel SET paused_at = ? WHERE id = ?").run(at ?? null, id)
    },
    setArchived: (id, at) => {
      prepare("UPDATE agent_channel SET archived_at = ? WHERE id = ?").run(at, id)
    },
  }
}

const PARTICIPANT_COLUMNS = "channel_id, member_id, role, joined_at"
const participantRow = (row: Row): ChannelParticipantRecord => ({
  channelId: String(row["channel_id"]),
  memberId: String(row["member_id"]),
  role: String(row["role"]) as ChannelParticipantRole,
  joinedAt: Number(row["joined_at"]),
})

export function createChannelParticipantStore(prepare: Prepare): ChannelParticipantStore {
  return {
    add: (record) => {
      prepare(`INSERT INTO agent_channel_participant (${PARTICIPANT_COLUMNS}) VALUES (?, ?, ?, ?)`)
        .run(record.channelId, record.memberId, record.role, record.joinedAt)
    },
    get: (channelId, memberId) => {
      const row = prepare(`SELECT ${PARTICIPANT_COLUMNS} FROM agent_channel_participant WHERE channel_id = ? AND member_id = ?`)
        .get(channelId, memberId)
      return row === undefined ? undefined : participantRow(row as Row)
    },
    list: (channelId) => prepare(`SELECT ${PARTICIPANT_COLUMNS} FROM agent_channel_participant WHERE channel_id = ? ORDER BY joined_at ASC, member_id ASC`)
      .all(channelId).map(row => participantRow(row as Row)),
    remove: (channelId, memberId) => Number(prepare("DELETE FROM agent_channel_participant WHERE channel_id = ? AND member_id = ?")
      .run(channelId, memberId).changes) > 0,
    setRole: (channelId, memberId, role) => {
      prepare("UPDATE agent_channel_participant SET role = ? WHERE channel_id = ? AND member_id = ?").run(role, channelId, memberId)
    },
  }
}

const MESSAGE_COLUMNS = "id, channel_id, seq, sender_id, kind, body_md, reply_to_message_id, request_message_id, created_at"
const messageRow = (row: Row): ChannelMessageRecord => ({
  id: String(row["id"]),
  channelId: String(row["channel_id"]),
  seq: Number(row["seq"]),
  senderId: String(row["sender_id"]),
  kind: String(row["kind"]) as ChannelMessageRecord["kind"],
  bodyMd: String(row["body_md"]),
  ...(optStr(row, "reply_to_message_id") === undefined ? {} : { replyToMessageId: optStr(row, "reply_to_message_id") as string }),
  ...(optStr(row, "request_message_id") === undefined ? {} : { requestMessageId: optStr(row, "request_message_id") as string }),
  createdAt: Number(row["created_at"]),
})

export function createChannelMessageStore(prepare: Prepare): ChannelMessageStore {
  return {
    insert: (record) => {
      prepare(`INSERT INTO agent_channel_message (${MESSAGE_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        record.id, record.channelId, record.seq, record.senderId, record.kind, record.bodyMd,
        record.replyToMessageId ?? null, record.requestMessageId ?? null, record.createdAt,
      )
    },
    get: (id) => {
      const row = prepare(`SELECT ${MESSAGE_COLUMNS} FROM agent_channel_message WHERE id = ?`).get(id)
      return row === undefined ? undefined : messageRow(row as Row)
    },
    maxSeq: (channelId) => {
      const row = prepare("SELECT COALESCE(MAX(seq), 0) AS max_seq FROM agent_channel_message WHERE channel_id = ?").get(channelId)
      return Number(row?.["max_seq"] ?? 0)
    },
    list: (channelId, sinceSeq, limit) => prepare(`
      SELECT ${MESSAGE_COLUMNS} FROM agent_channel_message
      WHERE channel_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?
    `).all(channelId, sinceSeq, limit).map(row => messageRow(row as Row)),
  }
}

const HANDOFF_COLUMNS = `
  id, workspace_id, channel_id, request_message_id, root_request_message_id, chain_depth, requester_id, assignee_id, status,
  attempt_count, max_attempts, lease_version, lease_expires_at, available_at, result_message_id,
  linked_issue_id, linked_document_id, error_code, error_message, created_at, updated_at, terminal_at
`
const handoffRow = (row: Row): ChannelHandoffRecord => ({
  id: String(row["id"]),
  workspaceId: String(row["workspace_id"]),
  channelId: String(row["channel_id"]),
  requestMessageId: String(row["request_message_id"]),
  ...(optStr(row, "root_request_message_id") === undefined ? {} : { rootRequestMessageId: optStr(row, "root_request_message_id") as string }),
  ...(numOrUndefined(row, "chain_depth") === undefined ? {} : { chainDepth: numOrUndefined(row, "chain_depth") as number }),
  requesterId: String(row["requester_id"]),
  assigneeId: String(row["assignee_id"]),
  status: String(row["status"]) as ChannelHandoffStatus,
  attemptCount: Number(row["attempt_count"]),
  maxAttempts: Number(row["max_attempts"]),
  leaseVersion: Number(row["lease_version"]),
  ...(numOrUndefined(row, "lease_expires_at") === undefined ? {} : { leaseExpiresAt: numOrUndefined(row, "lease_expires_at") as number }),
  ...(numOrUndefined(row, "available_at") === undefined ? {} : { availableAt: numOrUndefined(row, "available_at") as number }),
  ...(optStr(row, "result_message_id") === undefined ? {} : { resultMessageId: optStr(row, "result_message_id") as string }),
  ...(optStr(row, "linked_issue_id") === undefined ? {} : { linkedIssueId: optStr(row, "linked_issue_id") as string }),
  ...(optStr(row, "linked_document_id") === undefined ? {} : { linkedDocumentId: optStr(row, "linked_document_id") as string }),
  ...(optStr(row, "error_code") === undefined ? {} : { errorCode: optStr(row, "error_code") as string }),
  ...(optStr(row, "error_message") === undefined ? {} : { errorMessage: optStr(row, "error_message") as string }),
  createdAt: Number(row["created_at"]),
  updatedAt: Number(row["updated_at"]),
  ...(numOrUndefined(row, "terminal_at") === undefined ? {} : { terminalAt: numOrUndefined(row, "terminal_at") as number }),
})

const handoffValues = (r: ChannelHandoffRecord): readonly (string | number | null)[] => [
  r.id, r.workspaceId, r.channelId, r.requestMessageId, r.rootRequestMessageId ?? r.requestMessageId, r.chainDepth ?? 1, r.requesterId, r.assigneeId, r.status,
  r.attemptCount, r.maxAttempts, r.leaseVersion, r.leaseExpiresAt ?? null, r.availableAt ?? null,
  r.resultMessageId ?? null, r.linkedIssueId ?? null, r.linkedDocumentId ?? null, r.errorCode ?? null, r.errorMessage ?? null, r.createdAt, r.updatedAt, r.terminalAt ?? null,
]

export function createChannelHandoffStore(prepare: Prepare): ChannelHandoffStore {
  return {
    insert: (record) => {
      prepare(`INSERT INTO agent_channel_handoff (${HANDOFF_COLUMNS}) VALUES (${Array(22).fill("?").join(", ")})`)
        .run(...handoffValues(record))
    },
    replace: (record) => {
      prepare(`
        UPDATE agent_channel_handoff SET
          status = ?, attempt_count = ?, max_attempts = ?, lease_version = ?, lease_expires_at = ?,
          available_at = ?, result_message_id = ?, linked_issue_id = ?, linked_document_id = ?, error_code = ?, error_message = ?, updated_at = ?, terminal_at = ?
        WHERE id = ? AND workspace_id = ? AND channel_id = ?
      `).run(
        record.status, record.attemptCount, record.maxAttempts, record.leaseVersion, record.leaseExpiresAt ?? null,
        record.availableAt ?? null, record.resultMessageId ?? null, record.linkedIssueId ?? null, record.linkedDocumentId ?? null, record.errorCode ?? null, record.errorMessage ?? null,
        record.updatedAt, record.terminalAt ?? null, record.id, record.workspaceId, record.channelId,
      )
    },
    get: (id) => {
      const row = prepare(`SELECT ${HANDOFF_COLUMNS} FROM agent_channel_handoff WHERE id = ?`).get(id)
      return row === undefined ? undefined : handoffRow(row as Row)
    },
    getByRequestMessage: (requestMessageId) => {
      const row = prepare(`SELECT ${HANDOFF_COLUMNS} FROM agent_channel_handoff WHERE request_message_id = ?`).get(requestMessageId)
      return row === undefined ? undefined : handoffRow(row as Row)
    },
    listByChannel: (channelId) => prepare(`SELECT ${HANDOFF_COLUMNS} FROM agent_channel_handoff WHERE channel_id = ? ORDER BY created_at ASC, id ASC`)
      .all(channelId).map(row => handoffRow(row as Row)),
    listByAssignee: (assigneeId, statuses) => {
      if (statuses.length === 0) return []
      const marks = statuses.map(() => "?").join(", ")
      return prepare(`SELECT ${HANDOFF_COLUMNS} FROM agent_channel_handoff WHERE assignee_id = ? AND status IN (${marks}) ORDER BY created_at ASC, id ASC`)
        .all(assigneeId, ...statuses).map(row => handoffRow(row as Row))
    },
    listByStatus: (status) => prepare(`SELECT ${HANDOFF_COLUMNS} FROM agent_channel_handoff WHERE status = ? ORDER BY created_at ASC, id ASC`)
      .all(status).map(row => handoffRow(row as Row)),
    listActive: (channelId) => prepare(`SELECT ${HANDOFF_COLUMNS} FROM agent_channel_handoff WHERE channel_id = ? AND status NOT IN ('completed', 'failed', 'dead', 'canceled') ORDER BY created_at ASC, id ASC`)
      .all(channelId).map(row => handoffRow(row as Row)),
  }
}

export function createChannelCursorStore(prepare: Prepare): ChannelCursorStore {
  return {
    get: (channelId, memberId) => {
      const row = prepare("SELECT channel_id, member_id, last_read_seq, last_acked_seq, updated_at FROM agent_channel_cursor WHERE channel_id = ? AND member_id = ?")
        .get(channelId, memberId) as Row | undefined
      return row === undefined ? undefined : {
        channelId: String(row["channel_id"]), memberId: String(row["member_id"]),
        lastReadSeq: Number(row["last_read_seq"]), lastAckedSeq: Number(row["last_acked_seq"]), updatedAt: Number(row["updated_at"]),
      } satisfies ChannelCursorRecord
    },
    put: (record) => {
      prepare(`
        INSERT INTO agent_channel_cursor (channel_id, member_id, last_read_seq, last_acked_seq, updated_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT (channel_id, member_id) DO UPDATE SET
          last_read_seq = excluded.last_read_seq, last_acked_seq = excluded.last_acked_seq, updated_at = excluded.updated_at
      `).run(record.channelId, record.memberId, record.lastReadSeq, record.lastAckedSeq, record.updatedAt)
    },
  }
}

const USAGE_COLUMNS = "handoff_id, workspace_id, channel_id, attempt_count, root_request_message_id, token_units, tool_calls, cost_micros, source, recorded_at"
const usageRow = (row: Row): ChannelUsageRecord => ({
  handoffId: String(row["handoff_id"]),
  workspaceId: String(row["workspace_id"]),
  channelId: String(row["channel_id"]),
  attemptCount: Number(row["attempt_count"]),
  rootRequestMessageId: String(row["root_request_message_id"]),
  ...(numOrUndefined(row, "token_units") === undefined ? {} : { tokenUnits: numOrUndefined(row, "token_units") as number }),
  ...(numOrUndefined(row, "tool_calls") === undefined ? {} : { toolCalls: numOrUndefined(row, "tool_calls") as number }),
  ...(numOrUndefined(row, "cost_micros") === undefined ? {} : { costMicros: numOrUndefined(row, "cost_micros") as number }),
  source: String(row["source"]),
  recordedAt: Number(row["recorded_at"]),
})

/** Explicit per-attempt usage ledger. NULL metrics mean unreported, never inferred zero. */
export function createChannelUsageStore(prepare: Prepare): ChannelUsageStore {
  return {
    insert: (record) => {
      prepare(`INSERT INTO agent_channel_usage (${USAGE_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(record.handoffId, record.workspaceId, record.channelId, record.attemptCount, record.rootRequestMessageId, record.tokenUnits ?? null, record.toolCalls ?? null, record.costMicros ?? null, record.source, record.recordedAt)
    },
    get: (handoffId, attemptCount) => {
      const row = prepare(`SELECT ${USAGE_COLUMNS} FROM agent_channel_usage WHERE handoff_id = ? AND attempt_count = ?`).get(handoffId, attemptCount)
      return row === undefined ? undefined : usageRow(row as Row)
    },
    listByRoot: (workspaceId, rootRequestMessageId) => prepare(`SELECT ${USAGE_COLUMNS} FROM agent_channel_usage WHERE workspace_id = ? AND root_request_message_id = ? ORDER BY recorded_at ASC, handoff_id ASC, attempt_count ASC`)
      .all(workspaceId, rootRequestMessageId).map(row => usageRow(row as Row)),
    listByChannel: (workspaceId, channelId) => prepare(`SELECT ${USAGE_COLUMNS} FROM agent_channel_usage WHERE workspace_id = ? AND channel_id = ? ORDER BY recorded_at ASC, handoff_id ASC, attempt_count ASC`)
      .all(workspaceId, channelId).map(row => usageRow(row as Row)),
  }
}
