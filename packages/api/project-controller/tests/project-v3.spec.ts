import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { openMatterDb } from "@matter/storage-sqlite"
import type { ActorContext, MatterDb } from "@matter/storage"
import { ProjectService } from "../src/index.ts"
import { projectFailureOf } from "../src/errors.ts"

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
    const autoActive = service.create(caller, { requestId: "r3", title: "直接开始", status: "active" })
    expect(autoActive.startDate).toBe(new Date(BASE).toISOString().slice(0, 10))
    expect(autoActive.startResolution).toBe("day")
    expect(handle.read(tx => tx.activity.list("project", autoActive.id)).at(-1)?.payload).toMatchObject({ autoStart: true })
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
    const config = {
      version: 1 as const,
      type: "list" as const,
      filter: { logic: "and" as const, conditions: [] },
      groupBy: "status",
      sort: "updated",
      sortDir: "asc" as const,
      display: { compact: false, showEmptyGroups: false, groupColor: true, properties: ["labels"] },
    }
    service.createView(caller, { requestId: "v1", scopeKind: "project", scopeId: first.id, name: "清理视图", config })
    service.addLink(caller, { projectId: first.id, url: "https://example.com/purge" })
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
    expect(handle.read(tx => tx.savedViews.list(actor.workspaceId, "project", first.id, { includeDeleted: true }))).toEqual([])
    expect(handle.read(tx => tx.externalLinks.listForEntity(actor.workspaceId, "project", first.id))).toEqual([])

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
    service.createMilestone(caller, { requestId: "m1", projectId: project.id, title: "里程碑", targetDate: "2027-01-01" })
    service.createUpdate(caller, { requestId: "u1", projectId: project.id, health: "at-risk" })
    const activity = service.listActivity(caller, { projectId: project.id })
    const eventTypes = activity.items.map(item => item.eventType)
    expect(eventTypes).toEqual(expect.arrayContaining(["project/created", "project-milestone/created", "project-update/created"]))
    expect(activity.items[0]?.eventType).toBe("project-update/created")
    expect(activity.nextBeforeSeq).toBeUndefined()
    const page1 = service.listActivity(caller, { projectId: project.id, limit: 2 })
    expect(page1.items).toHaveLength(2)
    expect(page1.nextBeforeSeq).toBeTypeOf("number")
    const page2 = service.listActivity(caller, { projectId: project.id, limit: 2, beforeSeq: page1.nextBeforeSeq })
    expect(page2.items.length).toBeGreaterThan(0)
    expect(page2.items.some(item => page1.items.some(firstPage => firstPage.id === item.id))).toBe(false)
    expect(page2.items.at(-1)?.eventType).toBe("project/created")
    expect(() => service.listActivity(caller, { projectId: "PRJ-404" })).toThrowError(expect.objectContaining({ code: "storage/not-found" }))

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

  it("rejects writes against trashed and archived projects with mapped failures", () => {
    const handle = db()
    const service = new ProjectService(handle, () => BASE)
    const project = service.create(caller, { requestId: "r1", title: "保护" })
    const config = {
      version: 1 as const,
      type: "list" as const,
      filter: { logic: "and" as const, conditions: [] },
      groupBy: "status",
      sort: "updated",
      sortDir: "asc" as const,
      display: { compact: false, showEmptyGroups: false, groupColor: true, properties: ["labels"] },
    }
    const view = service.createView(caller, { requestId: "v1", scopeKind: "project", scopeId: project.id, name: "视图", config })
    const trashed = service.trash(caller, { projectId: project.id, baseRev: project.rev })
    const updateError = (() => {
      try { service.update(caller, { projectId: project.id, baseRev: trashed.rev, patch: { title: "改名" } }) } catch (error: unknown) { return error }
      return undefined
    })()
    expect(projectFailureOf(updateError)).toMatchObject({ code: "project/trashed", details: { projectId: project.id } })
    expect(() => service.archive(caller, { projectId: project.id, baseRev: trashed.rev })).toThrow(/trashed/)
    expect(() => service.createMilestone(caller, { requestId: "m1", projectId: project.id, title: "M" })).toThrow(/trashed/)
    expect(() => service.createUpdate(caller, { requestId: "u1", projectId: project.id, health: "at-risk" })).toThrow(/trashed/)
    expect(() => service.addLink(caller, { projectId: project.id, url: "https://example.com/a" })).toThrow(/trashed/)
    expect(() => service.updateView(caller, { viewId: view.id, baseRev: 1, patch: { name: "x" } })).toThrow(/not available/)
    const restored = service.restore(caller, { projectId: project.id, baseRev: trashed.rev })
    const archived = service.archive(caller, { projectId: project.id, baseRev: restored.rev })
    expect(() => service.addLink(caller, { projectId: project.id, url: "https://example.com/b" })).toThrow(/archived/)
    expect(() => service.createView(caller, { requestId: "v2", scopeKind: "project", scopeId: project.id, name: "另一个", config })).toThrow(/archived/)
    expect(() => service.updateView(caller, { viewId: view.id, baseRev: 1, patch: { name: "x" } })).toThrow(/archived/)
    expect(() => service.deleteView(caller, { viewId: view.id, baseRev: 1 })).toThrow(/archived/)
    expect(() => service.reorderViews(caller, { scopeKind: "project", scopeId: project.id, ids: [view.id] })).toThrow(/archived/)
    expect(() => service.createUpdate(caller, { requestId: "u2", projectId: project.id, health: "at-risk" })).toThrow(/archived/)
    expect(service.listViews(caller, { scopeKind: "project", scopeId: project.id }).map(item => item.id)).toEqual([view.id])
    expect(archived.archivedAt).toBe(BASE)
    expect(() => service.listViews(caller, { scopeKind: "workspace", scopeId: actor.workspaceId })).toThrow(/not enabled/)
    handle.close()
  })
})
