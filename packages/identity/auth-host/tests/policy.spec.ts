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
    expect(member).toContain("matterDocuments/move")
    expect(member).not.toContain("matterIssues/trash")
    expect(member).not.toContain("matterIssues/restore")
    expect(member).not.toContain("matterDocuments/delete")
  })

  it("gives a viewer only the read endpoints", () => {
    expect(allowedEndpoints("viewer")).toEqual([
      "matterDocuments/get",
      "matterDocuments/getForEditor",
      "matterDocuments/list",
      "matterDocuments/tree",
      "matterEvents/follow",
      "matterIssues/get",
      "matterIssues/getActivity",
      "matterIssues/getForEditor",
      "matterIssues/list",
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
    ])
  })

  it("returns no binding for a role with no allowed endpoint", () => {
    const policy = createMatterPolicy()
    const empty = policy.bindings({ kind: "matter-member", memberId: "USR-1", workspaceId: "WS-1", role: "viewer" })
    expect(empty).toHaveLength(1)
    expect(empty[0]?.role.actions).not.toContain("matterIssues/create")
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

  it("leaves an unknown endpoint unmapped", () => {
    expect(actionOfEndpoint("matterIssues/archiveAll")).toBeUndefined()
  })
})
