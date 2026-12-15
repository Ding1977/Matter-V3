import { describe, expect, it } from "vitest"
import type { ResolvedDetailBlock } from "../src/client/detail/contract.ts"
import {
  DEFAULT_DETAIL_VIEW_ID,
  DETAIL_VIEWS_STORAGE_KEY,
  addDetailView,
  builtinDetailView,
  moveDetailViewBlock,
  orderedDetailViewBlocks,
  patchDetailView,
  readDetailViewsState,
  removeDetailView,
  renameDetailView,
  reorderDetailViewBlock,
  toggleDetailViewBlock,
  visibleDetailViewBlocks,
  writeDetailViewsState,
} from "../src/client/detail/layout.ts"

/** Build one resolved block fixture. */
function block(id: string, order: number, group?: string): ResolvedDetailBlock {
  return { id, title: id, order, content: null, ...(group === undefined ? {} : { group }) }
}

const BLOCKS: readonly ResolvedDetailBlock[] = [
  block("links", 30, "内容"),
  block("properties", 10, "概览"),
  block("body", 20, "内容"),
]

describe("detail view model", () => {
  it("resolves view block order and visibility over registration order", () => {
    const defaultView = builtinDetailView()
    expect(visibleDetailViewBlocks(BLOCKS, defaultView).map((entry) => entry.id)).toEqual(["properties", "body", "links"])
    const ordered = { ...defaultView, order: ["links"], hidden: ["links"] }
    expect(orderedDetailViewBlocks(BLOCKS, ordered).map((entry) => entry.id)).toEqual(["links", "properties", "body"])
    expect(visibleDetailViewBlocks(BLOCKS, ordered).map((entry) => entry.id)).toEqual(["properties", "body"])

    const hiddenBody = toggleDetailViewBlock(defaultView, "body")
    expect(hiddenBody.hidden).toEqual(["body"])
    expect(visibleDetailViewBlocks(BLOCKS, hiddenBody).map((entry) => entry.id)).toEqual(["properties", "links"])
    expect(toggleDetailViewBlock(hiddenBody, "body").hidden).toEqual([])

    expect(moveDetailViewBlock(BLOCKS, defaultView, "links", -1).order).toEqual(["properties", "links", "body"])
    expect(moveDetailViewBlock(BLOCKS, defaultView, "links", -1).order).toEqual(["properties", "links", "body"])
    expect(moveDetailViewBlock(BLOCKS, defaultView, "properties", 1).order).toEqual(["body", "properties", "links"])
    expect(moveDetailViewBlock(BLOCKS, defaultView, "properties", -1).order).toEqual([])
  })

  it("reorders view blocks by drag-drop direction and renames the first view too", () => {
    const view = builtinDetailView()
    expect(reorderDetailViewBlock(BLOCKS, view, "links", "properties").order).toEqual(["links", "properties", "body"])
    expect(reorderDetailViewBlock(BLOCKS, view, "properties", "links").order).toEqual(["body", "links", "properties"])
    expect(reorderDetailViewBlock(BLOCKS, view, "properties", "body").order).toEqual(["body", "properties", "links"])
    expect(reorderDetailViewBlock(BLOCKS, view, "body", "properties").order).toEqual(["body", "properties", "links"])
    expect(reorderDetailViewBlock(BLOCKS, view, "body", "body")).toBe(view)
    expect(reorderDetailViewBlock(BLOCKS, view, "missing", "properties")).toBe(view)

    const state = { views: [builtinDetailView(), { ...builtinDetailView(), id: "view-2", name: "第二个", builtin: false }], activeViewId: DEFAULT_DETAIL_VIEW_ID }
    const renamedDefault = renameDetailView(state, DEFAULT_DETAIL_VIEW_ID, " 我的默认视图 ")
    expect(renamedDefault.views[0]?.name).toBe("我的默认视图")
    expect(renamedDefault.views[0]?.builtin).toBe(true)
    expect(renameDetailView(state, DEFAULT_DETAIL_VIEW_ID, "   ")).toBe(state)
    expect(renameDetailView(state, "view-2", "新名字").views[1]?.name).toBe("新名字")
  })

  it("creates, patches, and removes custom views while protecting the default view", () => {
    const initial = { views: [builtinDetailView()], activeViewId: DEFAULT_DETAIL_VIEW_ID }
    const hiddenDefault = patchDetailView(initial, DEFAULT_DETAIL_VIEW_ID, { hidden: ["body"] })
    const created = addDetailView(hiddenDefault, " 评审 ", hiddenDefault.views[0]!)
    expect(created.views.map((view) => view.name)).toEqual(["", "评审"])
    expect(created.activeViewId).not.toBe(DEFAULT_DETAIL_VIEW_ID)
    expect(addDetailView(initial, "   ", initial.views[0]!).views[1]?.name).toBe("")
    expect(created.views[1]?.hidden).toEqual(["body"])
    expect(created.views[1]?.builtin).toBe(false)
    expect(patchDetailView(created, created.activeViewId, { hidden: [] }).views[1]?.hidden).toEqual([])
    expect(removeDetailView(created, DEFAULT_DETAIL_VIEW_ID).views).toHaveLength(2)
    const removed = removeDetailView(created, created.activeViewId)
    expect(removed.views).toHaveLength(1)
    expect(removed.activeViewId).toBe(DEFAULT_DETAIL_VIEW_ID)
  })

  it("persists named views and falls back safely on invalid or denied storage", () => {
    const values = new Map<string, string>()
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, value) },
    }
    expect(readDetailViewsState(storage).views).toHaveLength(1)
    expect(readDetailViewsState(storage).activeViewId).toBe(DEFAULT_DETAIL_VIEW_ID)

    const initial = { views: [builtinDetailView()], activeViewId: DEFAULT_DETAIL_VIEW_ID }
    const created = addDetailView(initial, "我的视图", initial.views[0]!)
    const renamed = patchDetailView(created, created.activeViewId, { name: "评审" })
    writeDetailViewsState(renamed, storage)
    expect(readDetailViewsState(storage).views.map((view) => view.name)).toEqual(["", "评审"])
    expect(readDetailViewsState(storage).activeViewId).toBe(created.activeViewId)

    values.set(DETAIL_VIEWS_STORAGE_KEY, "{not json")
    expect(readDetailViewsState(storage).views).toHaveLength(1)
    values.set(DETAIL_VIEWS_STORAGE_KEY, JSON.stringify({ views: [], activeViewId: "missing" }))
    expect(readDetailViewsState(storage).views[0]?.id).toBe(DEFAULT_DETAIL_VIEW_ID)
    expect(readDetailViewsState(storage).activeViewId).toBe(DEFAULT_DETAIL_VIEW_ID)
    values.set(DETAIL_VIEWS_STORAGE_KEY, JSON.stringify({ views: [{ ...builtinDetailView(), name: "我的默认视图" }], activeViewId: DEFAULT_DETAIL_VIEW_ID }))
    expect(readDetailViewsState(storage).views[0]?.name).toBe("我的默认视图")
    values.set(DETAIL_VIEWS_STORAGE_KEY, JSON.stringify({
      views: [builtinDetailView(), { ...builtinDetailView(), id: "view-2", name: "", builtin: false }],
      activeViewId: "view-2",
    }))
    const unnamed = readDetailViewsState(storage)
    expect(unnamed.views[1]?.name).toBe("")
    expect(unnamed.activeViewId).toBe("view-2")

    const broken = {
      getItem: () => { throw new Error("denied") },
      setItem: () => { throw new Error("denied") },
    }
    expect(readDetailViewsState(broken).views).toHaveLength(1)
    expect(() => { writeDetailViewsState(initial, broken) }).not.toThrow()
  })
})
