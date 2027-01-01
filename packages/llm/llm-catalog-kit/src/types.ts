/**
 * Model-catalog contracts shared by the catalog bus, adapters, pricing, and
 * account surfaces. Every source produces this shape; no consumer normalizes
 * the same upstream facts twice.
 *
 * @module @matter/llm-catalog-kit/types
 */

/** One request modality a catalog model may accept. */
export type ModelModality = "text" | "image" | "audio" | "video" | "file"

/** What a catalog entry is for. Chat is the default model type. */
export type CatalogModelType =
  | "chat"
  | "image"
  | "classifier"
  | "embedding"
  | "realtime"
  | "transcription"
  | "video"
  | "decision"

/** Identifies one upstream observation path. */
export type CatalogSourceId = "pi-ai" | "registry" | "live" | "manual" | "models.dev"

/** Reference token prices in the source's own currency. */
export interface CatalogCost {
  /** Input price per million tokens. */
  readonly input: number
  /** Output price per million tokens. */
  readonly output: number
  /** Prompt-cache read price per million tokens. */
  readonly cacheRead?: number
  /** Prompt-cache write price per million tokens. */
  readonly cacheWrite?: number
  /** Currency the four rates are denominated in. */
  readonly currency: string
}

/** One selectable reasoning effort. */
export interface CatalogReasoningEffort {
  /** Request-side level id. */
  readonly id: string
  /** Human-readable label. */
  readonly name: string
  /** Wire value the adapter sends; `null` means the level maps to off. */
  readonly wire?: string | null
}

/** Reasoning capability recorded by the upstream catalog. */
export interface CatalogReasoning {
  /** Whether the model reasons at all. */
  readonly supported: boolean
  /** Selectable levels from weakest to strongest. */
  readonly efforts: readonly CatalogReasoningEffort[]
  /** Default level when the request names none. */
  readonly defaultEffort?: string
}

/** One model-level price tier reported by an upstream listing. */
export interface CatalogPriceTier {
  readonly label: string
  readonly input: number
  readonly output: number
  readonly cacheRead?: number
}

/** One peak/off-peak price window reported for a model. */
export interface CatalogOfferWindow {
  readonly id: string
  readonly label: string
  readonly multiplier: number
  readonly timezone?: string
  readonly daysOfWeek?: readonly number[]
  readonly startMinute?: number
  readonly endMinute?: number
}

/** Commercial offer facts attached to a model by its upstream source. */
export interface CatalogModelOffer {
  readonly featured?: boolean
  readonly beta?: boolean
  readonly free?: boolean
  readonly expiresAt?: string
  readonly tokenPass?: boolean
  /** Lowest Command Code plan that can access the model. */
  readonly minimumPlan?: string
  /** Upstream notice shown with the model. */
  readonly notice?: string
  /** Upstream privacy flag (zero data retention). */
  readonly zdr?: boolean
  /** Monthly model limit keyed by provider plan id. */
  readonly planLimits?: Readonly<Record<string, number>>
  readonly planUnit?: "allowance_usd" | "list_price_usd" | "credit" | "percent"
  readonly peakWindows?: readonly CatalogOfferWindow[]
  /** Multiplier applied to list-price usage when consuming a shared allowance. */
  readonly listPriceMultiplier?: number
  readonly priceTiers?: readonly CatalogPriceTier[]
  readonly priceWindows?: readonly CatalogOfferWindow[]
}

/** One normalized upstream model fact. */
export interface CatalogModel {
  /** Canonical provider id. */
  readonly provider: string
  /** Catalog model id used for selection and accounting. */
  readonly id: string
  /** Provider-side request id when it differs from {@link id}. */
  readonly upstreamId?: string
  /** Upstream name, vendor prefix retained. */
  readonly name: string
  /** Short display name, vendor prefix stripped. */
  readonly displayName: string
  /** Upstream description. */
  readonly description?: string
  /** Model family used for grouping. */
  readonly family?: string
  /** What the model produces. */
  readonly type: CatalogModelType
  /** Release date as `YYYY-MM` or `YYYY-MM-DD`. */
  readonly releaseDate?: string
  /** Wire protocol the adapter dispatches. */
  readonly api?: string
  /** Endpoint for this model. */
  readonly baseUrl?: string
  /** Context capacity in tokens. */
  readonly contextWindow?: number
  /** Input capacity in tokens when the provider reports it separately. */
  readonly inputLimit?: number
  /** Output cap in tokens. */
  readonly maxTokens?: number
  /** Accepted input modalities. */
  readonly inputModalities?: readonly ModelModality[]
  /** Produced output modalities. */
  readonly outputModalities?: readonly ModelModality[]
  /** Whether the model supports tool calls. */
  readonly toolCall?: boolean
  /** Whether the model accepts freeform tool input. */
  readonly freeformInput?: boolean
  /** Reasoning levels. */
  readonly reasoning?: CatalogReasoning
  /** Reference token prices. */
  readonly cost?: CatalogCost
  /** Commercial offer facts: plan limits, promotions, tiers, peak windows. */
  readonly offer?: CatalogModelOffer
  /** Request compatibility switches. */
  readonly compat?: Readonly<Record<string, unknown>>
  /** Optional display badge. */
  readonly badge?: { readonly text: string; readonly tone: "neutral" | "info" | "success" | "warning" }
  /** Source that supplied this observation. */
  readonly source: CatalogSourceId
  /** Stable content digest of the facts above. */
  readonly factsHash: string
}

/** Provider-level facts a source may report without creating state. */
export interface CatalogProviderFacts {
  /** Canonical provider id. */
  readonly provider: string
  /** Human-readable provider name. */
  readonly displayName: string
  /** Default endpoint. */
  readonly baseUrl?: string
  /** Ordered credential environment names. */
  readonly authEnv?: readonly string[]
  /** Whether the provider supports OAuth sign-in. */
  readonly oauth?: boolean
  /** Runtime package that speaks this provider's API. */
  readonly runtimePackage?: string
  /** Catalog provider whose defaults this route inherits. */
  readonly catalogBase?: string
  /** Documentation URL. */
  readonly doc?: string
}

/** One upstream observation of a provider's model catalog. */
export interface CatalogSnapshot {
  /** Canonical provider id. */
  readonly provider: string
  /** Source that produced this snapshot. */
  readonly source: CatalogSourceId
  /** Content digest, not a timestamp. */
  readonly version: string
  /** When the observation ran. */
  readonly observedAt: string
  /** Provider facts observed with the models. */
  readonly providerFacts?: CatalogProviderFacts
  /** Normalized model facts. */
  readonly models: readonly CatalogModel[]
}

/** Structured result every source returns instead of throwing. */
export type CatalogSourceResult =
  | { readonly ok: true; readonly applicable: true; readonly snapshot: CatalogSnapshot }
  | { readonly ok: false; readonly applicable: boolean; readonly error: string }

/** One pluggable upstream observation path. */
export interface CatalogSource {
  /** Source identity. */
  readonly id: CatalogSourceId
  /** Whether this source describes the provider; `false` means not applicable. */
  supports(provider: string): boolean
  /** Observe one provider. Implementations swallow exceptions and return a result. */
  snapshot(provider: string, options?: { readonly signal?: AbortSignal }): Promise<CatalogSourceResult>
  /** Catalog-only provider facts; must not create state rows. */
  listProviders?(): readonly CatalogProviderFacts[]
}

/** Capability corrections applied on top of upstream facts. */
export interface CatalogModelPatch {
  /** Override the short display name. */
  readonly displayName?: string
  /** Override accepted input modalities. */
  readonly input?: readonly ModelModality[]
  /** Override context capacity. */
  readonly contextWindow?: number
  /** Override output cap. */
  readonly maxTokens?: number
  /** Override selectable reasoning efforts. */
  readonly reasoningEfforts?: readonly CatalogReasoningEffort[]
  /** Override request compatibility switches. */
  readonly compat?: Readonly<Record<string, unknown>>
}

/** Read-only directory the pi-ai adapter consumes to materialize route models. */
export interface LlmModelDirectory {
  /** Provider facts, including providers that are not configured. */
  providerFacts(provider: string): CatalogProviderFacts | undefined
  /** Normalized upstream facts for one provider. */
  catalog(provider: string): readonly CatalogModel[]
  /** `"all"` serves the whole catalog; an array is an explicit allowlist. */
  served(provider: string): readonly string[] | "all"
  /** Model ids that must not execute. */
  blocked(provider: string): readonly string[]
  /** Global capability corrections keyed by catalog model id. */
  overrides(provider: string): Readonly<Record<string, CatalogModelPatch>>
  /** Model ids the picker may show. */
  selectable(provider: string): readonly string[]
}
