/**
 * Price-book contracts. Prices are versioned facts; usage rows keep the quote
 * they were written with, so a later price change never rewrites history.
 *
 * @module @matter/llm-pricing/types
 */

/** Reference rates per million tokens, in the book's currency. */
export interface TokenRates {
  /** Input price per million tokens. */
  readonly input: number
  /** Output price per million tokens. */
  readonly output: number
  /** Prompt-cache read price per million tokens. */
  readonly cacheRead?: number
  /** Prompt-cache write price per million tokens. */
  readonly cacheWrite?: number
}

/** One peak or off-peak window in a provider's local wall clock. */
export interface PriceWindow {
  /** Stable window id. */
  readonly id: string
  /** Human-readable label. */
  readonly label: string
  /** IANA time zone the window is expressed in. */
  readonly timezone: string
  /** 1 = Monday … 7 = Sunday; omission means every day. */
  readonly daysOfWeek?: readonly number[]
  /** Local start minute, 0–1439. */
  readonly startMinute: number
  /** Local end minute, 0–1439; smaller than start means it crosses midnight. */
  readonly endMinute: number
  /** Absolute rates; wins over {@link multiplier} when both are set. */
  readonly rates?: TokenRates
  /** Multiplier applied to the current rates. */
  readonly multiplier?: number
}

/** How a promotion changes the current rates. */
export type PromotionEffect =
  | { readonly kind: "multiplier"; readonly value: number }
  | { readonly kind: "rates"; readonly rates: TokenRates }
  | { readonly kind: "free" }

/** One time-bounded promotion. */
export interface Promotion {
  /** Stable promotion id. */
  readonly id: string
  /** Human-readable label. */
  readonly label: string
  /** Inclusive start. */
  readonly startsAt: string
  /** Exclusive end. */
  readonly endsAt: string
  /** Omission applies to every model of the book's provider. */
  readonly appliesTo?: { readonly provider?: string; readonly models?: readonly string[] }
  /** What the promotion changes. */
  readonly effect: PromotionEffect
  /** Higher wins when several promotions are active. */
  readonly priority: number
  /** Where the promotion came from. */
  readonly source: "upstream" | "models.dev" | "manual"
  /** When a human last verified the promotion. */
  readonly verifiedAt: string
}

/** Activity stacking policy. Only `exclusive` is implemented in v1. */
export type StackPolicy = "exclusive" | "stack"

/** One versioned price book for a provider/model pair. */
export interface PriceBook {
  /** Canonical provider id. */
  readonly provider: string
  /** Catalog model id. */
  readonly model: string
  /** Upstream currency of {@link base}, windows, and promotions. */
  readonly currency: string
  /** Billing unit. */
  readonly unit: "per_million_tokens" | "per_request" | "per_credit"
  /** Reference rates before windows or promotions. */
  readonly base: TokenRates
  /** Peak/off-peak windows. */
  readonly windows: readonly PriceWindow[]
  /** Time-bounded promotions. */
  readonly promotions: readonly Promotion[]
  /** Activity stacking policy; omission means `exclusive`. */
  readonly stackPolicy?: StackPolicy
  /** Primary source. */
  readonly source: "upstream" | "models.dev" | "manual"
  /** Concrete adapter id, such as `deepseek-pricing`. */
  readonly sourceId?: string
  /** When the source was fetched. */
  readonly fetchedAt?: string
  /** When a human last verified the book. */
  readonly verifiedAt: string
  /** Content digest of this book. */
  readonly version: string
}

/** One subscription or credit plan returned with a price book. */
export interface PlanRecord {
  /** Canonical provider id. */
  readonly provider: string
  /** Plan id inside the provider. */
  readonly planId: string
  /** Human-readable plan name. */
  readonly name: string
  /** Plan price and period. */
  readonly price: { readonly amount: number; readonly currency: string; readonly period: "month" | "year" | "one-off" }
  /** Credits granted by the plan. */
  readonly credits?: number
  /** Quota windows the plan grants. */
  readonly limits?: readonly { readonly id: string; readonly label: string; readonly period: "5h" | "day" | "week" | "month" }[]
  /** Where the plan came from. */
  readonly source: "upstream" | "models.dev" | "manual"
  /** When a human last verified the plan. */
  readonly verifiedAt: string
}

/** One USD-to-CNY exchange rate, manually maintained in v1. */
export interface FxRate {
  /** Source currency. */
  readonly from: string
  /** Target currency. */
  readonly to: "CNY"
  /** Units of target per one unit of source. */
  readonly rate: number
  /** When the rate was observed. */
  readonly asOf: string
  /** Where the rate came from. */
  readonly source: "manual"
  /** Who last updated the rate. */
  readonly updatedBy?: string
}

/** One resolved quote for a provider/model at an instant. */
export interface PriceQuote {
  /** Canonical provider id. */
  readonly provider: string
  /** Catalog model id. */
  readonly model: string
  /** Quote currency: `CNY` normally; the upstream currency when FX is missing. */
  readonly currency: string
  /** Billing unit. */
  readonly unit: PriceBook["unit"]
  /** Effective rates after windows and promotions. */
  readonly rates: TokenRates
  /** Upstream rates before CNY conversion. */
  readonly original?: { readonly currency: string; readonly rates: TokenRates }
  /** Exchange rate used for the conversion. */
  readonly fx?: { readonly rate: number; readonly asOf: string; readonly source: string }
  /** Whether the FX rate is fresh or stale. */
  readonly fxStatus?: "ok" | "stale"
  /** No usable rate existed, so the quote stayed in the upstream currency. */
  readonly fxMissing?: boolean
  /** Applied window and promotion, in order. */
  readonly applied: readonly { readonly kind: "window" | "promotion"; readonly id: string; readonly label: string }[]
  /** Next time the effective price changes. */
  readonly nextChangeAt?: string
  /** Price-book version stored on usage rows. */
  readonly pricingRef: string
}

/** One pluggable upstream price source. */
export interface PriceSource {
  /** Source identity. */
  readonly id: string
  /** Whether this source describes the provider; `false` means not applicable. */
  supports(provider: string): boolean
  /** Fetch one provider's books and plans. Implementations return structured results. */
  fetch(provider: string, options?: { readonly signal?: AbortSignal }): Promise<PriceSourceResult>
}

/** Structured result every price source returns instead of throwing. */
export type PriceSourceResult =
  | {
      readonly ok: true
      readonly applicable: true
      readonly books: readonly PriceBook[]
      readonly plans?: readonly PlanRecord[]
      readonly version: string
      readonly observedAt: string
    }
  | { readonly ok: false; readonly applicable: boolean; readonly error: string }
