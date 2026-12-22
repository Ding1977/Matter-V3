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
import { VIEW_TYPES, type ViewType } from "@matter/vocab"
import {
  DEFAULT_TIMELINE_ZOOM,
  TIMELINE_ZOOMS,
  civilDay,
  type TimelineZoom,
} from "./timeline-model.ts"

/** Shape a project view renders as. */
export type ProjectViewType = ViewType

/** Timeline-specific display choices persisted inside a saved project view. */
export interface ProjectTimelineSettings {
  /** Scale density: day, month, quarter, half-year or year. */
  readonly zoom: TimelineZoom
  /** Whether the left row-head column is visible. */
  readonly showHead: boolean
  /** Whether the today line is drawn. */
  readonly showToday: boolean
  /** Whether project milestone diamonds are drawn. */
  readonly showMilestones: boolean
  /** Whether undated projects stay visible in the unscheduled drawer. */
  readonly showUnscheduled: boolean
}

/** Default timeline settings, applied to views saved before timeline options existed. */
export const DEFAULT_PROJECT_TIMELINE_SETTINGS: ProjectTimelineSettings = {
  zoom: DEFAULT_TIMELINE_ZOOM,
  showHead: true,
  showToday: true,
  showMilestones: true,
  showUnscheduled: true,
}

function sameTimelineSettings(left: ProjectTimelineSettings, right: ProjectTimelineSettings): boolean {
  return left.zoom === right.zoom
    && left.showHead === right.showHead
    && left.showToday === right.showToday
    && left.showMilestones === right.showMilestones
    && left.showUnscheduled === right.showUnscheduled
}

/** Field projects group by in list/board. */
export type ProjectGroupBy = "status" | "lead" | "priority" | "health" | "label" | "none"

/** Sort key for projects. */
export type ProjectSort = "manual" | "priority" | "target" | "health" | "updated" | "created" | "title"

/** Sort direction. */
export type ProjectSortDirection = "asc" | "desc"

/** Display field toggled on project list columns, rows and board cards. */
export type ProjectDisplayProperty =
  | "milestones"
  | "summary"
  | "priority"
  | "status"
  | "health"
  | "lead"
  | "members"
  | "start"
  | "target"
  | "created"
  | "progress"
  | "labels"

/** Visibility switch per project display property. */
export interface ProjectDisplayProperties {
  readonly milestones: boolean
  readonly summary: boolean
  readonly priority: boolean
  readonly status: boolean
  readonly health: boolean
  readonly lead: boolean
  readonly members: boolean
  readonly start: boolean
  readonly target: boolean
  readonly created: boolean
  readonly progress: boolean
  readonly labels: boolean
}

/** Display property order in the display popover and list column renderer. */
export const PROJECT_DISPLAY_PROPERTIES: readonly ProjectDisplayProperty[] = [
  "milestones",
  "summary",
  "priority",
  "status",
  "health",
  "lead",
  "members",
  "start",
  "target",
  "created",
  "progress",
  "labels",
]

/** Default visibility: every project property is shown. */
export const DEFAULT_PROJECT_PROPERTIES: ProjectDisplayProperties = {
  milestones: true,
  summary: true,
  priority: true,
  status: true,
  health: true,
  lead: true,
  members: true,
  start: true,
  target: true,
  created: true,
  progress: true,
  labels: true,
}

/** Filter field tested by one project condition row. */
export type ProjectFilterField = "status" | "priority" | "health" | "lead" | "label" | "archived"

/** Comparison one project filter condition applies. */
export type ProjectFilterOp = "is" | "is_not" | "is_empty" | "is_not_empty"

/** One project filter condition row. */
export interface ProjectFilterCondition {
  readonly field: ProjectFilterField
  readonly op: ProjectFilterOp
  readonly value?: string
}

/** Filters applied before sorting and grouping: condition rows combined with all/any. */
export interface ProjectFilters {
  readonly logic: "and" | "or"
  readonly conditions: readonly ProjectFilterCondition[]
}

/** Fields offered by the project condition-row filter panel, in display order. */
export const PROJECT_FILTER_FIELDS: readonly ProjectFilterField[] = ["status", "priority", "health", "lead", "label", "archived"]

/** Select field options resolved by the panel; all fields expose option rows. */
export function projectFilterFieldKind(_field: ProjectFilterField): "select" {
  return "select"
}

/** Operators offered for one project filter field. */
export function projectFilterOpsFor(field: ProjectFilterField): readonly ProjectFilterOp[] {
  return field === "archived" ? ["is", "is_not"] : ["is", "is_not", "is_empty", "is_not_empty"]
}

/** Initial operator for a new project condition row. */
export function defaultProjectFilterOp(_field: ProjectFilterField): ProjectFilterOp {
  return "is"
}

/** Dictionary key for one project filter field. */
export function projectFilterFieldLabelKey(field: ProjectFilterField): string {
  switch (field) {
    case "status": return "field_status"
    case "priority": return "field_priority"
    case "health": return "projectHealth"
    case "lead": return "projectLead"
    case "label": return "field_labels"
    case "archived": return "field_archived"
  }
}

/** Dictionary key for one project filter operator. */
export function projectFilterOpLabelKey(op: ProjectFilterOp): string {
  return `op_${op}`
}

/** One saved project view configuration. */
export interface ProjectViewConfig {
  readonly id: string
  readonly name: string
  readonly builtin?: boolean
  readonly type: ProjectViewType
  readonly groupBy: ProjectGroupBy
  readonly subGroupBy: ProjectGroupBy
  readonly sort: ProjectSort
  readonly sortDir: ProjectSortDirection
  readonly showArchived: boolean
  readonly showDeleted: boolean
  readonly showEmptyGroups: boolean
  readonly compact: boolean
  readonly timeline: ProjectTimelineSettings
  readonly properties: ProjectDisplayProperties
  readonly filters: ProjectFilters
  readonly query: string
}

/** Saved views and the active tab. */
export interface ProjectViewState {
  readonly views: readonly ProjectViewConfig[]
  readonly activeId: string
  /** Personal default view opened on mount. */
  readonly defaultViewId?: string
}

/** Versioned localStorage key. */
export const PROJECT_VIEW_STORAGE_KEY = "matter.projects.views.v1"

/** Built-in view id. */
export const PROJECT_VIEW_BUILTIN_ID = "all-projects"

/** Empty condition-row filter. */
export const EMPTY_PROJECT_FILTERS: ProjectFilters = { logic: "and", conditions: [] }

/** Allowed view types. */
export const PROJECT_VIEW_TYPES: readonly ProjectViewType[] = VIEW_TYPES

/** Allowed grouping fields. */
export const PROJECT_GROUP_BYS: readonly ProjectGroupBy[] = ["status", "lead", "priority", "health", "label", "none"]

/** Allowed sort fields. */
export const PROJECT_SORTS: readonly ProjectSort[] = ["manual", "priority", "target", "health", "updated", "created", "title"]

/** Build the built-in default project view. */
export function defaultProjectView(name: string): ProjectViewConfig {
  return {
    id: PROJECT_VIEW_BUILTIN_ID,
    name,
    builtin: true,
    type: "list",
    groupBy: "none",
    subGroupBy: "none",
    sort: "manual",
    sortDir: "asc",
    showArchived: false,
    showDeleted: false,
    showEmptyGroups: false,
    compact: false,
    timeline: DEFAULT_PROJECT_TIMELINE_SETTINGS,
    properties: DEFAULT_PROJECT_PROPERTIES,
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

/** Save one view as the personal default opened on the next mount. */
export function setDefaultProjectView(state: ProjectViewState, id: string): ProjectViewState {
  return state.views.some(view => view.id === id) ? { ...state, defaultViewId: id } : state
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
    type: view.type, groupBy: view.groupBy, subGroupBy: view.subGroupBy, sort: view.sort, sortDir: view.sortDir,
    showArchived: view.showArchived, showDeleted: view.showDeleted, showEmptyGroups: view.showEmptyGroups, compact: view.compact,
    timeline: { ...view.timeline },
    properties: { ...view.properties },
    filters: view.filters, query: view.query,
  }
}

/** Delete one non-builtin view, keeping at least the built-in view. */
export function deleteProjectView(state: ProjectViewState, id: string): ProjectViewState {
  const target = state.views.find(view => view.id === id)
  if (target === undefined || target.builtin === true || state.views.length <= 1) return state
  const views = state.views.filter(view => view.id !== id)
  const activeId = state.activeId === id ? (views.find(view => view.builtin === true)?.id ?? views[0]?.id ?? PROJECT_VIEW_BUILTIN_ID) : state.activeId
  const defaultViewId = state.defaultViewId === id ? (views.find(view => view.builtin === true)?.id ?? views[0]?.id) : state.defaultViewId
  return { views, activeId, ...(defaultViewId === undefined ? {} : { defaultViewId }) }
}

/** Whether a project counts as archived for view visibility. */
export function isProjectArchived(project: ProjectDto): boolean {
  return project.archivedAt !== undefined || project.status === "archived"
}

/** Evaluate one filter condition against one project. */
function projectConditionMatches(project: ProjectDto, condition: ProjectFilterCondition): boolean {
  const expected = condition.value ?? ""
  if (condition.field === "label") {
    const labels = project.labels ?? []
    switch (condition.op) {
      case "is": return labels.includes(expected)
      case "is_not": return !labels.includes(expected)
      case "is_empty": return labels.length === 0
      case "is_not_empty": return labels.length > 0
    }
  }
  const actual = condition.field === "status" ? project.status
    : condition.field === "priority" ? (project.priority ?? "none")
      : condition.field === "health" ? (project.health ?? "unreported")
        : condition.field === "lead" ? (project.leadId ?? "")
          : (isProjectArchived(project) ? "archived" : "active")
  switch (condition.op) {
    case "is": return actual === expected
    case "is_not": return actual !== expected
    case "is_empty": return actual === ""
    case "is_not_empty": return actual !== ""
  }
}

/** Filter projects by deleted visibility, condition rows and text query. */
export function filterProjects(projects: readonly ProjectDto[], view: ProjectViewConfig): readonly ProjectDto[] {
  const query = view.query.trim().toLowerCase()
  const conditions = view.filters.conditions
  const hasArchivedCondition = conditions.some(condition => condition.field === "archived")
  return projects.filter((project) => {
    if (project.deletedAt !== undefined && !view.showDeleted) return false
    if (!hasArchivedCondition && !view.showArchived && isProjectArchived(project)) return false
    if (conditions.length > 0) {
      const matches = conditions.map(condition => projectConditionMatches(project, condition))
      if (view.filters.logic === "or" ? !matches.some(Boolean) : !matches.every(Boolean)) return false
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
  return civilDay(date)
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
      case "created": result = a.createdAt - b.createdAt; break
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

/** One project group with optional second-level subgroups. */
export interface ProjectGroupNode extends ProjectGroup {
  readonly subgroups?: readonly ProjectGroup[]
}

/**
 * Group shaped projects with an optional second grouping level. When the top
 * level is ungrouped, the subgroup becomes the visible top-level grouping.
 * @param projects - already shaped projects.
 * @param view - grouping fields and empty-group policy.
 * @returns top-level groups with optional subgroups.
 */
export function projectGroupNodes(
  projects: readonly ProjectDto[],
  view: Pick<ProjectViewConfig, "groupBy" | "subGroupBy" | "showEmptyGroups">,
): readonly ProjectGroupNode[] {
  if (view.groupBy === "none" && view.subGroupBy !== "none") {
    return groupProjects(projects, { groupBy: view.subGroupBy, showEmptyGroups: view.showEmptyGroups })
  }
  const groups = groupProjects(projects, view)
  if (view.subGroupBy === "none") return groups
  return groups.map(group => ({
    ...group,
    subgroups: groupProjects(group.projects, { groupBy: view.subGroupBy, showEmptyGroups: view.showEmptyGroups }),
  }))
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

/** Progress percent rounded, or null when scope is zero. */
export function projectProgressPercent(progress: ProjectProgressDto | undefined): number | null {
  if (progress === undefined || progress.progress === null) return null
  return Math.round(progress.progress * 100)
}

/** Whether a view's display settings differ from the built-in defaults. */
export function isProjectDisplayDefault(view: ProjectViewConfig): boolean {
  return view.type === "list"
    && view.groupBy === "none"
    && view.subGroupBy === "none"
    && view.sort === "manual"
    && view.sortDir === "asc"
    && !view.showArchived
    && !view.showDeleted
    && !view.showEmptyGroups
    && !view.compact
    && sameTimelineSettings(view.timeline, DEFAULT_PROJECT_TIMELINE_SETTINGS)
    && PROJECT_DISPLAY_PROPERTIES.every(key => view.properties[key])
}

/** Default sort direction when picking a project sort field. */
export function defaultProjectSortDir(sort: ProjectSort): ProjectSortDirection {
  // Health rank is worst-first (off-track < at-risk < on-track < unreported), so ascending is risk-first.
  return sort === "updated" || sort === "created" ? "desc" : "asc"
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
    subGroupBy: "none",
    sort: "manual",
    sortDir: "asc",
    showArchived: false,
    showDeleted: false,
    showEmptyGroups: false,
    compact: false,
    timeline: DEFAULT_PROJECT_TIMELINE_SETTINGS,
    properties: DEFAULT_PROJECT_PROPERTIES,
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
    const storedActive = typeof record["activeId"] === "string" && views.some(view => view.id === record["activeId"]) ? record["activeId"] : undefined
    const defaultViewId = typeof record["defaultViewId"] === "string" && views.some(view => view.id === record["defaultViewId"])
      ? record["defaultViewId"]
      : undefined
    const activeId = defaultViewId ?? storedActive ?? views[0]!.id
    return {
      views,
      activeId,
      ...(defaultViewId === undefined ? {} : { defaultViewId }),
    }
  } catch {
    return fallback
  }
}

function normalizeProjectCondition(raw: unknown): ProjectFilterCondition | undefined {
  if (raw === null || typeof raw !== "object") return undefined
  const record = raw as Record<string, unknown>
  const field = PROJECT_FILTER_FIELDS.find(entry => entry === record["field"])
  if (field === undefined) return undefined
  const ops = projectFilterOpsFor(field)
  const op = ops.find(entry => entry === record["op"])
  if (op === undefined) return undefined
  const value = typeof record["value"] === "string" ? record["value"] : undefined
  return value === undefined ? { field, op } : { field, op, value }
}

/** Validate the timeline options block; older views without it get defaults. */
function parseTimelineSettings(raw: unknown): ProjectTimelineSettings {
  const record = raw !== null && typeof raw === "object" ? raw as Record<string, unknown> : {}
  const zoom = typeof record["zoom"] === "string" && (TIMELINE_ZOOMS as readonly string[]).includes(record["zoom"])
    ? record["zoom"] as TimelineZoom
    : DEFAULT_TIMELINE_ZOOM
  return {
    zoom,
    showHead: record["showHead"] !== false,
    showToday: record["showToday"] !== false,
    showMilestones: record["showMilestones"] !== false,
    showUnscheduled: record["showUnscheduled"] !== false,
  }
}

/** Validate one stored view. */
function parseView(item: unknown): ProjectViewConfig | undefined {
  if (item === null || typeof item !== "object") return undefined
  const raw = item as Record<string, unknown>
  if (typeof raw["id"] !== "string" || raw["id"] === "" || typeof raw["name"] !== "string" || raw["name"].trim() === "") return undefined
  const filtersRaw = raw["filters"] !== null && typeof raw["filters"] === "object" ? raw["filters"] as Record<string, unknown> : {}
  let filters: ProjectFilters = EMPTY_PROJECT_FILTERS
  if (Array.isArray(filtersRaw["conditions"])) {
    const conditions = filtersRaw["conditions"].flatMap((entry) => {
      const condition = normalizeProjectCondition(entry)
      return condition === undefined ? [] : [condition]
    })
    filters = { logic: filtersRaw["logic"] === "or" ? "or" : "and", conditions }
  } else {
    // Legacy fixed-field filters migrate to equivalent condition rows.
    const legacy = filtersRaw
    const conditions: ProjectFilterCondition[] = []
    const status = typeof legacy["status"] === "string" ? legacy["status"] : ""
    if (status !== "" && status !== "all") conditions.push({ field: "status", op: "is", value: status })
    const priority = typeof legacy["priority"] === "string" ? legacy["priority"] : ""
    if (priority !== "" && priority !== "all") conditions.push({ field: "priority", op: "is", value: priority })
    const health = typeof legacy["health"] === "string" ? legacy["health"] : ""
    if (health !== "" && health !== "all") conditions.push({ field: "health", op: "is", value: health })
    const lead = typeof legacy["lead"] === "string" ? legacy["lead"] : ""
    if (lead !== "") conditions.push({ field: "lead", op: "is", value: lead })
    const label = typeof legacy["label"] === "string" ? legacy["label"] : ""
    if (label !== "") conditions.push({ field: "label", op: "is", value: label })
    filters = { logic: "and", conditions }
  }
  return {
    id: raw["id"],
    name: raw["name"],
    ...(raw["builtin"] === true ? { builtin: true } : {}),
    type: PROJECT_VIEW_TYPES.includes(raw["type"] as never) ? raw["type"] as ProjectViewType : "list",
    groupBy: PROJECT_GROUP_BYS.includes(raw["groupBy"] as never) ? raw["groupBy"] as ProjectGroupBy : "none",
    subGroupBy: PROJECT_GROUP_BYS.includes(raw["subGroupBy"] as never) ? raw["subGroupBy"] as ProjectGroupBy : "none",
    sort: PROJECT_SORTS.includes(raw["sort"] as never) ? raw["sort"] as ProjectSort : "manual",
    sortDir: raw["sortDir"] === "desc" ? "desc" : "asc",
    showArchived: raw["showArchived"] === true,
    showDeleted: raw["showDeleted"] === true,
    showEmptyGroups: raw["showEmptyGroups"] === true,
    compact: raw["compact"] === true,
    timeline: parseTimelineSettings(raw["timeline"]),
    properties: PROJECT_DISPLAY_PROPERTIES.reduce<Record<ProjectDisplayProperty, boolean>>((acc, key) => {
      const rawProperties = raw["properties"] !== null && typeof raw["properties"] === "object" ? raw["properties"] as Record<string, unknown> : {}
      acc[key] = rawProperties[key] !== false
      return acc
    }, {
      milestones: true,
      summary: true,
      priority: true,
      status: true,
      health: true,
      lead: true,
      members: true,
      start: true,
      target: true,
      created: true,
      progress: true,
      labels: true,
    }),
    filters,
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
