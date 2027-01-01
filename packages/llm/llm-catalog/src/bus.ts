/**
 * Catalog bus: registers sources, merges observations, writes state, and
 * exposes the read views and directory seam.
 *
 * @module @matter/llm-catalog/bus
 */

import {
  LLM_EVENTS,
  LlmEventBus,
  modelBadgeOf,
  type CatalogModel,
  type CatalogProviderFacts,
  type CatalogSnapshot,
  type CatalogSource,
  type CatalogSourceId,
  type LlmModelDirectory,
} from "@matter/llm-catalog-kit"
import { diffModelStates, mergeSnapshots } from "./merge.ts"
import type { CatalogStore } from "./store.ts"
import type {
  CatalogOverlay,
  CatalogOverlayPatch,
  CatalogSyncResult,
  ModelRow,
  ModelState,
  ProviderState,
  ProviderView,
  SelectableOverview,
  ServingMode,
  SourceState,
  SourceSyncStatus,
} from "./types.ts"

/** Options for the catalog bus. */
export interface LlmCatalogOptions {
  /** Clock used for observations; tests pin it. */
  readonly now?: () => Date
  /** Shared event bus; a private one is created when omitted. */
  readonly events?: LlmEventBus
}

/** Human-readable message for an unknown failure. */
function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

/** Catalog control plane. */
export class LlmCatalogBus {
  private readonly store: CatalogStore
  // Sources are keyed by identity, not by id: one provider deployment may run
  // several curated sources that all report `manual`, and each answers only
  // for its own provider.
  private readonly sourceSet = new Set<CatalogSource>()
  private readonly managed = new Set<string>()
  private readonly events: LlmEventBus
  private readonly now: () => Date

  /**
   * @param store - state store.
   * @param options - clock and event bus.
   */
  constructor(store: CatalogStore, options: LlmCatalogOptions = {}) {
    this.store = store
    this.events = options.events ?? new LlmEventBus()
    this.now = options.now ?? (() => new Date())
  }

  /** Shared event bus. */
  public eventBus(): LlmEventBus {
    return this.events
  }

  /** Register one source; returns an unsubscribe function. */
  public registerSource(source: CatalogSource): () => void {
    this.sourceSet.add(source)
    return () => {
      this.sourceSet.delete(source)
    }
  }

  /** Registered source ids, in registration order. */
  public sources(): readonly CatalogSourceId[] {
    const ids: CatalogSourceId[] = []
    for (const source of this.sourceSet) if (!ids.includes(source.id)) ids.push(source.id)
    return ids
  }

  /** Mark a provider as deployment-managed so `syncAll` includes it. */
  public manage(provider: string): void {
    this.managed.add(provider)
  }

  /** Managed provider ids, including providers that already have state. */
  public managedProviders(): readonly string[] {
    const ids = new Set(this.store.listProviders().map((row) => row.provider))
    for (const provider of this.managed) ids.add(provider)
    return [...ids].sort()
  }

  /** Sync every managed provider. */
  public async syncAll(options?: { readonly signal?: AbortSignal }): Promise<readonly CatalogSyncResult[]> {
    const results: CatalogSyncResult[] = []
    for (const provider of this.managedProviders()) {
      results.push(await this.sync(provider, options))
    }
    return results
  }

  /**
   * Sync one provider through every applicable source.
   * @param provider - provider to observe.
   * @param options - cancellation and a freshness window; a provider synced
   *   within `minIntervalMs` is returned unchanged without touching any source.
   */
  public async sync(
    provider: string,
    options?: { readonly signal?: AbortSignal; readonly minIntervalMs?: number },
  ): Promise<CatalogSyncResult> {
    const fresh = this.freshResult(provider, options?.minIntervalMs)
    if (fresh !== undefined) return fresh
    const applicable = [...this.sourceSet].filter((source) => source.supports(provider))
    if (applicable.length === 0) {
      this.recordFailure(provider, "no catalog source applies to this provider")
      return { ok: false, provider, created: 0, updated: 0, gone: 0, sources: [] }
    }
    const snapshots: CatalogSnapshot[] = []
    const statuses: SourceSyncStatus[] = []
    for (const source of applicable) {
      try {
        const result = await source.snapshot(provider, options)
        if (!result.ok) {
          statuses.push({ source: source.id, applicable: result.applicable, ok: false, error: result.error })
          if (result.applicable) {
            const previous = this.store.getSourceState(provider, source.id)
            this.store.putSourceState({
              provider,
              source: source.id,
              version: previous?.version ?? "",
              observedAt: previous?.observedAt ?? this.now().toISOString(),
              lastError: result.error,
            })
          }
          continue
        }
        snapshots.push(result.snapshot)
        statuses.push({ source: source.id, applicable: true, ok: true, version: result.snapshot.version })
        this.store.putSourceState({
          provider,
          source: source.id,
          version: result.snapshot.version,
          observedAt: result.snapshot.observedAt,
        })
      } catch (error) {
        const message = errorMessage(error)
        statuses.push({ source: source.id, applicable: true, ok: false, error: message })
        const previous = this.store.getSourceState(provider, source.id)
        this.store.putSourceState({
          provider,
          source: source.id,
          version: previous?.version ?? "",
          observedAt: previous?.observedAt ?? this.now().toISOString(),
          lastError: message,
        })
      }
    }
    if (snapshots.length === 0) {
      this.recordFailure(provider, statuses.map((status) => status.error).filter(Boolean).join("; ") || "all sources failed")
      return { ok: false, provider, created: 0, updated: 0, gone: 0, sources: statuses }
    }
    const merged = mergeSnapshots(provider, snapshots)
    const previousProvider = this.store.getProvider(provider)
    const previousModels = this.store.listModels(provider)
    const at = this.now().toISOString()
    const allSucceeded = statuses.every((status) => status.ok || !status.applicable)
    const allowGone = allSucceeded && merged.models.length > 0
    const diff = diffModelStates(previousModels, merged.models, at, allowGone)
    if (this.store.putModels !== undefined) this.store.putModels(diff.rows)
    else for (const row of diff.rows) this.store.putModel(row)
    const servingMode: ServingMode = previousProvider?.servingMode ?? "all"
    const nextProvider: ProviderState = {
      provider,
      enabled: previousProvider?.enabled ?? true,
      inCatalog: true,
      catalogVersion: merged.version,
      lastSyncedAt: at,
      servingMode,
      ...(previousProvider?.alias === undefined ? {} : { alias: previousProvider.alias }),
      ...(previousProvider?.allowlist === undefined ? {} : { allowlist: previousProvider.allowlist }),
    }
    this.store.putProvider(nextProvider)
    const upgraded = previousProvider?.catalogVersion !== undefined && previousProvider.catalogVersion !== merged.version
    this.events.emit(LLM_EVENTS.catalogChanged, {
      provider,
      created: diff.created,
      updated: diff.updated,
      gone: diff.gone,
      version: merged.version,
    })
    if (upgraded) {
      this.events.emit(LLM_EVENTS.catalogUpgraded, {
        provider,
        from: previousProvider?.catalogVersion,
        to: merged.version,
        created: diff.created,
        updated: diff.updated,
        gone: diff.gone,
      })
    }
    return {
      ok: true,
      provider,
      created: diff.created,
      updated: diff.updated,
      gone: diff.gone,
      version: merged.version,
      sources: statuses,
      ...(merged.models.length === 0 ? { warning: "catalog is empty; gone transitions were suppressed" } : {}),
    }
  }

  /**
   * Result for a provider observed inside the caller's freshness window. The
   * upstream listings send no validators, so re-reading them is the only way to
   * learn they changed; skipping keeps boot and repeated opens off the network.
   */
  private freshResult(provider: string, minIntervalMs: number | undefined): CatalogSyncResult | undefined {
    if (minIntervalMs === undefined || minIntervalMs <= 0) return undefined
    const state = this.store.getProvider(provider)
    if (state === undefined || state.lastError !== undefined) return undefined
    if (state.lastSyncedAt === undefined) return undefined
    const observedAt = Date.parse(state.lastSyncedAt)
    if (!Number.isFinite(observedAt) || this.now().getTime() - observedAt >= minIntervalMs) return undefined
    return {
      ok: true,
      provider,
      created: 0,
      updated: 0,
      gone: 0,
      version: state.catalogVersion,
      sources: [],
      skipped: true,
    }
  }

  /** Record a failed sync without creating a provider row. */
  private recordFailure(provider: string, message: string): void {
    const current = this.store.getProvider(provider)
    if (current === undefined) return
    this.store.putProvider({ ...current, lastError: message })
  }

  /** Every provider any source can describe, without creating state. */
  public listCatalogProviders(): readonly CatalogProviderFacts[] {
    const byProvider = new Map<string, CatalogProviderFacts>()
    for (const source of this.sourceSet) {
      for (const facts of source.listProviders?.() ?? []) {
        if (!byProvider.has(facts.provider)) byProvider.set(facts.provider, facts)
      }
    }
    return [...byProvider.values()].sort((left, right) => left.provider.localeCompare(right.provider))
  }

  /** Provider facts from the catalog face, if any source reports them. */
  public providerFactsOf(provider: string): CatalogProviderFacts | undefined {
    return this.listCatalogProviders().find((facts) => facts.provider === provider)
  }

  /** Provider cards. */
  public listProviders(): readonly ProviderView[] {
    return this.store.listProviders().map((state) => {
      const facts = this.providerFactsOf(state.provider)
      const rows = this.modelRows(state.provider)
      return {
        provider: state.provider,
        displayName: state.alias ?? facts?.displayName ?? state.provider,
        enabled: state.enabled,
        inCatalog: state.inCatalog,
        ...(facts === undefined ? {} : { facts }),
        ...(state.catalogVersion === undefined ? {} : { catalogVersion: state.catalogVersion }),
        ...(state.lastSyncedAt === undefined ? {} : { lastSyncedAt: state.lastSyncedAt }),
        ...(state.lastError === undefined ? {} : { lastError: state.lastError }),
        servingMode: state.servingMode,
        ...(state.allowlist === undefined ? {} : { allowlist: state.allowlist }),
        modelCount: rows.filter((row) => row.inCatalog).length,
        selectableCount: rows.filter((row) => row.selectable).length,
      }
    })
  }

  /** Model rows, optionally filtered by provider. */
  public listModels(provider?: string): readonly ModelRow[] {
    return this.modelRows(provider)
  }

  /** Model rows, optionally filtered by provider. */
  public listModelViews(provider?: string): readonly ModelRow[] {
    return this.modelRows(provider)
  }

  /** Build rows by joining state, facts, overlay, and provider state. */
  private modelRows(provider?: string): readonly ModelRow[] {
    const states = this.store.listModels(provider)
    return states.map((state) => {
      const overlay = this.store.getOverlay(state.provider, state.model) ?? defaultOverlay(state.provider, state.model)
      const providerState = this.store.getProvider(state.provider)
      const enabled = providerState?.enabled ?? true
      const inCatalog = state.inCatalog && state.status !== "gone"
      const selectable = inCatalog && state.status === "known" && state.served && !overlay.hidden && !overlay.blocked && enabled
      return rowOf(state, overlay, enabled, providerState?.inCatalog ?? true, inCatalog, selectable)
    })
  }

  /** Selector projection grouped by provider. */
  public selectableOverview(options: { readonly provider?: string } = {}): SelectableOverview {
    const rows = this.modelRows(options.provider).filter((row) => row.selectable)
    const grouped = new Map<string, ModelRow[]>()
    for (const row of rows) {
      const list = grouped.get(row.provider) ?? []
      list.push(row)
      grouped.set(row.provider, list)
    }
    const providers = [...grouped.entries()]
      .map(([provider, models]) => ({
        provider,
        displayName: this.store.getProvider(provider)?.alias ?? this.providerFactsOf(provider)?.displayName ?? provider,
        models,
      }))
      .sort((left, right) => left.provider.localeCompare(right.provider))
    return { providers, total: rows.length }
  }

  /** Set the provider soft-disable gate. */
  public setProviderEnabled(provider: string, enabled: boolean): void {
    const current = this.ensureProvider(provider)
    this.store.putProvider({ ...current, enabled })
    this.events.emit(LLM_EVENTS.catalogChanged, { provider, created: 0, updated: 0, gone: 0, reason: "enabled" })
  }

  /** Set how a provider selects served models. */
  public setServingMode(provider: string, mode: ServingMode, allowlist?: readonly string[]): void {
    const current = this.ensureProvider(provider)
    this.store.putProvider({
      ...current,
      servingMode: mode,
      ...(allowlist === undefined ? {} : { allowlist }),
    })
    this.events.emit(LLM_EVENTS.catalogChanged, { provider, created: 0, updated: 0, gone: 0, reason: "serving" })
  }

  /** Merge one overlay edit; omitted fields keep their current value. */
  private mergeOverlay(provider: string, model: string, patch: CatalogOverlayPatch): CatalogOverlay {
    const current = this.store.getOverlay(provider, model) ?? defaultOverlay(provider, model)
    const { alias: currentAlias, note: currentNote, patch: currentPatch, ...rest } = current
    const nextAlias = nextOptional(currentAlias, patch.alias)
    const nextNote = nextOptional(currentNote, patch.note)
    const nextPinned = patch.pinned ?? current.pinned
    const nextPatch = patch.patch === undefined ? currentPatch : patch.patch
    return {
      ...rest,
      hidden: patch.hidden ?? current.hidden,
      blocked: patch.blocked ?? current.blocked,
      ...(nextAlias === undefined ? {} : { alias: nextAlias }),
      ...(nextPinned === undefined ? {} : { pinned: nextPinned }),
      ...(nextNote === undefined ? {} : { note: nextNote }),
      ...(nextPatch === undefined ? {} : { patch: nextPatch }),
    }
  }

  /** Merge one overlay edit; omitted fields keep their current value. */
  public patchOverlay(provider: string, model: string, patch: CatalogOverlayPatch): CatalogOverlay {
    const next = this.mergeOverlay(provider, model, patch)
    this.store.putOverlay(next)
    this.events.emit(LLM_EVENTS.catalogChanged, { provider, created: 0, updated: 1, gone: 0, reason: "overlay" })
    return next
  }

  /** Merge one overlay edit across many models with a single store write and event. */
  public patchOverlays(provider: string, models: readonly string[], patch: CatalogOverlayPatch): readonly CatalogOverlay[] {
    const nexts = models.map(model => this.mergeOverlay(provider, model, patch))
    if (nexts.length === 0) return []
    if (this.store.putOverlays !== undefined) this.store.putOverlays(nexts)
    else for (const next of nexts) this.store.putOverlay(next)
    this.events.emit(LLM_EVENTS.catalogChanged, { provider, created: 0, updated: nexts.length, gone: 0, reason: "overlay" })
    return nexts
  }

  /** Write back the serving projection. */
  public recordServing(provider: string, ids: readonly string[], appliedVersion?: string): void {
    const served = new Set(ids)
    const rows = this.store.listModels(provider).map((row) => ({
      ...row,
      served: served.has(row.model),
      ...(appliedVersion === undefined ? {} : { appliedVersion }),
    }))
    if (this.store.putModels !== undefined) this.store.putModels(rows)
    else for (const row of rows) this.store.putModel(row)
  }

  /** Source diagnostics for one provider. */
  public listModelSources(provider: string): readonly SourceState[] {
    return this.store.listSourceStates(provider)
  }

  /** Read-only directory consumed by the pi-ai adapter. */
  public directory(_provider: string): LlmModelDirectory {
    const snapshot = (id: string): {
      readonly rows: readonly ModelRow[]
      readonly state: ProviderState | undefined
      readonly overrides: Readonly<Record<string, NonNullable<CatalogOverlay["patch"]>>>
    } => {
      const rows = this.modelRows(id)
      const overrides: Record<string, NonNullable<CatalogOverlay["patch"]>> = {}
      for (const row of rows) {
        if (row.patch !== undefined) overrides[row.model] = row.patch
      }
      return { rows, state: this.store.getProvider(id), overrides }
    }
    return {
      providerFacts: (id) => this.providerFactsOf(id),
      catalog: (id) => this.store.listModels(id).filter((state) => state.inCatalog).map((state) => state.facts),
      served: (id) => {
        const { rows, state } = snapshot(id)
        return state?.servingMode === "subset"
          ? (state.allowlist ?? []).filter((model) => rows.some((row) => row.model === model && row.inCatalog))
          : "all"
      },
      blocked: (id) => snapshot(id).rows.filter((row) => row.blocked).map((row) => row.model),
      overrides: (id) => snapshot(id).overrides,
      selectable: (id) => snapshot(id).rows.filter((row) => row.selectable).map((row) => row.model),
    }
  }

  /** Ensure a provider row exists for intent writes. */
  private ensureProvider(provider: string): ProviderState {
    return this.store.getProvider(provider) ?? {
      provider,
      enabled: true,
      inCatalog: false,
      servingMode: "all",
    }
  }
}

/** Default overlay for a model without human intent. */
function defaultOverlay(provider: string, model: string): CatalogOverlay {
  return { provider, model, hidden: false, blocked: false }
}

/** Apply an optional string patch; an empty string clears the value. */
function nextOptional(current: string | undefined, patch: string | undefined): string | undefined {
  if (patch === undefined) return current
  if (patch.length === 0) return undefined
  return patch
}

/** Join one state row into a view row. */
function rowOf(
  state: ModelState,
  overlay: CatalogOverlay,
  providerEnabled: boolean,
  providerInCatalog: boolean,
  inCatalog: boolean,
  selectable: boolean,
): ModelRow {
  const facts: CatalogModel = state.facts
  const badge = modelBadgeOf(facts)
  return {
    provider: state.provider,
    model: state.model,
    ...(facts.upstreamId === undefined ? {} : { upstreamId: facts.upstreamId }),
    name: facts.name,
    displayName: overlay.alias ?? facts.displayName,
    ...(badge === undefined ? {} : { badge }),
    ...(facts.description === undefined ? {} : { description: facts.description }),
    ...(facts.family === undefined ? {} : { family: facts.family }),
    type: facts.type,
    ...(facts.releaseDate === undefined ? {} : { releaseDate: facts.releaseDate }),
    ...(facts.api === undefined ? {} : { api: facts.api }),
    ...(facts.baseUrl === undefined ? {} : { baseUrl: facts.baseUrl }),
    ...(facts.contextWindow === undefined ? {} : { contextWindow: facts.contextWindow }),
    ...(facts.inputLimit === undefined ? {} : { inputLimit: facts.inputLimit }),
    ...(facts.maxTokens === undefined ? {} : { maxTokens: facts.maxTokens }),
    ...(facts.inputModalities === undefined ? {} : { inputModalities: facts.inputModalities }),
    ...(facts.outputModalities === undefined ? {} : { outputModalities: facts.outputModalities }),
    ...(facts.toolCall === undefined ? {} : { toolCall: facts.toolCall }),
    ...(facts.freeformInput === undefined ? {} : { freeformInput: facts.freeformInput }),
    ...(facts.reasoning === undefined ? {} : { reasoning: facts.reasoning }),
    ...(facts.cost === undefined ? {} : { referenceCost: facts.cost }),
    ...(facts.offer === undefined ? {} : { offer: facts.offer }),
    status: state.status,
    source: state.source,
    factsHash: state.factsHash,
    providerEnabled,
    providerInCatalog,
    inCatalog,
    served: state.served,
    selectable,
    hidden: overlay.hidden,
    blocked: overlay.blocked,
    pinned: overlay.pinned ?? false,
    ...(overlay.note === undefined ? {} : { note: overlay.note }),
    ...(overlay.patch === undefined ? {} : { patch: overlay.patch }),
  }
}
