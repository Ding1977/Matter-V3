import { mkdtempSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { afterEach, describe, expect, it } from "vitest"
import { MATTER_APPLICATION_ID, MATTER_SCHEMA_VERSION, MIGRATIONS, openMatterDb } from "../src/index.ts"
import { MIGRATIONS as MAINLINE_V14_MIGRATIONS } from "./fixtures/base-v14-schema.ts"

const dirs: string[] = []

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "matter-storage-v14-"))
  dirs.push(dir)
  return dir
}

function open(file: string) {
  return openMatterDb({ file, workspaceId: "ws-1", now: () => 1000 })
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/**
 * Frozen Agent Channel v13 tables: they predate `agent_channel.paused_at` and
 * handoff chain columns. Copied from the PR's v13 layout, not from the current
 * migration list.
 */
const CHANNEL_V13_SQL = `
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

function createFrozenDb(
  file: string,
  migrations: readonly { readonly version: number; readonly sql: string }[],
  version: number,
  extraSql = "",
): void {
  const raw = new DatabaseSync(file)
  raw.exec(`PRAGMA application_id = ${String(MATTER_APPLICATION_ID)}`)
  raw.exec("BEGIN IMMEDIATE")
  for (const migration of migrations.filter(entry => entry.version <= version)) raw.exec(migration.sql)
  if (extraSql !== "") raw.exec(extraSql)
  raw.prepare("INSERT INTO matter_meta (singleton, version) VALUES (1, ?)").run(version)
  raw.exec("COMMIT")
  raw.close()
}

function columns(db: DatabaseSync, table: string): string[] {
  return db.prepare(`PRAGMA table_info("${table}")`).all().map(row => String(row.name))
}

function schemaShape(db: DatabaseSync): Record<string, string[]> {
  const shape: Record<string, string[]> = {}
  const objects = db.prepare(
    "SELECT type, name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name",
  ).all()
  for (const object of objects) {
    const type = String(object.type)
    const name = String(object.name)
    shape[`${type}:${name}`] = type === "table" ? columns(db, name) : []
  }
  return shape
}

describe("Agent Channel v14 merge reconciliation", () => {
  it("fresh databases expose agent_channel.paused_at and read/write channels", () => {
    const file = join(tempDir(), "matter.sqlite")
    const db = open(file)
    expect(db.transaction(tx => tx.agentChannels.listForMember("ws-1", "USR-A"))).toEqual([])
    db.transaction(tx => {
      tx.agentChannels.insert({
        id: "CHN-FRESH",
        workspaceId: "ws-1",
        name: "fresh",
        policyJson: "{}",
        createdBy: "USR-A",
        createdAt: 10,
      })
      tx.channelParticipants.add({ channelId: "CHN-FRESH", memberId: "USR-A", role: "owner", joinedAt: 10 })
    })
    expect(db.read(tx => tx.agentChannels.listForMember("ws-1", "USR-A")).map(channel => channel.id)).toEqual(["CHN-FRESH"])
    db.transaction(tx => tx.agentChannels.setPaused("CHN-FRESH", 42))
    expect(db.read(tx => tx.agentChannels.get("CHN-FRESH"))?.pausedAt).toBe(42)
    db.close()

    const raw = new DatabaseSync(file, { readOnly: true })
    expect(columns(raw, "agent_channel").filter(name => name === "paused_at")).toHaveLength(1)
    expect(Number(raw.prepare("SELECT version FROM matter_meta WHERE singleton = 1").get()?.version)).toBe(MATTER_SCHEMA_VERSION)
    raw.close()
  })

  it("rebuilds the mainline v14 upgrade path from the frozen schema without losing labels or properties", () => {
    const dir = tempDir()
    const file = join(dir, "matter.sqlite")
    createFrozenDb(file, MAINLINE_V14_MIGRATIONS, 14)
    const seeded = new DatabaseSync(file)
    seeded.prepare("INSERT INTO label (id, workspace_id, name, color, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run("LBL-1", "ws-1", "bug", "#ff0000", 1, 1)
    seeded.prepare("INSERT INTO issue_property (id, workspace_id, name, type, options_json, position, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run("PROP-1", "ws-1", "Severity", "select", "[]", 1, 1)
    expect(columns(seeded, "label")).not.toContain("paused_at")
    const preUpgradeTables = seeded.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()
      .map(row => String(row.name))
    expect(preUpgradeTables).not.toContain("agent_channel")
    seeded.close()

    const db = open(file)
    const labels = db.read(tx => tx.labels.list("ws-1"))
    expect(labels.map(label => label.id)).toEqual(["LBL-1"])
    expect(db.read(tx => tx.issueProperties.list("ws-1")).map(property => property.id)).toEqual(["PROP-1"])
    db.transaction(tx => {
      tx.agentChannels.insert({
        id: "CHN-LEGACY",
        workspaceId: "ws-1",
        name: "upgraded",
        policyJson: "{\"leaseMs\":100}",
        createdBy: "USR-A",
        createdAt: 20,
      })
      tx.channelParticipants.add({ channelId: "CHN-LEGACY", memberId: "USR-A", role: "owner", joinedAt: 20 })
    })
    expect(db.read(tx => tx.agentChannels.listForMember("ws-1", "USR-A")).map(channel => channel.id)).toEqual(["CHN-LEGACY"])
    db.transaction(tx => {
      tx.agentChannels.setPaused("CHN-LEGACY", 50)
      tx.agentChannels.setPolicy("CHN-LEGACY", "{\"leaseMs\":250}")
    })
    expect(db.read(tx => tx.agentChannels.get("CHN-LEGACY"))).toMatchObject({ pausedAt: 50, policyJson: "{\"leaseMs\":250}" })
    db.close()
    expect(readdirSync(dir).filter(name => name.startsWith("matter-pre-migration-v14-"))).toHaveLength(1)

    const raw = new DatabaseSync(file, { readOnly: true })
    expect(Number(raw.prepare("SELECT version FROM matter_meta WHERE singleton = 1").get()?.version)).toBe(MATTER_SCHEMA_VERSION)
    expect(columns(raw, "agent_channel").filter(name => name === "paused_at")).toHaveLength(1)
    expect({ ...raw.prepare("SELECT id, paused_at, policy_json FROM agent_channel WHERE id = ?").get("CHN-LEGACY") }).toEqual({
      id: "CHN-LEGACY",
      paused_at: 50,
      policy_json: "{\"leaseMs\":250}",
    })
    raw.close()

    // Reopening an already-current database must not attempt a duplicate ALTER.
    const reopened = open(file)
    expect(reopened.read(tx => tx.agentChannels.get("CHN-LEGACY"))?.pausedAt).toBe(50)
    reopened.close()
  })

  it("preserves existing channel v13 data through the upgrade and adds the missing paused column", () => {
    const dir = tempDir()
    const file = join(dir, "matter.sqlite")
    createFrozenDb(file, MAINLINE_V14_MIGRATIONS, 13, CHANNEL_V13_SQL)
    const seeded = new DatabaseSync(file)
    seeded.prepare("INSERT INTO agent_channel (id, workspace_id, name, purpose_md, policy_json, created_by, created_at, archived_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run("CHN-OLD", "ws-1", "legacy", "keep me", "{}", "USR-A", 10, null)
    seeded.prepare("INSERT INTO agent_channel_participant (channel_id, member_id, role, joined_at) VALUES (?, ?, ?, ?)")
      .run("CHN-OLD", "USR-A", "owner", 10)
    seeded.prepare("INSERT INTO agent_channel_message (id, channel_id, seq, sender_id, kind, body_md, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run("MSG-OLD", "CHN-OLD", 1, "USR-A", "message", "hello", 11)
    seeded.prepare("INSERT INTO agent_channel_handoff (id, workspace_id, channel_id, request_message_id, requester_id, assignee_id, status, attempt_count, max_attempts, lease_version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run("DSP-OLD", "ws-1", "CHN-OLD", "MSG-OLD", "USR-A", "USR-B", "queued", 0, 2, 1, 12, 12)
    seeded.prepare("INSERT INTO agent_channel_cursor (channel_id, member_id, last_read_seq, last_acked_seq, updated_at) VALUES (?, ?, ?, ?, ?)")
      .run("CHN-OLD", "USR-A", 1, 1, 12)
    expect(columns(seeded, "agent_channel")).not.toContain("paused_at")
    seeded.close()

    const db = open(file)
    const listed = db.read(tx => tx.agentChannels.listForMember("ws-1", "USR-A"))
    expect(listed).toHaveLength(1)
    expect(listed[0]).toMatchObject({ id: "CHN-OLD", name: "legacy", purposeMd: "keep me", policyJson: "{}" })
    expect(listed[0]?.pausedAt).toBeUndefined()
    expect(db.read(tx => tx.agentChannels.list("ws-1")).map(channel => channel.id)).toEqual(["CHN-OLD"])
    expect(db.read(tx => tx.channelMessages.list("CHN-OLD", 0, 10)).map(message => message.bodyMd)).toEqual(["hello"])
    expect(db.read(tx => tx.channelCursors.get("CHN-OLD", "USR-A"))?.lastAckedSeq).toBe(1)
    expect(db.read(tx => tx.channelHandoffs.get("DSP-OLD"))).toMatchObject({
      rootRequestMessageId: "MSG-OLD",
      chainDepth: 1,
      status: "queued",
    })
    db.transaction(tx => tx.agentChannels.setPaused("CHN-OLD", 99))
    expect(db.read(tx => tx.agentChannels.get("CHN-OLD"))?.pausedAt).toBe(99)
    db.close()

    const raw = new DatabaseSync(file, { readOnly: true })
    expect(Number(raw.prepare("SELECT version FROM matter_meta WHERE singleton = 1").get()?.version)).toBe(MATTER_SCHEMA_VERSION)
    expect(columns(raw, "agent_channel").filter(name => name === "paused_at")).toHaveLength(1)
    expect({ ...raw.prepare("SELECT id, purpose_md, paused_at FROM agent_channel WHERE id = ?").get("CHN-OLD") }).toEqual({
      id: "CHN-OLD",
      purpose_md: "keep me",
      paused_at: 99,
    })
    expect(Number(raw.prepare("SELECT COUNT(*) AS count FROM agent_channel_message WHERE channel_id = 'CHN-OLD'").get()?.count)).toBe(1)
    raw.close()

    const reopened = open(file)
    expect(reopened.read(tx => tx.agentChannels.get("CHN-OLD"))?.pausedAt).toBe(99)
    reopened.close()
  })

  it("repairs an already-current v26 database whose agent_channel lacks paused_at", () => {
    const dir = tempDir()
    const file = join(dir, "matter.sqlite")
    createFrozenDb(file, MAINLINE_V14_MIGRATIONS, 14)
    const buggy = new DatabaseSync(file)
    buggy.exec("BEGIN IMMEDIATE")
    for (const migration of MIGRATIONS.filter(entry => entry.version > 14 && entry.version <= 26)) buggy.exec(migration.sql)
    buggy.exec("UPDATE matter_meta SET version = 26 WHERE singleton = 1")
    buggy.prepare("INSERT INTO agent_channel (id, workspace_id, name, policy_json, created_by, created_at, archived_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run("CHN-BUGGY", "ws-1", "already 26", "{}", "USR-A", 1, null)
    buggy.prepare("INSERT INTO agent_channel_participant (channel_id, member_id, role, joined_at) VALUES (?, ?, ?, ?)")
      .run("CHN-BUGGY", "USR-A", "owner", 1)
    buggy.exec("COMMIT")
    expect(columns(buggy, "agent_channel")).not.toContain("paused_at")
    buggy.close()

    const db = open(file)
    expect(db.read(tx => tx.agentChannels.listForMember("ws-1", "USR-A")).map(channel => channel.id)).toEqual(["CHN-BUGGY"])
    db.transaction(tx => tx.agentChannels.setPaused("CHN-BUGGY", 77))
    expect(db.read(tx => tx.agentChannels.get("CHN-BUGGY"))?.pausedAt).toBe(77)
    db.close()

    const raw = new DatabaseSync(file, { readOnly: true })
    expect(Number(raw.prepare("SELECT version FROM matter_meta WHERE singleton = 1").get()?.version)).toBe(MATTER_SCHEMA_VERSION)
    expect(columns(raw, "agent_channel").filter(name => name === "paused_at")).toHaveLength(1)
    expect({ ...raw.prepare("SELECT id, paused_at FROM agent_channel WHERE id = ?").get("CHN-BUGGY") }).toEqual({
      id: "CHN-BUGGY",
      paused_at: 77,
    })
    raw.close()

    const reopened = open(file)
    expect(reopened.read(tx => tx.agentChannels.get("CHN-BUGGY"))?.pausedAt).toBe(77)
    reopened.close()
  })

  it("matches the fresh schema after upgrading from the frozen mainline v14 layout", () => {
    const dir = tempDir()
    const upgradedFile = join(dir, "upgraded.sqlite")
    const freshFile = join(dir, "fresh.sqlite")
    createFrozenDb(upgradedFile, MAINLINE_V14_MIGRATIONS, 14)
    open(upgradedFile).close()
    open(freshFile).close()

    const upgraded = new DatabaseSync(upgradedFile, { readOnly: true })
    const fresh = new DatabaseSync(freshFile, { readOnly: true })
    expect(schemaShape(upgraded)).toEqual(schemaShape(fresh))
    upgraded.close()
    fresh.close()
  })
})
