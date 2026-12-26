import { describe, expect, it } from "vitest"
import type { DocumentDto, LabelDto } from "../src/client/contract/index.ts"
import { createTranslator, en } from "../src/client/locale.ts"
import { documentTierLabel, documentTierMeta, systemTagsOf } from "../src/client/domain/document-labels.ts"
import {
  DOC_BUILTIN_VIEW_ID,
  DEFAULT_DOC_PROPERTIES,
  addDocumentView,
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
    status: "proposed",
    labels: [],
    visibility: "workspace",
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

  it("restores persisted views, maps legacy fields and falls back on malformed stores", () => {
    const state = defaultDocumentViewState("全部")
    const patched = patchDocumentView(state, DOC_BUILTIN_VIEW_ID, { groupBy: "tags", filter: { logic: "and", conditions: [{ field: "tags", op: "contains", value: "评审" }] } })
    expect(restoreDocumentViewState(JSON.parse(JSON.stringify(patched)), "全部")).toEqual(patched)
    expect(restoreDocumentViewState({ views: "bad" }, "全部").views).toHaveLength(1)
    expect(restoreDocumentViewState(JSON.parse("null"), "全部").activeId).toBe(DOC_BUILTIN_VIEW_ID)

    const legacy = restoreDocumentViewState({
      views: [{
        id: "all",
        name: "全部",
        groupBy: "tier",
        sort: "title",
        properties: { labels: true, tier: false, source: false, lifecycle: false, project: true, updated: true },
        filter: { logic: "and", conditions: [{ field: "source", op: "is", value: "repo" }, { field: "lifecycle", op: "is", value: "proposed" }] },
        showSubdocs: true,
      }],
      activeId: "all",
    }, "全部")
    expect(legacy.views[0]).toMatchObject({
      builtin: true,
      groupBy: "tags",
      sort: "title",
      properties: { labels: true, systemTags: false, status: true, project: true, updated: true, path: false },
      filter: { logic: "and", conditions: [{ field: "tags", op: "is", value: "repo" }, { field: "tags", op: "is", value: "proposed" }] },
    })
    expect(legacy.views[0]).not.toHaveProperty("showSubdocs")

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
      filter: { logic: "and", conditions: [{ field: "tags", op: "is", value: "repo" }] },
    })
  })

  it("resets display settings without touching filter or query", () => {
    const view = {
      ...defaultDocumentView("全部"),
      groupBy: "tags" as const,
      filter: { logic: "and" as const, conditions: [{ field: "tags" as const, op: "is" as const, value: "repo" }] },
      query: "架构",
    }
    const reset = resetDocumentDisplay(view)
    expect(isDocumentDisplayDefault(reset)).toBe(true)
    expect(reset.filter).toEqual(view.filter)
    expect(reset.query).toBe("架构")
  })

  it("filters documents by unified tags, four-state status and query", () => {
    const docs = [
      doc({ id: "DOC-1", title: "架构", labels: ["评审"], source: "repo", docTier: "architecture", lifecycle: "proposed", status: "proposed", md: "正文" }),
      doc({ id: "DOC-2", title: "计划", labels: [], status: "implemented" }),
      doc({ id: "DOC-3", kind: "folder", title: "文件夹" }),
    ]
    const emptyTags = { ...defaultDocumentView("全部"), filter: { logic: "and" as const, conditions: [{ field: "tags" as const, op: "is_empty" as const }] } }
    expect(filterDocuments(docs, emptyTags).map((d) => d.id)).toEqual(["DOC-2"])

    const repoView = {
      ...defaultDocumentView("全部"),
      filter: {
        logic: "and" as const,
        conditions: [
          { field: "tags" as const, op: "is" as const, value: "repo" },
          { field: "tags" as const, op: "is" as const, value: "architecture" },
          { field: "tags" as const, op: "contains" as const, value: "评审" },
        ],
      },
    }
    expect(filterDocuments(docs, repoView).map((d) => d.id)).toEqual(["DOC-1"])

    const statusView = {
      ...defaultDocumentView("全部"),
      filter: { logic: "and" as const, conditions: [{ field: "status" as const, op: "is" as const, value: "implemented" }] },
    }
    expect(filterDocuments(docs, statusView).map((d) => d.id)).toEqual(["DOC-2"])

    const search = { ...defaultDocumentView("全部"), query: "评审" }
    expect(filterDocuments(docs, search).map((d) => d.id)).toEqual(["DOC-1"])
    expect(documentMatchesFilter(docs[0]!, { logic: "or", conditions: [{ field: "title", op: "contains", value: "架构" }, { field: "tags", op: "is", value: "matter" }] })).toBe(true)
  })

  it("uses the repository modification time for the updated sort before the stored write time", () => {
    const docs = [
      doc({ id: "DOC-1", source: "repo", repoPath: "docs/a.md", updatedAt: 500, repoModifiedAt: 100 }),
      doc({ id: "DOC-2", source: "repo", repoPath: "docs/b.md", updatedAt: 200, repoModifiedAt: 400 }),
      doc({ id: "DOC-3", updatedAt: 300 }),
    ]
    const view = { ...defaultDocumentView("全部"), sort: "updated" as const, sortDir: "desc" as const }
    expect(sortDocuments(docs, view).map((d) => d.id)).toEqual(["DOC-2", "DOC-3", "DOC-1"])
    expect(sortDocuments(docs, view).map((d) => d.id)).not.toEqual(["DOC-1", "DOC-3", "DOC-2"])
  })

  it("sorts and groups documents by unified tags and status", () => {
    const docs = [
      doc({ id: "DOC-1", title: "B", labels: ["评审", "规范"], updatedAt: 300, status: "implemented" }),
      doc({ id: "DOC-2", title: "A", labels: [], updatedAt: 200, status: "proposed" }),
      doc({ id: "DOC-3", title: "C", labels: ["评审"], updatedAt: 100, status: "archived" }),
    ]
    const byTitle = { ...defaultDocumentView("全部"), sort: "title" as const }
    expect(sortDocuments(docs, byTitle).map((d) => d.title)).toEqual(["A", "B", "C"])
    const byUpdated = { ...defaultDocumentView("全部"), sort: "updated" as const, sortDir: "desc" as const }
    expect(sortDocuments(docs, byUpdated).map((d) => d.id)).toEqual(["DOC-1", "DOC-2", "DOC-3"])

    const view = { ...defaultDocumentView("全部"), groupBy: "tags" as const, sort: "manual" as const }
    const groups = groupDocuments(docs, view, [label("评审"), label("规范"), label("已归档", true)])
    expect(groups.map((group) => group.key)).toEqual(["label:评审", "label:规范", ""])
    expect(groups[0]?.docs.map((d) => d.id)).toEqual(["DOC-1", "DOC-3"])
    expect(groups[2]?.docs.map((d) => d.id)).toEqual(["DOC-2"])

    const emptyView = { ...view, showEmptyGroups: true }
    expect(groupDocuments([docs[2]!], emptyView, [label("评审"), label("规范")]).map((group) => group.key)).toEqual([
      "label:评审", "label:规范", "tag:source:repo", "",
    ])

    const statusView = { ...defaultDocumentView("全部"), groupBy: "status" as const }
    expect(groupDocuments(docs, statusView, []).map((group) => group.key)).toEqual(["proposed", "implemented", "archived"])
    expect(groupDocuments(docs, { ...statusView, showEmptyGroups: true }, []).map((group) => group.key)).toEqual([
      "proposed", "implemented", "rejected", "archived", "",
    ])
  })

  it("selects existing views and ignores unknown ids", () => {
    const state = defaultDocumentViewState("全部")
    expect(selectDocumentView(state, "missing").activeId).toBe(DOC_BUILTIN_VIEW_ID)
  })
})

describe("document system tags and status labels", () => {
  it("derives only repository source and tier tags; lifecycle is merged into status", () => {
    const zh = createTranslator()
    const repoDoc = doc({ id: "DOC-1", source: "repo", docTier: "architecture", lifecycle: "proposed", status: "proposed" })
    expect(systemTagsOf(repoDoc, zh).map(tag => tag.label)).toEqual(["来自仓库", "架构地图"])
    const matterDoc = doc({ id: "DOC-2" })
    expect(systemTagsOf(matterDoc, zh)).toEqual([])
    expect(documentTierLabel("AGENTS", zh)).toBe("子树规则")
    expect(documentTierLabel("AGENTS", createTranslator(en))).toBe("Subtree rules")
    expect(documentTierLabel("notes/architecture", zh)).toBe("决策笔记")
    expect(documentTierMeta("AGENTS")).toMatchObject({ color: "slate" })
    expect(documentTierLabel("unknown-tier", zh)).toBe("unknown-tier")
  })
})
