/**
 * Non-throwing price-book warnings for the editor and preview. `quotePrice`
 * still rejects invalid books at resolve time; these warnings explain conflicts
 * before a user saves one.
 *
 * @module @matter/llm-pricing/validate
 */

import { windowMatches } from "./time.ts"
import type { PriceBook } from "./types.ts"

/** One editor warning. */
export interface PriceBookWarning {
  /** Stable warning code. */
  readonly code: "window-overlap" | "promotion-overlap" | "stack-not-implemented" | "no-effective-rate"
  /** Human-readable message. */
  readonly message: string
  /** Related ids. */
  readonly ids?: readonly string[]
}

/** Whether two promotions can apply to the same model. */
function scopesOverlap(left: PriceBook["promotions"][number], right: PriceBook["promotions"][number]): boolean {
  const leftProvider = left.appliesTo?.provider
  const rightProvider = right.appliesTo?.provider
  if (leftProvider !== undefined && rightProvider !== undefined && leftProvider !== rightProvider) return false
  const leftModels = left.appliesTo?.models
  const rightModels = right.appliesTo?.models
  if (leftModels !== undefined && rightModels !== undefined) {
    return leftModels.some((id) => rightModels.includes(id))
  }
  return true
}

/**
 * Inspect a book for conflicts.
 * @param book - price book to inspect.
 * @returns warnings; an empty array means no obvious conflict.
 */
export function priceBookWarnings(book: PriceBook): readonly PriceBookWarning[] {
  const warnings: PriceBookWarning[] = []
  if (book.stackPolicy === "stack") {
    warnings.push({
      code: "stack-not-implemented",
      message: "stackPolicy \"stack\" is not implemented; the book is rejected at resolve time",
    })
  }
  // Sample one fixed UTC week at 5-minute granularity. A fixed base keeps the
  // phase independent of `verifiedAt`, which records human review rather than
  // a sampling clock, and 5 minutes catches short window overlaps.
  const base = Date.parse("2026-01-05T00:00:00.000Z")
  const probes: Date[] = []
  for (let minute = 0; minute < 24 * 7 * 60; minute += 5) {
    probes.push(new Date(base + minute * 60_000))
  }
  const seen = new Set<string>()
  for (const at of probes) {
    const matches = book.windows.filter((window) => windowMatches(window, at))
    if (matches.length < 2) continue
    const ids = matches.map((window) => window.id).sort()
    const key = ids.join("|")
    if (seen.has(key)) continue
    seen.add(key)
    warnings.push({ code: "window-overlap", message: `windows ${ids.join(", ")} overlap`, ids })
  }
  for (let left = 0; left < book.promotions.length; left += 1) {
    for (let right = left + 1; right < book.promotions.length; right += 1) {
      const first = book.promotions[left]
      const second = book.promotions[right]
      if (first === undefined || second === undefined) continue
      const overlap = Date.parse(first.startsAt) < Date.parse(second.endsAt)
        && Date.parse(second.startsAt) < Date.parse(first.endsAt)
      if (overlap && scopesOverlap(first, second)) {
        warnings.push({
          code: "promotion-overlap",
          message: `promotions ${first.id} and ${second.id} overlap; exclusive mode keeps the higher priority`,
          ids: [first.id, second.id],
        })
      }
    }
  }
  if (book.base.input === 0 && book.base.output === 0 && book.windows.length === 0) {
    warnings.push({ code: "no-effective-rate", message: "the book has zero base rates and no windows" })
  }
  return warnings
}
