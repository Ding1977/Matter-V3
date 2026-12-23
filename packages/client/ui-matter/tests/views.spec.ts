import { describe, expect, it } from "vitest"
import { DEFAULT_TIMELINE_COLUMNS } from "../src/client/timeline-model.ts"
import {
  addView,
  setDefaultIssueView,
  BUILTIN_VIEW_ID,
  defaultView,
  defaultViewState,
  deleteView,
  EMPTY_FILTER,
  isDisplayDefault,
  loadViewState,
  patchView,
  renameView,
  resetDisplay,
  saveViewState,
  selectView,
  updateActiveView,
  VIEW_STORAGE_KEY,
  type ViewStorage,
} from "../src/client/views.ts"

/** In-memory storage for view-store tests. */
function storageOf(initial: Readonly<Record<string, string>> = {}): ViewStorage & { data: Map<string, string> } {
  const data = new Map<string, string>(Object.entries(initial))
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => { data.set(key, value) },
  }
}

describe("view store", () => {
  it("starts with the built-in all view", () => {
    const state = defaultViewState("全部工单")
    expect(state.views).toHaveLength(1)
    expect(state.activeId).toBe(BUILTIN_VIEW_ID)
    expect(state.views[0]).toMatchObject({
      id: BUILTIN_VIEW_ID,
      name: "全部工单",
      builtin: true,
      type: "list",
      groupBy: "status",
      sort: "manual",
      completed: "all",
    })
    expect(isDisplayDefault(state.views[0]!)).toBe(true)
  })

  it("clones the active view into a uniquely named custom view", () => {
    const base = patchView(defaultViewState("全部工单"), BUILTIN_VIEW_ID, {
      type: "board",
      groupBy: "priority",
      query: "登录",
      filter: { logic: "and", conditions: [{ field: "status", op: "is", value: "todo" }] },
    })
    const created = addView(base, base.views[0]!, (n) => `视图 ${n}`)
    expect(created.view.name).toBe("视图 2")
    expect(created.view.builtin).toBeUndefined()
    expect(created.view.type).toBe("board")
    expect(created.view.filter.conditions).toHaveLength(1)
    expect(created.state.activeId).toBe(created.view.id)
    expect(created.state.views).toHaveLength(2)

    const again = addView(created.state, created.view, (n) => `视图 ${n}`)
    expect(again.view.name).toBe("视图 3")
    expect(again.view.id).not.toBe(created.view.id)
  })

  it("renames, patches, selects and resets only the active view", () => {
    const created = addView(defaultViewState("全部工单"), defaultView("全部工单"), (n) => `视图 ${n}`)
    const renamed = renameView(created.state, created.view.id, "  我的看板  ")
    expect(renamed.views[1]!.name).toBe("我的看板")
    expect(renameView(renamed, created.view.id, "   ").views[1]!.name).toBe("我的看板")

    const patched = updateActiveView(renamed, (view) => ({ ...view, type: "board", compact: true, query: "看板" }))
    expect(patched.views[1]).toMatchObject({ type: "board", compact: true, query: "看板" })
    expect(patched.views[0]).toMatchObject({ type: "list", compact: false, query: "" })

    const reset = resetDisplay(patched.views[1]!)
    expect(reset.type).toBe("list")
    expect(reset.compact).toBe(false)
    expect(reset.query).toBe("看板")
    expect(isDisplayDefault(reset)).toBe(true)

    const hiddenTime = updateActiveView(renamed, (view) => ({
      ...view,
      properties: { ...view.properties, created: false },
    }))
    expect(isDisplayDefault(hiddenTime.views[1]!)).toBe(false)
    expect(isDisplayDefault(resetDisplay(hiddenTime.views[1]!))).toBe(true)

    expect(selectView(patched, BUILTIN_VIEW_ID).activeId).toBe(BUILTIN_VIEW_ID)
    expect(selectView(patched, "missing").activeId).toBe(patched.activeId)
  })

  it("keeps the built-in view when deleting a custom view", () => {
    const first = addView(defaultViewState("全部工单"), defaultView("全部工单"), (n) => `视图 ${n}`)
    const second = addView(first.state, defaultView("全部工单"), (n) => `视图 ${n}`)
    expect(deleteView(second.state, BUILTIN_VIEW_ID).views).toHaveLength(3)

    const deleted = deleteView(second.state, second.view.id)
    expect(deleted.views).toHaveLength(2)
    expect(deleted.activeId).toBe(BUILTIN_VIEW_ID)
    expect(deleteView({ views: [defaultView("全部工单")], activeId: BUILTIN_VIEW_ID }, BUILTIN_VIEW_ID).views).toHaveLength(1)
  })

  it("round-trips through storage and normalizes malformed fields", () => {
    const storage = storageOf()
    const state = addView(defaultViewState("全部工单"), defaultView("全部工单"), (n) => `视图 ${n}`).state
    saveViewState(state, storage)
    expect(storage.data.get(VIEW_STORAGE_KEY)).toBeTypeOf("string")
    const loaded = loadViewState(storage, "全部工单")
    expect(loaded.activeId).toBe(state.activeId)
    expect(loaded.views.map((view) => view.name)).toEqual(state.views.map((view) => view.name))

    storage.data.set(VIEW_STORAGE_KEY, JSON.stringify({
      activeId: "missing",
      views: [{
        id: "custom",
        name: "自定义",
        type: "nope",
        groupBy: "bogus",
        sort: "bogus",
        compact: true,
        properties: { due: false },
        filter: { logic: "or", conditions: [{ field: "status", op: "is", value: "todo" }, { field: "bogus", op: "is" }] },
      }],
    }))
    const normalized = loadViewState(storage, "全部工单")
    expect(normalized.views.map((view) => view.id)).toEqual([BUILTIN_VIEW_ID, "custom"])
    expect(normalized.activeId).toBe(BUILTIN_VIEW_ID)
    const custom = normalized.views[1]!
    expect(custom.type).toBe("list")
    expect(custom.groupBy).toBe("status")
    expect(custom.compact).toBe(true)
    expect(custom.properties).toEqual({ labels: true, due: false, type: true, created: true, updated: true })
    expect(custom.filter).toEqual({ logic: "or", conditions: [{ field: "status", op: "is", value: "todo" }] })
  })

  it("stores timeline display settings with defaults for old views and resets them", () => {
    const base = defaultView("全部工单")
    expect(base.timeline).toEqual({ zoom: 5, showHead: true, showToday: true, showMilestones: true, showUnscheduled: true, columns: DEFAULT_TIMELINE_COLUMNS })
    const patched = updateActiveView(defaultViewState("全部工单"), view => ({
      ...view,
      type: "timeline",
      timeline: { ...view.timeline, zoom: 8, showHead: false, showToday: false },
    }))
    expect(isDisplayDefault(patched.views[0]!)).toBe(false)
    const reset = resetDisplay(patched.views[0]!)
    expect(reset.timeline).toEqual(base.timeline)
    expect(reset.type).toBe("list")
    expect(isDisplayDefault(reset)).toBe(true)

    const created = addView(patched, patched.views[0]!, n => `视图 ${n}`)
    expect(created.view.timeline).toMatchObject({ zoom: 8, showHead: false, showToday: false })
    const storage = storageOf()
    saveViewState(created.state, storage)
    expect(loadViewState(storage, "全部工单").views[1]?.timeline).toEqual(created.view.timeline)

    storage.data.set(VIEW_STORAGE_KEY, JSON.stringify({
      views: [{ id: "legacy", name: "旧时间轴", type: "timeline", timeline: { zoom: "quarter", showToday: false } }],
      activeId: "legacy",
    }))
    const legacy = loadViewState(storage, "全部工单").views.find(view => view.id === "legacy")
    expect(legacy?.type).toBe("timeline")
    expect(legacy?.timeline).toEqual({ zoom: 1.6, showHead: true, showToday: false, showMilestones: true, showUnscheduled: true, columns: DEFAULT_TIMELINE_COLUMNS })
  })

  it("remembers a personal default view and opens it on load", () => {
    const created = addView(defaultViewState("全部工单"), defaultView("全部工单"), n => `视图 ${n}`)
    const marked = setDefaultIssueView(created.state, created.view.id)
    expect(marked.defaultViewId).toBe(created.view.id)
    expect(setDefaultIssueView(marked, "missing")).toBe(marked)
    const storage = storageOf()
    saveViewState(marked, storage)
    const loaded = loadViewState(storage, "全部工单")
    expect(loaded.defaultViewId).toBe(created.view.id)
    expect(loaded.activeId).toBe(created.view.id)
    const afterDelete = deleteView(marked, created.view.id)
    expect(afterDelete.defaultViewId).toBe(BUILTIN_VIEW_ID)
  })

  it("falls back to the built-in view for broken storage", () => {
    expect(loadViewState(storageOf({ [VIEW_STORAGE_KEY]: "{not json" }), "全部工单").views).toHaveLength(1)
    expect(loadViewState(storageOf({ [VIEW_STORAGE_KEY]: JSON.stringify({ views: [] }) }), "全部工单").views).toHaveLength(1)
    expect(loadViewState(storageOf({ [VIEW_STORAGE_KEY]: JSON.stringify(null) }), "全部工单").views).toHaveLength(1)
    expect(loadViewState(storageOf(), "全部工单").views[0]!.filter).toEqual(EMPTY_FILTER)
  })
})
