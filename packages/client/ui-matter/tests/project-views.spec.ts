import { describe, expect, it } from "vitest"
import type { ProjectDto } from "../src/client/contract/index.ts"
import {
  EMPTY_PROJECT_FILTERS,
  PROJECT_GROUP_NONE,
  PROJECT_VIEW_BUILTIN_ID,
  PROJECT_VIEW_STORAGE_KEY,
  activeProjectView,
  defaultProjectView,
  DEFAULT_PROJECT_TIMELINE_COLUMNS,
  defaultProjectSortDir,
  defaultProjectViewState,
  deleteProjectView,
  duplicateProjectView,
  filterProjects,
  groupProjects,
  isProjectArchived,
  isProjectDisplayDefault,
  loadProjectViewState,
  nextProjectViewName,
  patchProjectView,
  projectGroupNodes,
  projectGroupValue,
  projectProgressPercent,
  renameProjectView,
  resetProjectDisplay,
  saveProjectViewState,
  selectProjectView,
  setDefaultProjectView,
  sortProjects,
  type ProjectFilterCondition,
  type ProjectViewConfig,
  type ProjectViewState,
} from "../src/client/project-views.ts"

function project(id: string, overrides: Partial<ProjectDto> = {}): ProjectDto {
  return {
    id, workspaceId: "ws", key: id.replace("PRJ-", "P"), title: `Project ${id}`, status: "planned",
    labels: [], memberIds: [], progress: { total: 0, scope: 0, completed: 0, started: 0, unstarted: 0, excluded: 0, canceled: 0, duplicate: 0, progress: null },
    rev: 1, createdAt: 100, updatedAt: 100, ...overrides,
  }
}

function view(overrides: Partial<ProjectViewConfig> = {}): ProjectViewConfig {
  return { ...defaultProjectView("All"), ...overrides, filters: overrides.filters ?? { ...EMPTY_PROJECT_FILTERS, conditions: [] } }
}

function filterOf(...conditions: readonly ProjectFilterCondition[]): ProjectViewConfig["filters"] {
  return { logic: "and", conditions }
}

const ALL = [
  project("PRJ-1", { title: "客户端 v2", status: "active", priority: "p1", labels: ["客户端", "增长"], leadId: "林", health: "at-risk", targetDate: "2027-02-01", updatedAt: 300 }),
  project("PRJ-2", { title: "文档知识库", status: "planned", priority: "p0", labels: ["知识"], leadId: "我", health: "on-track", targetDate: "2026-12-01", updatedAt: 100 }),
  project("PRJ-3", { title: "归档旧项目", status: "completed", priority: "none", archivedAt: 500, updatedAt: 500 }),
  project("PRJ-4", { title: "无日期项目", status: "paused", priority: "p2", labels: ["维护"], updatedAt: 200 }),
]

describe("saved project views", () => {
  it("defaults to a flat manual list hiding archived projects and lists known vocabularies", () => {
    const base = defaultProjectView("全部项目")
    expect(base).toMatchObject({
      id: PROJECT_VIEW_BUILTIN_ID, name: "全部项目", builtin: true, type: "list", groupBy: "none", subGroupBy: "none",
      sort: "manual", sortDir: "asc", showArchived: false, showEmptyGroups: false, compact: false,
      filters: EMPTY_PROJECT_FILTERS, query: "",
    })
    expect(base.properties.summary).toBe(false)
    expect(base.properties.milestones).toBe(true)
    expect(base.properties.key).toBe(true)
    expect(activeProjectView(defaultProjectViewState("全部项目")).id).toBe(PROJECT_VIEW_BUILTIN_ID)
    expect(isProjectArchived(ALL[2]!)).toBe(true)
    expect(isProjectArchived(ALL[0]!)).toBe(false)
  })

  it("recognizes display changes and resets only display settings while keeping filters and search", () => {
    const base = defaultProjectView("全部项目")
    expect(isProjectDisplayDefault(base)).toBe(true)
    expect(defaultProjectSortDir("updated")).toBe("desc")
    expect(defaultProjectSortDir("health")).toBe("asc")
    expect(defaultProjectSortDir("priority")).toBe("asc")
    const tuned = view({ type: "board", groupBy: "status", subGroupBy: "priority", sort: "title", sortDir: "desc", showArchived: true, showEmptyGroups: true, compact: true, query: "风险", filters: filterOf({ field: "health", op: "is", value: "at-risk" }) })
    expect(isProjectDisplayDefault(tuned)).toBe(false)
    expect(isProjectDisplayDefault({ ...base, properties: { ...base.properties, summary: true } })).toBe(false)
    expect(isProjectDisplayDefault({ ...base, query: "x", filters: filterOf({ field: "lead", op: "is", value: "林" }) })).toBe(true)
    const reset = resetProjectDisplay(tuned)
    expect(reset).toMatchObject({
      id: tuned.id, name: tuned.name, type: "list", groupBy: "none", subGroupBy: "none", sort: "manual", sortDir: "asc",
      showArchived: false, showEmptyGroups: false, compact: false, query: "风险", filters: filterOf({ field: "health", op: "is", value: "at-risk" }),
    })
    expect(isProjectDisplayDefault(reset)).toBe(true)
  })

  it("duplicates, selects, patches, renames and deletes personal views without deleting the built-in view", () => {
    let state: ProjectViewState = defaultProjectViewState("全部项目")
    state = duplicateProjectView(state, state.activeId, "copy-1", "风险视图")
    expect(state.activeId).toBe("copy-1")
    expect(state.views.map(entry => entry.name)).toEqual(["全部项目", "风险视图"])
    expect(state.views[1]?.builtin).toBeUndefined()
    state = patchProjectView(state, "copy-1", { type: "board", groupBy: "health", showArchived: true, filters: filterOf({ field: "health", op: "is", value: "at-risk" }) })
    expect(activeProjectView(state)).toMatchObject({ type: "board", groupBy: "health", showArchived: true, filters: { logic: "and", conditions: [{ field: "health", op: "is", value: "at-risk" }] } })
    state = renameProjectView(state, "copy-1", "  风险看板  ")
    expect(activeProjectView(state).name).toBe("风险看板")
    expect(renameProjectView(state, "copy-1", "   ")).toEqual(state)
    state = selectProjectView(state, PROJECT_VIEW_BUILTIN_ID)
    expect(state.activeId).toBe(PROJECT_VIEW_BUILTIN_ID)
    expect(selectProjectView(state, "missing")).toEqual(state)
    expect(deleteProjectView(state, PROJECT_VIEW_BUILTIN_ID)).toEqual(state)
    state = selectProjectView(state, "copy-1")
    state = deleteProjectView(state, "copy-1")
    expect(state.views.map(entry => entry.id)).toEqual([PROJECT_VIEW_BUILTIN_ID])
    expect(state.activeId).toBe(PROJECT_VIEW_BUILTIN_ID)
  })

  it("allocates collision-free default names after renames and deletions", () => {
    const format = (index: number): string => `视图 ${String(index)}`
    expect(nextProjectViewName([{ name: "全部项目" }], format)).toBe("视图 2")
    expect(nextProjectViewName([{ name: "全部项目" }, { name: "视图 2" }], format)).toBe("视图 3")
    expect(nextProjectViewName([{ name: "全部项目" }, { name: "视图 3" }], format)).toBe("视图 4")
    expect(nextProjectViewName([{ name: "全部项目" }, { name: "视图 3" }, { name: "视图 4" }], format)).toBe("视图 5")
  })

  it("persists under its own versioned key and re-validates corrupted or legacy data", () => {
    const memory = new Map<string, string>()
    const storage = { getItem: (key: string) => memory.get(key) ?? null, setItem: (key: string, value: string) => { memory.set(key, value) } }
    let state = defaultProjectViewState("全部项目")
    state = duplicateProjectView(state, state.activeId, "v2", "交付")
    state = patchProjectView(state, "v2", { type: "timeline", sort: "target", compact: true, query: "PRJ", filters: filterOf({ field: "status", op: "is", value: "active" }, { field: "lead", op: "is", value: "林" }) })
    state = patchProjectView(state, "v2", { properties: { ...activeProjectView(state).properties, summary: true } })
    saveProjectViewState(storage, state)
    expect(memory.has(PROJECT_VIEW_STORAGE_KEY)).toBe(true)
    expect(loadProjectViewState(storage, "ignored")).toEqual(state)
    memory.set(PROJECT_VIEW_STORAGE_KEY, "{bad json")
    expect(loadProjectViewState(storage, "全部项目")).toEqual(defaultProjectViewState("全部项目"))
    memory.set(PROJECT_VIEW_STORAGE_KEY, JSON.stringify({ views: [{ id: "x", name: "X", type: "hacked", groupBy: "weird", sort: "bogus", filters: { status: 7 } }], activeId: "missing" }))
    const recovered = loadProjectViewState(storage, "全部项目")
    expect(recovered.views.map(entry => entry.id)).toEqual([PROJECT_VIEW_BUILTIN_ID, "x"])
    expect(recovered.activeId).toBe(PROJECT_VIEW_BUILTIN_ID)
    expect(recovered.views[1]).toMatchObject({ type: "list", groupBy: "none", sort: "manual", sortDir: "asc", filters: EMPTY_PROJECT_FILTERS, query: "" })
    expect(recovered.views[1]?.properties.summary).toBe(false)
    // Older saved views keep their explicit properties, except the summary row content that became an opt-in column.
    memory.set(PROJECT_VIEW_STORAGE_KEY, JSON.stringify({ views: [{ id: "legacy-props", name: "旧属性", properties: { summary: true, milestones: false, progress: false } }], activeId: "legacy-props" }))
    const legacyProps = loadProjectViewState(storage, "全部项目").views.find(entry => entry.id === "legacy-props")
    expect(legacyProps?.properties).toMatchObject({ summary: false, milestones: false, progress: false, health: true })
    expect(legacyProps?.propertiesVersion).toBe(2)
    expect(loadProjectViewState(undefined, "全部项目").views).toHaveLength(1)
  })
})

describe("project filters, sorting, grouping", () => {
  it("filters archived visibility, structured fields and text query", () => {
    expect(filterProjects(ALL, view()).map(entry => entry.id)).toEqual(["PRJ-1", "PRJ-2", "PRJ-4"])
    expect(filterProjects(ALL, view({ showArchived: true })).map(entry => entry.id)).toEqual(["PRJ-1", "PRJ-2", "PRJ-3", "PRJ-4"])
    const result = filterProjects(ALL, view({ filters: filterOf({ field: "status", op: "is", value: "active" }) })).map(entry => entry.id)
    expect(result).toEqual(["PRJ-1"])
    expect(filterProjects(ALL, view({ showArchived: true, filters: filterOf({ field: "priority", op: "is", value: "none" }) })).map(entry => entry.id)).toEqual(["PRJ-3"])
    expect(filterProjects(ALL, view({ filters: filterOf({ field: "lead", op: "is", value: "林" }) })).map(entry => entry.id)).toEqual(["PRJ-1"])
    expect(filterProjects(ALL, view({ filters: filterOf({ field: "label", op: "is", value: "知识" }) })).map(entry => entry.id)).toEqual(["PRJ-2"])
    expect(filterProjects(ALL, view({ filters: filterOf({ field: "health", op: "is", value: "on-track" }) })).map(entry => entry.id)).toEqual(["PRJ-2"])
    expect(filterProjects(ALL, view({ filters: filterOf({ field: "health", op: "is", value: "unreported" }) })).map(entry => entry.id)).toEqual(["PRJ-4"])
    // Condition rows combine with all/any logic and can target archived state directly.
    expect(filterProjects(ALL, view({ filters: { logic: "or", conditions: [
      { field: "status", op: "is", value: "active" },
      { field: "priority", op: "is", value: "none" },
    ] }, showArchived: true })).map(entry => entry.id)).toEqual(["PRJ-1", "PRJ-3"])
    expect(filterProjects(ALL, view({ filters: filterOf({ field: "archived", op: "is", value: "archived" }) })).map(entry => entry.id)).toEqual(["PRJ-3"])
    expect(filterProjects(ALL, view({ showArchived: true, filters: filterOf({ field: "archived", op: "is_not", value: "archived" }) })).map(entry => entry.id)).toEqual(["PRJ-1", "PRJ-2", "PRJ-4"])
    expect(filterProjects(ALL, view({ filters: filterOf({ field: "lead", op: "is_empty" }) })).map(entry => entry.id)).toEqual(["PRJ-4"])
    expect(filterProjects(ALL, view({ showArchived: true, filters: filterOf({ field: "label", op: "is_empty" }) })).map(entry => entry.id)).toEqual(["PRJ-3"])
    expect(filterProjects(ALL, view({ query: " 客户端 " })).map(entry => entry.id)).toEqual(["PRJ-1"])
    expect(filterProjects(ALL, view({ query: "p4" })).map(entry => entry.id)).toEqual(["PRJ-4"])
    expect(filterProjects(ALL, view({ query: "does-not-exist" })).map(entry => entry.id)).toEqual([])
    expect(filterProjects(ALL, view({ query: "维护" })).map(entry => entry.id)).toEqual(["PRJ-4"])
  })

  it("sorts priority, target date (undated last), health risk, title and updated time with stable ties", () => {
    expect(sortProjects(ALL, view({ sort: "priority" })).map(entry => entry.id)).toEqual(["PRJ-2", "PRJ-1", "PRJ-4", "PRJ-3"])
    expect(sortProjects(ALL, view({ sort: "priority", sortDir: "desc" })).map(entry => entry.id)).toEqual(["PRJ-3", "PRJ-4", "PRJ-1", "PRJ-2"])
    expect(sortProjects(ALL, view({ sort: "target" })).map(entry => entry.id)).toEqual(["PRJ-2", "PRJ-1", "PRJ-3", "PRJ-4"])
    expect(sortProjects(ALL, view({ sort: "target", sortDir: "desc" })).map(entry => entry.id)).toEqual(["PRJ-1", "PRJ-2", "PRJ-3", "PRJ-4"])
    expect(sortProjects(ALL, view({ sort: "health" })).map(entry => entry.id)).toEqual(["PRJ-1", "PRJ-2", "PRJ-3", "PRJ-4"])
    expect(sortProjects(ALL, view({ sort: "health", sortDir: "desc" })).map(entry => entry.id)).toEqual(["PRJ-3", "PRJ-4", "PRJ-2", "PRJ-1"])
    expect(sortProjects(ALL, view({ sort: "updated", sortDir: "desc" })).map(entry => entry.id)).toEqual(["PRJ-3", "PRJ-1", "PRJ-4", "PRJ-2"])
    expect(sortProjects(ALL, view({ sort: "title" })).map(entry => entry.id)).toEqual(["PRJ-1", "PRJ-3", "PRJ-2", "PRJ-4"])
    expect(sortProjects(ALL, view({ sort: "title", sortDir: "desc" })).map(entry => entry.id)).toEqual(["PRJ-4", "PRJ-2", "PRJ-3", "PRJ-1"])
    expect(sortProjects(ALL, view({ sort: "manual" })).map(entry => entry.id)).toEqual(ALL.map(entry => entry.id))
  })

  it("groups by status/priority/health/lead/label/none with empty group support", () => {
    expect(projectGroupValue(ALL[3]!, "health")).toBe(PROJECT_GROUP_NONE)
    expect(projectGroupValue(ALL[3]!, "lead")).toBe(PROJECT_GROUP_NONE)
    const whole = groupProjects(ALL, { groupBy: "none", showEmptyGroups: false })
    expect(whole.map(group => group.key)).toEqual([""])
    expect(groupProjects([], { groupBy: "none", showEmptyGroups: true })).toEqual([])
    const status = groupProjects(ALL, { groupBy: "status", showEmptyGroups: false })
    expect(status.map(group => [group.key, group.projects.length])).toEqual([["planned", 1], ["active", 1], ["paused", 1], ["completed", 1]])
    expect(groupProjects(ALL, { groupBy: "status", showEmptyGroups: true }).map(group => group.key)).toEqual(["planned", "active", "paused", "completed", "canceled", "archived"])
    expect(groupProjects(ALL, { groupBy: "health", showEmptyGroups: false }).map(group => [group.key, group.projects.length])).toEqual([["on-track", 1], ["at-risk", 1], [PROJECT_GROUP_NONE, 2]])
    expect(groupProjects(ALL, { groupBy: "priority", showEmptyGroups: false }).map(group => group.key)).toEqual(["p0", "p1", "p2", "none"])
    expect(groupProjects(ALL, { groupBy: "lead", showEmptyGroups: false }).map(group => group.key)).toEqual(["我", "林", PROJECT_GROUP_NONE])
    expect(groupProjects(ALL, { groupBy: "label", showEmptyGroups: false }).map(group => [group.key, group.projects.length])).toEqual([["客户端", 1], ["知识", 1], ["维护", 1], [PROJECT_GROUP_NONE, 1]])
    // Sub-grouping splits each top group; an ungrouped top level promotes the subgroup.
    const nested = projectGroupNodes(ALL, { groupBy: "status", subGroupBy: "priority", showEmptyGroups: false })
    expect(nested.find(group => group.key === "active")?.subgroups?.map(group => group.key)).toEqual(["p1"])
    expect(projectGroupNodes(ALL, { groupBy: "none", subGroupBy: "priority", showEmptyGroups: false }).map(group => group.key)).toEqual(["p0", "p1", "p2", "none"])
    expect(projectGroupNodes(ALL, { groupBy: "none", subGroupBy: "none", showEmptyGroups: false }).map(group => group.key)).toEqual([""])
  })

  it("stores one personal default view and opens it on the next mount", () => {
    let state = defaultProjectViewState("全部项目")
    state = duplicateProjectView(state, state.activeId, "copy-1", "风险视图")
    state = setDefaultProjectView(state, "copy-1")
    const memory = new Map<string, string>()
    const storage = { getItem: (key: string) => memory.get(key) ?? null, setItem: (key: string, value: string) => { memory.set(key, value) } }
    saveProjectViewState(storage, selectProjectView(state, PROJECT_VIEW_BUILTIN_ID))
    const loaded = loadProjectViewState(storage, "全部项目")
    expect(loaded.defaultViewId).toBe("copy-1")
    expect(loaded.activeId).toBe("copy-1")
    const removed = deleteProjectView(state, "copy-1")
    expect(removed.defaultViewId).toBe(PROJECT_VIEW_BUILTIN_ID)
    expect(setDefaultProjectView(state, "missing")).toEqual(state)
  })

  it("keeps timeline geometry out of view shaping", () => {
    expect(projectProgressPercent(ALL[0]!.progress)).toBeNull()
    expect(projectProgressPercent({ ...ALL[0]!.progress!, progress: 0.4444 })).toBe(44)
  })

  it("persists timeline settings with defaults for older saved views", () => {
    const base = defaultProjectView("全部项目")
    expect(base.timeline).toEqual({ zoom: 5, showHead: true, showToday: true, showMilestones: true, showUnscheduled: true, columns: DEFAULT_PROJECT_TIMELINE_COLUMNS })
    const tuned = view({ type: "timeline", timeline: { ...base.timeline, zoom: 1.6, showHead: false, showToday: false, showMilestones: false, showUnscheduled: true } })
    expect(isProjectDisplayDefault(tuned)).toBe(false)
    expect(isProjectDisplayDefault({ ...base, properties: { ...base.properties, summary: true } })).toBe(false)
    expect(isProjectDisplayDefault({ ...base, query: "x", filters: filterOf({ field: "lead", op: "is", value: "林" }) })).toBe(true)
    expect(resetProjectDisplay(tuned).timeline).toEqual(base.timeline)
    const memory = new Map<string, string>()
    const storage = { getItem: (key: string) => memory.get(key) ?? null, setItem: (key: string, value: string) => { memory.set(key, value) } }
    let state = defaultProjectViewState("全部项目")
    state = patchProjectView(state, state.activeId, { type: "timeline", timeline: { ...base.timeline, zoom: 0.5, showHead: false } })
    saveProjectViewState(storage, state)
    expect(loadProjectViewState(storage, "全部项目")).toEqual(state)
    // A view saved before timeline options existed falls back to the defaults; legacy preset names map to pixels per day.
    memory.set(PROJECT_VIEW_STORAGE_KEY, JSON.stringify({ views: [{ id: "legacy", name: "旧视图", type: "timeline", groupBy: "status", timeline: { zoom: "year" } }], activeId: "legacy" }))
    const legacy = loadProjectViewState(storage, "全部项目")
    expect(legacy.views.find(entry => entry.id === "legacy")?.timeline).toEqual({ ...base.timeline, zoom: 0.5 })
    expect(legacy.views.find(entry => entry.id === "legacy")?.type).toBe("timeline")
  })
})
