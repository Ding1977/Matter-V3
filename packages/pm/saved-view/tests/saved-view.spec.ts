import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { openMatterDb } from "@matter/storage-sqlite"
import type { ActorContext, MatterDb } from "@matter/storage"
import {
  createSavedView,
  deleteSavedView,
  getSavedView,
  listSavedViews,
  normalizeSavedViewConfig,
  reorderSavedViews,
  updateSavedView,
} from "../src/index.ts"

const dirs: string[] = []
const actor: ActorContext = { kind: "owner", actorId: "owner", workspaceId: "ws-1" }
const config = {
  version: 1 as const,
  type: "list" as const,
  filter: { logic: "and" as const, conditions: [{ field: "status", op: "is", value: "in_progress" }] },
  groupBy: "status",
  sort: "updated",
  sortDir: "desc" as const,
  display: { compact: true, showEmptyGroups: false, groupColor: true, properties: ["labels", "due"] },
}

function db(): MatterDb {
  const dir = mkdtempSync(join(tmpdir(), "matter-saved-view-"))
  dirs.push(dir)
  const handle = openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: actor.workspaceId })
  handle.transaction(tx => {
    tx.projects.insert({
      id: "PRJ-1", workspaceId: actor.workspaceId, key: "K", title: "Project", status: "planned", createdAt: 1,
    })
  })
  return handle
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("saved-view domain", () => {
  it("validates the versioned config and rejects projectId anywhere", () => {
    expect(normalizeSavedViewConfig(config)).toMatchObject({ version: 1, type: "list" })
    expect(() => normalizeSavedViewConfig({ type: "board", filter: { conditions: [{ field: "projectId", op: "is", value: "PRJ-1" }] } }))
      .toThrow(/projectId/)
    expect(() => normalizeSavedViewConfig({ type: "list", nested: { projectId: "PRJ-1" } })).toThrow(/projectId/)
    expect(normalizeSavedViewConfig({ type: "timeline" })).toMatchObject({ version: 1, type: "timeline" })
    expect(normalizeSavedViewConfig({
      type: "timeline",
      display: { timeline: { zoom: 6, showHead: false, showToday: true, showMilestones: false, showUnscheduled: true } },
    })).toMatchObject({ type: "timeline", display: { timeline: { zoom: 6, showHead: false } } })
    expect(() => normalizeSavedViewConfig({ type: "grid" })).toThrow(/list, board or timeline/)
    expect(() => normalizeSavedViewConfig({ type: "timeline", display: { timeline: { zoom: "week" } } }))
      .toThrow(/display\.timeline\.zoom/)
    expect(() => normalizeSavedViewConfig({ type: "timeline", display: { timeline: { zoom: -1 } } }))
      .toThrow(/display\.timeline\.zoom/)
    expect(() => normalizeSavedViewConfig({ type: "timeline", display: { timeline: { showHead: "no" } } }))
      .toThrow(/display\.timeline\.showHead/)
  })

  it("creates idempotently, lists, updates under rev, soft-deletes and reorders", () => {
    const handle = db()
    const BASE = Date.now()
    const first = createSavedView(handle, actor, {
      requestId: "r1", scopeKind: "project", scopeId: "PRJ-1", name: "进行中", config,
    }, { now: () => BASE })
    expect(first).toMatchObject({ id: "SV-1", name: "进行中", rev: 1, sortKey: "0000001000", createdBy: "owner" })
    const replay = createSavedView(handle, actor, {
      requestId: "r1", scopeKind: "project", scopeId: "PRJ-1", name: "进行中", config,
    }, { now: () => BASE + 1_000 })
    expect(replay).toEqual(first)
    expect(() => createSavedView(handle, actor, {
      requestId: "r2", scopeKind: "project", scopeId: "PRJ-1", name: "进行中", config,
    })).toThrow(/already used/)
    const second = createSavedView(handle, actor, {
      requestId: "r3", scopeKind: "project", scopeId: "PRJ-1", name: "看板", config: { ...config, type: "board" },
    }, { now: () => BASE + 2_000 })
    expect(listSavedViews(handle, actor.workspaceId, "project", "PRJ-1").map(view => view.id)).toEqual(["SV-1", "SV-2"])

    const updated = updateSavedView(handle, actor, {
      viewId: "SV-1", baseRev: 1, patch: { name: "进行中 v2", config: { ...config, type: "board" } },
    }, { now: () => BASE + 3_000 })
    expect(updated).toMatchObject({ name: "进行中 v2", rev: 2, config: { type: "board", version: 1 } })
    expect(() => updateSavedView(handle, actor, { viewId: "SV-1", baseRev: 1, patch: { name: "stale" } }))
      .toThrowError(expect.objectContaining({ code: "storage/conflict" }))
    expect(() => updateSavedView(handle, actor, { viewId: "SV-1", baseRev: 2, patch: { name: "看板" } }))
      .toThrow(/already used/)

    reorderSavedViews(handle, actor, { scopeKind: "project", scopeId: "PRJ-1", ids: ["SV-2", "SV-1"] }, { now: () => BASE + 4_000 })
    expect(listSavedViews(handle, actor.workspaceId, "project", "PRJ-1").map(view => view.id)).toEqual(["SV-2", "SV-1"])
    expect(() => reorderSavedViews(handle, actor, { scopeKind: "project", scopeId: "PRJ-1", ids: ["SV-1"] }))
      .toThrow(/exactly once/)

    const deleted = deleteSavedView(handle, actor, { viewId: "SV-2", baseRev: 2 }, { now: () => BASE + 5_000 })
    expect(deleted.deletedAt).toBe(BASE + 5_000)
    expect(listSavedViews(handle, actor.workspaceId, "project", "PRJ-1").map(view => view.id)).toEqual(["SV-1"])
    // The freed name can be reused.
    const replacement = createSavedView(handle, actor, {
      requestId: "r4", scopeKind: "project", scopeId: "PRJ-1", name: "看板", config,
    })
    expect(replacement.id).toBe("SV-3")
    // The soft-deleted row stays readable by id for history.
    expect(getSavedView(handle, actor.workspaceId, "SV-2").deletedAt).toBe(BASE + 5_000)
    handle.close()
  })

  it("rejects missing or trashed project scopes", () => {
    const handle = db()
    expect(() => createSavedView(handle, actor, {
      requestId: "r1", scopeKind: "project", scopeId: "PRJ-404", name: "x", config,
    })).toThrow(/not available/)
    expect(() => listSavedViews(handle, actor.workspaceId, "project", "PRJ-404")).toThrow(/not available/)
    handle.transaction(tx => { tx.projects.update("PRJ-1", 1, { deletedAt: 5 }, 5) })
    expect(() => createSavedView(handle, actor, {
      requestId: "r2", scopeKind: "project", scopeId: "PRJ-1", name: "x", config,
    })).toThrow(/not available/)
    handle.close()
  })

  it("keeps workspace scope disabled and rejects writes to archived projects", () => {
    const handle = db()
    expect(() => createSavedView(handle, actor, {
      requestId: "w1", scopeKind: "workspace", scopeId: actor.workspaceId, name: "工作区", config,
    })).toThrow(/not enabled/)
    const view = createSavedView(handle, actor, {
      requestId: "r1", scopeKind: "project", scopeId: "PRJ-1", name: "归档前", config,
    })
    handle.transaction(tx => { tx.projects.update("PRJ-1", 1, { archivedAt: 5 }, 5) })
    expect(() => createSavedView(handle, actor, {
      requestId: "r2", scopeKind: "project", scopeId: "PRJ-1", name: "归档后", config,
    })).toThrow(/archived/)
    expect(() => updateSavedView(handle, actor, { viewId: view.id, baseRev: view.rev, patch: { name: "改名" } })).toThrow(/archived/)
    expect(() => deleteSavedView(handle, actor, { viewId: view.id, baseRev: view.rev })).toThrow(/archived/)
    expect(() => reorderSavedViews(handle, actor, { scopeKind: "project", scopeId: "PRJ-1", ids: [view.id] })).toThrow(/archived/)
    expect(listSavedViews(handle, actor.workspaceId, "project", "PRJ-1").map(entry => entry.id)).toEqual([view.id])
    handle.close()
  })
})
