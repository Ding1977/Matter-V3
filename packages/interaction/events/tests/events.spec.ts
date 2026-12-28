import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { createEventStream, eventOf, EventError, rebuildTimeline, listTimeline } from "../src/index.ts"
import { openMatterDb } from "@matter/storage-sqlite"
import type { MatterDb, OutboxRow } from "@matter/storage"

const dirs: string[] = []

/**
 * Open a fresh database.
 * @returns the handle.
 */
function host(): MatterDb {
  const dir = mkdtempSync(join(tmpdir(), "matter-events-"))
  dirs.push(dir)
  return openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: "default" })
}

/**
 * One outbox row with sensible defaults.
 * @param overrides - fields to change.
 * @returns the row.
 */
function row(overrides: Partial<OutboxRow> = {}): OutboxRow {
  return {
    seq: 1,
    type: "issue/changed",
    entityKind: "issue",
    entityId: "ISS-1",
    rev: 2,
    actorId: "USR-1",
    at: 1_000,
    ...overrides,
  }
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("event shape", () => {
  it("wraps a handler's field map into patch.fields", () => {
    const event = eventOf(row({ payload: { status: "done" } }))
    expect(event.patch).toEqual({ fields: { status: { from: undefined, to: "done" } } })
  })

  it("passes the three protocol keys through unchanged", () => {
    const event = eventOf(row({ payload: { fields: { title: { from: "a", to: "b" } }, invalidate: ["issue:ISS-1"] } }))
    expect(event.patch).toEqual({ fields: { title: { from: "a", to: "b" } }, invalidate: ["issue:ISS-1"] })
  })

  it("merges batch ids into the patch", () => {
    const event = eventOf(row({ ids: ["ISS-1", "ISS-2"], payload: { status: "done" } }))
    expect(event.patch?.ids).toEqual(["ISS-1", "ISS-2"])
    expect(event.patch?.fields).toBeDefined()
  })

  it("rejects a payload carrying a body", () => {
    expect(() => eventOf(row({ payload: { md: "## 正文" } }))).toThrow(EventError)
  })

  it("rejects a nested full record", () => {
    expect(() => eventOf(row({ payload: { issue: { blocksJson: "[]" } } }))).toThrow(/may not leave the server/)
  })

  it("rejects credentials in payloads", () => {
    expect(() => eventOf(row({ payload: { passwordHash: "x" } }))).toThrow(EventError)
  })

  it("rejects an oversized payload", () => {
    expect(() => eventOf(row({ payload: { note: "x".repeat(20_000) } }))).toThrow(/limit is/)
  })

  it("keeps an unknown type usable so old clients can ignore it", () => {
    const event = eventOf(row({ type: "cycle/closed" }))
    expect(event.type).toBe("cycle/closed")
  })
})

describe("subscriber cursor", () => {
  it("gives two subscribers independent positions", () => {
    const db = host()
    const stream = createEventStream(db)
    db.transaction((tx) => {
      tx.outbox.append({ type: "issue/created", entityKind: "issue", entityId: "ISS-1", actorId: "USR-1", at: 1 })
      tx.outbox.append({ type: "issue/changed", entityKind: "issue", entityId: "ISS-1", actorId: "USR-1", at: 2 })
      tx.outbox.append({ type: "issue/changed", entityKind: "issue", entityId: "ISS-2", actorId: "USR-2", at: 3 })
    })

    const first = stream.poll({ since: 0 })
    expect(first.events).toHaveLength(3)
    expect(first.next).toBe(3)

    stream.poll({ since: first.next })
    const second = stream.poll({ since: 1 })
    expect(second.events.map((event) => event.seq)).toEqual([2, 3])
    expect(second.next).toBe(3)
    db.close()
  })

  it("resumes from the last cursor without replaying", () => {
    const db = host()
    const stream = createEventStream(db)
    db.transaction((tx) => {
      tx.outbox.append({ type: "issue/created", entityKind: "issue", entityId: "ISS-1", actorId: "USR-1", at: 1 })
    })
    const first = stream.poll({ since: 0 })
    db.transaction((tx) => {
      tx.outbox.append({ type: "issue/changed", entityKind: "issue", entityId: "ISS-1", actorId: "USR-1", at: 2 })
    })
    const second = stream.poll({ since: first.next })
    expect(second.events.map((event) => event.seq)).toEqual([2])
    db.close()
  })

  it("returns an empty batch with an unchanged cursor when nothing happened", () => {
    const db = host()
    const stream = createEventStream(db)
    const batch = stream.poll({ since: 7 })
    expect(batch).toEqual({ events: [], next: 7, reset: false })
    db.close()
  })

  it("reports reset when the cursor fell below retention", () => {
    const db = host()
    const stream = createEventStream(db)
    db.transaction((tx) => {
      for (let index = 1; index <= 5; index += 1) {
        tx.outbox.append({ type: "issue/changed", entityKind: "issue", entityId: `ISS-${String(index)}`, actorId: "USR-1", at: index * 10 })
      }
    })
    // Drop the first three events; a subscriber that saw only seq 1 has lost seq 2-3.
    expect(db.transaction((tx) => tx.outbox.prune(31))).toBe(3)

    const stale = stream.poll({ since: 1 })
    expect(stale).toEqual({ events: [], next: 0, reset: true })

    const recovered = stream.poll({ since: stale.next })
    expect(recovered.reset).toBe(false)
    expect(recovered.events.map((event) => event.seq)).toEqual([4, 5])
    expect(recovered.next).toBe(5)

    const contiguous = stream.poll({ since: 3 })
    expect(contiguous.reset).toBe(false)
    expect(contiguous.events).toHaveLength(2)
    db.close()
  })

  it("exposes the head cursor", () => {
    const db = host()
    const stream = createEventStream(db)
    expect(stream.head()).toBe(0)
    db.transaction((tx) => {
      tx.outbox.append({ type: "issue/created", entityKind: "issue", entityId: "ISS-1", actorId: "USR-1", at: 1 })
    })
    expect(stream.head()).toBe(1)
    db.close()
  })
})

describe("activity timeline projection", () => {
  it("projects activity rows with their source identity", () => {
    const db = host()
    db.transaction((tx) => {
      tx.activity.append({ entityKind: "issue", entityId: "ISS-1", event: "issue/created", actorId: "USR-1", at: 10, uid: "u1" })
      tx.activity.append({ entityKind: "issue", entityId: "ISS-1", event: "issue/changed", actorId: "USR-2", at: 20, uid: "u2" })
    })
    const rebuilt = rebuildTimeline(db, "default")
    expect(rebuilt.inserted).toBe(2)

    const entries = listTimeline(db, { subjectKind: "issue", subjectId: "ISS-1" })
    expect(entries.map((entry) => entry.kind)).toEqual(["issue/created", "issue/changed"])
    expect(entries.every((entry) => entry.sourceKind === "activity")).toBe(true)
    expect(entries.every((entry) => entry.sourceId !== "")).toBe(true)
    db.close()
  })

  it("is idempotent: a second rebuild does not duplicate history", () => {
    const db = host()
    db.transaction((tx) => {
      tx.activity.append({ entityKind: "issue", entityId: "ISS-1", event: "issue/created", actorId: "USR-1", at: 10, uid: "u1" })
    })
    rebuildTimeline(db, "default")
    const second = rebuildTimeline(db, "default")
    expect(second.inserted).toBe(1)
    expect(listTimeline(db, { subjectKind: "issue", subjectId: "ISS-1" })).toHaveLength(1)
    db.close()
  })

  it("repairs a corrupted projection", () => {
    const db = host()
    db.transaction((tx) => {
      tx.activity.append({ entityKind: "issue", entityId: "ISS-1", event: "issue/created", actorId: "USR-1", at: 10, uid: "u1" })
    })
    rebuildTimeline(db, "default")
    // A bogus entry with a source that no activity row backs.
    db.transaction((tx) => {
      tx.timeline.insert({
        workspaceId: "default", subjectKind: "issue", subjectId: "ISS-1", kind: "issue/from-nowhere",
        actorId: "USR-9", at: 0, visibility: "workspace", sourceKind: "activity", sourceId: "999",
      })
    })
    expect(listTimeline(db, { subjectKind: "issue", subjectId: "ISS-1" })).toHaveLength(2)

    rebuildTimeline(db, "default")
    const entries = listTimeline(db, { subjectKind: "issue", subjectId: "ISS-1" })
    expect(entries).toHaveLength(1)
    expect(entries[0]?.kind).toBe("issue/created")
    db.close()
  })

  it("scopes rebuilds to one workspace", () => {
    const db = host()
    db.transaction((tx) => {
      tx.activity.append({ entityKind: "issue", entityId: "ISS-1", event: "issue/created", actorId: "USR-1", at: 10, uid: "u1" })
    })
    expect(rebuildTimeline(db, "other").inserted).toBe(0)
    expect(listTimeline(db, { subjectKind: "issue", subjectId: "ISS-1" })).toHaveLength(0)
    db.close()
  })

  it("keeps bot step and report activity rows with their payload across a rebuild", () => {
    const db = host()
    const stepPayload = {
      sourceKind: "dsh-todo", sourceId: "sess-1:1:0", content: "读代码", status: "active",
      sessionId: "sess-1", seq: 9, index: 0, at: 1_000, progress: { done: 0, total: 2 },
    }
    const reportPayload = {
      sourceKind: "dsh-report", sourceId: "wr_1:3", summary: "done", status: "succeeded",
      workerRunId: "wr_1", sessionId: "sess-1", at: 1_100, evidence: [{ kind: "file", ref: "a.ts" }],
    }
    db.transaction((tx) => {
      tx.activity.append({ entityKind: "issue", entityId: "ISS-1", event: "bots/step", actorId: "dsh:sess-1", at: 1_000, uid: "bots:step:sess-1:1:0", payload: stepPayload })
      tx.activity.append({ entityKind: "issue", entityId: "ISS-1", event: "bots/report", actorId: "dsh:sess-1", at: 1_100, uid: "bots:report:wr_1:3", payload: reportPayload })
    })
    rebuildTimeline(db, "default")
    // A second rebuild replays over the same rows and must not lose or duplicate them.
    rebuildTimeline(db, "default")
    const entries = listTimeline(db, { subjectKind: "issue", subjectId: "ISS-1" })
    expect(entries.map((entry) => entry.kind)).toEqual(["bots/step", "bots/report"])
    expect(entries[0]?.payload).toEqual(stepPayload)
    expect(entries[1]?.payload).toEqual(reportPayload)
    expect(entries.every((entry) => entry.sourceKind === "activity")).toBe(true)
    db.close()
  })

  it("pages through more activity than one batch", () => {
    const db = host()
    db.transaction((tx) => {
      for (let index = 1; index <= 600; index += 1) {
        tx.activity.append({
          entityKind: "issue", entityId: "ISS-1", event: "issue/changed", actorId: "USR-1", at: index, uid: `u${String(index)}`,
        })
      }
    })
    expect(rebuildTimeline(db, "default").inserted).toBe(600)
    expect(listTimeline(db, { subjectKind: "issue", subjectId: "ISS-1", limit: 1000 })).toHaveLength(600)
    db.close()
  })
})

describe("event visibility filter", () => {
  it("drops hidden events but advances the cursor over them", () => {
    const db = host()
    const stream = createEventStream(db)
    db.transaction((tx) => {
      tx.outbox.append({ type: "issue/changed", entityKind: "issue", entityId: "ISS-1", actorId: "USR-1", at: 1 })
      tx.outbox.append({ type: "issue/changed", entityKind: "issue", entityId: "ISS-2", actorId: "USR-1", at: 2 })
      tx.outbox.append({ type: "issue/changed", entityKind: "issue", entityId: "ISS-3", actorId: "USR-1", at: 3 })
    })

    const batch = stream.poll({ since: 0, visible: (event) => event.entity.id !== "ISS-2" })
    expect(batch.events.map((event) => event.entity.id)).toEqual(["ISS-1", "ISS-3"])
    // The hidden event was still consumed: the next poll starts after it, so it
    // never reappears and newer events stay reachable.
    expect(batch.next).toBe(3)
    expect(stream.poll({ since: batch.next }).events).toHaveLength(0)
    db.close()
  })

  it("returns an empty batch when everything is hidden", () => {
    const db = host()
    const stream = createEventStream(db)
    db.transaction((tx) => {
      tx.outbox.append({ type: "issue/changed", entityKind: "issue", entityId: "ISS-1", actorId: "USR-1", at: 1 })
    })
    const batch = stream.poll({ since: 0, visible: () => false })
    expect(batch.events).toEqual([])
    expect(batch.next).toBe(1)
    db.close()
  })

  it("keeps the previous behaviour when no filter is given", () => {
    const db = host()
    const stream = createEventStream(db)
    db.transaction((tx) => {
      tx.outbox.append({ type: "issue/changed", entityKind: "issue", entityId: "ISS-1", actorId: "USR-1", at: 1 })
      tx.outbox.append({ type: "issue/changed", entityKind: "issue", entityId: "ISS-2", actorId: "USR-1", at: 2 })
    })
    expect(stream.poll({ since: 0 }).events).toHaveLength(2)
    db.close()
  })
})
