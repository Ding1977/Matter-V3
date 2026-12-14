/**
 * Catalog cache and projection from vendor model facts into DSH model facts.
 *
 * The vendor catalog is advisory: the cache validates it before exposing it,
 * and the projection carries only fields the DSH contract owns. Quota and
 * credits stay on their own side channel.
 *
 * @module @matter/llm-agent/catalog
 */

import type { LlmModelInfo, LlmResolvedModelInfo } from "@deepseek-ai/dsh-llm"
import type { AgentAccount, AgentModel, AgentUpstream } from "./contract.ts"
import { toReasoningInfo } from "./effort.ts"
import { validateAgentCatalog } from "./validate.ts"

/** Options for one catalog cache. */
export interface AgentCatalogCacheOptions {
  /** Observation lifetime in milliseconds; zero or less disables caching. */
  readonly ttlMs?: number
  /** Clock used for cache freshness. */
  readonly now?: () => number
}

interface CacheEntry {
  readonly accountId: string
  readonly at: number
  readonly models: readonly AgentModel[]
  readonly revision?: string
}

/** Recognizable catalog refusal so callers can distinguish empty from invalid. */
export class AgentCatalogError extends Error {
  /** DSH failure code used when the refusal reaches the adapter boundary. */
  readonly code = "INVALID_CATALOG"
  /** Why the observation was refused. */
  readonly kind: "empty" | "invalid"

  /**
   * @param kind - empty observation or invalid model facts.
   * @param message - diagnostic summary.
   */
  constructor(kind: "empty" | "invalid", message: string) {
    super(message)
    this.name = "AgentCatalogError"
    this.kind = kind
  }
}

/** Per-upstream catalog cache with one entry per observed account. */
export class AgentCatalogCache {
  private readonly upstream: AgentUpstream
  private readonly ttlMs: number
  private readonly now: () => number
  private entry: CacheEntry | undefined

  /**
   * @param upstream - upstream whose catalog is cached.
   * @param options - TTL and clock overrides.
   */
  constructor(upstream: AgentUpstream, options: AgentCatalogCacheOptions = {}) {
    this.upstream = upstream
    this.ttlMs = options.ttlMs ?? 5 * 60_000
    this.now = options.now ?? Date.now
  }

  /**
   * Read the catalog for one account, reusing a fresh observation.
   * @param account - account the observation uses.
   * @param signal - cancellation for the vendor request.
   * @returns validated vendor models.
   */
  async models(account: AgentAccount, signal?: AbortSignal): Promise<readonly AgentModel[]> {
    const now = this.now()
    const cached = this.entry
    const revision = this.upstream.catalogRevision?.()
    const unchanged = revision === undefined || cached?.revision === revision
    if (cached !== undefined && unchanged && cached.accountId === account.id && this.ttlMs > 0 && now - cached.at < this.ttlMs) {
      return cached.models
    }
    const models = await this.upstream.listModels(account, signal)
    if (models.length === 0) throw new AgentCatalogError("empty", "catalog is empty")
    const errors = validateAgentCatalog(this.upstream, models)
    if (errors.length > 0) throw new AgentCatalogError("invalid", errors.join("; "))
    this.entry = {
      accountId: account.id,
      at: now,
      models,
      ...(revision === undefined ? {} : { revision }),
    }
    return models
  }

  /** Drop the current observation so the next read hits the vendor. */
  invalidate(): void {
    this.entry = undefined
  }
}

/** Find one model by the exact id the caller requested. */
export function findAgentModel(models: readonly AgentModel[], model: string): AgentModel | undefined {
  return models.find((candidate) => candidate.id === model)
}

/** Project one vendor model into the selector-facing DSH model facts. */
export function toLlmModelInfo(provider: string, model: AgentModel): LlmModelInfo {
  return {
    provider,
    id: model.id,
    name: model.name,
    ...(model.description === undefined ? {} : { description: model.description }),
    ...(model.inputModalities === undefined ? {} : { inputModalities: model.inputModalities }),
  }
}

/** Project one vendor model into the exact-route DSH model facts. */
export function toResolvedModelInfo(provider: string, model: AgentModel): LlmResolvedModelInfo {
  const reasoning = model.reasoning === undefined ? undefined : toReasoningInfo(model.reasoning)
  return {
    ...toLlmModelInfo(provider, model),
    ...(model.contextWindow === undefined ? {} : { context: { contextWindow: model.contextWindow } }),
    ...(model.maxTokens === undefined ? {} : { defaultMaxTokens: model.maxTokens }),
    ...(reasoning === undefined ? {} : { reasoning }),
  }
}
