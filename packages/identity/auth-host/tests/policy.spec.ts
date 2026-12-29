import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { allowedEndpoints, createMatterPolicy, mappedEndpoints, actionOfEndpoint } from "../src/policy.ts"

/**
 * Endpoints declared by `@Remote` in one controller source.
 * @param name - controller directory under `packages/api`.
 * @returns endpoint names.
 */
function declaredEndpoints(name: string): readonly string[] {
  const file = join(import.meta.dirname, "..", "..", "..", "api", name, "src", "remote.ts")
  const source = readFileSync(file, "utf8")
  const namespace = /super\(ctx, "([^"]+)"\)/.exec(source)?.[1] ?? ""
  // `@Remote("name")` and the stream form `@Remote({ mode: "stream" })`, whose
  // method name is the endpoint.
  const named = [...source.matchAll(/@Remote\("([^"]+)"\)/g)].map((match) => `${namespace}/${match[1] ?? ""}`)
  const streams = [...source.matchAll(/@Remote\(\{\s*mode:\s*"stream"\s*\}\)\s*\n\s*(?:async\s+)?\*?([A-Za-z0-9_]+)/g)]
    .map((match) => `${namespace}/${match[1] ?? ""}`)
  return [...named, ...streams]
}

describe("Matter remote-access policy", () => {
  it("maps every declared Remote endpoint", () => {
    const declared = [
      ...declaredEndpoints("project-controller"),
      ...declaredEndpoints("issue-controller"),
      ...declaredEndpoints("document-controller"),
      ...declaredEndpoints("realtime-controller"),
      ...declaredEndpoints("references-controller"),
      ...declaredEndpoints("agent-channel-controller"),
      ...declaredEndpoints("identity-controller"),
      ...declaredEndpoints("team-controller"),
      ...declaredEndpoints("comment-controller"),
    ].sort()
    expect(declared.length).toBeGreaterThan(0)
    expect([...mappedEndpoints()].sort()).toEqual(declared)
  })

  it("gives owner and admin every endpoint", () => {
    expect(allowedEndpoints("owner")).toEqual([...mappedEndpoints()].sort())
    expect(allowedEndpoints("admin")).toEqual([...mappedEndpoints()].sort())
  })

  it("gives a member every read and write but not the delete family", () => {
    const member = allowedEndpoints("member")
    expect(member).toContain("matterProjects/update")
    expect(member).toContain("matterProjects/setMembers")
    expect(member).toContain("matterProjects/unarchive")
    expect(member).toContain("matterIssues/create")
    expect(member).toContain("matterChannels/create")
    expect(member).toContain("matterChannels/post")
    expect(member).toContain("matterChannels/ackMessages")
    expect(member).toContain("matterChannels/getCursor")
    expect(member).toContain("matterChannels/decideApproval")
    expect(member).toContain("matterChannels/dispatcherHealth")
    expect(member).toContain("matterChannels/linkIssue")
    expect(member).toContain("matterChannels/linkDocument")
    expect(member).toContain("matterChannels/promoteToIssue")
    expect(allowedEndpoints("viewer")).not.toContain("matterChannels/linkIssue")
    // Workspace member passes the endpoint role gate for manage actions; the
    // channel domain still requires the caller to be that channel's owner.
    expect(member).toContain("matterChannels/removeWebhook")
    expect(allowedEndpoints("viewer")).toContain("matterChannels/readMessages")
    expect(allowedEndpoints("viewer")).not.toContain("matterChannels/post")
    expect(allowedEndpoints("viewer")).not.toContain("matterChannels/decideApproval")
    expect(allowedEndpoints("viewer")).not.toContain("matterChannels/dispatcherHealth")
    expect(actionOfEndpoint("matterChannels/request")).toBe("channel.post")
    expect(actionOfEndpoint("matterChannels/updatePolicy")).toBe("channel.manage")
    expect(actionOfEndpoint("matterChannels/dispatcherHealth")).toBe("channel.manage")
    expect(actionOfEndpoint("matterChannels/linkIssue")).toBe("issue.write")
    expect(actionOfEndpoint("matterChannels/linkDocument")).toBe("document.write")
    expect(actionOfEndpoint("matterChannels/promoteToIssue")).toBe("issue.write")
    expect(member).toContain("matterComments/list")
    expect(member).toContain("matterComments/create")
    expect(actionOfEndpoint("matterComments/list")).toBe("resource.view")
    expect(actionOfEndpoint("matterComments/create")).toBe("comment.write")
    expect(member).toContain("matterDocuments/move")
    expect(member).not.toContain("matterIssues/trash")
    expect(member).not.toContain("matterIssues/restore")
    expect(member).not.toContain("matterDocuments/delete")
  })

  it("gives a viewer only the read endpoints", () => {
    expect(allowedEndpoints("viewer")).toEqual([
      "matterChannels/ackMessages",
      "matterChannels/cancel",
      "matterChannels/get",
      "matterChannels/getCursor",
      "matterChannels/getHandoff",
      "matterChannels/list",
      "matterChannels/listApprovals",
      "matterChannels/listWebhookAlerts",
      "matterChannels/listWebhookDeliveries",
      "matterChannels/listWebhooks",
      "matterChannels/readMessages",
      "matterComments/create",
      "matterComments/list",
      "matterDocuments/get",
      "matterDocuments/getActivity",
      "matterDocuments/getForEditor",
      "matterDocuments/list",
      "matterDocuments/listLinks",
      "matterDocuments/listRelations",
      "matterDocuments/tree",
      "matterEvents/follow",
      "matterIdentity/changeOwnPassword",
      "matterIdentity/createOwnToken",
      "matterIdentity/getMemberProfile",
      "matterIdentity/getWorkspace",
      "matterIdentity/linkOwnExternalIdentity",
      "matterIdentity/listAgentChannels",
      "matterIdentity/listMemberChannels",
      "matterIdentity/listMemberDirectory",
      "matterIdentity/listMembers",
      "matterIdentity/listOwnExternalIdentities",
      "matterIdentity/listOwnSessions",
      "matterIdentity/listOwnTokens",
      "matterIdentity/revokeOwnSession",
      "matterIdentity/revokeOwnSessions",
      "matterIdentity/revokeOwnToken",
      "matterIdentity/rotateOwnToken",
      "matterIdentity/unlinkOwnExternalIdentity",
      "matterIdentity/whoami",
      "matterIssues/get",
      "matterIssues/getActivity",
      "matterIssues/getForEditor",
      "matterIssues/getSessions",
      "matterIssues/list",
      "matterIssues/listBotStates",
      "matterIssues/listLabels",
      "matterIssues/listProperties",
      "matterProjects/get",
      "matterProjects/getMilestoneForEditor",
      "matterProjects/getUpdateForEditor",
      "matterProjects/list",
      "matterProjects/listActivity",
      "matterProjects/listLinks",
      "matterProjects/listMilestones",
      "matterProjects/listUpdates",
      "matterProjects/listViews",
      "matterReferences/documentReferences",
      "matterReferences/issueReferences",
      "matterTeams/get",
      "matterTeams/list",
    ])
  })

  it("returns no binding for a role with no allowed endpoint", () => {
    const policy = createMatterPolicy()
    const empty = policy.bindings({ kind: "matter-member", memberId: "USR-1", workspaceId: "WS-1", role: "viewer" })
    expect(empty).toHaveLength(1)
    expect(empty[0]?.role.actions).not.toContain("matterIssues/create")
  })

  it("narrows bindings and explanation by token scopes", () => {
    const policy = createMatterPolicy()
    const scoped = policy.bindings({
      kind: "matter-member", memberId: "USR-1", workspaceId: "WS-1", role: "member", scopes: ["resource.view"],
    })
    expect(scoped).toHaveLength(1)
    expect(scoped[0]?.role.actions).toContain("matterIssues/list")
    expect(scoped[0]?.role.actions).not.toContain("matterIssues/create")

    const full = policy.bindings({
      kind: "matter-member", memberId: "USR-1", workspaceId: "WS-1", role: "member", scopes: [],
    })
    expect(full[0]?.role.actions).toContain("matterIssues/create")

    const capabilityOnly = policy.bindings({
      kind: "matter-member", memberId: "USR-1", workspaceId: "WS-1", role: "member", scopes: ["channel.work"],
    })
    expect(capabilityOnly).toEqual([])

    const reason = policy.explain({
      principal: {
        kind: "matter-member", memberId: "USR-1", workspaceId: "WS-1", role: "member", scopes: ["resource.view"],
      },
      action: "matterIssues/create",
    })
    expect(reason).toContain("token scope does not grant issue.write")
  })

  it("names the role and the refusing endpoint in explain", () => {
    const policy = createMatterPolicy()
    const reason = policy.explain({
      principal: { kind: "matter-member", memberId: "USR-1", workspaceId: "WS-1", role: "viewer" },
      action: "matterIssues/create",
    })
    expect(reason).toContain("role viewer")
    expect(reason).toContain("matterIssues/create")
  })

  it("lets non-empty PAT scopes narrow every business action by role and scope intersection", () => {
    const policy = createMatterPolicy()
    const member = { kind: "matter-member", memberId: "USR-2", workspaceId: "WS-1", role: "member" } as const
    const actionsOf = (principal: Parameters<typeof policy.bindings>[0]): readonly string[] => policy.bindings(principal)[0]?.role.actions ?? []
    const readOnly = actionsOf({ ...member, scopes: ["channel.read"] })
    expect([...readOnly].sort()).toEqual([
      "matterChannels/ackMessages", "matterChannels/cancel", "matterChannels/get", "matterChannels/getCursor", "matterChannels/getHandoff",
      "matterChannels/list", "matterChannels/listApprovals", "matterChannels/listWebhookAlerts", "matterChannels/listWebhookDeliveries",
      "matterChannels/listWebhooks", "matterChannels/readMessages",
      "matterIdentity/listAgentChannels", "matterIdentity/listMemberChannels",
    ])
    expect(readOnly).not.toContain("matterIssues/list")
    expect(readOnly).not.toContain("matterChannels/linkIssue")
    const postOnly = [...actionsOf({ ...member, scopes: ["channel.post"] })].sort()
    expect(postOnly).toEqual(["matterChannels/post", "matterChannels/request", "matterChannels/retry"])
    const manageOnly = actionsOf({ ...member, scopes: ["channel.manage"] })
    expect(manageOnly).toContain("matterChannels/decideApproval")
    expect(manageOnly).toContain("matterChannels/updatePolicy")
    expect(manageOnly).not.toContain("matterChannels/post")
    expect(manageOnly).not.toContain("matterChannels/list")
    // A channel.work Worker token is a capability scope, not a business action; it yields no endpoints.
    expect(actionsOf({ ...member, scopes: ["channel.work"] })).toEqual([])
    expect(actionsOf({ ...member, scopes: ["role"] })).toEqual([])
    const issueWriter = actionsOf({ ...member, scopes: ["issue.write"] })
    expect(issueWriter).toEqual(allowedEndpoints("member", ["issue.write"]))
    expect(issueWriter).toContain("matterChannels/linkIssue")
    expect(issueWriter).toContain("matterChannels/promoteToIssue")
    expect(issueWriter).toContain("matterIssues/create")
    expect(issueWriter).not.toContain("matterIssues/list")
    expect(issueWriter).not.toContain("matterChannels/post")
    // Scopes narrow an owner PAT as well; browser sessions omit scopes and keep the whole role grant.
    expect(actionsOf({ ...member, role: "owner", scopes: ["channel.work"] })).toEqual([])
    const ownerChannels = allowedEndpoints("owner").filter(endpoint => endpoint.startsWith("matterChannels/")).sort()
    expect(actionsOf({ ...member, role: "owner" }).filter(endpoint => endpoint.startsWith("matterChannels/")).sort()).toEqual(ownerChannels)
    expect(actionsOf({ ...member, role: "owner", scopes: [] }).filter(endpoint => endpoint.startsWith("matterChannels/")).sort()).toEqual(ownerChannels)
    // Role and scope intersect: a viewer never gains manage actions from a manage scope, and a
    // manage-only scope does not silently imply channel.read.
    expect(actionsOf({ ...member, role: "viewer", scopes: ["channel.manage"] })).toEqual([])
    expect([...actionsOf({ ...member, role: "viewer", scopes: ["channel.manage", "channel.read"] })].sort()).toEqual(
      allowedEndpoints("viewer").filter(endpoint => endpoint.startsWith("matterChannels/")
        || endpoint === "matterIdentity/listAgentChannels" || endpoint === "matterIdentity/listMemberChannels").sort(),
    )
  })

  it("leaves an unknown endpoint unmapped", () => {
    expect(actionOfEndpoint("matterIssues/archiveAll")).toBeUndefined()
  })
})
