/**
 * Catalog source for every route the live `ctx.llm` registry owns.
 *
 * The agent source starts from a prefiltered route list. This source asks the
 * runtime which routes exist, so an official adapter registered by a later
 * composition becomes catalog-visible without another host-side list.
 *
 * @module @matter/llm-catalog/runtime-source
 */

import { createHash } from "node:crypto"
import {
  withFactsHash,
  type CatalogModel,
  type CatalogProviderFacts,
  type CatalogSource,
  type CatalogSourceResult,
} from "@matter/llm-catalog-kit"
import type { AgentCatalogModel, AgentCatalogModelDetail, AgentCatalogRead } from "./agent-source.ts"

/** One route reported by the live LLM runtime. */
export interface RuntimeProviderInfo {
  /** Registered route id. */
  readonly id: string
  /** Display label; defaults to the route id. */
  readonly name?: string
}

/** Read path this source needs from `LlmRuntime`. */
export interface RuntimeCatalogRead extends AgentCatalogRead {
  /** Every route currently registered with the runtime. */
  listProviders(): readonly RuntimeProviderInfo[]
}

/** Options for one runtime catalog source. */
export interface RuntimeCatalogSourceOptions {
  /** Live runtime read path. */
  readonly llm: RuntimeCatalogRead
  /** Routes another source already owns. */
  readonly exclude?: readonly string[]
  /** Clock used for observation timestamps. */
  readonly now?: () => Date
}

/** Catalog source for every non-excluded runtime route. */
export class RuntimeCatalogSource implements CatalogSource {
  /** Source identity used in state rows and merge priority. */
  readonly id = "live" as const
  private readonly llm: RuntimeCatalogRead
  private readonly excluded: ReadonlySet<string>
  private readonly now: () => Date

  /**
   * @param options - runtime read path, excluded routes, and clock.
   */
  constructor(options: RuntimeCatalogSourceOptions) {
    this.llm = options.llm
    this.excluded = new Set(options.exclude ?? [])
    this.now = options.now ?? (() => new Date())
  }

  /** Whether this source owns one route. */
  supports(provider: string): boolean {
    if (this.excluded.has(provider)) return false
    return this.llm.listProviders().some((info) => info.id === provider)
  }

  /** Observe one route through the live adapter registry. */
  async snapshot(provider: string, options?: { readonly signal?: AbortSignal }): Promise<CatalogSourceResult> {
    const info = this.providerInfo(provider)
    if (info === undefined) {
      return { ok: false, applicable: false, error: `runtime source does not own ${provider}` }
    }
    try {
      const models = await this.llm.listModels(provider)
      if (models.length === 0) {
        return { ok: false, applicable: true, error: `runtime route ${provider} advertises no models` }
      }
      const facts: CatalogModel[] = []
      for (const model of models) {
        const detail = await this.llm.resolveModelInfo(provider, model.id, options?.signal)
        facts.push(modelFactsOf(provider, model, detail))
      }
      return {
        ok: true,
        applicable: true,
        snapshot: {
          provider,
          source: "live",
          version: versionOf(facts),
          observedAt: this.now().toISOString(),
          providerFacts: providerFactsOf(info),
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
    return this.llm.listProviders()
      .filter((info) => !this.excluded.has(info.id))
      .map(providerFactsOf)
  }

  private providerInfo(provider: string): RuntimeProviderInfo | undefined {
    if (this.excluded.has(provider)) return undefined
    return this.llm.listProviders().find((info) => info.id === provider)
  }
}

function providerFactsOf(info: RuntimeProviderInfo): CatalogProviderFacts {
  const displayName = info.name === undefined || info.name.trim() === "" ? info.id : info.name
  return {
    provider: info.id,
    displayName,
    runtimePackage: "@deepseek-ai/dsh-llm",
  }
}

function modelFactsOf(
  provider: string,
  model: AgentCatalogModel,
  detail: AgentCatalogModelDetail,
): CatalogModel {
  return withFactsHash({
    provider,
    id: model.id,
    name: detail.name,
    displayName: detail.name,
    type: "chat",
    source: "live",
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
  })
}

function versionOf(models: readonly CatalogModel[]): string {
  return createHash("sha256").update(JSON.stringify(models)).digest("hex")
}
