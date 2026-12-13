/**
 * Manual FX resolution and rate math. A missing or expired rate is explicit;
 * the quote never guesses 1:1.
 *
 * @module @matter/llm-pricing/fx
 */

import type { FxRate, TokenRates } from "./types.ts"

const DAY_MS = 86_400_000

/** State of one FX rate at a quote instant. */
export interface FxResolution {
  /** Fresh, stale, or unusable. */
  readonly status: "ok" | "stale" | "missing"
  /** Usable rate when the status is not `missing`. */
  readonly rate?: number
  /** Rate timestamp. */
  readonly asOf?: string
  /** Age in whole days; absent when no usable timestamp exists. */
  readonly ageDays?: number
}

/**
 * Resolve one FX rate.
 * @param rate - configured manual rate, if any.
 * @param at - quote instant.
 * @param staleAfterDays - age after which the rate is stale; defaults to 7.
 * @param missingAfterDays - age after which the rate is unusable; defaults to 30.
 * @returns the rate state and, when usable, the rate itself.
 */
export function resolveFx(
  rate: FxRate | undefined,
  at: Date,
  staleAfterDays = 7,
  missingAfterDays = 30,
): FxResolution {
  if (rate === undefined) return { status: "missing" }
  const asOf = Date.parse(rate.asOf)
  if (!Number.isFinite(asOf)) return { status: "missing" }
  if (!Number.isFinite(rate.rate) || rate.rate <= 0) return { status: "missing" }
  const ageDays = (at.getTime() - asOf) / DAY_MS
  if (ageDays > missingAfterDays) return { status: "missing", ageDays }
  if (ageDays > staleAfterDays) return { status: "stale", rate: rate.rate, asOf: rate.asOf, ageDays }
  return { status: "ok", rate: rate.rate, asOf: rate.asOf, ageDays }
}

/** Multiply every present rate by one factor. */
export function multiplyRates(rates: TokenRates, factor: number): TokenRates {
  return {
    input: rates.input * factor,
    output: rates.output * factor,
    ...(rates.cacheRead === undefined ? {} : { cacheRead: rates.cacheRead * factor }),
    ...(rates.cacheWrite === undefined ? {} : { cacheWrite: rates.cacheWrite * factor }),
  }
}

/** Convert every present rate from the upstream currency to CNY. */
export function convertRates(rates: TokenRates, rate: number): TokenRates {
  return multiplyRates(rates, rate)
}

/** Zero every rate, for a free promotion. */
export function zeroRates(): TokenRates {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
}
