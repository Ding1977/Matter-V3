import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { startMatterServer, type RunningMatterServer } from "../src/server.ts"
import { addMember, bootstrap, issueToken } from "../src/admin.ts"

const dirs: string[] = []
const servers: RunningMatterServer[] = []

interface Seeded {
  readonly dir: string
  readonly dbFile: string
  readonly memberToken: string
  readonly otherToken: string
  readonly viewerToken: string
}

/**
 * Seed one database with two members and a viewer.
 * @returns paths and tokens.
 */
function seed(): Seeded {
  const dir = mkdtempSync(join(tmpdir(), "matter-comment-http-"))
  dirs.push(dir)
  const dbFile = join(dir, "matter.sqlite")
  bootstrap({ dbFile, workspaceId: "WS-1", email: "owner@example.com", name: "Owner" })
  addMember({ dbFile, workspaceId: "WS-1", email: "member@example.com", name: "Member", role: "member" })
  addMember({ dbFile, workspaceId: "WS-1", email: "other@example.com", name: "Other", role: "member" })
  addMember({ dbFile, workspaceId: "WS-1", email: "viewer@example.com", name: "Viewer", role: "viewer" })
  return {
    dir,
    dbFile,
    memberToken: issueToken({ dbFile, workspaceId: "WS-1", login: "member@example.com" }).token,
    otherToken: issueToken({ dbFile, workspaceId: "WS-1", login: "other@example.com" }).token,
    viewerToken: issueToken({ dbFile, workspaceId: "WS-1", login: "viewer@example.com" }).token,
  }
}

/**
 * Start the standalone server.
 * @param seeded - seeded database.
 * @returns the running server.
 */
async function serve(seeded: Seeded): Promise<RunningMatterServer> {
  const server = await startMatterServer({
    host: "127.0.0.1", port: 0, dbFile: seeded.dbFile, workspaceId: "WS-1", now: () => 1_000_000,
  })
  servers.push(server)
  return server
}

/**
 * Call one endpoint.
 * @param server - running server.
 * @param token - bearer token.
 * @param endpoint - endpoint key.
 * @param args - named args.
 * @returns status and parsed body.
 */
async function call(server: RunningMatterServer, token: string, endpoint: string, args: Record<string, unknown>): Promise<{ status: number; body: any }> {
  const response = await fetch(`${server.url}/api/${endpoint}`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify({ args }),
  })
  return { status: response.status, body: await response.json() as unknown }
}

afterEach(async () => {
  for (const server of servers.splice(0)) await server.close()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("matterComments HTTP endpoints", () => {
  it("creates a comment, lists it back and shows it as a comment activity item", async () => {
    const seeded = seed()
    const server = await serve(seeded)
    const issue = await call(server, seeded.memberToken, "matterIssues/create", {
      request: { requestId: "i1", title: "Discuss", issueType: "task" },
    })
    expect(issue.body).toMatchObject({ ok: true, value: { id: "ISS-1" } })

    const created = await call(server, seeded.memberToken, "matterComments/create", {
      request: { requestId: "c1", entityKind: "issue", entityId: "ISS-1", md: "第一条评论" },
    })
    expect(created.body).toMatchObject({
      ok: true,
      value: {
        id: "CMT-1", entityKind: "issue", entityId: "ISS-1",
        authorId: "USR-2", authorName: "Member", md: "第一条评论",
      },
    })
    const listed = await call(server, seeded.otherToken, "matterComments/list", {
      entityKind: "issue", entityId: "ISS-1",
    })
    expect(listed.body).toEqual({ ok: true, value: [created.body.value] })

    const activity = await call(server, seeded.memberToken, "matterIssues/getActivity", {
      request: { issueId: "ISS-1", limit: 20 },
    })
    expect(activity.body.ok).toBe(true)
    const commentItem = activity.body.value.items.find((item: { kind: string }) => item.kind === "comment")
    expect(commentItem).toMatchObject({ kind: "comment", eventType: "comment/created", actorId: "USR-2", actorName: "Member" })
    expect(JSON.parse(commentItem.payloadJson)).toMatchObject({ commentId: "CMT-1", md: "第一条评论" })

    // Retried create with the same requestId returns the first comment.
    const retried = await call(server, seeded.memberToken, "matterComments/create", {
      request: { requestId: "c1", entityKind: "issue", entityId: "ISS-1", md: "第一条评论" },
    })
    expect(retried.body).toEqual(created.body)
  })

  it("allows a viewer token to comment and rejects missing entities", async () => {
    const seeded = seed()
    const server = await serve(seeded)
    await call(server, seeded.memberToken, "matterIssues/create", {
      request: { requestId: "i1", title: "Viewer comment", issueType: "task" },
    })
    const viewerCreate = await call(server, seeded.viewerToken, "matterComments/create", {
      request: { requestId: "vc1", entityKind: "issue", entityId: "ISS-1", md: "viewer 评论" },
    })
    expect(viewerCreate.body).toMatchObject({
      ok: true, value: { authorId: "USR-4", authorName: "Viewer", md: "viewer 评论" },
    })
    const viewerList = await call(server, seeded.viewerToken, "matterComments/list", {
      entityKind: "issue", entityId: "ISS-1",
    })
    expect(viewerList.body.value).toHaveLength(1)

    const missing = await call(server, seeded.memberToken, "matterComments/create", {
      request: { requestId: "m1", entityKind: "issue", entityId: "ISS-404", md: "x" },
    })
    expect(missing.body).toMatchObject({ ok: false, error: { code: "comment/not-found" } })
    const missingList = await call(server, seeded.memberToken, "matterComments/list", {
      entityKind: "issue", entityId: "ISS-404",
    })
    expect(missingList.body).toMatchObject({ ok: false, error: { code: "comment/not-found" } })
    const unknownKind = await call(server, seeded.memberToken, "matterComments/list", {
      entityKind: "team", entityId: "TEAM-1",
    })
    expect(unknownKind.body).toMatchObject({ ok: false, error: { code: "comment/invalid-request" } })
  })

  it("comments on projects and documents with visibility checks", async () => {
    const seeded = seed()
    const server = await serve(seeded)
    const project = await call(server, seeded.memberToken, "matterProjects/create", {
      request: { requestId: "p1", title: "Alpha" },
    })
    const projectComment = await call(server, seeded.memberToken, "matterComments/create", {
      request: { requestId: "pc1", entityKind: "project", entityId: project.body.value.id, md: "项目评论" },
    })
    expect(projectComment.body).toMatchObject({ ok: true, value: { entityKind: "project" } })
    const projectActivity = await call(server, seeded.memberToken, "matterProjects/listActivity", {
      request: { projectId: project.body.value.id, limit: 20 },
    })
    expect(projectActivity.body.value.items.some((item: { kind: string }) => item.kind === "comment")).toBe(true)

    const doc = await call(server, seeded.memberToken, "matterDocuments/create", {
      request: { requestId: "d1", kind: "doc", source: "matter", title: "Private", visibility: "private" },
    })
    const privateComment = await call(server, seeded.memberToken, "matterComments/create", {
      request: { requestId: "dc1", entityKind: "document", entityId: doc.body.value.id, md: "私有评论" },
    })
    expect(privateComment.body).toMatchObject({ ok: false, error: { code: "comment/not-found" } })
  })
})
