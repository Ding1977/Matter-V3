/**
 * Document list views and their persisted settings. One view bundles filtering,
 * grouping, sorting, visible properties and the "show subdocuments" switch.
 * The built-in "all" view is the only default view; every other view is created
 * by the user and stored in localStorage under a versioned key.
 *
 * @module @matter/ui-matter/client/doc-views
 */

import type { DocumentDto, LabelDto } from "./contract/index.ts"
import { documentTierMeta } from "./domain/document-labels.ts"

/** Document view layout. `relations` is reserved for the later network view. */
export type DocumentViewType = "list"

/** Field the document list groups by. */
export type DocumentGroupBy = "none" | "labels" | "tier" | "source" | "lifecycle"

/** Sort rule for the document list. */
export type DocumentSort = "manual" | "title" | "updated" | "created" | "tier"

/** Sort direction. */
export type DocumentSortDir = "asc" | "desc"

/** Field a document filter condition tests. */
export type DocumentFilterField = "labels" | "source" | "tier" | "lifecycle" | "title"

/** Filter logic across conditions. */
export type DocumentFilterLogic = "and" | "or"

/** Comparison a document filter condition applies. */
export type DocumentFilterOp = "is" | "is_not" | "is_empty" | "is_not_empty" | "contains" | "eq" | "neq"

/** One document filter condition. */
export interface DocumentFilterCondition {
  readonly field: DocumentFilterField
  readonly op: DocumentFilterOp
  readonly value?: string
}

/** Document filter conditions plus logic. */
export interface DocumentFilter {
  readonly logic: DocumentFilterLogic
  readonly conditions: readonly DocumentFilterCondition[]
}

/** Row trailing-property visibility. */
export interface DocumentDisplayProperties {
  readonly labels: boolean
  readonly tier: boolean
  readonly source: boolean
  readonly lifecycle: boolean
  readonly project: boolean
  readonly updated: boolean
}

/** One saved document view's complete configuration. */
export interface DocumentViewConfig {
  readonly id: string
  readonly name: string
  /** The default "all" view; it cannot be deleted. */
  readonly builtin?: boolean
  readonly type: DocumentViewType
  readonly groupBy: DocumentGroupBy
  readonly sort: DocumentSort
  readonly sortDir: DocumentSortDir
  readonly compact: boolean
  readonly showEmptyGroups: boolean
  /** Whether rows list their direct child documents as nested links. */
  readonly showSubdocs: boolean
  readonly properties: DocumentDisplayProperties
  readonly filter: DocumentFilter
  readonly query: string
}

/** Saved document views and the active one. */
export interface DocumentViewState {
  readonly views: readonly DocumentViewConfig[]
  readonly activeId: string
}

/** Versioned localStorage key for the document view store. */
export const DOC_VIEW_STORAGE_KEY = "matter.ui-matter.doc-views.v1"

/** Id of the built-in document view. */
export const DOC_BUILTIN_VIEW_ID = "all"

/** Default trailing-property visibility. */
export const DEFAULT_DOC_PROPERTIES: DocumentDisplayProperties = {
  labels: true,
  tier: true,
  source: true,
  lifecycle: true,
  project: true,
  updated: true,
}

/** Default (empty) document filter. */
export const EMPTY_DOC_FILTER: DocumentFilter = { logic: "and", conditions: [] }

/** Document filter fields in display order. */
export const DOCUMENT_FILTER_FIELDS: readonly DocumentFilterField[] = ["labels", "source", "tier", "lifecycle", "title"]

/** Allowed operators per document filter field. */
export function documentFilterOpsFor(field: DocumentFilterField): readonly DocumentFilterOp[] {
  switch (field) {
    case "labels":
      return ["contains", "is_empty", "is_not_empty"]
    case "title":
      return ["contains"]
    default:
      return ["is", "is_not", "is_empty", "is_not_empty"]
  }
}

/** Default operator when switching to a field. */
export function defaultDocumentFilterOp(field: DocumentFilterField): DocumentFilterOp {
  return field === "labels" || field === "title" ? "contains" : "is"
}

/** Input kind of a document filter field. */
export type DocumentFilterFieldKind = "select" | "labels" | "text"

/** Input kind for one filter field. */
export function documentFilterFieldKind(field: DocumentFilterField): DocumentFilterFieldKind {
  if (field === "labels") return "labels"
  if (field === "title") return "text"
  return "select"
}

/** Locale key for a document filter field label. */
export function documentFilterFieldLabelKey(field: DocumentFilterField): string {
  switch (field) {
    case "labels":
      return "field_labels"
    case "source":
      return "docSourceLabel"
    case "tier":
      return "docTierLabel"
    case "lifecycle":
      return "docLifecycleLabel"
    case "title":
      return "field_title"
  }
}

/**
 * Create the built-in "all" view with default settings.
 * @param name - localized built-in view name.
 * @returns the default view.
 */
export function defaultDocumentView(name: string): DocumentViewConfig {
  return {
    id: DOC_BUILTIN_VIEW_ID,
    name,
    builtin: true,
    type: "list",
    groupBy: "none",
    sort: "manual",
    sortDir: "asc",
    compact: false,
    showEmptyGroups: false,
    showSubdocs: false,
    properties: DEFAULT_DOC_PROPERTIES,
    filter: EMPTY_DOC_FILTER,
    query: "",
  }
}

/** Default view store: only the built-in view. */
export function defaultDocumentViewState(name: string): DocumentViewState {
  return { views: [defaultDocumentView(name)], activeId: DOC_BUILTIN_VIEW_ID }
}

/** Reset display settings while keeping identity, filter and query. */
export function resetDocumentDisplay(view: DocumentViewConfig): DocumentViewConfig {
  return {
    ...view,
    type: "list",
    groupBy: "none",
    sort: "manual",
    sortDir: "asc",
    compact: false,
    showEmptyGroups: false,
    showSubdocs: false,
    properties: DEFAULT_DOC_PROPERTIES,
  }
}

/** Whether display settings equal the defaults. */
export function isDocumentDisplayDefault(view: DocumentViewConfig): boolean {
  return view.type === "list"
    && view.groupBy === "none"
    && view.sort === "manual"
    && view.sortDir === "asc"
    && !view.compact
    && !view.showEmptyGroups
    && !view.showSubdocs
    && Object.keys(DEFAULT_DOC_PROPERTIES).every((key) =>
      view.properties[key as keyof DocumentDisplayProperties] === DEFAULT_DOC_PROPERTIES[key as keyof DocumentDisplayProperties])
}

/**
 * Validate and restore a persisted store; malformed data falls back cleanly.
 * @param raw - parsed JSON value.
 * @param builtinName - localized built-in view name used when missing.
 * @returns a valid view store.
 */
export function restoreDocumentViewState(raw: unknown, builtinName: string): DocumentViewState {
  const fallback = defaultDocumentViewState(builtinName)
  if (typeof raw !== "object" || raw === null) return fallback
  const candidate = raw as { views?: unknown; activeId?: unknown }
  if (!Array.isArray(candidate.views)) return fallback
  const fields = new Set<string>(DOCUMENT_FILTER_FIELDS)
  const ops = new Set<string>(["is", "is_not", "is_empty", "is_not_empty", "contains", "eq", "neq"])
  const groupBys = new Set<string>(["none", "labels", "tier", "source", "lifecycle"])
  const sorts = new Set<string>(["manual", "title", "updated", "created", "tier"])
  const bool = (value: unknown, fallbackValue: boolean): boolean =>
    typeof value === "boolean" ? value : fallbackValue
  const views: DocumentViewConfig[] = []
  for (const entry of candidate.views) {
    if (typeof entry !== "object" || entry === null) continue
    const view = entry as Partial<DocumentViewConfig>
    if (typeof view.id !== "string" || typeof view.name !== "string") continue
    const rawProperties = view.properties !== null && typeof view.properties === "object"
      ? view.properties as Partial<DocumentDisplayProperties>
      : {}
    const properties: DocumentDisplayProperties = {
      labels: bool(rawProperties.labels, DEFAULT_DOC_PROPERTIES.labels),
      tier: bool(rawProperties.tier, DEFAULT_DOC_PROPERTIES.tier),
      source: bool(rawProperties.source, DEFAULT_DOC_PROPERTIES.source),
      lifecycle: bool(rawProperties.lifecycle, DEFAULT_DOC_PROPERTIES.lifecycle),
      project: bool(rawProperties.project, DEFAULT_DOC_PROPERTIES.project),
      updated: bool(rawProperties.updated, DEFAULT_DOC_PROPERTIES.updated),
    }
    const rawConditions = Array.isArray(view.filter?.conditions) ? view.filter.conditions : []
    const conditions: DocumentFilterCondition[] = []
    for (const condition of rawConditions) {
      if (condition === null || typeof condition !== "object") continue
      const field = (condition as { field?: unknown }).field
      const op = (condition as { op?: unknown }).op
      const value = (condition as { value?: unknown }).value
      if (typeof field !== "string" || !fields.has(field)) continue
      if (typeof op !== "string" || !ops.has(op)) continue
      if (value !== undefined && typeof value !== "string") continue
      conditions.push({
        field: field as DocumentFilterField,
        op: op as DocumentFilterOp,
        ...(value === undefined ? {} : { value }),
      })
    }
    const base = defaultDocumentView(view.name)
    views.push({
      ...base,
      ...(typeof view.compact === "boolean" ? { compact: view.compact } : {}),
      ...(typeof view.showEmptyGroups === "boolean" ? { showEmptyGroups: view.showEmptyGroups } : {}),
      ...(typeof view.showSubdocs === "boolean" ? { showSubdocs: view.showSubdocs } : {}),
      id: view.id,
      name: view.name,
      builtin: view.id === DOC_BUILTIN_VIEW_ID || view.builtin === true,
      type: "list",
      groupBy: typeof view.groupBy === "string" && groupBys.has(view.groupBy) ? view.groupBy as DocumentGroupBy : base.groupBy,
      sort: typeof view.sort === "string" && sorts.has(view.sort) ? view.sort as DocumentSort : base.sort,
      sortDir: view.sortDir === "desc" ? "desc" : "asc",
      properties,
      filter: {
        logic: view.filter?.logic === "or" ? "or" : "and",
        conditions,
      },
      query: typeof view.query === "string" ? view.query : "",
    })
  }
  if (views.length === 0 || !views.some(view => view.id === DOC_BUILTIN_VIEW_ID)) return fallback
  const activeId = typeof candidate.activeId === "string" && views.some(view => view.id === candidate.activeId)
    ? candidate.activeId
    : DOC_BUILTIN_VIEW_ID
  return { views, activeId }
}

/** Load the view store from localStorage, falling back to the default. */
export function loadDocumentViewState(builtinName: string): DocumentViewState {
  try {
    const raw = globalThis.localStorage?.getItem(DOC_VIEW_STORAGE_KEY)
    if (raw === null || raw === undefined) return defaultDocumentViewState(builtinName)
    return restoreDocumentViewState(JSON.parse(raw), builtinName)
  } catch {
    return defaultDocumentViewState(builtinName)
  }
}

/** Persist the view store; storage failures leave the session usable. */
export function saveDocumentViewState(state: DocumentViewState): void {
  try {
    globalThis.localStorage?.setItem(DOC_VIEW_STORAGE_KEY, JSON.stringify(state))
  } catch {
    // Storage is optional; views remain session-only when blocked.
  }
}

/** Patch one view's mutable settings. */
export function patchDocumentView(
  state: DocumentViewState,
  id: string,
  patch: Partial<Omit<DocumentViewConfig, "id" | "name" | "builtin">>,
): DocumentViewState {
  return {
    ...state,
    views: state.views.map((view) => (view.id === id ? { ...view, ...patch } : view)),
  }
}

/** Replace the active view with an updater result. */
export function updateActiveDocumentView(
  state: DocumentViewState,
  update: (view: DocumentViewConfig) => DocumentViewConfig,
): DocumentViewState {
  return {
    ...state,
    views: state.views.map((view) => (view.id === state.activeId ? update(view) : view)),
  }
}

/** Rename a user view; blank names and the built-in view are protected. */
export function renameDocumentView(state: DocumentViewState, id: string, name: string): DocumentViewState {
  const trimmed = name.trim()
  const target = state.views.find((view) => view.id === id)
  if (trimmed === "" || target === undefined || target.builtin === true) return state
  return { ...state, views: state.views.map((view) => (view.id === id ? { ...view, name: trimmed } : view)) }
}

/** Delete a user view; the built-in view and the last view stay. */
export function deleteDocumentView(state: DocumentViewState, id: string): DocumentViewState {
  const target = state.views.find((view) => view.id === id)
  if (state.views.length <= 1 || target === undefined || target.builtin === true) return state
  const views = state.views.filter((view) => view.id !== id)
  return { views, activeId: state.activeId === id ? DOC_BUILTIN_VIEW_ID : state.activeId }
}

/** Select an existing view. */
export function selectDocumentView(state: DocumentViewState, id: string): DocumentViewState {
  return state.views.some((view) => view.id === id) ? { ...state, activeId: id } : state
}

/** Clone a view, activate it, and return it for inline naming. */
export function addDocumentView(
  state: DocumentViewState,
  from: DocumentViewConfig,
  format: (index: number) => string,
): { readonly state: DocumentViewState; readonly view: DocumentViewConfig } {
  const id = `doc-view-${String(Date.now())}-${String(Math.floor(Math.random() * 1_000_000))}`
  const view: DocumentViewConfig = {
    ...from,
    id,
    name: format(state.views.length),
    ...(from.builtin === true ? { builtin: undefined } : {}),
  }
  return { state: { views: [...state.views, view], activeId: id }, view }
}

/** Trim and lower-case a comparison value. */
function norm(value: string): string {
  return value.trim().toLowerCase()
}

/** Values a filter condition reads from one document. */
function valuesOf(field: DocumentFilterField, doc: DocumentDto): readonly string[] {
  switch (field) {
    case "labels":
      return doc.labels ?? []
    case "source":
      return [doc.source]
    case "tier":
      return doc.docTier === undefined ? [] : [doc.docTier]
    case "lifecycle":
      return doc.lifecycle === undefined ? [] : [doc.lifecycle]
    case "title":
      return [doc.title]
    default:
      return []
  }
}

/** Whether one condition holds for one document. */
export function documentMatchesCondition(doc: DocumentDto, condition: DocumentFilterCondition): boolean {
  const values = valuesOf(condition.field, doc)
  const needle = norm(condition.value ?? "")
  switch (condition.op) {
    case "is_empty":
      return values.length === 0 || values.every((value) => value.trim() === "")
    case "is_not_empty":
      return values.some((value) => value.trim() !== "")
    case "is":
    case "eq":
      return values.some((value) => norm(value) === needle)
    case "is_not":
    case "neq":
      return !values.some((value) => norm(value) === needle)
    case "contains":
      return values.some((value) => norm(value).includes(needle))
  }
}

/** Whether a document matches the filter logic. */
export function documentMatchesFilter(doc: DocumentDto, filter: DocumentFilter): boolean {
  if (filter.conditions.length === 0) return true
  const results = filter.conditions.map((condition) => documentMatchesCondition(doc, condition))
  return filter.logic === "or" ? results.some(Boolean) : results.every(Boolean)
}

/** Whether a document matches the search query (title, id, path, labels, body). */
export function documentMatchesQuery(doc: DocumentDto, query: string): boolean {
  const needle = norm(query)
  if (needle === "") return true
  const haystack = [
    doc.id,
    doc.title,
    doc.repoPath ?? "",
    doc.docTier ?? "",
    doc.lifecycle ?? "",
    ...(doc.labels ?? []),
    doc.md ?? "",
  ].join("\n").toLowerCase()
  return haystack.includes(needle)
}

/** Filter document rows by the view's filter and search text. */
export function filterDocuments(docs: readonly DocumentDto[], view: DocumentViewConfig): readonly DocumentDto[] {
  return docs
    .filter((doc) => doc.kind === "doc")
    .filter((doc) => documentMatchesFilter(doc, view.filter) && documentMatchesQuery(doc, view.query))
}

/** Sort filtered documents by the view's sort rule. */
export function sortDocuments(docs: readonly DocumentDto[], view: DocumentViewConfig): readonly DocumentDto[] {
  const dir = view.sortDir === "desc" ? -1 : 1
  const tierLabel = (doc: DocumentDto): string => documentTierMeta(doc.docTier)?.label ?? ""
  return [...docs].sort((left, right) => {
    switch (view.sort) {
      case "manual":
        return left.path.localeCompare(right.path) || (left.sortKey ?? "").localeCompare(right.sortKey ?? "")
      case "title":
        return left.title.localeCompare(right.title, "zh") * dir
      case "updated":
        return (left.updatedAt - right.updatedAt) * dir
      case "created":
        return (left.createdAt - right.createdAt) * dir
      case "tier":
        return tierLabel(left).localeCompare(tierLabel(right), "zh") * dir || left.title.localeCompare(right.title, "zh")
    }
  })
}

/** One document group produced by a group-by setting. */
export interface DocumentGroup {
  /** Group value (`""` is the "none" bucket). */
  readonly key: string
  /** Documents in this group. */
  readonly docs: readonly DocumentDto[]
}

const LIFECYCLE_ORDER = ["proposed", "implemented", "rejected", "archived"]

/** Group filtered documents; a multi-label document appears in each of its label groups. */
export function groupDocuments(
  docs: readonly DocumentDto[],
  view: DocumentViewConfig,
  customLabels: readonly LabelDto[],
): readonly DocumentGroup[] {
  if (view.groupBy === "none") return []
  const buckets = new Map<string, DocumentDto[]>()
  const push = (key: string, doc: DocumentDto): void => {
    const bucket = buckets.get(key)
    if (bucket === undefined) buckets.set(key, [doc])
    else bucket.push(doc)
  }
  for (const doc of docs) {
    if (view.groupBy === "labels") {
      const labels = (doc.labels ?? [])
      if (labels.length === 0) push("", doc)
      else for (const label of labels) push(label, doc)
    } else if (view.groupBy === "tier") {
      push(doc.docTier ?? "", doc)
    } else if (view.groupBy === "source") {
      push(doc.source, doc)
    } else {
      push(doc.lifecycle ?? "", doc)
    }
  }
  if (view.showEmptyGroups) {
    if (view.groupBy === "labels") {
      for (const label of customLabels.filter((entry) => entry.archived !== true)) {
        if (!buckets.has(label.name)) buckets.set(label.name, [])
      }
      if (!buckets.has("")) buckets.set("", [])
    } else if (view.groupBy === "source") {
      for (const source of ["matter", "repo"]) if (!buckets.has(source)) buckets.set(source, [])
    } else if (view.groupBy === "lifecycle") {
      for (const lifecycle of LIFECYCLE_ORDER) if (!buckets.has(lifecycle)) buckets.set(lifecycle, [])
    }
  }
  let keys = [...buckets.keys()]
  if (view.groupBy === "labels") {
    const order = customLabels.filter(entry => entry.archived !== true).map(entry => entry.name)
    keys = keys.sort((left, right) => {
      if (left === "") return 1
      if (right === "") return -1
      const leftIndex = order.indexOf(left)
      const rightIndex = order.indexOf(right)
      if (leftIndex >= 0 && rightIndex >= 0) return leftIndex - rightIndex
      if (leftIndex >= 0) return -1
      if (rightIndex >= 0) return 1
      return left.localeCompare(right, "zh")
    })
  } else if (view.groupBy === "lifecycle") {
    keys = keys.sort((left, right) => {
      const leftIndex = LIFECYCLE_ORDER.indexOf(left)
      const rightIndex = LIFECYCLE_ORDER.indexOf(right)
      return (leftIndex < 0 ? 99 : leftIndex) - (rightIndex < 0 ? 99 : rightIndex)
    })
  } else if (view.groupBy === "source") {
    keys = keys.sort((left, right) => (left === "matter" ? -1 : 1) - (right === "matter" ? -1 : 1))
  } else {
    keys = keys.sort((left, right) => {
      if (left === "") return 1
      if (right === "") return -1
      return (documentTierMeta(left)?.label ?? left).localeCompare(documentTierMeta(right)?.label ?? right, "zh")
    })
  }
  return keys.map((key) => ({ key, docs: buckets.get(key) ?? [] }))
}

/** Direct child documents of one document, ordered by path. */
export function childDocuments(docs: readonly DocumentDto[], parentId: string): readonly DocumentDto[] {
  return docs
    .filter((doc) => doc.parentId === parentId)
    .sort((left, right) => left.path.localeCompare(right.path) || (left.sortKey ?? "").localeCompare(right.sortKey ?? ""))
}
