import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { createIdentityService } from "@matter/identity"
import { createAgentChannelService } from "@matter/agent-channel"
import { openMatterDb } from "@matter/storage-sqlite"
import type { MatterDb } from "@matter/storage"
import type { MemberRole } from "@matter/vocab"
import { IdentityControllerService, redeemAgentRegistrationCode, type IdentityCaller } from "../src/service.ts"

const dirs: string[] = []
const NOW = Date.parse("2026-12-21T10:00:00+08:00")
const WS = "WS-1"

interface Host {
  readonly db: MatterDb
  readonly service: IdentityControllerService
  readonly caller: (userId: string, role: MemberRole, scopes?: readonly string[]) => IdentityCaller
}

/**
 * Seed one owner, admin, member and viewer in WS-1.
 * @returns the database, service and caller helper.
 */
function host(): Host {
  const dir = mkdtempSync(join(tmpdir(), "matter-identity-controller-"))
  dirs.push(dir)
  const db = openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: WS, now: () => NOW })
  const identity = createIdentityService(db, { now: () => NOW })
  identity.createOwner({
    requestId: "setup", email: "owner@example.com", name: "Owner", workspaceSlug: "w", workspaceName: "W", password: "s3cret-pass",
  })
  identity.addMember({ requestId: "admin", workspaceId: WS, email: "admin@example.com", name: "Admin", role: "admin" })
  identity.addMember({ requestId: "member", workspaceId: WS, email: "member@example.com", name: "Member", role: "member", kind: "agent" })
  identity.addMember({ requestId: "viewer", workspaceId: WS, email: "viewer@example.com", name: "Viewer", role: "viewer" })
  return {
    db,
    service: new IdentityControllerService(db, () => NOW),
    caller: (userId, role, scopes) => ({
      actor: { kind: "member", actorId: userId, workspaceId: WS },
      role,
      ...(scopes === undefined ? {} : { scopes }),
    }),
  }
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("IdentityControllerService", () => {
  it("returns whoami with optional narrowing scopes and lists members", () => {
    const { db, service, caller } = host()
    expect(service.whoami(caller("USR-2", "admin"))).toMatchObject({ userId: "USR-2", role: "admin" })
    expect(service.whoami(caller("USR-3", "member", ["resource.view"]))).toMatchObject({
      userId: "USR-3", role: "member", scopes: ["resource.view"],
    })
    expect(service.listMembers(caller("USR-4", "viewer")).map(member => member.role).sort())
      .toEqual(["admin", "member", "owner", "viewer"])
    db.close()
  })

  it("manages invitations with role governance and one-time tokens", () => {
    const { db, service, caller } = host()
    const admin = caller("USR-2", "admin")
    expect(() => service.inviteMember(admin, { requestId: "i0", email: "o@example.com", role: "owner" }))
      .toThrow(/only an owner/)
    const invite = service.inviteMember(admin, { requestId: "i1", email: "new@example.com", role: "member" })
    expect(invite.token).toMatch(/^[0-9a-f]{64}$/)
    expect(service.listInvites(admin).map(row => row.inviteId)).toEqual([invite.inviteId])
    expect("token" in (service.listInvites(admin)[0] as object)).toBe(false)
    expect(service.revokeInvite(admin, invite.inviteId)).toBe(true)
    expect(() => service.revokeInvite(admin, invite.inviteId)).toThrow(/no invitation/)
    expect(() => service.inviteMember(caller("USR-3", "member"), {
      requestId: "i2", email: "no@example.com", role: "member",
    })).toThrow(/may not member.invite/)
    expect(() => service.inviteMember(caller("USR-1", "owner"), {
      requestId: "i3", email: "bad@example.com", role: "superuser",
    })).toThrow(/unknown member role/)
    db.close()
  })

  it("enforces member governance, owner protection and self-operation rules", () => {
    const { db, service, caller } = host()
    const owner = caller("USR-1", "owner")
    const admin = caller("USR-2", "admin")
    const member = caller("USR-3", "member")

    expect(() => service.setMemberRole(admin, { userId: "USR-2", role: "viewer" })).toThrow(/your own role/)
    expect(() => service.setMemberRole(admin, { userId: "USR-1", role: "admin" })).toThrow(/owner's role/)
    expect(() => service.setMemberRole(admin, { userId: "USR-3", role: "owner" })).toThrow(/only an owner/)
    expect(service.setMemberRole(owner, { userId: "USR-3", role: "admin" })).toMatchObject({ role: "admin" })
    expect(() => service.setMemberRole(owner, { userId: "USR-1", role: "admin" })).toThrow(/your own role/)
    expect(() => service.setMemberRole(member, { userId: "USR-4", role: "member" })).toThrow(/may not member.setRole/)
    expect(() => service.removeMember(admin, "USR-1")).toThrow(/only an owner/)
    expect(() => service.removeMember(admin, "USR-2")).toThrow(/remove yourself/)
    expect(() => service.setAccountStatus(admin, { userId: "USR-1", status: "disabled" })).toThrow(/owner's account/)
    expect(service.removeMember(owner, "USR-4")).toBe(true)
    expect(db.read(tx => tx.activity.list("member", "USR-4")).map(row => row.event))
      .toContain("member/removed")
    db.close()
  })

  it("supports own and administrator token and session management with revocation", () => {
    const { db, service, caller } = host()
    const admin = caller("USR-2", "admin")
    const viewer = caller("USR-4", "viewer")

    const own = service.createOwnToken(viewer, { requestId: "own-1", name: "viewer-pat", scopes: ["resource.view"] })
    expect(service.listOwnTokens(viewer).map(row => row.tokenId)).toEqual([own.tokenId])
    const rotated = service.rotateOwnToken(viewer, {
      requestId: "own-2", tokenId: own.tokenId, name: "viewer-pat-2", scopes: ["resource.view"],
    })
    expect(rotated.previousTokenId).toBe(own.tokenId)
    expect(() => service.listUserTokens(viewer, "USR-3")).toThrow(/may not token.manageAny/)

    const issued = service.createUserToken(admin, {
      requestId: "admin-1", userId: "USR-3", name: "worker", scopes: ["channel.work"],
    })
    expect(service.listUserTokens(admin, "USR-3")).toEqual([
      expect.objectContaining({ tokenId: issued.tokenId, scopes: ["channel.work"] }),
    ])
    expect(service.revokeUserToken(admin, { userId: "USR-3", tokenId: issued.tokenId })).toBe(true)
    expect(() => service.revokeOwnToken(viewer, "missing")).toThrow(/no token/)

    const identity = createIdentityService(db, { now: () => NOW })
    const login = identity.login({ email: "member@example.com", password: "pw-123456" })
    expect(login).toBeUndefined()
    const viewerLogin = identity.login({ email: "viewer@example.com", password: "pw-123456" })
    expect(viewerLogin).toBeUndefined()
    const ownerLogin = identity.login({ email: "owner@example.com", password: "s3cret-pass" })
    expect(ownerLogin).toBeDefined()
    const owner = caller("USR-1", "owner")
    expect(service.listOwnSessions(owner).map(row => row.sessionId)).toContain(ownerLogin?.sessionId)
    expect(service.revokeOwnSession(owner, ownerLogin?.sessionId ?? "")).toBe(true)
    expect(identity.verifySession({ token: ownerLogin?.token ?? "" })).toBeUndefined()
    const adminLogin = identity.login({ email: "admin@example.com", password: "pw-123456" })
    expect(adminLogin).toBeUndefined()
    db.close()
  })

  it("registers an Agent atomically with identity, minimal token and channel participation", () => {
    const { db, service, caller } = host()
    const owner = caller("USR-1", "owner")
    const admin = caller("USR-2", "admin")
    const viewer = caller("USR-4", "viewer")
    const channels = createAgentChannelService(db, { workspaceId: WS, now: () => NOW })
    const owned = channels.createChannel({ memberId: "USR-1", role: "owner" }, { requestId: "ch-1", name: "Build" })
    const adminOwned = channels.createChannel({ memberId: "USR-2", role: "admin" }, { requestId: "ch-2", name: "Ops" })

    expect(() => service.registerAgent(viewer, {
      requestId: "reg-deny", name: "Bot", channelId: owned.id,
    })).toThrow(/may not member.invite/)
    expect(() => service.registerAgent(admin, {
      requestId: "reg-not-owner", name: "Bot", channelId: owned.id,
    })).toThrow(/not a participant|channel owner|forbidden/)

    const registered = service.registerAgent(owner, {
      requestId: "reg-1", name: "Codex", email: "codex@example.com", channelId: owned.id,
    })
    expect(registered.member).toMatchObject({
      workspaceId: WS, email: "codex@example.com", name: "Codex", role: "member", kind: "agent", status: "active",
    })
    expect(registered.token.tokenId).toMatch(/^PAT-/)
    expect(registered.token.token).toMatch(/^[0-9a-f]{64}$/)
    expect(registered).toMatchObject({ channelId: owned.id, channelRole: "worker" })
    const agentToken = createIdentityService(db, { now: () => NOW }).verifyPersonalToken({ token: registered.token.token })
    expect(agentToken).toMatchObject({ userId: registered.member.userId, scopes: ["channel.work"] })
    expect(db.read(tx => tx.channelParticipants.get(owned.id, registered.member.userId))).toMatchObject({ role: "worker" })

    const observable = service.registerAgent(owner, {
      requestId: "reg-2", name: "Reviewer", channelId: owned.id, channelRole: "observer", role: "viewer", scopes: ["channel.read"],
    })
    expect(observable.member).toMatchObject({ role: "viewer", kind: "agent" })
    expect(observable.token.tokenId).toBeDefined()
    expect(observable.channelRole).toBe("observer")
    expect(db.read(tx => tx.channelParticipants.get(owned.id, observable.member.userId))).toMatchObject({ role: "observer" })

    const adminRegistered = service.registerAgent(admin, {
      requestId: "reg-3", name: "Ops Bot", channelId: adminOwned.id,
    })
    expect(adminRegistered.member.kind).toBe("agent")
    expect(service.listAgentChannels(admin)).toEqual([
      { channelId: adminOwned.id, name: "Ops", role: "owner", canManage: true },
    ])
    expect(service.listMemberChannels(owner)).toEqual(expect.arrayContaining([
      { memberId: "USR-1", channelId: owned.id, channelName: "Build", role: "owner" },
      { memberId: registered.member.userId, channelId: owned.id, channelName: "Build", role: "worker" },
      { memberId: observable.member.userId, channelId: owned.id, channelName: "Build", role: "observer" },
    ]))

    expect(() => service.registerAgent(admin, {
      requestId: "reg-owner", name: "Owner Bot", role: "owner", channelId: adminOwned.id,
    })).toThrow(/only an owner/)
    expect(() => service.registerAgent(owner, {
      requestId: "reg-duplicate", name: "Dup", email: "codex@example.com", channelId: owned.id,
    })).toThrow(/already exists/)
    expect(() => service.registerAgent(owner, {
      requestId: "reg-bad-scope", name: "Bad", scopes: ["not-a-scope"], channelId: owned.id,
    })).toThrow(/unknown token scope/)
    expect(() => service.registerAgent(owner, {
      requestId: "reg-empty-scope", name: "Bad", scopes: [], channelId: owned.id,
    })).toThrow(/must not be empty/)
    expect(() => service.registerAgent(owner, {
      requestId: "reg-bad-channel", name: "Ghost", email: "ghost@example.com", channelId: "CHN-404",
    })).toThrow(/not found|no channel/)
    // Failed compositions roll back both the member and the token.
    expect(service.listMembers(owner).some(member => member.email === "ghost@example.com")).toBe(false)
    const scopedAdmin = caller("USR-2", "admin", ["member.invite"])
    expect(() => service.registerAgent(scopedAdmin, {
      requestId: "reg-scope", name: "Scoped", channelId: adminOwned.id,
    })).toThrow(/outside token scopes|scope/)
    expect(db.read(tx => tx.activity.list("member", registered.member.userId)).map(row => row.event))
      .toContain("agent/registered")
    db.close()
  })

  it("creates single-use Agent registration codes and redeems them atomically", () => {
    const { db, service, caller } = host()
    const owner = caller("USR-1", "owner")
    const admin = caller("USR-2", "admin")
    const viewer = caller("USR-4", "viewer")
    const channels = createAgentChannelService(db, { workspaceId: WS, now: () => NOW })
    const owned = channels.createChannel({ memberId: "USR-1", role: "owner" }, { requestId: "code-ch", name: "Onboarding" })
    expect(() => service.createAgentRegistrationCode(admin, { requestId: "code-not-owner", channelId: owned.id }))
      .toThrow(/not a participant|channel owner|forbidden/)
    expect(() => service.createAgentRegistrationCode(viewer, { requestId: "code-viewer", channelId: owned.id }))
      .toThrow(/may not member.invite/)
    const issued = service.createAgentRegistrationCode(owner, { requestId: "code-1", channelId: owned.id, runtime: undefined } as never)
    expect(issued).toMatchObject({ codeId: "ARC-1", workspaceId: WS, channelId: owned.id, role: "member", channelRole: "worker", scopes: ["channel.work"] })
    expect(typeof issued.code).toBe("string")
    expect(issued.code.length).toBeGreaterThan(20)
    expect(() => service.createAgentRegistrationCode(owner, { requestId: "code-1", channelId: owned.id }))
      .toThrow(/already issued/)
    expect(db.read(tx => tx.agentRegistrationCodes.findByHash(issued.code))).toBeUndefined() // only hash is stored
    const redeemed = redeemAgentRegistrationCode(db, { workspaceId: WS, now: () => NOW }, {
      code: issued.code, name: "Auto Agent", email: "auto@example.com", runtime: "codex",
    })
    expect(redeemed.member).toMatchObject({ email: "auto@example.com", name: "Auto Agent", role: "member", kind: "agent", status: "active" })
    expect(redeemed).toMatchObject({ channelId: owned.id, channelRole: "worker" })
    const verified = createIdentityService(db, { now: () => NOW }).verifyPersonalToken({ token: redeemed.token.token })
    expect(verified).toMatchObject({ userId: redeemed.member.userId, scopes: ["channel.work"] })
    expect(db.read(tx => tx.channelParticipants.get(owned.id, redeemed.member.userId))).toMatchObject({ role: "worker" })
    expect(db.read(tx => tx.channelWorkers.get(WS, redeemed.member.userId))).toMatchObject({ runtime: "codex" })
    expect(service.listMemberChannels(owner)).toEqual(expect.arrayContaining([
      expect.objectContaining({ memberId: redeemed.member.userId, channelId: owned.id, role: "worker", workerRegistered: true, workerOnline: true, workerRuntime: "codex" }),
    ]))
    expect(() => redeemAgentRegistrationCode(db, { workspaceId: WS, now: () => NOW }, { code: issued.code, name: "Reuse" }))
      .toThrow(/already used/)
    expect(() => redeemAgentRegistrationCode(db, { workspaceId: WS, now: () => NOW }, { code: "not-a-code", name: "Ghost" }))
      .toThrow(/invalid/)
    const expired = service.createAgentRegistrationCode(owner, { requestId: "code-exp", channelId: owned.id, ttlMs: 1_000 })
    expect(() => redeemAgentRegistrationCode(db, { workspaceId: WS, now: () => NOW + 2_000 }, { code: expired.code, name: "Late" }))
      .toThrow(/expired/)
    expect(db.read(tx => tx.activity.list("agent_registration_code", issued.codeId)).map(row => row.event))
      .toContain("agent/registration-code-issued")
    db.close()
  })

  it("changes own password and resets others with revocation and policy", () => {
    const { db, service, caller } = host()
    const owner = caller("USR-1", "owner")
    const admin = caller("USR-2", "admin")
    const member = caller("USR-3", "member")
    const identity = createIdentityService(db, { now: () => NOW })
    const session = identity.login({ email: "owner@example.com", password: "s3cret-pass" })
    const pat = identity.createPersonalToken({ requestId: "pat-1", userId: "USR-1", name: "cli", scopes: [] })

    expect(() => service.changeOwnPassword(owner, { currentPassword: "wrong", password: "new-pass-123" }))
      .toThrow(/current password is incorrect/)
    expect(() => service.changeOwnPassword(owner, { currentPassword: "s3cret-pass", password: "short" }))
      .toThrow(/at least 8/)
    expect(() => service.changeOwnPassword(member, { currentPassword: "", password: "new-pass-123" }))
      .toThrow(/current password is incorrect/)
    const changed = service.changeOwnPassword(owner, { currentPassword: "s3cret-pass", password: "new-pass-123" })
    expect(changed).toMatchObject({ userId: "USR-1", revokedSessions: expect.any(Number), revokedTokens: expect.any(Number) })
    expect(changed.revokedSessions).toBeGreaterThanOrEqual(1)
    expect(identity.verifySession({ token: session?.token ?? "" })).toBeUndefined()
    expect(identity.verifyPersonalToken({ token: pat.token })).toBeUndefined()
    expect(identity.authenticate({ email: "owner@example.com", password: "new-pass-123" })?.id).toBe("USR-1")
    expect(identity.authenticate({ email: "owner@example.com", password: "s3cret-pass" })).toBeUndefined()

    expect(() => service.resetUserPassword(member, { userId: "USR-4", password: "new-pass-123" }))
      .toThrow(/may not identity.manageAny/)
    expect(() => service.resetUserPassword(admin, { userId: "USR-1", password: "new-pass-123" }))
      .toThrow(/only an owner/)
    expect(() => service.resetUserPassword(owner, { userId: "USR-1", password: "new-pass-123" }))
      .toThrow(/use changeOwnPassword/)
    expect(() => service.resetUserPassword(owner, { userId: "USR-3", password: "short" }))
      .toThrow(/at least 8/)
    const reset = service.resetUserPassword(admin, { userId: "USR-3", password: "agent-pass-123" })
    expect(reset).toMatchObject({ userId: "USR-3", revokedSessions: expect.any(Number), revokedTokens: expect.any(Number) })
    expect(identity.authenticate({ email: "member@example.com", password: "agent-pass-123" })?.id).toBe("USR-3")
    expect(db.read(tx => tx.activity.listWorkspace(WS)).map(row => row.event))
      .toEqual(expect.arrayContaining(["password/changed", "password/reset"]))
    db.close()
  })

  it("grants and revokes per-resource access with role gates and audit", () => {
    const { db, service, caller } = host()
    const owner = caller("USR-1", "owner")
    const admin = caller("USR-2", "admin")
    const member = caller("USR-3", "member")
    const viewer = caller("USR-4", "viewer")
    expect(() => service.grantResource(member, { resourceKind: "document", resourceId: "DOC-1", userId: "USR-3" }))
      .toThrow(/may not workspace.settings/)
    expect(() => service.grantResource(admin, { resourceKind: "document", resourceId: "DOC-1", userId: "USR-404" }))
      .toThrow(/no member/)
    expect(() => service.grantResource(admin, { resourceKind: "document", resourceId: "DOC-1", userId: "USR-3", action: "resource.view" }))
      .toThrow(/not grantable/)
    expect(() => service.grantResource(admin, { resourceKind: "unknown", resourceId: "DOC-1", userId: "USR-3" }))
      .toThrow(/unknown grant resource kind/)
    const granted = service.grantResource(admin, { resourceKind: "document", resourceId: "DOC-1", userId: "USR-3" })
    expect(granted).toMatchObject({
      workspaceId: WS, resourceKind: "document", resourceId: "DOC-1",
      memberId: "USR-3", action: "document.viewPrivate", grantedBy: "USR-2",
    })
    expect(service.listResourceGrants(owner, { resourceKind: "document", resourceId: "DOC-1" })).toEqual([granted])
    expect(() => service.listResourceGrants(viewer, { resourceKind: "document", resourceId: "DOC-1" }))
      .toThrow(/may not workspace.settings/)
    expect(service.revokeResource(owner, { resourceKind: "document", resourceId: "DOC-1", userId: "USR-3" })).toBe(true)
    expect(service.listResourceGrants(admin, { resourceKind: "document", resourceId: "DOC-1" })).toEqual([])
    expect(() => service.revokeResource(owner, { resourceKind: "document", resourceId: "DOC-1", userId: "USR-3" }))
      .toThrow(/grant not found/)
    expect(db.read(tx => tx.activity.listWorkspace(WS)).map(row => row.event))
      .toEqual(expect.arrayContaining(["resource/granted", "resource/revoked"]))
    const docEvents = db.read(tx => tx.activity.listNewest("document", "DOC-1", { limit: 10 })).map(row => row.event)
    expect(docEvents).toEqual(expect.arrayContaining(["document/permission-granted", "document/permission-revoked"]))
    db.close()
  })

  it("reads and updates the workspace organization profile with audit and role gates", () => {
    const { db, service, caller } = host()
    const owner = caller("USR-1", "owner")
    const admin = caller("USR-2", "admin")
    const member = caller("USR-3", "member")
    const viewer = caller("USR-4", "viewer")
    expect(service.getWorkspace(viewer)).toMatchObject({ workspaceId: WS, name: "W", slug: "w" })
    expect(() => service.getWorkspace(caller("USR-3", "member", ["issue.write"]))).toThrow(/scope/)
    expect(() => service.updateWorkspace(member, { name: "Nope" })).toThrow(/may not workspace.settings/)
    expect(() => service.updateWorkspace(caller("USR-2", "admin", ["resource.view"]), { name: "Nope" })).toThrow(/scope/)
    const updated = service.updateWorkspace(admin, { name: "Org Name", description: "Delivery org" })
    expect(updated).toMatchObject({ workspaceId: WS, name: "Org Name", slug: "w", description: "Delivery org" })
    expect(service.getWorkspace(owner)).toMatchObject({ name: "Org Name", description: "Delivery org" })
    expect(() => service.updateWorkspace(admin, {})).toThrow(/nothing to update/)
    expect(() => service.updateWorkspace(admin, { description: "x".repeat(2001) })).toThrow(/2000/)
    expect(db.read(tx => tx.activity.listWorkspace(WS)).map(row => row.event)).toContain("workspace/updated")
    db.close()
  })

  it("builds the member directory with joinedAt, self flag, soft channel visibility, presence and lastActiveAt", () => {
    const { db, caller } = host()
    let clock = NOW
    const timed = new IdentityControllerService(db, () => clock)
    const owner = caller("USR-1", "owner")
    const admin = caller("USR-2", "admin")
    const late = createIdentityService(db, { now: () => NOW + 5_000 }).addMember({
      requestId: "late", workspaceId: WS, email: "late@example.com", name: "Late", role: "member",
    })
    const channels = createAgentChannelService(db, { workspaceId: WS, now: () => clock })
    const build = channels.createChannel({ memberId: "USR-1", role: "owner" }, { requestId: "dir-ch", name: "Build" })
    channels.addParticipant({ memberId: "USR-1", role: "owner" }, build.id, "USR-3", "worker")
    channels.registerWorker({ memberId: "USR-3", role: "member" }, { runtime: "codex" })
    db.transaction(tx => {
      tx.activity.append({ entityKind: "member", entityId: "USR-3", event: "member/role-changed", actorId: "USR-1", at: NOW - 1_000, uid: "dir-a1" })
      tx.activity.append({ entityKind: "member", entityId: "USR-3", event: "token/issued", actorId: "USR-1", at: NOW + 2_000, uid: "dir-a2" })
      tx.activity.append({ entityKind: "member", entityId: "USR-3", event: "token/revoked", actorId: "USR-1", at: NOW - 500, uid: "dir-a3" })
    })

    const directory = timed.listMemberDirectory(owner)
    expect(directory.channelsVisible).toBe(true)
    expect(directory.entries.map(entry => entry.member.userId).sort()).toEqual(["USR-1", "USR-2", "USR-3", "USR-4", late.userId])
    const self = directory.entries.find(entry => entry.member.userId === "USR-1")
    expect(self).toMatchObject({ isSelf: true, joinedAt: NOW })
    expect(self?.member.email).toBe("owner@example.com")
    expect(self?.emailRedacted).toBeUndefined()
    const agent = directory.entries.find(entry => entry.member.userId === "USR-3")
    expect(agent).toMatchObject({
      isSelf: false,
      joinedAt: NOW,
      lastActiveAt: NOW + 2_000,
      worker: { registered: true, online: true, runtime: "codex", lastHeartbeatAt: NOW },
    })
    expect(agent?.member.email).toBe("member@example.com")
    expect(agent?.emailRedacted).toBeUndefined()
    // A viewer is neither self nor an identity manager, so other addresses are masked.
    const viewerDirectory = timed.listMemberDirectory(caller("USR-4", "viewer"))
    const maskedAgent = viewerDirectory.entries.find(entry => entry.member.userId === "USR-3")
    expect(maskedAgent?.member.email).toBe("m***@example.com")
    expect(maskedAgent?.emailRedacted).toBe(true)
    const viewerSelf = viewerDirectory.entries.find(entry => entry.member.userId === "USR-4")
    expect(viewerSelf?.isSelf).toBe(true)
    expect(viewerSelf?.emailRedacted).toBeUndefined()
    expect(viewerSelf?.member.email).toBe("viewer@example.com")
    expect(agent?.channels).toEqual([
      expect.objectContaining({
        memberId: "USR-3", channelId: build.id, channelName: "Build", role: "worker",
        workerRegistered: true, workerOnline: true, workerRuntime: "codex",
      }),
    ])
    const lateEntry = directory.entries.find(entry => entry.member.userId === late.userId)
    expect(lateEntry).toMatchObject({ joinedAt: NOW + 5_000, isSelf: false })
    expect(lateEntry?.lastActiveAt).toBeUndefined()
    const inactive = directory.entries.find(entry => entry.member.userId === "USR-4")
    expect(inactive).toMatchObject({ joinedAt: NOW })
    expect(inactive?.lastActiveAt).toBeUndefined()
    expect(inactive?.emailRedacted).toBeUndefined()
    // Admin sees full addresses; the owner principal resolves self from the owner role.
    expect(timed.listMemberDirectory(admin).entries.find(entry => entry.member.userId === "USR-3")?.member.email)
      .toBe("member@example.com")
    const ownerPrincipal: IdentityCaller = { actor: { kind: "owner", actorId: "owner", workspaceId: WS }, role: "owner" }
    expect(timed.listMemberDirectory(ownerPrincipal).entries.find(entry => entry.isSelf)?.member.userId).toBe("USR-1")

    // Presence TTL boundary: exactly TTL is online, one millisecond past is offline.
    clock = NOW + 60_000
    expect(timed.listMemberDirectory(owner).entries.find(entry => entry.member.userId === "USR-3")?.worker?.online).toBe(true)
    clock = NOW + 60_001
    expect(timed.listMemberDirectory(owner).entries.find(entry => entry.member.userId === "USR-3")?.worker?.online).toBe(false)

    // Narrow scope without channel.read: channels and worker are omitted, channelsVisible is false.
    const narrow = caller("USR-3", "member", ["resource.view"])
    const hidden = timed.listMemberDirectory(narrow)
    expect(hidden.channelsVisible).toBe(false)
    expect(hidden.entries.every(entry => entry.channels.length === 0 && entry.worker === undefined)).toBe(true)
    const hiddenSelf = hidden.entries.find(entry => entry.member.userId === "USR-3")
    expect(hiddenSelf).toMatchObject({ isSelf: true, lastActiveAt: NOW + 2_000 })
    expect(hiddenSelf?.emailRedacted).toBeUndefined()
    expect(hiddenSelf?.member.email).toBe("member@example.com")
    expect(() => timed.listMemberDirectory(caller("USR-4", "viewer", ["channel.read"]))).toThrow(/scope/)
    db.close()
  })

  it("returns member profiles with permission-scoped email, counts, external identities and safe activity", () => {
    const { db, service, caller } = host()
    const owner = caller("USR-1", "owner")
    const admin = caller("USR-2", "admin")
    const member = caller("USR-3", "member")
    const viewer = caller("USR-4", "viewer")
    const identity = createIdentityService(db, { now: () => NOW })
    service.resetUserPassword(admin, { userId: "USR-4", password: "viewer-pass-123" })
    expect(identity.login({ email: "viewer@example.com", password: "viewer-pass-123" })).toBeDefined()
    const live = service.createUserToken(admin, { requestId: "prof-live", userId: "USR-4", name: "cli", scopes: ["resource.view"] })
    const revoked = service.createUserToken(admin, { requestId: "prof-revoked", userId: "USR-4", name: "old", scopes: ["resource.view"] })
    expect(service.revokeUserToken(admin, { userId: "USR-4", tokenId: revoked.tokenId })).toBe(true)
    service.linkOwnExternalIdentity(viewer, { provider: "github", externalId: "gh-viewer", login: "viewer" })
    db.transaction(tx => {
      for (let i = 0; i < 12; i += 1) {
        tx.activity.append({
          entityKind: "member", entityId: "USR-4", event: "token/issued", actorId: "USR-1",
          at: NOW + i, payload: { tokenId: "PAT-1", secret: "payload-secret" }, uid: `prof-act-${String(i)}`,
        })
      }
    })

    const activityBefore = db.read(tx => tx.activity.listWorkspace(WS)).length
    const byAdmin = service.getMemberProfile(admin, "USR-4")
    expect(byAdmin).toMatchObject({
      isSelf: false,
      email: "viewer@example.com",
      emailMasked: "v***@example.com",
      tokenCount: 1,
      sessionCount: 1,
    })
    expect(byAdmin.member.email).toBe("viewer@example.com")
    expect(byAdmin.emailRedacted).toBeUndefined()
    expect(byAdmin.externalIdentities).toEqual([
      expect.objectContaining({ memberId: "USR-4", provider: "github", externalId: "gh-viewer", login: "viewer" }),
    ])
    expect(byAdmin.activity).toHaveLength(10)
    expect(byAdmin.activity[0]?.at).toBe(NOW + 11)
    expect(byAdmin.activity[9]?.at).toBe(NOW + 2)
    expect(byAdmin.activity.every(item => Object.keys(item).sort().join(",") === "actorId,at,event,seq")).toBe(true)
    expect(JSON.stringify(byAdmin)).not.toContain("payload-secret")
    expect(JSON.stringify(byAdmin)).not.toContain("PAT-1")

    // Self sees own full profile even as a viewer; another member sees only the safe view.
    const bySelf = service.getMemberProfile(viewer, "USR-4")
    expect(bySelf).toMatchObject({ isSelf: true, email: "viewer@example.com", tokenCount: 1, sessionCount: 1 })
    expect(bySelf.externalIdentities).toHaveLength(1)
    const byOtherMember = service.getMemberProfile(member, "USR-4")
    expect(byOtherMember.isSelf).toBe(false)
    expect("email" in byOtherMember).toBe(false)
    expect(byOtherMember.emailMasked).toBe("v***@example.com")
    expect(byOtherMember.member.email).toBe("v***@example.com")
    expect(byOtherMember.emailRedacted).toBe(true)
    expect(byOtherMember.tokenCount).toBeUndefined()
    expect(byOtherMember.sessionCount).toBeUndefined()
    expect(byOtherMember.externalIdentities).toBeUndefined()
    expect(byOtherMember.activity).toHaveLength(10)

    // A narrow-scope admin loses the field permissions that the scope does not grant.
    const narrowAdmin = caller("USR-2", "admin", ["resource.view"])
    const byNarrow = service.getMemberProfile(narrowAdmin, "USR-4")
    expect("email" in byNarrow).toBe(false)
    expect(byNarrow.emailMasked).toBe("v***@example.com")
    expect(byNarrow.tokenCount).toBeUndefined()
    expect(byNarrow.externalIdentities).toBeUndefined()
    // The owner sees own profile and keeps activity scoped to themselves.
    expect(service.getMemberProfile(owner, "USR-1")).toMatchObject({ isSelf: true, email: "owner@example.com" })

    // Unknown and cross-workspace targets return not-found; missing resource.view is forbidden.
    expect(() => service.getMemberProfile(admin, "USR-404")).toThrow(/no member/)
    const crossWorkspace: IdentityCaller = {
      actor: { kind: "member", actorId: "USR-9", workspaceId: "WS-OTHER" }, role: "admin",
    }
    expect(() => service.getMemberProfile(crossWorkspace, "USR-4")).toThrow(/no member/)
    expect(() => service.getMemberProfile(caller("USR-4", "viewer", ["channel.read"]), "USR-4")).toThrow(/scope/)

    // Read-only: profile reads append no activity or outbox rows.
    expect(db.read(tx => tx.activity.listWorkspace(WS)).length).toBe(activityBefore)
    expect(live.tokenId).toMatch(/^PAT-/)
    db.close()
  })

  it("manages external identity bindings and audits changes", () => {
    const { db, service, caller } = host()
    const admin = caller("USR-2", "admin")
    const viewer = caller("USR-4", "viewer")
    const linked = service.linkOwnExternalIdentity(viewer, { provider: "github", externalId: "gh-viewer", login: "viewer" })
    expect(linked).toMatchObject({ memberId: "USR-4", provider: "github", externalId: "gh-viewer" })
    service.linkOwnExternalIdentity(viewer, { provider: "oidc", externalId: "oidc-viewer" })
    expect(service.listOwnExternalIdentities(viewer)).toHaveLength(2)
    expect(service.listUserExternalIdentities(admin, "USR-4")).toHaveLength(2)
    expect(() => service.listUserExternalIdentities(caller("USR-3", "member"), "USR-4"))
      .toThrow(/may not identity.manageAny/)
    // Agent accounts cannot link external browser sign-in methods; only active humans can.
    expect(() => service.linkOwnExternalIdentity(caller("USR-3", "member"), { provider: "github", externalId: "gh-agent" }))
      .toThrow(/no active human member/)
    expect(service.unlinkOwnExternalIdentity(viewer, { provider: "github", externalId: "gh-viewer" })).toBe(true)
    service.linkOwnExternalIdentity(viewer, { provider: "github", externalId: "gh-viewer-2" })
    expect(service.unlinkUserExternalIdentity(admin, { userId: "USR-4", provider: "github", externalId: "gh-viewer-2" })).toBe(true)
    expect(db.read(tx => tx.activity.list("member", "USR-4")).map(row => row.event))
      .toEqual(expect.arrayContaining(["external-identity/linked", "external-identity/unlinked"]))
    db.close()
  })
})
