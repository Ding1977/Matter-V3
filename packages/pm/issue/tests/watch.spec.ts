import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { openMatterDb } from "@matter/storage-sqlite"
import type { ActorContext, MatterDb } from "@matter/storage"
import { createIssue, setAssignees } from "../src/index.ts"

const dirs: string[] = []
const actor: ActorContext = { kind: "owner", actorId: "USR-1", workspaceId: "WS-1" }

/**
 * Open a fresh database.
 * @returns the handle.
 */
function host(): MatterDb {
  const dir = mkdtempSync(join(tmpdir(), "matter-issue-watch-"))
  dirs.push(dir)
  return openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: "WS-1" })
}

/**
 * Member ids watching one issue.
 * @param db - database.
 * @param issueId - issue id.
 * @returns watcher ids.
 */
function watchers(db: MatterDb, issueId: string): readonly string[] {
  return db.read((tx) => tx.watches.listWatchers("WS-1", "issue", issueId).map((row) => row.memberId).sort())
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("issue watches", () => {
  it("subscribes the author on creation", () => {
    const db = host()
    const issue = createIssue(db, actor, { requestId: "r1", title: "新工单", issueType: "task" })
    expect(watchers(db, issue.id)).toEqual(["USR-1"])
    db.close()
  })

  it("subscribes assignees given at creation", () => {
    const db = host()
    const issue = createIssue(db, actor, {
      requestId: "r1", title: "新工单", issueType: "task", assignees: ["USR-2", "USR-3"],
    })
    expect(watchers(db, issue.id)).toEqual(["USR-1", "USR-2", "USR-3"])
    db.close()
  })

  it("subscribes a member when they are assigned later", () => {
    const db = host()
    const issue = createIssue(db, actor, { requestId: "r1", title: "新工单", issueType: "task" })
    setAssignees(db, actor, { issueId: issue.id, memberIds: ["USR-2"] })
    expect(watchers(db, issue.id)).toEqual(["USR-1", "USR-2"])
    db.close()
  })

  it("keeps the subscription when an assignee is removed", () => {
    const db = host()
    const issue = createIssue(db, actor, { requestId: "r1", title: "新工单", issueType: "task", assignees: ["USR-2"] })
    setAssignees(db, actor, { issueId: issue.id, memberIds: [] })
    // Unassigning does not unsubscribe: they chose to follow or were pulled in,
    // and only they should decide to leave.
    expect(watchers(db, issue.id)).toEqual(["USR-1", "USR-2"])
    db.close()
  })
})
