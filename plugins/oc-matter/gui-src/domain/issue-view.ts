/**
 * Pure view logic for the work-item workbench.
 *
 * Search, filters, grouping, sorting and saved view defaults are plain
 * functions over DTOs so they can be tested without the OpenCode host.
 *
 * @module @matter/oc-matter/gui-src/domain/issue-view
 */

import { ISSUE_PRIORITIES, ISSUE_STATUSES, ISSUE_TYPES, type IssueDto } from "../types"

/** How the active view renders its items. */
export type IssueViewMode = "list" | "board"

/** How list rows are grouped. */
export type IssueGroupBy = "status" | "priority" | "assignee" | "none"

/** Row order inside a group or board column. */
export type IssueSortBy = "updated" | "created" | "priority" | "title"

/** Conditions applied to the issue list and board. */
export interface IssueFilter {
  /** Statuses to keep; empty means every status. */
  readonly statuses: readonly string[]
  /** Priorities to keep; empty means every priority. */
  readonly priorities: readonly string[]
  /** Issue types to keep; empty means every type. */
  readonly types: readonly string[]
  /** Local text query over id, title, labels, areas and assignees. */
  readonly query: string
}

/** One saved issue view. */
export interface IssueViewConfig {
  /** Stable view id. */
  readonly id: string
  /** Display name, or null for the built-in default view label. */
  readonly name: string | null
  /** Rendering mode. */
  readonly mode: IssueViewMode
  /** List grouping. */
  readonly groupBy: IssueGroupBy
  /** Order inside groups and columns. */
  readonly sortBy: IssueSortBy
  /** Whether done, canceled and duplicate items stay visible. */
  readonly showCompleted: boolean
  /** Compact row density. */
  readonly compact: boolean
  /** Active filter conditions. */
  readonly filters: IssueFilter
}

/** Persisted saved-view state. */
export interface ViewsStoreState {
  readonly views: readonly IssueViewConfig[]
  readonly activeId: string
}

/** Statuses treated as completed by the show-completed switch. */
export const COMPLETED_STATUSES: readonly string[] = ["done", "canceled", "duplicate"]

/** Active board columns in workflow order. */
export const BOARD_STATUSES: readonly string[] = ["backlog", "todo", "in_progress", "in_review", "done"]

/** Closed statuses collected in the board's closed column. */
export const CLOSED_STATUSES: readonly string[] = ["canceled", "duplicate"]

/** Default view id. */
export const DEFAULT_VIEW_ID = "default"

/** Empty filter. */
export function emptyFilter(): IssueFilter {
  return { statuses: [], priorities: [], types: [], query: "" }
}

/** Default saved views state for a fresh installation. */
export function defaultViewsState(): ViewsStoreState {
  return {
    views: [
      {
        id: DEFAULT_VIEW_ID,
        name: null,
        mode: "list",
        groupBy: "status",
        sortBy: "updated",
        showCompleted: true,
        compact: false,
        filters: emptyFilter(),
      },
    ],
    activeId: DEFAULT_VIEW_ID,
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function stringList(value: unknown, known?: readonly string[]): string[] {
  if (!Array.isArray(value)) return []
  const strings = value.filter((item): item is string => typeof item === "string")
  if (known === undefined) return [...new Set(strings)]
  return [...new Set(strings.filter(item => known.includes(item)))]
}

function viewOf(raw: unknown, index: number): IssueViewConfig | undefined {
  if (!isRecord(raw)) return undefined
  const id = typeof raw["id"] === "string" && raw["id"] !== "" ? raw["id"] : undefined
  if (id === undefined) return undefined
  const mode = raw["mode"] === "board" ? "board" : "list"
  const groupBy = raw["groupBy"]
  const group: IssueGroupBy =
    groupBy === "priority" || groupBy === "assignee" || groupBy === "none" || groupBy === "status" ? groupBy : "status"
  const sortByRaw = raw["sortBy"]
  const sortBy: IssueSortBy =
    sortByRaw === "created" || sortByRaw === "priority" || sortByRaw === "title" || sortByRaw === "updated" ? sortByRaw : "updated"
  const filtersRaw = isRecord(raw["filters"]) ? raw["filters"] : {}
  return {
    id,
    name: typeof raw["name"] === "string" ? raw["name"] : null,
    mode,
    groupBy: group,
    sortBy,
    showCompleted: raw["showCompleted"] !== false,
    compact: raw["compact"] === true,
    filters: {
      statuses: stringList(filtersRaw["statuses"], ISSUE_STATUSES),
      priorities: stringList(filtersRaw["priorities"], ISSUE_PRIORITIES),
      types: stringList(filtersRaw["types"], ISSUE_TYPES),
      query: typeof filtersRaw["query"] === "string" ? filtersRaw["query"] : "",
    },
  }
}

/** Validate persisted store state, falling back to defaults on invalid shape. */
export function normalizeViewsState(value: unknown): ViewsStoreState {
  if (!isRecord(value) || !Array.isArray(value["views"])) return defaultViewsState()
  const views: IssueViewConfig[] = []
  for (let index = 0; index < value["views"].length; index += 1) {
    const view = viewOf(value["views"][index], index)
    if (view !== undefined && !views.some(existing => existing.id === view.id)) views.push(view)
  }
  if (views.length === 0) return defaultViewsState()
  const requested = typeof value["activeId"] === "string" ? value["activeId"] : ""
  const activeId = views.some(view => view.id === requested) ? requested : (views[0]?.id ?? DEFAULT_VIEW_ID)
  return { views, activeId }
}

/** Return the active view, falling back to the first saved view. */
export function activeViewOf(state: ViewsStoreState): IssueViewConfig {
  return state.views.find(view => view.id === state.activeId) ?? state.views[0] ?? defaultViewsState().views[0]!
}

/** Replace the active view, returning a new state object. */
export function withView(state: ViewsStoreState, view: IssueViewConfig): ViewsStoreState {
  const views = state.views.map(existing => (existing.id === view.id ? view : existing))
  return { views, activeId: state.activeId }
}

/** Add one new view copied from the current one and make it active. */
export function addCopiedView(state: ViewsStoreState, id: string, name: string): ViewsStoreState {
  const current = activeViewOf(state)
  const copied: IssueViewConfig = { ...current, id, name, filters: { ...current.filters } }
  return { views: [...state.views, copied], activeId: id }
}

/** Remove a saved view; the built-in default view is never removed. */
export function removeView(state: ViewsStoreState, id: string): ViewsStoreState {
  if (id === DEFAULT_VIEW_ID) return state
  const views = state.views.filter(view => view.id !== id)
  if (views.length === 0) return defaultViewsState()
  const activeId = state.activeId === id ? (views[0]?.id ?? DEFAULT_VIEW_ID) : state.activeId
  return { views, activeId }
}

/** Rename one saved view. */
export function renameView(state: ViewsStoreState, id: string, name: string): ViewsStoreState {
  const trimmed = name.trim()
  if (trimmed === "") return state
  return {
    ...state,
    views: state.views.map(view => (view.id === id ? { ...view, name: trimmed } : view)),
  }
}

function matchesQuery(issue: IssueDto, query: string): boolean {
  const needle = query.trim().toLowerCase()
  if (needle === "") return true
  const haystack = [
    issue.id,
    issue.title,
    ...issue.labels,
    ...issue.areas,
    ...(issue.assignees ?? []),
    issue.issueType,
    issue.status,
  ]
    .join("\n")
    .toLowerCase()
  return haystack.includes(needle)
}

/** Apply the view's filters and local search, including completed visibility. */
export function filterIssues(issues: readonly IssueDto[], view: IssueViewConfig): IssueDto[] {
  const filters = view.filters
  return issues.filter(issue => {
    if (issue.deletedAt !== undefined) return false
    if (!view.showCompleted && COMPLETED_STATUSES.includes(issue.status)) return false
    if (filters.statuses.length > 0 && !filters.statuses.includes(issue.status)) return false
    if (filters.priorities.length > 0 && !filters.priorities.includes(issue.priority ?? "none")) return false
    if (filters.types.length > 0 && !filters.types.includes(issue.issueType)) return false
    return matchesQuery(issue, filters.query)
  })
}

/** Compare two issue titles for stable ordering. */
function compareTitles(left: IssueDto, right: IssueDto): number {
  return left.title.localeCompare(right.title, undefined, { sensitivity: "base", numeric: true }) || left.id.localeCompare(right.id)
}

/** Stable priority rank, with missing priorities after p3. */
export function priorityRank(priority: string | undefined): number {
  const index = ISSUE_PRIORITIES.indexOf((priority ?? "none") as (typeof ISSUE_PRIORITIES)[number])
  return index === -1 ? ISSUE_PRIORITIES.length : index
}

/** Return a sorted copy of the given issues. */
export function sortIssues(issues: readonly IssueDto[], sortBy: IssueSortBy): IssueDto[] {
  const copy = [...issues]
  copy.sort((left, right) => {
    switch (sortBy) {
      case "created":
        return right.createdAt - left.createdAt || left.id.localeCompare(right.id)
      case "priority":
        return priorityRank(left.priority) - priorityRank(right.priority) || compareTitles(left, right)
      case "title":
        return compareTitles(left, right)
      case "updated":
      default:
        return right.updatedAt - left.updatedAt || right.createdAt - left.createdAt || left.id.localeCompare(right.id)
    }
  })
  return copy
}

/** One list group with its heading identity and issues. */
export interface IssueGroup {
  readonly key: string
  readonly issues: IssueDto[]
}

/** Group filtered issues by the chosen dimension, in vocabulary order. */
export function groupIssues(issues: readonly IssueDto[], groupBy: IssueGroupBy): IssueGroup[] {
  if (groupBy === "none") return [{ key: "all", issues: [...issues] }]
  if (groupBy === "status") {
    return ISSUE_STATUSES.map(status => ({
      key: status,
      issues: issues.filter(issue => issue.status === status),
    })).filter(group => group.issues.length > 0)
  }
  if (groupBy === "priority") {
    return ISSUE_PRIORITIES.map(priority => ({
      key: priority,
      issues: issues.filter(issue => (issue.priority ?? "none") === priority),
    })).filter(group => group.issues.length > 0)
  }
  const buckets = new Map<string, IssueDto[]>()
  for (const issue of issues) {
    const key = issue.assignees?.[0] ?? ""
    const bucket = buckets.get(key)
    if (bucket === undefined) buckets.set(key, [issue])
    else bucket.push(issue)
  }
  return [...buckets.entries()]
    .sort(([left], [right]) => {
      if (left === "" && right !== "") return 1
      if (right === "" && left !== "") return -1
      return left.localeCompare(right)
    })
    .map(([key, grouped]) => ({ key, issues: grouped }))
}

/** Flatten grouped issues plus collapse state into virtual-list rows. */
export type IssueListRow =
  | { readonly kind: "group"; readonly key: string; readonly count: number; readonly collapsed: boolean }
  | { readonly kind: "issue"; readonly key: string; readonly issue: IssueDto }

/** Build list rows for a view, respecting collapsed group keys. */
export function listRows(
  issues: readonly IssueDto[],
  view: IssueViewConfig,
  collapsedGroups: Readonly<Record<string, boolean>>,
): IssueListRow[] {
  const filtered = sortIssues(filterIssues(issues, view), view.sortBy)
  const groups = groupIssues(filtered, view.groupBy)
  const rows: IssueListRow[] = []
  for (const group of groups) {
    const groupKey = `${view.groupBy}:${group.key}`
    const collapsed = collapsedGroups[groupKey] === true
    if (view.groupBy !== "none") rows.push({ kind: "group", key: groupKey, count: group.issues.length, collapsed })
    if (collapsed) continue
    const sortedGroup = view.groupBy === "none" ? sortIssues(group.issues, view.sortBy) : sortIssues(group.issues, view.sortBy)
    for (const issue of sortedGroup) rows.push({ kind: "issue", key: `issue:${issue.id}`, issue })
  }
  return rows
}

/** One board column: active status columns plus the closed bucket. */
export interface BoardColumn {
  readonly key: string
  readonly status?: string
  readonly closed?: boolean
  readonly issues: IssueDto[]
}

/** Build board columns from the filtered and sorted issues. */
export function boardColumns(issues: readonly IssueDto[], view: IssueViewConfig): BoardColumn[] {
  const filtered = filterIssues(issues, view)
  const columns: BoardColumn[] = BOARD_STATUSES.map(status => ({
    key: status,
    status,
    issues: sortIssues(filtered.filter(issue => issue.status === status), view.sortBy),
  }))
  const closed = filtered.filter(issue => CLOSED_STATUSES.includes(issue.status))
  if (closed.length > 0 || view.showCompleted) {
    columns.push({ key: "closed", closed: true, issues: sortIssues(closed, view.sortBy) })
  }
  return columns
}

/** Strip revision or workspace fields from a wire issue when building list entries. */
export function patchLocalIssue(issues: readonly IssueDto[], updated: IssueDto): IssueDto[] {
  const index = issues.findIndex(issue => issue.id === updated.id)
  if (index === -1) return [updated, ...issues]
  const copy = [...issues]
  copy[index] = updated
  return copy
}

/** Apply an issue patch to one local issue row (used for optimistic status updates). */
export function withLocalPatch(issue: IssueDto, patch: Partial<Pick<IssueDto, "title" | "status" | "priority" | "issueType" | "labels" | "areas" | "assignees" | "startDate" | "dueDate" | "projectId" | "kind">>): IssueDto {
  return { ...issue, ...patch }
}
