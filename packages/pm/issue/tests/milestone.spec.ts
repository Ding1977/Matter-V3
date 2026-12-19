import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { createProject, createProjectMilestone, deleteProjectMilestone } from "@matter/project"
import { openMatterDb } from "@matter/storage-sqlite"
import type { ActorContext, MatterDb } from "@matter/storage"
import { createIssue, getIssue, updateIssue } from "../src/index.ts"

const dirs: string[] = []
const actor: ActorContext = { kind: "member", actorId: "mem-1", workspaceId: "ws-1" }

function db(): MatterDb {
  const dir = mkdtempSync(join(tmpdir(), "matter-issue-milestone-"))
  dirs.push(dir)
  return openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: "ws-1" })
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("issue milestone ownership", () => {
  it("links only a live milestone of the issue's own project and clears it when the project changes", () => {
    const handle = db()
    createProject(handle, actor, { requestId: "p1", title: "项目一" })
    createProject(handle, actor, { requestId: "p2", title: "项目二" })
    createProjectMilestone(handle, actor, { requestId: "m1", projectId: "PRJ-1", title: "Alpha" })
    createProjectMilestone(handle, actor, { requestId: "m2", projectId: "PRJ-1", title: "Beta" })
    createProjectMilestone(handle, actor, { requestId: "m3", projectId: "PRJ-2", title: "Other" })

    const created = createIssue(handle, actor, {
      requestId: "i1", title: "有里程碑", issueType: "task", projectId: "PRJ-1", milestoneId: "MIL-1",
    })
    expect(created.milestoneId).toBe("MIL-1")
    expect(getIssue(handle, "ws-1", "ISS-1").issue.milestoneId).toBe("MIL-1")

    expect(() => createIssue(handle, actor, { requestId: "i2", title: "无边", issueType: "task", milestoneId: "MIL-1" }))
      .toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))
    expect(() => createIssue(handle, actor, { requestId: "i3", title: "跨项目", issueType: "task", projectId: "PRJ-1", milestoneId: "MIL-3" }))
      .toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))
    expect(() => createIssue(handle, actor, { requestId: "i4", title: "幽灵", issueType: "task", projectId: "PRJ-1", milestoneId: "MIL-404" }))
      .toThrowError(expect.objectContaining({ code: "storage/not-found" }))

    const moved = updateIssue(handle, actor, { issueId: "ISS-1", baseRev: 1, patch: { milestoneId: "MIL-2" } })
    expect(moved.milestoneId).toBe("MIL-2")
    expect(moved.rev).toBe(2)
    expect(() => updateIssue(handle, actor, { issueId: "ISS-1", baseRev: 2, patch: { milestoneId: "MIL-3" } }))
      .toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))

    const switched = updateIssue(handle, actor, { issueId: "ISS-1", baseRev: 2, patch: { projectId: "PRJ-2" } })
    expect(switched.projectId).toBe("PRJ-2")
    expect(switched.milestoneId).toBeUndefined()
    expect(handle.read(tx => tx.activity.list("issue", "ISS-1").at(-1))?.payload).toMatchObject({
      fields: { projectId: "PRJ-2", milestoneId: null },
    })

    const rejoined = updateIssue(handle, actor, { issueId: "ISS-1", baseRev: 3, patch: { milestoneId: "MIL-3" } })
    expect(rejoined.milestoneId).toBe("MIL-3")
    const cleared = updateIssue(handle, actor, { issueId: "ISS-1", baseRev: 4, patch: { projectId: null } })
    expect(cleared.milestoneId).toBeUndefined()

    const direct = updateIssue(handle, actor, { issueId: "ISS-1", baseRev: 5, patch: { projectId: "PRJ-1", milestoneId: "MIL-1" } })
    expect(direct).toMatchObject({ projectId: "PRJ-1", milestoneId: "MIL-1", rev: 6 })
    deleteProjectMilestone(handle, actor, { milestoneId: "MIL-1", baseRev: 1 })
    const afterDelete = getIssue(handle, "ws-1", "ISS-1").issue
    expect(afterDelete.milestoneId).toBeUndefined()
    expect(afterDelete.rev).toBe(7)
    handle.close()
  })
})
