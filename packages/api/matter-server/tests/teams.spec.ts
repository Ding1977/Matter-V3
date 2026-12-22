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
  readonly adminToken: string
  readonly memberToken: string
  readonly otherToken: string
  readonly viewerToken: string
}

/**
 * Seed one database with admin, two members and a viewer.
 * @returns paths and tokens.
 */
function seed(): Seeded {
  const dir = mkdtempSync(join(tmpdir(), "matter-team-http-"))
  dirs.push(dir)
  const dbFile = join(dir, "matter.sqlite")
  bootstrap({ dbFile, workspaceId: "WS-1", email: "owner@example.com", name: "Owner" })
  addMember({ dbFile, workspaceId: "WS-1", email: "admin@example.com", name: "Admin", role: "admin" })
  addMember({ dbFile, workspaceId: "WS-1", email: "member@example.com", name: "Member", role: "member" })
  addMember({ dbFile, workspaceId: "WS-1", email: "other@example.com", name: "Other", role: "member" })
  addMember({ dbFile, workspaceId: "WS-1", email: "viewer@example.com", name: "Viewer", role: "viewer" })
  return {
    dir,
    dbFile,
    adminToken: issueToken({ dbFile, workspaceId: "WS-1", login: "admin@example.com" }).token,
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

describe("matterTeams HTTP endpoints", () => {
  it("creates, filters, manages and archives teams through the service", async () => {
    const seeded = seed()
    const server = await serve(seeded)
    const deniedCreate = await call(server, seeded.memberToken, "matterTeams/create", {
      request: { requestId: "t0", name: "Nope" },
    })
    expect(deniedCreate.body).toMatchObject({ ok: false, error: { code: "remote-access/denied", details: { action: "team.create" } } })
    const created = await call(server, seeded.adminToken, "matterTeams/create", {
      request: { requestId: "t1", name: "Platform" },
    })
    expect(created.body).toMatchObject({ ok: true, value: { id: "TEAM-1", slug: "platform", visibility: "workspace" } })
    const closed = await call(server, seeded.adminToken, "matterTeams/create", {
      request: {
        requestId: "t2", name: "Closed", visibility: "private",
        members: [{ memberId: "USR-3", role: "lead" }],
      },
    })
    expect(closed.body).toMatchObject({ ok: true, value: { id: "TEAM-2", visibility: "private" } })
    expect(closed.body.value.members.map((member: { memberId: string }) => member.memberId).sort()).toEqual(["USR-2", "USR-3"])

    const adminList = await call(server, seeded.adminToken, "matterTeams/list", {})
    expect(adminList.body.value.map((team: { id: string }) => team.id)).toEqual(["TEAM-1", "TEAM-2"])
    const memberList = await call(server, seeded.memberToken, "matterTeams/list", {})
    expect(memberList.body.value.map((team: { id: string }) => team.id)).toEqual(["TEAM-1", "TEAM-2"])
    const otherList = await call(server, seeded.otherToken, "matterTeams/list", {})
    expect(otherList.body.value.map((team: { id: string }) => team.id)).toEqual(["TEAM-1"])
    const viewerList = await call(server, seeded.viewerToken, "matterTeams/list", {})
    expect(viewerList.body.value.map((team: { id: string }) => team.id)).toEqual(["TEAM-1"])
    const hidden = await call(server, seeded.otherToken, "matterTeams/get", { teamId: "TEAM-2" })
    expect(hidden.body).toMatchObject({ ok: false, error: { code: "team/not-found" } })

    const leadUpdate = await call(server, seeded.memberToken, "matterTeams/update", {
      request: { teamId: "TEAM-2", patch: { name: "Closed Core" } },
    })
    expect(leadUpdate.body).toMatchObject({ ok: true, value: { name: "Closed Core" } })
    const otherUpdate = await call(server, seeded.otherToken, "matterTeams/update", {
      request: { teamId: "TEAM-2", patch: { name: "Nope" } },
    })
    expect(otherUpdate.body).toMatchObject({ ok: false, error: { code: "team/not-found" } })
    const roster = await call(server, seeded.memberToken, "matterTeams/setMembers", {
      request: {
        teamId: "TEAM-2",
        members: [{ memberId: "USR-3", role: "lead" }, { memberId: "USR-4", role: "member" }],
      },
    })
    expect(roster.body.value.members.map((member: { memberId: string }) => member.memberId).sort()).toEqual(["USR-3", "USR-4"])
    const nowVisible = await call(server, seeded.otherToken, "matterTeams/get", { teamId: "TEAM-2" })
    expect(nowVisible.body).toMatchObject({ ok: true, value: { id: "TEAM-2" } })

    const archived = await call(server, seeded.adminToken, "matterTeams/archive", { teamId: "TEAM-1" })
    expect(archived.body.value.archivedAt).toBe(1_000_000)
    const liveList = await call(server, seeded.adminToken, "matterTeams/list", {})
    expect(liveList.body.value.map((team: { id: string }) => team.id)).toEqual(["TEAM-2"])
    const withArchived = await call(server, seeded.adminToken, "matterTeams/list", { options: { includeArchived: true } })
    expect(withArchived.body.value.map((team: { id: string }) => team.id)).toEqual(["TEAM-1", "TEAM-2"])
    const invalidRoster = await call(server, seeded.adminToken, "matterTeams/setMembers", {
      request: { teamId: "TEAM-2", members: [{ memberId: "USR-3", role: "owner" }] },
    })
    expect(invalidRoster.body).toMatchObject({ ok: false, error: { code: "team/invalid-request" } })
  })

  it("hides team-scoped resources from non-members while keeping them for the team and admins", async () => {
    const seeded = seed()
    const server = await serve(seeded)
    const team = await call(server, seeded.adminToken, "matterTeams/create", {
      request: {
        requestId: "t1", name: "Private", visibility: "private",
        members: [{ memberId: "USR-3", role: "lead" }],
      },
    })
    expect(team.body.ok).toBe(true)
    const project = await call(server, seeded.adminToken, "matterProjects/create", {
      request: { requestId: "p1", title: "Secret Project", teamId: "TEAM-1" },
    })
    expect(project.body.ok).toBe(true)
    const issue = await call(server, seeded.adminToken, "matterIssues/create", {
      request: { requestId: "i1", title: "Secret Issue", issueType: "task", teamId: "TEAM-1" },
    })
    expect(issue.body.ok).toBe(true)
    const doc = await call(server, seeded.adminToken, "matterDocuments/create", {
      request: { requestId: "d1", kind: "doc", source: "matter", title: "Secret Doc", teamId: "TEAM-1" },
    })
    expect(doc.body.ok).toBe(true)

    const memberProjects = await call(server, seeded.memberToken, "matterProjects/list", {})
    expect(memberProjects.body.value.map((row: { id: string }) => row.id)).toEqual(["PRJ-1"])
    const memberIssues = await call(server, seeded.memberToken, "matterIssues/list", {})
    expect(memberIssues.body.value.map((row: { id: string }) => row.id)).toEqual(["ISS-1"])
    const memberDocs = await call(server, seeded.memberToken, "matterDocuments/list", {})
    expect(memberDocs.body.value.map((row: { title: string }) => row.title)).toContain("Secret Doc")
    const memberRefs = await call(server, seeded.memberToken, "matterReferences/issueReferences", { issueId: "ISS-1" })
    expect(memberRefs.body).toMatchObject({ ok: true, value: { status: "ok", id: "ISS-1" } })

    const otherProjects = await call(server, seeded.otherToken, "matterProjects/list", {})
    expect(otherProjects.body.value).toEqual([])
    const otherIssues = await call(server, seeded.otherToken, "matterIssues/list", {})
    expect(otherIssues.body.value).toEqual([])
    const otherDocs = await call(server, seeded.otherToken, "matterDocuments/list", {})
    expect(otherDocs.body.value.map((row: { title: string }) => row.title)).not.toContain("Secret Doc")
    expect((await call(server, seeded.otherToken, "matterProjects/get", { projectId: "PRJ-1" })).body)
      .toMatchObject({ ok: false, error: { code: "project/not-found" } })
    expect((await call(server, seeded.otherToken, "matterIssues/get", { issueId: "ISS-1" })).body)
      .toMatchObject({ ok: false, error: { code: "issue/not-found" } })
    expect((await call(server, seeded.otherToken, "matterDocuments/get", { documentId: doc.body.value.id })).body)
      .toMatchObject({ ok: false, error: { code: "document/not-found" } })
    expect((await call(server, seeded.otherToken, "matterReferences/issueReferences", { issueId: "ISS-1" })).body)
      .toMatchObject({ ok: true, value: { status: "unavailable" } })
    const viewerProjects = await call(server, seeded.viewerToken, "matterProjects/list", {})
    expect(viewerProjects.body.value).toEqual([])
  })

  it("carries teamId on projects, issues and documents", async () => {
    const seeded = seed()
    const server = await serve(seeded)
    const team = await call(server, seeded.adminToken, "matterTeams/create", {
      request: { requestId: "t1", name: "Platform" },
    })
    expect(team.body.ok).toBe(true)
    const project = await call(server, seeded.memberToken, "matterProjects/create", {
      request: { requestId: "p1", title: "Alpha", teamId: "TEAM-1" },
    })
    expect(project.body).toMatchObject({ ok: true, value: { teamId: "TEAM-1" } })
    const issue = await call(server, seeded.memberToken, "matterIssues/create", {
      request: { requestId: "i1", title: "Triage", issueType: "task", teamId: "TEAM-1" },
    })
    expect(issue.body).toMatchObject({ ok: true, value: { teamId: "TEAM-1" } })
    const doc = await call(server, seeded.memberToken, "matterDocuments/create", {
      request: { requestId: "d1", kind: "doc", source: "matter", title: "Runbook", teamId: "TEAM-1" },
    })
    expect(doc.body).toMatchObject({ ok: true, value: { teamId: "TEAM-1" } })
    const cleared = await call(server, seeded.memberToken, "matterProjects/update", {
      request: { projectId: project.body.value.id, baseRev: 1, patch: { teamId: null } },
    })
    expect(cleared.body).toMatchObject({ ok: true, value: { rev: 2 } })
    expect(cleared.body.value).not.toHaveProperty("teamId")
    const badTeam = await call(server, seeded.memberToken, "matterIssues/create", {
      request: { requestId: "i2", title: "Bad", issueType: "task", teamId: "TEAM-404" },
    })
    expect(badTeam.body).toMatchObject({ ok: false, error: { code: "gateway/bad-request" } })
  })
})
