import { describe, expect, it } from "vitest"
import type { DocumentDto, LabelDto } from "../src/client/contract/index.ts"
import { createTranslator, en } from "../src/client/locale.ts"
import { documentTierLabel, documentTierMeta } from "../src/client/domain/document-labels.ts"
import {
  DOC_BUILTIN_VIEW_ID,
  DEFAULT_DOC_PROPERTIES,
  addDocumentView,
  childDocuments,
  defaultDocumentView,
  defaultDocumentViewState,
  deleteDocumentView,
  documentMatchesFilter,
  filterDocuments,
  groupDocuments,
  isDocumentDisplayDefault,
  patchDocumentView,
  renameDocumentView,
  resetDocumentDisplay,
  restoreDocumentViewState,
  selectDocumentView,
  sortDocuments,
} from "../src/client/doc-views.ts"

function doc(overrides: Partial<DocumentDto> & { id: string }): DocumentDto {
  const { id, ...rest } = overrides
  return {
    workspaceId: "ws-1",
    kind: "doc",
    source: "matter",
    path: `/doc/${overrides.id}`,
    title: overrides.id,
    labels: [],
    visibility: "inherit",
    rev: 1,
    contentRev: 1,
    createdAt: 100,
    updatedAt: 100,
    ...rest,
    id,
  }
}

const label = (name: string, archived = false): LabelDto => ({
  id: `L-${name}`,
  name,
  color: "blue",
  archived,
  createdAt: 1,
  updatedAt: 1,
})

describe("document views", () => {
  it("ships only the built-in all view and protects it", () => {
    const state = defaultDocumentViewState("全部")
    expect(state.views).toHaveLength(1)
    expect(state.views[0]?.id).toBe(DOC_BUILTIN_VIEW_ID)
    expect(state.views[0]?.builtin).toBe(true)
    expect(isDocumentDisplayDefault(state.views[0]!)).toBe(true)

    const renamedBuiltin = renameDocumentView(state, DOC_BUILTIN_VIEW_ID, "x")
    expect(renamedBuiltin.views[0]?.name).toBe("全部")
    expect(deleteDocumentView(state, DOC_BUILTIN_VIEW_ID)).toBe(state)

    const { state: added, view } = addDocumentView(state, state.views[0]!, (n) => `视图 ${n}`)
    expect(added.views).toHaveLength(2)
    expect(view.builtin).toBeUndefined()
    expect(added.activeId).toBe(view.id)
    expect(renameDocumentView(added, view.id, " 规范 ").views[1]?.name).toBe("规范")
    expect(deleteDocumentView(added, view.id).views).toHaveLength(1)
  })

  it("restores persisted views and falls back on malformed stores", () => {
    const state = defaultDocumentViewState("全部")
    const patched = patchDocumentView(state, DOC_BUILTIN_VIEW_ID, { groupBy: "labels", showSubdocs: true })
    expect(restoreDocumentViewState(JSON.parse(JSON.stringify(patched)), "全部")).toEqual(patched)
    expect(restoreDocumentViewState({ views: "bad" }, "全部").views).toHaveLength(1)
    expect(restoreDocumentViewState(JSON.parse("null"), "全部").activeId).toBe(DOC_BUILTIN_VIEW_ID)
    const corrupt = restoreDocumentViewState({
      views: [{
        id: "all",
        name: "全部",
        groupBy: "bogus",
        sort: "bogus",
        properties: { labels: "yes" },
        filter: { logic: "xor", conditions: [{ field: "bogus", op: "is_empty" }, { field: "source", op: "bogus" }, { field: "source", op: "is", value: "repo" }] },
      }],
      activeId: "all",
    }, "全部")
    expect(corrupt.views[0]).toMatchObject({
      builtin: true,
      groupBy: "none",
      sort: "manual",
      properties: DEFAULT_DOC_PROPERTIES,
      filter: { logic: "and", conditions: [{ field: "source", op: "is", value: "repo" }] },
    })
  })

  it("resets display settings without touching filter or query", () => {
    const view = {
      ...defaultDocumentView("全部"),
      groupBy: "labels" as const,
      showSubdocs: true,
      filter: { logic: "and" as const, conditions: [{ field: "source" as const, op: "is" as const, value: "repo" }] },
      query: "架构",
    }
    const reset = resetDocumentDisplay(view)
    expect(isDocumentDisplayDefault(reset)).toBe(true)
    expect(reset.filter).toEqual(view.filter)
    expect(reset.query).toBe("架构")
  })

  it("filters documents by labels, source, tier, lifecycle and query", () => {
    const docs = [
      doc({ id: "DOC-1", title: "架构", labels: ["评审"], source: "repo", docTier: "architecture", lifecycle: "proposed", md: "正文" }),
      doc({ id: "DOC-2", title: "计划", labels: [] }),
      doc({ id: "DOC-3", kind: "folder", title: "文件夹" }),
    ]
    const view = { ...defaultDocumentView("全部"), filter: { logic: "and" as const, conditions: [{ field: "labels" as const, op: "is_empty" as const }] } }
    expect(filterDocuments(docs, view).map((d) => d.id)).toEqual(["DOC-2"])

    const repoView = {
      ...defaultDocumentView("全部"),
      filter: {
        logic: "and" as const,
        conditions: [
          { field: "source" as const, op: "is" as const, value: "repo" },
          { field: "tier" as const, op: "is" as const, value: "architecture" },
          { field: "lifecycle" as const, op: "is" as const, value: "proposed" },
        ],
      },
    }
    expect(filterDocuments(docs, repoView).map((d) => d.id)).toEqual(["DOC-1"])

    const search = { ...defaultDocumentView("全部"), query: "评审" }
    expect(filterDocuments(docs, search).map((d) => d.id)).toEqual(["DOC-1"])
    expect(documentMatchesFilter(docs[0]!, { logic: "or", conditions: [{ field: "title", op: "contains", value: "架构" }, { field: "source", op: "is", value: "matter" }] })).toBe(true)
  })

  it("sorts and groups documents; multi-label docs appear in each tag group", () => {
    const docs = [
      doc({ id: "DOC-1", title: "B", labels: ["评审", "规范"], updatedAt: 300 }),
      doc({ id: "DOC-2", title: "A", labels: [], updatedAt: 200 }),
      doc({ id: "DOC-3", title: "C", labels: ["评审"], updatedAt: 100 }),
    ]
    const byTitle = { ...defaultDocumentView("全部"), sort: "title" as const }
    expect(sortDocuments(docs, byTitle).map((d) => d.title)).toEqual(["A", "B", "C"])
    const byUpdated = { ...defaultDocumentView("全部"), sort: "updated" as const, sortDir: "desc" as const }
    expect(sortDocuments(docs, byUpdated).map((d) => d.id)).toEqual(["DOC-1", "DOC-2", "DOC-3"])

    const view = { ...defaultDocumentView("全部"), groupBy: "labels" as const, sort: "manual" as const }
    const groups = groupDocuments(docs, view, [label("评审"), label("规范"), label("已归档", true)])
    expect(groups.map((group) => group.key)).toEqual(["评审", "规范", ""])
    expect(groups[0]?.docs.map((d) => d.id)).toEqual(["DOC-1", "DOC-3"])
    expect(groups[2]?.docs.map((d) => d.id)).toEqual(["DOC-2"])

    const emptyView = { ...view, showEmptyGroups: true }
    expect(groupDocuments([docs[2]!], emptyView, [label("评审"), label("规范")]).map((group) => group.key)).toEqual(["评审", "规范", ""])
  })

  it("lists direct child documents in path order", () => {
    const docs = [
      doc({ id: "DOC-2", parentId: "DOC-1", path: "/DOC-1/DOC-2" }),
      doc({ id: "DOC-3", parentId: "DOC-1", path: "/DOC-1/DOC-3" }),
      doc({ id: "DOC-4", path: "/DOC-4" }),
    ]
    expect(childDocuments(docs, "DOC-1").map((d) => d.id)).toEqual(["DOC-2", "DOC-3"])
    expect(selectDocumentView(defaultDocumentViewState("全部"), "missing").activeId).toBe(DOC_BUILTIN_VIEW_ID)
  })
})

describe("document system tier labels", () => {
  it("maps real repository paths including docs/AGENTS.md and notes in both locales", () => {
    const zh = createTranslator()
    const english = createTranslator(en)
    expect(documentTierLabel("AGENTS", zh)).toBe("子树规则")
    expect(documentTierLabel("AGENTS", english)).toBe("Subtree rules")
    expect(documentTierLabel("architecture", zh)).toBe("架构地图")
    expect(documentTierLabel("subsystems", en ? english : zh)).toBe("Subsystem reference")
    expect(documentTierLabel("notes/architecture", zh)).toBe("决策笔记")
    expect(documentTierLabel("core-guidelines", zh)).toBe("编码规则")
    expect(documentTierMeta("AGENTS")).toMatchObject({ color: "slate" })
    expect(documentTierLabel("unknown-tier", zh)).toBe("unknown-tier")
  })
})
