import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { openMatterDb } from "@matter/storage-sqlite"
import type { ActorContext, MatterDb } from "@matter/storage"
import { createProject, getProject } from "@matter/project"
import {
  PROJECT_TOOL_ACTIONS,
  PROJECT_TOOL_PERMISSIONS,
  runProjectAction,
} from "../src/index.ts"

const dirs: string[] = []
const actor: ActorContext = { kind: "owner", actorId: "owner", workspaceId: "ws-1" }

function db(): MatterDb {
  const dir = mkdtempSync(join(tmpdir(), "matter-tool-project-"))
  dirs.push(dir)
  return openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: actor.workspaceId })
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("matter_project native tool operations", () => {
  it("lists and reads projects with derived progress/health without mutating on draft", () => {
    const handle = db()
    const project = createProject(handle, actor, {
      requestId: "r1", title: "交付项目", summary: "一句话", updateCadence: "weekly",
    }).project
    const listed = runProjectAction({ db: handle, workspaceId: "ws-1", actor, now: () => Date.now() }, "list", {}) as readonly Record<string, unknown>[]
    expect(listed).toHaveLength(1)
    expect(listed[0]).toMatchObject({ id: project.id, summary: "一句话", progress: { progress: null } })
    const draft = runProjectAction({ db: handle, workspaceId: "ws-1", actor }, "draftUpdate", { projectId: project.id }) as {
      draft: boolean
      md: string
      citations: readonly { id: string }[]
    }
    expect(draft.draft).toBe(true)
    expect(draft).not.toHaveProperty("health")
    expect(draft.md).toContain("进展草稿")
    expect(draft.citations[0]?.id).toBe(project.id)
    expect(getProject(handle, "ws-1", project.id).rev).toBe(1)
    handle.close()
  })

  it("publishes updates through the same domain write path and permissions", () => {
    const handle = db()
    const project = createProject(handle, actor, { requestId: "r1", title: "发布" }).project
    const result = runProjectAction({ db: handle, workspaceId: "ws-1", actor, now: () => 1_000 }, "createUpdate", {
      projectId: project.id, requestId: "u1", health: "at-risk", md: "本周风险",
    }) as { update: { id: string; health: string; snapshot: unknown } }
    expect(result.update).toMatchObject({ id: "PUP-1", health: "at-risk" })
    expect(PROJECT_TOOL_ACTIONS).toEqual(["list", "get", "draftUpdate", "createUpdate"])
    expect(PROJECT_TOOL_PERMISSIONS.createUpdate).toBe("project.write")
    expect(PROJECT_TOOL_PERMISSIONS.draftUpdate).toBe("resource.view")
    handle.close()
  })
})
