import { describe, expect, it } from "vitest"
import type { ResolvedDetailBlock } from "../src/client/detail/contract.ts"
import {
  DEFAULT_DETAIL_VIEW_ID,
  DETAIL_VIEWS_STORAGE_KEY,
  addDetailView,
  builtinDetailView,
  hasCustomPropertyLayout,
  moveDetailViewBlock,
  moveDetailViewProperty,
  orderedDetailViewBlocks,
  orderedPropertyKeys,
  patchDetailView,
  readDetailViewsState,
  removeDetailView,
  renameDetailView,
  reorderDetailViewBlock,
  reorderDetailViewProperty,
  resetDetailViewProperties,
  toggleDetailViewBlock,
  toggleDetailViewProperty,
  visibleDetailViewBlocks,
  visiblePropertyKeys,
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

describe("detail property layout", () => {
  const KEYS = ["status", "priority", "type", "labels"] as const

  it("orders known property keys after a custom order and ignores unknown or duplicate keys", () => {
    expect(orderedPropertyKeys(KEYS, undefined)).toEqual(KEYS)
    expect(orderedPropertyKeys(KEYS, { order: ["labels", "missing", "status", "labels"], hidden: [] }))
      .toEqual(["labels", "status", "priority", "type"])
    expect(visiblePropertyKeys(KEYS, { order: ["labels"], hidden: ["type", "missing"] }))
      .toEqual(["labels", "status", "priority"])
  })

  it("toggles property visibility and resets an empty layout back to the default shape", () => {
    const view = builtinDetailView()
    expect(hasCustomPropertyLayout(view)).toBe(false)
    const hidden = toggleDetailViewProperty(view, "labels")
    expect(hidden.properties).toEqual({ order: [], hidden: ["labels"] })
    expect(hasCustomPropertyLayout(hidden)).toBe(true)
    expect(toggleDetailViewProperty(hidden, "labels").properties).toBeUndefined()
    expect(resetDetailViewProperties(hidden).properties).toBeUndefined()
    expect(resetDetailViewProperties(view)).toBe(view)
  })

  it("moves a property across visible neighbors and skips hidden neighbors", () => {
    const view = builtinDetailView()
    expect(moveDetailViewProperty(view, KEYS, "priority", -1).properties?.order)
      .toEqual(["priority", "status", "type", "labels"])
    expect(moveDetailViewProperty(view, KEYS, "status", -1)).toBe(view)
    expect(moveDetailViewProperty(view, KEYS, "labels", 1)).toBe(view)

    const withHidden = toggleDetailViewProperty(view, "type")
    const moved = moveDetailViewProperty(withHidden, KEYS, "labels", -1)
    expect(moved.properties).toEqual({ order: ["status", "labels", "type", "priority"], hidden: ["type"] })
    expect(visiblePropertyKeys(KEYS, moved.properties)).toEqual(["status", "labels", "priority"])
    // priority is now the last visible property, so moving it down is a no-op
    expect(moveDetailViewProperty(moved, KEYS, "priority", 1)).toBe(moved)
    const back = moveDetailViewProperty(moved, KEYS, "labels", 1)
    expect(visiblePropertyKeys(KEYS, back.properties)).toEqual(["status", "priority", "labels"])
    expect(back.properties?.hidden).toEqual(["type"])
  })

  it("reorders visible properties by drop direction while retaining hidden keys", () => {
    const hidden = toggleDetailViewProperty(builtinDetailView(), "type")
    const dropUp = reorderDetailViewProperty(hidden, KEYS, "labels", "status")
    expect(dropUp.properties).toEqual({ order: ["labels", "status", "priority", "type"], hidden: ["type"] })
    expect(visiblePropertyKeys(KEYS, dropUp.properties)).toEqual(["labels", "status", "priority"])

    const dropDown = reorderDetailViewProperty(hidden, KEYS, "status", "priority")
    expect(dropDown.properties).toEqual({ order: ["priority", "status", "type", "labels"], hidden: ["type"] })
    expect(visiblePropertyKeys(KEYS, dropDown.properties)).toEqual(["priority", "status", "labels"])

    const skipHidden = reorderDetailViewProperty(hidden, KEYS, "status", "labels")
    expect(visiblePropertyKeys(KEYS, skipHidden.properties)).toEqual(["priority", "labels", "status"])
    expect(reorderDetailViewProperty(hidden, KEYS, "status", "type")).toBe(hidden)
    expect(reorderDetailViewProperty(hidden, KEYS, "status", "status")).toBe(hidden)
    expect(reorderDetailViewProperty(hidden, KEYS, "missing", "priority")).toBe(hidden)
  })

  it("honors the pointer half when dropping onto a property row", () => {
    const view = builtinDetailView()
    const before = reorderDetailViewProperty(view, KEYS, "status", "type", "before")
    expect(visiblePropertyKeys(KEYS, before.properties)).toEqual(["priority", "status", "type", "labels"])
    const after = reorderDetailViewProperty(view, KEYS, "status", "type", "after")
    expect(visiblePropertyKeys(KEYS, after.properties)).toEqual(["priority", "type", "status", "labels"])
    const upwardBefore = reorderDetailViewProperty(view, KEYS, "labels", "priority", "before")
    expect(visiblePropertyKeys(KEYS, upwardBefore.properties)).toEqual(["status", "labels", "priority", "type"])
    const upwardAfter = reorderDetailViewProperty(view, KEYS, "labels", "priority", "after")
    expect(visiblePropertyKeys(KEYS, upwardAfter.properties)).toEqual(["status", "priority", "labels", "type"])
  })

  it("copies property layout into custom views and normalizes persisted layouts", () => {
    const initial = { views: [builtinDetailView()], activeViewId: DEFAULT_DETAIL_VIEW_ID }
    const hidden = {
      ...initial,
      views: [{ ...builtinDetailView(), properties: { order: ["labels"], hidden: ["type"] } }],
    }
    const created = addDetailView(hidden, "属性视图", hidden.views[0]!)
    expect(created.views[1]?.properties).toEqual({ order: ["labels"], hidden: ["type"] })
    expect(created.views[1]?.properties).not.toBe(hidden.views[0]?.properties)

    const values = new Map<string, string>()
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, value) },
    }
    writeDetailViewsState(created, storage)
    expect(readDetailViewsState(storage).views[1]?.properties).toEqual({ order: ["labels"], hidden: ["type"] })

    values.set(DETAIL_VIEWS_STORAGE_KEY, JSON.stringify({
      views: [{ ...builtinDetailView(), properties: { order: ["labels", 1, ""], hidden: "bad" } }],
      activeViewId: DEFAULT_DETAIL_VIEW_ID,
    }))
    expect(readDetailViewsState(storage).views[0]?.properties).toEqual({ order: ["labels"], hidden: [] })
    values.set(DETAIL_VIEWS_STORAGE_KEY, JSON.stringify({
      views: [{ ...builtinDetailView(), properties: { order: [], hidden: [] } }],
      activeViewId: DEFAULT_DETAIL_VIEW_ID,
    }))
    expect(readDetailViewsState(storage).views[0]?.properties).toBeUndefined()
  })
})
})
