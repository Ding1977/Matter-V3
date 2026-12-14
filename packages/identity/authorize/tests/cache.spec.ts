import { describe, expect, it } from "vitest"
import { createMembershipCache, filterVisible } from "../src/index.ts"

describe("membership cache", () => {
  it("answers by principal and workspace", () => {
    const cache = createMembershipCache()
    cache.set({ principalId: "u1", workspaceId: "w1", role: "admin" })
    expect(cache.get("u1", "w1")?.role).toBe("admin")
    expect(cache.get("u1", "w2")).toBeUndefined()
    expect(cache.get("u2", "w1")).toBeUndefined()
  })

  it("revokes on invalidate: the next lookup misses", () => {
    const cache = createMembershipCache()
    cache.set({ principalId: "u1", workspaceId: "w1", role: "member" })
    cache.invalidate("u1")
    expect(cache.get("u1", "w1")).toBeUndefined()
    expect(cache.size()).toBe(0)
  })

  it("bumps the version on a real revocation so stale snapshots are detectable", () => {
    const cache = createMembershipCache()
    cache.set({ principalId: "u1", workspaceId: "w1", role: "member" })
    const before = cache.snapshot("u1", "w1")
    expect(before?.version).toBeDefined()
    cache.invalidate("u1")
    expect(cache.version()).toBeGreaterThan(before?.version ?? -1)
    expect(cache.snapshot("u1", "w1")).toBeUndefined()
  })

  it("does not bump the version when there was nothing to revoke", () => {
    const cache = createMembershipCache()
    const version = cache.version()
    cache.invalidate("nobody")
    expect(cache.version()).toBe(version)
  })

  it("keeps other principals and workspaces when one is revoked", () => {
    const cache = createMembershipCache()
    cache.set({ principalId: "u1", workspaceId: "w1", role: "member" })
    cache.set({ principalId: "u1", workspaceId: "w2", role: "viewer" })
    cache.set({ principalId: "u2", workspaceId: "w1", role: "admin" })
    cache.invalidate("u1")
    expect(cache.get("u1", "w1")).toBeUndefined()
    expect(cache.get("u1", "w2")).toBeUndefined()
    expect(cache.get("u2", "w1")?.role).toBe("admin")
  })

  it("promotes and demotes in place", () => {
    const cache = createMembershipCache()
    cache.set({ principalId: "u1", workspaceId: "w1", role: "viewer" })
    cache.set({ principalId: "u1", workspaceId: "w1", role: "admin" })
    expect(cache.get("u1", "w1")?.role).toBe("admin")
    expect(cache.size()).toBe(1)
  })
})

describe("filterVisible", () => {
  const items = [
    { id: "public-doc" },
    { id: "private-doc", privateDocument: true },
    { id: "granted-doc", privateDocument: true, granted: true },
  ]
  const factsOf = (item: (typeof items)[number]) => ({
    ...(item.privateDocument === undefined ? {} : { privateDocument: item.privateDocument }),
    ...("granted" in item ? { granted: item.granted } : {}),
  })

  it("keeps every public row and drops private ones without a grant", () => {
    const visible = filterVisible({ role: "member", items, factsOf })
    expect(visible.map((item) => item.id)).toEqual(["public-doc", "granted-doc"])
  })

  it("gives owner every row", () => {
    const visible = filterVisible({ role: "owner", items, factsOf })
    expect(visible.map((item) => item.id)).toEqual(["public-doc", "private-doc", "granted-doc"])
  })
})
