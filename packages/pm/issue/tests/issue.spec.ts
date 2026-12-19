import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { openMatterDb } from "@matter/storage-sqlite"
import type { ActorContext, MatterDb } from "@matter/storage"
import { createDocument } from "@matter/document"
import {
  createIssue,
  getIssue,
  linkDocument,
  listIssues,
  restoreIssue,
  setAssignees,
  setIssueStatus,
  trashIssue,
  unlinkDocument,
  updateIssue,
  updateIssueContent,
} from "../src/index.ts"

const dirs: string[] = []
let counter = 0
const actor: ActorContext = { kind: "member", actorId: "mem-1", workspaceId: "ws-1" }
const request = () => `req-${String(++counter)}`

/** Walk a fresh issue through the legal gates up to in_review. */
function walkToReview(handle: MatterDb, issueId: string, baseRev: number): ReturnType<typeof setIssueStatus> {
  let current = setIssueStatus(handle, actor, { issueId, baseRev, status: "todo" })
  current = setIssueStatus(handle, actor, { issueId, baseRev: current.rev, status: "in_progress" })
  return setIssueStatus(handle, actor, { issueId, baseRev: current.rev, status: "in_review" })
}

function db(): MatterDb {
  const dir = mkdtempSync(join(tmpdir(), "matter-issue-"))
  dirs.push(dir)
  return openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: actor.workspaceId })
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("createIssue", () => {
  it("writes fields and body in one transaction", () => {
    const handle = db()
    const issue = createIssue(handle, actor, {
      requestId: request(),
      title: "接入登录",
      issueType: "feature",
      priority: "p1",
      areas: ["pm"],
      assignees: ["mem-1", "agent-1"],
      md: "## 背景\n\n正文",
    })

    expect(issue.id).toBe("ISS-1")
    expect(issue.status).toBe("backlog")
    expect(issue.md).toBe("## 背景\n\n正文")
    expect(issue.blocks).toHaveLength(2)

    const view = getIssue(handle, "ws-1", issue.id)
    expect(view.assignees).toEqual(["mem-1", "agent-1"])
    const outbox = handle.read(tx => tx.outbox.since(0))
    expect(outbox.map(entry => entry.type)).toEqual(["issue/created"])
    handle.close()
  })

  it("replays a repeated request id and rejects an unknown type", () => {
    const handle = db()
    const id = request()
    const first = createIssue(handle, actor, { requestId: id, title: "a", issueType: "bug" })
    const second = createIssue(handle, actor, { requestId: id, title: "a", issueType: "bug" })
    expect(second.id).toBe(first.id)
    expect(listIssues(handle, "ws-1")).toHaveLength(1)

    expect(() => createIssue(handle, actor, { requestId: request(), title: "b", issueType: "epic" as never }))
      .toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))
    handle.close()
  })

  it("rejects a body that carries both channels", () => {
    const handle = db()
    expect(() => createIssue(handle, actor, {
      requestId: request(), title: "a", issueType: "task", md: "x", blocks: [],
    })).toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))
    handle.close()
  })
})

describe("content and fields", () => {
  it("keeps metadata and content revisions independent", () => {
    const handle = db()
    const issue = createIssue(handle, actor, { requestId: request(), title: "旧标题", issueType: "task" })
    const renamed = updateIssue(handle, actor, { issueId: issue.id, baseRev: issue.rev, patch: { title: "新标题" } })
    expect(renamed.rev).toBe(2)
    expect(renamed.contentRev).toBe(1)

    const written = updateIssueContent(handle, actor, { issueId: issue.id, baseContentRev: 1, channel: { md: "正文" } })
    expect(written.contentRev).toBe(2)
    expect(written.rev).toBe(2)
    expect(written.md).toBe("正文")
    handle.close()
  })

  it("creates with a start date and updates issue type and start date", () => {
    const handle = db()
    const issue = createIssue(handle, actor, {
      requestId: request(), title: "排期", issueType: "task", startDate: "2026-12-01",
    })
    expect(issue.startDate).toBe("2026-12-01")
    const updated = updateIssue(handle, actor, {
      issueId: issue.id,
      baseRev: issue.rev,
      patch: { issueType: "bug", startDate: "2026-12-02" },
    })
    expect(updated.issueType).toBe("bug")
    expect(updated.startDate).toBe("2026-12-02")
    const cleared = updateIssue(handle, actor, {
      issueId: issue.id, baseRev: updated.rev, patch: { startDate: null },
    })
    expect(cleared.startDate).toBeUndefined()
    handle.close()
  })

  it("refuses a stale content revision and an empty patch", () => {
    const handle = db()
    const issue = createIssue(handle, actor, { requestId: request(), title: "a", issueType: "task" })
    updateIssueContent(handle, actor, { issueId: issue.id, baseContentRev: 1, channel: { md: "x" } })
    expect(() => updateIssueContent(handle, actor, { issueId: issue.id, baseContentRev: 1, channel: { md: "y" } }))
      .toThrowError(expect.objectContaining({ code: "storage/conflict" }))
    expect(() => updateIssue(handle, actor, { issueId: issue.id, baseRev: 1, patch: {} }))
      .toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))
    handle.close()
  })
})

describe("assignees", () => {
  it("replaces the set, de-duplicates, and clears with an empty list", () => {
    const handle = db()
    const issue = createIssue(handle, actor, { requestId: request(), title: "a", issueType: "task" })
    expect(setAssignees(handle, actor, { issueId: issue.id, memberIds: ["mem-2", "mem-2", "agent-1"] }))
      .toEqual(["mem-2", "agent-1"])
    expect(setAssignees(handle, actor, { issueId: issue.id, memberIds: [] })).toEqual([])
    handle.close()
  })
})

describe("status transitions and gates", () => {
  it("starts normal creates in backlog, allows explicit ready todo, and rejects non-initial active states", () => {
    const handle = db()
    const first = createIssue(handle, actor, { requestId: request(), title: "a", issueType: "task" })
    expect(first.status).toBe("backlog")
    const ready = createIssue(handle, actor, { requestId: request(), title: "b", issueType: "task", status: "todo" })
    expect(ready.status).toBe("todo")
    expect(() => createIssue(handle, actor, {
      requestId: request(), title: "c", issueType: "task", status: "in_progress",
    })).toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))
    handle.close()
  })

  it("rejects skips without writing activity or outbox", () => {
    const handle = db()
    const issue = createIssue(handle, actor, { requestId: request(), title: "跳关", issueType: "task" })
    const before = handle.read(tx => ({ head: tx.outbox.head(), activities: tx.activity.list("issue", issue.id, 100).length }))
    expect(() => setIssueStatus(handle, actor, { issueId: issue.id, baseRev: issue.rev, status: "in_progress" }))
      .toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))
    const after = handle.read(tx => ({ head: tx.outbox.head(), activities: tx.activity.list("issue", issue.id, 100).length, stored: tx.issues.get(issue.id) }))
    expect(after.head).toBe(before.head)
    expect(after.activities).toBe(before.activities)
    expect(after.stored?.rev).toBe(issue.rev)
    handle.close()
  })

  it("treats a repeated status write as a no-op even with a stale revision", () => {
    const handle = db()
    const issue = createIssue(handle, actor, { requestId: request(), title: "同态", issueType: "task" })
    const head = handle.read(tx => tx.outbox.head())
    const same = setIssueStatus(handle, actor, { issueId: issue.id, baseRev: 999, status: "backlog" })
    expect(same.rev).toBe(issue.rev)
    expect(handle.read(tx => tx.outbox.head())).toBe(head)
    handle.close()
  })

  it("writes canonical status events and fills startDate once on first in_progress", () => {
    const handle = db()
    const issue = createIssue(handle, actor, { requestId: request(), title: "开工", issueType: "task" })
    const ready = setIssueStatus(handle, actor, { issueId: issue.id, baseRev: issue.rev, status: "todo" })
    const started = setIssueStatus(handle, actor, { issueId: issue.id, baseRev: ready.rev, status: "in_progress" }, { now: () => Date.UTC(2026, 11, 19, 8) })
    expect(started.startDate).toBe("2026-12-19")
    const rows = handle.read(tx => tx.outbox.since(0)).filter(row => row.type === "issue/status")
    expect(rows.at(-1)?.payload).toEqual({ fields: { status: { from: "todo", to: "in_progress" } } })
    const activities = handle.read(tx => tx.activity.list("issue", issue.id, 100)).filter(row => row.event === "issue/status")
    expect(activities.at(-1)?.payload).toEqual({ fields: { status: { from: "todo", to: "in_progress" } } })
    const back = setIssueStatus(handle, actor, { issueId: issue.id, baseRev: started.rev, status: "todo" }, { now: () => Date.UTC(2027, 0, 1) })
    const again = setIssueStatus(handle, actor, { issueId: issue.id, baseRev: back.rev, status: "in_progress" }, { now: () => Date.UTC(2027, 1, 1) })
    expect(again.startDate).toBe("2026-12-19")
    handle.close()
  })

  it("preserves explicit startDate and only permits terminal reopen to backlog", () => {
    const handle = db()
    const issue = createIssue(handle, actor, { requestId: request(), title: "重开", issueType: "task", status: "todo", startDate: "2026-12-01" })
    const started = setIssueStatus(handle, actor, { issueId: issue.id, baseRev: issue.rev, status: "in_progress" }, { now: () => Date.UTC(2026, 11, 19) })
    expect(started.startDate).toBe("2026-12-01")
    const review = setIssueStatus(handle, actor, { issueId: issue.id, baseRev: started.rev, status: "in_review" })
    const done = setIssueStatus(handle, actor, { issueId: issue.id, baseRev: review.rev, status: "done", noDeliverableReason: "无交付物" })
    expect(done.status).toBe("done")
    expect(() => setIssueStatus(handle, actor, { issueId: issue.id, baseRev: done.rev, status: "todo" }))
      .toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))
    const reopened = setIssueStatus(handle, actor, { issueId: issue.id, baseRev: done.rev, status: "backlog" })
    expect(reopened.status).toBe("backlog")
    expect(reopened.noDeliverableReason).toBe("无交付物")
    handle.close()
  })
})

describe("close gate", () => {
  it("refuses to close without a deliverable or a recorded reason", () => {
    const handle = db()
    const issue = createIssue(handle, actor, { requestId: request(), title: "a", issueType: "task" })
    const review = walkToReview(handle, issue.id, issue.rev)
    expect(() => setIssueStatus(handle, actor, { issueId: issue.id, baseRev: review.rev, status: "done" }))
      .toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))
    handle.close()
  })

  it("closes once a deliverable link exists", () => {
    const handle = db()
    const issue = createIssue(handle, actor, { requestId: request(), title: "a", issueType: "task" })
    const doc = createDocument(handle, actor, { requestId: request(), kind: "doc", source: "matter", title: "交付" })
    const linked = linkDocument(handle, actor, { issueId: issue.id, documentId: doc.id, role: "deliverable" })
    const review = walkToReview(handle, issue.id, issue.rev + 1)
    void linked
    const closed = setIssueStatus(handle, actor, { issueId: issue.id, baseRev: review.rev, status: "done" })
    expect(closed.status).toBe("done")
    handle.close()
  })

  it("closes once a no-deliverable reason is recorded, and rejects a non-deliverable role", () => {
    const handle = db()
    const first = createIssue(handle, actor, { requestId: request(), title: "a", issueType: "task" })
    const firstReview = walkToReview(handle, first.id, first.rev)
    const closed = setIssueStatus(handle, actor, {
      issueId: first.id, baseRev: firstReview.rev, status: "done", noDeliverableReason: "只改配置，无文档产出",
    })
    expect(closed.status).toBe("done")
    expect(closed.noDeliverableReason).toBe("只改配置，无文档产出")

    const second = createIssue(handle, actor, { requestId: request(), title: "b", issueType: "task" })
    const doc = createDocument(handle, actor, { requestId: request(), kind: "doc", source: "matter", title: "参考" })
    linkDocument(handle, actor, { issueId: second.id, documentId: doc.id, role: "reference" })
    const secondReview = walkToReview(handle, second.id, second.rev + 1)
    expect(() => setIssueStatus(handle, actor, { issueId: second.id, baseRev: secondReview.rev, status: "done" }))
      .toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))
    handle.close()
  })

  it("rejects an unknown status and unlinks by role", () => {
    const handle = db()
    const issue = createIssue(handle, actor, { requestId: request(), title: "a", issueType: "task" })
    expect(() => setIssueStatus(handle, actor, { issueId: issue.id, baseRev: 1, status: "blocked" as never }))
      .toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))

    const doc = createDocument(handle, actor, { requestId: request(), kind: "doc", source: "matter", title: "交付" })
    linkDocument(handle, actor, { issueId: issue.id, documentId: doc.id, role: "deliverable" })
    const review = walkToReview(handle, issue.id, issue.rev + 1)
    expect(unlinkDocument(handle, actor, { issueId: issue.id, documentId: doc.id, role: "deliverable" })).toBe(true)
    expect(unlinkDocument(handle, actor, { issueId: issue.id, documentId: doc.id, role: "deliverable" })).toBe(false)
    expect(() => setIssueStatus(handle, actor, { issueId: issue.id, baseRev: review.rev + 1, status: "done" }))
      .toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))
    handle.close()
  })
})

describe("links and trash", () => {
  it("refuses to link a missing document and accepts every declared role", () => {
    const handle = db()
    const issue = createIssue(handle, actor, { requestId: request(), title: "a", issueType: "task" })
    expect(() => linkDocument(handle, actor, { issueId: issue.id, documentId: "DOC-404", role: "spec" }))
      .toThrowError(expect.objectContaining({ code: "storage/not-found" }))

    const doc = createDocument(handle, actor, { requestId: request(), kind: "doc", source: "matter", title: "规格" })
    linkDocument(handle, actor, { issueId: issue.id, documentId: doc.id, role: "spec" })
    expect(getIssue(handle, "ws-1", issue.id).links.map(link => link.role)).toEqual(["spec"])
    handle.close()
  })

  it("trashes and restores, dropping the item from the live list and the index", () => {
    const handle = db()
    const issue = createIssue(handle, actor, { requestId: request(), title: "可删", issueType: "task" })
    trashIssue(handle, actor, { issueId: issue.id })

    expect(listIssues(handle, "ws-1")).toEqual([])
    expect(handle.read(tx => tx.search.search("可删"))).toEqual([])
    expect(() => getIssue(handle, "ws-1", issue.id)).toThrowError(expect.objectContaining({ code: "storage/not-found" }))

    const restored = restoreIssue(handle, actor, { issueId: issue.id })
    expect(restored.deletedAt).toBeUndefined()
    expect(listIssues(handle, "ws-1")).toHaveLength(1)
    expect(handle.read(tx => tx.search.search("可删"))).toHaveLength(1)
    handle.close()
  })
})
