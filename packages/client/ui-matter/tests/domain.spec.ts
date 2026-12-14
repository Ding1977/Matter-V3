import { describe, expect, it } from "vitest"
import type { IssueDto } from "../src/client/contract/index.ts"
import {
  countIssues,
  EMPTY_ISSUE_FILTERS,
  groupIssues,
  hasActiveIssueFilters,
  markdownBlocks,
  priorityLabelKey,
  priorityTone,
  roleLabelKey,
  selectIssues,
  statusLabelKey,
  typeLabelKey,
} from "../src/client/domain/index.ts"

/** One minimal work item for the grouping tests. */
function issue(id: string, status: string, extra: Partial<IssueDto> = {}): IssueDto {
  return {
    id,
    workspaceId: "default",
    title: id,
    status,
    issueType: "task",
    areas: [],
    labels: [],
    rev: 1,
    contentRev: 1,
    createdAt: 1,
    updatedAt: 1,
    ...extra,
  }
}

describe("groupIssues", () => {
  it("orders groups by the shared vocabulary, not by input order", () => {
    const groups = groupIssues([
      issue("ISS-9", "done"),
      issue("ISS-1", "in_progress"),
      issue("ISS-3", "todo"),
      issue("ISS-2", "in_progress"),
    ])
    expect(groups.map((group) => group.status)).toEqual(["todo", "in_progress", "done"])
    expect(groups[1]?.issues.map((entry) => entry.id)).toEqual(["ISS-1", "ISS-2"])
  })

  it("leaves out groups with no work items and skips trashed ones", () => {
    const groups = groupIssues([issue("ISS-1", "todo"), issue("ISS-2", "todo", { deletedAt: 5 })])
    expect(groups).toEqual([{ status: "todo", issues: [issue("ISS-1", "todo")] }])
  })

  it("keeps statuses the vocabulary does not know, after the known ones", () => {
    const groups = groupIssues([issue("ISS-1", "zeta"), issue("ISS-2", "todo"), issue("ISS-3", "alpha")])
    expect(groups.map((group) => group.status)).toEqual(["todo", "alpha", "zeta"])
  })

  it("answers an empty list for no work items", () => {
    expect(groupIssues([])).toEqual([])
  })
})

describe("countIssues", () => {
  it("counts only visible work items", () => {
    expect(countIssues([issue("ISS-1", "todo"), issue("ISS-2", "done", { deletedAt: 1 }), issue("ISS-3", "todo")])).toBe(2)
  })
})

describe("selectIssues", () => {
  const rows = [
    issue("ISS-1", "todo", { title: "登录流程", priority: "p2", issueType: "feature", projectId: "PRJ-1", updatedAt: 10 }),
    issue("ISS-2", "done", { title: "登录修复", priority: "p0", issueType: "bug", projectId: "PRJ-2", updatedAt: 30, dueDate: "2026-12-20" }),
    issue("ISS-3", "todo", { title: "看板移动", priority: "p1", issueType: "task", projectId: "PRJ-1", updatedAt: 20, dueDate: "2026-12-18" }),
  ]

  it("matches the readable id or title and composes every filter", () => {
    expect(selectIssues(rows, { ...EMPTY_ISSUE_FILTERS, query: " 登录 " }).map((row) => row.id)).toEqual(["ISS-1", "ISS-2"])
    expect(selectIssues(rows, { ...EMPTY_ISSUE_FILTERS, query: "iss-3" }).map((row) => row.id)).toEqual(["ISS-3"])
    expect(selectIssues(rows, {
      ...EMPTY_ISSUE_FILTERS,
      status: "todo",
      priority: "p1",
      issueType: "task",
      projectId: "PRJ-1",
    }).map((row) => row.id)).toEqual(["ISS-3"])
  })

  it("sorts without changing the Host order for the default state", () => {
    const original = rows.map((row) => row.id)
    expect(selectIssues(rows, { ...EMPTY_ISSUE_FILTERS, sort: "priority" }).map((row) => row.id))
      .toEqual(["ISS-2", "ISS-3", "ISS-1"])
    expect(selectIssues(rows, { ...EMPTY_ISSUE_FILTERS, sort: "updated" }).map((row) => row.id))
      .toEqual(["ISS-2", "ISS-3", "ISS-1"])
    expect(selectIssues(rows, { ...EMPTY_ISSUE_FILTERS, sort: "due" }).map((row) => row.id))
      .toEqual(["ISS-3", "ISS-2", "ISS-1"])
    expect(rows.map((row) => row.id)).toEqual(original)
  })

  it("reports whether any filter is active", () => {
    expect(hasActiveIssueFilters(EMPTY_ISSUE_FILTERS)).toBe(false)
    expect(hasActiveIssueFilters({ ...EMPTY_ISSUE_FILTERS, query: "  " })).toBe(false)
    expect(hasActiveIssueFilters({ ...EMPTY_ISSUE_FILTERS, query: "x" })).toBe(true)
    expect(hasActiveIssueFilters({ ...EMPTY_ISSUE_FILTERS, sort: "due" })).toBe(true)
  })
})

describe("vocabulary keys and tones", () => {
  it("maps status, priority, type and role values to dictionary keys", () => {
    expect(statusLabelKey("in_progress")).toBe("status_in_progress")
    expect(priorityLabelKey("p1")).toBe("priority_p1")
    expect(priorityLabelKey()).toBe("priority_none")
    expect(typeLabelKey("feature")).toBe("type_feature")
    expect(roleLabelKey("deliverable")).toBe("role_deliverable")
    expect(roleLabelKey("upgrade-guide")).toBe("role_upgrade_guide")
  })

  it("groups priorities into three chip tones", () => {
    expect(priorityTone("p0")).toBe("high")
    expect(priorityTone("p1")).toBe("high")
    expect(priorityTone("p2")).toBe("medium")
    expect(priorityTone("p3")).toBe("low")
    expect(priorityTone("none")).toBe("none")
    expect(priorityTone()).toBe("none")
    expect(priorityTone("unexpected")).toBe("none")
  })
})

describe("markdownBlocks", () => {
  it("splits headings, paragraphs, lists and fenced code", () => {
    const blocks = markdownBlocks([
      "## 目标",
      "",
      "第一段有 **emphasis** 和 `code`。",
      "",
      "- 一",
      "- 二",
      "",
      "1. 甲",
      "2. 乙",
      "",
      "```",
      "line one",
      "line two",
      "```",
    ].join("\n"))
    expect(blocks).toEqual([
      { kind: "heading", level: 2, text: "目标" },
      { kind: "paragraph", text: "第一段有 emphasis 和 code。" },
      { kind: "list", ordered: false, items: ["一", "二"] },
      { kind: "list", ordered: true, items: ["甲", "乙"] },
      { kind: "code", text: "line one\nline two" },
    ])
  })

  it("joins wrapped paragraph lines and handles CRLF", () => {
    const blocks = markdownBlocks("alpha\r\nbeta\r\n\r\ngamma")
    expect(blocks).toEqual([
      { kind: "paragraph", text: "alpha beta" },
      { kind: "paragraph", text: "gamma" },
    ])
  })

  it("answers no blocks for blank markdown", () => {
    expect(markdownBlocks("  \n\n ")).toEqual([])
  })
})
