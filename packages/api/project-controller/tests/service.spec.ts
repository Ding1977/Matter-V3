import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { openMatterDb } from "@matter/storage-sqlite"
import type { ActorContext, MatterDb } from "@matter/storage"
import { ProjectService, emptyProgress, toProjectDto } from "../src/index.ts"

const dirs: string[] = []
const actor: ActorContext = { kind: "owner", actorId: "owner", workspaceId: "ws-1" }
const caller = { actor }

function db(): MatterDb {
  const dir = mkdtempSync(join(tmpdir(), "matter-project-controller-"))
  dirs.push(dir)
  return openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: actor.workspaceId })
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("ProjectService", () => {
  it("creates, lists, reads, updates, and archives through the remote contract", () => {
    const handle = db()
    const service = new ProjectService(handle)

    const created = service.create(caller, { requestId: "r1", title: "首批项目", key: "FIRST" })
    expect(created).toMatchObject({ id: "PRJ-1", key: "FIRST", status: "planned", rev: 1 })
    expect(service.list(caller)).toHaveLength(1)
    expect(service.get(caller, created.id).title).toBe("首批项目")

    const updated = service.update(caller, { projectId: created.id, baseRev: 1, patch: { title: "改名" } })
    expect(updated).toMatchObject({ title: "改名", rev: 2 })

    const archived = service.archive(caller, { projectId: created.id, baseRev: 2 })
    expect(archived.status).toBe("planned")
    expect(archived.archivedAt).toBeTypeOf("number")
    expect(service.list(caller)).toEqual([])
    expect(service.list(caller, { includeArchived: true })).toHaveLength(1)
    const restored = service.unarchive(caller, { projectId: created.id, baseRev: 3 })
    expect(restored.archivedAt).toBeUndefined()
    expect(service.list(caller)).toHaveLength(1)
    handle.close()
  })

  it("keeps the wire shape free of extension props and undefined fields", () => {
    const handle = db()
    const service = new ProjectService(handle)
    const created = service.create(caller, { requestId: "r1", title: "带扩展" })

    expect(Object.keys(created)).not.toContain("props")
    const raw = JSON.parse(JSON.stringify(created)) as Record<string, unknown>
    expect(raw).not.toHaveProperty("priority")
    expect(raw).not.toHaveProperty("props")
    handle.close()
  })

  it("surfaces a stale revision as a storage conflict", () => {
    const handle = db()
    const service = new ProjectService(handle)
    const created = service.create(caller, { requestId: "r1", title: "x" })
    service.update(caller, { projectId: created.id, baseRev: 1, patch: { title: "y" } })

    expect(() => service.update(caller, { projectId: created.id, baseRev: 1, patch: { title: "z" } }))
      .toThrowError(expect.objectContaining({ code: "storage/conflict" }))
    handle.close()
  })

  it("projects a stored record deterministically", () => {
    const dto = toProjectDto({
      id: "PRJ-9", workspaceId: "ws-1", key: "K", title: "T", status: "active",
      labels: [], rev: 3, createdAt: 1, updatedAt: 2,
    })
    expect(dto).toEqual({
      id: "PRJ-9", workspaceId: "ws-1", key: "K", title: "T", status: "active", labels: [],
      memberIds: [], progress: emptyProgress(), rev: 3, createdAt: 1, updatedAt: 2,
    })
  })
})
