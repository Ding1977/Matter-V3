import { mkdtempSync, rmSync } from "node:fs"
import { createServer as createHttpServer, type Server } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Context } from "@deepseek-ai/cordis"
import { afterEach, describe, expect, it } from "vitest"
import { addMember, bootstrap, issueToken } from "../src/admin.ts"
import { startMatterServer, type RunningMatterServer } from "../src/server.ts"
import { apply as applyProject } from "../../project-controller/src/host.ts"
import { apply as applyIssue } from "../../issue-controller/src/host.ts"
import { apply as applyDocument } from "../../document-controller/src/host.ts"
import { apply as applyReferences } from "../../references-controller/src/host.ts"
import { apply as applyRealtime } from "../../realtime-controller/src/host.ts"
import type { ProjectRemoteService } from "../../project-controller/src/remote.ts"
import type { IssueRemoteService } from "../../issue-controller/src/remote.ts"
import type { DocumentRemoteService } from "../../document-controller/src/remote.ts"
import type { ReferencesRemoteService } from "../../references-controller/src/remote.ts"
import type { RealtimeRemoteService } from "../../realtime-controller/src/remote.ts"
import type { EventFrameDto } from "../../realtime-controller/src/dto.ts"

const dirs: string[] = []
const servers: RunningMatterServer[] = []
const httpServers: Server[] = []
const contexts: Context[] = []

interface Seeded {
  readonly dbFile: string
  readonly memberToken: string
  readonly viewerToken: string
  readonly ownerToken: string
}

function seed(): Seeded {
  const dir = mkdtempSync(join(tmpdir(), "matter-remote-mode-"))
  dirs.push(dir)
  const dbFile = join(dir, "matter.sqlite")
  const owner = bootstrap({ dbFile, workspaceId: "WS-1", email: "owner@example.com", name: "Owner" })
  addMember({ dbFile, workspaceId: "WS-1", email: "member@example.com", name: "Member", role: "member" })
  addMember({ dbFile, workspaceId: "WS-1", email: "viewer@example.com", name: "Viewer", role: "viewer" })
  return {
    dbFile,
    ownerToken: owner.token,
    memberToken: issueToken({ dbFile, workspaceId: "WS-1", login: "member@example.com" }).token,
    viewerToken: issueToken({ dbFile, workspaceId: "WS-1", login: "viewer@example.com" }).token,
  }
}

async function serve(seeded: Seeded): Promise<RunningMatterServer> {
  const server = await startMatterServer({ host: "127.0.0.1", port: 0, dbFile: seeded.dbFile, workspaceId: "WS-1", now: () => 1_000 })
  servers.push(server)
  return server
}

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  for (const server of httpServers.splice(0)) await new Promise<void>(resolve => server.close(() => resolve()))
  for (const server of servers.splice(0)) await server.close()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("DSH controllers in remote mode", () => {
  it("forwards the five Remote namespaces over HTTP without opening a local database", async () => {
    const seeded = seed()
    const server = await serve(seeded)
    process.env["MATTER_REMOTE_MODE_TOKEN"] = seeded.memberToken
    const ctx = new Context()
    contexts.push(ctx)
    const routes = new Map<string, (req: unknown, res: unknown) => unknown>()
    ctx.provide("webServer", {
      register(route: { readonly path: string; readonly handler: (req: unknown, res: unknown) => unknown }) {
        routes.set(route.path, route.handler)
        return () => { routes.delete(route.path) }
      },
    } as never)
    const remote = { url: server.url, tokenEnv: "MATTER_REMOTE_MODE_TOKEN" }
    applyProject(ctx, { workspaceId: "WS-1", remote })
    applyIssue(ctx, { workspaceId: "WS-1", remote })
    applyDocument(ctx, { workspaceId: "WS-1", remote })
    applyReferences(ctx, { workspaceId: "WS-1", remote })
    applyRealtime(ctx, { workspaceId: "WS-1", remote, now: () => 1_000 })

    expect(ctx.get("matterDb")).toBeUndefined()
    const projects = ctx.get("matterProjects") as ProjectRemoteService
    const issues = ctx.get("matterIssues") as IssueRemoteService
    const documents = ctx.get("matterDocuments") as DocumentRemoteService
    const references = ctx.get("matterReferences") as ReferencesRemoteService
    const realtime = ctx.get("matterEvents") as RealtimeRemoteService

    const project = await projects.create({ requestId: "p1", title: "Remote project" })
    expect(project).toMatchObject({ id: "PRJ-1", title: "Remote project" })
    const issue = await issues.create({ requestId: "i1", title: "Remote issue", issueType: "task" })
    expect(issue).toMatchObject({ id: "ISS-1", title: "Remote issue" })
    const doc = await documents.create({ requestId: "d1", kind: "doc", source: "matter", title: "Remote doc" })
    expect(doc.title).toBe("Remote doc")
    expect((await documents.tree()).length).toBeGreaterThanOrEqual(1)
    const refs = await references.issueReferences(issue.id)
    expect(refs).toMatchObject({ status: "ok", id: "ISS-1" })
    const conflict = await projects.update({ projectId: project.id, baseRev: 9, patch: { title: "Stale" } })
      .then(() => undefined, (error: { code?: string; details?: unknown }) => error)
    expect(conflict).toMatchObject({ code: "project/conflict", details: { projectId: "PRJ-1", rev: 1 } })

    const controller = new AbortController()
    const frames: EventFrameDto[] = []
    for await (const frame of realtime.follow({ since: 0 }, controller.signal)) {
      frames.push(frame)
      if (frames.length > 0) controller.abort()
    }
    expect(frames.length).toBeGreaterThan(0)
    expect(frames[0]).toHaveProperty("seq")

    expect(routes.has("/api/v1/events")).toBe(true)
    const proxy = createHttpServer((req, res) => { void routes.get("/api/v1/events")!(req, res) })
    httpServers.push(proxy)
    await new Promise<void>(resolve => proxy.listen(0, "127.0.0.1", resolve))
    const address = proxy.address()
    if (address === null || typeof address === "string") throw new Error("no port")
    const proxyUrl = `http://127.0.0.1:${String(address.port)}/api/v1/events?since=0`
    const denied = await fetch(proxyUrl)
    expect(denied.status).toBe(401)
    const stream = await fetch(proxyUrl, { headers: { authorization: `Bearer ${seeded.viewerToken}` } })
    expect(stream.status).toBe(200)
    const reader = stream.body!.getReader()
    const decoder = new TextDecoder()
    let text = ""
    const deadline = Date.now() + 3_000
    while (!text.includes("data: ") && Date.now() < deadline) {
      const chunk = await Promise.race([
        reader.read(),
        new Promise<{ done: true; value?: undefined }>(resolve => setTimeout(() => resolve({ done: true }), 500)),
      ])
      if (chunk.done) break
      text += decoder.decode(chunk.value)
    }
    await reader.cancel()
    expect(text).toContain("data: ")
  })
})
