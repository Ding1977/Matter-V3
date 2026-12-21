import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { createIdentityService, type IdentityService } from "../src/index.ts"
import { openMatterDb } from "@matter/storage-sqlite"
import type { MatterDb } from "@matter/storage"

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

function setup(): { readonly db: MatterDb; readonly identity: IdentityService; advance(ms: number): void } {
  const dir = mkdtempSync(join(tmpdir(), "matter-external-identity-"))
  dirs.push(dir)
  let clock = 10_000
  const db = openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: "WS-1" })
  const identity = createIdentityService(db, { now: () => clock })
  identity.createOwner({ requestId: "owner", email: "owner@example.test", name: "Owner", workspaceSlug: "external", workspaceName: "External", password: "owner-password" })
  identity.addMember({ requestId: "bob", workspaceId: "WS-1", email: "bob@example.test", name: "Bob", role: "member" })
  identity.addMember({ requestId: "agent", workspaceId: "WS-1", email: "agent@example.test", name: "Agent", role: "member", kind: "agent" })
  return { db, identity, advance(ms) { clock += ms } }
}

describe("identity: verified external identities and fail-closed SSO sessions", () => {
  it("links a verified subject only to an existing active human workspace member and is idempotent for the same member", () => {
    const { db, identity, advance } = setup()
    const first = identity.linkExternalIdentity({ userId: "USR-1", workspaceId: "WS-1", provider: "corp-oidc", externalId: "sub-alice", login: "alice" })
    expect(first).toEqual({ memberId: "USR-1", provider: "corp-oidc", externalId: "sub-alice", login: "alice", verifiedAt: 10_000 })
    expect(db.read(tx => tx.externalIdentities.get("corp-oidc", "sub-alice"))).toEqual(first)
    advance(500)
    const relinked = identity.linkExternalIdentity({ userId: "USR-1", workspaceId: "WS-1", provider: "corp-oidc", externalId: "sub-alice", login: "alice-renamed" })
    expect(relinked).toEqual({ memberId: "USR-1", provider: "corp-oidc", externalId: "sub-alice", login: "alice-renamed", verifiedAt: 10_500 })
    expect(identity.listMembers("WS-1")).toHaveLength(3)
    expect(db.read(tx => tx.externalIdentities.listForMember("USR-1"))).toHaveLength(1)
    // No account/membership is created by linking or login.
    expect(identity.linkExternalIdentity({ userId: "USR-2", workspaceId: "WS-1", provider: "corp-oidc", externalId: "sub-bob" })).toMatchObject({ memberId: "USR-2", provider: "corp-oidc", externalId: "sub-bob" })
    expect(() => identity.linkExternalIdentity({ userId: "USR-2", workspaceId: "WS-1", provider: "corp-oidc", externalId: "sub-alice" })).toThrowError(expect.objectContaining({ code: "storage/conflict" }))
    expect(db.read(tx => tx.externalIdentities.get("corp-oidc", "sub-alice"))?.memberId).toBe("USR-1")
    expect(() => identity.linkExternalIdentity({ userId: "USR-3", workspaceId: "WS-1", provider: "corp-oidc", externalId: "sub-agent" })).toThrowError(expect.objectContaining({ code: "storage/not-found" }))
    expect(() => identity.linkExternalIdentity({ userId: "USR-404", workspaceId: "WS-1", provider: "corp-oidc", externalId: "sub-none" })).toThrowError(expect.objectContaining({ code: "storage/not-found" }))
    expect(() => identity.linkExternalIdentity({ userId: "USR-1", workspaceId: "WS-404", provider: "corp-oidc", externalId: "sub-wrong-workspace" })).toThrowError(expect.objectContaining({ code: "storage/not-found" }))
    expect(() => identity.linkExternalIdentity({ userId: "USR-1", workspaceId: "WS-1", provider: "", externalId: "sub-empty-provider" })).toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))
    expect(() => identity.linkExternalIdentity({ userId: "USR-1", workspaceId: "WS-1", provider: "corp-oidc", externalId: " " })).toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))
    expect(() => identity.linkExternalIdentity({ userId: "USR-1", workspaceId: "WS-1", provider: "x".repeat(129), externalId: "sub-long-provider" })).toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))
    expect(() => identity.linkExternalIdentity({ userId: "USR-1", workspaceId: "WS-1", provider: "corp-oidc", externalId: "sub", login: "x".repeat(256) })).toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))
    expect(db.read(tx => tx.externalIdentities.get("corp-oidc", "sub-empty-provider"))).toBeUndefined()
    db.close()
  })

  it("unknown, unverified, cross-provider, removed-member, disabled and agent identities cannot open a session or create accounts", () => {
    const { db, identity } = setup()
    const users = db.read(tx => tx.users.count())
    expect(identity.loginWithExternalIdentity({ workspaceId: "WS-1", provider: "corp-oidc", externalId: "unknown" })).toBeUndefined()
    expect(db.read(tx => tx.users.count())).toBe(users)
    // A legacy unverified mapping is insufficient even if it exists.
    db.transaction(tx => tx.externalIdentities.upsert({ memberId: "USR-1", provider: "github", externalId: "unverified", login: "owner", verifiedAt: undefined }))
    expect(identity.loginWithExternalIdentity({ workspaceId: "WS-1", provider: "github", externalId: "unverified" })).toBeUndefined()
    identity.linkExternalIdentity({ userId: "USR-1", workspaceId: "WS-1", provider: "corp-oidc", externalId: "sub-owner" })
    // Provider is part of the key: the same external id from another configured provider is unknown.
    expect(identity.loginWithExternalIdentity({ workspaceId: "WS-1", provider: "other-oidc", externalId: "sub-owner" })).toBeUndefined()
    expect(identity.loginWithExternalIdentity({ workspaceId: "WS-1", provider: "corp-oidc", externalId: "sub-owner" })).toMatchObject({ userId: "USR-1" })
    // Existing agent accounts are never external-login principals.
    identity.linkExternalIdentity({ userId: "USR-2", workspaceId: "WS-1", provider: "corp-oidc", externalId: "sub-bob" })
    expect(identity.loginWithExternalIdentity({ workspaceId: "WS-1", provider: "corp-oidc", externalId: "sub-bob" })).toMatchObject({ userId: "USR-2" })
    db.transaction(tx => tx.externalIdentities.upsert({ memberId: "USR-3", provider: "corp-oidc", externalId: "sub-agent", login: undefined, verifiedAt: 20_000 }))
    expect(identity.loginWithExternalIdentity({ workspaceId: "WS-1", provider: "corp-oidc", externalId: "sub-agent" })).toBeUndefined()
    // Removing the workspace member or disabling the account fails closed immediately, including existing sessions at verification.
    expect(identity.removeMember({ workspaceId: "WS-1", userId: "USR-2" })).toBe(true)
    expect(identity.loginWithExternalIdentity({ workspaceId: "WS-1", provider: "corp-oidc", externalId: "sub-bob" })).toBeUndefined()
    const beforeDisable = identity.loginWithExternalIdentity({ workspaceId: "WS-1", provider: "corp-oidc", externalId: "sub-owner" })
    expect(beforeDisable).toBeDefined()
    expect(identity.verifySession({ token: beforeDisable!.token })).toMatchObject({ userId: "USR-1" })
    db.transaction(tx => tx.users.setStatus("USR-1", "disabled", 25_000))
    expect(identity.loginWithExternalIdentity({ workspaceId: "WS-1", provider: "corp-oidc", externalId: "sub-owner" })).toBeUndefined()
    expect(identity.verifySession({ token: beforeDisable!.token })).toBeUndefined()
    expect(db.read(tx => tx.users.count())).toBe(users)
    db.close()
  })

  it("opens independent opaque Matter sessions for a linked identity that can be verified and individually revoked", () => {
    const { db, identity, advance } = setup()
    identity.linkExternalIdentity({ userId: "USR-1", workspaceId: "WS-1", provider: "corp-oidc", externalId: "sub-owner" })
    const first = identity.loginWithExternalIdentity({ workspaceId: "WS-1", provider: "corp-oidc", externalId: "sub-owner" })!
    const second = identity.loginWithExternalIdentity({ workspaceId: "WS-1", provider: "corp-oidc", externalId: "sub-owner", ttlMs: 5_000 })!
    expect(first).toMatchObject({ userId: "USR-1", expiresAt: 10_000 + 30 * 24 * 60 * 60 * 1000 })
    expect(second).toMatchObject({ userId: "USR-1", expiresAt: 15_000 })
    expect(first.sessionId).not.toBe(second.sessionId)
    expect(first.token).not.toBe(second.token)
    expect(first.token).not.toContain("sub-owner")
    expect(db.read(tx => tx.sessions.listTokens("USR-1"))).toEqual([])
    expect(identity.login({ email: "owner@example.test", password: "wrong-password" })).toBeUndefined()
    expect(identity.login({ email: "owner@example.test", password: "owner-password" })).toBeDefined()
    expect(identity.verifySession({ token: first.token })).toEqual({ userId: "USR-1", sessionId: first.sessionId })
    expect(identity.verifySession({ token: second.token })).toEqual({ userId: "USR-1", sessionId: second.sessionId })
    identity.logout({ sessionId: first.sessionId })
    expect(identity.verifySession({ token: first.token })).toBeUndefined()
    expect(identity.verifySession({ token: second.token })).toEqual({ userId: "USR-1", sessionId: second.sessionId })
    advance(5_000)
    expect(identity.verifySession({ token: second.token })).toBeUndefined()
    expect(identity.logoutAll({ userId: "USR-1" })).toBeGreaterThanOrEqual(2)
    expect(identity.loginWithExternalIdentity({ workspaceId: "WS-1", provider: "corp-oidc", externalId: "sub-owner" })).toBeDefined()
    db.close()
  })

  it("lists and unlinks only the caller's bindings while protecting passwordless accounts from losing their last verified sign-in method", () => {
    const { db, identity } = setup()
    identity.linkExternalIdentity({ userId: "USR-1", workspaceId: "WS-1", provider: "corp-oidc", externalId: "sub-owner", login: "owner-idp" })
    identity.linkExternalIdentity({ userId: "USR-1", workspaceId: "WS-1", provider: "backup-oidc", externalId: "sub-owner-2" })
    db.transaction(tx => tx.externalIdentities.upsert({ memberId: "USR-1", provider: "legacy", externalId: "unverified-owner", login: "legacy-login", verifiedAt: undefined }))
    expect(identity.listExternalIdentities("USR-1")).toEqual([
      { provider: "backup-oidc", externalId: "sub-owner-2", verifiedAt: 10_000 },
      { provider: "corp-oidc", externalId: "sub-owner", login: "owner-idp", verifiedAt: 10_000 },
      { provider: "legacy", externalId: "unverified-owner", login: "legacy-login" },
    ])
    expect(identity.listExternalIdentities("USR-404")).toEqual([])
    expect(identity.unlinkExternalIdentity({ userId: "USR-2", provider: "corp-oidc", externalId: "sub-owner" })).toBe(false)
    expect(identity.unlinkExternalIdentity({ userId: "USR-1", provider: "missing", externalId: "sub-owner" })).toBe(false)
    expect(identity.unlinkExternalIdentity({ userId: "USR-1", provider: "corp-oidc", externalId: "missing" })).toBe(false)
    expect(identity.unlinkExternalIdentity({ userId: "USR-404", provider: "corp-oidc", externalId: "sub-owner" })).toBe(false)
    expect(db.read(tx => tx.externalIdentities.get("corp-oidc", "sub-owner"))?.memberId).toBe("USR-1")
    // Password-backed owner may unlink any own binding, including the currently linked sign-in; existing sessions are not implicitly revoked.
    const session = identity.loginWithExternalIdentity({ workspaceId: "WS-1", provider: "corp-oidc", externalId: "sub-owner" })!
    expect(identity.unlinkExternalIdentity({ userId: "USR-1", provider: "corp-oidc", externalId: "sub-owner" })).toBe(true)
    expect(identity.unlinkExternalIdentity({ userId: "USR-1", provider: "corp-oidc", externalId: "sub-owner" })).toBe(false)
    expect(identity.loginWithExternalIdentity({ workspaceId: "WS-1", provider: "corp-oidc", externalId: "sub-owner" })).toBeUndefined()
    expect(identity.verifySession({ token: session.token })).toMatchObject({ userId: "USR-1" })
    expect(identity.listExternalIdentities("USR-1").map(record => record.externalId)).toEqual(["sub-owner-2", "unverified-owner"])
    expect(identity.unlinkExternalIdentity({ userId: "USR-1", provider: "legacy", externalId: "unverified-owner" })).toBe(true)
    // Bob was created without a password. His sole verified external binding is the only sign-in method and cannot be removed.
    identity.linkExternalIdentity({ userId: "USR-2", workspaceId: "WS-1", provider: "corp-oidc", externalId: "sub-bob" })
    expect(() => identity.unlinkExternalIdentity({ userId: "USR-2", provider: "corp-oidc", externalId: "sub-bob" })).toThrowError(expect.objectContaining({ code: "storage/conflict" }))
    expect(db.read(tx => tx.externalIdentities.get("corp-oidc", "sub-bob"))?.memberId).toBe("USR-2")
    expect(identity.loginWithExternalIdentity({ workspaceId: "WS-1", provider: "corp-oidc", externalId: "sub-bob" })?.userId).toBe("USR-2")
    // An unverified legacy row does not count as a usable second sign-in method; another verified binding does.
    db.transaction(tx => tx.externalIdentities.upsert({ memberId: "USR-2", provider: "legacy", externalId: "unverified-bob", login: "legacy-bob", verifiedAt: undefined }))
    expect(() => identity.unlinkExternalIdentity({ userId: "USR-2", provider: "corp-oidc", externalId: "sub-bob" })).toThrowError(/only sign-in method/)
    identity.linkExternalIdentity({ userId: "USR-2", workspaceId: "WS-1", provider: "backup-oidc", externalId: "sub-bob-2" })
    expect(identity.unlinkExternalIdentity({ userId: "USR-2", provider: "corp-oidc", externalId: "sub-bob" })).toBe(true)
    expect(identity.loginWithExternalIdentity({ workspaceId: "WS-1", provider: "corp-oidc", externalId: "sub-bob" })).toBeUndefined()
    expect(identity.loginWithExternalIdentity({ workspaceId: "WS-1", provider: "backup-oidc", externalId: "sub-bob-2" })?.userId).toBe("USR-2")
    expect(() => identity.unlinkExternalIdentity({ userId: "USR-2", provider: "backup-oidc", externalId: "sub-bob-2" })).toThrowError(/only sign-in method/)
    expect(identity.listExternalIdentities("USR-2").map(record => [record.provider, record.externalId])).toEqual([["backup-oidc", "sub-bob-2"], ["legacy", "unverified-bob"]])
    db.close()
  })
})
