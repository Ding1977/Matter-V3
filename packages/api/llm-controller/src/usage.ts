/**
 * Daily usage projection for the account page. Upstream consoles that expose a
 * history feed become `upstream` rows; every other provider is reconstructed
 * from this machine's ledger, which already rolls hourly rows up per day.
 *
 * @module @matter/llm-controller/usage
 */

import type { UsagePoint } from "@matter/llm-ledger"
import type { UsageDay } from "./provider-types.ts"

/** Days of history the account page renders. */
export const USAGE_HISTORY_DAYS = 230

/** First calendar day of the rendered history window. */
export function usageWindowStart(now: Date = new Date()): string {
  return new Date(now.getTime() - (USAGE_HISTORY_DAYS - 1) * 86_400_000).toISOString().slice(0, 10)
}

/** Total tokens a ledger point charged, cache included. */
function tokensOf(point: UsagePoint): number {
  return point.input + point.output + point.cacheRead + point.cacheWrite
}

/** Currency of a point's cost; mixed buckets fall back to the ledger currency. */
function currencyOf(point: UsagePoint): string {
  return point.currency === "" || point.currency === "mixed" ? "CNY" : point.currency
}

/**
 * Convert ledger daily points into account-page rows.
 * @param points - daily points in ascending order.
 * @returns rows for days with any traffic; empty days are dropped so the chart
 *   keeps its gaps instead of drawing flat zeroes.
 */
export function usageDaysFromPoints(points: readonly UsagePoint[]): UsageDay[] {
  return points.flatMap((point): UsageDay[] => {
    const requests = Math.max(0, Math.round(point.requests))
    const tokens = tokensOf(point)
    const cost = point.cost ?? 0
    if (requests === 0 && tokens === 0 && cost === 0) return []
    return [{
      date: point.bucket.slice(0, 10),
      cost,
      currency: currencyOf(point),
      tokens,
      requests,
    }]
  })
}

/**
 * Read a cached upstream history file, accepting the pre-currency row shape.
 * @param raw - parsed file contents.
 * @returns rows in file order; unrecognized entries are dropped.
 */
export function parseUsageDays(raw: unknown): UsageDay[] {
  if (!Array.isArray(raw)) return []
  return raw.flatMap((entry): UsageDay[] => {
    if (entry === null || typeof entry !== "object") return []
    const date = Reflect.get(entry, "date")
    const tokens = Reflect.get(entry, "tokens")
    const requests = Reflect.get(entry, "requests")
    const cost = Reflect.get(entry, "cost")
    const legacyCost = Reflect.get(entry, "costUsd")
    const currency = Reflect.get(entry, "currency")
    if (typeof date !== "string") return []
    const amount = typeof cost === "number" ? cost : typeof legacyCost === "number" ? legacyCost : 0
    return [{
      date,
      cost: amount,
      currency: typeof currency === "string" && currency.length > 0 ? currency : "USD",
      tokens: typeof tokens === "number" ? tokens : 0,
      requests: typeof requests === "number" ? requests : 0,
    }]
  })
}
