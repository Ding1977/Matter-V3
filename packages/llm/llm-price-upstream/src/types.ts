/**
 * Upstream price adapter contract.
 *
 * @module @matter/llm-price-upstream/types
 */

import type { PlanRecord, PriceBook } from "@matter/llm-pricing"

/** One provider payload parser. */
export interface UpstreamPriceAdapter {
  /** Adapter id. */
  readonly id: string
  /** Canonical provider id. */
  readonly provider: string
  /** Endpoint. */
  readonly url: string
  /** Headers for the request. */
  headers?(): Record<string, string>
  /** Parse one payload; throw on malformed data. */
  parse(payload: unknown): { readonly books: readonly PriceBook[]; readonly plans?: readonly PlanRecord[] }
}

/** Fetch and clock dependencies. */
export interface UpstreamPriceDeps {
  /** Fetch implementation. */
  readonly fetch: typeof globalThis.fetch
  /** Clock. */
  readonly now: () => Date
  /** Optional cancellation. */
  readonly signal?: AbortSignal
}
