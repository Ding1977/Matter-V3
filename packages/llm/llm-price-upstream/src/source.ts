/**
 * Upstream price source over the first-version adapters.
 *
 * @module @matter/llm-price-upstream/source
 */

import { createHash } from "node:crypto"
import type { PriceSource, PriceSourceResult } from "@matter/llm-pricing"
import type { UpstreamPriceAdapter, UpstreamPriceDeps } from "./types.ts"

/** Readable message for an unknown failure. */
function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

/** Build the upstream price source. */
export function createUpstreamPriceSource(
  adapters: readonly UpstreamPriceAdapter[],
  deps: UpstreamPriceDeps,
): PriceSource {
  const byProvider = new Map(adapters.map((adapter) => [adapter.provider, adapter]))
  return {
    id: "upstream",
    supports: (provider: string) => byProvider.has(provider),
    async fetch(provider: string): Promise<PriceSourceResult> {
      const adapter = byProvider.get(provider)
      if (adapter === undefined) {
        return { ok: false, applicable: false, error: "no upstream price adapter for this provider" }
      }
      let response: Response
      try {
        response = await deps.fetch(adapter.url, {
          headers: adapter.headers?.(),
          ...(deps.signal === undefined ? {} : { signal: deps.signal }),
        })
      } catch (error) {
        return { ok: false, applicable: true, error: messageOf(error) }
      }
      if (!response.ok) {
        return { ok: false, applicable: true, error: `${adapter.url} answered ${String(response.status)}` }
      }
      let payload: unknown
      try {
        payload = await response.json()
      } catch (error) {
        return { ok: false, applicable: true, error: messageOf(error) }
      }
      try {
        const parsed = adapter.parse(payload)
        const version = createHash("sha256")
          .update(JSON.stringify({
            books: parsed.books.map((book) => book.version).sort(),
            plans: (parsed.plans ?? []).map((plan) => plan.planId).sort(),
          }))
          .digest("hex")
        return {
          ok: true,
          applicable: true,
          books: parsed.books,
          ...(parsed.plans === undefined ? {} : { plans: parsed.plans }),
          version,
          observedAt: deps.now().toISOString(),
        }
      } catch (error) {
        return { ok: false, applicable: true, error: messageOf(error) }
      }
    },
  }
}
