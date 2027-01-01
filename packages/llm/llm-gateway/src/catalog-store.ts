/**
 * Durable catalog store for the gateway. Mirrors the `@matter/llm-catalog`
 * store key and copy semantics while enforcing 0600 atomic writes in the
 * gateway data directory.
 *
 * @module @matter/llm-gateway/catalog-store
 */

import { existsSync, readFileSync } from "node:fs"
import { modelKeyOf, providerKeyOf } from "@matter/llm-catalog-kit"
import type { CatalogOverlay, CatalogStore, ModelState, ProviderState, SourceState } from "@matter/llm-catalog"
import { writeJsonAtomic } from "./atomic.ts"
import type { Logger } from "./logs.ts"

interface StoreSnapshot {
  readonly version: 1
  readonly providers: readonly ProviderState[]
  readonly models: readonly ModelState[]
  readonly overlays: readonly CatalogOverlay[]
  readonly sources: readonly SourceState[]
}

function emptySnapshot(): StoreSnapshot {
  return { version: 1, providers: [], models: [], overlays: [], sources: [] }
}

function sourceKey(state: Pick<SourceState, "provider" | "source">): string {
  return `${providerKeyOf(state.provider)}/${state.source}`
}

/** Owner-only JSON catalog store. Missing or corrupt files degrade to empty state. */
export class GatewayCatalogStore implements CatalogStore {
  private readonly path: string
  private readonly logger: Logger | undefined
  private readonly providers = new Map<string, ProviderState>()
  private readonly models = new Map<string, ModelState>()
  private readonly overlays = new Map<string, CatalogOverlay>()
  private readonly sources = new Map<string, SourceState>()

  /**
   * @param path - catalog snapshot path (`gateway-catalog.json`).
   * @param logger - optional warning sink for corrupt snapshots.
   */
  constructor(path: string, logger?: Logger) {
    this.path = path
    this.logger = logger
    const snapshot = this.load()
    for (const row of snapshot.providers) this.providers.set(providerKeyOf(row.provider), structuredClone(row))
    for (const row of snapshot.models) this.models.set(modelKeyOf(row.provider, row.model), structuredClone(row))
    for (const row of snapshot.overlays) this.overlays.set(modelKeyOf(row.provider, row.model), structuredClone(row))
    for (const row of snapshot.sources) this.sources.set(sourceKey(row), structuredClone(row))
  }

  private load(): StoreSnapshot {
    if (!existsSync(this.path)) return emptySnapshot()
    try {
      const parsed = JSON.parse(readFileSync(this.path, "utf8")) as Partial<StoreSnapshot>
      if (parsed === null || typeof parsed !== "object" || parsed.version !== 1) {
        this.logger?.warn(`catalog snapshot ignored: unsupported shape (${this.path})`)
        return emptySnapshot()
      }
      return {
        version: 1,
        providers: Array.isArray(parsed.providers) ? parsed.providers : [],
        models: Array.isArray(parsed.models) ? parsed.models : [],
        overlays: Array.isArray(parsed.overlays) ? parsed.overlays : [],
        sources: Array.isArray(parsed.sources) ? parsed.sources : [],
      }
    } catch (error) {
      this.logger?.warn(`catalog snapshot unreadable, starting empty: ${error instanceof Error ? error.message : String(error)}`)
      return emptySnapshot()
    }
  }

  private flush(): void {
    try {
      writeJsonAtomic(this.path, {
        version: 1,
        providers: [...this.providers.values()],
        models: [...this.models.values()],
        overlays: [...this.overlays.values()],
        sources: [...this.sources.values()],
      })
    } catch (error) {
      this.logger?.warn(`catalog snapshot write failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  getProvider(provider: string): ProviderState | undefined {
    const row = this.providers.get(providerKeyOf(provider))
    return row === undefined ? undefined : structuredClone(row)
  }

  putProvider(state: ProviderState): void {
    this.providers.set(providerKeyOf(state.provider), structuredClone(state))
    this.flush()
  }

  listProviders(): readonly ProviderState[] {
    return [...this.providers.values()].map((row) => structuredClone(row))
  }

  getModel(provider: string, model: string): ModelState | undefined {
    const row = this.models.get(modelKeyOf(provider, model))
    return row === undefined ? undefined : structuredClone(row)
  }

  putModel(state: ModelState): void {
    this.models.set(modelKeyOf(state.provider, state.model), structuredClone(state))
    this.flush()
  }

  putModels(states: readonly ModelState[]): void {
    for (const state of states) this.models.set(modelKeyOf(state.provider, state.model), structuredClone(state))
    this.flush()
  }

  listModels(provider?: string): readonly ModelState[] {
    return [...this.models.values()]
      .filter((row) => provider === undefined || row.provider === provider)
      .map((row) => structuredClone(row))
      .sort((left, right) => left.model.localeCompare(right.model))
  }

  getOverlay(provider: string, model: string): CatalogOverlay | undefined {
    const row = this.overlays.get(modelKeyOf(provider, model))
    return row === undefined ? undefined : structuredClone(row)
  }

  putOverlays(overlays: readonly CatalogOverlay[]): void {
    for (const overlay of overlays) this.overlays.set(modelKeyOf(overlay.provider, overlay.model), structuredClone(overlay))
    this.flush()
  }

  putOverlay(overlay: CatalogOverlay): void {
    this.overlays.set(modelKeyOf(overlay.provider, overlay.model), structuredClone(overlay))
    this.flush()
  }

  listOverlays(provider?: string): readonly CatalogOverlay[] {
    return [...this.overlays.values()]
      .filter((row) => provider === undefined || row.provider === provider)
      .map((row) => structuredClone(row))
  }

  getSourceState(provider: string, source: SourceState["source"]): SourceState | undefined {
    const row = this.sources.get(`${providerKeyOf(provider)}/${source}`)
    return row === undefined ? undefined : structuredClone(row)
  }

  putSourceState(state: SourceState): void {
    this.sources.set(sourceKey(state), structuredClone(state))
    this.flush()
  }

  listSourceStates(provider?: string): readonly SourceState[] {
    return [...this.sources.values()]
      .filter((row) => provider === undefined || row.provider === provider)
      .map((row) => structuredClone(row))
  }
}
