/**
 * Built-in upstream price adapters. Each adapter owns one provider's payload
 * shape and maps it to a versioned price book or plan.
 *
 * @module @dsh/llm-price-upstream/adapters
 */

import type { PlanRecord, PriceBook, PriceWindow, TokenRates } from "@dsh/llm-pricing"
import type { UpstreamPriceAdapter } from "./types.ts"
import { priceBookVersion } from "./version.ts"

/** Read a plain object. */
function recordOf(value: unknown): Record<string, unknown> | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined
  return value as Record<string, unknown>
}

/** Read an array. */
function arrayOf(value: unknown): readonly unknown[] | undefined {
  return Array.isArray(value) ? value : undefined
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

/** Read a rate set. */
function ratesOf(value: unknown, label: string): TokenRates {
  const record = recordOf(value)
  const input = numberOf(record?.input)
  const output = numberOf(record?.output)
  if (input === undefined || output === undefined) throw new Error(`${label}: rates need input and output`)
  const cacheRead = numberOf(record?.cacheRead)
  const cacheWrite = numberOf(record?.cacheWrite)
  return {
    input,
    output,
    ...(cacheRead === undefined ? {} : { cacheRead }),
    ...(cacheWrite === undefined ? {} : { cacheWrite }),
  }
}

/** Read one peak/off-peak window. */
function windowOf(value: unknown, fallbackId: string): PriceWindow | undefined {
  const record = recordOf(value)
  if (record === undefined) return undefined
  const startMinute = numberOf(record.startMinute)
  const endMinute = numberOf(record.endMinute)
  if (startMinute === undefined || endMinute === undefined) throw new Error(`${fallbackId}: window needs startMinute and endMinute`)
  const rates = record.rates === undefined ? undefined : ratesOf(record.rates, fallbackId)
  const multiplier = numberOf(record.multiplier)
  return {
    id: stringOf(record.id) ?? fallbackId,
    label: stringOf(record.label) ?? fallbackId,
    timezone: stringOf(record.timezone) ?? "UTC",
    startMinute,
    endMinute,
    ...(rates === undefined ? {} : { rates }),
    ...(multiplier === undefined ? {} : { multiplier }),
  }
}

/** Build a complete price book. */
function bookOf(
  provider: string,
  model: string,
  currency: string,
  base: TokenRates,
  windows: readonly PriceWindow[],
  sourceId: string,
): PriceBook {
  const draft: Omit<PriceBook, "version"> = {
    provider,
    model,
    currency,
    unit: "per_million_tokens",
    base,
    windows,
    promotions: [],
    source: "upstream",
    sourceId,
    verifiedAt: new Date().toISOString(),
  }
  return { ...draft, version: priceBookVersion(draft) }
}

/** Read one plan. */
function planOf(provider: string, value: unknown, sourceId: string): PlanRecord {
  const record = recordOf(value)
  const planId = stringOf(record?.planId)
  const name = stringOf(record?.name) ?? planId
  const price = recordOf(record?.price)
  const amount = numberOf(price?.amount)
  const currency = stringOf(price?.currency)
  const period = stringOf(price?.period)
  if (planId === undefined || name === undefined || amount === undefined || currency === undefined) {
    throw new Error(`${sourceId}: plan needs planId, name, price.amount, and price.currency`)
  }
  if (period !== "month" && period !== "year" && period !== "one-off") {
    throw new Error(`${sourceId}: plan period must be month, year, or one-off`)
  }
  const credits = numberOf(record?.credits)
  const limits: { id: string; label: string; period: "5h" | "day" | "week" | "month" }[] = []
  for (const item of arrayOf(record?.limits) ?? []) {
    const entry = recordOf(item)
    const id = stringOf(entry?.id)
    const label = stringOf(entry?.label) ?? id
    const windowPeriod = stringOf(entry?.period)
    if (id === undefined || label === undefined || windowPeriod === undefined) continue
    if (windowPeriod !== "5h" && windowPeriod !== "day" && windowPeriod !== "week" && windowPeriod !== "month") continue
    limits.push({ id, label, period: windowPeriod })
  }
  return {
    provider,
    planId,
    name,
    price: { amount, currency, period },
    ...(credits === undefined ? {} : { credits }),
    ...(limits.length === 0 ? {} : { limits }),
    source: "upstream",
    verifiedAt: new Date().toISOString(),
  }
}

/** Read the plan list, if present. */
function plansOf(provider: string, value: unknown, sourceId: string): readonly PlanRecord[] {
  const plans = arrayOf(value)
  if (plans === undefined) return []
  return plans.map((item) => planOf(provider, item, sourceId))
}

/** Read a models map into books. */
function booksOf(provider: string, value: unknown, currency: string, sourceId: string): readonly PriceBook[] {
  const models = recordOf(value)
  if (models === undefined) return []
  return Object.entries(models).flatMap(([id, raw]) => {
    const entry = recordOf(raw)
    if (entry === undefined) return []
    const base = ratesOf(entry, `${sourceId}/${id}`)
    const offPeak = windowOf(entry.offPeak, "off-peak")
    return [bookOf(provider, id, currency, base, offPeak === undefined ? [] : [offPeak], sourceId)]
  })
}

/** DeepSeek pricing adapter. */
export function deepseekPricingAdapter(url = "https://api-docs.deepseek.com/quick_start/pricing"): UpstreamPriceAdapter {
  return {
    id: "deepseek-pricing",
    provider: "deepseek",
    url,
    parse(payload: unknown) {
      const root = recordOf(payload)
      const currency = stringOf(root?.currency) ?? "CNY"
      const books = booksOf("deepseek", root?.models, currency, "deepseek-pricing")
      if (books.length === 0) throw new Error("deepseek pricing: no models")
      return { books }
    },
  }
}

/** OpenCode plan adapter. */
export function opencodePricingAdapter(
  url = "https://opencode.ai/api/pricing",
  provider = "opencode",
): UpstreamPriceAdapter {
  return {
    id: `${provider}-pricing`,
    provider,
    url,
    parse(payload: unknown) {
      const root = recordOf(payload)
      const plans = plansOf(provider, root?.plans, `${provider}-pricing`)
      if (plans.length === 0) throw new Error(`${provider} pricing: no plans`)
      return { books: [], plans }
    },
  }
}

/** OpenCode Go route alias (`opencode-go`). */
export function opencodeGoPricingAdapter(url = "https://opencode.ai/api/pricing"): UpstreamPriceAdapter {
  return opencodePricingAdapter(url, "opencode-go")
}

/** CommandCode plan adapter. */
export function commandcodePricingAdapter(url = "https://commandcode.ai/api/pricing"): UpstreamPriceAdapter {
  return {
    id: "commandcode-pricing",
    provider: "commandcode",
    url,
    parse(payload: unknown) {
      const root = recordOf(payload)
      const plans = plansOf("commandcode", root?.plans, "commandcode-pricing")
      if (plans.length === 0) throw new Error("commandcode pricing: no plans")
      return { books: [], plans }
    },
  }
}

/** Z.ai plan and token adapter. */
export function zaiPricingAdapter(url = "https://api.z.ai/api/paas/v4/pricing"): UpstreamPriceAdapter {
  return {
    id: "zai-pricing",
    provider: "zai",
    url,
    parse(payload: unknown) {
      const root = recordOf(payload)
      const currency = stringOf(root?.currency) ?? "CNY"
      const books = booksOf("zai", root?.models, currency, "zai-pricing")
      const plans = plansOf("zai", root?.plans, "zai-pricing")
      if (books.length === 0 && plans.length === 0) throw new Error("zai pricing: no models or plans")
      return { books, ...(plans.length === 0 ? {} : { plans }) }
    },
  }
}

/** MiniMax plan and token adapter. */
export function minimaxPricingAdapter(url = "https://api.minimax.chat/v1/pricing"): UpstreamPriceAdapter {
  return {
    id: "minimax-pricing",
    provider: "minimax",
    url,
    parse(payload: unknown) {
      const root = recordOf(payload)
      const currency = stringOf(root?.currency) ?? "CNY"
      const books = booksOf("minimax", root?.models, currency, "minimax-pricing")
      const plans = plansOf("minimax", root?.plans, "minimax-pricing")
      if (books.length === 0 && plans.length === 0) throw new Error("minimax pricing: no models or plans")
      return { books, ...(plans.length === 0 ? {} : { plans }) }
    },
  }
}

/** Every first-version upstream adapter. */
export function firstVersionPriceAdapters(): readonly UpstreamPriceAdapter[] {
  return [
    deepseekPricingAdapter(),
    opencodePricingAdapter(),
    opencodeGoPricingAdapter(),
    commandcodePricingAdapter(),
    zaiPricingAdapter(),
    minimaxPricingAdapter(),
  ]
}
