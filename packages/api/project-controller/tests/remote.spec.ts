import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Context } from "@deepseek-ai/cordis"
import type { RemoteError } from "@deepseek-ai/dsh-typert-protocol"
import { afterEach, describe, expect, it } from "vitest"
import { openMatterDb } from "@matter/storage-sqlite"
import type { ActorContext, MatterDb } from "@matter/storage"
import { ProjectRemoteService, ProjectService } from "../src/index.ts"

const dirs: string[] = []
const actor: ActorContext = { kind: "owner", actorId: "owner", workspaceId: "ws-1" }

function host(): { readonly ctx: Context; readonly db: MatterDb; readonly remote: ProjectRemoteService } {
  const dir = mkdtempSync(join(tmpdir(), "matter-project-remote-"))
  dirs.push(dir)
  const ctx = new Context()
  const db = openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: actor.workspaceId })
  return { ctx, db, remote: new ProjectRemoteService(ctx, new ProjectService(db), () => actor) }
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("ProjectRemoteService error mapping", () => {
  it("publishes the namespace on a real Cordis context", () => {
    const { ctx, db, remote } = host()
    expect(remote).toBeInstanceOf(ProjectRemoteService)
    expect(ctx.reflect.get("matterProjects")).toBeInstanceOf(ProjectRemoteService)
    db.close()
  })

  it("maps a stale revision to project/conflict with the current revision", async () => {
    const { db, remote } = host()
    const created = await remote.create({ requestId: "r1", title: "冲突" })
    await remote.update({ projectId: created.id, baseRev: 1, patch: { title: "已改" } })

    const error = await remote.update({ projectId: created.id, baseRev: 1, patch: { title: "过期" } })
      .then(() => undefined, (thrown: RemoteError<"project/conflict">) => thrown)

    expect(error?.code).toBe("project/conflict")
    expect(error?.details).toMatchObject({ projectId: created.id, rev: 2 })
    expect(error?.message).toContain("is at rev 2, not 1")
    db.close()
  })

  it("reports the current content revision for stale milestone and project-update bodies", async () => {
    const { db, remote } = host()
    const project = await remote.create({ requestId: "r1", title: "内容冲突" })
    const milestone = await remote.createMilestone({ requestId: "m1", projectId: project.id, title: "Beta" })
    await remote.updateMilestoneContent({ milestoneId: milestone.id, baseContentRev: 1, md: "第二版" })
    const milestoneError = await remote.updateMilestoneContent({ milestoneId: milestone.id, baseContentRev: 1, md: "过期" })
      .then(() => undefined, (thrown: RemoteError<"project-milestone/conflict">) => thrown)
    expect(milestoneError?.code).toBe("project-milestone/conflict")
    expect(milestoneError?.details).toMatchObject({ milestoneId: milestone.id, rev: 2 })
    expect(milestoneError?.message).toContain("contentRev 2, not 1")

    const update = await remote.createUpdate({ requestId: "u1", projectId: project.id, health: "on-track" })
    await remote.updateUpdate({ updateId: update.id, baseRev: 1, baseContentRev: 1, md: "第二版" })
    const updateError = await remote.updateUpdate({ updateId: update.id, baseRev: 2, baseContentRev: 1, md: "过期" })
      .then(() => undefined, (thrown: RemoteError<"project-update/conflict">) => thrown)
    expect(updateError?.code).toBe("project-update/conflict")
    expect(updateError?.details).toMatchObject({ updateId: update.id, rev: 2 })
    expect(updateError?.message).toContain("contentRev 2, not 1")
    db.close()
  })

  it("maps a missing row to project/not-found", async () => {
    const { db, remote } = host()
    const error = await remote.get("PRJ-404")
      .then(() => undefined, (thrown: RemoteError<"project/not-found">) => thrown)

    expect(error?.code).toBe("project/not-found")
    expect(error?.message).toContain("no project PRJ-404")
    db.close()
  })

  it("maps an invalid request to gateway/bad-request", async () => {
    const { db, remote } = host()
    const error = await remote.create({ requestId: "r1", title: "   " })
      .then(() => undefined, (thrown: RemoteError<"gateway/bad-request">) => thrown)

    expect(error?.code).toBe("gateway/bad-request")
    expect(error?.message).toContain("title must not be blank")
    db.close()
  })
})
