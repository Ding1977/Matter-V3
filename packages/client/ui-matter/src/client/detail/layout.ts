/**
 * Detail page view rules: named views, visible-block ordering and persistence.
 * A view is the built-in default view or a custom view; each stores the blocks
 * shown in the page and their order.
 *
 * @module @matter/ui-matter/client/detail/layout
 */

import type { ResolvedDetailBlock } from "./contract.ts"

/** Versioned localStorage key for named detail views. */
export const DETAIL_VIEWS_STORAGE_KEY = "matter.ui-matter.detail-views.v1"

/** Project details keep their own view set so hiding blocks never affects issues. */
export const PROJECT_DETAIL_VIEWS_STORAGE_KEY = "matter.ui-matter.project-detail-views.v1"

/** Stable id of the built-in default detail view. */
export const DEFAULT_DETAIL_VIEW_ID = "default"

/** Where a dragged property lands relative to the row under the pointer. */
export type PropertyDropPosition = "before" | "after"

/** Per-view visibility and order of fields inside the properties block. */
export interface DetailPropertyLayoutConfig {
  /** Preferred property keys; unknown keys are ignored. */
  readonly order: readonly string[]
  /** Property keys hidden in this view. */
  readonly hidden: readonly string[]
}

/** One configured detail page/variant. */
export interface DetailViewConfig {
  readonly id: string
  /** Empty for an unrenamed default view; localized when displayed. */
  readonly name: string
  readonly builtin: boolean
  /** Preferred order for all registered blocks (may include hidden ones). */
  readonly order: readonly string[]
  /** Blocks hidden in this view. */
  readonly hidden: readonly string[]
  /** Optional per-view layout inside the properties block; absent means registration defaults. */
  readonly properties?: DetailPropertyLayoutConfig
}

/** Persisted detail view set and current selection. */
export interface DetailViewsState {
  readonly views: readonly DetailViewConfig[]
  readonly activeViewId: string
}

/** Sort blocks by their registered order then id. */
function ordered(blocks: readonly ResolvedDetailBlock[]): readonly ResolvedDetailBlock[] {
  return [...blocks].sort((left, right) => left.order - right.order || left.id.localeCompare(right.id))
}

/** Build the pristine built-in default view. */
export function builtinDetailView(): DetailViewConfig {
  return { id: DEFAULT_DETAIL_VIEW_ID, name: "", builtin: true, order: [], hidden: [] }
}

/** Build the initial detail view state (default view only). */
function defaultViewsState(): DetailViewsState {
  return { views: [builtinDetailView()], activeViewId: DEFAULT_DETAIL_VIEW_ID }
}

/** Read a finite unique string list from untrusted persisted data. */
function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const result: string[] = []
  for (const entry of value) {
    if (typeof entry !== "string" || entry === "" || seen.has(entry)) continue
    seen.add(entry)
    result.push(entry)
  }
  return result
}

/** Validate and sanitize one persisted per-view property layout. */
function normalizePropertyLayout(value: unknown): DetailPropertyLayoutConfig | undefined {
  if (typeof value !== "object" || value === null) return undefined
  const raw = value as Record<string, unknown>
  const order = stringList(raw.order)
  const hidden = stringList(raw.hidden)
  return order.length === 0 && hidden.length === 0 ? undefined : { order, hidden }
}

/** Validate and sanitize one persisted view. */
function normalizeView(value: unknown): DetailViewConfig | undefined {
  if (typeof value !== "object" || value === null) return undefined
  const raw = value as Record<string, unknown>
  const id = typeof raw.id === "string" && raw.id.trim() !== "" ? raw.id : undefined
  if (id === undefined) return undefined
  const builtin = raw.builtin === true || id === DEFAULT_DETAIL_VIEW_ID
  const nameValue = typeof raw.name === "string" ? raw.name.trim() : ""
  const properties = normalizePropertyLayout(raw.properties)
  return {
    id,
    name: nameValue,
    builtin,
    order: stringList(raw.order),
    hidden: stringList(raw.hidden),
    ...(properties === undefined ? {} : { properties }),
  }
}

/**
 * Read persisted named views with safe fallbacks.
 * Invalid JSON, missing state and storage errors all fall back to the default view.
 * @param storage - storage to read; defaults to window.localStorage.
 * @param storageKey - namespaced key; resource pages keep their own view store.
 * @returns normalized view state containing exactly one built-in default view.
 */
export function readDetailViewsState(
  storage?: Pick<Storage, "getItem">,
  storageKey: string = DETAIL_VIEWS_STORAGE_KEY,
): DetailViewsState {
  let parsed: unknown
  try {
    const source = storage ?? (typeof window === "undefined" ? undefined : window.localStorage)
    const raw = source?.getItem(storageKey)
    if (typeof raw === "string" && raw !== "") parsed = JSON.parse(raw)
  } catch {
    return defaultViewsState()
  }
  if (parsed === undefined) return defaultViewsState()
  if (typeof parsed !== "object" || parsed === null) return defaultViewsState()
  const record = parsed as Record<string, unknown>
  const rawViews = Array.isArray(record.views) ? record.views : []
  const custom: DetailViewConfig[] = []
  let storedDefault: DetailViewConfig | undefined
  const seen = new Set<string>()
  for (const entry of rawViews) {
    const view = normalizeView(entry)
    if (view === undefined || seen.has(view.id)) continue
    seen.add(view.id)
    if (view.id === DEFAULT_DETAIL_VIEW_ID) storedDefault = { ...view, builtin: true }
    else custom.push({ ...view, builtin: false })
  }
  const views = [storedDefault ?? builtinDetailView(), ...custom]
  const activeViewId = typeof record.activeViewId === "string" && views.some((view) => view.id === record.activeViewId)
    ? record.activeViewId
    : DEFAULT_DETAIL_VIEW_ID
  return { views, activeViewId }
}

/**
 * Persist named views; storage failures are ignored.
 * @param state - state to store.
 * @param storage - storage to write; defaults to window.localStorage.
 * @param storageKey - namespaced key matching the reader.
 */
export function writeDetailViewsState(
  state: DetailViewsState,
  storage?: Pick<Storage, "setItem">,
  storageKey: string = DETAIL_VIEWS_STORAGE_KEY,
): void {
  try {
    const target = storage ?? (typeof window === "undefined" ? undefined : window.localStorage)
    target?.setItem(storageKey, JSON.stringify(state))
  } catch {
    // View preferences are best-effort; private storage failures must not break the page.
  }
}

/**
 * Resolve all registered blocks in a view's effective order, including hidden blocks.
 * Unknown ids in the stored order are ignored; newly registered blocks follow
 * the default registration order after the preferred order.
 * @param blocks - resolved registered blocks.
 * @param view - view configuration.
 * @returns blocks in the effective full order.
 */
export function orderedDetailViewBlocks(
  blocks: readonly ResolvedDetailBlock[],
  view: DetailViewConfig,
): readonly ResolvedDetailBlock[] {
  const byId = new Map(blocks.map((block) => [block.id, block]))
  const result: ResolvedDetailBlock[] = []
  const seen = new Set<string>()
  for (const id of view.order) {
    const block = byId.get(id)
    if (block === undefined || seen.has(id)) continue
    seen.add(id)
    result.push(block)
  }
  for (const block of ordered(blocks)) {
    if (seen.has(block.id)) continue
    seen.add(block.id)
    result.push(block)
  }
  return result
}

/**
 * Resolve the blocks visible in a view, in display order.
 * @param blocks - resolved registered blocks.
 * @param view - view configuration.
 * @returns visible blocks in display order.
 */
export function visibleDetailViewBlocks(
  blocks: readonly ResolvedDetailBlock[],
  view: DetailViewConfig,
): readonly ResolvedDetailBlock[] {
  const hidden = new Set(view.hidden)
  return orderedDetailViewBlocks(blocks, view).filter((block) => !hidden.has(block.id))
}

/**
 * Toggle a block's visibility in a view.
 * @param view - view configuration.
 * @param blockId - block to hide or show.
 * @returns updated view.
 */
export function toggleDetailViewBlock(view: DetailViewConfig, blockId: string): DetailViewConfig {
  const hidden = new Set(view.hidden)
  if (hidden.has(blockId)) hidden.delete(blockId)
  else hidden.add(blockId)
  return { ...view, hidden: [...hidden] }
}

/**
 * Move a block one step up or down in the view's full block order.
 * @param blocks - resolved registered blocks.
 * @param view - view configuration.
 * @param blockId - block to move.
 * @param delta - -1 for up, 1 for down.
 * @returns updated view (unchanged when the move is outside the order).
 */
export function moveDetailViewBlock(
  blocks: readonly ResolvedDetailBlock[],
  view: DetailViewConfig,
  blockId: string,
  delta: -1 | 1,
): DetailViewConfig {
  const ids = orderedDetailViewBlocks(blocks, view).map((block) => block.id)
  const index = ids.indexOf(blockId)
  const target = index + delta
  if (index < 0 || target < 0 || target >= ids.length) return view
  const next = [...ids]
  const [moved] = next.splice(index, 1)
  if (moved === undefined) return view
  next.splice(target, 0, moved)
  return { ...view, order: next }
}

/** Drop an empty property layout so the view stays at its default shape. */
function withoutPropertyLayout(view: DetailViewConfig): DetailViewConfig {
  const { id, name, builtin, order, hidden } = view
  return { id, name, builtin, order, hidden }
}

/**
 * Order registered property keys by a view's preferred order, then registration order.
 * @param defaultKeys - property keys in registration order.
 * @param properties - stored per-view property layout.
 * @returns effective key order.
 */
export function orderedPropertyKeys(
  defaultKeys: readonly string[],
  properties: DetailPropertyLayoutConfig | undefined,
): readonly string[] {
  const known = new Set(defaultKeys)
  const result: string[] = []
  const seen = new Set<string>()
  for (const key of properties?.order ?? []) {
    if (!known.has(key) || seen.has(key)) continue
    seen.add(key)
    result.push(key)
  }
  for (const key of defaultKeys) {
    if (seen.has(key)) continue
    seen.add(key)
    result.push(key)
  }
  return result
}

/**
 * Visible property keys in a view's effective order.
 * @param defaultKeys - property keys in registration order.
 * @param properties - stored per-view property layout.
 * @returns visible keys in display order.
 */
export function visiblePropertyKeys(
  defaultKeys: readonly string[],
  properties: DetailPropertyLayoutConfig | undefined,
): readonly string[] {
  const hidden = new Set(properties?.hidden ?? [])
  return orderedPropertyKeys(defaultKeys, properties).filter((key) => !hidden.has(key))
}

/**
 * Whether a view customizes the properties block layout.
 * @param view - view configuration.
 * @returns true when a property order or hidden key is stored.
 */
export function hasCustomPropertyLayout(view: DetailViewConfig): boolean {
  return view.properties !== undefined
    && (view.properties.order.length > 0 || view.properties.hidden.length > 0)
}

/**
 * Move one visible property one visible step within the properties block.
 * @param view - view configuration.
 * @param defaultKeys - property keys in registration order.
 * @param key - property to move.
 * @param delta - -1 for up, 1 for down.
 * @returns updated view (unchanged when the move leaves the visible order).
 */
export function moveDetailViewProperty(
  view: DetailViewConfig,
  defaultKeys: readonly string[],
  key: string,
  delta: -1 | 1,
): DetailViewConfig {
  const order = orderedPropertyKeys(defaultKeys, view.properties)
  const hidden = new Set(view.properties?.hidden ?? [])
  const visible = order.filter((entry) => !hidden.has(entry))
  const index = visible.indexOf(key)
  const target = index + delta
  const other = visible[target]
  if (index < 0 || target < 0 || target >= visible.length || other === undefined) return view
  const from = order.indexOf(key)
  const to = order.indexOf(other)
  if (from < 0 || to < 0) return view
  const next = [...order]
  next[from] = other
  next[to] = key
  return {
    ...view,
    properties: {
      order: next,
      hidden: view.properties?.hidden === undefined ? [] : [...view.properties.hidden],
    },
  }
}

/**
 * Move one visible property next to another visible property by drag-drop.
 * With a pointer position the source lands before or after the target row;
 * without one, dropping downward places the source after the target and
 * dropping upward places it before.
 * @param view - view configuration.
 * @param defaultKeys - property keys in registration order.
 * @param sourceKey - dragged property key.
 * @param targetKey - drop target property key.
 * @param position - pointer half of the target row, when known.
 * @returns updated view (unchanged for equal or unknown keys).
 */
export function reorderDetailViewProperty(
  view: DetailViewConfig,
  defaultKeys: readonly string[],
  sourceKey: string,
  targetKey: string,
  position?: PropertyDropPosition,
): DetailViewConfig {
  if (sourceKey === targetKey) return view
  const order = orderedPropertyKeys(defaultKeys, view.properties)
  const hidden = new Set(view.properties?.hidden ?? [])
  const isVisible = (key: string): boolean => order.includes(key) && !hidden.has(key)
  if (!isVisible(sourceKey) || !isVisible(targetKey)) return view
  const sourceIndex = order.indexOf(sourceKey)
  const targetIndex = order.indexOf(targetKey)
  if (sourceIndex < 0 || targetIndex < 0) return view
  const next = [...order]
  const [moved] = next.splice(sourceIndex, 1)
  if (moved === undefined) return view
  const afterRemoval = next.indexOf(targetKey)
  const insertAt = position === "before"
    ? afterRemoval
    : position === "after"
      ? afterRemoval + 1
      : sourceIndex < targetIndex ? afterRemoval + 1 : afterRemoval
  next.splice(insertAt, 0, moved)
  return {
    ...view,
    properties: {
      order: next,
      hidden: view.properties?.hidden === undefined ? [] : [...view.properties.hidden],
    },
  }
}

/**
 * Toggle one property's visibility in this view.
 * @param view - view configuration.
 * @param key - property key to hide or show.
 * @returns updated view.
 */
export function toggleDetailViewProperty(view: DetailViewConfig, key: string): DetailViewConfig {
  const hidden = new Set(view.properties?.hidden ?? [])
  if (hidden.has(key)) hidden.delete(key)
  else hidden.add(key)
  const order = view.properties?.order ?? []
  const properties = { order: [...order], hidden: [...hidden] }
  if (properties.order.length === 0 && properties.hidden.length === 0) return withoutPropertyLayout(view)
  return { ...view, properties }
}

/**
 * Restore registration order and visibility for the properties block.
 * @param view - view configuration.
 * @returns updated view without per-property layout.
 */
export function resetDetailViewProperties(view: DetailViewConfig): DetailViewConfig {
  return view.properties === undefined ? view : withoutPropertyLayout(view)
}

/**
 * Reorder a view by dropping one block onto another.
 * Dropping downward places the source after the target; dropping upward places it before.
 * @param blocks - resolved registered blocks.
 * @param view - view configuration.
 * @param sourceId - dragged block id.
 * @param targetId - drop target block id.
 * @returns updated view (unchanged when ids are equal or unknown).
 */
export function reorderDetailViewBlock(
  blocks: readonly ResolvedDetailBlock[],
  view: DetailViewConfig,
  sourceId: string,
  targetId: string,
): DetailViewConfig {
  if (sourceId === targetId) return view
  const ids = orderedDetailViewBlocks(blocks, view).map((block) => block.id)
  const sourceIndex = ids.indexOf(sourceId)
  const targetIndex = ids.indexOf(targetId)
  if (sourceIndex < 0 || targetIndex < 0) return view
  const next = [...ids]
  const [moved] = next.splice(sourceIndex, 1)
  if (moved === undefined) return view
  const afterRemoval = next.indexOf(targetId)
  const insertAt = sourceIndex < targetIndex ? afterRemoval + 1 : afterRemoval
  next.splice(insertAt, 0, moved)
  return { ...view, order: next }
}

/**
 * Replace one view in a persisted state.
 * @param state - current state.
 * @param viewId - id of the view to patch.
 * @param patch - fields to merge.
 * @returns updated state.
 */
export function patchDetailView(
  state: DetailViewsState,
  viewId: string,
  patch: Partial<Omit<DetailViewConfig, "id">>,
): DetailViewsState {
  return { ...state, views: state.views.map((view) => view.id === viewId ? { ...view, ...patch } : view) }
}

/**
 * Rename a view (the built-in default view may be renamed as well).
 * @param state - current state.
 * @param viewId - view to rename.
 * @param name - new display name.
 * @returns updated state (unchanged for an empty name).
 */
export function renameDetailView(state: DetailViewsState, viewId: string, name: string): DetailViewsState {
  const trimmed = name.trim()
  if (trimmed === "") return state
  return patchDetailView(state, viewId, { name: trimmed })
}

/**
 * Add a custom view by copying the current display settings.
 * @param state - current state.
 * @param name - custom view name.
 * @param from - source view configuration.
 * @returns state with the new view selected.
 */
export function addDetailView(state: DetailViewsState, name: string, from: DetailViewConfig): DetailViewsState {
  const taken = new Set(state.views.map((view) => view.id))
  let id = "view"
  let suffix = 1
  while (taken.has(id)) {
    suffix += 1
    id = `view-${String(suffix)}`
  }
  const view: DetailViewConfig = {
    ...from,
    id,
    name: name.trim(),
    builtin: false,
    order: [...from.order],
    hidden: [...from.hidden],
    ...(from.properties === undefined ? {} : {
      properties: { order: [...from.properties.order], hidden: [...from.properties.hidden] },
    }),
  }
  return { views: [...state.views, view], activeViewId: id }
}

/**
 * Remove a custom view and fall back to the default view.
 * @param state - current state.
 * @param viewId - view to remove; the built-in view is protected.
 * @returns updated state.
 */
export function removeDetailView(state: DetailViewsState, viewId: string): DetailViewsState {
  if (viewId === DEFAULT_DETAIL_VIEW_ID) return state
  const views = state.views.filter((view) => view.id !== viewId)
  if (views.length === state.views.length) return state
  return {
    views,
    activeViewId: state.activeViewId === viewId ? DEFAULT_DETAIL_VIEW_ID : state.activeViewId,
  }
}
