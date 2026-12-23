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
  ChannelWebhookDeliveryRecord,
  ChannelApprovalRecord,
  ChannelApprovalStatus,
  ChannelApprovalStore,
  ChannelWebhookAlertKind,
  ChannelWebhookAlertRecord,
  ChannelWebhookDeliveryStatus,
  ChannelWebhookDispatcherLease,
  ChannelWebhookPurpose,
  ChannelWebhookRecord,
  ChannelWebhookStore,
  ChannelWorkerRecord,
  ChannelWorkerStore,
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
    setPolicy: (id, policyJson) => {
      prepare("UPDATE agent_channel SET policy_json = ? WHERE id = ?").run(policyJson, id)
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

const WEBHOOK_COLUMNS = "id, workspace_id, channel_id, url, events_json, secret, enabled, start_seq, last_scanned_seq, created_by, created_at, updated_at, consecutive_failures, probe_failures, next_probe_at, purpose"
const webhookRow = (row: Row): ChannelWebhookRecord => ({
  id: String(row["id"]), workspaceId: String(row["workspace_id"]), channelId: String(row["channel_id"]), url: String(row["url"]),
  events: JSON.parse(String(row["events_json"])) as readonly string[], purpose: String(row["purpose"]) as ChannelWebhookPurpose, secret: String(row["secret"]), enabled: Number(row["enabled"]) === 1,
  startSeq: Number(row["start_seq"]), lastScannedSeq: Number(row["last_scanned_seq"]), createdBy: String(row["created_by"]),
  createdAt: Number(row["created_at"]), updatedAt: Number(row["updated_at"]), consecutiveFailures: Number(row["consecutive_failures"]), probeFailures: Number(row["probe_failures"]),
  ...(numOrUndefined(row, "next_probe_at") === undefined ? {} : { nextProbeAt: numOrUndefined(row, "next_probe_at") as number }),
})
const ALERT_COLUMNS = "id, workspace_id, channel_id, subscription_id, kind, created_at, payload_json, acknowledged_at, acknowledged_by"
const alertRow = (row: Row): ChannelWebhookAlertRecord => ({
  id: String(row["id"]), workspaceId: String(row["workspace_id"]), channelId: String(row["channel_id"]), subscriptionId: String(row["subscription_id"]),
  kind: String(row["kind"]) as ChannelWebhookAlertKind, createdAt: Number(row["created_at"]), payloadJson: String(row["payload_json"]),
  ...(numOrUndefined(row, "acknowledged_at") === undefined ? {} : { acknowledgedAt: numOrUndefined(row, "acknowledged_at") as number }),
  ...(optStr(row, "acknowledged_by") === undefined ? {} : { acknowledgedBy: optStr(row, "acknowledged_by") as string }),
})

const DISPATCHER_LEASE_COLUMNS = "owner_id, fencing_token, lease_expires_at, acquired_at, renewed_at"
const dispatcherLeaseRow = (row: Row): ChannelWebhookDispatcherLease => ({
  ownerId: String(row["owner_id"]), fencingToken: Number(row["fencing_token"]), leaseExpiresAt: Number(row["lease_expires_at"]),
  acquiredAt: Number(row["acquired_at"]), renewedAt: Number(row["renewed_at"]),
})
const DELIVERY_COLUMNS = "id, workspace_id, subscription_id, channel_id, event_seq, event_type, payload_json, status, attempt_count, next_attempt_at, last_attempt_at, last_http_status, last_error, delivered_at, replay_count, last_replayed_at, created_at, updated_at"
const deliveryRow = (row: Row): ChannelWebhookDeliveryRecord => ({
  id: String(row["id"]), workspaceId: String(row["workspace_id"]), subscriptionId: String(row["subscription_id"]), channelId: String(row["channel_id"]),
  eventSeq: Number(row["event_seq"]), eventType: String(row["event_type"]), payloadJson: String(row["payload_json"]), status: String(row["status"]) as ChannelWebhookDeliveryStatus,
  attemptCount: Number(row["attempt_count"]), nextAttemptAt: Number(row["next_attempt_at"]),
  ...(numOrUndefined(row, "last_attempt_at") === undefined ? {} : { lastAttemptAt: numOrUndefined(row, "last_attempt_at") as number }),
  ...(numOrUndefined(row, "last_http_status") === undefined ? {} : { lastHttpStatus: numOrUndefined(row, "last_http_status") as number }),
  ...(optStr(row, "last_error") === undefined ? {} : { lastError: optStr(row, "last_error") as string }),
  ...(numOrUndefined(row, "delivered_at") === undefined ? {} : { deliveredAt: numOrUndefined(row, "delivered_at") as number }),
  replayCount: Number(row["replay_count"]),
  ...(numOrUndefined(row, "last_replayed_at") === undefined ? {} : { lastReplayedAt: numOrUndefined(row, "last_replayed_at") as number }),
  createdAt: Number(row["created_at"]), updatedAt: Number(row["updated_at"]),
})

/** Persistent webhook subscriptions and signed delivery state; HTTP transport stays outside storage. */
export function createChannelWebhookStore(prepare: Prepare): ChannelWebhookStore {
  return {
    insertSubscription: (r) => { prepare(`INSERT INTO agent_channel_webhook (${WEBHOOK_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(r.id, r.workspaceId, r.channelId, r.url, JSON.stringify(r.events), r.secret, r.enabled ? 1 : 0, r.startSeq, r.lastScannedSeq, r.createdBy, r.createdAt, r.updatedAt, r.consecutiveFailures, r.probeFailures, r.nextProbeAt ?? null, r.purpose) },
    getSubscription: (id) => { const row = prepare(`SELECT ${WEBHOOK_COLUMNS} FROM agent_channel_webhook WHERE id = ?`).get(id); return row === undefined ? undefined : webhookRow(row as Row) },
    getDispatcherLease: () => { const row = prepare(`SELECT ${DISPATCHER_LEASE_COLUMNS} FROM agent_channel_webhook_dispatcher_lease WHERE singleton = 1`).get(); return row === undefined ? undefined : dispatcherLeaseRow(row as Row) },
    putDispatcherLease: (r) => { prepare(`INSERT INTO agent_channel_webhook_dispatcher_lease (singleton, ${DISPATCHER_LEASE_COLUMNS}) VALUES (1, ?, ?, ?, ?, ?) ON CONFLICT(singleton) DO UPDATE SET owner_id = excluded.owner_id, fencing_token = excluded.fencing_token, lease_expires_at = excluded.lease_expires_at, acquired_at = excluded.acquired_at, renewed_at = excluded.renewed_at`).run(r.ownerId, r.fencingToken, r.leaseExpiresAt, r.acquiredAt, r.renewedAt) },
    listSubscriptions: (workspaceId, channelId) => prepare(`SELECT ${WEBHOOK_COLUMNS} FROM agent_channel_webhook WHERE workspace_id = ? AND channel_id = ? ORDER BY created_at ASC, id ASC`).all(workspaceId, channelId).map(row => webhookRow(row as Row)),
    listEnabledSubscriptions: () => prepare(`SELECT ${WEBHOOK_COLUMNS} FROM agent_channel_webhook WHERE enabled = 1 ORDER BY created_at ASC, id ASC`).all().map(row => webhookRow(row as Row)),
    setSubscriptionCursor: (id, scannedSeq, updatedAt) => { prepare("UPDATE agent_channel_webhook SET last_scanned_seq = ?, updated_at = ? WHERE id = ?").run(scannedSeq, updatedAt, id) },
    rotateSubscriptionSecret: (id, secret, updatedAt) => Number(prepare("UPDATE agent_channel_webhook SET secret = ?, updated_at = ? WHERE id = ?").run(secret, updatedAt, id).changes) > 0,
    setSubscriptionEnabled: (id, enabled, updatedAt) => Number(prepare("UPDATE agent_channel_webhook SET enabled = ?, updated_at = ? WHERE id = ?").run(enabled ? 1 : 0, updatedAt, id).changes) > 0,
    updateSubscriptionHealth: (id, enabled, consecutiveFailures, updatedAt) => Number(prepare("UPDATE agent_channel_webhook SET enabled = ?, consecutive_failures = ?, updated_at = ? WHERE id = ?").run(enabled ? 1 : 0, consecutiveFailures, updatedAt, id).changes) > 0,
    updateSubscriptionProbe: (id, probeFailures, nextProbeAt, updatedAt) => Number(prepare("UPDATE agent_channel_webhook SET probe_failures = ?, next_probe_at = ?, updated_at = ? WHERE id = ?").run(probeFailures, nextProbeAt ?? null, updatedAt, id).changes) > 0,
    listDueProbeSubscriptions: (at, limit) => prepare(`SELECT ${WEBHOOK_COLUMNS} FROM agent_channel_webhook WHERE enabled = 0 AND next_probe_at IS NOT NULL AND next_probe_at <= ? ORDER BY next_probe_at ASC, id ASC LIMIT ?`).all(at, limit).map(row => webhookRow(row as Row)),
    updateSubscriptionConfig: (id, url, events, updatedAt) => Number(prepare("UPDATE agent_channel_webhook SET url = ?, events_json = ?, updated_at = ? WHERE id = ?").run(url, JSON.stringify(events), updatedAt, id).changes) > 0,
    removeSubscription: (workspaceId, channelId, id) => Number(prepare("DELETE FROM agent_channel_webhook WHERE workspace_id = ? AND channel_id = ? AND id = ?").run(workspaceId, channelId, id).changes) > 0,
    insertDelivery: (r) => { prepare(`INSERT INTO agent_channel_webhook_delivery (${DELIVERY_COLUMNS}) VALUES (${Array(18).fill("?").join(", ")})`).run(r.id, r.workspaceId, r.subscriptionId, r.channelId, r.eventSeq, r.eventType, r.payloadJson, r.status, r.attemptCount, r.nextAttemptAt, r.lastAttemptAt ?? null, r.lastHttpStatus ?? null, r.lastError ?? null, r.deliveredAt ?? null, r.replayCount ?? 0, r.lastReplayedAt ?? null, r.createdAt, r.updatedAt) },
    getDelivery: (id) => { const row = prepare(`SELECT ${DELIVERY_COLUMNS} FROM agent_channel_webhook_delivery WHERE id = ?`).get(id); return row === undefined ? undefined : deliveryRow(row as Row) },
    listDeliveries: (workspaceId, channelId) => prepare(`SELECT ${DELIVERY_COLUMNS} FROM agent_channel_webhook_delivery WHERE workspace_id = ? AND channel_id = ? ORDER BY event_seq ASC, subscription_id ASC`).all(workspaceId, channelId).map(row => deliveryRow(row as Row)),
    listDueDeliveries: (at, limit) => prepare(`SELECT ${DELIVERY_COLUMNS} FROM agent_channel_webhook_delivery WHERE status = 'pending' AND next_attempt_at <= ? AND EXISTS (SELECT 1 FROM agent_channel_webhook w WHERE w.id = agent_channel_webhook_delivery.subscription_id AND w.enabled = 1) ORDER BY next_attempt_at ASC, id ASC LIMIT ?`).all(at, limit).map(row => deliveryRow(row as Row)),
    updateDelivery: (r) => { prepare(`UPDATE agent_channel_webhook_delivery SET status = ?, attempt_count = ?, next_attempt_at = ?, last_attempt_at = ?, last_http_status = ?, last_error = ?, delivered_at = ?, replay_count = ?, last_replayed_at = ?, updated_at = ? WHERE id = ?`).run(r.status, r.attemptCount, r.nextAttemptAt, r.lastAttemptAt ?? null, r.lastHttpStatus ?? null, r.lastError ?? null, r.deliveredAt ?? null, r.replayCount ?? 0, r.lastReplayedAt ?? null, r.updatedAt, r.id) },
    removeDeliveriesForSubscription: (subscriptionId) => Number(prepare("DELETE FROM agent_channel_webhook_delivery WHERE subscription_id = ?").run(subscriptionId).changes),
    insertAlert: (r) => { prepare(`INSERT INTO agent_channel_webhook_alert (${ALERT_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(r.id, r.workspaceId, r.channelId, r.subscriptionId, r.kind, r.createdAt, r.payloadJson, r.acknowledgedAt ?? null, r.acknowledgedBy ?? null) },
    getAlert: (id) => { const row = prepare(`SELECT ${ALERT_COLUMNS} FROM agent_channel_webhook_alert WHERE id = ?`).get(id); return row === undefined ? undefined : alertRow(row as Row) },
    acknowledgeAlert: (id, acknowledgedBy, acknowledgedAt) => Number(prepare("UPDATE agent_channel_webhook_alert SET acknowledged_at = ?, acknowledged_by = ? WHERE id = ? AND acknowledged_at IS NULL AND acknowledged_by IS NULL").run(acknowledgedAt, acknowledgedBy, id).changes) > 0,
    listAlerts: (workspaceId, channelId, limit) => prepare(`SELECT ${ALERT_COLUMNS} FROM agent_channel_webhook_alert WHERE workspace_id = ? AND channel_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?`).all(workspaceId, channelId, limit).map(row => alertRow(row as Row)),
    pruneAlerts: (workspaceId, channelId, keep) => Number(prepare(`DELETE FROM agent_channel_webhook_alert WHERE workspace_id = ? AND channel_id = ? AND rowid NOT IN (SELECT rowid FROM agent_channel_webhook_alert WHERE workspace_id = ? AND channel_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?)`).run(workspaceId, channelId, workspaceId, channelId, keep).changes),
    removeAlertsForSubscription: (subscriptionId) => Number(prepare("DELETE FROM agent_channel_webhook_alert WHERE subscription_id = ?").run(subscriptionId).changes),
  }
}

const APPROVAL_COLUMNS = "id, workspace_id, channel_id, handoff_id, lease_version, client_request_id, tool_call_id, tool_kind, tool_title, status, created_at, expires_at, decided_at, decided_by"
const approvalRow = (row: Row): ChannelApprovalRecord => ({
  id: String(row["id"]), workspaceId: String(row["workspace_id"]), channelId: String(row["channel_id"]), handoffId: String(row["handoff_id"]),
  leaseVersion: Number(row["lease_version"]), clientRequestId: String(row["client_request_id"]),
  ...(optStr(row, "tool_call_id") === undefined ? {} : { toolCallId: optStr(row, "tool_call_id") as string }),
  ...(optStr(row, "tool_kind") === undefined ? {} : { toolKind: optStr(row, "tool_kind") as string }),
  ...(optStr(row, "tool_title") === undefined ? {} : { toolTitle: optStr(row, "tool_title") as string }),
  status: String(row["status"]) as ChannelApprovalStatus, createdAt: Number(row["created_at"]), expiresAt: Number(row["expires_at"]),
  ...(numOrUndefined(row, "decided_at") === undefined ? {} : { decidedAt: numOrUndefined(row, "decided_at") as number }),
  ...(optStr(row, "decided_by") === undefined ? {} : { decidedBy: optStr(row, "decided_by") as string }),
})

/** Durable permission approvals tied to one handoff/lease attempt; expiry/cancel decisions live in the domain. */
export function createChannelApprovalStore(prepare: Prepare): ChannelApprovalStore {
  return {
    insert: (r) => { prepare(`INSERT INTO agent_channel_approval (${APPROVAL_COLUMNS}) VALUES (${Array(14).fill("?").join(", ")})`).run(r.id, r.workspaceId, r.channelId, r.handoffId, r.leaseVersion, r.clientRequestId, r.toolCallId ?? null, r.toolKind ?? null, r.toolTitle ?? null, r.status, r.createdAt, r.expiresAt, r.decidedAt ?? null, r.decidedBy ?? null) },
    get: (id) => { const row = prepare(`SELECT ${APPROVAL_COLUMNS} FROM agent_channel_approval WHERE id = ?`).get(id); return row === undefined ? undefined : approvalRow(row as Row) },
    getByClientRequest: (handoffId, leaseVersion, clientRequestId) => { const row = prepare(`SELECT ${APPROVAL_COLUMNS} FROM agent_channel_approval WHERE handoff_id = ? AND lease_version = ? AND client_request_id = ?`).get(handoffId, leaseVersion, clientRequestId); return row === undefined ? undefined : approvalRow(row as Row) },
    replace: (r) => { prepare(`UPDATE agent_channel_approval SET status = ?, expires_at = ?, decided_at = ?, decided_by = ?, tool_call_id = ?, tool_kind = ?, tool_title = ? WHERE id = ?`).run(r.status, r.expiresAt, r.decidedAt ?? null, r.decidedBy ?? null, r.toolCallId ?? null, r.toolKind ?? null, r.toolTitle ?? null, r.id) },
    listByChannel: (workspaceId, channelId, limit) => prepare(`SELECT ${APPROVAL_COLUMNS} FROM agent_channel_approval WHERE workspace_id = ? AND channel_id = ? ORDER BY CASE status WHEN 'pending' THEN 0 ELSE 1 END, created_at DESC, rowid DESC LIMIT ?`).all(workspaceId, channelId, limit).map(row => approvalRow(row as Row)),
  }
}

const WORKER_COLUMNS = "workspace_id, member_id, worker_id, runtime, last_heartbeat_at, registered_at, updated_at"

function workerRow(row: Record<string, unknown>): ChannelWorkerRecord {
  return {
    workspaceId: String(row["workspace_id"]),
    memberId: String(row["member_id"]),
    workerId: String(row["worker_id"]),
    runtime: String(row["runtime"]),
    lastHeartbeatAt: Number(row["last_heartbeat_at"]),
    registeredAt: Number(row["registered_at"]),
    updatedAt: Number(row["updated_at"]),
  }
}

/**
 * Build the Agent Channel worker presence repository.
 * @param prepare - statement cache accessor.
 * @returns the repository.
 */
export function createChannelWorkerStore(prepare: Prepare): ChannelWorkerStore {
  return {
    upsert: (record) => {
      prepare(`
INSERT INTO agent_channel_worker (${WORKER_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?)
ON CONFLICT (workspace_id, member_id) DO UPDATE SET
  worker_id = excluded.worker_id,
  runtime = excluded.runtime,
  last_heartbeat_at = excluded.last_heartbeat_at,
  updated_at = excluded.updated_at
`).run(record.workspaceId, record.memberId, record.workerId, record.runtime, record.lastHeartbeatAt, record.registeredAt, record.updatedAt)
    },
    get: (workspaceId, memberId) => {
      const row = prepare(`SELECT ${WORKER_COLUMNS} FROM agent_channel_worker WHERE workspace_id = ? AND member_id = ?`).get(workspaceId, memberId)
      return row === undefined ? undefined : workerRow(row as Record<string, unknown>)
    },
    list: (workspaceId) => prepare(`SELECT ${WORKER_COLUMNS} FROM agent_channel_worker WHERE workspace_id = ? ORDER BY registered_at ASC, member_id ASC`).all(workspaceId)
      .map(row => workerRow(row as Record<string, unknown>)),
  }
}
