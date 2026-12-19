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
const NOW = Date.parse("2026-12-19T08:00:00Z")

function db(): MatterDb {
  const dir = mkdtempSync(join(tmpdir(), "matter-milestones-service-"))
  dirs.push(dir)
  return openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: actor.workspaceId })
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("ProjectService milestones", () => {
  it("creates, lists with derived progress/state, edits under revisions, and reads editor payloads", () => {
    const handle = db()
    const service = new ProjectService(handle, () => NOW)
    service.create(caller, { requestId: "p1", title: "里程碑服务" })
    const beta = service.createMilestone(caller, {
      requestId: "m1", projectId: "PRJ-1", title: "Beta", targetDate: "2026-12-18", md: "## 退出条件\n- 已验证",
    })
    expect(beta).toMatchObject({
      id: "MIL-1", projectId: "PRJ-1", state: "overdue", progress: emptyProgress(),
      targetDate: "2026-12-18", rev: 1, contentRev: 1,
    })
    expect(beta.md).toContain("退出条件")
    expect(beta).not.toHaveProperty("blocks")
    const editor = service.getMilestoneForEditor(caller, "MIL-1")
    expect(editor.md).toContain("退出条件")
    expect(JSON.parse(editor.blocksJson)).toHaveLength(2)

    const alpha = service.createMilestone(caller, { requestId: "m2", projectId: "PRJ-1", title: "Alpha" })
    expect(alpha.state).toBe("open")
    handle.transaction(tx => {
      tx.issues.insert({ id: "ISS-1", workspaceId: "ws-1", projectId: "PRJ-1", milestoneId: "MIL-1", title: "A", status: "done", issueType: "task", sortKey: "a", createdBy: "owner", createdAt: 1 })
      tx.issues.insert({ id: "ISS-2", workspaceId: "ws-1", projectId: "PRJ-1", milestoneId: "MIL-1", title: "B", status: "in_progress", issueType: "task", sortKey: "b", createdBy: "owner", createdAt: 2 })
      tx.issues.insert({ id: "ISS-3", workspaceId: "ws-1", projectId: "PRJ-1", milestoneId: "MIL-1", title: "C", status: "canceled", issueType: "task", sortKey: "c", createdBy: "owner", createdAt: 3 })
    })
    expect(service.listMilestones(caller, "PRJ-1").find(entry => entry.id === "MIL-1")?.progress).toEqual({
      total: 3, scope: 2, completed: 1, started: 1, unstarted: 0,
      excluded: 1, canceled: 1, duplicate: 0, progress: 0.5,
    })
    const renamed = service.updateMilestone(caller, {
      milestoneId: "MIL-1", baseRev: 1, patch: { title: "Beta 2", targetDate: null },
    })
    expect(renamed).toMatchObject({ title: "Beta 2", state: "open", rev: 2, contentRev: 1 })
    expect(renamed.targetDate).toBeUndefined()
    const content = service.updateMilestoneContent(caller, {
      milestoneId: "MIL-1", baseContentRev: 1, md: "新说明",
    })
    expect(content).toMatchObject({ md: "新说明", rev: 2, contentRev: 2 })
    expect(service.getMilestoneForEditor(caller, "MIL-1").contentRev).toBe(2)
    expect(() => service.updateMilestoneContent(caller, { milestoneId: "MIL-1", baseContentRev: 1, md: "过期" }))
      .toThrowError(expect.objectContaining({ code: "storage/conflict" }))
    expect(() => service.updateMilestoneContent(caller, { milestoneId: "MIL-1", baseContentRev: 2 }))
      .toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))

    const reordered = service.reorderMilestones(caller, { projectId: "PRJ-1", ids: ["MIL-2", "MIL-1"] })
    expect(reordered.map(entry => entry.title)).toEqual(["Alpha", "Beta 2"])
    const current = reordered.find(entry => entry.id === "MIL-1")
    expect(current?.rev).toBe(3)
    const deleted = service.deleteMilestone(caller, { milestoneId: "MIL-1", baseRev: 3 })
    expect(deleted).toMatchObject({ id: "MIL-1", rev: 4 })
    expect(handle.read(tx => tx.issues.get("ISS-1"))?.milestoneId).toBeUndefined()
    expect(service.listMilestones(caller, "PRJ-1").map(entry => entry.id)).toEqual(["MIL-2"])
    handle.close()
  })
})
