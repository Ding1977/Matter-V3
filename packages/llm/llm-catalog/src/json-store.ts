/**
 * Durable JSON catalog store. State is small and config-like, so each mutation
 * writes an atomic snapshot; the key and copy semantics match the in-memory store.
 *
 * @module @matter/llm-catalog/json-store
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"
import { modelKeyOf, providerKeyOf } from "@matter/llm-catalog-kit"
import type { CatalogStore } from "./store.ts"
import type { CatalogOverlay, ModelState, ProviderState, SourceState } from "./types.ts"

/** On-disk catalog shape. */
export interface CatalogStoreSnapshot {
  /** Format version. */
  readonly version: 1
  /** Provider rows. */
  readonly providers: readonly ProviderState[]
  /** Model rows. */
  readonly models: readonly ModelState[]
  /** Overlay rows. */
  readonly overlays: readonly CatalogOverlay[]
  /** Source cursors. */
  readonly sources: readonly SourceState[]
}

/** Empty snapshot. */
function emptySnapshot(): CatalogStoreSnapshot {
  return { version: 1, providers: [], models: [], overlays: [], sources: [] }
}

/** Read a snapshot from disk; a missing file is an empty state. */
function readSnapshot(path: string): CatalogStoreSnapshot {
  if (!existsSync(path)) return emptySnapshot()
  const parsed: unknown = JSON.parse(readFileSync(path, "utf8"))
  if (parsed === null || typeof parsed !== "object") throw new Error(`catalog store ${path}: not an object`)
  const record = parsed as Partial<CatalogStoreSnapshot>
  if (record.version !== 1) throw new Error(`catalog store ${path}: unsupported version`)
  return {
    version: 1,
    providers: Array.isArray(record.providers) ? record.providers : [],
    models: Array.isArray(record.models) ? record.models : [],
    overlays: Array.isArray(record.overlays) ? record.overlays : [],
    sources: Array.isArray(record.sources) ? record.sources : [],
  }
}

/** Write one snapshot atomically. */
function writeSnapshot(path: string, snapshot: CatalogStoreSnapshot): void {
  mkdirSync(dirname(path), { recursive: true })
  const temporary = `${path}.tmp`
  writeFileSync(temporary, `${JSON.stringify(snapshot, null, 2)}\n`)
  renameSync(temporary, path)
}

/** Durable catalog store backed by one JSON file. */
export class JsonCatalogStore implements CatalogStore {
  private readonly path: string
  private readonly providers = new Map<string, ProviderState>()
  private readonly models = new Map<string, ModelState>()
  private readonly overlays = new Map<string, CatalogOverlay>()
  private readonly sources = new Map<string, SourceState>()

  /**
   * @param path - snapshot file.
   */
  constructor(path: string) {
    this.path = path
    const snapshot = readSnapshot(path)
    for (const row of snapshot.providers) this.providers.set(providerKeyOf(row.provider), structuredClone(row))
    for (const row of snapshot.models) this.models.set(modelKeyOf(row.provider, row.model), structuredClone(row))
    for (const row of snapshot.overlays) this.overlays.set(modelKeyOf(row.provider, row.model), structuredClone(row))
    for (const row of snapshot.sources) this.sources.set(sourceKey(row), structuredClone(row))
  }

  /** Persist the current maps. */
  private flush(): void {
    writeSnapshot(this.path, {
      version: 1,
      providers: [...this.providers.values()],
      models: [...this.models.values()],
      overlays: [...this.overlays.values()],
      sources: [...this.sources.values()],
    })
  }

  public getProvider(provider: string): ProviderState | undefined {
    const row = this.providers.get(providerKeyOf(provider))
    return row === undefined ? undefined : structuredClone(row)
  }

  public putProvider(state: ProviderState): void {
    this.providers.set(providerKeyOf(state.provider), structuredClone(state))
    this.flush()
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
    this.flush()
  }

  public putModels(states: readonly ModelState[]): void {
    for (const state of states) this.models.set(modelKeyOf(state.provider, state.model), structuredClone(state))
    this.flush()
  }

  public listModels(provider?: string): readonly ModelState[] {
    return [...this.models.values()]
      .filter((row) => provider === undefined || row.provider === provider)
      .map((row) => structuredClone(row))
      .sort((left, right) => left.model.localeCompare(right.model))
  }

  public getOverlay(provider: string, model: string): CatalogOverlay | undefined {
    const row = this.overlays.get(modelKeyOf(provider, model))
    return row === undefined ? undefined : structuredClone(row)
  }

  public putOverlays(overlays: readonly CatalogOverlay[]): void {
    for (const overlay of overlays) this.overlays.set(modelKeyOf(overlay.provider, overlay.model), structuredClone(overlay))
    this.flush()
  }

  public putOverlay(overlay: CatalogOverlay): void {
    this.overlays.set(modelKeyOf(overlay.provider, overlay.model), structuredClone(overlay))
    this.flush()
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
    this.sources.set(sourceKey(state), structuredClone(state))
    this.flush()
  }

  public listSourceStates(provider?: string): readonly SourceState[] {
    return [...this.sources.values()]
      .filter((row) => provider === undefined || row.provider === provider)
      .map((row) => structuredClone(row))
  }
}

/** Source cursor key. */
function sourceKey(state: SourceState): string {
  return `${providerKeyOf(state.provider)}/${state.source}`
}
