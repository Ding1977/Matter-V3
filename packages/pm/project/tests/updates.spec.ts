import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { openMatterDb } from "@matter/storage-sqlite"
import type { ActorContext, MatterDb } from "@matter/storage"
import {
  archiveProject,
  createProject,
  createProjectMilestone,
  createProjectUpdate,
  deleteProjectUpdate,
  getLatestProjectUpdate,
  getProjectUpdate,
  listProjectUpdates,
  updateProject,
  updateProjectUpdate,
} from "../src/index.ts"

const dirs: string[] = []
const owner: ActorContext = { kind: "owner", actorId: "owner", workspaceId: "ws-1" }
const member: ActorContext = { kind: "member", actorId: "mem-1", workspaceId: "ws-1" }
const other: ActorContext = { kind: "member", actorId: "mem-2", workspaceId: "ws-1" }
const NOW = Date.parse("2026-12-19T08:00:00Z")

function db(): MatterDb {
  const dir = mkdtempSync(join(tmpdir(), "matter-update-"))
  dirs.push(dir)
  return openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: "ws-1", now: () => NOW })
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("project progress updates", () => {
  it("publishes an update with frozen snapshot of project counts, milestones and plan; replays idempotently", () => {
    const handle = db()
    createProject(handle, owner, { requestId: "p1", title: "更新项目", status: "active", targetDate: "2027-01-15" }, { now: () => NOW })
    createProject(handle, owner, { requestId: "p2", title: "无更新项目" })
    createProjectMilestone(handle, owner, { requestId: "m1", projectId: "PRJ-1", title: "Beta", targetDate: "2027-01-10" }, { now: () => NOW })
    createProjectMilestone(handle, owner, { requestId: "m2", projectId: "PRJ-1", title: "Alpha" }, { now: () => NOW })
    handle.transaction(tx => {
      tx.issues.insert({ id: "ISS-1", workspaceId: "ws-1", projectId: "PRJ-1", milestoneId: "MIL-1", title: "A", status: "done", issueType: "task", sortKey: "a", createdBy: "owner", createdAt: 1 })
      tx.issues.insert({ id: "ISS-2", workspaceId: "ws-1", projectId: "PRJ-1", milestoneId: "MIL-1", title: "B", status: "in_progress", issueType: "task", sortKey: "b", createdBy: "owner", createdAt: 2 })
      tx.issues.insert({ id: "ISS-3", workspaceId: "ws-1", projectId: "PRJ-1", milestoneId: "MIL-2", title: "C", status: "canceled", issueType: "task", sortKey: "c", createdBy: "owner", createdAt: 3 })
      tx.issues.insert({ id: "ISS-4", workspaceId: "ws-1", projectId: "PRJ-1", title: "D", status: "todo", issueType: "task", sortKey: "d", createdBy: "owner", createdAt: 4 })
    })

    const created = createProjectUpdate(handle, member, {
      requestId: "u1", projectId: "PRJ-1", health: "at-risk", md: "## 本周\n- 风险：接口延期",
    }, { now: () => NOW })
    expect(created).toMatchObject({
      id: "PUP-1", projectId: "PRJ-1", authorId: "mem-1", health: "at-risk", rev: 1, contentRev: 1,
      createdAt: NOW,
    })
    expect(created.md).toContain("接口延期")
    expect(Array.isArray(created.blocks)).toBe(true)
    const snapshot = created.snapshot as {
      schema: number
      capturedAt: number
      counts: Record<string, number>
      progress: number
      milestones: readonly { id: string; title: string; state: string; progress: number | null; counts: Record<string, number>; targetDate?: string }[]
      plan: Record<string, unknown>
    }
    expect(snapshot).toMatchObject({
      schema: 1,
      capturedAt: NOW,
      counts: { total: 4, scope: 3, completed: 1, started: 1, unstarted: 1, excluded: 1, canceled: 1, duplicate: 0 },
      progress: 1 / 3,
      plan: { status: "active", targetDate: "2027-01-15", targetResolution: "day" },
    })
    expect(snapshot.milestones).toEqual([
      { id: "MIL-1", title: "Beta", state: "next", progress: 0.5, counts: { total: 2, scope: 2, completed: 1, started: 1, unstarted: 0, excluded: 0, canceled: 0, duplicate: 0 }, targetDate: "2027-01-10" },
      { id: "MIL-2", title: "Alpha", state: "open", progress: null, counts: { total: 1, scope: 0, completed: 0, started: 0, unstarted: 0, excluded: 1, canceled: 1, duplicate: 0 } },
    ])
    expect(createProjectUpdate(handle, member, { requestId: "u1", projectId: "PRJ-1", health: "on-track" }, { now: () => NOW })).toEqual(created)
    expect(listProjectUpdates(handle, "ws-1", "PRJ-1")).toHaveLength(1)
    expect(getLatestProjectUpdate(handle, "ws-1", "PRJ-1")?.id).toBe("PUP-1")
    expect(getLatestProjectUpdate(handle, "ws-1", "PRJ-2")).toBeUndefined()
    expect(handle.read(tx => tx.outbox.since(0)).some(row => row.type === "project-update/created" && row.entityId === "PUP-1")).toBe(true)
    handle.close()
  })

  it("validates health, content channels, project scope and archived writes", () => {
    const handle = db()
    createProject(handle, owner, { requestId: "p1", title: "校验更新" })
    expect(() => createProjectUpdate(handle, owner, { requestId: "u1", projectId: "PRJ-1", health: "great" as never }))
      .toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))
    expect(() => createProjectUpdate(handle, owner, { requestId: "u2", projectId: "PRJ-404", health: "on-track" }))
      .toThrowError(expect.objectContaining({ code: "storage/not-found" }))
    expect(() => createProjectUpdate(handle, owner, { requestId: "u3", projectId: "PRJ-1", health: "on-track", md: "x", blocks: [] }))
      .toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))
    archiveProject(handle, owner, { projectId: "PRJ-1", baseRev: 1 })
    expect(() => createProjectUpdate(handle, owner, { requestId: "u4", projectId: "PRJ-1", health: "on-track" }))
      .toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))
    handle.close()
  })

  it("edits health/body under revisions without touching snapshot; author policy and deletion fallback", () => {
    const handle = db()
    createProject(handle, owner, { requestId: "p1", title: "历史快照" }, { now: () => NOW })
    handle.transaction(tx => {
      tx.issues.insert({ id: "ISS-1", workspaceId: "ws-1", projectId: "PRJ-1", title: "A", status: "in_progress", issueType: "task", sortKey: "a", createdBy: "owner", createdAt: 1 })
    })
    const first = createProjectUpdate(handle, member, { requestId: "u1", projectId: "PRJ-1", health: "on-track", md: "初版" }, { now: () => NOW })
    const firstSnapshot = JSON.stringify(first.snapshot)
    const second = createProjectUpdate(handle, owner, { requestId: "u2", projectId: "PRJ-1", health: "on-track", md: "第二次" }, { now: () => NOW + 1000 })
    expect(getLatestProjectUpdate(handle, "ws-1", "PRJ-1")?.id).toBe(second.id)

    // Work item completes and plan changes: old snapshots stay byte-identical.
    handle.transaction(tx => { tx.issues.update("ISS-1", 1, { status: "done" }, NOW + 1500) })
    updateProject(handle, owner, { projectId: "PRJ-1", baseRev: 1, patch: { targetDate: "2027-05-01" } }, { now: () => NOW + 2000 })
    expect(JSON.stringify(getProjectUpdate(handle, "ws-1", first.id).snapshot)).toBe(firstSnapshot)

    expect(() => updateProjectUpdate(handle, other, { updateId: first.id, baseRev: 1, health: "off-track" }, { now: () => NOW + 3000 }))
      .toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))
    const edited = updateProjectUpdate(handle, member, {
      updateId: first.id, baseRev: 1, health: "at-risk", md: "修订后", baseContentRev: 1,
    }, { now: () => NOW + 4000 })
    expect(edited).toMatchObject({ id: first.id, health: "at-risk", md: "修订后", rev: 2, contentRev: 2, editedAt: NOW + 4000 })
    expect(JSON.stringify(edited.snapshot)).toBe(firstSnapshot)
    expect(() => updateProjectUpdate(handle, member, { updateId: first.id, baseRev: 1, health: "off-track" }))
      .toThrowError(expect.objectContaining({ code: "storage/conflict" }))
    expect(() => updateProjectUpdate(handle, member, { updateId: first.id, baseRev: 2, md: "过期", baseContentRev: 1 }))
      .toThrowError(expect.objectContaining({ code: "storage/conflict" }))
    expect(() => updateProjectUpdate(handle, member, { updateId: first.id, baseRev: 2, health: "at-risk", md: "x" }))
      .toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))

    // Deleting the latest report falls back to the edited previous one.
    const deleted = deleteProjectUpdate(handle, owner, { updateId: second.id, baseRev: 1 }, { now: () => NOW + 5000 })
    expect(deleted.deletedAt).toBe(NOW + 5000)
    const latest = getLatestProjectUpdate(handle, "ws-1", "PRJ-1")
    expect(latest?.id).toBe(first.id)
    expect(latest?.health).toBe("at-risk")
    expect(listProjectUpdates(handle, "ws-1", "PRJ-1").map(entry => entry.id)).toEqual([first.id])
    expect(() => getProjectUpdate(handle, "ws-1", second.id)).toThrowError(expect.objectContaining({ code: "storage/not-found" }))
    expect(() => deleteProjectUpdate(handle, other, { updateId: first.id, baseRev: 2 }))
      .toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))
    deleteProjectUpdate(handle, member, { updateId: first.id, baseRev: 2 }, { now: () => NOW + 6000 })
    expect(getLatestProjectUpdate(handle, "ws-1", "PRJ-1")).toBeUndefined()
    handle.close()
  })
})
