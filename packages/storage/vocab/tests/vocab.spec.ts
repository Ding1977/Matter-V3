import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import {
  DOCUMENT_LINK_ROLES,
  DOCUMENT_NODE_KINDS,
  DOCUMENT_SOURCES,
  DOCUMENT_VISIBILITIES,
  ISSUE_ACTIONS,
  ISSUE_INITIAL_STATUSES,
  ISSUE_PRIORITIES,
  ISSUE_PROPERTY_KEYS,
  ISSUE_STATUS_ACTIONS,
  ISSUE_STATUS_TRANSITIONS,
  ISSUE_GITHUB_FIELD_ALIGNMENT,
  ISSUE_STATUSES,
  ISSUE_TYPES,
  MAX_DOCUMENT_DEPTH,
  PROJECT_HEALTHS,
  PROJECT_STATUSES,
  REFERENCE_STATES,
  REPO_DOCUMENT_LIFECYCLES,
  VOCABULARIES,
  canonicalPriorityToDsh,
  githubIssueLabelsOf,
  githubIssueStateOf,
  githubIssueTypeOf,
  issueStatusFromGithub,
  issueStatusOf,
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
    expect([...PROJECT_STATUSES]).toEqual(["planned", "active", "paused", "completed", "archived"])
    expect([...PROJECT_HEALTHS]).toEqual(["on-track", "at-risk", "off-track"])
  })

  it("pins canonical workflow action identifiers and status availability", () => {
    expect([...ISSUE_ACTIONS]).toEqual([
      "proposal", "clarification", "design", "planning", "execution", "review", "delivery",
    ])
    expect([...ISSUE_INITIAL_STATUSES]).toEqual(["backlog", "todo"])
    for (const status of ISSUE_STATUSES) {
      expect(Array.isArray(ISSUE_STATUS_TRANSITIONS[status]), status).toBe(true)
      expect(Array.isArray(ISSUE_STATUS_ACTIONS[status]), status).toBe(true)
      for (const target of ISSUE_STATUS_TRANSITIONS[status]) expect(ISSUE_STATUSES).toContain(target)
      for (const action of ISSUE_STATUS_ACTIONS[status]) expect(ISSUE_ACTIONS).toContain(action)
    }
    expect(ISSUE_STATUS_TRANSITIONS.done).toEqual(["backlog"])
    expect(ISSUE_STATUS_TRANSITIONS.canceled).toEqual(["backlog"])
    expect(ISSUE_STATUS_TRANSITIONS.duplicate).toEqual(["backlog"])
    expect(ISSUE_STATUS_ACTIONS.done).toEqual([])
    expect(ISSUE_STATUS_ACTIONS.canceled).toEqual([])
    expect(ISSUE_STATUS_ACTIONS.duplicate).toEqual([])
    for (const action of ISSUE_ACTIONS) {
      expect(ISSUE_STATUSES.some(status => ISSUE_STATUS_ACTIONS[status].includes(action)), action).toBe(true)
    }
    expect(ISSUE_STATUS_ACTIONS.in_progress).toContain("execution")
    expect(ISSUE_STATUS_ACTIONS.in_review).toEqual(expect.arrayContaining(["review", "delivery"]))
    expect(ISSUE_STATUS_ACTIONS.backlog).not.toContain("execution")
    expect(VOCABULARIES.ISSUE_ACTIONS).toBe(ISSUE_ACTIONS)
  })

  it("narrows unknown stored status values without guessing", () => {
    expect(issueStatusOf("in_progress")).toBe("in_progress")
    expect(issueStatusOf("blocked")).toBeUndefined()
    expect(issueStatusOf(undefined)).toBeUndefined()
  })

  it("pins the document vocabularies including all ten link roles", () => {
    expect([...DOCUMENT_SOURCES]).toEqual(["matter", "repo"])
    expect([...DOCUMENT_NODE_KINDS]).toEqual(["folder", "doc"])
    expect([...DOCUMENT_VISIBILITIES]).toEqual(["inherit", "workspace", "private"])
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
