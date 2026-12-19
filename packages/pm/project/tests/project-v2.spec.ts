import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { updateDocumentContent } from "@matter/document"
import { openMatterDb } from "@matter/storage-sqlite"
import type { ActorContext, MatterDb } from "@matter/storage"
import {
  archiveProject,
  createProject,
  getProject,
  getProjectProgress,
  listProjectMembers,
  listProjects,
  normalizePlanDate,
  setProjectMembers,
  summarizeIssues,
  unarchiveProject,
  updateProject,
} from "../src/index.ts"

const dirs: string[] = []
const owner: ActorContext = { kind: "owner", actorId: "owner", workspaceId: "ws-1" }

function db(): MatterDb {
  const dir = mkdtempSync(join(tmpdir(), "matter-project-v2-"))
  dirs.push(dir)
  return openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: "ws-1" })
}

/** Seed a workspace and members so identity validation is exercised. */
function seed(handle: MatterDb): void {
  handle.transaction(tx => {
    tx.workspaces.insertWorkspace({ id: "ws-1", name: "Matter", slug: "matter", createdAt: 1 })
    tx.workspaces.upsertMember({ workspaceId: "ws-1", userId: "mem-1", role: "member", at: 1 })
    tx.workspaces.upsertMember({ workspaceId: "ws-1", userId: "mem-2", role: "member", at: 1 })
    tx.workspaces.upsertMember({ workspaceId: "ws-1", userId: "mem-3", role: "viewer", at: 1 })
  })
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("project v2 metadata", () => {
  it("creates the overview document in the same transaction and points at it", () => {
    const handle = db()
    const { project } = createProject(handle, owner, {
      requestId: "r1",
      title: "交付可度量的项目",
      labels: [" 客户端 ", "客户端", "", "增长"],
      startDate: "2026-12-19",
      startResolution: "quarter",
      targetDate: "2027-06-30",
      targetResolution: "half_year",
    }, { now: () => 1_000 })

    expect(project.overviewDocumentId).toBe("DOC-1")
    expect(project.labels).toEqual(["客户端", "增长"])
    expect(project).toMatchObject({
      startDate: "2026-10-01",
      startResolution: "quarter",
      targetDate: "2027-01-01",
      targetResolution: "half_year",
    })
    const stored = handle.read(tx => tx.documents.get("DOC-1"))
    expect(stored).toMatchObject({
      id: "DOC-1", projectId: "PRJ-1", kind: "doc", source: "matter", title: "交付可度量的项目", path: "/DOC-1",
    })
    const events = handle.read(tx => tx.outbox.since(0)).map(row => row.type)
    expect(events).toEqual(["document/created", "project/created"])
    expect(project.rev).toBe(1)
    handle.close()
  })

  it("keeps project metadata and overview content on independent revisions", () => {
    const handle = db()
    const created = createProject(handle, owner, { requestId: "r1", title: "双修订" }, { now: () => 100 })
    const editor = handle.read(tx => tx.documents.get(created.project.overviewDocumentId!))
    expect(editor?.contentRev).toBe(1)

    updateDocumentContent(handle, owner, {
      documentId: created.project.overviewDocumentId!,
      baseContentRev: 1,
      channel: { md: "## 结果\n- 交付一个可验证的项目页" },
    }, { now: () => 200 })
    const renamed = updateProject(handle, owner, {
      projectId: created.project.id,
      baseRev: 1,
      patch: { title: "双修订改名" },
    }, { now: () => 300 })

    expect(renamed.rev).toBe(2)
    const stored = getProject(handle, "ws-1", created.project.id)
    expect(stored.rev).toBe(2)
    const doc = handle.read(tx => tx.documents.get(created.project.overviewDocumentId!))
    expect(doc?.contentRev).toBe(2)
    expect(doc?.md).toContain("交付一个可验证的项目页")
    handle.close()
  })

  it("normalizes plan dates to civil period starts and rejects impossible dates", () => {
    expect(normalizePlanDate("2026-12-19", "day")).toBe("2026-12-19")
    expect(normalizePlanDate("2026-12-19", "month")).toBe("2026-12-01")
    expect(normalizePlanDate("2026-12-19", "quarter")).toBe("2026-10-01")
    expect(normalizePlanDate("2026-12-19", "half_year")).toBe("2026-07-01")
    expect(normalizePlanDate("2026-12-19", "year")).toBe("2026-01-01")
    expect(() => normalizePlanDate("2026-02-30", "day")).toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))
    expect(() => normalizePlanDate("2026-13-01", "day")).toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))

    const handle = db()
    const created = createProject(handle, owner, {
      requestId: "r1", title: "计划日期",
      startDate: "2027-03-15", startResolution: "month",
      targetDate: "2027-12-31", targetResolution: "year",
    })
    expect(created.project).toMatchObject({ startDate: "2027-03-01", startResolution: "month", targetDate: "2027-01-01", targetResolution: "year" })
    const moved = updateProject(handle, owner, {
      projectId: created.project.id,
      baseRev: 1,
      patch: { targetDate: "2028-05-20", targetResolution: "quarter" },
    })
    expect(moved).toMatchObject({ targetDate: "2028-04-01", targetResolution: "quarter" })
    const cleared = updateProject(handle, owner, {
      projectId: created.project.id,
      baseRev: 2,
      patch: { startDate: null },
    })
    expect(cleared.startDate).toBeUndefined()
    expect(cleared.startResolution).toBeUndefined()
    expect(cleared.targetDate).toBe("2028-04-01")
    expect(() => updateProject(handle, owner, {
      projectId: created.project.id, baseRev: 3, patch: { startResolution: "month" },
    })).toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))
    handle.close()
  })

  it("derives lifecycle instants from status transitions without overwriting first start", () => {
    const handle = db()
    const created = createProject(handle, owner, { requestId: "r1", title: "生命周期", status: "active" }, { now: () => 1_000 })
    expect(created.project.startedAt).toBe(1_000)

    const completed = updateProject(handle, owner, { projectId: "PRJ-1", baseRev: 1, patch: { status: "completed" } }, { now: () => 2_000 })
    expect(completed).toMatchObject({ status: "completed", completedAt: 2_000, startedAt: 1_000 })
    expect(completed.canceledAt).toBeUndefined()
    const canceled = updateProject(handle, owner, { projectId: "PRJ-1", baseRev: 2, patch: { status: "canceled" } }, { now: () => 3_000 })
    expect(canceled).toMatchObject({ status: "canceled", canceledAt: 3_000, startedAt: 1_000 })
    expect(canceled.completedAt).toBeUndefined()
    const reopened = updateProject(handle, owner, { projectId: "PRJ-1", baseRev: 3, patch: { status: "active" } }, { now: () => 4_000 })
    expect(reopened).toMatchObject({ status: "active", startedAt: 1_000 })
    expect(reopened.canceledAt).toBeUndefined()
    expect(reopened.completedAt).toBeUndefined()
    expect(() => updateProject(handle, owner, { projectId: "PRJ-1", baseRev: 4, patch: { status: "archived" as never } }))
      .toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))
    handle.close()
  })

  it("normalizes labels on update and keeps props off the derived surface", () => {
    const handle = db()
    createProject(handle, owner, { requestId: "r1", title: "标签" })
    const updated = updateProject(handle, owner, { projectId: "PRJ-1", baseRev: 1, patch: { labels: [" a ", "b", "a", ""] } })
    expect(updated.labels).toEqual(["a", "b"])
    const cleared = updateProject(handle, owner, { projectId: "PRJ-1", baseRev: 2, patch: { labels: [] } })
    expect(cleared.labels).toEqual([])
    handle.close()
  })
})

describe("project roster", () => {
  it("auto-includes an existing caller, validates known members, and requires the lead to stay", () => {
    const handle = db()
    seed(handle)
    const member: ActorContext = { kind: "member", actorId: "mem-1", workspaceId: "ws-1" }
    const created = createProject(handle, member, {
      requestId: "r1", title: "名册", leadId: "mem-2", members: ["mem-3", "mem-3"],
    }, { now: () => 100 })
    expect(listProjectMembers(handle, "ws-1", created.project.id)).toEqual(["mem-1", "mem-3"])

    const withLead = setProjectMembers(handle, member, {
      projectId: created.project.id, baseRev: created.project.rev, memberIds: ["mem-1", "mem-2"],
    }, { now: () => 200 })
    expect(withLead.rev).toBe(2)
    expect(listProjectMembers(handle, "ws-1", created.project.id)).toEqual(["mem-1", "mem-2"])

    expect(() => setProjectMembers(handle, member, {
      projectId: created.project.id, baseRev: withLead.rev, memberIds: ["mem-1"],
    })).toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))
    expect(() => setProjectMembers(handle, member, {
      projectId: created.project.id, baseRev: withLead.rev, memberIds: ["mem-1", "mem-2", "ghost"],
    })).toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))
    expect(() => createProject(handle, member, { requestId: "r2", title: "幽灵", leadId: "ghost" }))
      .toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))
    handle.close()
  })
})

describe("archive is orthogonal to workflow status", () => {
  it("preserves status, hides from default list, blocks edits, and restores", () => {
    const handle = db()
    const created = createProject(handle, owner, { requestId: "r1", title: "归档恢复", status: "active" }, { now: () => 100 })
    const archived = archiveProject(handle, owner, { projectId: "PRJ-1", baseRev: 1 }, { now: () => 200 })
    expect(archived).toMatchObject({ status: "active", archivedAt: 200 })
    expect(listProjects(handle, "ws-1")).toEqual([])
    expect(listProjects(handle, "ws-1", { includeArchived: true }).map(project => project.id)).toEqual(["PRJ-1"])
    expect(() => updateProject(handle, owner, { projectId: "PRJ-1", baseRev: 2, patch: { title: "x" } }))
      .toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))
    expect(() => setProjectMembers(handle, owner, { projectId: "PRJ-1", baseRev: 2, memberIds: [] }))
      .toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))

    const restored = unarchiveProject(handle, owner, { projectId: "PRJ-1", baseRev: 2 }, { now: () => 300 })
    expect(restored.archivedAt).toBeUndefined()
    expect(restored.status).toBe("active")
    expect(restored.rev).toBe(3)
    expect(listProjects(handle, "ws-1").map(project => project.id)).toEqual(["PRJ-1"])
    expect(handle.read(tx => tx.outbox.since(0)).map(row => row.type)).toEqual([
      "document/created", "project/created", "project/archived", "project/unarchived",
    ])
    handle.close()
  })
})

describe("derived project progress", () => {
  it("classifies statuses, excludes canceled/duplicate from the denominator and returns null for zero scope", () => {
    const progress = summarizeIssues([
      { projectId: "PRJ-1", status: "done" },
      { projectId: "PRJ-1", status: "in_progress" },
      { projectId: "PRJ-1", status: "in_review" },
      { projectId: "PRJ-1", status: "backlog" },
      { projectId: "PRJ-1", status: "todo" },
      { projectId: "PRJ-1", status: "canceled" },
      { projectId: "PRJ-1", status: "duplicate" },
      { projectId: "PRJ-1", status: "done", deletedAt: 5 },
      { projectId: "PRJ-2", status: "done" },
    ], "PRJ-1")
    expect(progress).toEqual({
      total: 7, scope: 5, completed: 1, started: 2, unstarted: 2,
      excluded: 2, canceled: 1, duplicate: 1, progress: 0.2,
    })
    expect(summarizeIssues([{ projectId: "PRJ-1", status: "canceled" }], "PRJ-1").progress).toBeNull()
    expect(summarizeIssues([], "PRJ-1").progress).toBeNull()
    expect(summarizeIssues([{ projectId: "PRJ-1", status: "todo" }], "PRJ-1").progress).toBe(0)
  })

  it("reads live work items from storage for one project", () => {
    const handle = db()
    createProject(handle, owner, { requestId: "r1", title: "进度" })
    handle.transaction(tx => {
      tx.issues.insert({ id: "ISS-1", workspaceId: "ws-1", projectId: "PRJ-1", title: "完成项", status: "done", issueType: "task", sortKey: "a", createdBy: "owner", createdAt: 1 })
      tx.issues.insert({ id: "ISS-2", workspaceId: "ws-1", projectId: "PRJ-1", title: "进行项", status: "in_progress", issueType: "task", sortKey: "b", createdBy: "owner", createdAt: 2 })
    })
    expect(getProjectProgress(handle, "ws-1", "PRJ-1")).toMatchObject({ total: 2, scope: 2, completed: 1, started: 1, progress: 0.5 })
    handle.close()
  })
})
