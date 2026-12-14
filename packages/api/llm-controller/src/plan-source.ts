/**
 * Catalog source for a subscription plan.
 *
 * A plan decides which models it serves, but it does not describe them: the
 * listing endpoint answers ids only. So the source declares the served models
 * with the facts the installed pi-ai catalog records, and uses the plan's own
 * listing to prune a model the plan has since retired. Pruning is best-effort:
 * an unreachable listing falls back to the declared set, because a plan whose
 * catalog emptied on a network hiccup could not be used at all.
 *
 * A model the declared set does not describe is never served, however the plan
 * lists it. Without capacity and reasoning facts the route cannot size a
 * request or offer the right thinking levels.
 *
 * @module @matter/llm-controller/plan-source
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
} from "@matter/llm-catalog-kit"
import { priceBookVersion, type PriceBook } from "@matter/llm-pricing"

/** Level ids a plan model may offer. */
export type PlanReasoningLevelId = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max"

/** One selectable reasoning level and the wire spelling the adapter sends. */
export interface PlanReasoningLevel {
  /** Level id; must be a level the settings profile accepts. */
  readonly id: PlanReasoningLevelId
  /** Wire value; `null` sends no reasoning option and disables thinking. */
  readonly wire: string | null
}

/** One model the plan serves, described by the installed catalog. */
export interface PlanModel {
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
  readonly reasoning?: readonly PlanReasoningLevel[]
}

/** One plan's catalog declaration. */
export interface PlanCatalogOptions {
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
  /** Documentation URL reported with the provider facts. */
  readonly doc?: string
  /** Plan listing endpoint used to prune retired models. */
  readonly listingUrl: string
  /** Models the plan serves, as the installed catalog describes them. */
  readonly models: readonly PlanModel[]
  /** Reference price books filled from the declared rates. */
  readonly books?: Map<string, PriceBook>
  /** Resolves the credential the listing endpoint requires. */
  readonly resolveKey: () => Promise<string | undefined>
}

/** Reasoning level labels, keyed by the level id. */
const THINKING_LABELS: Readonly<Record<string, string>> = {
  off: "Off",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra high",
  max: "Max",
}

/** Map one declared model into catalog facts. */
function modelOf(options: PlanCatalogOptions, model: PlanModel): CatalogModel {
  return withFactsHash({
    provider: options.provider,
    id: model.id,
    name: model.name,
    displayName: displayNameOf(model.name, model.id),
    type: "chat",
    api: options.api,
    baseUrl: options.baseURL,
    source: "live",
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
function factsOf(options: PlanCatalogOptions): CatalogProviderFacts {
  return {
    provider: options.provider,
    displayName: options.displayName,
    baseUrl: options.baseURL,
    authEnv: options.authEnv,
    ...(options.doc === undefined ? {} : { doc: options.doc }),
  }
}

/** Read the id a listing entry names, under either spelling vendors use. */
function idOfEntry(entry: unknown): string | undefined {
  if (entry === null || typeof entry !== "object") return undefined
  for (const key of ["id", "slug"]) {
    const value = Reflect.get(entry, key)
    if (typeof value === "string" && value.length > 0) return value
  }
  return undefined
}

/**
 * Read the model ids out of one listing body.
 *
 * Vendors spell the array `data` or `models`; both hold `{id}` or `{slug}`
 * entries. An unreadable body yields no ids, which the caller treats as a
 * failed read rather than an empty plan.
 */
function listedIds(body: unknown): readonly string[] {
  if (body === null || typeof body !== "object") return []
  const entries = Reflect.get(body, "data") ?? Reflect.get(body, "models")
  if (!Array.isArray(entries)) return []
  const ids: string[] = []
  for (const entry of entries) {
    const id = idOfEntry(entry)
    if (id !== undefined) ids.push(id)
  }
  return ids
}

/** Read the ids the plan currently lists, or `undefined` when unreadable. */
async function pruneBy(options: PlanCatalogOptions, signal: AbortSignal | undefined): Promise<ReadonlySet<string> | undefined> {
  try {
    const apiKey = await options.resolveKey()
    if (apiKey === undefined) return undefined
    const response = await fetch(options.listingUrl, {
      headers: { authorization: `Bearer ${apiKey}` },
      ...(signal === undefined ? {} : { signal }),
    })
    if (!response.ok) return undefined
    const ids = listedIds(await response.json())
    return ids.length === 0 ? undefined : new Set(ids)
  } catch {
    return undefined
  }
}

/**
 * Fill the reference price books from the declared rates.
 * @param options - plan declaration carrying the price book map.
 * @param models - catalog models whose rates to record.
 */
function fillBooks(options: PlanCatalogOptions, models: readonly CatalogModel[]): void {
  const books = options.books
  if (books === undefined) return
  books.clear()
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
      sourceId: `${options.provider}-catalog`,
      fetchedAt: at,
      verifiedAt: at,
    }
    books.set(model.id, { ...draft, version: priceBookVersion(draft) })
  }
}

/**
 * Build the catalog source for one subscription plan.
 * @param options - provider facts, plan listing endpoint, and declared models.
 * @returns a source that answers only for this provider, serving the declared
 *   models minus any the plan no longer lists.
 */
export function planSource(options: PlanCatalogOptions): CatalogSource {
  const facts = factsOf(options)
  return {
    id: "live",
    supports: (provider: string) => provider === options.provider,
    listProviders: () => [facts],
    async snapshot(provider: string, snapshotOptions?: { readonly signal?: AbortSignal }): Promise<CatalogSourceResult> {
      if (provider !== options.provider) {
        return { ok: false, applicable: false, error: "not the managed provider" }
      }
      try {
        const listed = await pruneBy(options, snapshotOptions?.signal)
        const models = options.models
          .filter((model) => listed === undefined || listed.has(model.id))
          .map((model) => modelOf(options, model))
          .sort((left, right) => left.id.localeCompare(right.id))
        if (models.length === 0) throw new Error("the plan no longer lists any described model")
        fillBooks(options, models)
        return {
          ok: true,
          applicable: true,
          snapshot: {
            provider,
            source: "live",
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
