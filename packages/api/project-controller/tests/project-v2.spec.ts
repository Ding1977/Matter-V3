import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { openMatterDb } from "@matter/storage-sqlite"
import type { ActorContext, MatterDb } from "@matter/storage"
import { ProjectService, emptyProgress } from "../src/index.ts"

const dirs: string[] = []
const actor: ActorContext = { kind: "owner", actorId: "owner", workspaceId: "ws-1" }
const caller = { actor }

function db(): MatterDb {
  const dir = mkdtempSync(join(tmpdir(), "matter-project-service-v2-"))
  dirs.push(dir)
  return openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: actor.workspaceId })
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("ProjectService v2 read and write model", () => {
  it("joins roster and derived progress onto list and get", () => {
    const handle = db()
    const service = new ProjectService(handle, () => 1_000)
    const created = service.create(caller, { requestId: "r1", title: "进度项目", members: ["mem-2"] })
    expect(created).toMatchObject({
      labels: [], memberIds: ["mem-2"], overviewDocumentId: "DOC-1",
      progress: emptyProgress(),
    })
    handle.transaction(tx => {
      tx.issues.insert({ id: "ISS-1", workspaceId: "ws-1", projectId: "PRJ-1", title: "done", status: "done", issueType: "task", sortKey: "a", createdBy: "owner", createdAt: 1 })
      tx.issues.insert({ id: "ISS-2", workspaceId: "ws-1", projectId: "PRJ-1", title: "doing", status: "in_progress", issueType: "task", sortKey: "b", createdBy: "owner", createdAt: 2 })
      tx.issues.insert({ id: "ISS-3", workspaceId: "ws-1", projectId: "PRJ-1", title: "cancel", status: "canceled", issueType: "task", sortKey: "c", createdBy: "owner", createdAt: 3 })
    })
    expect(service.get(caller, "PRJ-1").progress).toEqual({
      total: 3, scope: 2, completed: 1, started: 1, unstarted: 0,
      excluded: 1, canceled: 1, duplicate: 0, progress: 0.5,
    })
    expect(service.get(caller, "PRJ-1").memberIds).toEqual(["mem-2"])
    expect(service.list(caller)[0]?.progress?.progress).toBe(0.5)
    handle.close()
  })

  it("updates labels, plan dates and roster under revision checks; archive/unarchive preserve status", () => {
    const handle = db()
    const service = new ProjectService(handle, () => 1_000)
    const created = service.create(caller, { requestId: "r1", title: "可计划项目" })
    const updated = service.update(caller, {
      projectId: "PRJ-1", baseRev: 1,
      patch: {
        status: "active", priority: "p1", leadId: "lead",
        labels: [" 平台 ", "平台", "增长"],
        startDate: "2027-02-14", startResolution: "month",
        targetDate: "2027-11-30", targetResolution: "quarter",
      },
    })
    expect(updated).toMatchObject({
      status: "active", priority: "p1", leadId: "lead", labels: ["平台", "增长"],
      startDate: "2027-02-01", startResolution: "month",
      targetDate: "2027-10-01", targetResolution: "quarter",
      startedAt: 1_000, rev: 2,
    })
    expect(service.get(caller, "PRJ-1").targetDate).toBe("2027-10-01")
    const rostered = service.setMembers(caller, { projectId: "PRJ-1", baseRev: 2, memberIds: ["lead", "mem-2", "mem-2"] })
    expect(rostered.memberIds).toEqual(["lead", "mem-2"])
    expect(rostered.rev).toBe(3)
    expect(() => service.setMembers(caller, { projectId: "PRJ-1", baseRev: 3, memberIds: ["mem-2"] }))
      .toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))
    expect(() => service.update(caller, { projectId: "PRJ-1", baseRev: 2, patch: { title: "stale" } }))
      .toThrowError(expect.objectContaining({ code: "storage/conflict" }))

    const archived = service.archive(caller, { projectId: "PRJ-1", baseRev: 3 })
    expect(archived).toMatchObject({ status: "active", archivedAt: 1_000, rev: 4 })
    expect(service.list(caller)).toEqual([])
    expect(service.list(caller, { includeArchived: true })).toHaveLength(1)
    const restored = service.unarchive(caller, { projectId: "PRJ-1", baseRev: 4 })
    expect(restored.archivedAt).toBeUndefined()
    expect(restored.status).toBe("active")
    expect(restored.rev).toBe(5)
    handle.close()
  })
})
