/**
 * Gateway price book and per-call cost estimation backed by `@matter/llm-pricing`.
 * Books live in the optional `pricing` section of `gateway.json`; rates,
 * peak/off-peak windows, promotions, and FX resolution all come from
 * `quotePrice`. A missing or unusable quote yields no cost (never zero).
 *
 * @module @matter/llm-gateway/pricing
 */

import {
  quotePrice,
  type FxRate,
  type PriceBook,
  type PriceQuote,
  type TokenRates,
} from "@matter/llm-pricing"
import type { UsageCost } from "./usage.ts"

/** Currencies the gateway can report in cost aggregates. */
export const COST_CURRENCIES = ["CNY", "USD"] as const

/** One supported cost currency. */
export type CostCurrency = (typeof COST_CURRENCIES)[number]

/** Validated gateway pricing configuration. */
export interface GatewayPricingConfig {
  readonly version: 1
  /** Optional manual USD→CNY rate passed to `quotePrice`. */
  readonly fx?: FxRate
  /** Price books keyed by provider and model id. */
  readonly books: readonly PriceBook[]
}

/** Configuration error for a malformed pricing section. */
export class GatewayPricingError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "GatewayPricingError"
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function requireString(record: Record<string, unknown>, key: string, label: string): string {
  const value = record[key]
  if (typeof value !== "string" || value.trim() === "") throw new GatewayPricingError(`${label}.${key} must be a non-empty string`)
  return value
}

function optionalString(record: Record<string, unknown>, key: string, label: string): void {
  const value = record[key]
  if (value !== undefined && (typeof value !== "string" || value.trim() === "")) {
    throw new GatewayPricingError(`${label}.${key} must be a non-empty string`)
  }
}

function parseRatesShape(value: unknown, label: string): void {
  if (!isRecord(value)) throw new GatewayPricingError(`${label} must be an object`)
  for (const key of Object.keys(value)) {
    if (!["input", "output", "cacheRead", "cacheWrite"].includes(key)) {
      throw new GatewayPricingError(`${label} has unknown field ${key}`)
    }
  }
  for (const key of ["input", "output"] as const) {
    const rate = value[key]
    if (typeof rate !== "number" || !Number.isFinite(rate) || rate < 0) {
      throw new GatewayPricingError(`${label}.${key} must be a non-negative number`)
    }
  }
  for (const key of ["cacheRead", "cacheWrite"] as const) {
    const rate = value[key]
    if (rate !== undefined && (typeof rate !== "number" || !Number.isFinite(rate) || rate < 0)) {
      throw new GatewayPricingError(`${label}.${key} must be a non-negative number`)
    }
  }
}

const PRICE_BOOK_FIELDS = new Set([
  "provider",
  "model",
  "currency",
  "unit",
  "base",
  "windows",
  "promotions",
  "stackPolicy",
  "source",
  "sourceId",
  "fetchedAt",
  "verifiedAt",
  "version",
])

const WINDOW_FIELDS = new Set(["id", "label", "timezone", "daysOfWeek", "startMinute", "endMinute", "rates", "multiplier"])

function parseBookShape(raw: unknown, label: string): PriceBook {
  if (!isRecord(raw)) throw new GatewayPricingError(`${label} must be an object`)
  for (const key of Object.keys(raw)) {
    if (!PRICE_BOOK_FIELDS.has(key)) throw new GatewayPricingError(`${label} has unknown field ${key}`)
  }
  requireString(raw, "provider", label)
  requireString(raw, "model", label)
  requireString(raw, "currency", label)
  requireString(raw, "verifiedAt", label)
  requireString(raw, "version", label)
  if (raw.unit !== "per_million_tokens" && raw.unit !== "per_request" && raw.unit !== "per_credit") {
    throw new GatewayPricingError(`${label}.unit must be per_million_tokens, per_request, or per_credit`)
  }
  if (raw.source !== "upstream" && raw.source !== "models.dev" && raw.source !== "manual") {
    throw new GatewayPricingError(`${label}.source must be upstream, models.dev, or manual`)
  }
  optionalString(raw, "sourceId", label)
  optionalString(raw, "fetchedAt", label)
  parseRatesShape(raw.base, `${label}.base`)
  if (raw.stackPolicy !== undefined && raw.stackPolicy !== "exclusive" && raw.stackPolicy !== "stack") {
    throw new GatewayPricingError(`${label}.stackPolicy must be exclusive or stack`)
  }
  if (!Array.isArray(raw.windows)) throw new GatewayPricingError(`${label}.windows must be an array`)
  for (const [index, window] of raw.windows.entries()) {
    const at = `${label}.windows[${String(index)}]`
    if (!isRecord(window)) throw new GatewayPricingError(`${at} must be an object`)
    for (const key of Object.keys(window)) {
      if (!WINDOW_FIELDS.has(key)) throw new GatewayPricingError(`${at} has unknown field ${key}`)
    }
    if (window.rates !== undefined) parseRatesShape(window.rates, `${at}.rates`)
  }
  if (!Array.isArray(raw.promotions)) throw new GatewayPricingError(`${label}.promotions must be an array`)
  for (const [index, promotion] of raw.promotions.entries()) {
    const at = `${label}.promotions[${String(index)}]`
    if (!isRecord(promotion)) throw new GatewayPricingError(`${at} must be an object`)
    requireString(promotion, "id", at)
    const effect = promotion.effect
    if (!isRecord(effect) || (effect.kind !== "multiplier" && effect.kind !== "rates" && effect.kind !== "free")) {
      throw new GatewayPricingError(`${at}.effect must have kind multiplier, rates, or free`)
    }
    if (effect.kind === "rates") parseRatesShape(effect.rates, `${at}.effect.rates`)
  }
  return raw as unknown as PriceBook
}

function parseFxShape(raw: unknown): FxRate {
  if (!isRecord(raw)) throw new GatewayPricingError("pricing.fx must be an object")
  const fields = new Set(["from", "to", "rate", "asOf", "source", "updatedBy"])
  for (const key of Object.keys(raw)) {
    if (!fields.has(key)) throw new GatewayPricingError(`pricing.fx has unknown field ${key}`)
  }
  const from = requireString(raw, "from", "pricing.fx")
  if (raw.to !== "CNY") throw new GatewayPricingError('pricing.fx.to must be "CNY"')
  if (typeof raw.rate !== "number" || !Number.isFinite(raw.rate) || raw.rate <= 0) {
    throw new GatewayPricingError("pricing.fx.rate must be a positive number")
  }
  const asOf = requireString(raw, "asOf", "pricing.fx")
  if (!Number.isFinite(Date.parse(asOf))) throw new GatewayPricingError("pricing.fx.asOf must be a valid date")
  if (raw.source !== "manual") throw new GatewayPricingError('pricing.fx.source must be "manual"')
  optionalString(raw, "updatedBy", "pricing.fx")
  return { from, to: "CNY", rate: raw.rate, asOf, source: "manual", ...(raw.updatedBy === undefined ? {} : { updatedBy: raw.updatedBy as string }) }
}

/**
 * Validate the optional `pricing` section of gateway.json. Shape checks give
 * fast errors; full book semantics are confirmed by `quotePrice` below.
 * @param raw - parsed `pricing` value.
 */
export function parsePricingConfig(raw: unknown): GatewayPricingConfig {
  if (!isRecord(raw)) throw new GatewayPricingError("pricing must be an object")
  for (const key of Object.keys(raw)) {
    if (key !== "version" && key !== "fx" && key !== "books") throw new GatewayPricingError(`pricing has unknown field ${key}`)
  }
  if (raw.version !== 1) throw new GatewayPricingError("pricing.version must be 1")
  if (!Array.isArray(raw.books)) throw new GatewayPricingError("pricing.books must be an array")
  const fx = raw.fx === undefined ? undefined : parseFxShape(raw.fx)
  const books: PriceBook[] = []
  const seen = new Set<string>()
  for (const [index, entry] of raw.books.entries()) {
    const label = `pricing.books[${String(index)}]`
    const book = parseBookShape(entry, label)
    const key = `${book.provider}\u0000${book.model}`
    if (seen.has(key)) throw new GatewayPricingError(`${label} duplicates ${book.provider}/${book.model}`)
    seen.add(key)
    try {
      // quotePrice validates windows, promotions, and overlap rules.
      quotePrice(book, new Date(), fx)
    } catch (error) {
      throw new GatewayPricingError(`${label} (${book.provider}/${book.model}) is invalid: ${error instanceof Error ? error.message : String(error)}`)
    }
    books.push(book)
  }
  return { version: 1, ...(fx === undefined ? {} : { fx }), books }
}

/** Read one price book key. */
function bookKey(provider: string, model: string): string {
  return `${provider}\u0000${model}`
}

/**
 * Resolves per-call costs from configured price books. One exact provider and
 * model match; no wildcard, fallback, or guessed rate.
 */
export class PriceCatalog {
  private readonly fx: FxRate | undefined
  private readonly books: ReadonlyMap<string, PriceBook>

  constructor(config?: GatewayPricingConfig) {
    this.fx = config?.fx
    this.books = new Map((config?.books ?? []).map((book) => [bookKey(book.provider, book.model), book]))
  }

  /** Number of configured price books. */
  get size(): number {
    return this.books.size
  }

  /** The exact price book for a provider/model pair, if any. */
  bookFor(provider: string, model: string): PriceBook | undefined {
    return this.books.get(bookKey(provider, model))
  }

  /**
   * Resolve the quote at one instant; invalid books or overlapping windows
   * yield `undefined` instead of throwing into the request path.
   */
  quote(provider: string, model: string, at: Date): PriceQuote | undefined {
    const book = this.bookFor(provider, model)
    if (book === undefined) return undefined
    try {
      return quotePrice(book, at, this.fx)
    } catch {
      return undefined
    }
  }

  /**
   * Estimate the cost of one call in integer micros of the quote currency.
   * Only `per_million_tokens` books in CNY or USD (directly or after FX) are
   * priced; missing tokens or an unpriced/other-currency quote yield undefined.
   * `inTok` includes cached prompt tokens; `cacheTok` is priced at the cache
   * read rate (falling back to the input rate when the book has no cache rate).
   */
  costOf(
    provider: string,
    model: string,
    inTok: number | null | undefined,
    outTok: number | null | undefined,
    at: Date,
    cacheTok?: number | null,
  ): UsageCost | undefined {
    if (typeof inTok !== "number" || !Number.isFinite(inTok) || inTok < 0) return undefined
    if (typeof outTok !== "number" || !Number.isFinite(outTok) || outTok < 0) return undefined
    const quote = this.quote(provider, model, at)
    if (quote === undefined || quote.unit !== "per_million_tokens") return undefined
    if (!(COST_CURRENCIES as readonly string[]).includes(quote.currency)) return undefined
    const rates: TokenRates = quote.rates
    const cacheRaw = typeof cacheTok === "number" && Number.isFinite(cacheTok) && cacheTok > 0 ? cacheTok : 0
    const cache = Math.min(inTok, cacheRaw)
    const uncached = inTok - cache
    const cacheRate = rates.cacheRead ?? rates.input
    const amountMicros = Math.round(uncached * rates.input + cache * cacheRate + outTok * rates.output)
    if (!Number.isFinite(amountMicros) || amountMicros < 0) return undefined
    return { currency: quote.currency, amountMicros }
  }
}
