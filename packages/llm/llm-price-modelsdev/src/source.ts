/**
 * models.dev fallback price source. It supplies USD reference rates for
 * providers without an upstream adapter; it never supplies peak/off-peak
 * windows or plans.
 *
 * @module @matter/llm-price-modelsdev/source
 */

import { createHash } from "node:crypto"
import { priceBookVersion, type PriceBook, type PriceSource, type PriceSourceResult, type TokenRates } from "@matter/llm-pricing"

/** Read a plain object. */
function recordOf(value: unknown): Record<string, unknown> | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined
  return value as Record<string, unknown>
}

/** Read a finite number, including numeric strings. */
function numberOf(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return undefined
}

/** Read a non-empty string. */
function stringOf(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined
}

/** Read one model's USD rates. */
function ratesOf(value: unknown): TokenRates | undefined {
  const cost = recordOf(value)
  const input = numberOf(cost?.input)
  const output = numberOf(cost?.output)
  if (input === undefined || output === undefined) return undefined
  const cacheRead = numberOf(cost?.cache_read) ?? numberOf(cost?.cacheRead)
  const cacheWrite = numberOf(cost?.cache_write) ?? numberOf(cost?.cacheWrite)
  return {
    input,
    output,
    ...(cacheRead === undefined ? {} : { cacheRead }),
    ...(cacheWrite === undefined ? {} : { cacheWrite }),
  }
}

/** Build one fallback book. */
function bookOf(provider: string, model: string, base: TokenRates): PriceBook {
  const draft: Omit<PriceBook, "version"> = {
    provider,
    model,
    currency: "USD",
    unit: "per_million_tokens",
    base,
    windows: [],
    promotions: [],
    source: "models.dev",
    sourceId: "models.dev",
    verifiedAt: new Date().toISOString(),
  }
  return { ...draft, version: priceBookVersion(draft) }
}

/** Dependencies for the models.dev source. */
export interface ModelsDevDeps {
  /** Fetch implementation. */
  readonly fetch: typeof globalThis.fetch
  /** Clock. */
  readonly now: () => Date
  /** Optional cancellation. */
  readonly signal?: AbortSignal
}

/** Readable message for an unknown failure. */
function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

/** Build the models.dev fallback source. */
export function createModelsDevPriceSource(
  url = "https://models.dev/api.json",
  deps: ModelsDevDeps,
): PriceSource {
  return {
    id: "models.dev",
    supports: () => true,
    async fetch(provider: string): Promise<PriceSourceResult> {
      let response: Response
      try {
        response = await deps.fetch(url, {
          headers: { accept: "application/json" },
          ...(deps.signal === undefined ? {} : { signal: deps.signal }),
        })
      } catch (error) {
        return { ok: false, applicable: true, error: messageOf(error) }
      }
      if (!response.ok) return { ok: false, applicable: true, error: `${url} answered ${String(response.status)}` }
      let payload: unknown
      try {
        payload = await response.json()
      } catch (error) {
        return { ok: false, applicable: true, error: messageOf(error) }
      }
      const root = recordOf(payload)
      const entry = recordOf(root?.[provider]) ?? recordOf(recordOf(root?.providers)?.[provider])
      if (entry === undefined) return { ok: false, applicable: false, error: "provider is not in models.dev" }
      const models = recordOf(entry.models)
      const books: PriceBook[] = []
      for (const [id, raw] of Object.entries(models ?? {})) {
        const model = recordOf(raw)
        const rates = ratesOf(model?.cost)
        if (rates === undefined) continue
        books.push(bookOf(provider, stringOf(model?.id) ?? id, rates))
      }
      const version = createHash("sha256")
        .update(JSON.stringify(books.map((book) => book.version).sort()))
        .digest("hex")
      return { ok: true, applicable: true, books, version, observedAt: deps.now().toISOString() }
    },
  }
}
