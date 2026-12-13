/**
 * Catalog source for routes owned by `@matter/llm-agent`.
 *
 * The source reads the live adapter registry through `ctx.llm`; it never
 * registers an adapter and never reads vendor credentials itself. Credential,
 * quota, and transport details stay in the agent package and its side channel.
 *
 * @module @matter/llm-catalog/agent-source
 */

import { createHash } from "node:crypto"
import {
  withFactsHash,
  type CatalogModel,
  type CatalogProviderFacts,
  type CatalogSource,
  type CatalogSourceResult,
  type ModelModality,
} from "@matter/llm-catalog-kit"

/** One route the agent source describes. */
export interface AgentCatalogRoute {
  /** Registered route id. */
  readonly provider: string
  /** Selector label; defaults to the route id. */
  readonly displayName?: string
}

/** Selector-facing model facts returned by the agent runtime. */
export interface AgentCatalogModel {
  /** Registered route id. */
  readonly provider: string
  /** Model id accepted by the route. */
  readonly id: string
  /** Human-readable name. */
  readonly name: string
  /** Optional description. */
  readonly description?: string
  /** Accepted input modalities when disclosed. */
  readonly inputModalities?: readonly ModelModality[]
}

/** Exact-model facts the runtime resolves for one route. */
export interface AgentCatalogModelDetail extends AgentCatalogModel {
  /** Context capacity when disclosed. */
  readonly context?: { readonly contextWindow: number }
  /** Output cap the adapter materializes when callers omit one. */
  readonly defaultMaxTokens?: number
  /** Selectable reasoning levels when disclosed. */
  readonly reasoning?: {
    readonly efforts: readonly { readonly id: string; readonly name: string }[]
    readonly defaultEffort?: string
  }
}

/** Read path the agent source needs from `LlmRuntime`. */
export interface AgentCatalogRead {
  /** List selector-facing models for one route. */
  listModels(provider: string): Promise<readonly AgentCatalogModel[]>
  /** Resolve exact-model facts for one route. */
  resolveModelInfo(provider: string, model: string, signal?: AbortSignal): Promise<AgentCatalogModelDetail>
}

/** Options for one agent catalog source. */
export interface AgentCatalogSourceOptions {
  /** Agent routes this source owns. */
  readonly routes: readonly AgentCatalogRoute[]
  /** Live runtime read path. */
  readonly llm: AgentCatalogRead
  /** Clock used for observation timestamps. */
  readonly now?: () => Date
}

/** Catalog source for registered agent routes. */
export class AgentCatalogSource implements CatalogSource {
  /** Source identity shared with every registry observation. */
  readonly id = "registry" as const
  private readonly routes: Map<string, AgentCatalogRoute>
  private readonly llm: AgentCatalogRead
  private readonly now: () => Date

  /**
   * @param options - owned routes, runtime read path, and clock.
   */
  constructor(options: AgentCatalogSourceOptions) {
    this.routes = new Map(options.routes.map((route) => [route.provider, route]))
    this.llm = options.llm
    this.now = options.now ?? (() => new Date())
  }

  /** Whether this source owns one route. */
  supports(provider: string): boolean {
    return this.routes.has(provider)
  }

  /** Observe one route through the live adapter registry. */
  async snapshot(provider: string, options?: { readonly signal?: AbortSignal }): Promise<CatalogSourceResult> {
    const route = this.routes.get(provider)
    if (route === undefined) {
      return { ok: false, applicable: false, error: `agent source does not own ${provider}` }
    }
    try {
      const models = await this.llm.listModels(provider)
      if (models.length === 0) {
        return { ok: false, applicable: true, error: `agent route ${provider} advertises no models` }
      }
      const facts: CatalogModel[] = []
      for (const model of models) {
        const detail = await this.llm.resolveModelInfo(provider, model.id, options?.signal)
        facts.push(withFactsHash({
          provider,
          id: model.id,
          name: detail.name,
          displayName: detail.name,
          type: "chat",
          source: "registry",
          ...(detail.description === undefined ? {} : { description: detail.description }),
          ...(detail.inputModalities === undefined ? {} : { inputModalities: detail.inputModalities }),
          ...(detail.context === undefined ? {} : { contextWindow: detail.context.contextWindow }),
          ...(detail.defaultMaxTokens === undefined ? {} : { maxTokens: detail.defaultMaxTokens }),
          ...(detail.reasoning === undefined
            ? {}
            : {
                reasoning: {
                  supported: true,
                  efforts: detail.reasoning.efforts.map((effort) => ({ id: effort.id, name: effort.name })),
                  ...(detail.reasoning.defaultEffort === undefined
                    ? {}
                    : { defaultEffort: detail.reasoning.defaultEffort }),
                },
              }),
        }))
      }
      return {
        ok: true,
        applicable: true,
        snapshot: {
          provider,
          source: "registry",
          version: versionOf(facts),
          observedAt: this.now().toISOString(),
          providerFacts: providerFactsOf(route),
          models: facts,
        },
      }
    } catch (error) {
      return {
        ok: false,
        applicable: true,
        error: error instanceof Error ? error.message : String(error),
      }
    }
  }

  /** Catalog-only provider facts for every owned route. */
  listProviders(): readonly CatalogProviderFacts[] {
    return [...this.routes.values()].map(providerFactsOf)
  }
}

function providerFactsOf(route: AgentCatalogRoute): CatalogProviderFacts {
  return {
    provider: route.provider,
    displayName: route.displayName ?? route.provider,
    runtimePackage: "@matter/llm-agent",
  }
}

function versionOf(models: readonly CatalogModel[]): string {
  return createHash("sha256").update(JSON.stringify(models)).digest("hex")
}
