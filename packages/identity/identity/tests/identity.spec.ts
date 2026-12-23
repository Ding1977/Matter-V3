import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { createMembershipCache, type MembershipCache } from "@matter/authorize"
import { createIdentityService, hashToken, scryptPasswordHasher, type IdentityService } from "../src/index.ts"
import { openMatterDb } from "@matter/storage-sqlite"
import type { MatterDb } from "@matter/storage"

const dirs: string[] = []
const NOW = Date.parse("2026-12-14T10:00:00+08:00")

/**
 * Open a fresh database with an identity service bound to a frozen clock.
 * @returns the database and service.
 */
function host(): { readonly db: MatterDb; readonly identity: IdentityService } {
  const dir = mkdtempSync(join(tmpdir(), "matter-identity-"))
  dirs.push(dir)
  const db = openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: "default", now: () => NOW })
  return { db, identity: createIdentityService(db, { now: () => NOW }) }
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("identity: owner and workspace setup", () => {
  it("creates the owner account, workspace and owner membership in one write", () => {
    const { db, identity } = host()
    const owner = identity.createOwner({
      requestId: "setup-1",
      email: "owner@example.com",
      name: "Owner",
      workspaceSlug: "matter",
      workspaceName: "Matter",
      password: "correct horse battery staple",
    })
    expect(owner.id).toBe("USR-1")
    expect(owner.email).toBe("owner@example.com")
    expect(owner.kind).toBe("human")

    const members = identity.listMembers("WS-1")
    expect(members).toHaveLength(1)
    expect(members[0]).toMatchObject({ userId: "USR-1", role: "owner", email: "owner@example.com" })
    db.close()
  })

  it("returns the same owner on a retried request id", () => {
    const { db, identity } = host()
    const input = {
      requestId: "setup-1", email: "a@example.com", name: "A", workspaceSlug: "w", workspaceName: "W",
    } as const
    const first = identity.createOwner(input)
    const second = identity.createOwner(input)
    expect(second.id).toBe(first.id)
    expect(identity.listMembers("WS-1")).toHaveLength(1)
    db.close()
  })

  it("rejects a duplicate email", () => {
    const { db, identity } = host()
    identity.createOwner({
      requestId: "a", email: "dup@example.com", name: "A", workspaceSlug: "one", workspaceName: "One",
    })
    expect(() => identity.createOwner({
      requestId: "b", email: "dup@example.com", name: "B", workspaceSlug: "two", workspaceName: "Two",
    })).toThrow(/email already exists/)
    db.close()
  })

  it("rejects a duplicate workspace slug", () => {
    const { db, identity } = host()
    identity.createOwner({
      requestId: "a", email: "a@example.com", name: "A", workspaceSlug: "same", workspaceName: "One",
    })
    expect(() => identity.createOwner({
      requestId: "b", email: "b@example.com", name: "B", workspaceSlug: "same", workspaceName: "Two",
    })).toThrow(/slug already exists/)
    db.close()
  })
})

describe("identity: members and roles", () => {
  it("adds a human and an agent with the same role and the same rights", () => {
    const { db, identity } = host()
    identity.createOwner({
      requestId: "a", email: "owner@example.com", name: "Owner", workspaceSlug: "w", workspaceName: "W",
    })
    const human = identity.addMember({
      requestId: "h", workspaceId: "WS-1", email: "dev@example.com", name: "Dev", role: "member",
    })
    const agent = identity.addMember({
      requestId: "g", workspaceId: "WS-1", email: "bot@example.com", name: "Bot", role: "member", kind: "agent",
    })
    expect(human.role).toBe(agent.role)
    expect(agent.kind).toBe("agent")

    const principals = [human.userId, agent.userId].map((userId) => identity.resolvePrincipal({ workspaceId: "WS-1", userId }))
    expect(principals.map((principal) => principal?.role)).toEqual(["member", "member"])
    db.close()
  })

  it("changes a role in place", () => {
    const { db, identity } = host()
    identity.createOwner({
      requestId: "a", email: "owner@example.com", name: "Owner", workspaceSlug: "w", workspaceName: "W",
    })
    const member = identity.addMember({
      requestId: "m", workspaceId: "WS-1", email: "dev@example.com", name: "Dev", role: "viewer",
    })
    identity.setRole({ workspaceId: "WS-1", userId: member.userId, role: "admin" })
    expect(identity.resolvePrincipal({ workspaceId: "WS-1", userId: member.userId })?.role).toBe("admin")
    expect(identity.listMembers("WS-1").find((row) => row.userId === member.userId)?.role).toBe("admin")
    db.close()
  })

  it("stops resolving a removed member", () => {
    const { db, identity } = host()
    identity.createOwner({
      requestId: "a", email: "owner@example.com", name: "Owner", workspaceSlug: "w", workspaceName: "W",
    })
    const member = identity.addMember({
      requestId: "m", workspaceId: "WS-1", email: "dev@example.com", name: "Dev", role: "member",
    })
    expect(identity.removeMember({ workspaceId: "WS-1", userId: member.userId })).toBe(true)
    expect(identity.resolvePrincipal({ workspaceId: "WS-1", userId: member.userId })).toBeUndefined()
    expect(identity.listMembers("WS-1").map((row) => row.userId)).toEqual(["USR-1"])
    db.close()
  })

  it("refuses to change the role of a non-member", () => {
    const { db, identity } = host()
    identity.createOwner({
      requestId: "a", email: "owner@example.com", name: "Owner", workspaceSlug: "w", workspaceName: "W",
    })
    expect(() => identity.setRole({ workspaceId: "WS-1", userId: "USR-404", role: "admin" }))
      .toThrow(/no member/)
    db.close()
  })

  it("reuses an existing account when the email already exists", () => {
    const { db, identity } = host()
    identity.createOwner({
      requestId: "a", email: "owner@example.com", name: "Owner", workspaceSlug: "w", workspaceName: "W",
    })
    const first = identity.addMember({
      requestId: "m1", workspaceId: "WS-1", email: "dev@example.com", name: "Dev", role: "member",
    })
    const workspaceId = identity.createWorkspace({
      requestId: "w2", name: "Second", slug: "second", ownerUserId: "USR-1",
    })
    const second = identity.addMember({
      requestId: "m2", workspaceId, email: "dev@example.com", name: "Dev", role: "viewer",
    })
    expect(second.userId).toBe(first.userId)
    expect(identity.listMembers(workspaceId).map((row) => row.role).sort()).toEqual(["owner", "viewer"])
    db.close()
  })
})

describe("identity: passwords and tokens", () => {
  it("hashes with a fresh salt each time and verifies both", () => {
    const first = scryptPasswordHasher.hash("hunter2")
    const second = scryptPasswordHasher.hash("hunter2")
    expect(first).not.toBe(second)
    expect(scryptPasswordHasher.verify("hunter2", first)).toBe(true)
    expect(scryptPasswordHasher.verify("hunter2", second)).toBe(true)
    expect(scryptPasswordHasher.verify("hunter3", first)).toBe(false)
  })

  it("records its algorithm and parameters", () => {
    const stored = JSON.parse(scryptPasswordHasher.hash("x")) as { algorithm: string; parameters: Record<string, number> }
    expect(stored.algorithm).toBe("scrypt")
    expect(stored.parameters.N).toBeGreaterThan(0)
  })

  it("rejects a malformed stored hash instead of throwing", () => {
    expect(scryptPasswordHasher.verify("x", "not json")).toBe(false)
  })

  it("authenticates only active accounts with a matching password", () => {
    const { db, identity } = host()
    identity.createOwner({
      requestId: "a", email: "owner@example.com", name: "Owner", workspaceSlug: "w", workspaceName: "W",
      password: "s3cret-pass",
    })
    expect(identity.authenticate({ email: "owner@example.com", password: "s3cret-pass" })?.id).toBe("USR-1")
    expect(identity.authenticate({ email: "owner@example.com", password: "wrong" })).toBeUndefined()
    expect(identity.authenticate({ email: "nobody@example.com", password: "s3cret-pass" })).toBeUndefined()
    db.close()
  })

  it("hashes tokens one way and stably", () => {
    const secret = "opaque-token"
    expect(hashToken(secret)).toBe(hashToken(secret))
    expect(hashToken(secret)).toHaveLength(64)
    expect(hashToken(secret)).not.toContain(secret)
  })
})

describe("identity: membership cache coherence", () => {
  /**
   * Open a database whose service shares one membership cache.
   * @returns the database, service and cache.
   */
  function host(): { readonly db: MatterDb; readonly identity: IdentityService; readonly cache: MembershipCache } {
    const dir = mkdtempSync(join(tmpdir(), "matter-identity-cache-"))
    dirs.push(dir)
    const db = openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: "default", now: () => NOW })
    const cache = createMembershipCache()
    return { db, identity: createIdentityService(db, { now: () => NOW, memberships: cache }), cache }
  }

  it("resolves through the cache and re-reads after a role change", () => {
    const { db, identity, cache } = host()
    identity.createOwner({
      requestId: "a", email: "owner@example.com", name: "Owner", workspaceSlug: "w", workspaceName: "W",
    })
    const member = identity.addMember({
      requestId: "m", workspaceId: "WS-1", email: "dev@example.com", name: "Dev", role: "viewer",
    })

    expect(identity.resolvePrincipal({ workspaceId: "WS-1", userId: member.userId })?.role).toBe("viewer")
    expect(cache.get(member.userId, "WS-1")?.role).toBe("viewer")

    identity.setRole({ workspaceId: "WS-1", userId: member.userId, role: "admin" })
    expect(cache.get(member.userId, "WS-1")).toBeUndefined()
    expect(identity.resolvePrincipal({ workspaceId: "WS-1", userId: member.userId })?.role).toBe("admin")
    db.close()
  })

  it("stops resolving after removal, even with a warm cache", () => {
    const { db, identity, cache } = host()
    identity.createOwner({
      requestId: "a", email: "owner@example.com", name: "Owner", workspaceSlug: "w", workspaceName: "W",
    })
    const member = identity.addMember({
      requestId: "m", workspaceId: "WS-1", email: "dev@example.com", name: "Dev", role: "member",
    })
    identity.resolvePrincipal({ workspaceId: "WS-1", userId: member.userId })
    expect(cache.get(member.userId, "WS-1")).toBeDefined()

    identity.removeMember({ workspaceId: "WS-1", userId: member.userId })
    expect(cache.get(member.userId, "WS-1")).toBeUndefined()
    expect(identity.resolvePrincipal({ workspaceId: "WS-1", userId: member.userId })).toBeUndefined()
    expect(cache.get(member.userId, "WS-1")).toBeUndefined()
    db.close()
  })
})

describe("identity: addition revokes the snapshot too", () => {
  it("invalidates a stale snapshot when a member is added", () => {
    const dir = mkdtempSync(join(tmpdir(), "matter-identity-add-"))
    dirs.push(dir)
    const db = openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: "default", now: () => NOW })
    const cache = createMembershipCache()
    const identity = createIdentityService(db, { now: () => NOW, memberships: cache })
    identity.createOwner({
      requestId: "a", email: "owner@example.com", name: "Owner", workspaceSlug: "w", workspaceName: "W",
    })
    const member = identity.addMember({
      requestId: "m", workspaceId: "WS-1", email: "dev@example.com", name: "Dev", role: "viewer",
    })
    // Adding a member clears any snapshot, so the first resolve reads the row.
    expect(cache.get(member.userId, "WS-1")).toBeUndefined()
    expect(identity.resolvePrincipal({ workspaceId: "WS-1", userId: member.userId })?.role).toBe("viewer")
    expect(cache.get(member.userId, "WS-1")?.role).toBe("viewer")

    identity.setRole({ workspaceId: "WS-1", userId: member.userId, role: "admin" })
    expect(cache.get(member.userId, "WS-1")).toBeUndefined()
    expect(identity.resolvePrincipal({ workspaceId: "WS-1", userId: member.userId })?.role).toBe("admin")
    db.close()
  })
})
