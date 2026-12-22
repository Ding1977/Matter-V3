import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { createIdentityService, type IdentityService } from "../src/index.ts"
import { openMatterDb } from "@matter/storage-sqlite"
import type { MatterDb } from "@matter/storage"

const dirs: string[] = []
const NOW = Date.parse("2026-12-21T10:00:00+08:00")

interface Host {
  readonly db: MatterDb
  readonly identity: IdentityService
}

/**
 * Open a fresh database with matching database and service clocks.
 * @returns the database and service.
 */
function host(): Host {
  const dir = mkdtempSync(join(tmpdir(), "matter-identity-admin-"))
  dirs.push(dir)
  const db = openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: "WS-1", now: () => NOW })
  return { db, identity: createIdentityService(db, { now: () => NOW }) }
}

/**
 * Create the owner account of WS-1.
 * @param identity - identity service.
 */
function seedOwner(identity: IdentityService): void {
  identity.createOwner({
    requestId: "setup",
    email: "owner@example.com",
    name: "Owner",
    workspaceSlug: "w",
    workspaceName: "W",
    password: "s3cret-pass",
  })
}

/**
 * Add a member through invite acceptance with a password, returning its user id.
 * @param identity - identity service.
 * @param requestId - unique request id.
 * @returns the accepted user id.
 */
function seedMember(identity: IdentityService, requestId: string): string {
  const invite = identity.createInvite({
    requestId,
    workspaceId: "WS-1",
    email: `${requestId}@example.com`,
    role: "member",
    createdBy: "USR-1",
  })
  return identity.acceptInvite({ token: invite.token, name: requestId, password: "pw-123456" }).userId
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("identity administration", () => {
  it("protects the last owner from demotion, removal and disablement", () => {
    const { db, identity } = host()
    seedOwner(identity)
    expect(() => identity.setRole({ workspaceId: "WS-1", userId: "USR-1", role: "admin" })).toThrow(/last owner/)
    expect(() => identity.removeMember({ workspaceId: "WS-1", userId: "USR-1" })).toThrow(/last owner/)
    expect(() => identity.setAccountStatus({ workspaceId: "WS-1", userId: "USR-1", status: "disabled" })).toThrow(/last active owner/)
    expect(identity.resolvePrincipal({ workspaceId: "WS-1", userId: "USR-1" })?.role).toBe("owner")
    db.close()
  })

  it("revokes sessions and tokens when a member is removed", () => {
    const { db, identity } = host()
    seedOwner(identity)
    const userId = seedMember(identity, "dev")
    const session = identity.login({ email: "dev@example.com", password: "pw-123456" })
    const token = identity.createPersonalToken({ requestId: "dev-token", userId, name: "dev", scopes: [] })
    expect(identity.removeMember({ workspaceId: "WS-1", userId })).toBe(true)
    expect(identity.resolvePrincipal({ workspaceId: "WS-1", userId })).toBeUndefined()
    expect(identity.verifySession({ token: session?.token ?? "" })).toBeUndefined()
    expect(identity.verifyPersonalToken({ token: token.token })).toBeUndefined()
    expect(identity.listSessions(userId).every(row => row.revokedAt !== undefined)).toBe(true)
    expect(identity.listPersonalTokens(userId).every(row => row.revokedAt !== undefined)).toBe(true)
    db.close()
  })

  it("disables an account, revokes credentials, and restores membership on re-enable", () => {
    const { db, identity } = host()
    seedOwner(identity)
    const userId = seedMember(identity, "dev")
    const session = identity.login({ email: "dev@example.com", password: "pw-123456" })
    const token = identity.createPersonalToken({ requestId: "dev-token", userId, name: "dev", scopes: [] })
    const disabled = identity.setAccountStatus({ workspaceId: "WS-1", userId, status: "disabled" })
    expect(disabled.status).toBe("disabled")
    expect(identity.resolvePrincipal({ workspaceId: "WS-1", userId })).toBeUndefined()
    expect(identity.verifySession({ token: session?.token ?? "" })).toBeUndefined()
    expect(identity.verifyPersonalToken({ token: token.token })).toBeUndefined()
    const active = identity.setAccountStatus({ workspaceId: "WS-1", userId, status: "active" })
    expect(active.status).toBe("active")
    expect(identity.resolvePrincipal({ workspaceId: "WS-1", userId })?.role).toBe("member")
    // Re-enabling does not resurrect revoked credentials.
    expect(identity.verifySession({ token: session?.token ?? "" })).toBeUndefined()
    expect(identity.verifyPersonalToken({ token: token.token })).toBeUndefined()
    db.close()
  })

  it("lists and revokes pending invitations without exposing token hashes", () => {
    const { db, identity } = host()
    seedOwner(identity)
    const invite = identity.createInvite({
      requestId: "inv-1", workspaceId: "WS-1", email: "new@example.com", role: "member", createdBy: "USR-1",
    })
    const listed = identity.listInvites("WS-1")
    expect(listed).toHaveLength(1)
    expect(listed[0]).toMatchObject({ inviteId: invite.inviteId, email: "new@example.com", role: "member" })
    expect("tokenHash" in (listed[0] as object)).toBe(false)
    expect(identity.revokeInvite({ workspaceId: "WS-1", inviteId: invite.inviteId })).toBe(true)
    expect(identity.listInvites("WS-1")).toEqual([])
    expect(identity.revokeInvite({ workspaceId: "WS-1", inviteId: invite.inviteId })).toBe(false)

    const accepted = identity.createInvite({
      requestId: "inv-2", workspaceId: "WS-1", email: "taken@example.com", role: "member", createdBy: "USR-1",
    })
    identity.acceptInvite({ token: accepted.token, name: "Taken", password: "pw-123456" })
    expect(() => identity.revokeInvite({ workspaceId: "WS-1", inviteId: accepted.inviteId })).toThrow(/already accepted/)
    db.close()
  })

  it("lists and revokes login sessions", () => {
    const { db, identity } = host()
    seedOwner(identity)
    const first = identity.login({ email: "owner@example.com", password: "s3cret-pass" })
    const second = identity.login({ email: "owner@example.com", password: "s3cret-pass" })
    const sessions = identity.listSessions("USR-1")
    expect(sessions.map(row => row.sessionId).sort()).toEqual([first?.sessionId, second?.sessionId].sort())
    expect(sessions.every(row => !("tokenHash" in (row as object)))).toBe(true)
    expect(identity.revokeSession({ userId: "USR-1", sessionId: first?.sessionId ?? "" })).toBe(true)
    expect(identity.verifySession({ token: first?.token ?? "" })).toBeUndefined()
    expect(identity.verifySession({ token: second?.token ?? "" })).toBeDefined()
    expect(identity.revokeSession({ userId: "USR-1", sessionId: "missing" })).toBe(false)
    db.close()
  })

  it("lists and rotates personal tokens", () => {
    const { db, identity } = host()
    seedOwner(identity)
    const original = identity.createPersonalToken({ requestId: "p1", userId: "USR-1", name: "cli", scopes: ["resource.view"] })
    expect(identity.listPersonalTokens("USR-1")).toEqual([
      expect.objectContaining({ tokenId: original.tokenId, scopes: ["resource.view"], revokedAt: undefined }),
    ])
    const rotated = identity.rotatePersonalToken({
      requestId: "p2", userId: "USR-1", tokenId: original.tokenId, name: "cli-rotated", scopes: ["issue.write"],
    })
    expect(rotated.previousTokenId).toBe(original.tokenId)
    expect(identity.verifyPersonalToken({ token: original.token })).toBeUndefined()
    expect(identity.verifyPersonalToken({ token: rotated.token })).toMatchObject({ scopes: ["issue.write"] })
    expect(identity.listPersonalTokens("USR-1").find(row => row.tokenId === original.tokenId)?.revokedAt).toBeDefined()
    expect(() => identity.rotatePersonalToken({
      requestId: "p3", userId: "USR-1", tokenId: original.tokenId, name: "again", scopes: [],
    })).toThrow(/already revoked/)
    expect(() => identity.rotatePersonalToken({
      requestId: "p4", userId: "USR-1", tokenId: "missing", name: "nope", scopes: [],
    })).toThrow(/no token/)
    db.close()
  })

  it("reads and updates the workspace organization profile with validation", () => {
    const { db, identity } = host()
    seedOwner(identity)
    const initial = identity.getWorkspace("WS-1")
    expect(initial).toMatchObject({ workspaceId: "WS-1", name: "W", slug: "w" })
    const updated = identity.updateWorkspace({
      workspaceId: "WS-1", name: "  Matter Team  ", settings: { description: "Delivery org" },
    })
    expect(updated).toMatchObject({ workspaceId: "WS-1", name: "Matter Team", slug: "w", settings: { description: "Delivery org" } })
    expect(updated.updatedAt).toBe(NOW)
    // The slug is immutable and later partial updates keep existing settings.
    const renamed = identity.updateWorkspace({ workspaceId: "WS-1", name: "Renamed" })
    expect(renamed).toMatchObject({ name: "Renamed", slug: "w", settings: { description: "Delivery org" } })
    expect(identity.getWorkspace("missing")).toBeUndefined()
    expect(() => identity.updateWorkspace({ workspaceId: "WS-1", name: "   " })).toThrow(/workspace name/)
    expect(() => identity.updateWorkspace({ workspaceId: "missing", name: "X" })).toThrow(/no workspace/)
    db.close()
  })

  it("sets a password with policy checks and revokes sessions and tokens", () => {
    const { db, identity } = host()
    seedOwner(identity)
    const dev = seedMember(identity, "dev")
    const session = identity.login({ email: "dev@example.com", password: "pw-123456" })
    const token = identity.createPersonalToken({ requestId: "t1", userId: dev, name: "cli", scopes: [] })
    expect(() => identity.setPassword({ userId: dev, password: "short" })).toThrow(/at least 8/)
    expect(() => identity.setPassword({ userId: "USR-404", password: "enough-length" })).toThrow(/no user/)
    const reset = identity.setPassword({ userId: dev, password: "reset-pass-123" })
    expect(reset).toEqual({ userId: dev, revokedSessions: 1, revokedTokens: 1 })
    expect(identity.verifySession({ token: session?.token ?? "" })).toBeUndefined()
    expect(identity.verifyPersonalToken({ token: token.token })).toBeUndefined()
    expect(identity.authenticate({ email: "dev@example.com", password: "reset-pass-123" })?.id).toBe(dev)
    expect(identity.authenticate({ email: "dev@example.com", password: "pw-123456" })).toBeUndefined()
    db.close()
  })

  it("links and unlinks external identities with uniqueness and last sign-in protection", () => {
    const { db, identity } = host()
    seedOwner(identity)
    const dev = identity.addMember({
      requestId: "dev", workspaceId: "WS-1", email: "dev@example.com", name: "Dev", role: "member",
    }).userId
    const linked = identity.linkExternalIdentity({
      userId: "USR-1", workspaceId: "WS-1", provider: "github", externalId: "gh-1", login: "Owner",
    })
    expect(linked).toMatchObject({ memberId: "USR-1", provider: "github", externalId: "gh-1", login: "Owner" })
    expect(typeof linked.verifiedAt).toBe("number")
    expect(identity.listExternalIdentities("USR-1")).toHaveLength(1)
    expect(() => identity.linkExternalIdentity({ userId: dev, workspaceId: "WS-1", provider: "github", externalId: "gh-1" }))
      .toThrow(/already linked/)
    expect(identity.linkExternalIdentity({ userId: dev, workspaceId: "WS-1", provider: "oidc", externalId: "oidc-1", login: "dev@example.com" })).toMatchObject({ memberId: dev, provider: "oidc" })
    expect(identity.unlinkExternalIdentity({ userId: "USR-1", provider: "github", externalId: "gh-1" })).toBe(true)

    // A passwordless account's only verified external sign-in cannot be removed.
    expect(() => identity.unlinkExternalIdentity({ userId: dev, provider: "oidc", externalId: "oidc-1" }))
      .toThrow(/only sign-in method/)
    identity.linkExternalIdentity({ userId: dev, workspaceId: "WS-1", provider: "github", externalId: "gh-dev" })
    expect(identity.unlinkExternalIdentity({ userId: dev, provider: "github", externalId: "gh-dev" })).toBe(true)
    expect(identity.listExternalIdentities(dev)).toHaveLength(1)
    expect(identity.unlinkExternalIdentity({ userId: dev, provider: "github", externalId: "gh-other" })).toBe(false)
    db.close()
  })
})
