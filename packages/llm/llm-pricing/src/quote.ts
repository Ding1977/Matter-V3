/**
 * Deterministic price resolution. One window and one promotion may apply at an
 * instant; the quote records both and the next change boundary.
 *
 * @module @matter/llm-pricing/quote
 */

import { PricingError } from "./errors.ts"
import { convertRates, multiplyRates, resolveFx, zeroRates } from "./fx.ts"
import { nextWindowBoundary, windowMatches, zonedParts } from "./time.ts"
import type {
  FxRate,
  PriceBook,
  PriceQuote,
  PriceWindow,
  Promotion,
  PromotionEffect,
  TokenRates,
} from "./types.ts"

/** Validate one non-negative finite rate. */
function assertRate(label: string, value: number): void {
  if (!Number.isFinite(value) || value < 0) {
    throw new PricingError("INVALID_PRICE_BOOK", `${label} must be a non-negative finite number`)
  }
}

/** Validate a complete rate set. */
function assertRates(label: string, rates: TokenRates): void {
  assertRate(`${label}.input`, rates.input)
  assertRate(`${label}.output`, rates.output)
  if (rates.cacheRead !== undefined) assertRate(`${label}.cacheRead`, rates.cacheRead)
  if (rates.cacheWrite !== undefined) assertRate(`${label}.cacheWrite`, rates.cacheWrite)
}

/** Validate one peak/off-peak window. */
function assertWindow(window: PriceWindow): void {
  if (window.id.length === 0 || window.label.length === 0 || window.timezone.length === 0) {
    throw new PricingError("INVALID_PRICE_BOOK", "a price window needs an id, label, and timezone")
  }
  if (!Number.isInteger(window.startMinute) || window.startMinute < 0 || window.startMinute > 1439) {
    throw new PricingError("INVALID_PRICE_BOOK", `window ${window.id} startMinute must be 0–1439`)
  }
  if (!Number.isInteger(window.endMinute) || window.endMinute < 0 || window.endMinute > 1439) {
    throw new PricingError("INVALID_PRICE_BOOK", `window ${window.id} endMinute must be 0–1439`)
  }
  if (window.startMinute === window.endMinute) {
    throw new PricingError("INVALID_PRICE_BOOK", `window ${window.id} must not be empty`)
  }
  if (window.rates === undefined && window.multiplier === undefined) {
    throw new PricingError("INVALID_PRICE_BOOK", `window ${window.id} needs rates or a multiplier`)
  }
  if (window.rates !== undefined) assertRates(`window ${window.id}`, window.rates)
  if (window.multiplier !== undefined && (!Number.isFinite(window.multiplier) || window.multiplier <= 0)) {
    throw new PricingError("INVALID_PRICE_BOOK", `window ${window.id} multiplier must be positive`)
  }
  try {
    zonedParts(new Date(), window.timezone)
  } catch {
    throw new PricingError("INVALID_PRICE_BOOK", `window ${window.id} has an invalid timezone`)
  }
}

/** Validate one promotion. */
function assertPromotion(promotion: Promotion): void {
  if (promotion.id.length === 0 || promotion.label.length === 0) {
    throw new PricingError("INVALID_PRICE_BOOK", "a promotion needs an id and label")
  }
  const start = Date.parse(promotion.startsAt)
  const end = Date.parse(promotion.endsAt)
  if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end) {
    throw new PricingError("INVALID_PRICE_BOOK", `promotion ${promotion.id} has an invalid time range`)
  }
  if (!Number.isFinite(promotion.priority)) {
    throw new PricingError("INVALID_PRICE_BOOK", `promotion ${promotion.id} priority must be finite`)
  }
  const effect = promotion.effect
  if (effect.kind === "multiplier" && (!Number.isFinite(effect.value) || effect.value < 0)) {
    throw new PricingError("INVALID_PRICE_BOOK", `promotion ${promotion.id} multiplier must be non-negative`)
  }
  if (effect.kind === "rates") assertRates(`promotion ${promotion.id}`, effect.rates)
}

/** Validate one book before resolving it. */
function assertBook(book: PriceBook): void {
  if (book.provider.length === 0 || book.model.length === 0) {
    throw new PricingError("INVALID_PRICE_BOOK", "a price book needs a provider and model")
  }
  if (book.currency.length === 0) {
    throw new PricingError("INVALID_PRICE_BOOK", "a price book needs a currency")
  }
  if (book.stackPolicy === "stack") {
    throw new PricingError(
      "STACK_POLICY_NOT_IMPLEMENTED",
      `price book ${book.provider}/${book.model} uses stackPolicy "stack", which this version does not implement`,
    )
  }
  assertRates("base", book.base)
  for (const window of book.windows) assertWindow(window)
  for (const promotion of book.promotions) assertPromotion(promotion)
}

/** Apply one window to the current rates. */
function applyWindow(rates: TokenRates, window: PriceWindow): TokenRates {
  if (window.rates !== undefined) return window.rates
  if (window.multiplier !== undefined) return multiplyRates(rates, window.multiplier)
  return rates
}

/** Apply one promotion effect to the current rates. */
function applyPromotion(rates: TokenRates, effect: PromotionEffect): TokenRates {
  if (effect.kind === "free") return zeroRates()
  if (effect.kind === "rates") return effect.rates
  return multiplyRates(rates, effect.value)
}

/** Find the one matching window; more than one is a configuration error. */
function matchingWindow(book: PriceBook, at: Date): PriceWindow | undefined {
  const matches = book.windows.filter((window) => windowMatches(window, at))
  if (matches.length > 1) {
    throw new PricingError(
      "PRICE_WINDOW_OVERLAP",
      `price book ${book.provider}/${book.model} has overlapping windows at ${at.toISOString()}`,
    )
  }
  return matches[0]
}

/** Whether a promotion applies to this book's provider and model. */
function promotionApplies(promotion: Promotion, book: PriceBook): boolean {
  const scope = promotion.appliesTo
  if (scope?.provider !== undefined && scope.provider !== book.provider) return false
  if (scope?.models !== undefined && !scope.models.includes(book.model)) return false
  return true
}

/** Scope specificity: model beats provider beats all. */
function scopeScore(promotion: Promotion): number {
  if (promotion.appliesTo?.models !== undefined) return 2
  if (promotion.appliesTo?.provider !== undefined) return 1
  return 0
}

/** The highest-priority active promotion for this book. */
function activePromotion(book: PriceBook, at: Date): Promotion | undefined {
  const active = book.promotions.filter((promotion) => {
    const start = Date.parse(promotion.startsAt)
    const end = Date.parse(promotion.endsAt)
    return start <= at.getTime() && at.getTime() < end && promotionApplies(promotion, book)
  })
  active.sort((left, right) => right.priority - left.priority
    || scopeScore(right) - scopeScore(left)
    || Date.parse(right.startsAt) - Date.parse(left.startsAt)
    || left.id.localeCompare(right.id))
  return active[0]
}

/** Next window boundary or promotion boundary after one instant. */
function nextChangeAt(book: PriceBook, at: Date): string | undefined {
  const candidates: number[] = []
  for (const window of book.windows) {
    const boundary = nextWindowBoundary(window, at)
    if (boundary !== undefined) candidates.push(boundary.getTime())
  }
  for (const promotion of book.promotions) {
    if (!promotionApplies(promotion, book)) continue
    for (const iso of [promotion.startsAt, promotion.endsAt]) {
      const time = Date.parse(iso)
      if (time > at.getTime()) candidates.push(time)
    }
  }
  if (candidates.length === 0) return undefined
  return new Date(Math.min(...candidates)).toISOString()
}

/**
 * Resolve the effective quote for one price book at one instant.
 * @param book - versioned price book.
 * @param at - quote instant.
 * @param fx - manual USD→CNY rate; required when the book is not in CNY.
 * @returns the effective rates, applied window/promotion, and next change.
 */
export function quotePrice(book: PriceBook, at: Date, fx?: FxRate): PriceQuote {
  assertBook(book)
  let rates = book.base
  const applied: { kind: "window" | "promotion"; id: string; label: string }[] = []
  const window = matchingWindow(book, at)
  if (window !== undefined) {
    rates = applyWindow(rates, window)
    applied.push({ kind: "window", id: window.id, label: window.label })
  }
  const promotion = activePromotion(book, at)
  if (promotion !== undefined) {
    rates = applyPromotion(rates, promotion.effect)
    applied.push({ kind: "promotion", id: promotion.id, label: promotion.label })
  }
  const next = nextChangeAt(book, at)
  const quote: PriceQuote = {
    provider: book.provider,
    model: book.model,
    currency: book.currency,
    unit: book.unit,
    rates,
    applied,
    pricingRef: book.version,
    ...(next === undefined ? {} : { nextChangeAt: next }),
  }
  // A per-credit book prices one unit of plan credits, so its rates are not
  // money and never pass through an exchange rate.
  if (book.currency === "CNY" || book.unit === "per_credit") return quote

  const resolution = resolveFx(fx, at)
  if (fx === undefined || fx.from !== book.currency || resolution.status === "missing" || resolution.rate === undefined) {
    return {
      ...quote,
      original: { currency: book.currency, rates },
      fxMissing: true,
    }
  }
  return {
    ...quote,
    currency: "CNY",
    rates: convertRates(rates, resolution.rate),
    original: { currency: book.currency, rates },
    fx: {
      rate: resolution.rate,
      asOf: resolution.asOf ?? fx?.asOf ?? "",
      source: fx?.source ?? "manual",
    },
    fxStatus: resolution.status,
  }
}
