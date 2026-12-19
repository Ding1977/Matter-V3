import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { openMatterDb } from "@matter/storage-sqlite"
import type { ActorContext, MatterDb } from "@matter/storage"
import { ProjectService } from "../src/index.ts"

const dirs: string[] = []
const owner: ActorContext = { kind: "owner", actorId: "owner", workspaceId: "ws-1" }
const author: ActorContext = { kind: "member", actorId: "mem-1", workspaceId: "ws-1" }
const other: ActorContext = { kind: "member", actorId: "mem-2", workspaceId: "ws-1" }
const NOW = Date.parse("2026-12-19T08:00:00Z")

function db(): MatterDb {
  const dir = mkdtempSync(join(tmpdir(), "matter-update-service-"))
  dirs.push(dir)
  return openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: "ws-1" })
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("ProjectService progress updates and derived health", () => {
  it("publishes snapshot updates, exposes latest health on project DTOs, edits/deletes with fallback", () => {
    const handle = db()
    const service = new ProjectService(handle, () => NOW)
    const created = service.create({ actor: owner }, { requestId: "p1", title: "健康项目", status: "active" })
    expect(created.health).toBeUndefined()
    expect(created.healthUpdatedAt).toBeUndefined()
    service.createMilestone({ actor: owner }, { requestId: "m1", projectId: created.id, title: "Beta", targetDate: "2027-01-10" })
    handle.transaction(tx => {
      tx.issues.insert({ id: "ISS-1", workspaceId: "ws-1", projectId: "PRJ-1", milestoneId: "MIL-1", title: "A", status: "done", issueType: "task", sortKey: "a", createdBy: "owner", createdAt: 1 })
      tx.issues.insert({ id: "ISS-2", workspaceId: "ws-1", projectId: "PRJ-1", milestoneId: "MIL-1", title: "B", status: "in_progress", issueType: "task", sortKey: "b", createdBy: "owner", createdAt: 2 })
    })
    const update = service.createUpdate({ actor: author }, { requestId: "u1", projectId: "PRJ-1", health: "at-risk", md: "## 进展\n接口延期" })
    expect(update).toMatchObject({ id: "PUP-1", projectId: "PRJ-1", authorId: "mem-1", health: "at-risk", rev: 1, contentRev: 1 })
    expect(update).not.toHaveProperty("blocks")
    expect(update.snapshot).toMatchObject({
      schema: 1,
      capturedAt: NOW,
      progress: 0.5,
      counts: { total: 2, scope: 2, completed: 1, started: 1, unstarted: 0, excluded: 0 },
      plan: { status: "active" },
    })
    expect(update.snapshot.milestones).toHaveLength(1)
    expect(update.snapshot.milestones[0]).toMatchObject({ id: "MIL-1", title: "Beta", state: "open", progress: 0.5 })
    const editor = service.getUpdateForEditor({ actor: owner }, "PUP-1")
    expect(editor.md).toContain("接口延期")
    expect(JSON.parse(editor.blocksJson)).toHaveLength(2)
    expect(service.get({ actor: owner }, "PRJ-1")).toMatchObject({ health: "at-risk", healthUpdatedAt: NOW })
    expect(service.list({ actor: owner })[0]).toMatchObject({ health: "at-risk", healthUpdatedAt: NOW })

    const edited = service.updateUpdate({ actor: author }, { updateId: "PUP-1", baseRev: 1, health: "on-track", md: "改稿", baseContentRev: 1 })
    expect(edited).toMatchObject({ health: "on-track", md: "改稿", rev: 2, contentRev: 2 })
    expect(edited.snapshot.progress).toBe(0.5)
    expect(service.get({ actor: owner }, "PRJ-1").health).toBe("on-track")
    expect(() => service.updateUpdate({ actor: other }, { updateId: "PUP-1", baseRev: 2, health: "off-track" }))
      .toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))

    const second = service.createUpdate({ actor: author }, { requestId: "u2", projectId: "PRJ-1", health: "off-track" })
    expect(service.get({ actor: owner }, "PRJ-1").health).toBe("off-track")
    expect(service.listUpdates({ actor: owner }, "PRJ-1").map(entry => entry.id)).toEqual(["PUP-2", "PUP-1"])
    service.deleteUpdate({ actor: owner }, { updateId: second.id, baseRev: second.rev })
    expect(service.get({ actor: owner }, "PRJ-1").health).toBe("on-track")
    expect(service.listUpdates({ actor: owner }, "PRJ-1").map(entry => entry.id)).toEqual(["PUP-1"])
    handle.close()
  })
})
