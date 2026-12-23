import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import {
  DOCUMENT_LINK_ROLES,
  DOCUMENT_NODE_KINDS,
  DOCUMENT_SOURCES,
  DOCUMENT_VISIBILITIES,
  DOCUMENT_STATUSES,
  ENTITY_RELATION_ORIGINS,
  DEFAULT_ENTITY_RELATION_TYPE,
  ISSUE_PRIORITIES,
  ISSUE_PROPERTY_KEYS,
  ISSUE_GITHUB_FIELD_ALIGNMENT,
  ISSUE_STATUSES,
  ISSUE_TYPES,
  MAX_DOCUMENT_DEPTH,
  PROJECT_DATE_RESOLUTIONS,
  PROJECT_HEALTHS,
  PROJECT_STATUSES,
  REFERENCE_STATES,
  REPO_DOCUMENT_LIFECYCLES,
  VIEW_TYPES,
  VOCABULARIES,
  AUTHORIZATION_ACTIONS,
  CHANNEL_PARTICIPANT_ROLES,
  TOKEN_CAPABILITY_SCOPES,
  TOKEN_SCOPES,
  TEAM_ROLES,
  TEAM_VISIBILITIES,
  isTokenScope,
  canonicalPriorityToDsh,
  githubIssueLabelsOf,
  githubIssueStateOf,
  githubIssueTypeOf,
  issueStatusFromGithub,
  issueTypeFromGithub,
  normalizeIssuePriority,
  splitGithubIssueLabels,
} from "../src/index.ts"

const SOURCE = readFileSync(join(import.meta.dirname, "..", "src", "index.ts"), "utf8")
const CODE = SOURCE.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "")

describe("@matter/vocab", () => {
  it("keeps the source free of every import form", () => {
    expect(CODE).not.toMatch(/^\s*import\b/m)
    expect(CODE).not.toMatch(/\brequire\s*\(/)
    expect(CODE).not.toMatch(/\bimport\s*\(/)
    expect(CODE).not.toMatch(/^\s*export\b[^\n]*\bfrom\b/m)
  })

  it("lists every vocabulary with unique, non-empty literal values", () => {
    for (const [name, values] of Object.entries(VOCABULARIES)) {
      expect(values.length, name).toBeGreaterThan(0)
      for (const value of values) {
        expect(typeof value, name).toBe("string")
        expect(value.trim(), name).not.toBe("")
      }
      expect(new Set(values).size, name).toBe(values.length)
    }
  })

  it("pins the status set the product and GitHub mirror must agree on", () => {
    expect([...ISSUE_STATUSES]).toEqual([
      "backlog",
      "todo",
      "in_progress",
      "in_review",
      "done",
      "canceled",
      "duplicate",
    ])
    expect([...ISSUE_TYPES]).toEqual(["feature", "bug", "task"])
    expect([...ISSUE_PRIORITIES]).toEqual(["p0", "p1", "p2", "p3", "none"])
    expect([...PROJECT_STATUSES]).toEqual(["planned", "active", "paused", "completed", "canceled"])
    expect([...PROJECT_DATE_RESOLUTIONS]).toEqual(["year", "half_year", "quarter", "month", "day"])
    expect([...PROJECT_HEALTHS]).toEqual(["on-track", "at-risk", "off-track"])
    expect([...VIEW_TYPES]).toEqual(["list", "board", "timeline"])
  })

  it("includes channel actions and token capability scopes", () => {
    expect([...CHANNEL_PARTICIPANT_ROLES]).toEqual(["owner", "worker", "observer"])
    expect([...TEAM_ROLES]).toEqual(["lead", "member"])
    expect([...TEAM_VISIBILITIES]).toEqual(["workspace", "private"])
    expect([...AUTHORIZATION_ACTIONS]).toEqual([
      "workspace.settings",
      "member.invite",
      "member.remove",
      "member.setRole",
      "member.setStatus",
      "project.create",
      "project.write",
      "project.archive",
      "issue.write",
      "document.write",
      "entity.deleteOwn",
      "entity.deleteAny",
      "comment.write",
      "resource.view",
      "document.viewPrivate",
      "channel.read",
      "channel.post",
      "channel.manage",
      "team.create",
      "team.manageOwn",
      "team.manageAny",
      "team.archive",
      "token.manageOwn",
      "token.manageAny",
      "identity.manageOwn",
      "identity.manageAny",
    ])
    expect([...TOKEN_CAPABILITY_SCOPES]).toEqual(["channel.work"])
    expect([...TOKEN_SCOPES]).toEqual([...AUTHORIZATION_ACTIONS, ...TOKEN_CAPABILITY_SCOPES])
    expect(isTokenScope("channel.read")).toBe(true)
    expect(isTokenScope("channel.work")).toBe(true)
    expect(isTokenScope("channel.archiveAll")).toBe(false)
    expect(isTokenScope(7)).toBe(false)
  })

  it("pins the document vocabularies including all ten link roles", () => {
    expect([...DOCUMENT_SOURCES]).toEqual(["matter", "repo"])
    expect([...DOCUMENT_NODE_KINDS]).toEqual(["folder", "doc"])
    expect([...DOCUMENT_VISIBILITIES]).toEqual(["workspace", "private"])
    expect([...DOCUMENT_STATUSES]).toEqual(["proposed", "implemented", "rejected", "archived"])
    expect([...ENTITY_RELATION_ORIGINS]).toEqual(["manual", "legacy_parent", "sync"])
    expect(DEFAULT_ENTITY_RELATION_TYPE).toBe("related")
    expect([...REPO_DOCUMENT_LIFECYCLES]).toEqual(["proposed", "implemented", "rejected", "archived"])
    expect([...DOCUMENT_LINK_ROLES]).toEqual([
      "proposal",
      "decision",
      "spec",
      "plan",
      "report",
      "reference",
      "deliverable",
      "review",
      "postmortem",
      "upgrade-guide",
    ])
    expect(MAX_DOCUMENT_DEPTH).toBe(8)
  })

  it("pins the five content-reference states shared by host and clients", () => {
    expect([...REFERENCE_STATES]).toEqual([
      "ok",
      "target-deleted",
      "anchor-invalid",
      "unavailable",
      "source-unavailable",
    ])
    expect(VOCABULARIES.REFERENCE_STATES).toBe(REFERENCE_STATES)
  })

  it("keeps deliverable among the link roles so the close gate can find it", () => {
    expect(DOCUMENT_LINK_ROLES).toContain("deliverable")
  })

  it("normalizes DSH and GitHub priority spellings to the canonical vocabulary", () => {
    expect(normalizeIssuePriority("P0")).toBe("p0")
    expect(normalizeIssuePriority("p3")).toBe("p3")
    expect(normalizeIssuePriority(" none ")).toBe("none")
    expect(normalizeIssuePriority("urgent")).toBeUndefined()
    expect(canonicalPriorityToDsh("p1")).toBe("P1")
    expect(canonicalPriorityToDsh("none")).toBeUndefined()
  })

  it("maps GitHub issue type and state pairs to the canonical issue fields", () => {
    expect(githubIssueTypeOf("bug")).toBe("Bug")
    expect(githubIssueTypeOf("epic")).toBeUndefined()
    expect(issueTypeFromGithub("Feature")).toBe("feature")
    expect(issueTypeFromGithub("Task")).toBe("task")
    expect(githubIssueStateOf("todo")).toEqual({ state: "open" })
    expect(githubIssueStateOf("done")).toEqual({ state: "closed", stateReason: "completed" })
    expect(githubIssueStateOf("canceled")).toEqual({ state: "closed", stateReason: "not_planned" })
    expect(githubIssueStateOf("duplicate")).toEqual({ state: "closed", stateReason: "duplicate" })
    expect(issueStatusFromGithub("open")).toBe("todo")
    expect(issueStatusFromGithub("closed", "completed")).toBe("done")
    expect(issueStatusFromGithub("closed", "not_planned")).toBe("canceled")
    expect(issueStatusFromGithub("closed", "duplicate")).toBe("duplicate")
    expect(issueStatusFromGithub("closed", "unknown")).toBeUndefined()
  })

  it("decides GitHub ownership for every canonical issue property key", () => {
    expect(Object.keys(ISSUE_GITHUB_FIELD_ALIGNMENT).sort()).toEqual([...ISSUE_PROPERTY_KEYS].sort())
    expect(ISSUE_GITHUB_FIELD_ALIGNMENT.issueType).toBe("projected-label")
    expect(ISSUE_GITHUB_FIELD_ALIGNMENT.priority).toBe("projected-label")
    expect(ISSUE_GITHUB_FIELD_ALIGNMENT.areas).toBe("projected-label")
    expect(ISSUE_GITHUB_FIELD_ALIGNMENT.kind).toBe("matter-only")
    expect(ISSUE_GITHUB_FIELD_ALIGNMENT.milestone).toBe("deferred")
    expect(ISSUE_GITHUB_FIELD_ALIGNMENT.milestoneId).toBe("matter-only")
    expect(ISSUE_GITHUB_FIELD_ALIGNMENT.startDate).toBe("matter-only")
    expect(ISSUE_GITHUB_FIELD_ALIGNMENT.dueDate).toBe("matter-only")
    expect(ISSUE_GITHUB_FIELD_ALIGNMENT.parentId).toBe("deferred")
    expect(ISSUE_GITHUB_FIELD_ALIGNMENT.projectId).toBe("matter-only")
    expect(ISSUE_GITHUB_FIELD_ALIGNMENT.assignees).toBe("projected-dual")
  })

  it("round-trips issue type, area, priority and plain labels through GitHub labels", () => {
    const labels = githubIssueLabelsOf({
      issueType: "feature", areas: ["pm", "client"], priority: "P1", labels: ["docs", "docs"],
    })
    expect(labels).toEqual(["enhancement", "area/pm", "area/client", "priority/p1", "docs"])
    expect(splitGithubIssueLabels(labels)).toEqual({
      issueType: "feature",
      areas: ["pm", "client"],
      priority: "p1",
      labels: ["docs"],
    })
    expect(splitGithubIssueLabels(["bug", "kind/a", "kind/b", "area/x", "priority/p2", "priority/p3", "p3", "custom"])).toEqual({
      issueType: "bug",
      kind: "a",
      areas: ["x"],
      priority: "p2",
      labels: ["kind/b", "priority/p3", "p3", "custom"],
    })
  })
})
