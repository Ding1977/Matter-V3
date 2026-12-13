/**
 * Content version for a price book.
 *
 * @module @matter/llm-pricing/version
 */

import { createHash } from "node:crypto"
import type { PriceBook } from "./types.ts"

/** Deterministic JSON: object keys sorted, `undefined` omitted. */
function stableValue(value: unknown): unknown {
  if (value === undefined) return undefined
  if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return value
  }
  if (Array.isArray(value)) return value.map(stableValue)
  if (typeof value === "object") {
    const record = value as Record<string, unknown>
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(record).sort()) {
      const next = stableValue(record[key])
      if (next !== undefined) out[key] = next
    }
    return out
  }
  throw new Error(`cannot hash a ${typeof value} value`)
}

/** Deterministic digest of the facts that define a book. */
export function priceBookVersion(book: Omit<PriceBook, "version">): string {
  return createHash("sha256")
    .update(JSON.stringify(stableValue({
      provider: book.provider,
      model: book.model,
      currency: book.currency,
      unit: book.unit,
      base: book.base,
      windows: book.windows,
      promotions: book.promotions,
      stackPolicy: book.stackPolicy,
      source: book.source,
      sourceId: book.sourceId,
    })))
    .digest("hex")
}
