import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Context } from "@deepseek-ai/cordis"
import type { RemoteError } from "@deepseek-ai/dsh-typert-protocol"
import { afterEach, describe, expect, it } from "vitest"
import { openMatterDb } from "@matter/storage-sqlite"
import { createDocument } from "@matter/document"
import type { ActorContext, MatterDb } from "@matter/storage"
import { IssueRemoteService, IssueService } from "../src/index.ts"

const dirs: string[] = []
const actor: ActorContext = { kind: "owner", actorId: "owner", workspaceId: "ws-1" }

function host(): { readonly ctx: Context; readonly db: MatterDb; readonly remote: IssueRemoteService } {
  const dir = mkdtempSync(join(tmpdir(), "matter-issue-remote-"))
  dirs.push(dir)
  const ctx = new Context()
  const db = openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: actor.workspaceId })
  return { ctx, db, remote: new IssueRemoteService(ctx, new IssueService(db), () => actor) }
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("IssueRemoteService error mapping", () => {
  it("publishes the namespace and serves a work item over the wire", async () => {
    const { ctx, db, remote } = host()
    expect(ctx.reflect.get("matterIssues")).toBeInstanceOf(IssueRemoteService)

    const created = await remote.create({ requestId: "r1", title: "线上", issueType: "task", md: "正文" })
    expect(created).toMatchObject({ id: "ISS-1", status: "todo" })
    expect(created).not.toHaveProperty("blocks")
    expect((await remote.list())).toHaveLength(1)
    db.close()
  })

  it("maps a stale revision to issue/conflict", async () => {
    const { db, remote } = host()
    const created = await remote.create({ requestId: "r1", title: "冲突", issueType: "task" })
    await remote.update({ issueId: created.id, baseRev: 1, patch: { title: "已改" } })

    const error = await remote.update({ issueId: created.id, baseRev: 1, patch: { title: "过期" } })
      .then(() => undefined, (thrown: RemoteError<"issue/conflict">) => thrown)
    expect(error?.code).toBe("issue/conflict")
    db.close()
  })

  it("maps a missing row to issue/not-found", async () => {
    const { db, remote } = host()
    const error = await remote.get("ISS-404")
      .then(() => undefined, (thrown: RemoteError<"issue/not-found">) => thrown)
    expect(error?.code).toBe("issue/not-found")
    db.close()
  })

  it("maps a missing document link target to issue/not-found", async () => {
    const { db, remote } = host()
    const created = await remote.create({ requestId: "r1", title: "缺文档", issueType: "task" })
    const error = await remote.linkDocument({ issueId: created.id, documentId: "DOC-404", role: "deliverable" })
      .then(() => undefined, (thrown: RemoteError<"issue/not-found">) => thrown)
    expect(error?.code).toBe("issue/not-found")
    db.close()
  })

  it("maps a missing custom property deletion to gateway/bad-request", async () => {
    const { db, remote } = host()
    const error = await remote.deleteProperty({ propertyId: "PRP-404" })
      .then(() => undefined, (thrown: RemoteError<"gateway/bad-request">) => thrown)
    expect(error?.code).toBe("gateway/bad-request")
    db.close()
  })

  it("creates, updates, lists and deletes custom properties over the wire", async () => {
    const { db, remote } = host()
    const created = await remote.create({ requestId: "r1", title: "属性", issueType: "task" })
    const property = await remote.createProperty({ name: "严重程度", type: "select", options: ["低", "高"] })
    expect(property).toMatchObject({ id: "PRP-1", name: "严重程度", type: "select", options: ["低", "高"] })
    expect(await remote.listProperties()).toHaveLength(1)

    const updated = await remote.update({ issueId: created.id, baseRev: 1, patch: { customFields: { [property.id]: "高" } } })
    expect(updated.customFields).toEqual({ [property.id]: "高" })
    expect((await remote.get(created.id)).issue.customFields).toEqual({ [property.id]: "高" })

    await remote.deleteProperty({ propertyId: property.id })
    expect(await remote.listProperties()).toEqual([])
    expect((await remote.get(created.id)).issue).not.toHaveProperty("customFields")
    db.close()
  })

  it("maps the close-gate refusal to issue/deliverable-required", async () => {
    const { db, remote } = host()
    const created = await remote.create({ requestId: "r1", title: "关门禁", issueType: "task" })
    const error = await remote.setStatus({ issueId: created.id, baseRev: 1, status: "done" })
      .then(() => undefined, (thrown: RemoteError<"issue/deliverable-required">) => thrown)

    expect(error?.code).toBe("issue/deliverable-required")
    expect(error?.message).toContain("deliverable")
    expect(error?.details).toEqual({ issueId: created.id })

    const doc = createDocument(db, actor, { requestId: "d1", kind: "doc", source: "matter", title: "交付" })
    await remote.linkDocument({ issueId: created.id, documentId: doc.id, role: "deliverable" })
    const detail = await remote.get(created.id)
    const closed = await remote.setStatus({ issueId: created.id, baseRev: detail.issue.rev, status: "done" })
    expect(closed.status).toBe("done")
    db.close()
  })
})

describe("IssueRemoteService activity", () => {
  it("serves normalized activity pages and maps a missing issue", async () => {
    const { db, remote } = host()
    const created = await remote.create({ requestId: "r1", title: "活动 Remote", issueType: "task" })
    const page = await remote.getActivity({ issueId: created.id, limit: 5 })
    expect(page.items).toHaveLength(1)
    expect(page.items[0]).toMatchObject({ source: "matter", kind: "event", eventType: "issue/created", seq: 1 })
    expect(page.nextBeforeSeq).toBeUndefined()
    const missing = await remote.getActivity({ issueId: "ISS-404" })
      .then(() => undefined, (thrown: RemoteError<"issue/not-found">) => thrown)
    expect(missing?.code).toBe("issue/not-found")
    db.close()
  })
})

describe("IssueRemoteService external links", () => {
  it("exposes the GitHub mirror number and url on list and get", async () => {
    const { db, remote } = host()
    const created = await remote.create({ requestId: "r1", title: "有镜像", issueType: "task" })
    db.transaction((tx) => {
      tx.externalLinks.insert({
        id: "XL-ISS-1-github",
        workspaceId: actor.workspaceId,
        entityKind: "issue",
        entityId: created.id,
        provider: "github",
        kind: "issue",
        externalId: "42",
        url: "https://github.com/acme/mirror/issues/42",
        syncHash: "h",
        externalUpdatedAt: 1,
        syncedAt: 1,
        createdAt: 1,
      })
    })

    const listed = await remote.list()
    expect(listed[0]?.externalLinks).toEqual([{
      provider: "github",
      kind: "issue",
      externalId: "42",
      url: "https://github.com/acme/mirror/issues/42",
    }])

    const detail = await remote.get(created.id)
    expect(detail.issue.externalLinks).toHaveLength(1)
    expect(detail.issue.externalLinks?.[0]?.externalId).toBe("42")
    db.close()
  })

  it("omits externalLinks when the item has none", async () => {
    const { db, remote } = host()
    await remote.create({ requestId: "r1", title: "无镜像", issueType: "task" })
    expect((await remote.list())[0]).not.toHaveProperty("externalLinks")
    db.close()
  })
})
describe("IssueRemoteService appendBotTimeline", () => {
  const step = {
    sourceKind: "dsh-todo" as const,
    sourceId: "sess-r:2:0",
    content: "写测试",
    status: "done" as const,
    sessionId: "sess-r",
    seq: 4,
    index: 0,
    at: 2_000,
  }

  it("writes a bot step over the wire and serves it from getActivity", async () => {
    const { db, remote } = host()
    const created = await remote.create({ requestId: "r1", title: "Remote Timeline", issueType: "task" })
    const result = await remote.appendBotTimeline({
      requestId: "bt-1",
      issueId: created.id,
      sourceKind: "dsh-todo",
      sourceId: "sess-r:2:0",
      event: "bots/step",
      actorId: "dsh:sess-r",
      payload: step,
    })
    expect(result.duplicate).toBe(false)
    expect(result.item).toMatchObject({ eventType: "bots/step", actorId: "dsh:sess-r" })
    const page = await remote.getActivity({ issueId: created.id, limit: 5 })
    expect(page.items.map(item => item.eventType)).toContain("bots/step")
    db.close()
  })

  it("maps missing issue to issue/not-found and bad payload to issue/invalid", async () => {
    const { db, remote } = host()
    const created = await remote.create({ requestId: "r1", title: "Remote Timeline", issueType: "task" })
    const missing = await remote.appendBotTimeline({
      requestId: "bt-2",
      issueId: "ISS-404",
      sourceKind: "dsh-todo",
      sourceId: "sess-r:2:0",
      event: "bots/step",
      payload: step,
    }).then(() => undefined, (thrown: RemoteError<"issue/not-found">) => thrown)
    expect(missing?.code).toBe("issue/not-found")
    const invalid = await remote.appendBotTimeline({
      requestId: "bt-3",
      issueId: created.id,
      sourceKind: "dsh-todo",
      sourceId: "sess-r:2:0",
      event: "bots/step",
      payload: { ...step, transcript: "raw" } as never,
    }).then(() => undefined, (thrown: RemoteError<"issue/invalid">) => thrown)
    expect(invalid?.code).toBe("issue/invalid")
    db.close()
  })
})
