/**
 * Saved project views and pure list/board/timeline shaping.
 *
 * A project view is a personal filter/lens stored in localStorage under a
 * versioned key: it never owns projects or writes to the server. Filtering,
 * sorting and grouping are pure so the list, board and timeline all consume the
 * same ordered projects.
 *
 * @module @matter/ui-matter/client/project-views
 */

import type { ProjectDto, ProjectProgressDto } from "./contract/index.ts"

/** Shape a project view renders as. */
export type ProjectViewType = "list" | "board" | "timeline"

/** Field projects group by in list/board. */
export type ProjectGroupBy = "status" | "lead" | "priority" | "health" | "label" | "none"

/** Sort key for projects. */
export type ProjectSort = "manual" | "priority" | "target" | "health" | "updated" | "title"

/** Sort direction. */
export type ProjectSortDirection = "asc" | "desc"

/** Filters applied before sorting and grouping; `all` means no restriction. */
export interface ProjectFilters {
  readonly status: string
  readonly priority: string
  readonly lead: string
  readonly label: string
  readonly health: string
}

/** One saved project view configuration. */
export interface ProjectViewConfig {
  readonly id: string
  readonly name: string
  readonly builtin?: boolean
  readonly type: ProjectViewType
  readonly groupBy: ProjectGroupBy
  readonly sort: ProjectSort
  readonly sortDir: ProjectSortDirection
  readonly showArchived: boolean
  readonly showEmptyGroups: boolean
  readonly compact: boolean
  readonly filters: ProjectFilters
  readonly query: string
}

/** Saved views and the active tab. */
export interface ProjectViewState {
  readonly views: readonly ProjectViewConfig[]
  readonly activeId: string
}

/** Versioned localStorage key. */
export const PROJECT_VIEW_STORAGE_KEY = "matter.projects.views.v1"

/** Built-in view id. */
export const PROJECT_VIEW_BUILTIN_ID = "all-projects"

/** Empty filters. */
export const EMPTY_PROJECT_FILTERS: ProjectFilters = { status: "all", priority: "all", lead: "", label: "", health: "all" }

/** Allowed view types. */
export const PROJECT_VIEW_TYPES: readonly ProjectViewType[] = ["list", "board", "timeline"]

/** Allowed grouping fields. */
export const PROJECT_GROUP_BYS: readonly ProjectGroupBy[] = ["status", "lead", "priority", "health", "label", "none"]

/** Allowed sort fields. */
export const PROJECT_SORTS: readonly ProjectSort[] = ["manual", "priority", "target", "health", "updated", "title"]

/** Build the built-in default project view. */
export function defaultProjectView(name: string): ProjectViewConfig {
  return {
    id: PROJECT_VIEW_BUILTIN_ID,
    name,
    builtin: true,
    type: "list",
    groupBy: "none",
    sort: "manual",
    sortDir: "asc",
    showArchived: false,
    showEmptyGroups: false,
    compact: false,
    filters: EMPTY_PROJECT_FILTERS,
    query: "",
  }
}

/** Build default state with only the built-in view. */
export function defaultProjectViewState(name: string): ProjectViewState {
  return { views: [defaultProjectView(name)], activeId: PROJECT_VIEW_BUILTIN_ID }
}

/** Active view of a state, falling back to the first view. */
export function activeProjectView(state: ProjectViewState): ProjectViewConfig {
  return state.views.find(view => view.id === state.activeId) ?? state.views[0] ?? defaultProjectView("All")
}

/** Patch one view's settings. */
export function patchProjectView(
  state: ProjectViewState,
  id: string,
  patch: Partial<Omit<ProjectViewConfig, "id" | "name" | "builtin">>,
): ProjectViewState {
  return { ...state, views: state.views.map(view => view.id === id ? { ...view, ...patch } : view) }
}

/** Switch active view when it exists. */
export function selectProjectView(state: ProjectViewState, id: string): ProjectViewState {
  return state.views.some(view => view.id === id) ? { ...state, activeId: id } : state
}

/** Rename a view, rejecting blank names. */
export function renameProjectView(state: ProjectViewState, id: string, name: string): ProjectViewState {
  const trimmed = name.trim()
  if (trimmed === "") return state
  return { ...state, views: state.views.map(view => view.id === id ? { ...view, name: trimmed } : view) }
}

/** Duplicate a view from its current settings and activate the copy. */
export function duplicateProjectView(state: ProjectViewState, sourceId: string, newId: string, name: string): ProjectViewState {
  const source = state.views.find(view => view.id === sourceId)
  if (source === undefined) return state
  const copy: ProjectViewConfig = { ...source, id: newId, name, builtin: undefined } as ProjectViewConfig
  const clean: ProjectViewConfig = { id: newId, name, ...stripBuiltin(copy) }
  return { views: [...state.views, clean], activeId: newId }
}

/** Remove optional builtin marker from a copy. */
function stripBuiltin(view: ProjectViewConfig): Omit<ProjectViewConfig, "id" | "name"> {
  return {
    type: view.type, groupBy: view.groupBy, sort: view.sort, sortDir: view.sortDir,
    showArchived: view.showArchived, showEmptyGroups: view.showEmptyGroups, compact: view.compact,
    filters: view.filters, query: view.query,
  }
}

/** Delete one non-builtin view, keeping at least the built-in view. */
export function deleteProjectView(state: ProjectViewState, id: string): ProjectViewState {
  const target = state.views.find(view => view.id === id)
  if (target === undefined || target.builtin === true || state.views.length <= 1) return state
  const views = state.views.filter(view => view.id !== id)
  const activeId = state.activeId === id ? (views.find(view => view.builtin === true)?.id ?? views[0]?.id ?? PROJECT_VIEW_BUILTIN_ID) : state.activeId
  return { views, activeId }
}

/** Whether a project counts as archived for view visibility. */
export function isProjectArchived(project: ProjectDto): boolean {
  return project.archivedAt !== undefined || project.status === "archived"
}

/** Filter projects by archived visibility, structured filters and text query. */
export function filterProjects(projects: readonly ProjectDto[], view: ProjectViewConfig): readonly ProjectDto[] {
  const query = view.query.trim().toLowerCase()
  return projects.filter((project) => {
    if (!view.showArchived && isProjectArchived(project)) return false
    const filters = view.filters
    if (filters.status !== "all" && project.status !== filters.status) return false
    if (filters.priority !== "all" && (project.priority ?? "none") !== filters.priority) return false
    if (filters.lead.trim() !== "" && !(project.leadId ?? "").toLowerCase().includes(filters.lead.trim().toLowerCase())) return false
    if (filters.label.trim() !== "" && !(project.labels ?? []).some(label => label.toLowerCase().includes(filters.label.trim().toLowerCase()))) return false
    if (filters.health !== "all") {
      if (filters.health === "unreported") {
        if (project.health !== undefined) return false
      } else if (project.health !== filters.health) return false
    }
    if (query !== "") {
      const haystack = [
        project.id, project.key, project.title, project.leadId ?? "", project.health ?? "",
        ...(project.labels ?? []), ...(project.memberIds ?? []),
      ].join(" ").toLowerCase()
      if (!haystack.includes(query)) return false
    }
    return true
  })
}

/** Priority rank, highest urgency first. */
function priorityRank(priority: string | undefined): number {
  switch (priority) {
    case "p0": return 0
    case "p1": return 1
    case "p2": return 2
    case "p3": return 3
    default: return 4
  }
}

/** Health risk rank, most concerning first; unreported last. */
function healthRank(health: string | undefined): number {
  switch (health) {
    case "off-track": return 0
    case "at-risk": return 1
    case "on-track": return 2
    default: return 3
  }
}

/** Civil date as UTC day number for ordering. */
function dayOf(date: string | undefined): number | undefined {
  if (date === undefined) return undefined
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date)
  if (match === null) return undefined
  return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) / 86_400_000
}

/** Sort projects by the view's key and direction; ties keep stable id order. */
export function sortProjects(projects: readonly ProjectDto[], view: Pick<ProjectViewConfig, "sort" | "sortDir">): readonly ProjectDto[] {
  if (view.sort === "manual") return [...projects]
  const direction = view.sortDir === "desc" ? -1 : 1
  const compareText = (a: string, b: string): number => a.localeCompare(b, undefined, { sensitivity: "base" })
  const compare = (a: ProjectDto, b: ProjectDto): number => {
    let result = 0
    switch (view.sort) {
      case "title": result = compareText(a.title, b.title); break
      case "priority": result = priorityRank(a.priority) - priorityRank(b.priority); break
      case "target": {
        const left = dayOf(a.targetDate)
        const right = dayOf(b.targetDate)
        if (left === undefined && right === undefined) result = 0
        else if (left === undefined) return 1
        else if (right === undefined) return -1
        else result = left - right
        break
      }
      case "health": result = healthRank(a.health) - healthRank(b.health); break
      case "updated": result = a.updatedAt - b.updatedAt; break
      case "manual": result = 0; break
    }
    if (result !== 0) return result * direction
    return a.id.localeCompare(b.id)
  }
  return [...projects].sort(compare)
}

/** Filter + sort in one call. */
export function shapeProjects(projects: readonly ProjectDto[], view: ProjectViewConfig): readonly ProjectDto[] {
  return sortProjects(filterProjects(projects, view), view)
}

/** Group value used for missing lead/label/health. */
export const PROJECT_GROUP_NONE = "__none"

/** Known group keys in display order for the chosen field. */
export function projectGroupKeys(groupBy: ProjectGroupBy): readonly string[] {
  switch (groupBy) {
    case "status": return ["planned", "active", "paused", "completed", "canceled", "archived"]
    case "priority": return ["p0", "p1", "p2", "p3", "none"]
    case "health": return ["on-track", "at-risk", "off-track", PROJECT_GROUP_NONE]
    case "lead": return [PROJECT_GROUP_NONE]
    case "label": return [PROJECT_GROUP_NONE]
    case "none": return [""]
  }
}

/** Group key of one project for a grouping field. */
export function projectGroupValue(project: ProjectDto, groupBy: ProjectGroupBy): string {
  switch (groupBy) {
    case "status": return project.status
    case "priority": return project.priority ?? "none"
    case "health": return project.health ?? PROJECT_GROUP_NONE
    case "lead": return project.leadId ?? PROJECT_GROUP_NONE
    case "label": return project.labels?.[0] ?? PROJECT_GROUP_NONE
    case "none": return ""
  }
}

/** One project group. */
export interface ProjectGroup {
  readonly key: string
  readonly projects: readonly ProjectDto[]
}

/** Group already-shaped projects, with known ordering and optional empty groups. */
export function groupProjects(projects: readonly ProjectDto[], view: Pick<ProjectViewConfig, "groupBy" | "showEmptyGroups">): readonly ProjectGroup[] {
  const buckets = new Map<string, ProjectDto[]>()
  for (const project of projects) {
    const key = projectGroupValue(project, view.groupBy)
    const bucket = buckets.get(key)
    if (bucket === undefined) buckets.set(key, [project])
    else bucket.push(project)
  }
  if (view.groupBy === "none") return projects.length === 0 ? [] : [{ key: "", projects: [...projects] }]
  const known = projectGroupKeys(view.groupBy)
  const keys: string[] = []
  if (view.groupBy === "lead" || view.groupBy === "label") {
    const observed = [...buckets.keys()].filter(key => key !== PROJECT_GROUP_NONE).sort((a, b) => a.localeCompare(b))
    keys.push(...observed)
    if (view.showEmptyGroups || buckets.has(PROJECT_GROUP_NONE)) keys.push(PROJECT_GROUP_NONE)
  } else {
    for (const key of known) {
      if (bucketVisible(view.showEmptyGroups, buckets, key)) keys.push(key)
    }
    for (const key of [...buckets.keys()].sort()) if (!keys.includes(key)) keys.push(key)
  }
  return keys.map(key => ({ key, projects: buckets.get(key) ?? [] }))
}

/** Whether a known group key should appear. */
function bucketVisible(showEmpty: boolean, buckets: Map<string, ProjectDto[]>, key: string): boolean {
  return showEmpty || (buckets.get(key)?.length ?? 0) > 0
}

/** Timeline bounds in whole UTC days. */
export interface ProjectTimelineBounds {
  readonly minDay: number
  readonly maxDay: number
}

/** Earliest plan start and latest plan target across dated projects. */
export function projectTimelineBounds(projects: readonly ProjectDto[]): ProjectTimelineBounds | undefined {
  let minDay: number | undefined
  let maxDay: number | undefined
  for (const project of projects) {
    const start = dayOf(project.startDate) ?? dayOf(project.targetDate)
    const target = dayOf(project.targetDate) ?? dayOf(project.startDate)
    if (start === undefined || target === undefined) continue
    minDay = minDay === undefined ? Math.min(start, target) : Math.min(minDay, start, target)
    maxDay = maxDay === undefined ? Math.max(start, target) : Math.max(maxDay, start, target)
  }
  if (minDay === undefined || maxDay === undefined) return undefined
  return { minDay, maxDay }
}

/** Position of one project bar in percent of the timeline range; undefined when undated. */
export function projectTimelineBar(project: ProjectDto, bounds: ProjectTimelineBounds): { readonly left: number; readonly width: number } | undefined {
  const start = dayOf(project.startDate) ?? dayOf(project.targetDate)
  const target = dayOf(project.targetDate) ?? dayOf(project.startDate)
  if (start === undefined || target === undefined) return undefined
  const span = Math.max(1, bounds.maxDay - bounds.minDay + 1)
  const from = Math.min(start, target)
  const to = Math.max(start, target)
  const rawLeft = Math.max(0, Math.min(100, ((from - bounds.minDay) / span) * 100))
  const rawWidth = ((to - from + 1) / span) * 100
  const width = Math.max(2, Math.min(100, rawWidth))
  // Keep the minimum-width sliver inside the right edge by shifting it left.
  const left = Math.max(0, Math.min(rawLeft, 100 - width))
  return { left, width }
}

/** Progress percent rounded, or null when scope is zero. */
export function projectProgressPercent(progress: ProjectProgressDto | undefined): number | null {
  if (progress === undefined || progress.progress === null) return null
  return Math.round(progress.progress * 100)
}

/** Whether a view's display settings differ from the built-in defaults. */
export function isProjectDisplayDefault(view: ProjectViewConfig): boolean {
  return view.type === "list"
    && view.groupBy === "none"
    && view.sort === "manual"
    && view.sortDir === "asc"
    && !view.showArchived
    && !view.showEmptyGroups
    && !view.compact
}

/** Default sort direction when picking a project sort field. */
export function defaultProjectSortDir(sort: ProjectSort): ProjectSortDirection {
  // Health rank is worst-first (off-track < at-risk < on-track < unreported), so ascending is risk-first.
  return sort === "updated" ? "desc" : "asc"
}

/** Next unused default view name, matching the issue toolbar's collision-free numbering. */
export function nextProjectViewName(views: readonly Pick<ProjectViewConfig, "name">[], format: (index: number) => string): string {
  let index = views.length + 1
  let name = format(index)
  while (views.some(view => view.name === name)) {
    index += 1
    name = format(index)
  }
  return name
}

/** Reset display settings while preserving the view's identity, filters and search. */
export function resetProjectDisplay(view: ProjectViewConfig): ProjectViewConfig {
  return {
    ...view,
    type: "list",
    groupBy: "none",
    sort: "manual",
    sortDir: "asc",
    showArchived: false,
    showEmptyGroups: false,
    compact: false,
  }
}

/** Parse persisted state re-validating every field; corrupt entries become the default view. */
export function loadProjectViewState(storage: Pick<Storage, "getItem"> | undefined, fallbackName: string): ProjectViewState {
  const fallback = defaultProjectViewState(fallbackName)
  if (storage === undefined) return fallback
  try {
    const raw = storage.getItem(PROJECT_VIEW_STORAGE_KEY)
    if (raw === null) return fallback
    const parsed: unknown = JSON.parse(raw)
    if (parsed === null || typeof parsed !== "object") return fallback
    const record = parsed as Record<string, unknown>
    const rawViews = record["views"]
    if (!Array.isArray(rawViews)) return fallback
    const views: ProjectViewConfig[] = []
    for (const item of rawViews) {
      const view = parseView(item)
      if (view !== undefined && !views.some(existing => existing.id === view.id)) views.push(view)
    }
    if (!views.some(view => view.builtin === true)) views.unshift(defaultProjectView(fallbackName))
    const activeId = typeof record["activeId"] === "string" && views.some(view => view.id === record["activeId"]) ? record["activeId"] : views[0]!.id
    return { views, activeId }
  } catch {
    return fallback
  }
}

/** Validate one stored view. */
function parseView(item: unknown): ProjectViewConfig | undefined {
  if (item === null || typeof item !== "object") return undefined
  const raw = item as Record<string, unknown>
  if (typeof raw["id"] !== "string" || raw["id"] === "" || typeof raw["name"] !== "string" || raw["name"].trim() === "") return undefined
  const filtersRaw = raw["filters"] !== null && typeof raw["filters"] === "object" ? raw["filters"] as Record<string, unknown> : {}
  const text = (key: string): string => typeof filtersRaw[key] === "string" ? filtersRaw[key] as string : ""
  return {
    id: raw["id"],
    name: raw["name"],
    ...(raw["builtin"] === true ? { builtin: true } : {}),
    type: PROJECT_VIEW_TYPES.includes(raw["type"] as never) ? raw["type"] as ProjectViewType : "list",
    groupBy: PROJECT_GROUP_BYS.includes(raw["groupBy"] as never) ? raw["groupBy"] as ProjectGroupBy : "none",
    sort: PROJECT_SORTS.includes(raw["sort"] as never) ? raw["sort"] as ProjectSort : "manual",
    sortDir: raw["sortDir"] === "desc" ? "desc" : "asc",
    showArchived: raw["showArchived"] === true,
    showEmptyGroups: raw["showEmptyGroups"] === true,
    compact: raw["compact"] === true,
    filters: {
      status: text("status") || "all",
      priority: text("priority") || "all",
      lead: text("lead"),
      label: text("label"),
      health: text("health") || "all",
    },
    query: typeof raw["query"] === "string" ? raw["query"] : "",
  }
}

/** Persist state; storage failures are ignored (the view still works in memory). */
export function saveProjectViewState(storage: Pick<Storage, "setItem"> | undefined, state: ProjectViewState): void {
  if (storage === undefined) return
  try {
    storage.setItem(PROJECT_VIEW_STORAGE_KEY, JSON.stringify(state))
  } catch {
    // Quota or private-mode failures leave the in-memory view intact.
  }
}

/** Create a DOM-free storage view over a Storage-like object; returns undefined when unavailable. */
export function browserProjectViewStorage(): Storage | undefined {
  try {
    return typeof globalThis.localStorage === "undefined" ? undefined : globalThis.localStorage
  } catch {
    return undefined
  }
}
