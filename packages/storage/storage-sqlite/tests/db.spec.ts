import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { afterEach, describe, expect, it, vi } from "vitest"
import { MATTER_APPLICATION_ID, MIGRATIONS, openMatterDb } from "../src/index.ts"

const dirs: string[] = []

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "matter-storage-"))
  dirs.push(dir)
  return dir
}

function open(file = join(tempDir(), "matter.sqlite"), now?: () => number) {
  return openMatterDb({ file, workspaceId: "ws-1", ...(now === undefined ? {} : { now }) })
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("openMatterDb ownership and layout", () => {
  it("claims a fresh file and applies layout version 1", () => {
    const file = join(tempDir(), "matter.sqlite")
    const db = open(file)
    expect(db.integrity()).toBe("ok")
    db.close()

    const raw = new DatabaseSync(file, { readOnly: true })
    expect(Number(raw.prepare("PRAGMA application_id").get()?.application_id)).toBe(0x4d545233)
    expect(Number(raw.prepare("SELECT version FROM matter_meta WHERE singleton = 1").get()?.version)).toBe(33)
    const tables = raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all()
      .map(row => String(row.name))
    expect(tables).toContain("activity")
    expect(tables).toContain("outbox")
    expect(tables).toContain("id_sequence")
    expect(tables).toContain("idempotency_key")
    // Layout 5: identity tables land with the same stamping as the rest.
    for (const table of ["user", "workspace", "member", "invite", "auth_session", "personal_token", "external_identity"]) {
      expect(tables).toContain(table)
    }
    // Layout 6: the timeline projection.
    expect(tables).toContain("timeline_entry")
    // Layout 7: comments, watches and notifications.
    for (const table of ["comment", "watch", "notification"]) expect(tables).toContain(table)
    // Layout 8: external links.
    expect(tables).toContain("external_link")
    // Layout 9: derived citation edges.
    expect(tables).toContain("entity_edge")
    raw.close()
  })

  it("refuses a database owned by another application", () => {
    const file = join(tempDir(), "foreign.sqlite")
    const foreign = new DatabaseSync(file)
    foreign.exec("PRAGMA application_id = 0x44534851")
    foreign.exec("CREATE TABLE other (id TEXT) STRICT")
    foreign.close()

    expect(() => open(file)).toThrowError(expect.objectContaining({ code: "storage/foreign-database" }))
  })

  it("refuses a layout version newer than this build", () => {
    const file = join(tempDir(), "matter.sqlite")
    open(file).close()

    const raw = new DatabaseSync(file)
    raw.exec("UPDATE matter_meta SET version = 99 WHERE singleton = 1")
    raw.close()

    expect(() => open(file)).toThrowError(expect.objectContaining({ code: "storage/version-mismatch" }))
  })

  it("writes a safety copy before upgrading an existing database", () => {
    const dir = tempDir()
    const file = join(dir, "matter.sqlite")
    const raw = new DatabaseSync(file)
    raw.exec(`PRAGMA application_id = ${String(MATTER_APPLICATION_ID)}`)
    raw.exec("BEGIN IMMEDIATE")
    for (const migration of MIGRATIONS.filter(entry => entry.version <= 10)) raw.exec(migration.sql)
    raw.exec("INSERT INTO matter_meta (singleton, version) VALUES (1, 10)")
    raw.exec("COMMIT")
    raw.close()

    const db = open(file)
    db.close()
    const backups = readdirSync(dir).filter(name => name.startsWith("matter-pre-migration-v10-"))
    expect(backups).toHaveLength(1)
    expect(existsSync(join(dir, backups[0] ?? ""))).toBe(true)
    const upgraded = new DatabaseSync(file, { readOnly: true })
    expect(Number(upgraded.prepare("SELECT version FROM matter_meta WHERE singleton = 1").get()?.version)).toBe(33)
    upgraded.close()
  })
  it("migrates v17 webhook deliveries to v18 replay accounting without changing existing failure state", () => {
    const dir = tempDir()
    const file = join(dir, "matter.sqlite")
    const raw = new DatabaseSync(file)
    raw.exec(`PRAGMA application_id = ${String(MATTER_APPLICATION_ID)}`)
    raw.exec("BEGIN IMMEDIATE")
    for (const migration of MIGRATIONS.filter(entry => entry.version <= 17)) raw.exec(migration.sql)
    raw.exec("INSERT INTO matter_meta (singleton, version) VALUES (1, 17)")
    raw.prepare("INSERT INTO agent_channel_webhook_delivery (id, workspace_id, subscription_id, channel_id, event_seq, event_type, payload_json, status, attempt_count, next_attempt_at, last_attempt_at, last_http_status, last_error, delivered_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run("WHK-1:9", "ws-1", "WHK-1", "CHN-1", 9, "channel/message", "{}", "dead", 3, 500, 500, 400, "http_400", null, 100, 500)
    raw.exec("COMMIT")
    raw.close()

    const db = open(file)
    db.close()
    expect(readdirSync(dir).filter(name => name.startsWith("matter-pre-migration-v17-"))).toHaveLength(1)
    const upgraded = new DatabaseSync(file, { readOnly: true })
    expect(Number(upgraded.prepare("SELECT version FROM matter_meta WHERE singleton = 1").get()?.version)).toBe(33)
    expect({ ...upgraded.prepare("SELECT id, status, attempt_count, last_error, replay_count, last_replayed_at FROM agent_channel_webhook_delivery WHERE id = ?").get("WHK-1:9") }).toEqual({ id: "WHK-1:9", status: "dead", attempt_count: 3, last_error: "http_400", replay_count: 0, last_replayed_at: null })
    upgraded.close()
  })
  it("migrates v18 webhook subscriptions to v19 failure streak accounting with zero prior failures", () => {
    const dir = tempDir()
    const file = join(dir, "matter.sqlite")
    const raw = new DatabaseSync(file)
    raw.exec(`PRAGMA application_id = ${String(MATTER_APPLICATION_ID)}`)
    raw.exec("BEGIN IMMEDIATE")
    for (const migration of MIGRATIONS.filter(entry => entry.version <= 18)) raw.exec(migration.sql)
    raw.exec("INSERT INTO matter_meta (singleton, version) VALUES (1, 18)")
    raw.prepare("INSERT INTO agent_channel_webhook (id, workspace_id, channel_id, url, events_json, secret, enabled, start_seq, last_scanned_seq, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run("WHK-1", "ws-1", "CHN-1", "https://receiver.example/hook", '["channel/message"]', "whsec_fixture", 1, 5, 5, "USR-1", 100, 100)
    raw.exec("COMMIT")
    raw.close()

    const db = open(file)
    db.close()
    expect(readdirSync(dir).filter(name => name.startsWith("matter-pre-migration-v18-"))).toHaveLength(1)
    const upgraded = new DatabaseSync(file, { readOnly: true })
    expect(Number(upgraded.prepare("SELECT version FROM matter_meta WHERE singleton = 1").get()?.version)).toBe(33)
    expect({ ...upgraded.prepare("SELECT id, enabled, consecutive_failures, start_seq, last_scanned_seq FROM agent_channel_webhook WHERE id = ?").get("WHK-1") }).toEqual({ id: "WHK-1", enabled: 1, consecutive_failures: 0, start_seq: 5, last_scanned_seq: 5 })
    upgraded.close()
  })
  it("migrates v19 webhook subscriptions to v20 recovery probe scheduling defaults", () => {
    const dir = tempDir()
    const file = join(dir, "matter.sqlite")
    const raw = new DatabaseSync(file)
    raw.exec(`PRAGMA application_id = ${String(MATTER_APPLICATION_ID)}`)
    raw.exec("BEGIN IMMEDIATE")
    for (const migration of MIGRATIONS.filter(entry => entry.version <= 19)) raw.exec(migration.sql)
    raw.exec("INSERT INTO matter_meta (singleton, version) VALUES (1, 19)")
    raw.prepare("INSERT INTO agent_channel_webhook (id, workspace_id, channel_id, url, events_json, secret, enabled, start_seq, last_scanned_seq, created_by, created_at, updated_at, consecutive_failures) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run("WHK-1", "ws-1", "CHN-1", "https://receiver.example/hook", '["channel/message"]', "whsec_fixture", 0, 5, 5, "USR-1", 100, 110, 3)
    raw.exec("COMMIT")
    raw.close()
    const db = open(file); db.close()
    expect(readdirSync(dir).filter(name => name.startsWith("matter-pre-migration-v19-"))).toHaveLength(1)
    const upgraded = new DatabaseSync(file, { readOnly: true })
    expect(Number(upgraded.prepare("SELECT version FROM matter_meta WHERE singleton = 1").get()?.version)).toBe(33)
    expect({ ...upgraded.prepare("SELECT id, enabled, consecutive_failures, probe_failures, next_probe_at FROM agent_channel_webhook WHERE id = ?").get("WHK-1") }).toEqual({ id: "WHK-1", enabled: 0, consecutive_failures: 3, probe_failures: 0, next_probe_at: null })
    upgraded.close()
  })
  it("migrates v20 to v21 by adding an empty strict dispatcher leader lease table without altering webhook state", () => {
    const dir = tempDir()
    const file = join(dir, "matter.sqlite")
    const raw = new DatabaseSync(file)
    raw.exec(`PRAGMA application_id = ${String(MATTER_APPLICATION_ID)}`)
    raw.exec("BEGIN IMMEDIATE")
    for (const migration of MIGRATIONS.filter(entry => entry.version <= 20)) raw.exec(migration.sql)
    raw.exec("INSERT INTO matter_meta (singleton, version) VALUES (1, 20)")
    raw.prepare("INSERT INTO agent_channel_webhook (id, workspace_id, channel_id, url, events_json, secret, enabled, start_seq, last_scanned_seq, created_by, created_at, updated_at, consecutive_failures, probe_failures, next_probe_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run("WHK-1", "ws-1", "CHN-1", "https://receiver.example/hook", '["channel/message"]', "whsec_fixture", 0, 5, 5, "USR-1", 100, 110, 3, 2, 2000)
    raw.exec("COMMIT")
    raw.close()
    const db = open(file); db.close()
    expect(readdirSync(dir).filter(name => name.startsWith("matter-pre-migration-v20-"))).toHaveLength(1)
    const upgraded = new DatabaseSync(file, { readOnly: true })
    expect(Number(upgraded.prepare("SELECT version FROM matter_meta WHERE singleton = 1").get()?.version)).toBe(33)
    expect({ ...upgraded.prepare("SELECT id, enabled, consecutive_failures, probe_failures, next_probe_at FROM agent_channel_webhook WHERE id = ?").get("WHK-1") }).toEqual({ id: "WHK-1", enabled: 0, consecutive_failures: 3, probe_failures: 2, next_probe_at: 2000 })
    expect(upgraded.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'agent_channel_webhook_dispatcher_lease'").get()?.sql).toContain("STRICT")
    expect(upgraded.prepare("SELECT count(*) AS count FROM agent_channel_webhook_dispatcher_lease").get()?.count).toBe(0)
    upgraded.close()
  })
  it("migrates v21 to v22 with an empty strict bounded alert history table and preserves dispatcher leadership state", () => {
    const dir = tempDir()
    const file = join(dir, "matter.sqlite")
    const raw = new DatabaseSync(file)
    raw.exec(`PRAGMA application_id = ${String(MATTER_APPLICATION_ID)}`)
    raw.exec("BEGIN IMMEDIATE")
    for (const migration of MIGRATIONS.filter(entry => entry.version <= 21)) raw.exec(migration.sql)
    raw.exec("INSERT INTO matter_meta (singleton, version) VALUES (1, 21)")
    raw.prepare("INSERT INTO agent_channel_webhook_dispatcher_lease (singleton, owner_id, fencing_token, lease_expires_at, acquired_at, renewed_at) VALUES (1, ?, ?, ?, ?, ?)").run("dispatcher-migration", 7, 5000, 1000, 2000)
    raw.exec("COMMIT")
    raw.close()
    const db = open(file); db.close()
    expect(readdirSync(dir).filter(name => name.startsWith("matter-pre-migration-v21-"))).toHaveLength(1)
    const upgraded = new DatabaseSync(file, { readOnly: true })
    expect(Number(upgraded.prepare("SELECT version FROM matter_meta WHERE singleton = 1").get()?.version)).toBe(33)
    expect({ ...upgraded.prepare("SELECT singleton, owner_id, fencing_token, lease_expires_at, acquired_at, renewed_at FROM agent_channel_webhook_dispatcher_lease").get() }).toEqual({ singleton: 1, owner_id: "dispatcher-migration", fencing_token: 7, lease_expires_at: 5000, acquired_at: 1000, renewed_at: 2000 })
    expect(upgraded.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'agent_channel_webhook_alert'").get()?.sql).toContain("STRICT")
    expect(upgraded.prepare("SELECT name FROM pragma_table_info('agent_channel_webhook_alert') ORDER BY cid").all().map(row => String(row.name))).toEqual(["id", "workspace_id", "channel_id", "subscription_id", "kind", "created_at", "payload_json", "acknowledged_at", "acknowledged_by"])
    expect(upgraded.prepare("SELECT count(*) AS count FROM agent_channel_webhook_alert").get()?.count).toBe(0)
    expect(upgraded.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'agent_channel_webhook_alert' AND name NOT LIKE 'sqlite_autoindex%' ORDER BY name").all().map(row => String(row.name))).toEqual(["channel_webhook_alert_channel_idx", "channel_webhook_alert_subscription_idx"])
    upgraded.close()
  })
  it("migrates v22 to v23 with business webhook purpose defaults and immutable acknowledgement columns without altering old rows", () => {
    const dir = tempDir()
    const file = join(dir, "matter.sqlite")
    const raw = new DatabaseSync(file)
    raw.exec(`PRAGMA application_id = ${String(MATTER_APPLICATION_ID)}`)
    raw.exec("BEGIN IMMEDIATE")
    for (const migration of MIGRATIONS.filter(entry => entry.version <= 22)) raw.exec(migration.sql)
    raw.exec("INSERT INTO matter_meta (singleton, version) VALUES (1, 22)")
    raw.prepare("INSERT INTO agent_channel_webhook (id, workspace_id, channel_id, url, events_json, secret, enabled, start_seq, last_scanned_seq, created_by, created_at, updated_at, consecutive_failures, probe_failures, next_probe_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run("WHK-OLD", "ws-1", "CHN-1", "https://receiver.example/old", '["channel/message"]', "whsec_fixture", 1, 5, 5, "USR-1", 100, 100, 0, 0, null)
    raw.prepare("INSERT INTO agent_channel_webhook_alert (id, workspace_id, channel_id, subscription_id, kind, created_at, payload_json) VALUES (?, ?, ?, ?, ?, ?, ?)").run("WHA-OLD", "ws-1", "CHN-1", "WHK-OLD", "auto_disabled", 110, '{"webhookId":"WHK-OLD"}')
    raw.exec("COMMIT")
    raw.close()
    const db = open(file); db.close()
    expect(readdirSync(dir).filter(name => name.startsWith("matter-pre-migration-v22-"))).toHaveLength(1)
    const upgraded = new DatabaseSync(file, { readOnly: true })
    expect(Number(upgraded.prepare("SELECT version FROM matter_meta WHERE singleton = 1").get()?.version)).toBe(33)
    expect({ ...upgraded.prepare("SELECT id, purpose, enabled, consecutive_failures, probe_failures FROM agent_channel_webhook WHERE id = ?").get("WHK-OLD") }).toEqual({ id: "WHK-OLD", purpose: "business", enabled: 1, consecutive_failures: 0, probe_failures: 0 })
    expect({ ...upgraded.prepare("SELECT id, kind, payload_json, acknowledged_at, acknowledged_by FROM agent_channel_webhook_alert WHERE id = ?").get("WHA-OLD") }).toEqual({ id: "WHA-OLD", kind: "auto_disabled", payload_json: '{"webhookId":"WHK-OLD"}', acknowledged_at: null, acknowledged_by: null })
    upgraded.close()
    const mutable = new DatabaseSync(file)
    expect(() => mutable.prepare("UPDATE agent_channel_webhook SET purpose = ? WHERE id = ?").run("unknown-purpose", "WHK-OLD")).toThrowError(/CHECK constraint failed/)
    expect(mutable.prepare("SELECT purpose FROM agent_channel_webhook WHERE id = ?").get("WHK-OLD")?.purpose).toBe("business")
    mutable.close()
  })
  it("migrates v23 to v24 adding an empty strict runtime approval table without altering webhook or identity rows", () => {
    const dir = tempDir()
    const file = join(dir, "matter.sqlite")
    const raw = new DatabaseSync(file)
    raw.exec(`PRAGMA application_id = ${String(MATTER_APPLICATION_ID)}`)
    raw.exec("BEGIN IMMEDIATE")
    for (const migration of MIGRATIONS.filter(entry => entry.version <= 23)) raw.exec(migration.sql)
    raw.exec("INSERT INTO matter_meta (singleton, version) VALUES (1, 23)")
    raw.prepare("INSERT INTO agent_channel_webhook (id, workspace_id, channel_id, url, events_json, secret, enabled, start_seq, last_scanned_seq, created_by, created_at, updated_at, purpose) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run("WHK-V23", "ws-1", "CHN-1", "https://hooks.example/alerts", '["*"]', "whsec_fixture", 1, 0, 0, "USR-1", 1, 1, "alerts")
    raw.exec("COMMIT")
    raw.close()
    const db = open(file); db.close()
    expect(readdirSync(dir).filter(name => name.startsWith("matter-pre-migration-v23-"))).toHaveLength(1)
    const upgraded = new DatabaseSync(file, { readOnly: true })
    expect(Number(upgraded.prepare("SELECT version FROM matter_meta WHERE singleton = 1").get()?.version)).toBe(33)
    expect({ ...upgraded.prepare("SELECT id, purpose FROM agent_channel_webhook WHERE id = ?").get("WHK-V23") }).toEqual({ id: "WHK-V23", purpose: "alerts" })
    expect(upgraded.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'agent_channel_approval'").get()?.sql).toContain("STRICT")
    expect(upgraded.prepare("SELECT name FROM pragma_table_info('agent_channel_approval') ORDER BY cid").all().map(row => String(row.name))).toEqual(["id", "workspace_id", "channel_id", "handoff_id", "lease_version", "client_request_id", "tool_call_id", "tool_kind", "tool_title", "status", "created_at", "expires_at", "decided_at", "decided_by"])
    expect(upgraded.prepare("SELECT count(*) AS count FROM agent_channel_approval").get()?.count).toBe(0)
    expect(upgraded.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'agent_channel_approval' AND name NOT LIKE 'sqlite_autoindex%' ORDER BY name").all().map(row => String(row.name))).toEqual(["channel_approval_channel_idx", "channel_approval_handoff_idx"])
    upgraded.close()
  })
})

describe("transactions", () => {
  it("commits a top-level write and notifies listeners with the outbox sequences", () => {
    const db = open()
    const seen: number[][] = []
    const stop = db.onCommitted(seqs => seen.push([...seqs]))

    db.transaction(tx => {
      tx.outbox.append({ type: "issue/created", entityKind: "issue", entityId: "ISS-1", actorId: "owner", at: 1 })
    })

    expect(seen).toHaveLength(1)
    expect(seen[0]).toHaveLength(1)
    stop()
    db.transaction(tx => {
      tx.outbox.append({ type: "issue/created", entityKind: "issue", entityId: "ISS-2", actorId: "owner", at: 2 })
    })
    expect(seen).toHaveLength(1)
    db.close()
  })

  it("rolls the whole transaction back when the body throws", () => {
    const db = open()
    expect(() => db.transaction(tx => {
      tx.activity.append({ entityKind: "issue", entityId: "ISS-1", event: "issue/created", actorId: "owner", at: 1, uid: "u1" })
      throw new Error("boom")
    })).toThrowError("boom")

    const rows = db.transaction(tx => tx.activity.list("issue", "ISS-1"))
    expect(rows).toEqual([])
    db.close()
  })

  it("keeps outer writes when a nested savepoint rolls back", () => {
    const db = open()
    db.transaction(tx => {
      tx.activity.append({ entityKind: "issue", entityId: "ISS-1", event: "issue/created", actorId: "owner", at: 1, uid: "outer" })
      try {
        db.transaction(inner => {
          inner.activity.append({ entityKind: "issue", entityId: "ISS-1", event: "issue/changed", actorId: "owner", at: 2, uid: "inner" })
          throw new Error("inner")
        })
      } catch {
        // the nested failure is expected; the outer transaction continues
      }
    })

    const uids = db.transaction(tx => tx.activity.list("issue", "ISS-1")).map(row => row.uid)
    expect(uids).toEqual(["outer"])
    db.close()
  })

  it("discards outbox rows written inside a rolled-back savepoint", () => {
    const db = open()
    const seen: number[][] = []
    db.onCommitted(seqs => seen.push([...seqs]))

    db.transaction(tx => {
      tx.outbox.append({ type: "issue/created", entityKind: "issue", entityId: "ISS-1", actorId: "owner", at: 1 })
      try {
        db.transaction(inner => {
          inner.outbox.append({ type: "issue/changed", entityKind: "issue", entityId: "ISS-1", actorId: "owner", at: 2 })
          throw new Error("inner")
        })
      } catch {
        // expected
      }
    })

    expect(seen).toHaveLength(1)
    expect(seen[0]).toHaveLength(1)
    expect(db.transaction(tx => tx.outbox.head())).toBe(1)
    db.close()
  })

  it("rejects a thenable transaction body so isolation cannot be broken", () => {
    const db = open()
    expect(() => db.transaction<unknown>(() => Promise.resolve(1))).toThrowError(
      expect.objectContaining({ code: "storage/transaction-async" }),
    )
    expect(db.transaction(tx => tx.outbox.head())).toBe(0)
    db.close()
  })

  it("fails every later call after close", () => {
    const db = open()
    db.close()
    expect(() => db.transaction(() => 1)).toThrowError(expect.objectContaining({ code: "storage/closed" }))
    expect(() => db.read(() => 1)).toThrowError(expect.objectContaining({ code: "storage/closed" }))
  })
})

describe("repositories", () => {
  it("allocates one number per entity kind and keeps separate counters", () => {
    const db = open()
    const numbers = db.transaction(tx => [
      tx.sequences.next("issue"),
      tx.sequences.next("issue"),
      tx.sequences.next("document"),
    ])
    expect(numbers).toEqual([1, 2, 1])
    db.close()
  })

  it("stores, reads, and expires idempotency results", () => {
    let clock = 1_000
    const db = open(undefined, () => clock)

    db.transaction(tx => tx.idempotency.put("issue.create", "req-1", "{\"id\":\"ISS-1\"}", clock))
    expect(db.transaction(tx => tx.idempotency.get("issue.create", "req-1"))).toBe("{\"id\":\"ISS-1\"}")

    clock += 8 * 24 * 60 * 60 * 1_000
    expect(db.transaction(tx => tx.idempotency.get("issue.create", "req-1"))).toBeUndefined()
    expect(db.transaction(tx => tx.idempotency.prune(clock))).toBe(1)
    db.close()
  })

  it("rejects a duplicate audit uid and returns rows in sequence order", () => {
    const db = open()
    db.transaction(tx => {
      tx.activity.append({ entityKind: "issue", entityId: "ISS-1", event: "issue/created", actorId: "owner", at: 1, uid: "u1" })
      tx.activity.append({ entityKind: "issue", entityId: "ISS-1", event: "issue/changed", actorId: "owner", at: 2, uid: "u2", payload: { from: 1, to: 2 } })
    })
    expect(() => db.transaction(tx => tx.activity.append({
      entityKind: "issue", entityId: "ISS-1", event: "issue/created", actorId: "owner", at: 3, uid: "u1",
    }))).toThrow()

    const rows = db.transaction(tx => tx.activity.list("issue", "ISS-1"))
    expect(rows.map(row => row.event)).toEqual(["issue/created", "issue/changed"])
    expect(rows[1]?.payload).toEqual({ from: 1, to: 2 })
    db.close()
  })

  it("returns the latest activity instant per entity independent of sequence order", () => {
    const db = open()
    expect(db.read(tx => tx.activity.latestAt("member", "USR-1"))).toBeUndefined()
    db.transaction(tx => {
      tx.activity.append({ entityKind: "member", entityId: "USR-1", event: "member/role-changed", actorId: "USR-1", at: 300, uid: "m1" })
      tx.activity.append({ entityKind: "member", entityId: "USR-1", event: "token/issued", actorId: "USR-1", at: 100, uid: "m2" })
      tx.activity.append({ entityKind: "member", entityId: "USR-1", event: "token/revoked", actorId: "USR-1", at: 200, uid: "m3" })
      tx.activity.append({ entityKind: "member", entityId: "USR-2", event: "agent/registered", actorId: "USR-1", at: 900, uid: "m4" })
      tx.activity.append({ entityKind: "issue", entityId: "USR-1", event: "issue/created", actorId: "USR-1", at: 950, uid: "m5" })
    })
    expect(db.read(tx => tx.activity.latestAt("member", "USR-1"))).toBe(300)
    expect(db.read(tx => tx.activity.latestAt("member", "USR-2"))).toBe(900)
    expect(db.read(tx => tx.activity.latestAt("member", "USR-404"))).toBeUndefined()
    db.close()
  })

  it("reads outbox rows after a cursor and keeps a batch id list in one row", () => {
    const db = open()
    db.transaction(tx => {
      tx.outbox.append({ type: "issue/created", entityKind: "issue", entityId: "ISS-1", actorId: "owner", at: 1, rev: 1 })
      tx.outbox.append({
        type: "issue/batch-moved",
        entityKind: "issue",
        entityId: "ISS-1",
        actorId: "owner",
        at: 2,
        ids: ["ISS-1", "ISS-2", "ISS-3"],
      })
    })

    const all = db.transaction(tx => tx.outbox.since(0))
    expect(all).toHaveLength(2)
    expect(all[1]?.ids).toEqual(["ISS-1", "ISS-2", "ISS-3"])
    expect(db.transaction(tx => tx.outbox.since(1))).toHaveLength(1)
    expect(db.transaction(tx => tx.outbox.head())).toBe(2)
    db.close()
  })
})

describe("search", () => {
  it("matches Chinese inside a body with the trigram path", () => {
    const db = open()
    db.transaction(tx => {
      tx.search.upsert({ entityKind: "document", entityId: "DOC-1", title: "架构", body: "重构计划与架构设计说明" })
      tx.search.upsert({ entityKind: "document", entityId: "DOC-2", title: "无关", body: "完全不同的内容" })
    })

    const hits = db.transaction(tx => tx.search.search("架构设"))
    expect(hits.map(hit => hit.entityId)).toEqual(["DOC-1"])
    db.close()
  })

  it("falls back to substring scan for one- and two-character queries", () => {
    const db = open()
    db.transaction(tx => {
      tx.search.upsert({ entityKind: "issue", entityId: "ISS-1", title: "登录", body: "登录页改造" })
    })

    expect(db.transaction(tx => tx.search.search("登录"))).toHaveLength(1)
    expect(db.transaction(tx => tx.search.search("百"))).toHaveLength(0)
    db.close()
  })

  it("filters by entity kind, replaces on re-upsert, and removes", () => {
    const db = open()
    db.transaction(tx => {
      tx.search.upsert({ entityKind: "issue", entityId: "ISS-1", title: "架构评审", body: "正文" })
      tx.search.upsert({ entityKind: "document", entityId: "DOC-1", title: "架构评审", body: "正文" })
    })

    expect(db.transaction(tx => tx.search.search("架构评审", { entityKind: "issue" }))).toHaveLength(1)

    db.transaction(tx => {
      tx.search.upsert({ entityKind: "issue", entityId: "ISS-1", title: "已改名", body: "正文" })
    })
    expect(db.transaction(tx => tx.search.search("架构评审", { entityKind: "issue" }))).toHaveLength(0)

    db.transaction(tx => tx.search.remove("document", "DOC-1"))
    expect(db.transaction(tx => tx.search.search("架构评审"))).toHaveLength(0)
    db.close()
  })

  it("returns nothing for a blank query and escapes LIKE wildcards", () => {
    const db = open()
    db.transaction(tx => {
      tx.search.upsert({ entityKind: "issue", entityId: "ISS-1", title: "100%", body: "完成度 100%" })
    })

    expect(db.transaction(tx => tx.search.search("   "))).toEqual([])
    expect(db.transaction(tx => tx.search.search("0%"))).toHaveLength(1)
    db.close()
  })
})

describe("backup", () => {
  it("writes a verifiable copy and keeps the live data intact", () => {
    const dir = tempDir()
    const db = open(join(dir, "matter.sqlite"))
    db.transaction(tx => {
      tx.activity.append({ entityKind: "issue", entityId: "ISS-1", event: "issue/created", actorId: "owner", at: 1, uid: "u1" })
    })

    const target = join(dir, "backups", "copy.sqlite")
    const result = db.backup(target)
    expect(result.path).toBe(target)
    expect(result.bytes).toBeGreaterThan(0)
    expect(db.integrity(target)).toBe("ok")

    const copy = new DatabaseSync(target, { readOnly: true })
    expect(copy.prepare("SELECT COUNT(*) AS count FROM activity").get()?.count).toBe(1)
    expect(Number(copy.prepare("PRAGMA application_id").get()?.application_id)).toBe(0x4d545233)
    copy.close()
    db.close()
  })

  it("refuses to overwrite an existing backup file", () => {
    const dir = tempDir()
    const db = open(join(dir, "matter.sqlite"))
    const target = join(dir, "copy.sqlite")
    db.backup(target)
    expect(() => db.backup(target)).toThrowError(expect.objectContaining({ code: "storage/backup-failed" }))
    db.close()
  })
})

describe("clock", () => {
  it("uses the injected clock for backup timestamps", () => {
    const db = open(undefined, () => 42)
    const result = db.backup(join(tempDir(), "copy.sqlite"))
    expect(result.at).toBe(42)
    db.close()
  })

  it("does not read the system clock when a clock is injected", () => {
    const spy = vi.spyOn(Date, "now")
    const db = open(undefined, () => 7)
    db.backup(join(tempDir(), "copy.sqlite"))
    expect(spy).not.toHaveBeenCalled()
    spy.mockRestore()
    db.close()
  })
})

describe("layout version 11 legacy milestone migration", () => {
  it("backfills project-owned milestones from issue text and leaves projectless markers read-only", () => {
    const dir = tempDir()
    const file = join(dir, "matter.sqlite")
    const raw = new DatabaseSync(file)
    raw.exec(`PRAGMA application_id = ${String(MATTER_APPLICATION_ID)}`)
    raw.exec("BEGIN IMMEDIATE")
    for (const migration of MIGRATIONS.filter(entry => entry.version <= 10)) raw.exec(migration.sql)
    raw.exec("INSERT INTO matter_meta (singleton, version) VALUES (1, 10)")
    raw.prepare("INSERT INTO project (id, workspace_id, key, title, status, rev, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, 1, 1)")
      .run("PRJ-1", "ws-1", "ONE", "One", "active")
    const issue = raw.prepare("INSERT INTO issue (id, workspace_id, project_id, title, status, issue_type, milestone, sort_key, created_by, rev, content_rev, created_at, updated_at) VALUES (?, 'ws-1', ?, ?, 'todo', 'task', ?, ?, 'mem-1', 1, 1, ?, 1)")
    issue.run("ISS-1", "PRJ-1", "A", " Beta ", "a", 10)
    issue.run("ISS-2", "PRJ-1", "B", "Beta", "b", 30)
    issue.run("ISS-3", "PRJ-1", "C", "Alpha", "c", 20)
    issue.run("ISS-4", null, "D", "External", "d", 5)
    issue.run("ISS-5", "PRJ-1", "E", null, "e", 40)
    raw.exec("COMMIT")
    raw.close()

    const db = open(file)
    db.close()
    const upgraded = new DatabaseSync(file, { readOnly: true })
    expect(Number(upgraded.prepare("SELECT version FROM matter_meta WHERE singleton = 1").get()?.version)).toBe(33)
    const milestones = upgraded.prepare("SELECT id, workspace_id, project_id, title, sort_key, blocks_json, md, rev, content_rev, created_by, created_at FROM project_milestone ORDER BY sort_key").all()
      .map(row => ({ ...row }))
    expect(milestones).toEqual([
      { id: "MIL-1", workspace_id: "ws-1", project_id: "PRJ-1", title: "Beta", sort_key: "0000001000", blocks_json: "[]", md: "", rev: 1, content_rev: 1, created_by: "mem-1", created_at: 10 },
      { id: "MIL-2", workspace_id: "ws-1", project_id: "PRJ-1", title: "Alpha", sort_key: "0000002000", blocks_json: "[]", md: "", rev: 1, content_rev: 1, created_by: "mem-1", created_at: 20 },
    ])
    const issues = upgraded.prepare("SELECT id, project_id, milestone, milestone_id FROM issue ORDER BY id").all()
      .map(row => ({ ...row }))
    expect(issues).toEqual([
      { id: "ISS-1", project_id: "PRJ-1", milestone: null, milestone_id: "MIL-1" },
      { id: "ISS-2", project_id: "PRJ-1", milestone: null, milestone_id: "MIL-1" },
      { id: "ISS-3", project_id: "PRJ-1", milestone: null, milestone_id: "MIL-2" },
      { id: "ISS-4", project_id: null, milestone: "External", milestone_id: null },
      { id: "ISS-5", project_id: "PRJ-1", milestone: null, milestone_id: null },
    ])
    expect({ ...upgraded.prepare("SELECT next_val FROM id_sequence WHERE workspace_id = 'ws-1' AND entity_kind = 'milestone'").get() }).toEqual({ next_val: 2 })
    upgraded.close()
  })

  it("migrates an existing channel-v24 database to v25 by adding main-line custom properties without losing approvals", () => {
    const dir = tempDir()
    const file = join(dir, "matter.sqlite")
    const raw = new DatabaseSync(file)
    raw.exec(`PRAGMA application_id = ${String(MATTER_APPLICATION_ID)}`)
    raw.exec("BEGIN IMMEDIATE")
    for (const migration of MIGRATIONS.filter(entry => entry.version <= 24)) raw.exec(migration.sql)
    raw.exec("INSERT INTO matter_meta (singleton, version) VALUES (1, 24)")
    raw.exec("DROP TABLE issue_property_value; DROP TABLE issue_property;")
    raw.prepare("INSERT INTO agent_channel_approval (id, workspace_id, channel_id, handoff_id, lease_version, client_request_id, status, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run("APR-1", "ws-1", "CHN-1", "DSP-1", 1, "req-1", "pending", 100, 12100)
    raw.exec("COMMIT")
    raw.close()
    const db = open(file)
    db.close()
    expect(readdirSync(dir).filter(name => name.startsWith("matter-pre-migration-v24-"))).toHaveLength(1)
    const upgraded = new DatabaseSync(file, { readOnly: true })
    expect(Number(upgraded.prepare("SELECT version FROM matter_meta WHERE singleton = 1").get()?.version)).toBe(33)
    const tables = upgraded.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(row => String((row as { name: string }).name))
    expect(tables).toEqual(expect.arrayContaining(["issue_property", "issue_property_value", "agent_channel_approval"]))
    expect({ ...upgraded.prepare("SELECT id, status, workspace_id FROM agent_channel_approval WHERE id = ?").get("APR-1") }).toEqual({ id: "APR-1", status: "pending", workspace_id: "ws-1" })
    expect(Number(upgraded.prepare("SELECT COUNT(*) AS n FROM issue_property").get()?.n)).toBe(0)
    upgraded.close()
  })


  it("migrates a v30 database to v31 adding document.labels_json and stays idempotent", () => {
    const dir = tempDir()
    const file = join(dir, "matter.sqlite")
    const raw = new DatabaseSync(file)
    raw.exec(`PRAGMA application_id = ${String(MATTER_APPLICATION_ID)}`)
    raw.exec("BEGIN IMMEDIATE")
    for (const migration of MIGRATIONS.filter(entry => entry.version <= 30)) raw.exec(migration.sql)
    raw.exec("INSERT INTO matter_meta (singleton, version) VALUES (1, 30)")
    raw.exec("COMMIT")
    raw.close()
    open(file).close()
    const upgraded = new DatabaseSync(file, { readOnly: true })
    expect(Number(upgraded.prepare("SELECT version FROM matter_meta WHERE singleton = 1").get()?.version)).toBe(33)
    const columns = upgraded.prepare("SELECT name FROM pragma_table_info('document')").all().map(row => String((row as { name: string }).name))
    expect(columns).toContain("labels_json")
    upgraded.close()
    open(file).close()
    const reopened = new DatabaseSync(file, { readOnly: true })
    expect(Number(reopened.prepare("SELECT version FROM matter_meta WHERE singleton = 1").get()?.version)).toBe(33)
    reopened.close()

    const fresh = join(tempDir(), "fresh.sqlite")
    open(fresh).close()
    const freshRaw = new DatabaseSync(fresh, { readOnly: true })
    expect(freshRaw.prepare("SELECT name FROM pragma_table_info('document')").all().map(row => String((row as { name: string }).name))).toContain("labels_json")
    freshRaw.close()
  })

  it("migrates v31 to v32: statuses, visibility, flat paths, relations and legacy parents", () => {
    const dir = tempDir()
    const file = join(dir, "matter.sqlite")
    const raw = new DatabaseSync(file)
    raw.exec(`PRAGMA application_id = ${String(MATTER_APPLICATION_ID)}`)
    raw.exec("BEGIN IMMEDIATE")
    for (const migration of MIGRATIONS.filter(entry => entry.version <= 31)) raw.exec(migration.sql)
    raw.exec("INSERT INTO matter_meta (singleton, version) VALUES (1, 31)")
    const insert = raw.prepare(`
      INSERT INTO document (id, workspace_id, parent_id, kind, source, path, sort_key, title, status, visibility, created_by, rev, content_rev, created_at, updated_at, labels_json)
      VALUES (?, 'ws-1', ?, ?, ?, ?, ?, ?, ?, ?, 'USR-1', 1, 1, 10, 10, ?)
    `)
    insert.run("DOC-1", null, "doc", "matter", "/DOC-1", "00000001", "父文档", null, "inherit", '["保留标签"]')
    insert.run("DOC-2", "DOC-1", "doc", "matter", "/DOC-1/DOC-2", "00000002", "子文档", "draft", "inherit", "[]")
    insert.run("DOC-3", "FOLDER-1", "doc", "matter", "/FOLDER-1/DOC-3", "00000003", "旧文件夹子页", "in_progress", "private", "[]")
    insert.run("DOC-4", "DOC-1", "doc", "repo", "/DOC-1/DOC-4", "00000004", "已否决", "rejected", "workspace", "[]")
    insert.run("DOC-5", "DOC-1", "doc", "matter", "/DOC-1/DOC-5", "00000005", "已归档", "done", "inherit", "[]")
    insert.run("DOC-6", null, "doc", "matter", "/DOC-6", "00000006", "未知状态", "mystery", "inherit", "[]")
    insert.run("FOLDER-1", null, "folder", "matter", "/FOLDER-1", "00000000", "旧文件夹", null, "inherit", "[]")
    raw.exec("COMMIT")
    raw.close()

    open(file).close()
    const upgraded = new DatabaseSync(file, { readOnly: true })
    expect(Number(upgraded.prepare("SELECT version FROM matter_meta WHERE singleton = 1").get()?.version)).toBe(33)
    const rows = upgraded.prepare("SELECT id, status, visibility, path, labels_json FROM document ORDER BY id").all() as Array<Record<string, unknown>>
    expect(rows.find(row => row.id === "DOC-1")).toMatchObject({ status: "proposed", visibility: "workspace", path: "/DOC-1", labels_json: '["保留标签"]' })
    expect(rows.find(row => row.id === "DOC-2")).toMatchObject({ status: "proposed", visibility: "workspace", path: "/DOC-2" })
    expect(rows.find(row => row.id === "DOC-3")).toMatchObject({ status: "implemented", visibility: "private" })
    expect(rows.find(row => row.id === "DOC-4")).toMatchObject({ status: "rejected", visibility: "workspace" })
    expect(rows.find(row => row.id === "DOC-5")).toMatchObject({ status: "archived", visibility: "workspace" })
    expect(rows.find(row => row.id === "DOC-6")).toMatchObject({ status: "proposed" })
    const relations = upgraded.prepare("SELECT source_id, target_id, relation_type, origin, created_by FROM entity_relation ORDER BY target_id").all() as Array<Record<string, unknown>>
    expect(relations).toEqual([
      { source_id: "DOC-1", target_id: "DOC-2", relation_type: "related", origin: "legacy_parent", created_by: "USR-1" },
      { source_id: "DOC-1", target_id: "DOC-4", relation_type: "related", origin: "legacy_parent", created_by: "USR-1" },
      { source_id: "DOC-1", target_id: "DOC-5", relation_type: "related", origin: "legacy_parent", created_by: "USR-1" },
    ])
    const columns = upgraded.prepare("SELECT name FROM pragma_table_info('document')").all().map(row => String((row as { name: string }).name))
    expect(columns).toContain("parent_id")
    upgraded.close()
    open(file).close()
  })

  it("migrates v32 to v33 adding document.repo_modified_at without touching existing rows", () => {
    const dir = tempDir()
    const file = join(dir, "matter.sqlite")
    const raw = new DatabaseSync(file)
    raw.exec(`PRAGMA application_id = ${String(MATTER_APPLICATION_ID)}`)
    raw.exec("BEGIN IMMEDIATE")
    for (const migration of MIGRATIONS.filter(entry => entry.version <= 32)) raw.exec(migration.sql)
    raw.exec("INSERT INTO matter_meta (singleton, version) VALUES (1, 32)")
    const insert = raw.prepare(`
      INSERT INTO document (id, workspace_id, kind, source, repo_id, repo_path, path, sort_key, title, status, visibility, created_by, rev, content_rev, created_at, updated_at)
      VALUES (?, 'ws-1', 'doc', 'repo', 'matter-v3', 'docs/architecture.md', ?, ?, ?, 'implemented', 'workspace', 'USR-1', 1, 1, 10, 20)
    `)
    insert.run("DOC-1", "/DOC-1", "00000001", "架构")
    raw.exec("COMMIT")
    raw.close()

    open(file).close()
    const upgraded = new DatabaseSync(file, { readOnly: true })
    expect(Number(upgraded.prepare("SELECT version FROM matter_meta WHERE singleton = 1").get()?.version)).toBe(33)
    const columns = upgraded.prepare("SELECT name FROM pragma_table_info('document')").all().map(row => String((row as { name: string }).name))
    expect(columns).toContain("repo_modified_at")
    expect({ ...upgraded.prepare("SELECT id, repo_path, created_at, updated_at, repo_modified_at FROM document WHERE id = 'DOC-1'").get() })
      .toEqual({ id: "DOC-1", repo_path: "docs/architecture.md", created_at: 10, updated_at: 20, repo_modified_at: null })
    upgraded.close()
  })
})
