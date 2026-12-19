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
    expect(created).toMatchObject({ id: "ISS-1", status: "backlog" })
    expect(created.allowedTransitions).toEqual(["todo", "canceled", "duplicate"])
    expect(created.actions).toEqual(["proposal", "clarification", "design", "planning"])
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

  it("maps an illegal skip to issue/transition-invalid with allowed targets", async () => {
    const { db, remote } = host()
    const created = await remote.create({ requestId: "r1", title: "跳关", issueType: "task" })
    const error = await remote.setStatus({ issueId: created.id, baseRev: created.rev, status: "in_progress" })
      .then(() => undefined, (thrown: RemoteError<"issue/transition-invalid">) => thrown)
    expect(error?.code).toBe("issue/transition-invalid")
    expect(error?.details).toEqual({ issueId: created.id, from: "backlog", to: "in_progress", allowed: ["todo", "canceled", "duplicate"] })
    db.close()
  })

  it("maps the close-gate refusal to issue/deliverable-required after the review gate", async () => {
    const { db, remote } = host()
    const created = await remote.create({ requestId: "r1", title: "关门禁", issueType: "task" })
    let rev = created.rev
    for (const status of ["todo", "in_progress", "in_review"] as const) {
      rev = (await remote.setStatus({ issueId: created.id, baseRev: rev, status })).rev
    }
    const error = await remote.setStatus({ issueId: created.id, baseRev: rev, status: "done" })
      .then(() => undefined, (thrown: RemoteError<"issue/deliverable-required">) => thrown)

    expect(error?.code).toBe("issue/deliverable-required")
    expect(error?.message).toContain("deliverable")
    expect(error?.details).toEqual({ issueId: created.id })

    const doc = createDocument(db, actor, { requestId: "d1", kind: "doc", source: "matter", title: "交付" })
    await remote.linkDocument({ issueId: created.id, documentId: doc.id, role: "deliverable" })
    const detail = await remote.get(created.id)
    expect(detail.issue.actions).toEqual(["clarification", "design", "planning", "review", "delivery"])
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
