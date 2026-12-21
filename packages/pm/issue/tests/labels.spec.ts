import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { openMatterDb } from "@matter/storage-sqlite"
import type { ActorContext, MatterDb } from "@matter/storage"
import {
  archiveLabel,
  createIssue,
  createLabel,
  getIssue,
  listLabels,
  updateLabel,
} from "../src/index.ts"

const dirs: string[] = []
const actor: ActorContext = { kind: "member", actorId: "mem-1", workspaceId: "ws-labels" }

function db(): MatterDb {
  const dir = mkdtempSync(join(tmpdir(), "matter-labels-"))
  dirs.push(dir)
  return openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: actor.workspaceId })
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("workspace custom labels", () => {
  it("creates, lists, recolors and archives labels while keeping issue values intact", () => {
    const handle = db()
    const created = createLabel(handle, actor, { name: " 发布 ", color: "green" }, { now: () => 10 })
    expect(created).toMatchObject({ id: "LBL-1", name: "发布", color: "green", workspaceId: actor.workspaceId, createdAt: 10 })
    expect(listLabels(handle, actor.workspaceId)).toEqual([created])

    const recolored = updateLabel(handle, actor, { labelId: created.id, color: "pink" }, { now: () => 20 })
    expect(recolored).toMatchObject({ id: "LBL-1", color: "pink", updatedAt: 20 })

    const issue = createIssue(handle, actor, { requestId: "r1", title: "带标签", issueType: "task", labels: ["发布"] })
    const archived = archiveLabel(handle, actor, created.id, { now: () => 30 })
    expect(archived).toMatchObject({ id: "LBL-1", name: "发布", color: "pink", archivedAt: 30 })
    expect(archiveLabel(handle, actor, created.id, { now: () => 40 })).toEqual(archived)
    expect(getIssue(handle, actor.workspaceId, issue.id).issue.labels).toEqual(["发布"])
    const all = listLabels(handle, actor.workspaceId)
    expect(all).toHaveLength(1)
    expect(all[0]).toMatchObject({ id: "LBL-1", archivedAt: 30 })
  })

  it("rejects blank names, duplicates among active labels, unknown colors and unknown ids", () => {
    const handle = db()
    const created = createLabel(handle, actor, { name: "发布", color: "blue" })
    expect(() => createLabel(handle, actor, { name: "  ", color: "blue" })).toThrow(/must not be blank/)
    expect(() => createLabel(handle, actor, { name: "发布", color: "blue" })).toThrow(/already exists/)
    expect(() => createLabel(handle, actor, { name: "另一个", color: "neon" })).toThrow(/unknown label color/)
    expect(() => updateLabel(handle, actor, { labelId: "LBL-404", color: "red" })).toThrow(/unknown active label/)
    expect(() => updateLabel(handle, actor, { labelId: created.id, color: "neon" })).toThrow(/unknown label color/)
    expect(() => archiveLabel(handle, actor, "LBL-404")).toThrow(/unknown label/)

    archiveLabel(handle, actor, created.id)
    const reused = createLabel(handle, actor, { name: "发布", color: "red" })
    expect(reused.id).toBe("LBL-2")
    expect(listLabels(handle, actor.workspaceId).map(label => label.id)).toEqual(["LBL-1", "LBL-2"])
  })
})
