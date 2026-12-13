/**
 * OpenCode Go provider: its live catalog, price-book mapping, optional console
 * usage history, and the descriptor the host registry consumes.
 *
 * @module @matter/llm-controller/opencode
 */

import {
  withFactsHash,
  type CatalogModel,
  type CatalogSource,
  type CatalogSourceResult,
  type ModelModality,
} from "@matter/llm-catalog-kit"
import { resolveOpenCodeKey, resolveOpenCodeSessionToken } from "@matter/llm-accounting"
import { opencodeGoBalance } from "@matter/llm-balance"
import { priceBookVersion, type PriceBook, type PriceWindow } from "@matter/llm-pricing"
import type { OfficialRoute, ProviderDescriptor, UsageDay } from "./provider-types.ts"

/** Provider id managed for OpenCode Go. */
export const OPENCODE_PROVIDER = "opencode-go"

/** Provider label shown by settings surfaces. */
export const OPENCODE_DISPLAY_NAME = "OpenCode Go"

/** Live model listing. */
export const OPENCODE_MODELS_URL = "https://opencode.ai/inference/go/openai/v1/models"

/** Wire protocol every model on this route speaks. */
export const OPENCODE_API = "openai-completions"

/** Provider API root. */
export const OPENCODE_BASE_URL = "https://opencode.ai/inference/go/openai/v1"

/** One chat entry in the upstream listing. */
interface UpstreamEntry {
  readonly id?: unknown
  readonly name?: unknown
  readonly display_name?: unknown
  readonly description?: unknown
  readonly type?: unknown
  readonly limit?: { readonly context?: unknown; readonly output?: unknown }
  readonly context_window?: unknown
  readonly max_output_tokens?: unknown
  readonly input?: unknown
  readonly cost?: UpstreamCost
}

/** Upstream token prices and peak multipliers. */
interface UpstreamCost {
  readonly text?: {
    readonly input?: { readonly price?: unknown; readonly cache?: { readonly read?: unknown } }
    readonly output?: { readonly price?: unknown }
  }
  readonly multipliers?: readonly UpstreamMultiplier[]
}

/** One scheduled price multiplier. */
interface UpstreamMultiplier {
  readonly when?: {
    readonly utc_days?: { readonly in?: readonly unknown[] }
    readonly any?: readonly { readonly all?: readonly UpstreamHour[] }[]
    readonly all?: readonly UpstreamHour[]
  }
  readonly factor?: unknown
}

/** One hour bound inside a multiplier schedule. */
interface UpstreamHour {
  readonly utc_hours?: { readonly gte?: unknown; readonly lt?: unknown }
}

/** Read a non-empty string field. */
function stringOf(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined
}

/** Read a positive integer field. */
function numberOf(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined
}

/** Read a non-negative decimal field. */
function decimalOf(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined
}

/** Read input modalities from the listing. */
function modalitiesOf(value: unknown): readonly ModelModality[] | undefined {
  if (!Array.isArray(value)) return undefined
  const known = value.filter((item): item is ModelModality => item === "text" || item === "image")
  return known.length === 0 ? undefined : known
}

/** Minute of day from `HH:MM`. */
function minuteOf(value: unknown): number | undefined {
  if (typeof value !== "string") return undefined
  const [hours, minutes] = value.split(":").map(Number)
  if (!Number.isInteger(hours) || !Number.isInteger(minutes)) return undefined
  return hours * 60 + minutes
}

/** ISO weekday number from a short English day name. */
const DAY_NUMBERS: Readonly<Record<string, number>> = {
  mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6, sun: 7,
}

/** Flatten one multiplier schedule into price windows. */
function windowsOf(multipliers: readonly UpstreamMultiplier[] | undefined): readonly PriceWindow[] {
  const windows: PriceWindow[] = []
  for (const [index, multiplier] of (multipliers ?? []).entries()) {
    const factor = decimalOf(multiplier.factor) ?? 1
    const schedule = multiplier.when
    const days = (schedule?.utc_days?.in ?? [])
      .map((day) => typeof day === "string" ? DAY_NUMBERS[day.toLowerCase()] : undefined)
      .filter((day): day is number => day !== undefined)
    const branches = schedule?.any ?? (schedule?.all === undefined ? [] : [{ all: schedule.all }])
    for (const [branch, entry] of branches.entries()) {
      const hours = entry.all ?? []
      const from = hours.find((item) => item.utc_hours?.gte !== undefined)?.utc_hours?.gte
      const to = hours.find((item) => item.utc_hours?.lt !== undefined)?.utc_hours?.lt
      const startMinute = minuteOf(from)
      const endMinute = minuteOf(to)
      if (startMinute === undefined || endMinute === undefined) continue
      const peak = factor >= 1
      windows.push({
        id: `${peak ? "peak" : "off-peak"}-${String(index)}-${String(branch)}`,
        label: `${peak ? "高峰" : "低谷"} ×${String(factor)} ${String(from)}–${String(to)} UTC`,
        timezone: "UTC",
        ...(days.length === 0 ? {} : { daysOfWeek: days }),
        startMinute,
        endMinute,
        multiplier: factor,
      })
    }
  }
  return windows
}

/** Build one USD price book from the upstream entry. */
function bookOf(provider: string, model: string, cost: UpstreamCost | undefined): PriceBook | undefined {
  const input = decimalOf(cost?.text?.input?.price)
  const output = decimalOf(cost?.text?.output?.price)
  if (input === undefined || output === undefined) return undefined
  const cacheRead = decimalOf(cost?.text?.input?.cache?.read)
  const at = new Date().toISOString()
  const draft: Omit<PriceBook, "version"> = {
    provider,
    model,
    currency: "USD",
    unit: "per_million_tokens",
    base: { input, output, ...(cacheRead === undefined ? {} : { cacheRead }) },
    windows: windowsOf(cost?.multipliers),
    promotions: [],
    source: "upstream",
    sourceId: "opencode-go-models",
    fetchedAt: at,
    verifiedAt: at,
  }
  return { ...draft, version: priceBookVersion(draft) }
}

/**
 * Build the OpenCode Go catalog source.
 * @param resolveKey - resolves the current credential per observation.
 * @param books - reference price books filled by this source.
 * @returns a source that only answers for `opencode-go`.
 */
export function createOpenCodeSource(
  resolveKey: () => Promise<string | undefined>,
  books: Map<string, PriceBook>,
): CatalogSource {
  const providerFacts = { provider: OPENCODE_PROVIDER, displayName: OPENCODE_DISPLAY_NAME }
  return {
    id: "pi-ai",
    supports: (provider: string) => provider === OPENCODE_PROVIDER,
    listProviders: () => [providerFacts],
    async snapshot(provider: string, options?: { readonly signal?: AbortSignal }): Promise<CatalogSourceResult> {
      if (provider !== OPENCODE_PROVIDER) return { ok: false, applicable: false, error: "not the managed provider" }
      const apiKey = await resolveKey()
      if (apiKey === undefined) return { ok: false, applicable: true, error: "OpenCode Go credential is missing" }
      try {
        const response = await fetch(OPENCODE_MODELS_URL, {
          headers: { authorization: `Bearer ${apiKey}` },
          ...(options?.signal === undefined ? {} : { signal: options.signal }),
        })
        if (!response.ok) throw new Error(`OpenCode Go model listing answered ${String(response.status)}`)
        const body = await response.json() as { readonly data?: unknown }
        if (!Array.isArray(body.data)) throw new Error("OpenCode Go model listing has no data array")
        books.clear()
        const models: CatalogModel[] = []
        for (const raw of body.data) {
          if (raw === null || typeof raw !== "object") continue
          const entry = raw as UpstreamEntry
          if (entry.type !== "chat") continue
          const id = stringOf(entry.id)
          if (id === undefined) continue
          const name = stringOf(entry.name) ?? stringOf(entry.display_name) ?? id
          const book = bookOf(provider, id, entry.cost)
          if (book !== undefined) books.set(id, book)
          models.push(withFactsHash({
            provider,
            id,
            name,
            displayName: name,
            type: "chat",
            source: "pi-ai",
            ...(stringOf(entry.description) === undefined ? {} : { description: stringOf(entry.description) as string }),
            ...(numberOf(entry.limit?.context) ?? numberOf(entry.context_window) === undefined
              ? {}
              : { contextWindow: (numberOf(entry.limit?.context) ?? numberOf(entry.context_window)) as number }),
            ...(numberOf(entry.limit?.output) ?? numberOf(entry.max_output_tokens) === undefined
              ? {}
              : { maxTokens: (numberOf(entry.limit?.output) ?? numberOf(entry.max_output_tokens)) as number }),
            ...(modalitiesOf(entry.input) === undefined ? {} : { inputModalities: modalitiesOf(entry.input) as readonly ModelModality[] }),
            ...(book === undefined ? {} : {
              referenceCost: {
                input: book.base.input,
                output: book.base.output,
                ...(book.base.cacheRead === undefined ? {} : { cacheRead: book.base.cacheRead }),
                currency: book.currency,
              },
            }),
          }))
        }
        return {
          ok: true,
          applicable: true,
          snapshot: {
            provider,
            source: "pi-ai",
            version: models.map((model) => model.factsHash).sort().join(":"),
            observedAt: new Date().toISOString(),
            providerFacts,
            models,
          },
        }
      } catch (error) {
        return { ok: false, applicable: true, error: error instanceof Error ? error.message : String(error) }
      }
    },
  }
}

/**
 * Read OpenCode's console daily usage.
 * @param signal - optional cancellation/timeout.
 * @returns rows, or an empty list when the session token or endpoint is absent.
 */
export async function fetchOpenCodeUsageDays(signal?: AbortSignal): Promise<readonly UsageDay[]> {
  const token = resolveOpenCodeSessionToken()
  if (token === undefined) return []
  try {
    const response = await fetch("https://opencode.ai/console/api/usage/cost-by-day", {
      headers: { authorization: `Bearer ${token}` },
      ...(signal === undefined ? {} : { signal }),
    })
    if (!response.ok) return []
    const rows = await response.json() as unknown
    if (!Array.isArray(rows)) return []
    return rows.flatMap((raw): UsageDay[] => {
      if (raw === null || typeof raw !== "object") return []
      const date = Reflect.get(raw, "date")
      const micro = Reflect.get(raw, "totalCostMicroCents")
      const tokens = Reflect.get(raw, "totalTokens")
      const requests = Reflect.get(raw, "totalRequests")
      if (typeof date !== "string") return []
      return [{
        date,
        cost: typeof micro === "string" || typeof micro === "number" ? Number(micro) / 100_000_000 : 0,
        currency: "USD",
        tokens: typeof tokens === "string" || typeof tokens === "number" ? Number(tokens) : 0,
        requests: typeof requests === "string" || typeof requests === "number" ? Number(requests) : 0,
      }]
    })
  } catch {
    return []
  }
}

/** Add OpenCode's per-conversation routing header. */
function prepareOpenCodeHeaders(
  request: { readonly provider?: string; readonly sessionId?: unknown },
  headers: Headers,
  fallbackSession: string,
): void {
  if (request.provider !== OPENCODE_PROVIDER || headers.has("x-opencode-session")) return
  const sessionId = typeof request.sessionId === "string" && request.sessionId.length > 0
    ? request.sessionId
    : fallbackSession
  headers.set("x-opencode-session", sessionId)
}

/** OpenCode Go provider declaration. */
export const OPENCODE_DESCRIPTOR: ProviderDescriptor = {
  provider: OPENCODE_PROVIDER,
  displayName: OPENCODE_DISPLAY_NAME,
  route: { api: OPENCODE_API, baseURL: OPENCODE_BASE_URL } satisfies OfficialRoute,
  account: {
    billingMode: "plan",
    currency: "CNY",
    unit: "percent",
    planId: OPENCODE_PROVIDER,
    enabled: true,
  },
  balance: () => opencodeGoBalance(),
  createSource: ({ resolveKey, books }) => createOpenCodeSource(resolveKey, books),
  resolveKey: async () => resolveOpenCodeKey(),
  fetchUsageDays: fetchOpenCodeUsageDays,
  prepareHeaders: prepareOpenCodeHeaders,
}
