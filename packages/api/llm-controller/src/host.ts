/**
 * Host loader entry: builds the settings catalog from OpenCode Go's live
 * model listing, reads the local credential, and publishes the Remote service.
 * The persisted local model state is mirrored into the provider's `llm-pi-ai`
 * settings so the chat selector lists the same models.
 *
 * @module @dsh/llm-controller/host
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import type { Context } from "@deepseek-ai/cordis"
import {
  withFactsHash,
  type CatalogModel,
  type CatalogSource,
  type CatalogSourceResult,
  type ModelModality,
} from "@dsh/llm-catalog-kit"
import { LedgerRepository } from "@dsh/llm-ledger"
import { LlmAccounting, MemoryAccountingStore, resolveOpenCodeKey, resolveOpenCodeSessionToken } from "@dsh/llm-accounting"
import { priceBookVersion, type PriceBook, type PriceWindow } from "@dsh/llm-pricing"
import { fetchBalance, opencodeGoBalance } from "@dsh/llm-balance"
import { JsonCatalogStore, LlmCatalogBus } from "@dsh/llm-catalog"
import { LlmAccountingController } from "@dsh/llm-accounting-controller"
import { LlmController } from "./controller.ts"
import { LlmAdminService } from "./remote.ts"

/** Plugin name. */
export const name = "llm-controller"

/** Provider managed by this settings surface. */
const PROVIDER = "opencode-go"

/** OpenCode Go listing endpoint and the protocol it recommends for the route. */
const UPSTREAM_URL = "https://opencode.ai/inference/go/openai/v1/models"
const UPSTREAM_API = "openai-completions"
const UPSTREAM_BASE_URL = "https://opencode.ai/inference/go/openai/v1"

/** Settings surface used to mirror availability into `llm-pi-ai`. */
interface SettingsLike {
  describe(options?: { readonly redactSecrets?: boolean }): readonly SettingsDescriptorLike[]
  update(ns: string, patch: object): Promise<void>
  mutate(ns: string, ops: readonly { readonly op: "unset"; readonly path: readonly string[] }[]): Promise<void>
}

/** One settings form descriptor. */
interface SettingsDescriptorLike {
  readonly ns: string
  readonly value: unknown
}

/** Projected `llm-pi-ai` form shape. */
interface PiAiSettingsValue {
  readonly providers?: Readonly<Record<string, { readonly models?: unknown }>>
}

/** One upstream daily usage row. */
interface UsageDay {
  readonly date: string
  readonly costUsd: number
  readonly tokens: number
  readonly requests: number
}

/** Read cached daily usage rows. */
function readUsageDays(path: string): UsageDay[] {
  if (!existsSync(path)) return []
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown
    return Array.isArray(parsed) ? parsed as UsageDay[] : []
  } catch {
    return []
  }
}

/** One locally recorded usage observation. */
interface UsageSample {
  readonly at: string
  readonly used: number
}

/** Read recorded usage samples, keeping the newest first-class data. */
function readUsageHistory(path: string): UsageSample[] {
  if (!existsSync(path)) return []
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.filter((row): row is UsageSample => (
      row !== null && typeof row === "object"
      && typeof Reflect.get(row, "at") === "string"
      && typeof Reflect.get(row, "used") === "number"
    ))
  } catch {
    return []
  }
}

/** Append one sample, keeping one per five minutes and fourteen days. */
function appendUsageSample(samples: readonly UsageSample[], sample: UsageSample): UsageSample[] {
  const last = samples.at(-1)
  if (last !== undefined && new Date(sample.at).getTime() - new Date(last.at).getTime() < 5 * 60_000) return [...samples]
  const cutoff = Date.now() - 14 * 24 * 60 * 60_000
  return [...samples.filter((row) => new Date(row.at).getTime() >= cutoff), sample]
}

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

/** Catalog source over OpenCode Go's live model listing. */
function createUpstreamSource(apiKey: string | undefined, books: Map<string, PriceBook>): CatalogSource {
  const providerFacts = { provider: PROVIDER, displayName: "OpenCode Go" }
  return {
    id: "pi-ai",
    supports: (provider: string) => provider === PROVIDER,
    listProviders: () => [providerFacts],
    async snapshot(provider: string, options?: { readonly signal?: AbortSignal }): Promise<CatalogSourceResult> {
      if (provider !== PROVIDER) return { ok: false, applicable: false, error: "not the managed provider" }
      if (apiKey === undefined) return { ok: false, applicable: true, error: "OpenCode Go credential is missing" }
      try {
        const response = await fetch(UPSTREAM_URL, {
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

/** Harness home used for the settings-owned persistence files. */
function homeOf(ctx: Context): string {
  const value = ctx.get("dshHomePath") as string | (() => string) | undefined
  if (typeof value === "function") return value()
  return value ?? process.env.DSH_HOME ?? join(homedir(), ".dsh")
}

/** Locate the settings entry that owns one provider route. */
function settingsEntryFor(
  settings: SettingsLike,
  provider: string,
): { readonly ns: string; readonly models: readonly unknown[]; readonly profile: Record<string, unknown> } | undefined {
  for (const descriptor of settings.describe({ redactSecrets: true })) {
    const value = descriptor.value as PiAiSettingsValue | undefined
    const route = value?.providers?.[provider]
    if (route === null || typeof route !== "object") continue
    return {
      ns: descriptor.ns,
      models: Array.isArray(route.models) ? route.models : [],
      profile: route as Record<string, unknown>,
    }
  }
  return undefined
}

/** The settings entry that carries the pi-ai provider dict, even without this route. */
function settingsNamespaceFor(settings: SettingsLike): string | undefined {
  for (const descriptor of settings.describe({ redactSecrets: true })) {
    const value = descriptor.value as PiAiSettingsValue | undefined
    if (value?.providers !== undefined && typeof value.providers === "object") return descriptor.ns
  }
  return undefined
}

/** Read one saved provider profile. */
function readSavedProfile(home: string, provider: string): Record<string, unknown> | undefined {
  const path = join(home, "llm-provider-profile.json")
  if (!existsSync(path)) return undefined
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>
    const profile = parsed[provider]
    return profile !== null && typeof profile === "object" ? profile as Record<string, unknown> : undefined
  } catch {
    return undefined
  }
}

/** Persist one provider profile so a soft-disabled route can be restored. */
function saveProfile(home: string, provider: string, profile: Record<string, unknown>): void {
  const path = join(home, "llm-provider-profile.json")
  let all: Record<string, unknown> = {}
  if (existsSync(path)) {
    try {
      all = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>
    } catch {
      all = {}
    }
  }
  all[provider] = profile
  mkdirSync(home, { recursive: true })
  writeFileSync(path, `${JSON.stringify(all, null, 2)}\n`)
}

/**
 * Mirror enabled ids into official settings. An empty list removes the route
 * entirely, which is how a soft-disabled provider disappears from selectors;
 * the profile is saved first so re-enabling can restore it.
 */
async function writeOfficialModels(
  ctx: Context,
  settings: SettingsLike,
  provider: string,
  enabled: readonly { readonly id: string; readonly name?: string }[],
): Promise<void> {
  const home = homeOf(ctx)
  const target = settingsEntryFor(settings, provider)
  if (enabled.length === 0) {
    if (target === undefined) return
    saveProfile(home, provider, target.profile)
    await settings.mutate(target.ns, [{ op: "unset", path: ["providers", provider] }])
    ;(ctx as unknown as { emit(event: string): void }).emit("llm/adapters-updated")
    return
  }
  const current = new Map<string, Record<string, unknown>>()
  for (const entry of target?.models ?? []) {
    if (entry === null || typeof entry !== "object") continue
    const id = Reflect.get(entry, "id")
    if (typeof id === "string") current.set(id, entry as Record<string, unknown>)
  }
  const models = enabled.map(({ id, name }) => {
    const existing = current.get(id)
    return {
      ...existing,
      id,
      ...(name === undefined ? {} : { name }),
      // The upstream listing is the source of truth for this route; the
      // gateway recommends chat-completions for every advertised model.
      api: UPSTREAM_API,
      baseURL: UPSTREAM_BASE_URL,
    }
  })
  const route = { api: UPSTREAM_API, baseURL: UPSTREAM_BASE_URL, models }
  if (target !== undefined) {
    await settings.update(target.ns, { providers: { [provider]: route } })
  } else {
    const ns = settingsNamespaceFor(settings)
    const saved = readSavedProfile(home, provider)
    if (ns === undefined || saved === undefined) return
    await settings.update(ns, { providers: { [provider]: { ...saved, ...route } } })
  }
  // The selector caches one catalog per Host generation and refreshes on this event.
  ;(ctx as unknown as { emit(event: string): void }).emit("llm/adapters-updated")
}

/** Publish the Remote service and build the domain behind it. */
export function apply(ctx: Context): void {
  // The upstream chat-completions route needs its per-conversation routing
  // header; the generic route built from explicit settings does not add it.
  const fallbackSession = crypto.randomUUID()
  const headersEvent = ctx as unknown as {
    on(event: string, listener: (request: { readonly provider?: string; readonly sessionId?: unknown }, headers: Headers, next: () => Headers) => Headers): unknown
  }
  headersEvent.on("llm-pi-ai/request-headers", (request, headers, next) => {
    if (request.provider === PROVIDER && !headers.has("x-opencode-session")) {
      const sessionId = typeof request.sessionId === "string" && request.sessionId.length > 0
        ? request.sessionId
        : fallbackSession
      headers.set("x-opencode-session", sessionId)
    }
    return next()
  })
  const fetchUsageDays = async (): Promise<readonly UsageDay[]> => {
    const token = resolveOpenCodeSessionToken()
    if (token === undefined) return usageDays
    try {
      const response = await fetch("https://opencode.ai/console/api/usage/cost-by-day", {
        headers: { authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(20_000),
      })
      if (!response.ok) return usageDays
      const rows = await response.json() as unknown
      if (!Array.isArray(rows)) return usageDays
      return rows.flatMap((raw): UsageDay[] => {
        if (raw === null || typeof raw !== "object") return []
        const date = Reflect.get(raw, "date")
        const micro = Reflect.get(raw, "totalCostMicroCents")
        const tokens = Reflect.get(raw, "totalTokens")
        const requests = Reflect.get(raw, "totalRequests")
        if (typeof date !== "string") return []
        return [{
          date,
          costUsd: typeof micro === "string" || typeof micro === "number" ? Number(micro) / 100_000_000 : 0,
          tokens: typeof tokens === "string" || typeof tokens === "number" ? Number(tokens) : 0,
          requests: typeof requests === "string" || typeof requests === "number" ? Number(requests) : 0,
        }]
      })
    } catch {
      return usageDays
    }
  }
  let read: LlmController | undefined
  let write: LlmAccountingController | undefined
  let refresh: () => Promise<void> = async () => undefined
  let refreshCatalog: (provider: string) => Promise<void> = async () => undefined
  let usageHistory: readonly UsageSample[] = []
  let usageDays: readonly UsageDay[] = []
  let sampleUsage: () => Promise<void> = async () => undefined
  const ready = (async (): Promise<void> => {
    const apiKey = resolveOpenCodeKey()
    const books = new Map<string, PriceBook>()
    const home = homeOf(ctx)
    const usagePath = join(home, "llm-usage-history.json")
    const usageDaysPath = join(home, "llm-usage-days.json")
    usageHistory = readUsageHistory(usagePath)
    usageDays = readUsageDays(usageDaysPath)
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const fetched = await fetchUsageDays()
      if (fetched.length > 0) {
        usageDays = fetched
        mkdirSync(home, { recursive: true })
        writeFileSync(usageDaysPath, `${JSON.stringify(usageDays)}\n`)
        break
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 400))
    }
    const catalog = new LlmCatalogBus(new JsonCatalogStore(join(home, "llm-catalog.json")), { now: () => new Date() })
    catalog.registerSource(createUpstreamSource(apiKey, books))
    catalog.manage(PROVIDER)
    // Two successful passes reconcile models the upstream listing dropped;
    // three attempts per pass absorb a transient network failure.
    for (let round = 0; round < 2; round += 1) {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const result = await catalog.sync(PROVIDER)
        if (result.ok) break
        await new Promise<void>((resolve) => setTimeout(resolve, 250))
      }
    }
    const ledger = new LedgerRepository()
    const accounting = new LlmAccounting(new MemoryAccountingStore(), ledger, { now: () => new Date() })
    for (const book of books.values()) accounting.upsertBook(book)
    accounting.upsertAccount({
      provider: PROVIDER,
      billingMode: "plan",
      currency: "CNY",
      unit: "percent",
      planId: PROVIDER,
      balanceSource: "opencode-go-balance",
      enabled: true,
    })
    const recordUsage = (): void => {
      const used = accounting.listBalances(PROVIDER)
        .filter((balance) => balance.unit === "percent" && balance.quotaRemaining !== undefined)
        .map((balance) => 100 - (balance.quotaRemaining ?? 0))
      if (used.length === 0) return
      const next = appendUsageSample(usageHistory, { at: new Date().toISOString(), used: Math.max(...used) })
      if (next.length === usageHistory.length) return
      usageHistory = next
      mkdirSync(home, { recursive: true })
      writeFileSync(usagePath, `${JSON.stringify(usageHistory, null, 2)}\n`)
    }
    const refreshBalances = async (): Promise<void> => {
      if (apiKey === undefined) return
      await accounting.refreshBalances([opencodeGoBalance()], {
        fetch: globalThis.fetch,
        credential: { resolve: async () => apiKey },
        now: () => new Date(),
      })
      recordUsage()
    }
    if (apiKey !== undefined) {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const balance = await fetchBalance(opencodeGoBalance(), {
          fetch: globalThis.fetch,
          credential: { resolve: async () => apiKey },
          now: () => new Date(),
        })
        if (balance.ok) {
          accounting.applyBalance(balance)
          break
        }
      }
    }
    recordUsage()
    sampleUsage = async (): Promise<void> => {
      await refreshBalances()
    }
    const controller = new LlmController(catalog, accounting, { now: () => new Date() })
    const writer = new LlmAccountingController(catalog, accounting)
    // Recompute served/selectable from the persisted overlays after a sync.
    writer.applyServing(PROVIDER)
    read = controller
    write = writer
    refresh = refreshBalances
    refreshCatalog = async (provider: string): Promise<void> => {
      for (let round = 0; round < 2; round += 1) {
        for (let attempt = 0; attempt < 3; attempt += 1) {
          const result = await catalog.sync(provider)
          if (result.ok) break
          await new Promise<void>((resolve) => setTimeout(resolve, 250))
        }
      }
      for (const book of books.values()) if (book.provider === provider) accounting.upsertBook(book)
      write?.applyServing(provider)
      const settings = ctx.get("settings") as SettingsLike | undefined
      if (settings === undefined) return
      const enabled = controller.listModels(provider)
        .filter((model) => model.status !== "gone" && !model.blocked && !model.hidden)
        .map((model) => ({ id: model.model, name: model.displayName }))
      await writeOfficialModels(ctx, settings, provider, enabled)
    }
    // The persisted local state is authoritative; project it into the official
    // provider settings so the chat selector lists the same models.
    const settings = ctx.get("settings") as SettingsLike | undefined
    if (settings !== undefined) {
      try {
        const enabled = controller.listModels(PROVIDER)
          .filter((model) => model.status !== "gone" && !model.blocked && !model.hidden)
          .map((model) => ({ id: model.model, name: model.displayName }))
        await writeOfficialModels(ctx, settings, PROVIDER, enabled)
      } catch {
        // A selector that cannot be updated keeps its previous configuration.
      }
    }
  })()
  // The Service constructor registers the key on this plugin's fiber, so the
  // context disposes it with the plugin; no extra effect is needed.
  void new LlmAdminService(
    ctx,
    ready,
    () => {
      if (read === undefined) throw new Error("llm-controller: domain is not ready")
      return read
    },
    () => {
      if (write === undefined) throw new Error("llm-controller: domain is not ready")
      return write
    },
    () => refresh(),
    async (provider: string): Promise<void> => {
      const settings = ctx.get("settings") as SettingsLike | undefined
      if (settings === undefined || read === undefined) return
      const enabled = read.listModels(provider)
        .filter((model) => model.status !== "gone" && !model.blocked && !model.hidden)
        .map((model) => ({ id: model.model, name: model.displayName }))
      await writeOfficialModels(ctx, settings, provider, enabled)
    },
    (provider: string) => refreshCatalog(provider),
    () => usageHistory,
    () => usageDays,
  )
  ctx.effect(() => {
    const timer = setInterval(() => { void sampleUsage() }, 15 * 60_000)
    return () => { clearInterval(timer) }
  }, "llm-controller: usage sampling")
}
