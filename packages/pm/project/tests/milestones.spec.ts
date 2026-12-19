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
  deleteProjectMilestone,
  getProjectMilestone,
  getProjectMilestoneProgress,
  listProjectMilestones,
  milestoneState,
  reorderProjectMilestones,
  summarizeMilestoneIssues,
  updateProjectMilestone,
  updateProjectMilestoneContent,
} from "../src/index.ts"

const dirs: string[] = []
const actor: ActorContext = { kind: "owner", actorId: "owner", workspaceId: "ws-1" }

function db(): MatterDb {
  const dir = mkdtempSync(join(tmpdir(), "matter-milestone-"))
  dirs.push(dir)
  return openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: "ws-1" })
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("project milestones", () => {
  it("creates idempotently with day target and Markdown/block content, writing audit and outbox", () => {
    const handle = db()
    createProject(handle, actor, { requestId: "p", title: "里程碑项目" })
    const created = createProjectMilestone(handle, actor, {
      requestId: "m1", projectId: "PRJ-1", title: "  Beta 发布 ", targetDate: "2027-02-01", md: "## 退出条件\n- 通过验收",
    })
    expect(created).toMatchObject({
      id: "MIL-1", projectId: "PRJ-1", title: "Beta 发布", targetDate: "2027-02-01",
      rev: 1, contentRev: 1, sortKey: "0000001000", createdBy: "owner",
    })
    expect(created.md).toContain("退出条件")
    expect(Array.isArray(created.blocks)).toBe(true)
    expect(createProjectMilestone(handle, actor, { requestId: "m1", projectId: "PRJ-1", title: "重复" })).toEqual(created)
    expect(listProjectMilestones(handle, "ws-1", "PRJ-1")).toHaveLength(1)
    expect(handle.read(tx => tx.outbox.since(0)).map(row => row.type)).toContain("project-milestone/created")
    expect(handle.read(tx => tx.activity.list("project-milestone", "MIL-1"))[0]).toMatchObject({ event: "project-milestone/created", uid: "m1" })
    handle.close()
  })

  it("validates titles, dates, project scope, archived projects and idempotent replays", () => {
    const handle = db()
    createProject(handle, actor, { requestId: "p", title: "校验项目" })
    expect(() => createProjectMilestone(handle, actor, { requestId: "a", projectId: "PRJ-1", title: "  " }))
      .toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))
    expect(() => createProjectMilestone(handle, actor, { requestId: "b", projectId: "PRJ-1", title: "x", targetDate: "2027-02-30" }))
      .toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))
    expect(() => createProjectMilestone(handle, actor, { requestId: "c", projectId: "PRJ-404", title: "x" }))
      .toThrowError(expect.objectContaining({ code: "storage/not-found" }))
    const first = createProjectMilestone(handle, actor, { requestId: "d", projectId: "PRJ-1", title: "Alpha" })
    expect(() => createProjectMilestone(handle, actor, { requestId: "e", projectId: "PRJ-1", title: "Alpha" }))
      .toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))
    expect(() => createProjectMilestone(handle, actor, { requestId: "f", projectId: "PRJ-1", title: "Both", md: "x", blocks: [] }))
      .toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))

    const second = createProjectMilestone(handle, actor, { requestId: "g", projectId: "PRJ-1", title: "Beta" })
    expect(second.sortKey > first.sortKey).toBe(true)
    archiveProject(handle, actor, { projectId: "PRJ-1", baseRev: 1 })
    expect(() => createProjectMilestone(handle, actor, { requestId: "h", projectId: "PRJ-1", title: "Gamma" }))
      .toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))
    handle.close()
  })

  it("canonicalizes numeric explicit sort keys and keeps automatic appends after them", () => {
    const handle = db()
    createProject(handle, actor, { requestId: "p", title: "排序键项目" })
    expect(() => createProjectMilestone(handle, actor, { requestId: "bad-key", projectId: "PRJ-1", title: "Bad", sortKey: "zzz" }))
      .toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))
    expect(() => createProjectMilestone(handle, actor, { requestId: "too-large", projectId: "PRJ-1", title: "Bad2", sortKey: "9999999000" }))
      .toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))
    const first = createProjectMilestone(handle, actor, { requestId: "m1", projectId: "PRJ-1", title: "Alpha", sortKey: "500" })
    const second = createProjectMilestone(handle, actor, { requestId: "m2", projectId: "PRJ-1", title: "Beta" })
    expect(first.sortKey).toBe("0000000500")
    expect(second.sortKey).toBe("0000001500")
    expect(listProjectMilestones(handle, "ws-1", "PRJ-1").map(entry => entry.title)).toEqual(["Alpha", "Beta"])
    handle.close()
  })

  it("updates metadata and content under independent revisions, rejecting duplicate titles", () => {
    const handle = db()
    createProject(handle, actor, { requestId: "p", title: "修订项目" })
    createProjectMilestone(handle, actor, { requestId: "m1", projectId: "PRJ-1", title: "Alpha", md: "初稿" }, { now: () => 100 })
    createProjectMilestone(handle, actor, { requestId: "m2", projectId: "PRJ-1", title: "Beta" }, { now: () => 100 })
    const meta = updateProjectMilestone(handle, actor, {
      milestoneId: "MIL-1", baseRev: 1, patch: { title: "Alpha 2", targetDate: "2027-03-01" },
    }, { now: () => 200 })
    expect(meta).toMatchObject({ title: "Alpha 2", targetDate: "2027-03-01", rev: 2, contentRev: 1 })
    const content = updateProjectMilestoneContent(handle, actor, {
      milestoneId: "MIL-1", baseContentRev: 1, channel: { md: "## 新说明\n- 第二步" },
    }, { now: () => 300 })
    expect(content).toMatchObject({ rev: 2, contentRev: 2 })
    expect(content.md).toContain("第二步")
    expect(() => updateProjectMilestone(handle, actor, { milestoneId: "MIL-1", baseRev: 1, patch: { title: "过期" } }))
      .toThrowError(expect.objectContaining({ code: "storage/conflict" }))
    expect(() => updateProjectMilestone(handle, actor, { milestoneId: "MIL-1", baseRev: 2, patch: { title: "Beta" } }))
      .toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))
    expect(() => updateProjectMilestoneContent(handle, actor, { milestoneId: "MIL-1", baseContentRev: 1, channel: { md: "x" } }))
      .toThrowError(expect.objectContaining({ code: "storage/conflict" }))
    const cleared = updateProjectMilestone(handle, actor, { milestoneId: "MIL-1", baseRev: 2, patch: { targetDate: null } })
    expect(cleared.targetDate).toBeUndefined()
    handle.close()
  })

  it("deletes softly, clears every linked live issue, bumps issue revs and records one batch outbox", () => {
    const handle = db()
    createProject(handle, actor, { requestId: "p", title: "删除里程碑" })
    createProjectMilestone(handle, actor, { requestId: "m1", projectId: "PRJ-1", title: "Beta" }, { now: () => 100 })
    handle.transaction(tx => {
      tx.issues.insert({ id: "ISS-1", workspaceId: "ws-1", projectId: "PRJ-1", milestoneId: "MIL-1", title: "A", status: "todo", issueType: "task", sortKey: "a", createdBy: "owner", createdAt: 1 })
      tx.issues.insert({ id: "ISS-2", workspaceId: "ws-1", projectId: "PRJ-1", title: "B", status: "todo", issueType: "task", sortKey: "b", createdBy: "owner", createdAt: 2 })
    })
    const deleted = deleteProjectMilestone(handle, actor, { milestoneId: "MIL-1", baseRev: 1 }, { now: () => 500 })
    expect(deleted.deletedAt).toBe(500)
    expect(deleted.rev).toBe(2)
    const rows = handle.read(tx => ({
      first: tx.issues.get("ISS-1"),
      second: tx.issues.get("ISS-2"),
      list: tx.issues.list("ws-1"),
      outbox: tx.outbox.since(0).filter(row => row.type === "project-milestone/deleted"),
      activity: tx.activity.list("issue", "ISS-1"),
      milestones: tx.projectMilestones.list("ws-1", "PRJ-1"),
    }))
    expect(rows.first?.milestoneId).toBeUndefined()
    expect(rows.first?.rev).toBe(2)
    expect(rows.second?.rev).toBe(1)
    expect(rows.outbox).toHaveLength(1)
    expect(rows.outbox[0]?.ids).toEqual(["ISS-1"])
    expect(rows.activity.at(-1)).toMatchObject({ event: "issue/changed", payload: { fields: { milestoneId: { from: "MIL-1", to: null } } } })
    expect(rows.milestones).toEqual([])
    expect(() => getProjectMilestone(handle, "ws-1", "MIL-1")).toThrowError(expect.objectContaining({ code: "storage/not-found" }))
    // The title is free again after soft delete, while the sequence continues.
    const replacement = createProjectMilestone(handle, actor, { requestId: "m2", projectId: "PRJ-1", title: "Beta" }, { now: () => 600 })
    expect(replacement.id).toBe("MIL-2")
    handle.close()
  })

  it("reorders only a complete permutation of live milestones and persists the order", () => {
    const handle = db()
    createProject(handle, actor, { requestId: "p", title: "排序项目" })
    for (const [index, title] of ["A", "B", "C"].entries()) {
      createProjectMilestone(handle, actor, { requestId: `m${String(index)}`, projectId: "PRJ-1", title }, { now: () => index + 1 })
    }
    expect(listProjectMilestones(handle, "ws-1", "PRJ-1").map(entry => entry.title)).toEqual(["A", "B", "C"])
    const ordered = reorderProjectMilestones(handle, actor, { projectId: "PRJ-1", ids: ["MIL-3", "MIL-1", "MIL-2"] }, { now: () => 900 })
    expect(ordered.map(entry => entry.title)).toEqual(["C", "A", "B"])
    expect(ordered.map(entry => entry.rev)).toEqual([2, 2, 2])
    expect(() => reorderProjectMilestones(handle, actor, { projectId: "PRJ-1", ids: ["MIL-1", "MIL-2"] }))
      .toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))
    expect(() => reorderProjectMilestones(handle, actor, { projectId: "PRJ-1", ids: ["MIL-1", "MIL-1", "MIL-2"] }))
      .toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))
    const fourth = createProjectMilestone(handle, actor, { requestId: "m4", projectId: "PRJ-1", title: "D" }, { now: () => 1_000 })
    expect(listProjectMilestones(handle, "ws-1", "PRJ-1").map(entry => entry.title)).toEqual(["C", "A", "B", "D"])
    expect(Number(fourth.sortKey) > Number(ordered.at(-1)?.sortKey ?? "")).toBe(true)
    handle.close()
  })

  it("derives milestone progress/state from linked issues only, excluding canceled/duplicate and returning null for zero scope", () => {
    const milestone = { id: "MIL-1", projectId: "PRJ-1" }
    expect(summarizeMilestoneIssues([
      { projectId: "PRJ-1", milestoneId: "MIL-1", status: "done" },
      { projectId: "PRJ-1", milestoneId: "MIL-1", status: "in_review" },
      { projectId: "PRJ-1", milestoneId: "MIL-1", status: "backlog" },
      { projectId: "PRJ-1", milestoneId: "MIL-1", status: "canceled" },
      { projectId: "PRJ-1", milestoneId: "MIL-1", status: "duplicate" },
      { projectId: "PRJ-1", milestoneId: "MIL-1", status: "done", deletedAt: 2 },
      { projectId: "PRJ-1", milestoneId: "MIL-2", status: "done" },
      { projectId: "PRJ-1", status: "done" },
    ], milestone)).toEqual({
      total: 5, scope: 3, completed: 1, started: 1, unstarted: 1,
      excluded: 2, canceled: 1, duplicate: 1, progress: 1 / 3,
    })
    const progress = summarizeMilestoneIssues([{ projectId: "PRJ-1", milestoneId: "MIL-1", status: "done" }], milestone)
    expect(milestoneState({ targetDate: "2027-01-01" }, progress, "2026-12-19")).toBe("done")
    expect(milestoneState({ targetDate: "2026-12-18" }, { ...progress, completed: 0, progress: 0 }, "2026-12-19")).toBe("overdue")
    expect(milestoneState({ targetDate: "2026-12-19" }, { ...progress, completed: 0, progress: 0 }, "2026-12-19")).toBe("open")
    expect(milestoneState({}, summarizeMilestoneIssues([], milestone), "2026-12-19")).toBe("open")
    expect(progress).toEqual({
      total: 1, scope: 1, completed: 1, started: 0, unstarted: 0,
      excluded: 0, canceled: 0, duplicate: 0, progress: 1,
    })
    const handle = db()
    createProject(handle, actor, { requestId: "p", title: "进度项目" })
    const stored = createProjectMilestone(handle, actor, { requestId: "m", projectId: "PRJ-1", title: "M" })
    expect(getProjectMilestoneProgress(handle, "ws-1", stored).progress).toBeNull()
    handle.close()
  })
})
