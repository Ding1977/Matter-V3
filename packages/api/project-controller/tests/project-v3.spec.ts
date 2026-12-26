import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { openMatterDb } from "@matter/storage-sqlite"
import type { ActorContext, MatterDb } from "@matter/storage"
import { ProjectService } from "../src/index.ts"

const dirs: string[] = []
const actor: ActorContext = { kind: "owner", actorId: "owner", workspaceId: "ws-1" }
const caller = { actor }

function db(): MatterDb {
  const dir = mkdtempSync(join(tmpdir(), "matter-project-v3-"))
  dirs.push(dir)
  return openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: actor.workspaceId })
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const BASE = Date.now()

describe("ProjectService v3", () => {
  it("stores summary/icon/color/cadence, auto-fills start date on first active, and clears via patch", () => {
    const handle = db()
    const service = new ProjectService(handle, () => BASE)
    const created = service.create(caller, {
      requestId: "r1", title: "本体", summary: "把结果交付出去", icon: "🚀", color: "blue", updateCadence: "weekly",
    })
    expect(created).toMatchObject({
      summary: "把结果交付出去", icon: "🚀", color: "blue", updateCadence: "weekly", status: "planned",
    })
    expect(created.startDate).toBeUndefined()
    const active = service.update(caller, {
      projectId: created.id, baseRev: created.rev, patch: { status: "active" },
    })
    expect(active.status).toBe("active")
    expect(active.startDate).toBe(new Date(BASE).toISOString().slice(0, 10))
    expect(active.startResolution).toBe("day")
    expect(active.startedAt).toBe(BASE)
    const cleared = service.update(caller, {
      projectId: created.id, baseRev: active.rev,
      patch: { summary: null, icon: null, color: null, updateCadence: null },
    })
    expect(cleared.summary).toBeUndefined()
    expect(cleared.icon).toBeUndefined()
    expect(cleared.color).toBeUndefined()
    expect(cleared.updateCadence).toBeUndefined()
    expect(() => service.create(caller, {
      requestId: "r2", title: "x", updateCadence: "daily" as never,
    })).toThrow(/unknown update cadence/)
    handle.close()
  })

  it("derives healthStale from cadence and renders update diffs against the next older snapshot", () => {
    const handle = db()
    let clock = BASE
    const service = new ProjectService(handle, () => clock)
    const project = service.create(caller, {
      requestId: "r1", title: "节奏", updateCadence: "weekly",
    })
    expect(service.get(caller, project.id).healthStale).toBeUndefined()
    // Create one work item so progress has a measurable value.
    handle.transaction(tx => {
      tx.issues.insert({ id: "ISS-1", workspaceId: "ws-1", projectId: project.id, title: "A", status: "in_progress", issueType: "task", sortKey: "a", createdBy: "owner", createdAt: 1 })
    })
    const first = service.createUpdate(caller, { requestId: "u1", projectId: project.id, health: "at-risk" })
    expect(first.diff).toBeUndefined()
    clock = BASE + 8 * 24 * 60 * 60 * 1_000
    expect(service.get(caller, project.id).healthStale).toBe(true)
    service.update(caller, { projectId: project.id, baseRev: project.rev, patch: { updateCadence: "off" } })
    expect(service.get(caller, project.id).healthStale).toBeUndefined()

    handle.transaction(tx => {
      tx.issues.update("ISS-1", 1, { status: "done" }, clock)
    })
    const second = service.createUpdate(caller, { requestId: "u2", projectId: project.id, health: "on-track" })
    expect(second.diff).toMatchObject({
      progressDelta: 1,
      counts: { completed: 1, started: -1, scope: 0, total: 0 },
    })
    const listed = service.listUpdates(caller, project.id)
    expect(listed.map(entry => entry.id)).toEqual(["PUP-2", "PUP-1"])
    expect(listed[0]?.diff).toBeDefined()
    expect(listed[1]?.diff).toBeUndefined()
    service.deleteUpdate(caller, { updateId: "PUP-2", baseRev: second.rev })
    expect(service.listUpdates(caller, project.id).map(entry => entry.id)).toEqual(["PUP-1"])
    expect(service.get(caller, project.id).health).toBe("at-risk")
    handle.close()
  })

  it("trashes, restores and purges a project with dangling-reference protection", () => {
    const handle = db()
    const service = new ProjectService(handle, () => BASE)
    const first = service.create(caller, { requestId: "r1", title: "可清理" })
    const trashed = service.trash(caller, { projectId: first.id, baseRev: first.rev })
    expect(trashed.deletedAt).toBe(BASE)
    expect(service.list(caller).map(entry => entry.id)).toEqual([])
    expect(service.list(caller, { includeDeleted: true }).map(entry => entry.id)).toEqual([first.id])
    const restored = service.restore(caller, { projectId: first.id, baseRev: trashed.rev })
    expect(restored.deletedAt).toBeUndefined()
    const trashedAgain = service.trash(caller, { projectId: first.id, baseRev: restored.rev })
    const purged = service.purge(caller, { projectId: first.id, baseRev: trashedAgain.rev })
    expect(purged.id).toBe(first.id)
    expect(() => service.get(caller, first.id)).toThrowError(expect.objectContaining({ code: "storage/not-found" }))
    expect(handle.read(tx => tx.documents.get("DOC-1")?.deletedAt)).toBe(BASE)

    const busy = service.create(caller, { requestId: "r2", title: "有工单" })
    handle.transaction(tx => {
      tx.issues.insert({ id: "ISS-9", workspaceId: "ws-1", projectId: busy.id, title: "未完成", status: "todo", issueType: "task", sortKey: "a", createdBy: "owner", createdAt: 1 })
    })
    const trashedBusy = service.trash(caller, { projectId: busy.id, baseRev: busy.rev })
    expect(() => service.purge(caller, { projectId: busy.id, baseRev: trashedBusy.rev })).toThrow(/still has work items/)
    handle.close()
  })

  it("lists project activity and manages saved views plus resource links", () => {
    const handle = db()
    const service = new ProjectService(handle, () => BASE)
    const project = service.create(caller, { requestId: "r1", title: "视图" })
    const activity = service.listActivity(caller, { projectId: project.id })
    expect(activity.items[0]?.eventType).toBe("project/created")
    expect(activity.nextBeforeSeq).toBeUndefined()
    expect(() => service.listActivity(caller, { projectId: "PRJ-404" })).toThrowError(expect.objectContaining({ code: "storage/not-found" }))

    handle.transaction((tx) => {
      tx.users.insert({ id: "USR-9", email: "alice@example.test", name: "Alice", createdAt: 1 })
      tx.activity.append({
        entityKind: "project", entityId: project.id, event: "comment/created", actorId: "USR-9", at: BASE + 1,
        uid: "comment/created:CMT-1", payload: { commentId: "CMT-1", md: "项目评论" },
      })
    })
    const withComment = service.listActivity(caller, { projectId: project.id })
    const comment = withComment.items.find(item => item.eventType === "comment/created")
    expect(comment).toMatchObject({ kind: "comment", actorId: "USR-9", actorName: "Alice" })
    expect(JSON.parse(comment?.payloadJson ?? "{}")).toEqual({ commentId: "CMT-1", md: "项目评论" })

    const config = {
      version: 1 as const,
      type: "list" as const,
      filter: { logic: "and" as const, conditions: [{ field: "status", op: "is", value: "in_progress" }] },
      groupBy: "status",
      sort: "updated",
      sortDir: "asc" as const,
      display: { compact: false, showEmptyGroups: false, groupColor: true, properties: ["labels"] },
    }
    const first = service.createView(caller, {
      requestId: "v1", scopeKind: "project", scopeId: project.id, name: "我的视图", config,
    })
    expect(first).toMatchObject({ id: "SV-1", scopeKind: "project", scopeId: project.id, name: "我的视图" })
    expect(service.listViews(caller, { scopeKind: "project", scopeId: project.id }).map(view => view.id)).toEqual(["SV-1"])
    const updated = service.updateView(caller, { viewId: "SV-1", baseRev: first.rev, patch: { name: "改名", config: { ...config, type: "board" } } })
    expect(updated).toMatchObject({ name: "改名", rev: 2, config: { type: "board" } })
    const second = service.createView(caller, {
      requestId: "v2", scopeKind: "project", scopeId: project.id, name: "第二个", config,
    })
    expect(service.reorderViews(caller, { scopeKind: "project", scopeId: project.id, ids: [second.id, updated.id] }).map(view => view.id))
      .toEqual([second.id, updated.id])
    expect(() => service.updateView(caller, { viewId: "SV-999", baseRev: 1, patch: { name: "x" } }))
      .toThrowError(expect.objectContaining({ code: "storage/not-found" }))
    service.deleteView(caller, { viewId: second.id, baseRev: 2 })
    expect(service.listViews(caller, { scopeKind: "project", scopeId: project.id }).map(view => view.id)).toEqual([updated.id])

    const link = service.addLink(caller, { projectId: project.id, url: "https://example.com/spec", label: "规格" })
    expect(link).toMatchObject({ provider: "manual", kind: "link", url: "https://example.com/spec", label: "规格" })
    expect(service.listLinks(caller, project.id)).toEqual([link])
    expect(() => service.addLink(caller, { projectId: project.id, url: "javascript:alert(1)" })).toThrow(/http\(s\) URL/)
    handle.close()
  })
})
