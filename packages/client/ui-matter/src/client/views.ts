/**
 * Saved issue-list views and their persisted settings.
 *
 * One view bundles the display shape (list/board/timeline), grouping, sorting, completed
 * policy, list options, visible properties, filter conditions and search text.
 * The built-in "all" view is always present; user views are stored in
 * localStorage under a versioned key and re-validated on load.
 *
 * @module @matter/ui-matter/client/views
 */

import type { ViewType } from "@matter/vocab"
import { VIEW_TYPES } from "@matter/vocab"
import {
  DEFAULT_TIMELINE_COLUMNS,
  DEFAULT_TIMELINE_VIEW_SETTINGS,
  parseTimelineViewSettings,
  sameTimelineViewSettings,
  type TimelineViewSettings,
} from "./timeline-model.ts"

/** Field the list/board groups work items by. */
export type IssueGroupBy = "status" | "priority" | "type" | "none"

/** Sort rule for the work-item list. */
export type IssueSort = "manual" | "priority" | "created" | "updated" | "due" | "title"

/** Sort direction for {@link IssueSort}. */
export type SortDirection = "asc" | "desc"

/** How completed (done) items are treated. */
export type CompletedPolicy = "all" | "hide" | "only"

/** Trailing property that can be shown or hidden on a row. */
export type DisplayProperty = "labels" | "due" | "type" | "created" | "updated"

/** Field a filter condition tests. */
export type FilterField = "status" | "priority" | "type" | "labels" | "title" | "milestone"

/** How multiple filter conditions combine. */
export type FilterLogic = "and" | "or"

/** Comparison a filter condition applies. */
export type FilterOp =
  | "is" | "is_not" | "is_empty" | "is_not_empty"
  | "contains" | "eq" | "neq"

/** One filter condition. */
export interface FilterCondition {
  readonly field: FilterField
  readonly op: FilterOp
  readonly value?: string
}

/** Filter conditions plus how they combine. */
export interface IssueFilter {
  readonly logic: FilterLogic
  readonly conditions: readonly FilterCondition[]
}

/** Row trailing-property visibility. */
export interface DisplayProperties {
  readonly labels: boolean
  readonly due: boolean
  readonly type: boolean
  readonly created: boolean
  readonly updated: boolean
}

/** One saved view's complete configuration. */
export interface IssueViewConfig {
  readonly id: string
  readonly name: string
  /** The system "all" view; it cannot be deleted. */
  readonly builtin?: boolean
  readonly type: ViewType
  readonly groupBy: IssueGroupBy
  readonly sort: IssueSort
  readonly sortDir: SortDirection
  readonly completed: CompletedPolicy
  readonly compact: boolean
  readonly groupColor: boolean
  readonly showEmptyGroups: boolean
  readonly timeline: TimelineViewSettings
  readonly properties: DisplayProperties
  readonly filter: IssueFilter
  readonly query: string
}

/** Saved views and the active one. */
export interface IssueViewState {
  readonly views: readonly IssueViewConfig[]
  readonly activeId: string
  /** Personal default view opened on mount. */
  readonly defaultViewId?: string
}

/** Versioned localStorage key for the view store. */
export const VIEW_STORAGE_KEY = "matter.ui-matter.views.v1"

/** Id of the built-in view. */
export const BUILTIN_VIEW_ID = "all"

/** Default trailing-property visibility. */
export const DEFAULT_PROPERTIES: DisplayProperties = { labels: true, due: true, type: true, created: true, updated: true }

/** Default (empty) filter. */
export const EMPTY_FILTER: IssueFilter = { logic: "and", conditions: [] }

/** Filter fields in display order. */
export const FILTER_FIELDS: readonly FilterField[] = ["status", "priority", "type", "labels", "title", "milestone"]

/** Input kind of a filter field. */
export type FilterFieldKind = "select" | "labels" | "text"

/**
 * Create the built-in view with default settings.
 * @param name - localized built-in view name.
 * @returns the default view.
 */
export function defaultView(name: string): IssueViewConfig {
  return {
    id: BUILTIN_VIEW_ID,
    name,
    builtin: true,
    type: "list",
    groupBy: "status",
    sort: "manual",
    sortDir: "asc",
    completed: "all",
    compact: false,
    groupColor: true,
    showEmptyGroups: false,
    timeline: { ...DEFAULT_TIMELINE_VIEW_SETTINGS, columns: { ...DEFAULT_TIMELINE_COLUMNS } },
    properties: DEFAULT_PROPERTIES,
    filter: EMPTY_FILTER,
    query: "",
  }
}

/**
 * Default view store: just the built-in view.
 * @param name - localized built-in view name.
 * @returns the default state.
 */
export function defaultViewState(name: string): IssueViewState {
  return { views: [defaultView(name)], activeId: BUILTIN_VIEW_ID }
}

/**
 * Reset the display settings of a view while keeping its identity, filter and query.
 * @param view - view to reset.
 * @returns a view with default display settings.
 */
export function resetDisplay(view: IssueViewConfig): IssueViewConfig {
  return {
    ...view,
    type: "list",
    groupBy: "status",
    sort: "manual",
    sortDir: "asc",
    completed: "all",
    compact: false,
    groupColor: true,
    showEmptyGroups: false,
    timeline: { ...DEFAULT_TIMELINE_VIEW_SETTINGS, columns: { ...DEFAULT_TIMELINE_COLUMNS } },
    properties: DEFAULT_PROPERTIES,
  }
}

/**
 * Whether a view's display settings equal the defaults.
 * @param view - view to inspect.
 * @returns true when nothing differs from the default display settings.
 */
/**
 * Default direction when picking a sort field.
 * @param sort - sort field.
 * @returns default direction.
 */
export function defaultSortDir(sort: IssueSort): SortDirection {
  return sort === "updated" || sort === "created" ? "desc" : "asc"
}

export function isDisplayDefault(view: IssueViewConfig): boolean {
  return view.type === "list"
    && view.groupBy === "status"
    && view.sort === "manual"
    && view.sortDir === "asc"
    && view.completed === "all"
    && !view.compact
    && view.groupColor
    && !view.showEmptyGroups
    && sameTimelineViewSettings(view.timeline, DEFAULT_TIMELINE_VIEW_SETTINGS)
    && view.properties.labels
    && view.properties.due
    && view.properties.type
    && view.properties.created
    && view.properties.updated
}

/**
 * Patch one view's mutable settings.
 * @param state - current view store.
 * @param id - view to patch.
 * @param patch - fields to replace.
 * @returns the updated store.
 */
export function patchView(
  state: IssueViewState,
  id: string,
  patch: Partial<Omit<IssueViewConfig, "id" | "name" | "builtin">>,
): IssueViewState {
  return {
    ...state,
    views: state.views.map((view) => (view.id === id ? { ...view, ...patch } : view)),
  }
}

/**
 * Make an existing view active.
 * @param state - current view store.
 * @param id - view to activate.
 * @returns the updated store (unchanged when the id is unknown).
 */
/**
 * Replace the active view with the result of an updater.
 * @param state - current view store.
 * @param update - pure transformation of the active view.
 * @returns the updated store.
 */
export function updateActiveView(
  state: IssueViewState,
  update: (view: IssueViewConfig) => IssueViewConfig,
): IssueViewState {
  return {
    ...state,
    views: state.views.map((view) => (view.id === state.activeId ? update(view) : view)),
  }
}

export function selectView(state: IssueViewState, id: string): IssueViewState {
  return state.views.some((view) => view.id === id) ? { ...state, activeId: id } : state
}

/**
 * Mark one existing view as the personal default opened on mount.
 * @param state - current view store.
 * @param id - view to mark as default.
 * @returns updated store unchanged when the id is unknown.
 */
export function setDefaultIssueView(state: IssueViewState, id: string): IssueViewState {
  return state.views.some((view) => view.id === id) ? { ...state, defaultViewId: id } : state
}

/**
 * Rename a view; blank names are rejected.
 * @param state - current view store.
 * @param id - view to rename.
 * @param name - new name.
 * @returns the updated store.
 */
export function renameView(state: IssueViewState, id: string, name: string): IssueViewState {
  const trimmed = name.trim()
  if (trimmed === "") return state
  return {
    ...state,
    views: state.views.map((view) => (view.id === id ? { ...view, name: trimmed } : view)),
  }
}

/**
 * Delete a user view; the built-in view and the last remaining view are kept.
 * @param state - current view store.
 * @param id - view to delete.
 * @returns the updated store.
 */
export function deleteView(state: IssueViewState, id: string): IssueViewState {
  if (state.views.length <= 1) return state
  const target = state.views.find((view) => view.id === id)
  if (target === undefined || target.builtin === true) return state
  const views = state.views.filter((view) => view.id !== id)
  if (views.length === 0) return state
  const activeId = state.activeId === id
    ? (views.find((view) => view.builtin === true)?.id ?? views[0]!.id)
    : state.activeId
  const defaultViewId = state.defaultViewId === id ? (views.find((view) => view.builtin === true)?.id ?? views[0]!.id) : state.defaultViewId
  return { views, activeId, ...(defaultViewId === undefined ? {} : { defaultViewId }) }
}

/**
 * Next free default view name.
 * @param views - existing views.
 * @param format - pattern formatter for a 1-based index.
 * @returns a name not used by any existing view.
 */
export function nextViewName(views: readonly IssueViewConfig[], format: (index: number) => string): string {
  let index = views.length + 1
  let name = format(index)
  while (views.some((view) => view.name === name)) {
    index += 1
    name = format(index)
  }
  return name
}

/**
 * Clone a view into a new user view and make it active.
 * @param state - current view store.
 * @param from - view whose settings are cloned.
 * @param format - pattern formatter for the default name index.
 * @returns the updated store and the created view.
 */
export function addView(
  state: IssueViewState,
  from: IssueViewConfig,
  format: (index: number) => string,
): { readonly state: IssueViewState; readonly view: IssueViewConfig } {
  const existing = new Set(state.views.map((view) => view.id))
  const baseId = `view-${Date.now().toString(36)}`
  let id = baseId
  let suffix = 1
  while (existing.has(id)) {
    suffix += 1
    id = `${baseId}-${String(suffix)}`
  }
  const view: IssueViewConfig = {
    id,
    name: nextViewName(state.views, format),
    type: from.type,
    groupBy: from.groupBy,
    sort: from.sort,
    sortDir: from.sortDir,
    completed: from.completed,
    compact: from.compact,
    groupColor: from.groupColor,
    showEmptyGroups: from.showEmptyGroups,
    timeline: { ...from.timeline, columns: { ...from.timeline.columns } },
    properties: { ...from.properties },
    filter: { ...from.filter, conditions: [...from.filter.conditions] },
    query: from.query,
  }
  return { state: { views: [...state.views, view], activeId: id }, view }
}

/**
 * Input kind of a filter field.
 * @param field - filter field.
 * @returns the input kind.
 */
export function filterFieldKind(field: FilterField): FilterFieldKind {
  if (field === "status" || field === "priority" || field === "type" || field === "milestone") return "select"
  if (field === "labels") return "labels"
  return "text"
}

/**
 * Operators available for a filter field.
 * @param field - filter field.
 * @returns operator ids in display order.
 */
export function filterOpsFor(field: FilterField): readonly FilterOp[] {
  switch (filterFieldKind(field)) {
    case "select": return ["is", "is_not", "is_empty", "is_not_empty"]
    case "labels": return ["contains", "is_empty", "is_not_empty"]
    default: return ["contains", "eq", "neq", "is_empty", "is_not_empty"]
  }
}

/**
 * Operator a new condition starts with for a field.
 * @param field - filter field.
 * @returns the default operator.
 */
export function defaultFilterOp(field: FilterField): FilterOp {
  return filterFieldKind(field) === "select" ? "is" : "contains"
}

/**
 * Dictionary key for a filter operator label.
 * @param op - operator id.
 * @returns locale key.
 */
export function filterOpLabelKey(op: FilterOp): string {
  return `op_${op}`
}

/**
 * Dictionary key for a filter/group field label.
 * @param field - field name.
 * @returns locale key.
 */
export function fieldLabelKey(field: string): string {
  return `field_${field}`
}

/** Minimal storage surface used by the view store. */
export interface ViewStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

/** Memory fallback when localStorage is unavailable. */
const memoryViews = new Map<string, string>()
const memoryStorage: ViewStorage = {
  getItem: (key) => memoryViews.get(key) ?? null,
  setItem: (key, value) => { memoryViews.set(key, value) },
}

/** Pick localStorage when accessible, otherwise the in-memory fallback. */
function pickStorage(): ViewStorage {
  try {
    if (typeof localStorage !== "undefined") return localStorage
  } catch {
    // Storage access can throw under restricted embedding contexts.
  }
  return memoryStorage
}

/** Narrow a value to a plain record. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/**
 * Return a value when it belongs to the allowed literal set.
 * @param allowed - allowed values.
 * @param value - candidate.
 * @returns the narrowed value or undefined.
 */
function oneOf<T extends string>(allowed: readonly T[], value: unknown): T | undefined {
  return typeof value === "string" && (allowed as readonly string[]).includes(value) ? value as T : undefined
}

const SORTS: readonly IssueSort[] = ["manual", "priority", "created", "updated", "due", "title"]
const GROUP_BYS: readonly IssueGroupBy[] = ["status", "priority", "type", "none"]
const DIRECTIONS: readonly SortDirection[] = ["asc", "desc"]
const COMPLETED: readonly CompletedPolicy[] = ["all", "hide", "only"]
const LOGICS: readonly FilterLogic[] = ["and", "or"]
const OPS: readonly FilterOp[] = ["is", "is_not", "is_empty", "is_not_empty", "contains", "eq", "neq"]

/** Normalize one persisted condition; unknown shapes are dropped. */
function normalizeCondition(raw: unknown): FilterCondition | undefined {
  if (!isRecord(raw)) return undefined
  const field = oneOf(FILTER_FIELDS, raw.field)
  const op = oneOf(OPS, raw.op)
  if (field === undefined || op === undefined) return undefined
  const value = typeof raw.value === "string" ? raw.value : undefined
  return value === undefined ? { field, op } : { field, op, value }
}

/** Normalize one persisted view; missing fields fall back to defaults. */
function normalizeView(raw: unknown): IssueViewConfig | undefined {
  if (!isRecord(raw) || typeof raw.id !== "string" || typeof raw.name !== "string") return undefined
  const base = defaultView(raw.name)
  const rawFilter = isRecord(raw.filter) ? raw.filter : undefined
  const rawConditions = rawFilter !== undefined && Array.isArray(rawFilter.conditions) ? rawFilter.conditions : []
  const conditions = rawConditions.flatMap((entry) => {
    const condition = normalizeCondition(entry)
    return condition === undefined ? [] : [condition]
  })
  const rawProperties = isRecord(raw.properties) ? raw.properties : {}
  return {
    id: raw.id,
    name: raw.name,
    ...(raw.builtin === true ? { builtin: true } : {}),
    type: oneOf(VIEW_TYPES, raw.type) ?? base.type,
    groupBy: oneOf(GROUP_BYS, raw.groupBy) ?? base.groupBy,
    sort: oneOf(SORTS, raw.sort) ?? base.sort,
    sortDir: oneOf(DIRECTIONS, raw.sortDir) ?? base.sortDir,
    completed: oneOf(COMPLETED, raw.completed) ?? base.completed,
    compact: raw.compact === true,
    groupColor: typeof raw.groupColor === "boolean" ? raw.groupColor : base.groupColor,
    showEmptyGroups: raw.showEmptyGroups === true,
    timeline: parseTimelineViewSettings(raw.timeline),
    properties: {
      labels: rawProperties.labels !== false,
      due: rawProperties.due !== false,
      type: rawProperties.type !== false,
      created: rawProperties.created !== false,
      updated: rawProperties.updated !== false,
    },
    filter: {
      logic: oneOf(LOGICS, rawFilter?.logic) ?? "and",
      conditions,
    },
    query: typeof raw.query === "string" ? raw.query : "",
  }
}

/**
 * Load the view store, falling back to the built-in view when the stored value
 * is missing or malformed.
 * @param storage - storage to read (defaults to localStorage).
 * @param fallbackName - localized built-in view name used when there is no saved store.
 * @returns a validated view store.
 */
export function loadViewState(storage: ViewStorage = pickStorage(), fallbackName = "All work items"): IssueViewState {
  const fallback = defaultViewState(fallbackName)
  let raw: string | null = null
  try {
    raw = storage.getItem(VIEW_STORAGE_KEY)
  } catch {
    return fallback
  }
  if (raw === null) return fallback
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!isRecord(parsed) || !Array.isArray(parsed.views)) return fallback
    const views = parsed.views.flatMap((entry) => {
      const view = normalizeView(entry)
      return view === undefined ? [] : [view]
    })
    if (views.length === 0) return fallback
    if (!views.some((view) => view.builtin === true)) views.unshift(defaultView(fallbackName))
    const requestedActive = typeof parsed.activeId === "string" ? parsed.activeId : ""
    const storedActive = views.some((view) => view.id === requestedActive)
      ? requestedActive
      : undefined
    const defaultViewId = typeof parsed.defaultViewId === "string" && views.some((view) => view.id === parsed.defaultViewId)
      ? parsed.defaultViewId
      : undefined
    const activeId = defaultViewId ?? storedActive ?? (views.find((view) => view.builtin === true)?.id ?? views[0]!.id)
    return { views, activeId, ...(defaultViewId === undefined ? {} : { defaultViewId }) }
  } catch {
    return fallback
  }
}

/**
 * Persist the view store.
 * @param state - current view store.
 * @param storage - storage to write (defaults to localStorage).
 */
export function saveViewState(state: IssueViewState, storage: ViewStorage = pickStorage()): void {
  try {
    storage.setItem(VIEW_STORAGE_KEY, JSON.stringify(state))
  } catch {
    // Persistence is best-effort; the in-memory view store keeps working.
  }
}
