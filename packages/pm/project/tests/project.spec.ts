import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { openMatterDb } from "@matter/storage-sqlite"
import type { ActorContext, MatterDb } from "@matter/storage"
import { archiveProject, createProject, getProject, listProjects, updateProject } from "../src/index.ts"

const dirs: string[] = []
const actor: ActorContext = { kind: "member", actorId: "mem-1", workspaceId: "ws-1" }

function db(now?: () => number): MatterDb {
  const dir = mkdtempSync(join(tmpdir(), "matter-project-"))
  dirs.push(dir)
  return openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: actor.workspaceId, ...(now === undefined ? {} : { now }) })
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("createProject", () => {
  it("allocates a readable id, derives a key, and writes audit, outbox, and search in one transaction", () => {
    const handle = db()
    const { project, replayed } = createProject(handle, actor, { requestId: "r1", title: "登录重构" }, { now: () => 1_000 })

    expect(replayed).toBe(false)
    expect(project.id).toBe("PRJ-1")
    expect(project.key).toBe("PRJ")
    expect(project.status).toBe("planned")
    expect(project.rev).toBe(1)
    expect(project.createdAt).toBe(1_000)

    const rows = handle.read(tx => ({
      activity: tx.activity.list("project", "PRJ-1"),
      outbox: tx.outbox.since(0),
      hits: tx.search.search("登录重构"),
    }))
    expect(rows.activity).toHaveLength(1)
    expect(rows.activity[0]).toMatchObject({ event: "project/created", actorId: "mem-1" })
    expect(rows.outbox).toHaveLength(2)
    expect(rows.outbox.map(row => row.type)).toEqual(["document/created", "project/created"])
    expect(rows.outbox.find(row => row.type === "project/created")).toMatchObject({ entityKind: "project", rev: 1 })
    expect(rows.hits.map(hit => hit.entityId)).toContain("PRJ-1")
    expect(project.overviewDocumentId).toBe("DOC-1")
    expect(project.labels).toEqual([])
    handle.close()
  })

  it("replays a repeated request id without writing twice", () => {
    const handle = db()
    const first = createProject(handle, actor, { requestId: "same", title: "一个项目" })
    const second = createProject(handle, actor, { requestId: "same", title: "一个项目" })

    expect(second.replayed).toBe(true)
    expect(second.project).toEqual(first.project)
    expect(handle.read(tx => tx.projects.list("ws-1"))).toHaveLength(1)
    expect(handle.read(tx => tx.outbox.head())).toBe(2)
    handle.close()
  })

  it("keeps keys unique per workspace and numbers projects independently", () => {
    const handle = db()
    const first = createProject(handle, actor, { requestId: "a", title: "Alpha", key: "ALPHA" })
    const second = createProject(handle, actor, { requestId: "b", title: "Beta" })
    expect(first.project.key).toBe("ALPHA")
    expect(second.project.id).toBe("PRJ-2")
    expect(second.project.key).toBe("BETA")

    expect(() => createProject(handle, actor, { requestId: "c", title: "Again", key: "ALPHA" }))
      .toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))
    handle.close()
  })

  it("derives distinct keys for titles that normalize to the same base", () => {
    const handle = db()
    createProject(handle, actor, { requestId: "a", title: "登录" })
    const second = createProject(handle, actor, { requestId: "b", title: "登录" })
    expect(second.project.key).not.toBe("PRJ")
    handle.close()
  })

  it("rejects blank titles, bad keys, and unknown priorities", () => {
    const handle = db()
    expect(() => createProject(handle, actor, { requestId: "a", title: "   " }))
      .toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))
    expect(() => createProject(handle, actor, { requestId: "b", title: "ok", key: "9bad" }))
      .toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))
    expect(() => createProject(handle, actor, { requestId: "c", title: "ok", priority: "urgent" as never }))
      .toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))
    expect(() => createProject(handle, actor, { requestId: " ", title: "ok" }))
      .toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))
    handle.close()
  })

  it("stores optional fields and clears them through an explicit null", () => {
    const handle = db()
    const created = createProject(handle, actor, {
      requestId: "a",
      title: "带字段",
      key: "WITH",
      priority: "p1",
      leadId: "mem-2",
      props: { budget: 3 },
    })
    expect(created.project).toMatchObject({ priority: "p1", leadId: "mem-2", props: { budget: 3 } })

    const cleared = updateProject(handle, actor, {
      projectId: created.project.id,
      baseRev: created.project.rev,
      patch: { priority: null, leadId: null },
    })
    expect(cleared.priority).toBeUndefined()
    expect(cleared.leadId).toBeUndefined()
    handle.close()
  })
})

describe("updateProject", () => {
  it("bumps the revision and records a field diff", () => {
    const handle = db()
    const created = createProject(handle, actor, { requestId: "r", title: "原标题" })
    const updated = updateProject(handle, actor, {
      projectId: created.project.id,
      baseRev: 1,
      patch: { title: "新标题" },
    })

    expect(updated.rev).toBe(2)
    expect(updated.title).toBe("新标题")
    const activity = handle.read(tx => tx.activity.list("project", created.project.id))
    const last = activity.at(-1)
    expect(last?.event).toBe("project/changed")
    expect(last?.payload).toEqual({ fields: { title: { from: "原标题", to: "新标题" } } })
    handle.close()
  })

  it("refuses a stale revision", () => {
    const handle = db()
    const created = createProject(handle, actor, { requestId: "r", title: "x" })
    updateProject(handle, actor, { projectId: created.project.id, baseRev: 1, patch: { title: "y" } })
    expect(() => updateProject(handle, actor, { projectId: created.project.id, baseRev: 1, patch: { title: "z" } }))
      .toThrowError(expect.objectContaining({ code: "storage/conflict" }))
    handle.close()
  })

  it("rejects an empty patch and an unknown project", () => {
    const handle = db()
    const created = createProject(handle, actor, { requestId: "r", title: "x" })
    expect(() => updateProject(handle, actor, { projectId: created.project.id, baseRev: 1, patch: {} }))
      .toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))
    expect(() => updateProject(handle, actor, { projectId: "PRJ-99", baseRev: 1, patch: { title: "y" } }))
      .toThrowError(expect.objectContaining({ code: "storage/not-found" }))
    handle.close()
  })
})

describe("archiveProject", () => {
  it("stamps archivedAt without changing workflow status and hides the row from the default list", () => {
    const handle = db()
    const created = createProject(handle, actor, { requestId: "r", title: "归档项目", status: "active" }, { now: () => 1_000 })
    const archived = archiveProject(handle, actor, { projectId: created.project.id, baseRev: 1 }, { now: () => 2_000 })

    expect(archived.status).toBe("active")
    expect(archived.archivedAt).toBe(2_000)
    expect(getProject(handle, "ws-1", created.project.id).archivedAt).toBe(2_000)
    expect(listProjects(handle, "ws-1")).toEqual([])
    expect(listProjects(handle, "ws-1", { includeArchived: true }).map(project => project.id)).toEqual(["PRJ-1"])
    expect(handle.read(tx => tx.search.search("归档项目", { entityKind: "project" }))).toHaveLength(0)
    expect(() => archiveProject(handle, actor, { projectId: created.project.id, baseRev: 2 }))
      .toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))
    expect(() => updateProject(handle, actor, { projectId: created.project.id, baseRev: 2, patch: { title: "x" } }))
      .toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))
    handle.close()
  })
})

describe("reads", () => {
  it("scopes reads to the workspace and lists in creation order", () => {
    const handle = db()
    createProject(handle, actor, { requestId: "a", title: "第一" })
    createProject(handle, actor, { requestId: "b", title: "第二" })

    expect(listProjects(handle, "ws-1").map(project => project.title)).toEqual(["第一", "第二"])
    expect(listProjects(handle, "ws-2")).toEqual([])
    expect(() => getProject(handle, "ws-2", "PRJ-1"))
      .toThrowError(expect.objectContaining({ code: "storage/not-found" }))
    handle.close()
  })
})
