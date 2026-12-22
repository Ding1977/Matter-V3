import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { hashToken } from "../src/index.ts"
import { createIdentityService, type IdentityService } from "../src/index.ts"
import { openMatterDb } from "@matter/storage-sqlite"
import type { MatterDb } from "@matter/storage"

const dirs: string[] = []
const START = Date.parse("2026-12-14T10:00:00+08:00")

/**
 * Host with a movable clock, so expiry is a number rather than a sleep.
 * @returns the database, service and a clock control.
 */
function host(): {
  readonly db: MatterDb
  readonly identity: IdentityService
  readonly advance: (ms: number) => void
} {
  const dir = mkdtempSync(join(tmpdir(), "matter-auth-"))
  dirs.push(dir)
  let clock = START
  const db = openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: "default", now: () => clock })
  const identity = createIdentityService(db, { now: () => clock })
  return { db, identity, advance: (ms) => { clock += ms } }
}

/**
 * Create the owner and return its workspace id.
 * @param identity - service.
 * @returns the workspace id.
 */
function seed(identity: IdentityService): string {
  identity.createOwner({
    requestId: "setup",
    email: "owner@example.com",
    name: "Owner",
    workspaceSlug: "w",
    workspaceName: "W",
    password: "s3cret-pass",
  })
  return "WS-1"
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("invitations", () => {
  it("issues a token and redeems it into a new account and membership", () => {
    const { db, identity } = host()
    const workspaceId = seed(identity)
    const invite = identity.createInvite({
      requestId: "inv-1", workspaceId, email: "dev@example.com", role: "member", createdBy: "USR-1",
    })
    expect(invite.token).toMatch(/^[0-9a-f]{64}$/)

    const accepted = identity.acceptInvite({ token: invite.token, name: "Dev", password: "pw-123456" })
    expect(accepted.role).toBe("member")
    expect(accepted.workspaceId).toBe(workspaceId)
    expect(identity.listMembers(workspaceId).map((row) => row.email).sort())
      .toEqual(["dev@example.com", "owner@example.com"])
    expect(identity.authenticate({ email: "dev@example.com", password: "pw-123456" })?.id).toBe(accepted.userId)
    db.close()
  })

  it("stores only the token hash", () => {
    const { db, identity } = host()
    const workspaceId = seed(identity)
    const invite = identity.createInvite({
      requestId: "inv-1", workspaceId, email: "dev@example.com", role: "viewer", createdBy: "USR-1",
    })
    const stored = db.read((tx) => tx.workspaces.findInvite(hashToken(invite.token)))
    expect(stored?.tokenHash).toBe(hashToken(invite.token))
    expect(stored?.tokenHash).not.toBe(invite.token)
    db.close()
  })

  it("refuses to redeem an invitation twice", () => {
    const { db, identity } = host()
    const workspaceId = seed(identity)
    const invite = identity.createInvite({
      requestId: "inv-1", workspaceId, email: "dev@example.com", role: "member", createdBy: "USR-1",
    })
    identity.acceptInvite({ token: invite.token, name: "Dev" })
    expect(() => identity.acceptInvite({ token: invite.token, name: "Dev" })).toThrow(/already accepted/)
    db.close()
  })

  it("refuses an expired invitation", () => {
    const { db, identity, advance } = host()
    const workspaceId = seed(identity)
    const invite = identity.createInvite({
      requestId: "inv-1", workspaceId, email: "dev@example.com", role: "member", createdBy: "USR-1",
      ttlMs: 1000,
    })
    advance(2000)
    expect(() => identity.acceptInvite({ token: invite.token, name: "Dev" })).toThrow(/expired/)
    db.close()
  })

  it("refuses an unknown token", () => {
    const { db, identity } = host()
    seed(identity)
    expect(() => identity.acceptInvite({ token: "deadbeef", name: "Nobody" })).toThrow(/unknown/)
    db.close()
  })
})

describe("sessions", () => {
  it("opens a session and verifies it", () => {
    const { db, identity } = host()
    seed(identity)
    const session = identity.login({ email: "owner@example.com", password: "s3cret-pass" })
    expect(session?.token).toMatch(/^[0-9a-f]{64}$/)
    expect(identity.verifySession({ token: session?.token ?? "" })).toEqual({
      userId: "USR-1",
      sessionId: session?.sessionId,
    })
    db.close()
  })

  it("refuses bad credentials", () => {
    const { db, identity } = host()
    seed(identity)
    expect(identity.login({ email: "owner@example.com", password: "wrong" })).toBeUndefined()
    expect(identity.login({ email: "nobody@example.com", password: "s3cret-pass" })).toBeUndefined()
    db.close()
  })

  it("stops verifying after logout", () => {
    const { db, identity } = host()
    seed(identity)
    const session = identity.login({ email: "owner@example.com", password: "s3cret-pass" })
    identity.logout({ sessionId: session?.sessionId ?? "" })
    expect(identity.verifySession({ token: session?.token ?? "" })).toBeUndefined()
    db.close()
  })

  it("stops verifying after expiry", () => {
    const { db, identity, advance } = host()
    seed(identity)
    const session = identity.login({ email: "owner@example.com", password: "s3cret-pass", ttlMs: 1000 })
    expect(identity.verifySession({ token: session?.token ?? "" })).toBeDefined()
    advance(2000)
    expect(identity.verifySession({ token: session?.token ?? "" })).toBeUndefined()
    db.close()
  })

  it("revokes every session of an account at once", () => {
    const { db, identity } = host()
    seed(identity)
    const first = identity.login({ email: "owner@example.com", password: "s3cret-pass" })
    const second = identity.login({ email: "owner@example.com", password: "s3cret-pass" })
    expect(identity.logoutAll({ userId: "USR-1" })).toBe(2)
    expect(identity.verifySession({ token: first?.token ?? "" })).toBeUndefined()
    expect(identity.verifySession({ token: second?.token ?? "" })).toBeUndefined()
    db.close()
  })

  it("refuses a session belonging to a disabled account", () => {
    const { db, identity } = host()
    seed(identity)
    const session = identity.login({ email: "owner@example.com", password: "s3cret-pass" })
    db.transaction((tx) => { tx.users.setStatus("USR-1", "disabled", START) })
    expect(identity.verifySession({ token: session?.token ?? "" })).toBeUndefined()
    db.close()
  })
})

describe("personal access tokens", () => {
  it("issues a token with scopes and verifies it", () => {
    const { db, identity } = host()
    seed(identity)
    const token = identity.createPersonalToken({
      requestId: "pat-1", userId: "USR-1", name: "CI", scopes: ["issue.write"],
    })
    expect(token.token).toMatch(/^[0-9a-f]{64}$/)
    expect(token.expiresAt).toBeUndefined()
    expect(identity.verifyPersonalToken({ token: token.token })).toEqual({
      userId: "USR-1",
      tokenId: token.tokenId,
      scopes: ["issue.write"],
    })
    db.close()
  })

  it("rejects an unknown token scope", () => {
    const { db, identity } = host()
    seed(identity)
    expect(() => identity.createPersonalToken({
      requestId: "pat-1", userId: "USR-1", name: "CI", scopes: ["issue.archiveAll"],
    })).toThrow(/unknown token scope/)
    expect(db.read((tx) => tx.sessions.listTokens("USR-1"))).toEqual([])
    db.close()
  })

  it("stops verifying after revocation", () => {
    const { db, identity } = host()
    seed(identity)
    const token = identity.createPersonalToken({
      requestId: "pat-1", userId: "USR-1", name: "CI", scopes: [],
    })
    expect(identity.revokePersonalToken({ userId: "USR-1", tokenId: token.tokenId })).toBe(true)
    expect(identity.verifyPersonalToken({ token: token.token })).toBeUndefined()
    db.close()
  })

  it("stops verifying after expiry", () => {
    const { db, identity, advance } = host()
    seed(identity)
    const token = identity.createPersonalToken({
      requestId: "pat-1", userId: "USR-1", name: "CI", scopes: [], ttlMs: 1000,
    })
    advance(2000)
    expect(identity.verifyPersonalToken({ token: token.token })).toBeUndefined()
    db.close()
  })

  it("refuses to revoke someone else's token", () => {
    const { db, identity } = host()
    const workspaceId = seed(identity)
    identity.addMember({ requestId: "m", workspaceId, email: "dev@example.com", name: "Dev", role: "member" })
    const token = identity.createPersonalToken({
      requestId: "pat-1", userId: "USR-1", name: "CI", scopes: [],
    })
    expect(identity.revokePersonalToken({ userId: "USR-2", tokenId: token.tokenId })).toBe(false)
    expect(identity.verifyPersonalToken({ token: token.token })).toBeDefined()
    db.close()
  })

  it("rejects an unknown secret", () => {
    const { db, identity } = host()
    seed(identity)
    expect(identity.verifyPersonalToken({ token: "nope" })).toBeUndefined()
    db.close()
  })
})

describe("issuance is single-shot", () => {
  it("refuses to mint a second invite for the same request id", () => {
    const { db, identity } = host()
    const workspaceId = seed(identity)
    const input = {
      requestId: "inv-1", workspaceId, email: "dev@example.com", role: "member", createdBy: "USR-1",
    } as const
    identity.createInvite(input)
    // The first plaintext is gone, so a retry cannot be answered with it; it must
    // fail rather than silently mint a second live token.
    expect(() => identity.createInvite(input)).toThrow(/already issued/)
    db.close()
  })

  it("refuses to mint a second token for the same request id", () => {
    const { db, identity } = host()
    seed(identity)
    const input = { requestId: "pat-1", userId: "USR-1", name: "CI", scopes: [] } as const
    identity.createPersonalToken(input)
    expect(() => identity.createPersonalToken(input)).toThrow(/already issued/)
    db.close()
  })
})
