import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { openMatterDb } from "@matter/storage-sqlite"
import { createDocument } from "@matter/document"
import type { ActorContext, MatterDb } from "@matter/storage"
import { IssueService } from "../src/index.ts"

const dirs: string[] = []
const actor: ActorContext = { kind: "owner", actorId: "owner", workspaceId: "ws-1" }
const caller = { actor }

function db(): MatterDb {
  const dir = mkdtempSync(join(tmpdir(), "matter-issue-controller-"))
  dirs.push(dir)
  return openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: actor.workspaceId })
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("IssueService", () => {
  it("creates with fields and body, then serves detail and editor reads", () => {
    const handle = db()
    const service = new IssueService(handle)
    const created = service.create(caller, {
      requestId: "r1",
      title: "接入登录",
      issueType: "feature",
      priority: "p1",
      areas: ["pm"],
      assignees: ["owner"],
      md: "## 背景",
    })

    expect(created).toMatchObject({ id: "ISS-1", status: "todo", issueType: "feature", priority: "p1" })
    const detail = service.get(caller, created.id)
    expect(detail.assignees).toEqual(["owner"])
    expect(detail.links).toEqual([])

    const editor = service.getForEditor(caller, created.id)
    expect(editor.md).toBe("## 背景")
    expect(JSON.parse(editor.blocksJson)).toHaveLength(1)
    handle.close()
  })

  it("round-trips startDate and issueType through create and update", () => {
    const handle = db()
    const service = new IssueService(handle)
    const created = service.create(caller, {
      requestId: "r1", title: "兼容字段", issueType: "task", startDate: "2026-12-01",
    })
    expect(created.startDate).toBe("2026-12-01")
    const updated = service.update(caller, {
      issueId: created.id,
      baseRev: created.rev,
      patch: { issueType: "bug", startDate: "2026-12-03" },
    })
    expect(updated.issueType).toBe("bug")
    expect(updated.startDate).toBe("2026-12-03")
    handle.close()
  })

  it("never exposes the block tree on the non-editor read", () => {
    const handle = db()
    const service = new IssueService(handle)
    const created = service.create(caller, { requestId: "r1", title: "a", issueType: "task", md: "正文" })

    const listJson = JSON.stringify(service.list(caller))
    const detailJson = JSON.stringify(service.get(caller, created.id))
    const wire = JSON.stringify(created)
    for (const payload of [listJson, detailJson, wire]) {
      expect(payload).not.toContain("blocks")
      expect(payload).not.toContain("blocksJson")
    }
    expect(service.getForEditor(caller, created.id)).toHaveProperty("blocksJson")
    handle.close()
  })

  it("writes the body through one channel and rejects two", () => {
    const handle = db()
    const service = new IssueService(handle)
    const created = service.create(caller, { requestId: "r1", title: "a", issueType: "task" })

    const viaMarkdown = service.updateContent(caller, { issueId: created.id, baseContentRev: 1, md: "**粗**" })
    expect(viaMarkdown.md).toBe("**粗**")

    const viaBlocks = service.updateContent(caller, {
      issueId: created.id,
      baseContentRev: 2,
      blocksJson: JSON.stringify([{ id: "b1", rev: 1, type: "paragraph", inline: [{ type: "text", text: "块" }] }]),
    })
    expect(viaBlocks.md).toBe("块")

    expect(() => service.updateContent(caller, { issueId: created.id, baseContentRev: 3, md: "x", blocksJson: "[]" }))
      .toThrowError()
    handle.close()
  })

  it("enforces the close gate through the wire surface", () => {
    const handle = db()
    const service = new IssueService(handle)
    const issue = service.create(caller, { requestId: "r1", title: "a", issueType: "task" })

    expect(() => service.setStatus(caller, { issueId: issue.id, baseRev: 1, status: "done" }))
      .toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))

    const doc = createDocument(handle, actor, { requestId: "d1", kind: "doc", source: "matter", title: "交付" })
    service.linkDocument(caller, { issueId: issue.id, documentId: doc.id, role: "deliverable" })
    expect(service.get(caller, issue.id).links).toEqual([{ documentId: doc.id, role: "deliverable" }])

    const overview = service.get(caller, issue.id)
    const closed = service.setStatus(caller, { issueId: issue.id, baseRev: overview.issue.rev, status: "done" })
    expect(closed.status).toBe("done")
    handle.close()
  })

  it("returns newest-first local activity pages with normalized detail and cursor", () => {
    const handle = db()
    const service = new IssueService(handle)
    const issue = service.create(caller, { requestId: "r1", title: "活动", issueType: "task" })
    service.update(caller, { issueId: issue.id, baseRev: 1, patch: { title: "改名" } })
    service.setStatus(caller, { issueId: issue.id, baseRev: 2, status: "in_progress" })
    const latest = service.getActivity(caller, { issueId: issue.id, limit: 2 })
    expect(latest.items.map(item => item.eventType)).toEqual(["issue/status", "issue/changed"])
    expect(latest.items[0]).toMatchObject({ id: `matter:activity:${String(latest.items[0]?.seq ?? 0)}`, source: "matter", kind: "event", actorId: "owner" })
    expect(JSON.parse(latest.items[0]?.payloadJson ?? "{}")).toEqual({ fields: { status: { from: "todo", to: "in_progress" } } })
    expect(latest.nextBeforeSeq).toBe(latest.items[1]?.seq)
    const older = service.getActivity(caller, { issueId: issue.id, limit: 10, beforeSeq: latest.nextBeforeSeq })
    expect(older.items.map(item => item.eventType)).toEqual(["issue/created"])
    expect(older.nextBeforeSeq).toBeUndefined()
    expect(() => service.getActivity(caller, { issueId: "ISS-404" })).toThrowError(expect.objectContaining({ code: "storage/not-found" }))
    handle.close()
  })

  it("maps comment activity rows to kind comment with markdown payload and actor name", () => {
    const handle = db()
    const service = new IssueService(handle)
    const issue = service.create(caller, { requestId: "r-comment", title: "评论活动", issueType: "task" })
    handle.transaction((tx) => {
      tx.users.insert({ id: "USR-9", email: "alice@example.test", name: "Alice", createdAt: 1 })
      tx.activity.append({
        entityKind: "issue", entityId: issue.id, event: "comment/created", actorId: "USR-9", at: 500,
        uid: "comment/created:CMT-1", payload: { commentId: "CMT-1", md: "评论正文" },
      })
    })
    const page = service.getActivity(caller, { issueId: issue.id, limit: 10 })
    const comment = page.items.find(item => item.eventType === "comment/created")
    expect(comment).toMatchObject({ kind: "comment", actorId: "USR-9", actorName: "Alice" })
    expect(JSON.parse(comment?.payloadJson ?? "{}")).toEqual({ commentId: "CMT-1", md: "评论正文" })
    handle.close()
  })

  it("trashes, restores, and replaces assignees", () => {
    const handle = db()
    const service = new IssueService(handle)
    const issue = service.create(caller, { requestId: "r1", title: "a", issueType: "task" })

    expect(service.setAssignees(caller, { issueId: issue.id, memberIds: ["m1", "m2"] })).toEqual(["m1", "m2"])
    expect(service.setAssignees(caller, { issueId: issue.id, memberIds: [] })).toEqual([])

    service.trash(caller, issue.id)
    expect(service.list(caller)).toEqual([])
    const restored = service.restore(caller, issue.id)
    expect(restored.deletedAt).toBeUndefined()
    expect(service.list(caller)).toHaveLength(1)
    handle.close()
  })

  it("surfaces a stale revision as a storage conflict", () => {
    const handle = db()
    const service = new IssueService(handle)
    const issue = service.create(caller, { requestId: "r1", title: "a", issueType: "task" })
    service.update(caller, { issueId: issue.id, baseRev: 1, patch: { title: "b" } })
    expect(() => service.update(caller, { issueId: issue.id, baseRev: 1, patch: { title: "c" } }))
      .toThrowError(expect.objectContaining({ code: "storage/conflict" }))
    handle.close()
  })

  it("manages custom properties and keeps values on every issue projection", () => {
    const handle = db()
    const service = new IssueService(handle)
    const created = service.create(caller, { requestId: "r1", title: "自定义属性", issueType: "task" })
    expect(service.listProperties(caller)).toEqual([])
    const property = service.createProperty(caller, {
      name: "风险",
      type: "select",
      options: ["高", "低"],
    })
    expect(property).toMatchObject({ id: "PRP-1", name: "风险", type: "select", options: ["高", "低"] })
    expect(service.listProperties(caller)).toEqual([property])

    const updated = service.update(caller, {
      issueId: created.id,
      baseRev: created.rev,
      patch: { customFields: { [property.id]: "高" } },
    })
    expect(updated.customFields).toEqual({ [property.id]: "高" })
    expect(service.get(caller, created.id).issue.customFields).toEqual({ [property.id]: "高" })
    const status = service.setStatus(caller, { issueId: created.id, baseRev: updated.rev, status: "in_progress" })
    expect(status.customFields).toEqual({ [property.id]: "高" })

    service.deleteProperty(caller, { propertyId: property.id })
    expect(service.listProperties(caller)).toEqual([])
    expect(service.get(caller, created.id).issue.customFields).toBeUndefined()
    expect(() => service.deleteProperty(caller, { propertyId: property.id }))
      .toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))
    handle.close()
  })
})
describe("IssueService bot timeline projection", () => {
  const stepPayload = {
    sourceKind: "dsh-todo",
    sourceId: "sess-1:1:0",
    content: "读代码",
    status: "active",
    sessionId: "sess-1",
    seq: 9,
    index: 0,
    at: 1_000,
    progress: { done: 0, total: 2 },
  } as const

  it("appends step and report rows to getActivity with normalized detail", () => {
    const handle = db()
    const service = new IssueService(handle, () => 5_000)
    const issue = service.create(caller, { requestId: "r1", title: "Timeline", issueType: "task" })
    const step = service.appendBotTimeline(caller, {
      requestId: "t1",
      issueId: issue.id,
      sourceKind: "dsh-todo",
      sourceId: "sess-1:1:0",
      event: "bots/step",
      actorId: "dsh:sess-1",
      payload: stepPayload as never,
    })
    expect(step.duplicate).toBe(false)
    expect(step.item).toMatchObject({ source: "matter", kind: "event", eventType: "bots/step", actorId: "dsh:sess-1" })
    expect(JSON.parse(step.item.payloadJson ?? "{}")).toMatchObject({ content: "读代码", status: "active" })

    const report = service.appendBotTimeline(caller, {
      requestId: "t2",
      issueId: issue.id,
      sourceKind: "dsh-report",
      sourceId: "wr_1:3",
      event: "bots/report",
      at: 1_100,
      payload: {
        sourceKind: "dsh-report",
        sourceId: "wr_1:3",
        summary: "done",
        status: "succeeded",
        workerRunId: "wr_1",
        at: 1_100,
        evidence: [{ kind: "file", ref: "a.ts" }],
      } as never,
    })
    expect(report.duplicate).toBe(false)
    const page = service.getActivity(caller, { issueId: issue.id, limit: 10 })
    expect(page.items.map(item => item.eventType)).toEqual(["bots/report", "bots/step", "issue/created"])
    handle.close()
  })

  it("treats duplicate requestId and duplicate source uid as success without a second row", () => {
    const handle = db()
    const service = new IssueService(handle)
    const issue = service.create(caller, { requestId: "r1", title: "Timeline", issueType: "task" })
    const first = service.appendBotTimeline(caller, {
      requestId: "t1",
      issueId: issue.id,
      sourceKind: "dsh-todo",
      sourceId: "sess-1:1:0",
      event: "bots/step",
      payload: stepPayload as never,
    })
    const replayRequest = service.appendBotTimeline(caller, {
      requestId: "t1",
      issueId: issue.id,
      sourceKind: "dsh-todo",
      sourceId: "sess-1:1:0",
      event: "bots/step",
      payload: stepPayload as never,
    })
    const replayUid = service.appendBotTimeline(caller, {
      requestId: "t2",
      issueId: issue.id,
      sourceKind: "dsh-todo",
      sourceId: "sess-1:1:0",
      event: "bots/step",
      payload: stepPayload as never,
    })
    expect(replayRequest.duplicate).toBe(true)
    expect(replayRequest.item.seq).toBe(first.item.seq)
    expect(replayUid.duplicate).toBe(true)
    expect(replayUid.item.seq).toBe(first.item.seq)
    const page = service.getActivity(caller, { issueId: issue.id, limit: 10 })
    expect(page.items.filter(item => item.eventType === "bots/step")).toHaveLength(1)
    handle.close()
  })

  it("rejects forbidden payload keys, oversized payloads, mismatched kinds and missing issues", () => {
    const handle = db()
    const service = new IssueService(handle)
    const issue = service.create(caller, { requestId: "r1", title: "Timeline", issueType: "task" })
    const base = {
      requestId: "t1",
      issueId: issue.id,
      sourceKind: "dsh-todo",
      sourceId: "sess-1:1:0",
      event: "bots/step",
    }
    for (const key of ["transcript", "toolArgs", "md", "blocks"]) {
      expect(() => service.appendBotTimeline(caller, {
        ...base,
        payload: { ...stepPayload, [key]: "leak" } as never,
      })).toThrowError(expect.objectContaining({ code: "issue/invalid" }))
    }
    expect(() => service.appendBotTimeline(caller, {
      ...base,
      sourceId: "sess-1:1:1",
      payload: { ...stepPayload, content: "x".repeat(17 * 1024) } as never,
    })).toThrowError(expect.objectContaining({ code: "issue/invalid" }))
    expect(() => service.appendBotTimeline(caller, {
      ...base,
      sourceKind: "dsh-report",
      event: "bots/step",
      payload: stepPayload as never,
    })).toThrowError(expect.objectContaining({ code: "issue/invalid" }))
    expect(() => service.appendBotTimeline(caller, {
      ...base,
      issueId: "ISS-404",
      payload: stepPayload as never,
    })).toThrowError(expect.objectContaining({ code: "storage/not-found" }))
    expect(() => service.appendBotTimeline({ ...caller, role: "viewer" }, {
      ...base,
      payload: stepPayload as never,
    })).toThrowError(expect.objectContaining({ code: "issue/forbidden" }))
    handle.close()
  })
})
