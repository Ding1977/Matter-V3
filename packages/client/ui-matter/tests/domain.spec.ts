import { describe, expect, it } from "vitest"
import type { IssueDto } from "../src/client/contract/index.ts"
import {
  countIssues,
  groupIssues,
  markdownBlocks,
  priorityLabelKey,
  priorityTone,
  roleLabelKey,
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
