import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { afterEach, describe, expect, it, vi } from "vitest"
import { openMatterDb } from "../src/index.ts"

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
    expect(Number(raw.prepare("SELECT version FROM matter_meta WHERE singleton = 1").get()?.version)).toBe(9)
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
    open(file).close()

    const raw = new DatabaseSync(file)
    raw.exec("UPDATE matter_meta SET version = 0 WHERE singleton = 1")
    raw.close()

    const db = open(file)
    db.close()
    const backups = readdirSync(dir).filter(name => name.startsWith("matter-pre-migration-v0-"))
    expect(backups).toHaveLength(1)
    expect(existsSync(join(dir, backups[0] ?? ""))).toBe(true)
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
