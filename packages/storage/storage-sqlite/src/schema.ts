/**
 * Physical layout of the Matter database: the ownership stamp, the version
 * table, and the ordered migrations.
 *
 * Versioning uses `matter_meta` instead of `PRAGMA user_version` because DSH
 * already stamps `user_version` for its own KV layout. Sharing that axis means
 * two packages can each believe they own the number and neither reports a
 * mismatch, which is exactly the failure this table prevents.
 *
 * @module @matter/storage-sqlite/schema
 */

/**
 * `PRAGMA application_id` of the Matter database.
 *
 * `0x4D545233` is ASCII `MTR3`. It must stay distinct from DSH's
 * `0x44534851` (session search) and `0x44534853` (storage KV), because the
 * stamp is how an opener answers "is this file mine" without reading rows.
 */
export const MATTER_APPLICATION_ID = 0x4d545233

/** Highest layout version this build understands. */
export const MATTER_SCHEMA_VERSION = 33

/** One ordered layout change. */
export interface Migration {
  /** Target version, applied when the stored version is lower. */
  readonly version: number
  /** Statements to run inside one transaction. */
  readonly sql: string
}

/** Layout version 1: every table P3.1 writes. */
const V1 = `
CREATE TABLE IF NOT EXISTS matter_meta (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  version   INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS id_sequence (
  workspace_id TEXT NOT NULL,
  entity_kind  TEXT NOT NULL,
  next_val     INTEGER NOT NULL,
  PRIMARY KEY (workspace_id, entity_kind)
) STRICT;

CREATE TABLE IF NOT EXISTS idempotency_key (
  scope       TEXT NOT NULL,
  request_id  TEXT NOT NULL,
  result_json TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL,
  PRIMARY KEY (scope, request_id)
) STRICT;
CREATE INDEX IF NOT EXISTS idempotency_expiry_idx ON idempotency_key (expires_at);

CREATE TABLE IF NOT EXISTS activity (
  seq         INTEGER PRIMARY KEY AUTOINCREMENT,
  workspace_id TEXT NOT NULL,
  entity_kind TEXT NOT NULL,
  entity_id   TEXT NOT NULL,
  event       TEXT NOT NULL,
  actor_id    TEXT NOT NULL,
  at          INTEGER NOT NULL,
  payload_json TEXT,
  uid         TEXT NOT NULL
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS activity_uid_idx ON activity (workspace_id, uid);
CREATE INDEX IF NOT EXISTS activity_entity_idx ON activity (entity_kind, entity_id, seq);

CREATE TABLE IF NOT EXISTS outbox (
  seq         INTEGER PRIMARY KEY AUTOINCREMENT,
  workspace_id TEXT NOT NULL,
  type        TEXT NOT NULL,
  entity_kind TEXT NOT NULL,
  entity_id   TEXT NOT NULL,
  rev         INTEGER,
  actor_id    TEXT NOT NULL,
  at          INTEGER NOT NULL,
  payload_json TEXT,
  ids_json    TEXT
) STRICT;

CREATE VIRTUAL TABLE IF NOT EXISTS matter_fts USING fts5(
  entity_kind UNINDEXED,
  entity_id   UNINDEXED,
  title,
  body,
  tokenize = 'trigram'
);
`

/** Layout version 2: projects. */
const V2 = `
CREATE TABLE IF NOT EXISTS project (
  id               TEXT PRIMARY KEY,
  workspace_id     TEXT NOT NULL,
  key              TEXT NOT NULL,
  title            TEXT NOT NULL,
  status           TEXT NOT NULL,
  priority         TEXT,
  lead_id          TEXT,
  dsh_workspace_id TEXT,
  rev              INTEGER NOT NULL,
  props_json       TEXT,
  deleted_at       INTEGER,
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS project_key_idx
  ON project (workspace_id, key) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS project_status_idx ON project (workspace_id, status);
`

/** Layout version 3: the document tree. */
const V3 = `
CREATE TABLE IF NOT EXISTS document (
  id               TEXT PRIMARY KEY,
  workspace_id     TEXT NOT NULL,
  project_id       TEXT,
  parent_id        TEXT,
  kind             TEXT NOT NULL,
  source           TEXT NOT NULL,
  repo_id          TEXT,
  repo_path        TEXT,
  repo_ref         TEXT,
  doc_tier         TEXT,
  lifecycle        TEXT,
  content_hash     TEXT,
  path             TEXT NOT NULL,
  sort_key         TEXT NOT NULL,
  title            TEXT NOT NULL,
  status           TEXT,
  visibility       TEXT NOT NULL,
  created_by       TEXT NOT NULL,
  rev              INTEGER NOT NULL,
  content_rev      INTEGER NOT NULL,
  props_json       TEXT,
  md               TEXT,
  blocks_json      TEXT,
  deleted_at       INTEGER,
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS document_path_idx
  ON document (workspace_id, path) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS document_parent_idx ON document (workspace_id, parent_id, sort_key);
CREATE INDEX IF NOT EXISTS document_project_idx ON document (workspace_id, project_id);
CREATE UNIQUE INDEX IF NOT EXISTS document_repo_idx
  ON document (workspace_id, repo_id, repo_path)
  WHERE deleted_at IS NULL AND repo_id IS NOT NULL;
`

/** Layout version 4: work items, assignees, and document links. */
const V4 = `
CREATE TABLE IF NOT EXISTS issue (
  id                    TEXT PRIMARY KEY,
  workspace_id          TEXT NOT NULL,
  project_id            TEXT,
  parent_id             TEXT,
  title                 TEXT NOT NULL,
  status                TEXT NOT NULL,
  issue_type            TEXT NOT NULL,
  kind                  TEXT,
  priority              TEXT,
  areas_json            TEXT,
  labels_json           TEXT,
  milestone             TEXT,
  start_date            TEXT,
  due_date              TEXT,
  sort_key              TEXT NOT NULL,
  created_by            TEXT NOT NULL,
  no_deliverable_reason TEXT,
  rev                   INTEGER NOT NULL,
  content_rev           INTEGER NOT NULL,
  props_json            TEXT,
  md                    TEXT,
  blocks_json           TEXT,
  deleted_at            INTEGER,
  created_at            INTEGER NOT NULL,
  updated_at            INTEGER NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS issue_status_idx ON issue (workspace_id, status, sort_key);
CREATE INDEX IF NOT EXISTS issue_project_idx ON issue (workspace_id, project_id);

CREATE TABLE IF NOT EXISTS issue_assignee (
  issue_id    TEXT NOT NULL,
  member_id   TEXT NOT NULL,
  assigned_at INTEGER NOT NULL,
  PRIMARY KEY (issue_id, member_id)
) STRICT;

CREATE TABLE IF NOT EXISTS document_link (
  issue_id    TEXT NOT NULL,
  document_id TEXT NOT NULL,
  role        TEXT NOT NULL,
  created_by  TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (issue_id, document_id, role)
) STRICT;
CREATE INDEX IF NOT EXISTS document_link_document_idx ON document_link (document_id);
`


/**
 * Layout version 5: identity.
 *
 * `user.kind` and `member.role` are separate on purpose: kind is display/audit
 * (human or agent), role is the authorization input. No row stores a permission
 * derived from kind.
 *
 * Token rows keep only a hash. The plaintext exists once, in the response that
 * created it; `token_hash` is unique so a lookup is an index hit, not a scan.
 */
const V5 = `
CREATE TABLE IF NOT EXISTS user (
  id            TEXT PRIMARY KEY,
  email         TEXT NOT NULL,
  name          TEXT NOT NULL,
  password_hash TEXT,
  status        TEXT NOT NULL,
  kind          TEXT NOT NULL,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS user_email_idx ON user (email);

CREATE TABLE IF NOT EXISTS workspace (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  slug          TEXT NOT NULL,
  settings_json TEXT,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS workspace_slug_idx ON workspace (slug);

CREATE TABLE IF NOT EXISTS member (
  workspace_id TEXT NOT NULL,
  user_id      TEXT NOT NULL,
  role         TEXT NOT NULL,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  PRIMARY KEY (workspace_id, user_id)
) STRICT;
CREATE INDEX IF NOT EXISTS member_user_idx ON member (user_id);

CREATE TABLE IF NOT EXISTS invite (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  email        TEXT NOT NULL,
  role         TEXT NOT NULL,
  token_hash   TEXT NOT NULL,
  expires_at   INTEGER NOT NULL,
  accepted_at  INTEGER,
  created_by   TEXT NOT NULL,
  created_at   INTEGER NOT NULL
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS invite_token_idx ON invite (token_hash);
CREATE INDEX IF NOT EXISTS invite_workspace_idx ON invite (workspace_id, created_at);

CREATE TABLE IF NOT EXISTS auth_session (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL,
  token_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER,
  created_at INTEGER NOT NULL
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS auth_session_token_idx ON auth_session (token_hash);
CREATE INDEX IF NOT EXISTS auth_session_user_idx ON auth_session (user_id);

CREATE TABLE IF NOT EXISTS personal_token (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL,
  name        TEXT NOT NULL,
  scopes_json TEXT NOT NULL,
  token_hash  TEXT NOT NULL,
  expires_at  INTEGER,
  revoked_at  INTEGER,
  created_at  INTEGER NOT NULL
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS personal_token_hash_idx ON personal_token (token_hash);
CREATE INDEX IF NOT EXISTS personal_token_user_idx ON personal_token (user_id);

/* Optional mapping from a Matter member to an external account (GitHub, ...).
   Human and agent bind the same way; nothing here grants permission. */
CREATE TABLE IF NOT EXISTS external_identity (
  member_id   TEXT NOT NULL,
  provider    TEXT NOT NULL,
  external_id TEXT NOT NULL,
  login       TEXT,
  verified_at INTEGER,
  PRIMARY KEY (provider, external_id)
) STRICT;
CREATE INDEX IF NOT EXISTS external_identity_member_idx ON external_identity (member_id);
`


/**
 * Layout version 6: the event stream's projection.
 *
 * `timeline_entry` is derived, never authoritative: it is rebuilt from `activity`
 * and its uniqueness is `(source_kind, source_id)`, which is what makes a rebuild
 * idempotent instead of duplicating history.
 */
const V6 = `
CREATE TABLE IF NOT EXISTS timeline_entry (
  seq          INTEGER PRIMARY KEY AUTOINCREMENT,
  workspace_id TEXT NOT NULL,
  subject_kind TEXT NOT NULL,
  subject_id   TEXT NOT NULL,
  kind         TEXT NOT NULL,
  actor_id     TEXT NOT NULL,
  session_id   TEXT,
  at           INTEGER NOT NULL,
  payload_json TEXT,
  visibility   TEXT NOT NULL,
  source_kind  TEXT NOT NULL,
  source_id    TEXT NOT NULL
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS timeline_source_idx ON timeline_entry (source_kind, source_id);
CREATE INDEX IF NOT EXISTS timeline_subject_idx ON timeline_entry (subject_kind, subject_id, seq);
CREATE INDEX IF NOT EXISTS timeline_workspace_idx ON timeline_entry (workspace_id, seq);

/* Retention pruning reads by time. */
CREATE INDEX IF NOT EXISTS outbox_at_idx ON outbox (at);
`


/**
 * Layout version 7: comments, watches and notifications.
 *
 * Notifications are deduplicated by `(member_id, kind, source_id)`: a comment can
 * be re-delivered by a retry, but the same member must never see two rows for the
 * same cause. `source_id` is the comment id today and the entity id for
 * assignment notifications later.
 */
const V7 = `
CREATE TABLE IF NOT EXISTS comment (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  entity_kind  TEXT NOT NULL,
  entity_id    TEXT NOT NULL,
  block_id     TEXT,
  parent_id    TEXT,
  author_id    TEXT NOT NULL,
  md           TEXT NOT NULL,
  blocks_json  TEXT NOT NULL,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  deleted_at   INTEGER
) STRICT;
CREATE INDEX IF NOT EXISTS comment_entity_idx ON comment (entity_kind, entity_id, created_at);
CREATE INDEX IF NOT EXISTS comment_parent_idx ON comment (parent_id);

CREATE TABLE IF NOT EXISTS watch (
  workspace_id TEXT NOT NULL,
  entity_kind  TEXT NOT NULL,
  entity_id    TEXT NOT NULL,
  member_id    TEXT NOT NULL,
  created_at   INTEGER NOT NULL,
  PRIMARY KEY (workspace_id, entity_kind, entity_id, member_id)
) STRICT;
CREATE INDEX IF NOT EXISTS watch_member_idx ON watch (member_id);

CREATE TABLE IF NOT EXISTS notification (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  member_id    TEXT NOT NULL,
  kind         TEXT NOT NULL,
  entity_kind  TEXT NOT NULL,
  entity_id    TEXT NOT NULL,
  source_id    TEXT NOT NULL,
  actor_id     TEXT NOT NULL,
  payload_json TEXT,
  read_at      INTEGER,
  created_at   INTEGER NOT NULL
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS notification_source_idx ON notification (member_id, kind, source_id);
CREATE INDEX IF NOT EXISTS notification_member_idx ON notification (member_id, created_at);
CREATE INDEX IF NOT EXISTS notification_unread_idx ON notification (member_id) WHERE read_at IS NULL;
`

/**
 * Layout version 8: external links.
 *
 * One row maps one Matter entity to one remote object (a GitHub issue today). The
 * `sync_hash` is the fingerprint of the projection last written to the remote;
 * inbound polling compares the remote's hash against it to tell an echo of our
 * own write from a genuine external edit.
 */
const V8 = `
CREATE TABLE IF NOT EXISTS external_link (
  id                  TEXT PRIMARY KEY,
  workspace_id        TEXT NOT NULL,
  entity_kind         TEXT NOT NULL,
  entity_id           TEXT NOT NULL,
  provider            TEXT NOT NULL,
  kind                TEXT NOT NULL,
  external_id         TEXT NOT NULL,
  url                 TEXT,
  state_json          TEXT,
  sync_hash           TEXT,
  external_updated_at INTEGER,
  synced_at           INTEGER NOT NULL,
  created_at          INTEGER NOT NULL
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS external_link_entity_idx
  ON external_link (workspace_id, entity_kind, entity_id, provider, kind);
CREATE UNIQUE INDEX IF NOT EXISTS external_link_external_idx
  ON external_link (workspace_id, provider, kind, external_id);
`

/**
 * Layout version 9: derived citation edges.
 *
 * `entity_edge` holds only what a read-only extraction produced from block trees
 * and repository Markdown. It is not truth: rows can be deleted and rebuilt at
 * any time, and the table has no user-facing write path. One row is one
 * reference occurrence. The primary key includes both the locator (block id, or
 * line in repository Markdown) and the occurrence ordinal, so two identical
 * links in the same block or line stay two rows and rebuilding yields the same
 * rows in the same order.
 */
const V9 = `
CREATE TABLE IF NOT EXISTS entity_edge (
  workspace_id TEXT NOT NULL,
  source_kind  TEXT NOT NULL,
  source_id    TEXT NOT NULL,
  target_kind  TEXT NOT NULL,
  target_id    TEXT NOT NULL,
  anchor       TEXT NOT NULL DEFAULT '',
  origin       TEXT NOT NULL,
  locator      TEXT NOT NULL,
  author_text  TEXT NOT NULL,
  snippet      TEXT NOT NULL,
  line         INTEGER NOT NULL DEFAULT 0,
  ordinal      INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (workspace_id, source_kind, source_id, locator, ordinal)
) STRICT;
CREATE INDEX IF NOT EXISTS entity_edge_target_idx ON entity_edge (workspace_id, target_kind, target_id);
CREATE INDEX IF NOT EXISTS entity_edge_source_idx ON entity_edge (workspace_id, source_kind, source_id);
`

/** Layout version 10: project v2 fields and roster. */
const V10 = `
ALTER TABLE project ADD COLUMN labels_json TEXT;
ALTER TABLE project ADD COLUMN start_date TEXT;
ALTER TABLE project ADD COLUMN start_resolution TEXT;
ALTER TABLE project ADD COLUMN target_date TEXT;
ALTER TABLE project ADD COLUMN target_resolution TEXT;
ALTER TABLE project ADD COLUMN started_at INTEGER;
ALTER TABLE project ADD COLUMN completed_at INTEGER;
ALTER TABLE project ADD COLUMN canceled_at INTEGER;
ALTER TABLE project ADD COLUMN archived_at INTEGER;
ALTER TABLE project ADD COLUMN overview_document_id TEXT;

UPDATE project SET archived_at = updated_at WHERE status = 'archived';

CREATE INDEX IF NOT EXISTS project_archived_idx ON project (workspace_id, archived_at);

CREATE TABLE IF NOT EXISTS project_member (
  project_id TEXT NOT NULL,
  member_id  TEXT NOT NULL,
  added_by   TEXT NOT NULL,
  added_at   INTEGER NOT NULL,
  PRIMARY KEY (project_id, member_id)
) STRICT;
CREATE INDEX IF NOT EXISTS project_member_member_idx ON project_member (member_id, project_id);
`

/** Layout version 11: project milestones and the canonical issue reference. */
const V11 = `
CREATE TABLE IF NOT EXISTS project_milestone (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  project_id   TEXT NOT NULL,
  title        TEXT NOT NULL,
  blocks_json  TEXT,
  md           TEXT,
  content_rev  INTEGER NOT NULL,
  rev          INTEGER NOT NULL,
  sort_key     TEXT NOT NULL,
  target_date  TEXT,
  created_by   TEXT NOT NULL,
  deleted_at   INTEGER,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS project_milestone_title_idx
  ON project_milestone (project_id, title) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS project_milestone_project_idx
  ON project_milestone (workspace_id, project_id, sort_key);

ALTER TABLE issue ADD COLUMN milestone_id TEXT;
CREATE INDEX IF NOT EXISTS issue_milestone_idx ON issue (project_id, milestone_id);
`

/** Layout version 12: project progress updates and health reports. */
const V12 = `
CREATE TABLE IF NOT EXISTS project_update (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  project_id   TEXT NOT NULL,
  author_id    TEXT NOT NULL,
  health       TEXT NOT NULL,
  blocks_json  TEXT,
  md           TEXT,
  content_rev  INTEGER NOT NULL,
  rev          INTEGER NOT NULL,
  snapshot_json TEXT NOT NULL,
  edited_at    INTEGER,
  deleted_at   INTEGER,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS project_update_project_idx
  ON project_update (workspace_id, project_id, created_at DESC, id DESC);
`

/** Layout version 13: workspace custom properties and Agent Channel messages/handoffs (reconciliation migration). */
const V13 = `
CREATE TABLE IF NOT EXISTS issue_property (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  name         TEXT NOT NULL,
  type         TEXT NOT NULL,
  options_json TEXT NOT NULL,
  position     INTEGER NOT NULL,
  created_at   INTEGER NOT NULL
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS issue_property_name_idx
  ON issue_property (workspace_id, name);
CREATE INDEX IF NOT EXISTS issue_property_workspace_idx
  ON issue_property (workspace_id, position ASC, id ASC);

CREATE TABLE IF NOT EXISTS issue_property_value (
  issue_id    TEXT NOT NULL,
  property_id TEXT NOT NULL,
  value_json  TEXT NOT NULL,
  updated_at  INTEGER NOT NULL,
  PRIMARY KEY (issue_id, property_id)
) STRICT;
CREATE INDEX IF NOT EXISTS issue_property_value_property_idx
  ON issue_property_value (property_id);

CREATE TABLE IF NOT EXISTS agent_channel (
  id            TEXT PRIMARY KEY,
  workspace_id  TEXT NOT NULL,
  name          TEXT NOT NULL,
  purpose_md    TEXT,
  policy_json   TEXT NOT NULL,
  created_by    TEXT NOT NULL,
  created_at    INTEGER NOT NULL,
  archived_at   INTEGER
) STRICT;
CREATE INDEX IF NOT EXISTS agent_channel_workspace_idx ON agent_channel (workspace_id, created_at, id);

CREATE TABLE IF NOT EXISTS agent_channel_participant (
  channel_id  TEXT NOT NULL,
  member_id   TEXT NOT NULL,
  role        TEXT NOT NULL CHECK (role IN ('owner', 'worker', 'observer')),
  joined_at   INTEGER NOT NULL,
  PRIMARY KEY (channel_id, member_id)
) STRICT;
CREATE INDEX IF NOT EXISTS channel_participant_member_idx ON agent_channel_participant (member_id, channel_id);

CREATE TABLE IF NOT EXISTS agent_channel_message (
  id                    TEXT PRIMARY KEY,
  channel_id            TEXT NOT NULL,
  seq                   INTEGER NOT NULL,
  sender_id             TEXT NOT NULL,
  kind                  TEXT NOT NULL CHECK (kind IN ('message', 'request', 'reply', 'result')),
  body_md               TEXT NOT NULL,
  reply_to_message_id   TEXT,
  request_message_id    TEXT,
  created_at            INTEGER NOT NULL,
  UNIQUE (channel_id, seq)
) STRICT;
CREATE INDEX IF NOT EXISTS channel_message_channel_idx ON agent_channel_message (channel_id, seq);

CREATE TABLE IF NOT EXISTS agent_channel_handoff (
  id                    TEXT PRIMARY KEY,
  workspace_id          TEXT NOT NULL,
  channel_id            TEXT NOT NULL,
  request_message_id    TEXT NOT NULL UNIQUE,
  requester_id          TEXT NOT NULL,
  assignee_id           TEXT NOT NULL,
  status                TEXT NOT NULL CHECK (status IN ('queued', 'leased', 'retry_wait', 'completed', 'failed', 'dead', 'canceled')),
  attempt_count         INTEGER NOT NULL,
  max_attempts          INTEGER NOT NULL,
  lease_version         INTEGER NOT NULL,
  lease_expires_at      INTEGER,
  available_at          INTEGER,
  result_message_id     TEXT,
  linked_issue_id       TEXT,
  linked_document_id    TEXT,
  error_code            TEXT,
  error_message         TEXT,
  created_at            INTEGER NOT NULL,
  updated_at            INTEGER NOT NULL,
  terminal_at           INTEGER
) STRICT;
CREATE INDEX IF NOT EXISTS channel_handoff_channel_idx ON agent_channel_handoff (channel_id, created_at);
CREATE INDEX IF NOT EXISTS channel_handoff_assignee_idx ON agent_channel_handoff (assignee_id, status);
CREATE INDEX IF NOT EXISTS channel_handoff_status_idx ON agent_channel_handoff (status, available_at);

CREATE TABLE IF NOT EXISTS agent_channel_cursor (
  channel_id     TEXT NOT NULL,
  member_id      TEXT NOT NULL,
  last_read_seq  INTEGER NOT NULL,
  last_acked_seq INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL,
  PRIMARY KEY (channel_id, member_id)
) STRICT;
`

/** Layout version 14: main-line custom labels plus channel-base/paused reconciliation for existing v13 databases. */
const V14 = `${V13}
ALTER TABLE agent_channel ADD COLUMN paused_at INTEGER;
CREATE TABLE IF NOT EXISTS label (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  name         TEXT NOT NULL,
  color        TEXT NOT NULL,
  archived_at  INTEGER,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS label_workspace_name_idx
  ON label (workspace_id, name) WHERE archived_at IS NULL;
CREATE INDEX IF NOT EXISTS label_workspace_idx
  ON label (workspace_id, created_at ASC, id ASC);
`
/** Layout version 15: causal request-chain metadata and append-only per-attempt usage ledger. */
const V15 = `${V13}
ALTER TABLE agent_channel_handoff ADD COLUMN root_request_message_id TEXT;
ALTER TABLE agent_channel_handoff ADD COLUMN chain_depth INTEGER NOT NULL DEFAULT 1;
UPDATE agent_channel_handoff SET root_request_message_id = request_message_id WHERE root_request_message_id IS NULL;
CREATE TABLE IF NOT EXISTS agent_channel_usage (
  handoff_id             TEXT NOT NULL,
  workspace_id           TEXT NOT NULL,
  channel_id             TEXT NOT NULL,
  attempt_count          INTEGER NOT NULL,
  root_request_message_id TEXT NOT NULL,
  token_units            INTEGER,
  tool_calls             INTEGER,
  source                 TEXT NOT NULL,
  recorded_at            INTEGER NOT NULL,
  PRIMARY KEY (handoff_id, attempt_count)
) STRICT;
CREATE INDEX IF NOT EXISTS channel_usage_root_idx ON agent_channel_usage (workspace_id, root_request_message_id, recorded_at);
CREATE INDEX IF NOT EXISTS channel_usage_channel_idx ON agent_channel_usage (workspace_id, channel_id, recorded_at);
`

/** Layout version 16: explicit provider-reported cost per attempt in integer micro-USD. */
const V16 = `
ALTER TABLE agent_channel_usage ADD COLUMN cost_micros INTEGER;
`

/** Layout version 17: per-channel webhook subscriptions and signed delivery state. */
const V17 = `
CREATE TABLE IF NOT EXISTS agent_channel_webhook (
  id                 TEXT PRIMARY KEY,
  workspace_id       TEXT NOT NULL,
  channel_id         TEXT NOT NULL,
  url                TEXT NOT NULL,
  events_json        TEXT NOT NULL,
  secret             TEXT NOT NULL,
  enabled            INTEGER NOT NULL,
  start_seq          INTEGER NOT NULL,
  last_scanned_seq   INTEGER NOT NULL,
  created_by         TEXT NOT NULL,
  created_at         INTEGER NOT NULL,
  updated_at         INTEGER NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS channel_webhook_channel_idx ON agent_channel_webhook (workspace_id, channel_id, id);
CREATE TABLE IF NOT EXISTS agent_channel_webhook_delivery (
  id                 TEXT PRIMARY KEY,
  workspace_id       TEXT NOT NULL,
  subscription_id    TEXT NOT NULL,
  channel_id         TEXT NOT NULL,
  event_seq          INTEGER NOT NULL,
  event_type         TEXT NOT NULL,
  payload_json       TEXT NOT NULL,
  status             TEXT NOT NULL,
  attempt_count      INTEGER NOT NULL,
  next_attempt_at    INTEGER NOT NULL,
  last_attempt_at    INTEGER,
  last_http_status   INTEGER,
  last_error         TEXT,
  delivered_at       INTEGER,
  created_at         INTEGER NOT NULL,
  updated_at         INTEGER NOT NULL,
  UNIQUE (subscription_id, event_seq)
) STRICT;
CREATE INDEX IF NOT EXISTS channel_webhook_delivery_due_idx ON agent_channel_webhook_delivery (status, next_attempt_at, id);
CREATE INDEX IF NOT EXISTS channel_webhook_delivery_channel_idx ON agent_channel_webhook_delivery (workspace_id, channel_id, event_seq);
`

/** Layout version 18: persistent manual replay accounting and cooldown timestamps on webhook deliveries. */
const V18 = `
ALTER TABLE agent_channel_webhook_delivery ADD COLUMN replay_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE agent_channel_webhook_delivery ADD COLUMN last_replayed_at INTEGER;
`

/** Layout version 19: consecutive terminal delivery failures for configurable webhook auto-disable. */
const V19 = `
ALTER TABLE agent_channel_webhook ADD COLUMN consecutive_failures INTEGER NOT NULL DEFAULT 0;
`

/** Layout version 20: automatic recovery probe schedule/accounting for disabled webhook subscriptions. */
const V20 = `
ALTER TABLE agent_channel_webhook ADD COLUMN probe_failures INTEGER NOT NULL DEFAULT 0;
ALTER TABLE agent_channel_webhook ADD COLUMN next_probe_at INTEGER;
`

/** Layout version 21: durable leader lease/fencing for the webhook dispatcher across concurrent Host processes. */
const V21 = `
CREATE TABLE IF NOT EXISTS agent_channel_webhook_dispatcher_lease (
  singleton          INTEGER PRIMARY KEY CHECK (singleton = 1),
  owner_id           TEXT NOT NULL,
  fencing_token      INTEGER NOT NULL,
  lease_expires_at   INTEGER NOT NULL,
  acquired_at        INTEGER NOT NULL,
  renewed_at         INTEGER NOT NULL
) STRICT;
`

/** Layout version 22: bounded non-secret operational alert history for auto-disabled webhook subscriptions. */
const V22 = `
CREATE TABLE IF NOT EXISTS agent_channel_webhook_alert (
  id                 TEXT PRIMARY KEY,
  workspace_id       TEXT NOT NULL,
  channel_id         TEXT NOT NULL,
  subscription_id    TEXT NOT NULL,
  kind               TEXT NOT NULL,
  created_at         INTEGER NOT NULL,
  payload_json       TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS channel_webhook_alert_channel_idx ON agent_channel_webhook_alert (workspace_id, channel_id, created_at DESC);
CREATE INDEX IF NOT EXISTS channel_webhook_alert_subscription_idx ON agent_channel_webhook_alert (subscription_id, created_at DESC);
`

/** Layout version 23: explicit alert-notification subscriptions and immutable webhook alert acknowledgement metadata. */
const V23 = `
ALTER TABLE agent_channel_webhook ADD COLUMN purpose TEXT NOT NULL DEFAULT 'business' CHECK (purpose IN ('business', 'alerts'));
ALTER TABLE agent_channel_webhook_alert ADD COLUMN acknowledged_at INTEGER;
ALTER TABLE agent_channel_webhook_alert ADD COLUMN acknowledged_by TEXT;
`

/** Layout version 24: human runtime-permission approvals bound to a leased channel handoff attempt. */
const V24 = `
CREATE TABLE IF NOT EXISTS agent_channel_approval (
  id                 TEXT PRIMARY KEY,
  workspace_id       TEXT NOT NULL,
  channel_id         TEXT NOT NULL,
  handoff_id         TEXT NOT NULL,
  lease_version      INTEGER NOT NULL,
  client_request_id  TEXT NOT NULL,
  tool_call_id       TEXT,
  tool_kind          TEXT,
  tool_title         TEXT,
  status             TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'denied', 'expired', 'canceled')),
  created_at         INTEGER NOT NULL,
  expires_at         INTEGER NOT NULL,
  decided_at         INTEGER,
  decided_by         TEXT,
  UNIQUE (handoff_id, lease_version, client_request_id)
) STRICT;
CREATE INDEX IF NOT EXISTS channel_approval_channel_idx ON agent_channel_approval (workspace_id, channel_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS channel_approval_handoff_idx ON agent_channel_approval (handoff_id, lease_version, status);
`

/** Layout version 25: reconcile main-line v13 custom properties on existing channel v24 databases and ensure approvals. */
const V25 = `${V13}
${V24}`

/** Layout version 26: add custom labels to existing Agent Channel v25 databases without altering channel rows. */
const V26 = `
CREATE TABLE IF NOT EXISTS label (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  name         TEXT NOT NULL,
  color        TEXT NOT NULL,
  archived_at  INTEGER,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS label_workspace_name_idx
  ON label (workspace_id, name) WHERE archived_at IS NULL;
CREATE INDEX IF NOT EXISTS label_workspace_idx
  ON label (workspace_id, created_at ASC, id ASC);
`

/** Layout version 27: teams, per-resource grants, project v3 fields and saved views on the unified line. */
const V27_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS team (
    id            TEXT PRIMARY KEY,
    workspace_id  TEXT NOT NULL,
    name          TEXT NOT NULL,
    slug          TEXT NOT NULL,
    visibility    TEXT NOT NULL CHECK (visibility IN ('workspace', 'private')),
    created_by    TEXT NOT NULL,
    created_at    INTEGER NOT NULL,
    updated_at    INTEGER NOT NULL,
    archived_at   INTEGER
  ) STRICT`,
  `CREATE UNIQUE INDEX IF NOT EXISTS team_slug_idx ON team (workspace_id, slug) WHERE archived_at IS NULL`,
  `CREATE INDEX IF NOT EXISTS team_workspace_idx ON team (workspace_id, archived_at, created_at)`,
  `CREATE TABLE IF NOT EXISTS team_member (
    team_id     TEXT NOT NULL,
    member_id   TEXT NOT NULL,
    role        TEXT NOT NULL CHECK (role IN ('lead', 'member')),
    added_by    TEXT NOT NULL,
    added_at    INTEGER NOT NULL,
    PRIMARY KEY (team_id, member_id)
  ) STRICT`,
  `CREATE INDEX IF NOT EXISTS team_member_member_idx ON team_member (member_id, team_id)`,
  `CREATE TABLE IF NOT EXISTS resource_grant (
    workspace_id  TEXT NOT NULL,
    resource_kind TEXT NOT NULL,
    resource_id   TEXT NOT NULL,
    member_id     TEXT NOT NULL,
    action        TEXT NOT NULL,
    granted_by    TEXT NOT NULL,
    created_at    INTEGER NOT NULL,
    PRIMARY KEY (workspace_id, resource_kind, resource_id, member_id, action)
  ) STRICT`,
  `CREATE INDEX IF NOT EXISTS resource_grant_member_idx ON resource_grant (workspace_id, member_id, resource_kind, resource_id)`,
  `CREATE TABLE IF NOT EXISTS saved_view (
    id           TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL,
    scope_kind   TEXT NOT NULL CHECK (scope_kind IN ('project', 'workspace')),
    scope_id     TEXT NOT NULL,
    name         TEXT NOT NULL,
    config_json  TEXT NOT NULL,
    sort_key     TEXT NOT NULL,
    rev          INTEGER NOT NULL,
    created_by   TEXT NOT NULL,
    deleted_at   INTEGER,
    created_at   INTEGER NOT NULL,
    updated_at   INTEGER NOT NULL
  ) STRICT`,
  `CREATE UNIQUE INDEX IF NOT EXISTS saved_view_name_idx ON saved_view (workspace_id, scope_kind, scope_id, name) WHERE deleted_at IS NULL`,
  `CREATE INDEX IF NOT EXISTS saved_view_scope_idx ON saved_view (workspace_id, scope_kind, scope_id, sort_key, id)`,
]
const V27 = V27_STATEMENTS.map(statement => `${statement};`).join('\n')

/** Layout version 28: Agent Channel worker registration and presence heartbeat. */
const V29 = `
CREATE TABLE IF NOT EXISTS agent_registration_code (
  id           TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  channel_id   TEXT NOT NULL,
  channel_role TEXT NOT NULL CHECK (channel_role IN ('worker', 'observer')),
  role         TEXT NOT NULL,
  scopes_json  TEXT NOT NULL,
  token_name   TEXT NOT NULL,
  token_hash   TEXT NOT NULL,
  created_by   TEXT NOT NULL,
  expires_at   INTEGER NOT NULL,
  used_at      INTEGER,
  used_by      TEXT,
  created_at   INTEGER NOT NULL
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS agent_registration_code_hash_idx ON agent_registration_code (token_hash);
CREATE INDEX IF NOT EXISTS agent_registration_code_channel_idx ON agent_registration_code (workspace_id, channel_id, created_at);

`

const V30 = `
CREATE TABLE IF NOT EXISTS session_link (
  workspace_id TEXT NOT NULL,
  issue_id     TEXT NOT NULL,
  session_id   TEXT NOT NULL,
  provider     TEXT NOT NULL,
  worker_id    TEXT NOT NULL,
  handoff_id   TEXT NOT NULL,
  created_at   INTEGER NOT NULL,
  PRIMARY KEY (handoff_id, session_id)
) STRICT;
CREATE INDEX IF NOT EXISTS session_link_issue_idx ON session_link (workspace_id, issue_id, created_at);

`

const V28 = `
CREATE TABLE IF NOT EXISTS agent_channel_worker (
  workspace_id      TEXT NOT NULL,
  member_id         TEXT NOT NULL,
  worker_id         TEXT NOT NULL,
  runtime           TEXT NOT NULL,
  last_heartbeat_at INTEGER NOT NULL,
  registered_at     INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL,
  PRIMARY KEY (workspace_id, member_id)
) STRICT;
CREATE INDEX IF NOT EXISTS channel_worker_heartbeat_idx ON agent_channel_worker (workspace_id, last_heartbeat_at);
`

/** Layout version 31: workspace user labels on document rows. */
const V31 = `
ALTER TABLE document ADD COLUMN labels_json TEXT;
`

/**
 * Layout version 32: explicit entity relations, document status lifecycle,
 * visibility cleanup and legacy parent migration.
 */
const V32 = `
CREATE TABLE IF NOT EXISTS entity_relation (
  id             TEXT PRIMARY KEY,
  workspace_id   TEXT NOT NULL,
  source_kind    TEXT NOT NULL,
  source_id      TEXT NOT NULL,
  target_kind    TEXT NOT NULL,
  target_id      TEXT NOT NULL,
  relation_type  TEXT NOT NULL DEFAULT 'related',
  role           TEXT,
  description    TEXT,
  origin         TEXT NOT NULL DEFAULT 'manual',
  created_by     TEXT NOT NULL,
  created_at     INTEGER NOT NULL,
  deleted_at     INTEGER
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS entity_relation_live_uniq
  ON entity_relation (workspace_id, source_kind, source_id, target_kind, target_id, relation_type, origin)
  WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS entity_relation_source_idx
  ON entity_relation (workspace_id, source_kind, source_id) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS entity_relation_target_idx
  ON entity_relation (workspace_id, target_kind, target_id) WHERE deleted_at IS NULL;

UPDATE document SET visibility = 'workspace' WHERE visibility = 'inherit' OR visibility IS NULL OR visibility = '';

UPDATE document SET status = CASE
  WHEN status IS NULL OR status = '' OR status = 'draft' OR status = 'proposed' THEN 'proposed'
  WHEN status = 'in_progress' OR status = 'implemented' OR status = 'active' THEN 'implemented'
  WHEN status = 'rejected' THEN 'rejected'
  WHEN status = 'done' OR status = 'archived' OR status = 'revising' THEN 'archived'
  ELSE 'proposed'
END;

UPDATE document SET path = '/' || id;

INSERT INTO entity_relation (
  id, workspace_id, source_kind, source_id, target_kind, target_id,
  relation_type, role, description, origin, created_by, created_at, deleted_at
)
SELECT
  'REL-legacy-' || d.id, d.workspace_id, 'document', d.parent_id, 'document', d.id,
  'related', NULL, NULL, 'legacy_parent', d.created_by, d.created_at, NULL
FROM document d
JOIN document p
  ON p.id = d.parent_id
 AND p.workspace_id = d.workspace_id
 AND p.kind = 'doc'
 AND p.deleted_at IS NULL
WHERE d.parent_id IS NOT NULL
  AND d.kind = 'doc'
  AND d.deleted_at IS NULL
  AND d.parent_id <> d.id;
`

/** Layout version 33: disk modification time for repository-mapped documents. */
const V33 = `
ALTER TABLE document ADD COLUMN repo_modified_at INTEGER;
`

/** Ordered migrations; never edit a released entry, append a new one. */
export const MIGRATIONS: readonly Migration[] = [
  { version: 1, sql: V1 },
  { version: 2, sql: V2 },
  { version: 3, sql: V3 },
  { version: 4, sql: V4 },
  { version: 5, sql: V5 },
  { version: 6, sql: V6 },
  { version: 7, sql: V7 },
  { version: 8, sql: V8 },
  { version: 9, sql: V9 },
  { version: 10, sql: V10 },
  { version: 11, sql: V11 },
  { version: 12, sql: V12 },
  { version: 13, sql: V13 },
  { version: 14, sql: V14 },
  { version: 15, sql: V15 },
  { version: 16, sql: V16 },
  { version: 17, sql: V17 },
  { version: 18, sql: V18 },
  { version: 19, sql: V19 },
  { version: 20, sql: V20 },
  { version: 21, sql: V21 },
  { version: 22, sql: V22 },
  { version: 23, sql: V23 },
  { version: 24, sql: V24 },
  { version: 25, sql: V25 },
  { version: 26, sql: V26 },
  { version: 27, sql: V27 },
  { version: 28, sql: V28 },
  { version: 29, sql: V29 },
  { version: 30, sql: V30 },
  { version: 31, sql: V31 },
  { version: 32, sql: V32 },
  { version: 33, sql: V33 },
]
