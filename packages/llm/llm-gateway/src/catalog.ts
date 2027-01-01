/**
 * Gateway catalog: wraps `LlmCatalogBus` with the gateway's durable store,
 * builds namespace model entries for `/v1/models`, and resolves request model
 * ids to one provider/model pair.
 *
 * @module @matter/llm-gateway/catalog
 */

import type { AgentUpstream } from "@matter/llm-agent"
import { LlmCatalogBus, type CatalogOverlay, type CatalogOverlayPatch, type CatalogSyncResult, type ModelRow, type ProviderState } from "@matter/llm-catalog"
import { GatewayCatalogStore } from "./catalog-store.ts"
import {
  GATEWAY_PROVIDER_IDS,
  PRIVATE_PROVIDER_IDS,
  isGatewayProviderId,
  type GatewayConfig,
  type GatewayProviderId,
  type PrivateProviderId,
  type ProviderKind,
  providerKind,
} from "./config.ts"
import type { CredentialResolver } from "./credentials.ts"
import { safeMessage, type Logger } from "./logs.ts"
import { PROVIDER_LABELS } from "./config.ts"
import { createGatewayCatalogSources, type GatewayCatalogSources } from "./sources.ts"

/** Reference price carried by catalog entries; currency is always labeled. */
export interface GatewayModelCost {
  readonly input: number
  readonly output: number
  readonly cacheRead?: number
  readonly cacheWrite?: number
  readonly currency: string
}

/** One OpenAI `/v1/models` entry. Snake and camel fields are both written. */
export interface GatewayModelEntry {
  readonly id: string
  readonly object: "model"
  readonly owned_by: string
  readonly provider: string
  readonly model: string
  readonly name: string
  readonly display_name: string
  readonly context_window?: number
  readonly contextWindow?: number
  readonly max_tokens?: number
  readonly maxTokens?: number
  readonly input?: readonly string[]
  readonly output?: readonly string[]
  readonly tool_call?: boolean
  readonly toolCall?: boolean
  readonly reasoning_efforts?: Readonly<Record<string, string | null>>
  readonly reasoningEfforts?: Readonly<Record<string, string | null>>
  readonly cost?: GatewayModelCost
}

/** Result of resolving a requested model id. */
export type ModelResolution =
  | {
      readonly found: true
      readonly provider: GatewayProviderId
      readonly model: string
      readonly namespacedId: string
      readonly upstreamModel: string
      readonly row: ModelRow
      readonly blocked: boolean
    }
  | {
      readonly found: false
      readonly error: "unknown_model" | "ambiguous_model"
      readonly candidates?: readonly string[]
    }

/** Options for constructing the gateway catalog. */
export interface GatewayCatalogOptions {
  readonly config: GatewayConfig
  readonly dataDir: string
  readonly credentials: CredentialResolver
  readonly fetchImpl: typeof fetch
  readonly now: () => Date
  readonly upstreams: ReadonlyMap<PrivateProviderId, AgentUpstream>
  readonly logger: Logger
}

/** Options for listing gateway models. */
export interface ListModelsOptions {
  /** Include hidden models (control-plane admin views). */
  readonly includeHidden?: boolean
  /** Include blocked models (control-plane admin views). */
  readonly includeBlocked?: boolean
  /** Filter by virtual key allowlist when given. */
  readonly record?: { readonly allow: readonly string[] }
}

function reasoningEffortsOf(row: ModelRow): Readonly<Record<string, string | null>> | undefined {
  const reasoning = row.reasoning
  if (reasoning === undefined || !reasoning.supported || reasoning.efforts.length === 0) return undefined
  const out: Record<string, string | null> = {}
  for (const effort of reasoning.efforts) {
    out[effort.id] = effort.wire === undefined ? (effort.id === "off" ? null : effort.id) : effort.wire
  }
  return out
}

function costOf(row: ModelRow): GatewayModelCost | undefined {
  const cost = row.referenceCost
  if (cost === undefined) return undefined
  return {
    input: cost.input,
    output: cost.output,
    ...(cost.cacheRead === undefined ? {} : { cacheRead: cost.cacheRead }),
    ...(cost.cacheWrite === undefined ? {} : { cacheWrite: cost.cacheWrite }),
    currency: cost.currency,
  }
}

function matchesAllow(record: { readonly allow: readonly string[] } | undefined, id: string): boolean {
  if (record === undefined) return true
  if (record.allow.length === 0) return false
  for (const raw of record.allow) {
    const pattern = String(raw ?? "").trim()
    if (pattern === "") continue
    if (pattern === "*") return true
    if (pattern.endsWith("*")) {
      if (id.startsWith(pattern.slice(0, -1))) return true
    } else if (pattern === id) {
      return true
    }
  }
  return false
}

/** Gateway catalog facade over `LlmCatalogBus`. */
export class GatewayCatalog {
  /** Underlying catalog bus. */
  readonly bus: LlmCatalogBus
  /** Durable gateway catalog store. */
  readonly store: GatewayCatalogStore
  private readonly config: GatewayConfig
  private readonly sources: GatewayCatalogSources

  constructor(options: GatewayCatalogOptions) {
    this.config = options.config
    this.store = new GatewayCatalogStore(`${options.dataDir}/gateway-catalog.json`, options.logger)
    this.bus = new LlmCatalogBus(this.store, { now: options.now })
    this.sources = createGatewayCatalogSources({
      config: options.config,
      credentials: options.credentials,
      fetchImpl: options.fetchImpl,
      timeoutMs: options.config.upstreamTimeoutMs,
      upstreams: options.upstreams,
      now: options.now,
      logger: options.logger,
    })
    for (const source of this.sources.sources) this.bus.registerSource(source)
    for (const provider of GATEWAY_PROVIDER_IDS) {
      this.bus.manage(provider)
      if (this.store.getProvider(provider) === undefined) {
        this.bus.setProviderEnabled(provider, options.config.providers[provider].enabled !== false)
      }
    }
  }

  /**
   * Refresh one provider or all providers. Failed providers keep their last
   * snapshot; the bus records `lastError` and clears it on the next success.
   * @param options - provider filter, cache invalidation, and cancellation.
   */
  async refresh(options: { readonly provider?: GatewayProviderId; readonly force?: boolean; readonly signal?: AbortSignal } = {}): Promise<CatalogSyncResult[]> {
    if (options.provider !== undefined && !isGatewayProviderId(options.provider)) {
      throw new Error(`unknown provider: ${options.provider}`)
    }
    if (options.force === true) {
      this.sources.invalidateAgent(options.provider !== undefined && (PRIVATE_PROVIDER_IDS as readonly string[]).includes(options.provider)
        ? options.provider as PrivateProviderId
        : undefined)
    }
    const targets = options.provider === undefined ? [...GATEWAY_PROVIDER_IDS] : [options.provider]
    return Promise.all(targets.map(async (provider) => {
      const state = this.store.getProvider(provider)
      if (state !== undefined && state.enabled === false) {
        return {
          ok: true,
          provider,
          created: 0,
          updated: 0,
          gone: 0,
          sources: [],
          skipped: true,
          warning: "provider disabled",
        } satisfies CatalogSyncResult
      }
      try {
        const result = await this.bus.sync(provider, options.signal === undefined ? {} : { signal: options.signal })
        const fallbackError = this.sources.fallbackErrorOf(provider)
        if (fallbackError === undefined) return result
        const state = this.store.getProvider(provider)
        if (state !== undefined && state.lastError !== fallbackError) {
          this.store.putProvider({ ...state, lastError: fallbackError })
        }
        const warning = `live listing failed; using static fallback: ${fallbackError}`
        return {
          ...result,
          warning: result.warning === undefined ? warning : `${result.warning}; ${warning}`,
        } satisfies CatalogSyncResult
      } catch (error) {
        return {
          ok: false,
          provider,
          created: 0,
          updated: 0,
          gone: 0,
          sources: [{ source: "live", applicable: true, ok: false, error: safeMessage(error) }],
        } satisfies CatalogSyncResult
      }
    }))
  }

  /** Provider configuration from gateway.json. */
  providerConfig(provider: GatewayProviderId) {
    return this.config.providers[provider]
  }

  /** Kind for one provider id. */
  kindOf(provider: GatewayProviderId): ProviderKind {
    return providerKind(provider)
  }

  /** Current persisted provider state. */
  providerState(provider: GatewayProviderId): ProviderState | undefined {
    return this.store.getProvider(provider)
  }

  /** Toggle a provider gate and persist it in the catalog store. */
  setProviderEnabled(provider: GatewayProviderId, enabled: boolean): void {
    this.bus.setProviderEnabled(provider, enabled)
  }

  /** All catalog rows (including hidden/blocked) for admin views. */
  rows(): readonly ModelRow[] {
    return this.bus.listModels()
  }

  /** Alias of rows(), named for server/admin call sites. */
  allRows(): readonly ModelRow[] {
    return this.rows()
  }

  /** One row by provider and model. */
  rowOf(provider: GatewayProviderId, model: string): ModelRow | undefined {
    return this.bus.listModels(provider).find((row) => row.model === model)
  }

  /** Whether one model exists in the catalog state. */
  hasModel(provider: GatewayProviderId, model: string): boolean {
    return this.store.getModel(provider, model) !== undefined
  }

  /**
   * Patch an overlay for one existing model.
   * @returns the stored overlay, or undefined when the model is unknown.
   */
  patchOverlay(provider: GatewayProviderId, model: string, patch: CatalogOverlayPatch): CatalogOverlay | undefined {
    if (!this.hasModel(provider, model)) return undefined
    return this.bus.patchOverlay(provider, model, patch)
  }

  /**
   * Patch overlays for several models of one provider in one write.
   * @returns the stored overlays, or undefined when any model is unknown.
   */
  patchOverlays(provider: GatewayProviderId, models: readonly string[], patch: CatalogOverlayPatch): readonly CatalogOverlay[] | undefined {
    if (models.length === 0) return undefined
    if (models.some(model => !this.hasModel(provider, model))) return undefined
    return this.bus.patchOverlays(provider, models, patch)
  }

  /** Alias of modelsFor(), named for server/admin call sites. */
  modelEntries(options: ListModelsOptions = {}): GatewayModelEntry[] {
    return this.modelsFor(options)
  }

  /** Build the visible `/v1/models` list, optionally filtered by key allowlist. */
  modelsFor(options: ListModelsOptions = {}): GatewayModelEntry[] {
    const entries: GatewayModelEntry[] = []
    for (const row of this.bus.listModels()) {
      if (!row.providerEnabled || !row.inCatalog || row.status === "gone" || !row.served) continue
      if (row.blocked && options.includeBlocked !== true) continue
      if (row.hidden && options.includeHidden !== true) continue
      if (!(row.provider in PROVIDER_LABELS)) continue
      const id = `${row.provider}/${row.model}`
      if (!matchesAllow(options.record, id)) continue
      entries.push(this.entryOf(row))
    }
    return entries.sort((left, right) => left.id.localeCompare(right.id))
  }

  private entryOf(row: ModelRow): GatewayModelEntry {
    const provider = row.provider as GatewayProviderId
    const label = PROVIDER_LABELS[provider] ?? row.provider
    const name = `${label}/${row.displayName}`
    const reasoning = reasoningEffortsOf(row)
    const cost = costOf(row)
    return {
      id: `${row.provider}/${row.model}`,
      object: "model",
      owned_by: row.provider,
      provider: row.provider,
      model: row.model,
      name,
      display_name: name,
      ...(row.contextWindow === undefined ? {} : { context_window: row.contextWindow, contextWindow: row.contextWindow }),
      ...(row.maxTokens === undefined ? {} : { max_tokens: row.maxTokens, maxTokens: row.maxTokens }),
      ...(row.inputModalities === undefined ? {} : { input: row.inputModalities }),
      ...(row.outputModalities === undefined ? {} : { output: row.outputModalities }),
      ...(row.toolCall === undefined ? {} : { tool_call: row.toolCall, toolCall: row.toolCall }),
      ...(reasoning === undefined ? {} : { reasoning_efforts: reasoning, reasoningEfforts: reasoning }),
      ...(cost === undefined ? {} : { cost }),
    }
  }

  /**
   * Resolve a request model id. `<provider>/<model>` wins when the prefix is an
   * enabled provider that declares the model; otherwise the whole string is
   * looked up as a bare id (unique hit resolves, multiple hits are ambiguous).
   * Hidden models remain routable; blocked models resolve with `blocked: true`.
   * Disabled providers and blocked models: disabled providers are invisible
   * and yield `unknown_model`.
   */
  resolveModel(modelId: string): ModelResolution {
    const id = String(modelId ?? "")
    if (id === "") return { found: false, error: "unknown_model" }
    const rows = this.bus.listModels().filter((row) => (
      row.providerEnabled
      && row.inCatalog
      && row.status !== "gone"
      && row.served
      && (row.provider in PROVIDER_LABELS)
    ))
    const slash = id.indexOf("/")
    if (slash > 0) {
      const provider = id.slice(0, slash)
      const model = id.slice(slash + 1)
      if (isGatewayProviderId(provider)) {
        const row = rows.find((candidate) => candidate.provider === provider && candidate.model === model)
        if (row !== undefined) return this.resolved(row)
      }
    }
    const hits = rows.filter((row) => row.model === id)
    if (hits.length === 1 && hits[0] !== undefined) return this.resolved(hits[0])
    if (hits.length > 1) {
      return {
        found: false,
        error: "ambiguous_model",
        candidates: hits.map((row) => `${row.provider}/${row.model}`).sort(),
      }
    }
    return { found: false, error: "unknown_model" }
  }

  private resolved(row: ModelRow): ModelResolution {
    return {
      found: true,
      provider: row.provider as GatewayProviderId,
      model: row.model,
      namespacedId: `${row.provider}/${row.model}`,
      upstreamModel: row.upstreamId ?? row.model,
      row,
      blocked: row.blocked,
    }
  }

  /** Display label for a provider. */
  labelOf(provider: string): string {
    return (PROVIDER_LABELS as Readonly<Record<string, string>>)[provider] ?? provider
  }

  /** Configured provider ids. */
  providerIds(): readonly GatewayProviderId[] {
    return GATEWAY_PROVIDER_IDS
  }
}
