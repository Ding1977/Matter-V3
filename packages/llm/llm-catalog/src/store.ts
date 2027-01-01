/**
 * Storage seam for catalog state. The in-memory implementation is the
 * reference behavior; a persistent store must preserve the same copies and
 * key normalization.
 *
 * @module @matter/llm-catalog/store
 */

import { modelKeyOf, providerKeyOf } from "@matter/llm-catalog-kit"
import type { CatalogOverlay, ModelState, ProviderState, SourceState } from "./types.ts"

/** Read/write seam for catalog rows. */
export interface CatalogStore {
  /** One provider row, or `undefined`. */
  getProvider(provider: string): ProviderState | undefined
  /** Insert or replace one provider row. */
  putProvider(state: ProviderState): void
  /** Every provider row. */
  listProviders(): readonly ProviderState[]
  /** One model row, or `undefined`. */
  getModel(provider: string, model: string): ModelState | undefined
  /** Insert or replace one model row. */
  putModel(state: ModelState): void
  /** Insert or replace several model rows as one storage operation. */
  putModels?(states: readonly ModelState[]): void
  /** Every model row, optionally filtered by provider. */
  listModels(provider?: string): readonly ModelState[]
  /** One overlay row, or `undefined`. */
  getOverlay(provider: string, model: string): CatalogOverlay | undefined
  /** Insert or replace one overlay row. */
  putOverlay(overlay: CatalogOverlay): void
  /** Insert or replace several overlay rows as one storage operation. */
  putOverlays?(overlays: readonly CatalogOverlay[]): void
  /** Every overlay row, optionally filtered by provider. */
  listOverlays(provider?: string): readonly CatalogOverlay[]
  /** One source cursor, or `undefined`. */
  getSourceState(provider: string, source: SourceState["source"]): SourceState | undefined
  /** Insert or replace one source cursor. */
  putSourceState(state: SourceState): void
  /** Every source cursor, optionally filtered by provider. */
  listSourceStates(provider?: string): readonly SourceState[]
}

/** In-memory store used by tests, the demo, and the first deployment. */
export class MemoryCatalogStore implements CatalogStore {
  private readonly providers = new Map<string, ProviderState>()
  private readonly models = new Map<string, ModelState>()
  private readonly overlays = new Map<string, CatalogOverlay>()
  private readonly sources = new Map<string, SourceState>()

  public getProvider(provider: string): ProviderState | undefined {
    const row = this.providers.get(providerKeyOf(provider))
    return row === undefined ? undefined : structuredClone(row)
  }

  public putProvider(state: ProviderState): void {
    this.providers.set(providerKeyOf(state.provider), structuredClone(state))
  }

  public listProviders(): readonly ProviderState[] {
    return [...this.providers.values()].map((row) => structuredClone(row))
  }

  public getModel(provider: string, model: string): ModelState | undefined {
    const row = this.models.get(modelKeyOf(provider, model))
    return row === undefined ? undefined : structuredClone(row)
  }

  public putModel(state: ModelState): void {
    this.models.set(modelKeyOf(state.provider, state.model), structuredClone(state))
  }

  public putModels(states: readonly ModelState[]): void {
    for (const state of states) this.models.set(modelKeyOf(state.provider, state.model), structuredClone(state))
  }

  public listModels(provider?: string): readonly ModelState[] {
    const rows = [...this.models.values()]
      .filter((row) => provider === undefined || row.provider === provider)
      .map((row) => structuredClone(row))
    return rows.sort((left, right) => left.model.localeCompare(right.model))
  }

  public getOverlay(provider: string, model: string): CatalogOverlay | undefined {
    const row = this.overlays.get(modelKeyOf(provider, model))
    return row === undefined ? undefined : structuredClone(row)
  }

  public putOverlay(overlay: CatalogOverlay): void {
    this.overlays.set(modelKeyOf(overlay.provider, overlay.model), structuredClone(overlay))
  }

  public putOverlays(overlays: readonly CatalogOverlay[]): void {
    for (const overlay of overlays) this.overlays.set(modelKeyOf(overlay.provider, overlay.model), structuredClone(overlay))
  }

  public listOverlays(provider?: string): readonly CatalogOverlay[] {
    return [...this.overlays.values()]
      .filter((row) => provider === undefined || row.provider === provider)
      .map((row) => structuredClone(row))
  }

  public getSourceState(provider: string, source: SourceState["source"]): SourceState | undefined {
    const row = this.sources.get(`${providerKeyOf(provider)}/${source}`)
    return row === undefined ? undefined : structuredClone(row)
  }

  public putSourceState(state: SourceState): void {
    this.sources.set(`${providerKeyOf(state.provider)}/${state.source}`, structuredClone(state))
  }

  public listSourceStates(provider?: string): readonly SourceState[] {
    return [...this.sources.values()]
      .filter((row) => provider === undefined || row.provider === provider)
      .map((row) => structuredClone(row))
  }
}
