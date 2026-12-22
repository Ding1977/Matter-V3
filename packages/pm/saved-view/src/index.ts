/**
 * Saved-view domain.
 *
 * A saved view is a lens over records, never a record store: it attaches to one
 * project (workspace scope is reserved) and carries a versioned configuration,
 * manual tab order, revision guard, soft delete and idempotent creation. Every
 * write runs in one transaction with its audit and outbox rows.
 *
 * @module @matter/saved-view
 */

import {
  StorageError,
  type ActorContext,
  type MatterDb,
  type SavedViewRecord,
} from "@matter/storage"
import {
  PROJECT_DATE_RESOLUTIONS,
  VIEW_TYPES,
  isViewType,
  type ProjectDateResolution,
  type ViewType,
} from "@matter/vocab"

/** Clock override. */
export type SavedViewClock = () => number

/** Options for view operations. */
export interface SavedViewOptions {
  readonly now?: SavedViewClock
}

/** Supported scope families; only `project` is enabled in v1. */
export const SAVED_VIEW_SCOPE_KINDS = ["project", "workspace"] as const

/** One saved-view scope family. */
export type SavedViewScopeKind = (typeof SAVED_VIEW_SCOPE_KINDS)[number]

/** Supported view layouts. */
export const SAVED_VIEW_TYPES = VIEW_TYPES

/** One saved-view layout. */
export type SavedViewType = ViewType

/** One filter condition stored inside a view config. */
export interface SavedViewFilterCondition {
  readonly field: string
  readonly op: string
  readonly value: string
}

/** Filter group inside a view config. */
export interface SavedViewFilter {
  readonly logic?: "and" | "or"
  readonly conditions?: readonly SavedViewFilterCondition[]
}

/** Timeline display choices stored inside a saved view's display block. */
export interface SavedViewTimelineDisplay {
  /** Scale density; omitted means the built-in default. */
  readonly zoom?: ProjectDateResolution
  /** Whether the left row-head column is visible. */
  readonly showHead?: boolean
  /** Whether the today line is drawn. */
  readonly showToday?: boolean
  /** Whether milestone markers are drawn. */
  readonly showMilestones?: boolean
  /** Whether undated rows are listed under the canvas. */
  readonly showUnscheduled?: boolean
}

/** Display flags inside a view config. */
export interface SavedViewDisplay {
  readonly compact?: boolean
  readonly showEmptyGroups?: boolean
  readonly groupColor?: boolean
  readonly properties?: readonly string[]
  readonly timeline?: SavedViewTimelineDisplay
}

/** Version 1 saved-view configuration. */
export interface SavedViewConfig {
  readonly version: 1
  readonly type: SavedViewType
  readonly query?: string
  readonly filter?: SavedViewFilter
  readonly groupBy?: string
  readonly sort?: string
  readonly sortDir?: "asc" | "desc"
  readonly display?: SavedViewDisplay
}

/** Input for {@link createSavedView}. */
export interface CreateSavedViewInput {
  readonly requestId: string
  readonly scopeKind: SavedViewScopeKind
  readonly scopeId: string
  readonly name: string
  readonly config: SavedViewConfig
  /** Optional explicit order key, canonicalized to ten digits. */
  readonly sortKey?: string
}

/** Input for {@link updateSavedView}. */
export interface UpdateSavedViewInput {
  readonly viewId: string
  readonly baseRev: number
  readonly patch: {
    readonly name?: string
    readonly config?: SavedViewConfig
    readonly sortKey?: string
  }
}

/** Input for {@link deleteSavedView}. */
export interface DeleteSavedViewInput {
  readonly viewId: string
  readonly baseRev: number
}

/** Input for {@link reorderSavedViews}. */
export interface ReorderSavedViewsInput {
  readonly scopeKind: SavedViewScopeKind
  readonly scopeId: string
  /** Complete desired order of live view ids in the scope. */
  readonly ids: readonly string[]
}

/** Longest view name. */
const MAX_NAME = 60
/** Largest caller order key, leaving room for automatic appends. */
const MAX_SORT_KEY = 9_999_998_000
/** Idempotency scope. */
const CREATE_SCOPE = "saved-view.create"

/**
 * Validate and normalize a view configuration at the domain boundary. Rejects
 * anything that is not JSON-safe, oversized, and any `projectId` key anywhere
 * inside the config: the owning project filter is injected by the read surface.
 * @param raw - caller-provided config.
 * @returns validated config with a version tag.
 */
export function normalizeSavedViewConfig(raw: unknown): SavedViewConfig {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) throw invalid("view config must be an object")
  const value = raw as Record<string, unknown>
  const type = value["type"]
  if (!isViewType(type)) throw invalid("view config type must be list, board or timeline")
  const config: Record<string, unknown> = { ...value, version: 1, type }
  if (value["version"] !== undefined && value["version"] !== 1) throw invalid("view config version must be 1")
  if (value["query"] !== undefined && typeof value["query"] !== "string") throw invalid("view config query must be a string")
  if (value["groupBy"] !== undefined && typeof value["groupBy"] !== "string") throw invalid("view config groupBy must be a string")
  if (value["sort"] !== undefined && typeof value["sort"] !== "string") throw invalid("view config sort must be a string")
  if (value["sortDir"] !== undefined && value["sortDir"] !== "asc" && value["sortDir"] !== "desc") {
    throw invalid("view config sortDir must be asc or desc")
  }
  if (value["filter"] !== undefined) validateFilter(value["filter"])
  if (value["display"] !== undefined) validateDisplay(value["display"])
  rejectForbiddenKey(config)
  const serialized = JSON.stringify(config)
  if (serialized.length > 16_000) throw invalid("view config exceeds 16KB")
  return JSON.parse(serialized) as SavedViewConfig
}

/**
 * Create one saved view inside its scope.
 * @param db - database handle.
 * @param actor - acting principal.
 * @param input - request id, scope, name, config and optional order key.
 * @param options - clock override.
 * @returns stored saved view.
 */
export function createSavedView(
  db: MatterDb,
  actor: ActorContext,
  input: CreateSavedViewInput,
  options: SavedViewOptions = {},
): SavedViewRecord {
  if (input.requestId.trim() === "") throw invalid("requestId must not be blank")
  const scope = requireScopeKind(input.scopeKind)
  const name = requireName(input.name)
  const config = normalizeSavedViewConfig(input.config)
  const now = (options.now ?? Date.now)()
  return db.transaction(tx => {
    const cached = tx.idempotency.get(CREATE_SCOPE, input.requestId)
    if (cached !== undefined) return JSON.parse(cached) as SavedViewRecord
    requireScopeExists(tx, actor.workspaceId, scope, input.scopeId, { writable: true })
    const existing = tx.savedViews.list(actor.workspaceId, scope, input.scopeId)
    assertNameFree(existing, name)
    const sortKey = input.sortKey === undefined
      ? nextSortKey(existing.at(-1)?.sortKey)
      : requireSortKey(input.sortKey)
    const sequence = tx.sequences.next("saved-view")
    const id = `SV-${String(sequence)}`
    tx.savedViews.insert({
      id,
      workspaceId: actor.workspaceId,
      scopeKind: scope,
      scopeId: input.scopeId,
      name,
      config,
      sortKey,
      createdBy: actor.actorId,
      createdAt: now,
    })
    const stored = requireStored(tx.savedViews.get(id), id)
    tx.activity.append({
      entityKind: "saved-view",
      entityId: id,
      event: "saved-view/created",
      actorId: actor.actorId,
      at: now,
      uid: input.requestId,
      payload: { scopeKind: scope, scopeId: input.scopeId, name, type: config.type },
    })
    tx.outbox.append({
      type: "saved-view/created",
      entityKind: "saved-view",
      entityId: id,
      rev: stored.rev,
      actorId: actor.actorId,
      at: now,
      payload: { scopeKind: scope, scopeId: input.scopeId, name },
    })
    tx.idempotency.put(CREATE_SCOPE, input.requestId, JSON.stringify(stored), now)
    return stored
  })
}

/**
 * Read one view in the actor's workspace, including trashed rows.
 * @param db - database handle.
 * @param workspaceId - owning workspace.
 * @param viewId - saved view id.
 * @returns the view.
 */
export function getSavedView(db: MatterDb, workspaceId: string, viewId: string): SavedViewRecord {
  return db.read(tx => {
    const view = tx.savedViews.get(viewId)
    if (view === undefined || view.workspaceId !== workspaceId) {
      throw new StorageError("storage/not-found", `no saved view ${viewId}`, { cause: { viewId } })
    }
    return view
  })
}

/**
 * List live views of one scope in manual order.
 * @param db - database handle.
 * @param workspaceId - owning workspace.
 * @param scopeKind - scope family.
 * @param scopeId - owning scope id.
 * @returns live views.
 */
export function listSavedViews(
  db: MatterDb,
  workspaceId: string,
  scopeKind: string,
  scopeId: string,
): readonly SavedViewRecord[] {
  const scope = requireScopeKind(scopeKind)
  return db.read(tx => {
    requireScopeExists(tx, workspaceId, scope, scopeId)
    return tx.savedViews.list(workspaceId, scope, scopeId)
  })
}

/**
 * Update one view's name, config or order key under its revision check.
 * @param db - database handle.
 * @param actor - acting principal.
 * @param input - view id, baseRev and patch.
 * @param options - clock override.
 * @returns updated view.
 */
export function updateSavedView(
  db: MatterDb,
  actor: ActorContext,
  input: UpdateSavedViewInput,
  options: SavedViewOptions = {},
): SavedViewRecord {
  const now = (options.now ?? Date.now)()
  return db.transaction(tx => {
    const current = requireView(tx, actor.workspaceId, input.viewId)
    requireScopeExists(tx, actor.workspaceId, requireScopeKind(current.scopeKind), current.scopeId, { writable: true })
    if (input.patch.name === undefined && input.patch.config === undefined && input.patch.sortKey === undefined) {
      throw invalid("saved-view update carries no fields")
    }
    const name = input.patch.name === undefined ? undefined : requireName(input.patch.name)
    if (name !== undefined && name !== current.name) {
      const existing = tx.savedViews.list(actor.workspaceId, current.scopeKind, current.scopeId)
        .filter(view => view.id !== current.id)
      assertNameFree(existing, name)
    }
    const config = input.patch.config === undefined ? undefined : normalizeSavedViewConfig(input.patch.config)
    const sortKey = input.patch.sortKey === undefined ? undefined : requireSortKey(input.patch.sortKey)
    const updated = tx.savedViews.update(input.viewId, input.baseRev, {
      ...(name === undefined ? {} : { name }),
      ...(config === undefined ? {} : { config }),
      ...(sortKey === undefined ? {} : { sortKey }),
    }, now)
    tx.activity.append({
      entityKind: "saved-view",
      entityId: updated.id,
      event: "saved-view/updated",
      actorId: actor.actorId,
      at: now,
      uid: `${updated.id}:updated:${String(updated.rev)}`,
      payload: { name: updated.name, scopeKind: updated.scopeKind, scopeId: updated.scopeId },
    })
    tx.outbox.append({
      type: "saved-view/changed",
      entityKind: "saved-view",
      entityId: updated.id,
      rev: updated.rev,
      actorId: actor.actorId,
      at: now,
      payload: { scopeKind: updated.scopeKind, scopeId: updated.scopeId },
    })
    return updated
  })
}

/**
 * Soft-delete one view; work items are never changed.
 * @param db - database handle.
 * @param actor - acting principal.
 * @param input - view id and baseRev.
 * @param options - clock override.
 * @returns the deleted view row.
 */
export function deleteSavedView(
  db: MatterDb,
  actor: ActorContext,
  input: DeleteSavedViewInput,
  options: SavedViewOptions = {},
): SavedViewRecord {
  const now = (options.now ?? Date.now)()
  return db.transaction(tx => {
    const current = requireView(tx, actor.workspaceId, input.viewId)
    requireScopeExists(tx, actor.workspaceId, requireScopeKind(current.scopeKind), current.scopeId, { writable: true })
    const deleted = tx.savedViews.softDelete(input.viewId, input.baseRev, now, now)
    tx.activity.append({
      entityKind: "saved-view",
      entityId: deleted.id,
      event: "saved-view/deleted",
      actorId: actor.actorId,
      at: now,
      uid: `${deleted.id}:deleted:${String(deleted.rev)}`,
      payload: { name: current.name, scopeKind: current.scopeKind, scopeId: current.scopeId },
    })
    tx.outbox.append({
      type: "saved-view/deleted",
      entityKind: "saved-view",
      entityId: deleted.id,
      rev: deleted.rev,
      actorId: actor.actorId,
      at: now,
      payload: { scopeKind: deleted.scopeKind, scopeId: deleted.scopeId },
    })
    return deleted
  })
}

/**
 * Rewrite the tab order of all live views in one scope. The id list must be a
 * permutation of the live set; no missing or extra ids are accepted.
 * @param db - database handle.
 * @param actor - acting principal.
 * @param input - scope and complete id order.
 * @param options - clock override.
 * @returns views in the new order.
 */
export function reorderSavedViews(
  db: MatterDb,
  actor: ActorContext,
  input: ReorderSavedViewsInput,
  options: SavedViewOptions = {},
): readonly SavedViewRecord[] {
  const scope = requireScopeKind(input.scopeKind)
  const now = (options.now ?? Date.now)()
  return db.transaction(tx => {
    requireScopeExists(tx, actor.workspaceId, scope, input.scopeId, { writable: true })
    const current = tx.savedViews.list(actor.workspaceId, scope, input.scopeId)
    const live = new Set(current.map(view => view.id))
    if (input.ids.length !== current.length || new Set(input.ids).size !== input.ids.length
      || input.ids.some(id => !live.has(id))) {
      throw invalid("reorder must list every live saved view exactly once")
    }
    tx.savedViews.reorder(actor.workspaceId, scope, input.scopeId, input.ids, now)
    tx.activity.append({
      entityKind: "saved-view-scope",
      entityId: `${scope}:${input.scopeId}`,
      event: "saved-view/reordered",
      actorId: actor.actorId,
      at: now,
      uid: `${scope}:${input.scopeId}:reordered:${String(now)}`,
      payload: { ids: [...input.ids] },
    })
    tx.outbox.append({
      type: "saved-view/reordered",
      entityKind: "saved-view-scope",
      entityId: `${scope}:${input.scopeId}`,
      actorId: actor.actorId,
      at: now,
      payload: { scopeKind: scope, scopeId: input.scopeId, ids: [...input.ids] },
    })
    return tx.savedViews.list(actor.workspaceId, scope, input.scopeId)
  })
}

function validateFilter(raw: unknown): void {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) throw invalid("view config filter must be an object")
  const filter = raw as Record<string, unknown>
  if (filter["logic"] !== undefined && filter["logic"] !== "and" && filter["logic"] !== "or") {
    throw invalid("view config filter logic must be and or or")
  }
  if (filter["conditions"] !== undefined) {
    if (!Array.isArray(filter["conditions"])) throw invalid("view config filter conditions must be an array")
    for (const entry of filter["conditions"]) {
      if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
        throw invalid("view config filter condition must be an object")
      }
      const condition = entry as Record<string, unknown>
      if (typeof condition["field"] !== "string" || condition["field"].trim() === "") {
        throw invalid("view config filter condition needs a field")
      }
      if (typeof condition["op"] !== "string" || condition["op"].trim() === "") {
        throw invalid("view config filter condition needs an op")
      }
      if (typeof condition["value"] !== "string") throw invalid("view config filter condition value must be a string")
      if (condition["field"] === "projectId") throw invalid("view config must not filter by projectId")
    }
  }
}

function validateDisplay(raw: unknown): void {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) throw invalid("view config display must be an object")
  const display = raw as Record<string, unknown>
  for (const key of ["compact", "showEmptyGroups", "groupColor"] as const) {
    if (display[key] !== undefined && typeof display[key] !== "boolean") {
      throw invalid(`view config display.${key} must be a boolean`)
    }
  }
  if (display["properties"] !== undefined) {
    if (!Array.isArray(display["properties"]) || display["properties"].some(value => typeof value !== "string")) {
      throw invalid("view config display.properties must be a string array")
    }
  }
  if (display["timeline"] !== undefined) validateTimelineDisplay(display["timeline"])
}

function validateTimelineDisplay(raw: unknown): void {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw invalid("view config display.timeline must be an object")
  }
  const timeline = raw as Record<string, unknown>
  if (timeline["zoom"] !== undefined) {
    const zoom = timeline["zoom"]
    if (typeof zoom !== "string" || !(PROJECT_DATE_RESOLUTIONS as readonly string[]).includes(zoom)) {
      throw invalid("view config display.timeline.zoom must be day, month, quarter, half_year or year")
    }
  }
  for (const key of ["showHead", "showToday", "showMilestones", "showUnscheduled"] as const) {
    if (timeline[key] !== undefined && typeof timeline[key] !== "boolean") {
      throw invalid(`view config display.timeline.${key} must be a boolean`)
    }
  }
}

function rejectForbiddenKey(value: unknown): void {
  if (value === null || typeof value !== "object") return
  if (Array.isArray(value)) {
    for (const entry of value) rejectForbiddenKey(entry)
    return
  }
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (key === "projectId") throw invalid("view config must not carry projectId; the scope injects it")
    rejectForbiddenKey(child)
  }
}

function requireScopeKind(raw: string): SavedViewScopeKind {
  if (raw === "workspace") throw invalid("workspace-scoped saved views are not enabled yet")
  if (raw !== "project") throw invalid(`unknown saved-view scope ${JSON.stringify(raw)}`)
  return "project"
}

function requireName(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed === "") throw invalid("saved-view name must not be blank")
  if (trimmed.length > MAX_NAME) throw invalid(`saved-view name exceeds ${String(MAX_NAME)} characters`)
  return trimmed
}

function requireScopeExists(
  tx: { readonly projects: { get(id: string): { workspaceId: string; deletedAt?: number; archivedAt?: number; status?: string } | undefined } },
  workspaceId: string,
  scopeKind: SavedViewScopeKind,
  scopeId: string,
  options: { readonly writable?: boolean } = {},
): void {
  if (scopeKind !== "project") throw invalid(`saved-view scope ${JSON.stringify(scopeKind)} is not enabled yet`)
  const project = tx.projects.get(scopeId)
  if (project === undefined || project.workspaceId !== workspaceId || project.deletedAt !== undefined) {
    throw invalid(`project ${scopeId} is not available for saved views`)
  }
  if (options.writable === true && (project.archivedAt !== undefined || project.status === "archived")) {
    throw invalid(`project ${scopeId} is archived; saved views are read-only`)
  }
}

function requireView(
  tx: { readonly savedViews: { get(id: string): SavedViewRecord | undefined } },
  workspaceId: string,
  viewId: string,
): SavedViewRecord {
  const view = tx.savedViews.get(viewId)
  if (view === undefined || view.workspaceId !== workspaceId || view.deletedAt !== undefined) {
    throw new StorageError("storage/not-found", `no saved view ${viewId}`, { cause: { viewId } })
  }
  return view
}

function requireStored(view: SavedViewRecord | undefined, viewId: string): SavedViewRecord {
  if (view === undefined) throw invalid(`saved view ${viewId} was not stored`)
  return view
}

function assertNameFree(existing: readonly SavedViewRecord[], name: string): void {
  if (existing.some(view => view.name === name)) throw invalid(`saved-view name ${JSON.stringify(name)} is already used in this scope`)
}

function requireSortKey(raw: string): string {
  if (!/^\d{1,10}$/.test(raw)) throw invalid("view sortKey must be a non-negative decimal integer with at most 10 digits")
  const value = Number(raw)
  if (!Number.isSafeInteger(value) || value > MAX_SORT_KEY) throw invalid("view sortKey exceeds the safe range")
  return raw.padStart(10, "0")
}

function nextSortKey(tail: string | undefined): string {
  const value = tail === undefined ? 0 : Number(tail)
  if (!Number.isFinite(value) || value + 1000 > MAX_SORT_KEY) throw invalid("saved-view order key has no room for another append")
  return String(value + 1000).padStart(10, "0")
}

function invalid(message: string): StorageError {
  return new StorageError("storage/invalid-request", message)
}
