import { describe, expect, it } from "vitest"
import { actionOfEndpoint, allowedEndpoints, decideRequest, resourceAllows, scopeAllows } from "../src/index.ts"

describe("scopeAllows", () => {
  it("treats absent or empty scopes as the full role", () => {
    expect(scopeAllows(undefined, "issue.write")).toBe(true)
    expect(scopeAllows([], "issue.write")).toBe(true)
  })

  it("requires a non-empty scope list to include the action", () => {
    expect(scopeAllows(["resource.view"], "resource.view")).toBe(true)
    expect(scopeAllows(["resource.view"], "issue.write")).toBe(false)
    expect(scopeAllows(["channel.work"], "resource.view")).toBe(false)
  })
})

describe("decideRequest", () => {
  it("checks the role matrix before token scopes", () => {
    const denied = decideRequest({ role: "viewer", scopes: ["issue.write"], action: "issue.write" })
    expect(denied).toEqual({ allowed: false, reason: "deny" })
  })

  it("lets an empty scope list keep the whole role", () => {
    expect(decideRequest({ role: "member", scopes: [], action: "issue.write" }).allowed).toBe(true)
    expect(decideRequest({ role: "member", action: "issue.write" }).allowed).toBe(true)
  })

  it("narrows allowed actions to the token scope list", () => {
    expect(decideRequest({ role: "member", scopes: ["resource.view"], action: "resource.view" }).allowed).toBe(true)
    expect(decideRequest({ role: "member", scopes: ["resource.view"], action: "issue.write" }))
      .toEqual({ allowed: false, reason: "scope" })
  })

  it("keeps capability scopes out of business actions", () => {
    expect(decideRequest({ role: "member", scopes: ["channel.work"], action: "resource.view" }).reason).toBe("scope")
    expect(decideRequest({ role: "member", scopes: ["channel.work"], action: "channel.read" }).reason).toBe("scope")
  })

  it("applies resource member roles after role and scope", () => {
    const owner = { kind: "channel", role: "owner" } as const
    const worker = { kind: "channel", role: "worker" } as const
    const observer = { kind: "channel", role: "observer" } as const
    const outsider = { kind: "channel", role: null } as const

    expect(decideRequest({ role: "member", action: "channel.read", resource: outsider }))
      .toEqual({ allowed: false, reason: "resource-role" })
    expect(decideRequest({ role: "member", action: "channel.post", resource: observer }).allowed).toBe(false)
    expect(decideRequest({ role: "member", action: "channel.post", resource: worker }).allowed).toBe(true)
    expect(decideRequest({ role: "member", action: "channel.manage", resource: worker }).allowed).toBe(false)
    expect(decideRequest({ role: "member", action: "channel.manage", resource: owner }).allowed).toBe(true)
    expect(decideRequest({ role: "viewer", scopes: ["channel.post"], action: "channel.post", resource: owner }).reason)
      .toBe("deny")
  })

  it("does not let a resource role widen a channel create decision", () => {
    expect(decideRequest({ role: "member", action: "channel.manage" }).allowed).toBe(true)
    expect(decideRequest({ role: "viewer", action: "channel.manage" }).allowed).toBe(false)
  })

  it("applies team resource member roles and owner/admin bypass", () => {
    const lead = { kind: "team", role: "lead" } as const
    const member = { kind: "team", role: "member" } as const
    const outsider = { kind: "team", role: null } as const
    expect(decideRequest({ role: "member", action: "team.manageOwn", resource: lead }).allowed).toBe(true)
    expect(decideRequest({ role: "member", action: "team.manageOwn", resource: member }).allowed).toBe(false)
    expect(decideRequest({ role: "member", action: "team.manageOwn", resource: outsider }).reason).toBe("resource-role")
    expect(decideRequest({ role: "admin", action: "team.manageOwn", resource: outsider }).allowed).toBe(true)
    expect(decideRequest({ role: "viewer", action: "team.manageOwn", resource: lead }).reason).toBe("deny")
    expect(decideRequest({ role: "owner", action: "team.archive", resource: outsider }).allowed).toBe(true)
    expect(decideRequest({ role: "member", action: "team.archive", resource: lead }).reason).toBe("deny")
    expect(decideRequest({ role: "member", action: "team.create" }).allowed).toBe(false)
    expect(decideRequest({ role: "admin", action: "team.create" }).allowed).toBe(true)
    expect(decideRequest({ role: "member", action: "issue.write", resource: outsider }).allowed).toBe(true)
  })

  it("compares surrogate channels against team resources without widening", () => {
    const teamMember = { kind: "team", role: "member" } as const
    expect(decideRequest({ role: "member", action: "channel.post", resource: teamMember }))
      .toEqual({ allowed: false, reason: "resource-role" })
  })

  it("leaves non-channel actions untouched by channel membership", () => {
    const outsider = { kind: "channel", role: null } as const
    expect(decideRequest({ role: "member", action: "issue.write", resource: outsider }).allowed).toBe(true)
    expect(resourceAllows(outsider, "issue.write")).toBe(true)
  })
})

describe("allowedEndpoints with scopes", () => {
  it("returns the whole role's endpoints when scopes are empty", () => {
    expect(allowedEndpoints("member", [])).toEqual(allowedEndpoints("member"))
  })

  it("only returns endpoints whose action is in the token scope list", () => {
    const readOnly = allowedEndpoints("member", ["resource.view"])
    expect(readOnly).toContain("matterIssues/list")
    expect(readOnly).toContain("matterDocuments/tree")
    expect(readOnly).not.toContain("matterIssues/create")
    const writers = allowedEndpoints("member", ["issue.write"])
    expect(writers).toContain("matterIssues/create")
    expect(writers).toContain("matterIssues/update")
    expect(writers.every((endpoint) => actionOfEndpoint(endpoint) === "issue.write")).toBe(true)
  })

  it("returns no endpoints for an unknown or capability-only scope", () => {
    expect(allowedEndpoints("member", ["channel.work"])).toEqual([])
    expect(allowedEndpoints("viewer", ["issue.write"])).toEqual([])
  })
})
