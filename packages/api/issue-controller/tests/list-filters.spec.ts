import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { openMatterDb } from "@matter/storage-sqlite"
import type { ActorContext, MatterDb } from "@matter/storage"
import { IssueService } from "../src/index.ts"

const dirs: string[] = []
const actor: ActorContext = { kind: "owner", actorId: "owner", workspaceId: "ws-1" }

function db(): MatterDb {
  const dir = mkdtempSync(join(tmpdir(), "matter-issue-filter-"))
  dirs.push(dir)
  return openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: actor.workspaceId })
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("IssueService list filters", () => {
  it("filters by projectId and milestoneId without changing the unfiltered workspace list", () => {
    const handle = db()
    handle.transaction(tx => {
      tx.issues.insert({ id: "ISS-1", workspaceId: "ws-1", projectId: "PRJ-1", milestoneId: "MIL-1", title: "A", status: "todo", issueType: "task", sortKey: "a", createdBy: "owner", createdAt: 1 })
      tx.issues.insert({ id: "ISS-2", workspaceId: "ws-1", projectId: "PRJ-1", milestoneId: "MIL-2", title: "B", status: "todo", issueType: "task", sortKey: "b", createdBy: "owner", createdAt: 2 })
      tx.issues.insert({ id: "ISS-3", workspaceId: "ws-1", projectId: "PRJ-2", title: "C", status: "todo", issueType: "task", sortKey: "c", createdBy: "owner", createdAt: 3 })
    })
    const service = new IssueService(handle)
    expect(service.list({ actor }).map(issue => issue.id)).toEqual(["ISS-1", "ISS-2", "ISS-3"])
    expect(service.list({ actor }, { projectId: "PRJ-1" }).map(issue => issue.id)).toEqual(["ISS-1", "ISS-2"])
    expect(service.list({ actor }, { milestoneId: "MIL-1" }).map(issue => issue.id)).toEqual(["ISS-1"])
    expect(service.list({ actor }, { projectId: "PRJ-1", milestoneId: "MIL-2" }).map(issue => issue.id)).toEqual(["ISS-2"])
    handle.close()
  })
})
