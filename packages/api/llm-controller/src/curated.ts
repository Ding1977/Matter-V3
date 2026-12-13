/**
 * Curated catalog sources for providers that publish no model listing.
 *
 * A curated source declares a fixed set of model facts observed by hand from
 * the provider's public catalog. It reports `manual` as its source id, which
 * the catalog merge ranks above every fetched source, so a curated fact is
 * never demoted by a poorer observation of the same model.
 *
 * @module @dsh/llm-controller/curated
 */

import { createHash } from "node:crypto"
import {
  displayNameOf,
  withFactsHash,
  type CatalogCost,
  type CatalogModel,
  type CatalogProviderFacts,
  type CatalogSource,
  type CatalogSourceResult,
  type ModelModality,
} from "@dsh/llm-catalog-kit"
import { priceBookVersion, type PriceBook } from "@dsh/llm-pricing"

/** Reasoning levels the settings profile accepts, keyed by catalog id. */
const THINKING_LABELS: Readonly<Record<string, string>> = {
  off: "Off",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra high",
  max: "Max",
}

/** One selectable reasoning level and the wire spelling the adapter sends. */
export interface CuratedReasoningLevel {
  /** Level id; must be a level the settings profile accepts. */
  readonly id: "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max"
  /** Wire value; `null` means the level sends no reasoning option. */
  readonly wire: string | null
}

/** One model fact declared by a curated catalog. */
export interface CuratedModel {
  /** Provider-side model id, used verbatim on the wire. */
  readonly id: string
  /** Upstream name, vendor prefix included. */
  readonly name: string
  /** Context capacity in tokens. */
  readonly contextWindow?: number
  /** Output cap in tokens. */
  readonly maxTokens?: number
  /** Accepted input modalities. */
  readonly input?: readonly ModelModality[]
  /** Reference token rates in the listing's own currency. */
  readonly cost?: CatalogCost
  /** Selectable reasoning levels, in escalation order. */
  readonly reasoning?: readonly CuratedReasoningLevel[]
}

/** One provider's curated catalog declaration. */
export interface CuratedCatalogOptions {
  /** Canonical provider id. */
  readonly provider: string
  /** Provider label shown by settings surfaces. */
  readonly displayName: string
  /** Route endpoint every model on the catalog speaks. */
  readonly baseURL: string
  /** Wire protocol every model on the catalog speaks. */
  readonly api: string
  /** Ordered credential environment names. */
  readonly authEnv: readonly string[]
  /** Documentation URL. */
  readonly doc?: string
  /** Declared model facts. */
  readonly models: readonly CuratedModel[]
  /** Reference price books filled from the declared rates. */
  readonly books?: Map<string, PriceBook>
}

/** Map one declared model into catalog facts. */
function modelOf(options: CuratedCatalogOptions, model: CuratedModel): CatalogModel {
  return withFactsHash({
    provider: options.provider,
    id: model.id,
    name: model.name,
    displayName: displayNameOf(model.name, model.id),
    type: "chat",
    api: options.api,
    baseUrl: options.baseURL,
    source: "manual",
    ...(model.contextWindow === undefined ? {} : { contextWindow: model.contextWindow }),
    ...(model.maxTokens === undefined ? {} : { maxTokens: model.maxTokens }),
    ...(model.input === undefined ? {} : { inputModalities: model.input }),
    outputModalities: ["text"],
    ...(model.cost === undefined ? {} : { cost: model.cost }),
    ...(model.reasoning === undefined
      ? {}
      : {
          reasoning: {
            supported: true,
            efforts: model.reasoning.map((level) => ({
              id: level.id,
              name: THINKING_LABELS[level.id] ?? level.id,
              wire: level.wire,
            })),
          },
        }),
  })
}

/** Provider facts reported before any state exists. */
function factsOf(options: CuratedCatalogOptions): CatalogProviderFacts {
  return {
    provider: options.provider,
    displayName: options.displayName,
    baseUrl: options.baseURL,
    authEnv: options.authEnv,
    ...(options.doc === undefined ? {} : { doc: options.doc }),
  }
}

/**
 * Build the catalog source for one curated provider.
 * @param options - provider facts and declared models.
 * @returns a source that only answers for this provider, at a content version
 *   derived from the declared facts.
 */
export function curatedSource(options: CuratedCatalogOptions): CatalogSource {
  const facts = factsOf(options)
  return {
    id: "manual",
    supports: (provider: string) => provider === options.provider,
    listProviders: () => [facts],
    async snapshot(provider: string): Promise<CatalogSourceResult> {
      if (provider !== options.provider) {
        return { ok: false, applicable: false, error: "not the managed provider" }
      }
      try {
        const models = options.models
          .map((model) => modelOf(options, model))
          .sort((left, right) => left.id.localeCompare(right.id))
        if (models.length === 0) throw new Error("curated catalog declares no models")
        if (options.books !== undefined) {
          options.books.clear()
          const at = new Date().toISOString()
          for (const model of models) {
            const cost = model.cost
            if (cost === undefined) continue
            const draft: Omit<PriceBook, "version"> = {
              provider: options.provider,
              model: model.id,
              currency: cost.currency,
              unit: "per_million_tokens",
              base: {
                input: cost.input,
                output: cost.output,
                ...(cost.cacheRead === undefined ? {} : { cacheRead: cost.cacheRead }),
                ...(cost.cacheWrite === undefined ? {} : { cacheWrite: cost.cacheWrite }),
              },
              windows: [],
              promotions: [],
              source: "manual",
              sourceId: `${options.provider}-curated`,
              fetchedAt: at,
              verifiedAt: at,
            }
            options.books.set(model.id, { ...draft, version: priceBookVersion(draft) })
          }
        }
        return {
          ok: true,
          applicable: true,
          snapshot: {
            provider,
            source: "manual",
            version: createHash("sha256")
              .update(models.map((model) => model.factsHash).sort().join(":"))
              .digest("hex"),
            observedAt: new Date().toISOString(),
            providerFacts: facts,
            models,
          },
        }
      } catch (error) {
        return { ok: false, applicable: true, error: error instanceof Error ? error.message : String(error) }
      }
    },
  }
}
