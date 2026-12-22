import { describe, expect, it } from "vitest"
import type { IssueDto } from "../src/client/contract/index.ts"
import {
  applyCompletedPolicy,
  applyIssueView,
  countIssues,
  DETAIL_WIDTH_MAX,
  DETAIL_WIDTH_MIN,
  detailWidthGeometry,
  detailWidthTierFromPixels,
  normalizeDetailWidthTier,
  DETAIL_WIDTH_TIER_PIXELS,
  DETAIL_WIDTH_TIERS,
  filterIssues,
  groupIssues,
  groupIssuesBy,
  labelTone,
  markdownBlocks,
  priorityLabelKey,
  priorityTone,
  roleLabelKey,
  searchIssues,
  sortIssues,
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
    expect(groups.map((group) => group.key)).toEqual(["todo", "in_progress", "done"])
    expect(groups[1]?.issues.map((entry) => entry.id)).toEqual(["ISS-1", "ISS-2"])
  })

  it("leaves out groups with no work items and skips trashed ones", () => {
    const groups = groupIssues([issue("ISS-1", "todo"), issue("ISS-2", "todo", { deletedAt: 5 })])
    expect(groups).toEqual([{ key: "todo", issues: [issue("ISS-1", "todo")] }])
  })

  it("keeps statuses the vocabulary does not know, after the known ones", () => {
    const groups = groupIssues([issue("ISS-1", "zeta"), issue("ISS-2", "todo"), issue("ISS-3", "alpha")])
    expect(groups.map((group) => group.key)).toEqual(["todo", "alpha", "zeta"])
  })

  it("answers an empty list for no work items", () => {
    expect(groupIssues([])).toEqual([])
  })
})

describe("groupIssuesBy", () => {
  it("groups by priority and type in vocabulary order", () => {
    const items = [
      issue("A", "todo", { priority: "p2", issueType: "bug" }),
      issue("B", "todo", { priority: "p0", issueType: "feature" }),
      issue("C", "todo", { issueType: "task" }),
    ]
    expect(groupIssuesBy(items, "priority").map((group) => group.key)).toEqual(["p0", "p2", "none"])
    expect(groupIssuesBy(items, "type").map((group) => group.key)).toEqual(["feature", "bug", "task"])
    expect(groupIssuesBy(items, "none")).toEqual([{ key: "", issues: items }])
  })

  it("includes empty vocabulary groups only when requested", () => {
    expect(groupIssuesBy([issue("A", "todo")], "status").map((group) => group.key)).toEqual(["todo"])
    const all = groupIssuesBy([issue("A", "todo")], "status", true)
    expect(all.map((group) => group.key)).toEqual(["backlog", "todo", "in_progress", "in_review", "done", "canceled", "duplicate"])
    expect(all[0]!.issues).toEqual([])
  })
})

describe("filterIssues", () => {
  const items = [
    issue("ISS-1", "todo", { priority: "p0", issueType: "bug", title: "Fix login", labels: ["Auth"] }),
    issue("ISS-2", "done", { priority: "p2", issueType: "feature", title: "列表样式", labels: ["界面"] }),
  ]

  it("evaluates select, label and text conditions with and/or logic", () => {
    expect(filterIssues(items, { logic: "and", conditions: [{ field: "status", op: "is", value: "todo" }] }).map((entry) => entry.id)).toEqual(["ISS-1"])
    expect(filterIssues(items, { logic: "and", conditions: [{ field: "priority", op: "is_not", value: "p0" }] }).map((entry) => entry.id)).toEqual(["ISS-2"])
    expect(filterIssues(items, { logic: "and", conditions: [{ field: "labels", op: "contains", value: "auth" }] }).map((entry) => entry.id)).toEqual(["ISS-1"])
    expect(filterIssues(items, { logic: "and", conditions: [{ field: "title", op: "contains", value: "LOGIN" }] }).map((entry) => entry.id)).toEqual(["ISS-1"])
    expect(filterIssues(items, { logic: "and", conditions: [{ field: "labels", op: "is_empty" }] })).toEqual([])
    expect(filterIssues(items, {
      logic: "or",
      conditions: [{ field: "status", op: "is", value: "done" }, { field: "priority", op: "is", value: "p0" }],
    }).map((entry) => entry.id)).toEqual(["ISS-1", "ISS-2"])
    expect(filterIssues(items, { logic: "and", conditions: [] })).toEqual(items)
  })
})

describe("sortIssues and completed policy", () => {
  const items = [
    issue("A", "todo", { priority: "p2", createdAt: 30, updatedAt: 10, title: "bravo" }),
    issue("B", "done", { priority: "p0", createdAt: 10, updatedAt: 30, title: "alpha", dueDate: "2026-12-20" }),
    issue("C", "todo", { priority: "none", createdAt: 20, updatedAt: 20, title: "charlie", dueDate: "2026-12-18" }),
  ]

  it("sorts by priority, updated, due and title with direction", () => {
    expect(sortIssues(items, "manual", "asc").map((entry) => entry.id)).toEqual(["A", "B", "C"])
    expect(sortIssues(items, "priority", "asc").map((entry) => entry.id)).toEqual(["B", "A", "C"])
    expect(sortIssues(items, "created", "desc").map((entry) => entry.id)).toEqual(["A", "C", "B"])
    expect(sortIssues(items, "updated", "desc").map((entry) => entry.id)).toEqual(["B", "C", "A"])
    expect(sortIssues(items, "due", "asc").map((entry) => entry.id)).toEqual(["C", "B", "A"])
    expect(sortIssues(items, "title", "asc").map((entry) => entry.id)).toEqual(["B", "A", "C"])
  })

  it("applies the completed policy and view pipeline", () => {
    expect(applyCompletedPolicy(items, "all").map((entry) => entry.id)).toEqual(["A", "B", "C"])
    expect(applyCompletedPolicy(items, "hide").map((entry) => entry.id)).toEqual(["A", "C"])
    expect(applyCompletedPolicy(items, "only").map((entry) => entry.id)).toEqual(["B"])
    const view = { query: "a", completed: "hide" as const, filter: { logic: "and" as const, conditions: [] } }
    expect(applyIssueView(items, view).map((entry) => entry.id)).toEqual(["A", "C"])
  })
})

describe("countIssues", () => {
  it("counts only visible work items", () => {
    expect(countIssues([issue("ISS-1", "todo"), issue("ISS-2", "done", { deletedAt: 1 }), issue("ISS-3", "todo")])).toBe(2)
  })
})

describe("searchIssues", () => {
  it("matches id, title and labels case-insensitively with all terms", () => {
    const items = [
      issue("ISS-1", "todo", { title: "Fix login", labels: ["Auth"] }),
      issue("ISS-2", "todo", { title: "列表样式", labels: ["界面"] }),
    ]
    expect(searchIssues(items, "iss-1").map((entry) => entry.id)).toEqual(["ISS-1"])
    expect(searchIssues(items, "fix auth").map((entry) => entry.id)).toEqual(["ISS-1"])
    expect(searchIssues(items, "样式 界面").map((entry) => entry.id)).toEqual(["ISS-2"])
    expect(searchIssues(items, "missing")).toEqual([])
    expect(searchIssues(items, "  ").map((entry) => entry.id)).toEqual(["ISS-1", "ISS-2"])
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

  it("gives one label the same tone slot every time", () => {
    expect(labelTone("列表")).toBe(labelTone("列表"))
    expect(labelTone("列表")).toBeGreaterThanOrEqual(0)
    expect(labelTone("列表")).toBeLessThan(6)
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

describe("detailWidthGeometry", () => {
  it("draws the preference clamped to the content range before the room is measured", () => {
    expect(detailWidthGeometry(undefined, 1200)).toEqual({ min: DETAIL_WIDTH_MIN, max: DETAIL_WIDTH_MAX, width: DETAIL_WIDTH_MAX })
    expect(detailWidthGeometry(undefined, 100)).toEqual({ min: DETAIL_WIDTH_MIN, max: DETAIL_WIDTH_MAX, width: DETAIL_WIDTH_MIN })
  })

  it("caps the room at the content cap", () => {
    expect(detailWidthGeometry(1400, 960)).toEqual({ min: 320, max: 960, width: 960 })
  })

  it("clamps the drawn width to the room without rewriting the preference", () => {
    expect(detailWidthGeometry(600, 960)).toEqual({ min: 320, max: 600, width: 600 })
    expect(detailWidthGeometry(600, 500)).toEqual({ min: 320, max: 600, width: 500 })
    expect(detailWidthGeometry(600, 320)).toEqual({ min: 320, max: 600, width: 320 })
  })

  it("collapses the range when the room is narrower than the minimum", () => {
    expect(detailWidthGeometry(280, 960)).toEqual({ min: 280, max: 280, width: 280 })
    expect(detailWidthGeometry(0, 960)).toEqual({ min: 0, max: 0, width: 0 })
  })
})

describe("detail width tiers", () => {
  it("normalizes unknown values to the default tier and keeps known ones", () => {
    expect(normalizeDetailWidthTier("narrow")).toBe("narrow")
    expect(normalizeDetailWidthTier("wide")).toBe("wide")
    expect(normalizeDetailWidthTier("huge")).toBe("wide")
    expect(normalizeDetailWidthTier(undefined)).toBe("wide")
  })

  it("maps legacy pixels onto the nearest tier", () => {
    expect(detailWidthTierFromPixels(400)).toBe("narrow")
    expect(detailWidthTierFromPixels(700)).toBe("standard")
    expect(detailWidthTierFromPixels(960)).toBe("wide")
    expect(detailWidthTierFromPixels(Number.NaN)).toBe("wide")
  })

  it("defines increasing widths per tier", () => {
    expect(DETAIL_WIDTH_TIERS).toEqual(["narrow", "standard", "wide"])
    expect(DETAIL_WIDTH_TIER_PIXELS.narrow).toBeLessThan(DETAIL_WIDTH_TIER_PIXELS.standard)
    expect(DETAIL_WIDTH_TIER_PIXELS.standard).toBeLessThan(DETAIL_WIDTH_TIER_PIXELS.wide)
  })
})
