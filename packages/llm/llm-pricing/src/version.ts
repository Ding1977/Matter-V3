/**
 * Content version for a price book.
 *
 * @module @dsh/llm-pricing/version
 */

import { createHash } from "node:crypto"
import type { PriceBook } from "./types.ts"

/** Deterministic digest of the facts that define a book. */
export function priceBookVersion(book: Omit<PriceBook, "version">): string {
  return createHash("sha256")
    .update(JSON.stringify({
      provider: book.provider,
      model: book.model,
      currency: book.currency,
      unit: book.unit,
      base: book.base,
      windows: book.windows,
      promotions: book.promotions,
      source: book.source,
      sourceId: book.sourceId,
    }))
    .digest("hex")
}
