/**
 * Assemble the commercial summary shown next to a model in admin views:
 * token prices, plan allowance usage, and upstream offer facts. Price books
 * remain canonical for prices; upstream catalog facts supply plan limits,
 * multipliers, promotions, and tiers.
 *
 * @module @matter/llm-gateway/commercial
 */

import type { CatalogCost, CatalogModelOffer, CatalogPriceTier } from "@matter/llm-catalog-kit"
import type { PriceCatalog } from "./pricing.ts"

/** Display price summary in CNY when an FX rate is configured. */
export interface ModelCommercialPrice {
  readonly currency: string
  /** Rate unit of the source book or upstream reference cost. */
  readonly unit: "per_million_tokens" | "per_request" | "per_credit"
  readonly input: number
  readonly output: number
  readonly cacheRead?: number
  readonly cacheWrite?: number
  readonly source: "price-book" | "upstream"
  readonly verifiedAt?: string
  readonly windows?: readonly { readonly label: string; readonly multiplier?: number }[]
  readonly tiers?: readonly CatalogPriceTier[]
}

/** Commercial facts returned on one `/admin/models` row. */
export interface ModelCommercial {
  readonly price?: ModelCommercialPrice
  readonly offer?: CatalogModelOffer
  readonly allowanceUsedMicros?: number
}

/** Structural model row fields used by {@link modelCommercialOf}. */
export interface CommercialModelRow {
  readonly provider: string
  readonly model: string
  readonly referenceCost?: CatalogCost
  readonly offer?: CatalogModelOffer
}

/** Options for {@link modelCommercialOf}. */
export interface CommercialOptions {
  readonly pricing: PriceCatalog
  readonly fx?: { readonly from: string; readonly to: string; readonly rate: number }
  readonly allowanceUsedMicros?: number
  readonly now: Date
}

function roundPrice(value: number): number {
  return Number(value.toPrecision(10))
}

function convertTiers(
  tiers: readonly CatalogPriceTier[] | undefined,
  factor: number,
): readonly CatalogPriceTier[] | undefined {
  if (tiers === undefined || tiers.length === 0) return undefined
  return tiers.map(tier => ({
    label: tier.label,
    input: roundPrice(tier.input * factor),
    output: roundPrice(tier.output * factor),
    ...(tier.cacheRead === undefined ? {} : { cacheRead: roundPrice(tier.cacheRead * factor) }),
  }))
}

/**
 * Build one model's commercial summary.
 * @param row - catalog row with reference cost and offer facts.
 * @param options - pricing catalog, FX, monthly allowance usage, clock.
 * @returns commercial summary, or undefined when no commercial data exists.
 */
export function modelCommercialOf(row: CommercialModelRow, options: CommercialOptions): ModelCommercial | undefined {
  const fx = options.fx
  const usdRate = fx !== undefined && fx.from.toUpperCase() === "USD" && fx.to.toUpperCase() === "CNY" && fx.rate > 0
    ? fx.rate
    : 1
  const book = options.pricing.bookFor(row.provider, row.model)
  let price: ModelCommercialPrice | undefined
  if (book !== undefined) {
    const factor = book.currency.toUpperCase() === "USD" ? usdRate : 1
    const currency = book.currency.toUpperCase() === "USD" ? "CNY" : book.currency
    const baseInput = book.base.input
    const windows = book.windows.map((window) => {
      const multiplier = window.multiplier ?? (baseInput > 0 && window.rates !== undefined
        ? roundPrice(window.rates.input / baseInput)
        : undefined)
      return { label: window.label, ...(multiplier === undefined ? {} : { multiplier }) }
    })
    const tiers = convertTiers(row.offer?.priceTiers, factor)
    price = {
      currency,
      unit: book.unit,
      input: roundPrice(book.base.input * factor),
      output: roundPrice(book.base.output * factor),
      ...(book.base.cacheRead === undefined ? {} : { cacheRead: roundPrice(book.base.cacheRead * factor) }),
      ...(book.base.cacheWrite === undefined ? {} : { cacheWrite: roundPrice(book.base.cacheWrite * factor) }),
      source: "price-book",
      verifiedAt: book.verifiedAt,
      ...(windows.length === 0 ? {} : { windows }),
      ...(tiers === undefined ? {} : { tiers }),
    }
  } else if (row.referenceCost !== undefined) {
    const factor = row.referenceCost.currency.toUpperCase() === "USD" ? usdRate : 1
    const currency = row.referenceCost.currency.toUpperCase() === "USD" ? "CNY" : row.referenceCost.currency
    const tiers = convertTiers(row.offer?.priceTiers, factor)
    price = {
      currency,
      unit: "per_million_tokens",
      input: roundPrice(row.referenceCost.input * factor),
      output: roundPrice(row.referenceCost.output * factor),
      ...(row.referenceCost.cacheRead === undefined ? {} : { cacheRead: roundPrice(row.referenceCost.cacheRead * factor) }),
      ...(row.referenceCost.cacheWrite === undefined ? {} : { cacheWrite: roundPrice(row.referenceCost.cacheWrite * factor) }),
      source: "upstream",
      ...(tiers === undefined ? {} : { tiers }),
    }
  }
  const offer = row.offer
  const allowanceUsedMicros = options.allowanceUsedMicros !== undefined && options.allowanceUsedMicros > 0
    ? options.allowanceUsedMicros
    : undefined
  if (price === undefined && offer === undefined && allowanceUsedMicros === undefined) return undefined
  return {
    ...(price === undefined ? {} : { price }),
    ...(offer === undefined ? {} : { offer }),
    ...(allowanceUsedMicros === undefined ? {} : { allowanceUsedMicros }),
  }
}
