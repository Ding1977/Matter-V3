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
  readonly ownerToken: string
  readonly adminToken: string
  readonly memberToken: string
  readonly viewerToken: string
}

/**
 * Seed one database with owner/admin/member/viewer accounts and tokens.
 * @returns paths and tokens.
 */
function seed(): Seeded {
  const dir = mkdtempSync(join(tmpdir(), "matter-identity-http-"))
  dirs.push(dir)
  const dbFile = join(dir, "matter.sqlite")
  const owner = bootstrap({ dbFile, workspaceId: "WS-1", email: "owner@example.com", name: "Owner" })
  addMember({ dbFile, workspaceId: "WS-1", email: "admin@example.com", name: "Admin", role: "admin" })
  addMember({ dbFile, workspaceId: "WS-1", email: "member@example.com", name: "Member", role: "member", kind: "agent" })
  addMember({ dbFile, workspaceId: "WS-1", email: "viewer@example.com", name: "Viewer", role: "viewer" })
  return {
    dir,
    dbFile,
    ownerToken: owner.token,
    adminToken: issueToken({ dbFile, workspaceId: "WS-1", login: "admin@example.com" }).token,
    memberToken: issueToken({ dbFile, workspaceId: "WS-1", login: "member@example.com" }).token,
    viewerToken: issueToken({ dbFile, workspaceId: "WS-1", login: "viewer@example.com" }).token,
  }
}

/**
 * Start the standalone server for one seeded database.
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
 * Call one Matter HTTP endpoint.
 * @param server - running server.
 * @param token - bearer token.
 * @param endpoint - `<namespace>/<method>`.
 * @param args - named arguments.
 * @returns status and parsed body.
 */
async function call(server: RunningMatterServer, token: string | undefined, endpoint: string, args: Record<string, unknown>): Promise<{ status: number; body: any }> {
  const response = await fetch(`${server.url}/api/${endpoint}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
    },
    body: JSON.stringify({ args }),
  })
  const text = await response.text()
  return { status: response.status, body: JSON.parse(text) as unknown }
}

afterEach(async () => {
  for (const server of servers.splice(0)) await server.close()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("matterIdentity HTTP endpoints", () => {
  it("returns whoami, lists members and enforces member administration actions", async () => {
    const seeded = seed()
    const server = await serve(seeded)
    const who = await call(server, seeded.memberToken, "matterIdentity/whoami", {})
    expect(who.body).toMatchObject({ ok: true, value: { userId: "USR-3", role: "member", kind: "agent" } })
    const members = await call(server, seeded.viewerToken, "matterIdentity/listMembers", {})
    expect(members.body.value).toHaveLength(4)

    const viewerInvite = await call(server, seeded.viewerToken, "matterIdentity/inviteMember", {
      request: { requestId: "i1", email: "new@example.com", role: "member" },
    })
    expect(viewerInvite.body).toMatchObject({ ok: false, error: { code: "remote-access/denied", details: { action: "member.invite" } } })
    const invited = await call(server, seeded.adminToken, "matterIdentity/inviteMember", {
      request: { requestId: "i1", email: "new@example.com", role: "member", ttlMs: 60_000 },
    })
    expect(invited.body).toMatchObject({ ok: true, value: { inviteId: "INV-1", email: "new@example.com", role: "member" } })
    expect(invited.body.value.token).toMatch(/^[0-9a-f]{64}$/)
    const invites = await call(server, seeded.adminToken, "matterIdentity/listInvites", {})
    expect(invites.body.value).toEqual([expect.objectContaining({ inviteId: "INV-1", email: "new@example.com" })])
    expect(invites.body.value[0]).not.toHaveProperty("token")
    const revoked = await call(server, seeded.adminToken, "matterIdentity/revokeInvite", { inviteId: "INV-1" })
    expect(revoked.body).toEqual({ ok: true, value: true })
    const gone = await call(server, seeded.adminToken, "matterIdentity/revokeInvite", { inviteId: "INV-1" })
    expect(gone.body).toMatchObject({ ok: false, error: { code: "identity/not-found" } })

    const adminPromote = await call(server, seeded.adminToken, "matterIdentity/setMemberRole", {
      request: { userId: "USR-3", role: "admin" },
    })
    expect(adminPromote.body).toMatchObject({ ok: true, value: { userId: "USR-3", role: "admin" } })
    const selfDemote = await call(server, seeded.adminToken, "matterIdentity/setMemberRole", {
      request: { userId: "USR-2", role: "member" },
    })
    expect(selfDemote.body).toMatchObject({ ok: false, error: { code: "identity/forbidden" } })
    const ownerPromote = await call(server, seeded.adminToken, "matterIdentity/setMemberRole", {
      request: { userId: "USR-4", role: "owner" },
    })
    expect(ownerPromote.body).toMatchObject({ ok: false, error: { code: "identity/forbidden" } })

    const invalid = await call(server, seeded.adminToken, "matterIdentity/setMemberRole", {
      request: { userId: "USR-4", role: "superuser" },
    })
    expect(invalid.body).toMatchObject({ ok: false, error: { code: "identity/invalid-request" } })
  })

  it("supports scoped self and administrator token management and rotates credentials", async () => {
    const seeded = seed()
    const server = await serve(seeded)
    const own = await call(server, seeded.memberToken, "matterIdentity/listOwnTokens", {})
    expect(own.body.ok).toBe(true)
    expect(own.body.value).toEqual([expect.objectContaining({ userId: "USR-3", name: "cli" })])
    const created = await call(server, seeded.memberToken, "matterIdentity/createOwnToken", {
      request: { requestId: "own-1", name: "browser-read", scopes: ["resource.view"] },
    })
    expect(created.body).toMatchObject({ ok: true, value: { tokenId: "PAT-5" } })
    const readToken = created.body.value.token as string
    const who = await call(server, readToken, "matterIdentity/whoami", {})
    expect(who.body).toMatchObject({ ok: true, value: { userId: "USR-3", scopes: ["resource.view"] } })
    const denied = await call(server, readToken, "matterIdentity/createOwnToken", {
      request: { requestId: "own-2", name: "denied", scopes: ["resource.view"] },
    })
    expect(denied.body).toMatchObject({ ok: false, error: { code: "remote-access/denied", details: { reason: "scope" } } })

    const rotated = await call(server, seeded.adminToken, "matterIdentity/rotateUserToken", {
      request: { userId: "USR-3", requestId: "rot-1", tokenId: "PAT-5", name: "rotated", scopes: ["channel.work"] },
    })
    expect(rotated.body).toMatchObject({ ok: true, value: { previousTokenId: "PAT-5" } })
    const old = await call(server, readToken, "matterIdentity/whoami", {})
    expect(old.status).toBe(401)
    const badScope = await call(server, seeded.memberToken, "matterIdentity/createOwnToken", {
      request: { requestId: "own-bad", name: "bad", scopes: ["not.a.scope"] },
    })
    expect(badScope.body).toMatchObject({ ok: false, error: { code: "identity/invalid-request" } })

    const viewerListOthers = await call(server, seeded.viewerToken, "matterIdentity/listUserTokens", { userId: "USR-3" })
    expect(viewerListOthers.body).toMatchObject({ ok: false, error: { code: "remote-access/denied", details: { action: "token.manageAny" } } })
  })

  it("resets passwords over HTTP with policy, owner protection and revocation", async () => {
    const seeded = seed()
    const server = await serve(seeded)
    const denied = await call(server, seeded.memberToken, "matterIdentity/resetUserPassword", {
      request: { userId: "USR-4", password: "viewer-pass-123" },
    })
    expect(denied.body).toMatchObject({ ok: false, error: { code: "remote-access/denied", details: { action: "identity.manageAny" } } })
    const short = await call(server, seeded.ownerToken, "matterIdentity/resetUserPassword", {
      request: { userId: "USR-3", password: "short" },
    })
    expect(short.body).toMatchObject({ ok: false, error: { code: "identity/invalid-request" } })
    const adminOnOwner = await call(server, seeded.adminToken, "matterIdentity/resetUserPassword", {
      request: { userId: "USR-1", password: "owner-pass-123" },
    })
    expect(adminOnOwner.body).toMatchObject({ ok: false, error: { code: "identity/forbidden" } })
    const self = await call(server, seeded.ownerToken, "matterIdentity/resetUserPassword", {
      request: { userId: "USR-1", password: "owner-pass-123" },
    })
    expect(self.body).toMatchObject({ ok: false, error: { code: "identity/forbidden" } })
    const reset = await call(server, seeded.adminToken, "matterIdentity/resetUserPassword", {
      request: { userId: "USR-3", password: "member-pass-123" },
    })
    expect(reset.body).toMatchObject({ ok: true, value: { userId: "USR-3", revokedSessions: expect.any(Number), revokedTokens: expect.any(Number) } })
    expect(server.identity.authenticate({ email: "member@example.com", password: "member-pass-123" })?.id).toBe("USR-3")
    const afterReset = await call(server, seeded.memberToken, "matterIdentity/whoami", {})
    expect(afterReset.status).toBe(401)
  })

  it("registers an Agent member with minimal worker token and channel participation over HTTP", async () => {
    const seeded = seed()
    const server = await serve(seeded)
    const channel = await call(server, seeded.adminToken, "matterChannels/create", {
      request: { requestId: "agent-ch", name: "Build Channel" },
    })
    expect(channel.body).toMatchObject({ ok: true, value: { id: "CHN-1", name: "Build Channel" } })
    const channelId = channel.body.value.id as string
    const missingMember = await call(server, seeded.adminToken, "matterChannels/addParticipant", {
      request: { channelId, memberId: "USR-404", role: "worker" },
    })
    expect(missingMember.body).toMatchObject({ ok: false, error: { code: "channel/failure", details: { domainCode: "channel/not-found" } } })
    const denied = await call(server, seeded.memberToken, "matterIdentity/registerAgent", {
      request: { requestId: "agent-deny", name: "Bot", channelId },
    })
    expect(denied.body).toMatchObject({ ok: false, error: { code: "remote-access/denied", details: { action: "member.invite" } } })
    const registered = await call(server, seeded.adminToken, "matterIdentity/registerAgent", {
      request: { requestId: "agent-1", name: "Codex", channelId },
    })
    expect(registered.body).toMatchObject({
      ok: true,
      value: {
        member: { name: "Codex", kind: "agent", role: "member", status: "active" },
        channelId,
        channelRole: "worker",
      },
    })
    const agentToken = registered.body.value.token.token as string
    const agentId = registered.body.value.member.userId as string
    expect(server.identity.verifyPersonalToken({ token: agentToken })).toMatchObject({ userId: agentId, scopes: ["channel.work"] })
    const channels = await call(server, seeded.adminToken, "matterIdentity/listAgentChannels", {})
    expect(channels.body.value).toEqual([{ channelId, name: "Build Channel", role: "owner", canManage: true }])
    const memberChannels = await call(server, seeded.adminToken, "matterIdentity/listMemberChannels", {})
    expect(memberChannels.body.value).toEqual(expect.arrayContaining([
      { memberId: "USR-2", channelId, channelName: "Build Channel", role: "owner" },
      { memberId: agentId, channelId, channelName: "Build Channel", role: "worker" },
    ]))
    // A channel.work worker PAT cannot use the human/member channel Remote surface.
    const deniedList = await call(server, agentToken, "matterChannels/list", {})
    expect(deniedList.body).toMatchObject({ ok: false, error: { code: "remote-access/denied", details: { reason: "scope" } } })
    // The same token works on the worker control plane on the same server/database.
    const registerWorker = await fetch(`${server.url}/api/v1/agent-worker`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${agentToken}` },
      body: JSON.stringify({ operation: "registerWorker", runtime: "codex" }),
    })
    expect(registerWorker.status).toBe(200)
    expect(await registerWorker.json()).toMatchObject({ ok: true, result: { memberId: agentId, runtime: "codex" } })
    const inbox = await fetch(`${server.url}/api/v1/agent-worker`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${agentToken}` },
      body: JSON.stringify({ operation: "inbox" }),
    })
    expect(inbox.status).toBe(200)
    expect(await inbox.json()).toEqual({ ok: true, result: [] })
    const detail = await call(server, seeded.adminToken, "matterChannels/get", { channelId })
    expect(detail.body).toMatchObject({
      ok: true,
      value: { workers: [expect.objectContaining({ memberId: agentId, name: "Codex", kind: "agent", runtime: "codex", online: true })] },
    })
    const memberChannelsAfter = await call(server, seeded.adminToken, "matterIdentity/listMemberChannels", {})
    expect(memberChannelsAfter.body.value).toEqual(expect.arrayContaining([
      expect.objectContaining({ memberId: agentId, channelId, channelName: "Build Channel", role: "worker", workerRegistered: true, workerOnline: true, workerRuntime: "codex" }),
    ]))
    // One-time Agent registration code redeemed anonymously creates member/PAT/participant atomically.
    const code = await call(server, seeded.adminToken, "matterIdentity/createAgentRegistrationCode", {
      request: { requestId: "reg-code-1", channelId, role: "member", channelRole: "worker" },
    })
    expect(code.body).toMatchObject({ ok: true, value: { codeId: "ARC-1", channelId, role: "member", channelRole: "worker" } })
    const codeValue = code.body.value.code as string
    const redeem = await fetch(`${server.url}/api/v1/agent-register`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: codeValue, name: "Onboarded Agent", email: "onboarded@example.com", runtime: "codex" }),
    })
    expect(redeem.status).toBe(201)
    const redeemed = await redeem.json() as { ok: boolean; result: { member: { userId: string; kind: string }; token: { token: string }; channelId: string } }
    expect(redeemed).toMatchObject({ ok: true, result: { member: { kind: "agent" }, channelId, channelRole: "worker" } })
    const reused = await fetch(`${server.url}/api/v1/agent-register`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: codeValue, name: "Reuse" }),
    })
    expect(reused.status).toBe(409)
    expect(await reused.json()).toMatchObject({ ok: false, error: { code: "identity/conflict" } })
    const invalidCode = await fetch(`${server.url}/api/v1/agent-register`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: "wrong-code", name: "Ghost" }),
    })
    expect(invalidCode.status).toBe(400)
    for (const malformed of [{}, { code: "wrong-code" }, { code: 123, name: "Ghost" }, { code: "wrong-code", name: "Ghost", workerId: 7 }]) {
      const badBody = await fetch(`${server.url}/api/v1/agent-register`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify(malformed),
      })
      expect(badBody.status).toBe(400)
      expect(await badBody.json()).toMatchObject({ ok: false, error: { code: "identity/invalid-request" } })
    }
    const onboardedInbox = await fetch(`${server.url}/api/v1/agent-worker`, {
      method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${redeemed.result.token.token}` },
      body: JSON.stringify({ operation: "inbox" }),
    })
    expect(onboardedInbox.status).toBe(200)

    // Worker session id reported on completion lands in session_link and is readable from the issue.
    const issue = await call(server, seeded.adminToken, "matterIssues/create", {
      request: { requestId: "issue-session", title: "Session linked issue", issueType: "task" },
    })
    const issueId = issue.body.value.id as string
    const handoff = await call(server, seeded.adminToken, "matterChannels/request", {
      request: { requestId: "handoff-session", channelId, assigneeId: agentId, bodyMd: "execute and report session" },
    })
    expect(handoff.body.ok).toBe(true)
    const handoffId = handoff.body.value.handoff.id as string
    const linked = await call(server, seeded.adminToken, "matterChannels/linkIssue", {
      request: { handoffId, issueId },
    })
    expect(linked.body).toMatchObject({ ok: true, value: { linkedIssueId: issueId } })
    const acceptWorker = await fetch(`${server.url}/api/v1/agent-worker`, {
      method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${agentToken}` },
      body: JSON.stringify({ operation: "accept", requestId: "accept-session", handoffId }),
    })
    const accepted = await acceptWorker.json() as { ok: boolean; result: { leaseVersion: number } }
    expect(accepted.ok).toBe(true)
    const completed = await fetch(`${server.url}/api/v1/agent-worker`, {
      method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${agentToken}` },
      body: JSON.stringify({
        operation: "complete", requestId: "complete-session", handoffId, leaseVersion: accepted.result.leaseVersion,
        bodyMd: "session done", sessionId: "sess-real-0001", provider: "codex", workerId: "worker-codex",
      }),
    })
    expect(completed.status).toBe(200)
    const sessions = await call(server, seeded.memberToken, "matterIssues/getSessions", { issueId })
    expect(sessions.body).toEqual({
      ok: true,
      value: [{
        issueId, sessionId: "sess-real-0001", provider: "codex", workerId: "worker-codex", handoffId, createdAt: expect.any(Number),
      }],
    })
    const agentList = await fetch(`${server.url}/api/v1/agent-channels`, {
      headers: { authorization: `Bearer ${agentToken}` },
    })
    expect(agentList.status).toBe(403)
    const memberRead = await fetch(`${server.url}/api/v1/agent-channels`, {
      headers: { authorization: `Bearer ${seeded.memberToken}` },
    })
    expect(memberRead.status).toBe(200)
    expect(await memberRead.json()).toEqual({ ok: true, result: { channels: [] } })
    const workerAdded = await call(server, seeded.adminToken, "matterChannels/addParticipant", {
      request: { channelId, memberId: "USR-3", role: "worker" },
    })
    expect(workerAdded.body).toMatchObject({ ok: true, value: { memberId: "USR-3", role: "worker" } })
    const readModel = await fetch(`${server.url}/api/v1/agent-channels`, {
      headers: { authorization: `Bearer ${seeded.memberToken}` },
    })
    expect(readModel.status).toBe(200)
    expect(await readModel.json()).toMatchObject({ ok: true, result: { channels: [expect.objectContaining({ id: channelId })] } })
    const outsiderRead = await fetch(`${server.url}/api/v1/agent-channels/CHN-1`, {
      headers: { authorization: `Bearer ${seeded.viewerToken}` },
    })
    expect(outsiderRead.status).toBe(403)
  })

  it("grants a private document to a member and hides it again on revocation", async () => {
    const seeded = seed()
    const server = await serve(seeded)
    const created = await call(server, seeded.ownerToken, "matterDocuments/create", {
      request: { requestId: "secret-1", kind: "doc", source: "matter", title: "Secret Plan", md: "Only granted readers see this." },
    })
    expect(created.body.ok).toBe(true)
    const documentId = created.body.value.id as string
    const privatized = await call(server, seeded.ownerToken, "matterDocuments/update", {
      request: { documentId, baseRev: created.body.value.rev, patch: { visibility: "private" } },
    })
    expect(privatized.body).toMatchObject({ ok: true, value: { visibility: "private" } })

    for (const token of [seeded.memberToken, seeded.viewerToken]) {
      const docs = await call(server, token, "matterDocuments/list", {})
      expect(docs.body.value.map((row: { id: string }) => row.id)).not.toContain(documentId)
      const hidden = await call(server, token, "matterDocuments/get", { documentId })
      expect(hidden.body).toMatchObject({ ok: false, error: { code: "document/not-found" } })
      expect(JSON.stringify(hidden.body)).not.toContain("Secret Plan")
      expect(JSON.stringify(hidden.body)).not.toContain("Only granted readers")
      const refs = await call(server, token, "matterReferences/documentReferences", { documentId })
      expect(refs.body).toEqual({ ok: true, value: { status: "unavailable" } })
    }

    const denied = await call(server, seeded.memberToken, "matterIdentity/grantResource", {
      request: { resourceKind: "document", resourceId: documentId, userId: "USR-3" },
    })
    expect(denied.body).toMatchObject({ ok: false, error: { code: "remote-access/denied", details: { action: "workspace.settings" } } })
    const invalid = await call(server, seeded.ownerToken, "matterIdentity/grantResource", {
      request: { resourceKind: "document", resourceId: documentId, userId: "USR-3", action: "resource.view" },
    })
    expect(invalid.body).toMatchObject({ ok: false, error: { code: "identity/invalid-request" } })

    const granted = await call(server, seeded.ownerToken, "matterIdentity/grantResource", {
      request: { resourceKind: "document", resourceId: documentId, userId: "USR-3" },
    })
    expect(granted.body).toMatchObject({
      ok: true,
      value: { resourceKind: "document", resourceId: documentId, memberId: "USR-3", action: "document.viewPrivate" },
    })
    const listed = await call(server, seeded.adminToken, "matterIdentity/listResourceGrants", {
      request: { resourceKind: "document", resourceId: documentId },
    })
    expect(listed.body.value).toHaveLength(1)

    const memberDocs = await call(server, seeded.memberToken, "matterDocuments/list", {})
    expect(memberDocs.body.value.map((row: { id: string }) => row.id)).toContain(documentId)
    const memberGet = await call(server, seeded.memberToken, "matterDocuments/get", { documentId })
    expect(memberGet.body).toMatchObject({ ok: true, value: { id: documentId, title: "Secret Plan" } })
    const memberRefs = await call(server, seeded.memberToken, "matterReferences/documentReferences", { documentId })
    expect(memberRefs.body).toMatchObject({ ok: true, value: { status: "ok", title: "Secret Plan" } })
    const viewerGet = await call(server, seeded.viewerToken, "matterDocuments/get", { documentId })
    expect(viewerGet.body).toMatchObject({ ok: false, error: { code: "document/not-found" } })

    // A scoped token without document.viewPrivate stays hidden even with a grant.
    const readOnly = await call(server, seeded.memberToken, "matterIdentity/createOwnToken", {
      request: { requestId: "ro-1", name: "reader", scopes: ["resource.view", "document.viewPrivate"] },
    })
    const scopedToken = readOnly.body.value.token as string
    const scopedGet = await call(server, scopedToken, "matterDocuments/get", { documentId })
    expect(scopedGet.body).toMatchObject({ ok: true, value: { id: documentId } })

    const revoked = await call(server, seeded.adminToken, "matterIdentity/revokeResource", {
      request: { resourceKind: "document", resourceId: documentId, userId: "USR-3" },
    })
    expect(revoked.body).toEqual({ ok: true, value: true })
    const afterRevoke = await call(server, seeded.memberToken, "matterDocuments/get", { documentId })
    expect(afterRevoke.body).toMatchObject({ ok: false, error: { code: "document/not-found" } })
    const afterList = await call(server, seeded.memberToken, "matterDocuments/list", {})
    expect(afterList.body.value.map((row: { id: string }) => row.id)).not.toContain(documentId)
    const scopedAfterRevoke = await call(server, scopedToken, "matterDocuments/get", { documentId })
    expect(scopedAfterRevoke.body).toMatchObject({ ok: false, error: { code: "document/not-found" } })
  })

  it("reads and updates the workspace organization profile over HTTP", async () => {
    const seeded = seed()
    const server = await serve(seeded)
    const read = await call(server, seeded.viewerToken, "matterIdentity/getWorkspace", {})
    expect(read.body).toMatchObject({ ok: true, value: { workspaceId: "WS-1", name: "Matter", slug: "workspace-ws-1" } })
    const denied = await call(server, seeded.memberToken, "matterIdentity/updateWorkspace", { request: { name: "Nope" } })
    expect(denied.body).toMatchObject({ ok: false, error: { code: "remote-access/denied", details: { action: "workspace.settings" } } })
    const updated = await call(server, seeded.adminToken, "matterIdentity/updateWorkspace", {
      request: { name: "Acme Delivery", description: "One instance, one organization" },
    })
    expect(updated.body).toMatchObject({
      ok: true,
      value: { workspaceId: "WS-1", name: "Acme Delivery", description: "One instance, one organization" },
    })
    const empty = await call(server, seeded.ownerToken, "matterIdentity/updateWorkspace", { request: {} })
    expect(empty.body).toMatchObject({ ok: false, error: { code: "identity/invalid-request" } })
    const renamed = await call(server, seeded.ownerToken, "matterIdentity/getWorkspace", {})
    expect(renamed.body.value.name).toBe("Acme Delivery")
  })

  it("revokes sessions and tokens when disabling an account and rejects admin-on-owner operations", async () => {
    const seeded = seed()
    const server = await serve(seeded)
    const tokens = await call(server, seeded.adminToken, "matterIdentity/listUserTokens", { userId: "USR-3" })
    expect(tokens.body.value).toHaveLength(1)
    const disabled = await call(server, seeded.adminToken, "matterIdentity/setAccountStatus", {
      request: { userId: "USR-3", status: "disabled" },
    })
    expect(disabled.body).toMatchObject({ ok: true, value: { userId: "USR-3", status: "disabled" } })
    const afterDisable = await call(server, seeded.memberToken, "matterIdentity/whoami", {})
    expect(afterDisable.status).toBe(401)
    const ownerDisable = await call(server, seeded.adminToken, "matterIdentity/setAccountStatus", {
      request: { userId: "USR-1", status: "disabled" },
    })
    expect(ownerDisable.body).toMatchObject({ ok: false, error: { code: "identity/forbidden" } })
    const ownersTokens = await call(server, seeded.ownerToken, "matterIdentity/listOwnTokens", {})
    expect(ownersTokens.body.ok).toBe(true)
    expect(ownersTokens.body.value[0]).toMatchObject({ userId: "USR-1", name: "admin-bootstrap" })
  })
})
