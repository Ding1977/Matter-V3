/**
 * Host loader entry: builds the settings catalog from the OpenCode Go and
 * Command Code live model listings, reads the local credentials, and publishes
 * the Remote service. The persisted local model state is mirrored into each
 * provider's `llm-pi-ai` settings so the chat selector lists the same models.
 *
 * @module @matter/llm-controller/host
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import type { Context } from "@deepseek-ai/cordis"
import {
  type CatalogReasoning,
  type ModelModality,
} from "@matter/llm-catalog-kit"
import { JsonLedgerRepository } from "@matter/llm-ledger"
import { JsonAccountingStore, LlmAccounting } from "@matter/llm-accounting"
import { priceBookVersion, quotePrice, type PriceBook } from "@matter/llm-pricing"
import { fetchBalance, type BalanceFetchResult, type BalanceWindow } from "@matter/llm-balance"
import {
  AgentCatalogSource,
  JsonCatalogStore,
  LlmCatalogBus,
  RuntimeCatalogSource,
  type AgentCatalogModel,
  type AgentCatalogModelDetail,
  type AgentCatalogRead,
  type RuntimeCatalogRead,
} from "@matter/llm-catalog"
import { LlmAccountingController } from "@matter/llm-accounting-controller"
import { PROVIDERS } from "./providers.ts"
import {
  type CredentialsLike,
  type ManagedProvider,
  type OfficialRoute,
  type ProviderCredentialContext,
  type ProviderUsage,
  type UsageDay,
} from "./provider-types.ts"
import { parseUsageDays, usageDaysFromPoints, usageWindowStart } from "./usage.ts"
import { LlmController } from "./controller.ts"
import { LlmAdminService } from "./remote.ts"
import { tokenPressureOf, type TokenMeterAgents, type TokenMeterLike } from "./token-meter.ts"
import { usageInputOf, type SessionUsageEventLike, type SessionUsageLike } from "./usage-capture.ts"

/** Plugin name. */
export const name = "llm-controller"

/** Settings namespace that owns the pi-ai provider dict. */
const PI_AI_NAMESPACE = "llm-pi-ai"

/** Official route per managed provider. */
const PROVIDER_ROUTES = new Map(PROVIDERS.map((descriptor) => [descriptor.provider, descriptor.route]))

/** pi-ai reasoning dict: offered level → wire spelling; `off` may be valueless. */
type ReasoningEfforts = Readonly<Record<string, string | null>>

/** One quota window published by `ctx.llmAgent`. */
export interface AgentQuotaWindowLike {
  /** Window id. */
  readonly id: string
  /** Human-readable label. */
  readonly label: string
  /** Unit of `used` and `limit`. */
  readonly unit: "requests" | "tokens" | "credits" | "percent"
  /** Consumed amount. */
  readonly used: number
  /** Window capacity. */
  readonly limit?: number
  /** Reset instant. */
  readonly resetsAt?: string
}

/** Agent route status exposed by `ctx.llmAgent`. */
export interface AgentUpstreamStatusLike {
  /** Registered route id. */
  readonly provider: string
  /** Credential preflight result. */
  readonly credential: "ready" | "missing" | "invalid"
  /** Catalog preflight result. */
  readonly catalog: "ready" | "empty" | "failed"
  /** Whether an adapter is registered. */
  readonly registered: boolean
}

/** Agent service shape the host consumes. */
export interface LlmAgentLike {
  /** Current route statuses. */
  listUpstreams(): readonly AgentUpstreamStatusLike[]
  /** Restrict one route to the models enabled in model settings; undefined clears the restriction. */
  setServedModels?(provider: string, models: readonly string[] | undefined): void
  /** Read one route's upstream catalog independent of the model-settings allowlist. */
  catalogModels?(provider: string, signal?: AbortSignal): Promise<readonly AgentCatalogModel[]>
  /** Resolve exact upstream model facts independent of the model-settings allowlist. */
  resolveCatalogModel?(provider: string, model: string, signal?: AbortSignal): Promise<AgentCatalogModelDetail>
  /** Quota windows for one route. */
  quota(provider: string, signal?: AbortSignal): Promise<readonly AgentQuotaWindowLike[]>
  /** Per-model billing facts for one route; absent on older services. */
  billingFacts?(provider: string, signal?: AbortSignal): Promise<{
    readonly multipliers: Readonly<Record<string, number>>
    readonly costs: Readonly<Record<string, {
      readonly input: number
      readonly output: number
      readonly cacheRead?: number
      readonly currency: string
    }>>
  }>
}

/** Wait briefly for an optional `llmAgent` service published by an async plugin. */
async function waitForAgentService(ctx: Context): Promise<LlmAgentLike | undefined> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const service = ctx.get("llmAgent") as LlmAgentLike | undefined
    if (service !== undefined) return service
    await new Promise<void>((resolve) => setTimeout(resolve, 100))
  }
  return undefined
}

/** Settings surface used to mirror availability into `llm-pi-ai`. */
interface SettingsLike {
  describe(options?: { readonly redactSecrets?: boolean }): readonly SettingsDescriptorLike[]
  update(ns: string, patch: object, expectedRevision?: number): Promise<void>
  mutate(ns: string, ops: readonly { readonly op: "unset"; readonly path: readonly string[] }[], expectedRevision?: number): Promise<void>
}

/** One settings form descriptor. */
interface SettingsDescriptorLike {
  readonly ns: string
  readonly value: unknown
  /** Monotonic revision of the raw entry this view was read at. */
  readonly revision?: number
}

/** Projected `llm-pi-ai` form shape. */
interface PiAiSettingsValue {
  readonly providers?: Readonly<Record<string, { readonly models?: unknown }>>
}

/** Read cached daily usage rows. */
function readUsageDays(path: string): UsageDay[] {
  if (!existsSync(path)) return []
  try {
    return parseUsageDays(JSON.parse(readFileSync(path, "utf8")) as unknown)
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
): {
  readonly ns: string
  readonly revision?: number
  readonly models: readonly unknown[]
  readonly profile: Record<string, unknown>
} | undefined {
  for (const descriptor of settings.describe({ redactSecrets: true })) {
    if (descriptor.ns !== PI_AI_NAMESPACE) continue
    const value = descriptor.value as PiAiSettingsValue | undefined
    const route = value?.providers?.[provider]
    if (route === null || typeof route !== "object") continue
    return {
      ns: descriptor.ns,
      ...(descriptor.revision === undefined ? {} : { revision: descriptor.revision }),
      models: Array.isArray(route.models) ? route.models : [],
      profile: route as Record<string, unknown>,
    }
  }
  return undefined
}

/** The settings entry that carries the pi-ai provider dict, even without this route. */
function settingsNamespaceFor(settings: SettingsLike): { readonly ns: string; readonly revision?: number } | undefined {
  for (const descriptor of settings.describe({ redactSecrets: true })) {
    if (descriptor.ns !== PI_AI_NAMESPACE) continue
    const value = descriptor.value as PiAiSettingsValue | undefined
    if (value?.providers !== undefined && typeof value.providers === "object") {
      return {
        ns: descriptor.ns,
        ...(descriptor.revision === undefined ? {} : { revision: descriptor.revision }),
      }
    }
  }
  return undefined
}

/** Read one saved provider profile. */
function readSavedProfile(home: string, provider: string): Record<string, unknown> | undefined {
  const path = join(home, "llm-provider-profile.json")
  if (!existsSync(path)) return undefined
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return undefined
    const profile = (parsed as Record<string, unknown>)[provider]
    return profile !== null && typeof profile === "object" && !Array.isArray(profile)
      ? profile as Record<string, unknown>
      : undefined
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
      const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown
      if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
        all = parsed as Record<string, unknown>
      } else {
        throw new Error("llm-provider-profile.json is not an object")
      }
    } catch (error) {
      throw new Error(`llm-provider-profile.json is not readable: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  all[provider] = profile
  mkdirSync(home, { recursive: true })
  const temporary = `${path}.tmp`
  writeFileSync(temporary, `${JSON.stringify(all, null, 2)}\n`)
  renameSync(temporary, path)
}

/**
 * Mirror enabled ids into official settings. An empty list removes the route
 * entirely, which is how a soft-disabled provider disappears from selectors;
 * the profile is saved first so re-enabling can restore it.
 */
export async function writeOfficialModels(
  ctx: Context,
  settings: SettingsLike,
  provider: string,
  enabled: readonly {
    readonly id: string
    readonly name?: string
    readonly contextWindow?: number
    readonly maxTokens?: number
    readonly input?: readonly ModelModality[]
    readonly reasoningEfforts?: false | ReasoningEfforts
  }[],
  route: OfficialRoute,
  removeWhenEmpty: boolean,
): Promise<void> {
  const home = homeOf(ctx)
  const target = settingsEntryFor(settings, provider)
  if (enabled.length === 0) {
    if (!removeWhenEmpty || target === undefined) return
    saveProfile(home, provider, target.profile)
    await settings.mutate(
      target.ns,
      [{ op: "unset", path: ["providers", provider] }],
      target.revision,
    )
    ;(ctx as unknown as { emit(event: string): void }).emit("llm/adapters-updated")
    return
  }
  const current = new Map<string, Record<string, unknown>>()
  for (const entry of target?.models ?? []) {
    if (entry === null || typeof entry !== "object") continue
    const id = Reflect.get(entry, "id")
    if (typeof id === "string") current.set(id, entry as Record<string, unknown>)
  }
  const models = enabled.map(({ id, name, contextWindow, maxTokens, input, reasoningEfforts }) => {
    const existing = current.get(id)
    const efforts = reasoningEfforts === undefined || reasoningEfforts === false
      ? reasoningEfforts
      : dispatchableEfforts(reasoningEfforts)
    return {
      ...existing,
      id,
      ...(name === undefined ? {} : { name }),
      ...(contextWindow === undefined ? {} : { contextWindow }),
      ...(maxTokens === undefined ? {} : { maxTokens }),
      ...(input === undefined ? {} : { input }),
      ...(efforts === undefined ? {} : { reasoningEfforts: efforts }),
    }
  })
  const profile = { ...route.extras, api: route.api, baseURL: route.baseURL, models }
  if (target !== undefined) {
    await settings.update(target.ns, { providers: { [provider]: profile } }, target.revision)
  } else {
    const ns = settingsNamespaceFor(settings)
    if (ns === undefined) return
    const saved = readSavedProfile(home, provider)
    await settings.update(ns.ns, { providers: { [provider]: { ...saved, ...profile } } }, ns.revision)
  }
  // The selector caches one catalog per Host generation and refreshes on this event.
  ;(ctx as unknown as { emit(event: string): void }).emit("llm/adapters-updated")
}

/** Translate catalog reasoning facts into the profile's efforts dict. */
function reasoningEffortsOf(reasoning: CatalogReasoning | undefined): false | ReasoningEfforts | undefined {
  if (reasoning === undefined) return undefined
  if (!reasoning.supported || reasoning.efforts.length === 0) return false
  const efforts: Record<string, string | null> = {}
  for (const effort of reasoning.efforts) {
    efforts[effort.id] = effort.wire === undefined
      ? (effort.id === "off" ? null : effort.id)
      : effort.wire
  }
  return efforts
}

/**
 * Drop the levels the profile cannot dispatch: a declared level must name the
 * wire value the adapter sends, and only `off` may leave it empty. An omitted
 * level is already unsupported, so dropping one loses no capability.
 * @param efforts - declared level → wire value.
 * @returns the efforts the profile accepts, or `undefined` to keep the
 *   installed catalog's capability when no level survives.
 */
function dispatchableEfforts(efforts: ReasoningEfforts): ReasoningEfforts | undefined {
  const kept: Record<string, string | null> = {}
  for (const [level, wire] of Object.entries(efforts)) {
    if (wire === null && level !== "off") continue
    kept[level] = wire
  }
  // A dict that offers nothing beyond `off` would make the whole write fail, so
  // the entry keeps the installed catalog's own capability instead.
  return Object.keys(kept).some((level) => level !== "off") ? kept : undefined
}

/** Map one agent quota window to the ledger balance vocabulary. */
function balanceWindowOf(window: AgentQuotaWindowLike): BalanceWindow {
  const unit = window.unit === "credits"
    ? "credit"
    : window.unit === "tokens"
      ? "token"
      : window.unit === "requests"
        ? "request"
        : "percent"
  return {
    id: window.id,
    label: window.label,
    unit,
    ...(window.limit === undefined ? {} : { quotaTotal: window.limit }),
    quotaUsed: window.used,
    ...(window.limit === undefined ? {} : { quotaRemaining: Math.max(0, window.limit - window.used) }),
    ...(window.resetsAt === undefined ? {} : { resetAt: window.resetsAt }),
  }
}

/** Build one successful balance result from agent quota windows. */
export function agentBalanceFetch(
  provider: string,
  windows: readonly AgentQuotaWindowLike[],
  fetchedAt = new Date().toISOString(),
): BalanceFetchResult {
  return { ok: true, provider, windows: windows.map(balanceWindowOf), fetchedAt }
}

/** Build one graded failure from an agent quota read. */
export function agentBalanceFailure(provider: string, error: unknown): BalanceFetchResult {
  const code = error !== null && typeof error === "object" ? Reflect.get(error, "failure") ?? Reflect.get(error, "code") : undefined
  const failureCode = code !== null && typeof code === "object" ? Reflect.get(code, "code") : code
  const errorKind: "auth" | "quota" | "upstream-changed" | "network" = typeof failureCode === "string"
    ? failureCode === "AUTH" || failureCode === "MISSING_CREDENTIAL" || failureCode === "ACCOUNT_SIGN_IN_REQUIRED"
      ? "auth"
      : failureCode === "ACCOUNT_QUOTA" || failureCode === "QUOTA"
        ? "quota"
        : failureCode === "TRANSPORT" || failureCode === "TIMEOUT"
          ? "network"
          : "upstream-changed"
    : "upstream-changed"
  return {
    ok: false,
    provider,
    errorKind,
    message: error instanceof Error ? error.message : String(error),
  }
}

/** Whether an empty enabled list means the user removed the route, not a failed sync. */
function routeMayBeRemoved(controller: LlmController, provider: string): boolean {
  const view = controller.listProviders().find((row) => row.provider === provider)
  if (view === undefined) return false
  return !view.enabled || view.modelCount > 0
}

/** Models the selector may use, with the facts a custom route must carry. */
function enabledModelsOf(controller: LlmController, provider: string): readonly {
  readonly id: string
  readonly name?: string
  readonly contextWindow?: number
  readonly maxTokens?: number
  readonly input?: readonly ModelModality[]
  readonly reasoningEfforts?: false | ReasoningEfforts
}[] {
  return controller.listModels(provider)
    .filter((model) => model.providerEnabled && model.status !== "gone" && !model.blocked && !model.hidden)
    .map((model) => {
      const input = model.inputModalities === undefined || model.inputModalities.length === 0
        ? undefined
        : model.inputModalities
      const reasoningEfforts = reasoningEffortsOf(model.reasoning)
      return {
        id: model.model,
        name: model.displayName,
        ...(model.contextWindow === undefined ? {} : { contextWindow: model.contextWindow }),
        ...(model.maxTokens === undefined ? {} : { maxTokens: model.maxTokens }),
        ...(input === undefined ? {} : { input }),
        ...(reasoningEfforts === undefined ? {} : { reasoningEfforts }),
      }
    })
}

/** Build the unfiltered agent catalog read, with older services falling back to runtime reads. */
export function agentCatalogReadOf(
  agentService: LlmAgentLike,
  runtime: AgentCatalogRead,
): AgentCatalogRead {
  return {
    listModels: async (provider) => (
      agentService.catalogModels === undefined
        ? runtime.listModels(provider)
        : agentService.catalogModels(provider)
    ),
    resolveModelInfo: async (provider, model, signal) => (
      agentService.resolveCatalogModel === undefined
        ? runtime.resolveModelInfo(provider, model, signal)
        : agentService.resolveCatalogModel(provider, model, signal)
    ),
  }
}

/** Publish the Remote service and build the domain behind it. */
export function apply(ctx: Context): void {
  // The upstream chat-completions route needs its per-conversation routing
  // header; the generic route built from explicit settings does not add it.
  const fallbackSession = crypto.randomUUID()
  const lifecycle = new AbortController()
  const requestSignal = (deadline?: number): AbortSignal => {
    const remaining = deadline === undefined
      ? 20_000
      : Math.max(1, Math.min(20_000, deadline - Date.now()))
    return AbortSignal.any([lifecycle.signal, AbortSignal.timeout(remaining)])
  }
  const headersEvent = ctx as unknown as {
    on(event: string, listener: (request: { readonly provider?: string; readonly sessionId?: unknown }, headers: Headers, next: () => Headers) => Headers): unknown
  }
  headersEvent.on("llm-pi-ai/request-headers", (request, headers, next) => {
    for (const descriptor of PROVIDERS) descriptor.prepareHeaders?.(request, headers, fallbackSession)
    return next()
  })
  // The official Session log is the durable usage source. Record the committed
  // assistant settlement instead of tapping the provider stream a second time.
  const sessionEvent = ctx as unknown as {
    on(
      event: "session/event",
      listener: (session: SessionUsageLike, event: SessionUsageEventLike) => void,
    ): unknown
  }
  sessionEvent.on("session/event", (session, event) => {
    const accounting = accountingRef
    if (accounting === undefined) return
    const input = usageInputOf(session, event)
    if (input === undefined) return
    try {
      accounting.recordUsage(input)
    } catch {
      // A ledger write failure must never fail the Session append that observed it.
    }
  })
  let read: LlmController | undefined
  let write: LlmAccountingController | undefined
  let accountingRef: LlmAccounting | undefined
  let refresh: () => Promise<void> = async () => undefined
  let refreshCatalog: (provider: string) => Promise<void> = async () => undefined
  let usageHistory: readonly UsageSample[] = []
  let usageDays: readonly UsageDay[] = []
  let usageByProvider: () => Readonly<Record<string, ProviderUsage>> = () => ({})
  let sampleUsage: () => Promise<void> = async () => undefined
  let settingsWrites: Promise<unknown> = Promise.resolve()
  let agentServiceRef: LlmAgentLike | undefined
  const agentProviders = new Set<string>()
  const syncAgentServing = (provider: string): void => {
    if (read === undefined || !agentProviders.has(provider)) return
    agentServiceRef?.setServedModels?.(provider, enabledModelsOf(read, provider).map((model) => model.id))
  }
  const serializeSettings = <T>(task: () => Promise<T>): Promise<T> => {
    const next = settingsWrites.then(task, task)
    settingsWrites = next.catch(() => undefined)
    return next
  }
  const ready = (async (): Promise<void> => {
    if (lifecycle.signal.aborted) return
    const home = homeOf(ctx)
    const startupDeadline = Date.now() + 20_000
    const usagePath = join(home, "llm-usage-history.json")
    const usageDaysPath = join(home, "llm-usage-days.json")
    usageHistory = readUsageHistory(usagePath)
    usageDays = readUsageDays(usageDaysPath)
    const usageRuntime = PROVIDERS.find((descriptor) => descriptor.fetchUsageDays !== undefined)
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (Date.now() >= startupDeadline || usageRuntime?.fetchUsageDays === undefined) break
      const fetched = await usageRuntime.fetchUsageDays(requestSignal(startupDeadline))
      if (fetched.length > 0) {
        usageDays = fetched
        mkdirSync(home, { recursive: true })
        writeFileSync(usageDaysPath, `${JSON.stringify(usageDays)}\n`)
        break
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 400))
    }
    const credentials = ctx.get("credentials") as CredentialsLike | undefined
    const credentialContext: ProviderCredentialContext = credentials === undefined ? {} : { credentials }
    const providers: readonly ManagedProvider[] = PROVIDERS.map((descriptor) => {
      const books = new Map<string, PriceBook>()
      const balance = descriptor.balance()
      const resolveKey = () => descriptor.resolveKey(credentialContext)
      return {
        descriptor,
        provider: descriptor.provider,
        route: descriptor.route,
        books,
        balance,
        source: descriptor.createSource({ resolveKey, books }),
        account: {
          ...descriptor.account,
          provider: descriptor.provider,
          balanceSource: balance.id,
        },
        resolveKey,
      }
    })
    for (const provider of providers) {
      const key = await provider.resolveKey()
      if (key !== undefined) await provider.descriptor.prepareKey?.(credentialContext, key)
    }

    const catalog = new LlmCatalogBus(new JsonCatalogStore(join(home, "llm-catalog.json")), { now: () => new Date() })
    for (const provider of providers) {
      catalog.registerSource(provider.source)
      catalog.manage(provider.provider)
    }
    const agentService = await waitForAgentService(ctx)
    agentServiceRef = agentService
    const agentRoutes = (agentService?.listUpstreams() ?? [])
      .filter((route) => route.registered && route.credential === "ready" && route.catalog === "ready")
    for (const route of agentRoutes) agentProviders.add(route.provider)
    const llmRuntime = ctx.get("llm") as RuntimeCatalogRead | undefined
    if (agentService !== undefined && llmRuntime !== undefined && agentRoutes.length > 0) {
      catalog.registerSource(new AgentCatalogSource({
        routes: agentRoutes.map((route) => ({ provider: route.provider })),
        llm: agentCatalogReadOf(agentService, llmRuntime),
      }))
      for (const route of agentRoutes) catalog.manage(route.provider)
    }
    const managedProviders = new Set(providers.map((provider) => provider.provider))
    const runtimeRoutes = (llmRuntime?.listProviders() ?? [])
      .filter((route) => !managedProviders.has(route.id) && !agentProviders.has(route.id))
    if (llmRuntime !== undefined && runtimeRoutes.length > 0) {
      catalog.registerSource(new RuntimeCatalogSource({
        llm: llmRuntime,
        exclude: [...managedProviders, ...agentProviders],
      }))
      for (const route of runtimeRoutes) catalog.manage(route.id)
    }
    const ledger = new JsonLedgerRepository(join(home, "llm-ledger.json"))
    // Accounts, price books, plans, the manual FX rate, and source cursors are
    // durable facts: rebuilding them on every boot discarded a book the moment
    // the upstream listing was unreachable.
    const accounting = new LlmAccounting(new JsonAccountingStore(join(home, "llm-accounting.json")), ledger, { now: () => new Date() })
    accountingRef = accounting
    // Roll up and trim hourly rows once per start: the day rollups feed the
    // account page, and the snapshot file must not grow one hour at a time.
    const hourlyCutoffDay = new Date(Date.now() - 90 * 86_400_000).toISOString().slice(0, 10)
    const staleDays = new Set(ledger.listUsage().map((row) => row.hour.slice(0, 10)).filter((day) => day < hourlyCutoffDay))
    for (const day of staleDays) ledger.rollupDay(day)
    ledger.gc(`${hourlyCutoffDay}T00`)
    for (const provider of providers) accounting.upsertAccount(provider.account)
    const usedPercentOf = (provider: ManagedProvider): number | undefined => {
      const values = accounting.listBalances(provider.provider).flatMap((row) => {
        if (row.unit === "percent" && row.quotaRemaining !== undefined) return [100 - row.quotaRemaining]
        if (row.unit === "credit" && row.quotaTotal !== undefined && row.quotaTotal > 0) {
          const used = row.quotaUsed
            ?? (row.quotaRemaining === undefined ? undefined : row.quotaTotal - row.quotaRemaining)
          return used === undefined ? [] : [(used / row.quotaTotal) * 100]
        }
        return []
      })
      return values.length === 0 ? undefined : Math.max(...values)
    }
    const recordUsage = (): void => {
      const used = providers.flatMap((provider) => {
        const percent = usedPercentOf(provider)
        return percent === undefined ? [] : [percent]
      })
      if (used.length === 0) return
      const next = appendUsageSample(usageHistory, { at: new Date().toISOString(), used: Math.max(...used) })
      if (next.length === usageHistory.length) return
      usageHistory = next
      mkdirSync(home, { recursive: true })
      writeFileSync(usagePath, `${JSON.stringify(usageHistory, null, 2)}\n`)
    }
    const refreshAgentBalances = async (): Promise<void> => {
      if (agentService === undefined || lifecycle.signal.aborted) return
      for (const route of agentRoutes) {
        try {
          const windows = await agentService.quota(route.provider, requestSignal())
          if (windows.length > 0) accounting.applyBalance(agentBalanceFetch(route.provider, windows))
        } catch (error) {
          accounting.applyBalance(agentBalanceFailure(route.provider, error))
        }
      }
    }
    // Balances come from upstream and do not depend on the catalog, so refresh
    // them first on their own budget: a slow listing must not starve the rings.
    const balanceDeadline = Date.now() + 15_000
    for (const provider of providers) {
      if (lifecycle.signal.aborted || Date.now() >= balanceDeadline) break
      const apiKey = await provider.resolveKey()
      if (apiKey === undefined) continue
      for (let attempt = 0; attempt < 3; attempt += 1) {
        if (Date.now() >= balanceDeadline) break
        const balance = await fetchBalance(provider.balance, {
          fetch: globalThis.fetch,
          credential: { resolve: async () => apiKey },
          now: () => new Date(),
          signal: requestSignal(balanceDeadline),
        })
        if (balance.ok) {
          accounting.applyBalance(balance)
          break
        }
      }
    }
    if (!lifecycle.signal.aborted) await refreshAgentBalances()
    if (!lifecycle.signal.aborted) recordUsage()
    // Two successful passes reconcile models the upstream listing dropped;
    // three attempts per pass absorb a transient network failure.
    const syncProvider = async (
      provider: string,
      deadline?: number,
      minIntervalMs?: number,
    ): Promise<{ readonly ok: boolean; readonly error?: string }> => {
      let lastError: string | undefined
      for (let round = 0; round < 2; round += 1) {
        for (let attempt = 0; attempt < 3; attempt += 1) {
          if (lifecycle.signal.aborted) return { ok: false, error: "llm-controller disposed" }
          if (deadline !== undefined && Date.now() >= deadline) {
            return { ok: false, error: "startup sync deadline exceeded" }
          }
          const result = await catalog.sync(provider, {
            signal: requestSignal(deadline),
            ...(minIntervalMs === undefined ? {} : { minIntervalMs }),
          })
          if (result.ok) return { ok: true }
          lastError = result.sources.map((source) => source.error).filter((error): error is string => error !== undefined).join("; ")
            || "all sources failed"
          await new Promise<void>((resolve) => setTimeout(resolve, 250))
        }
      }
      return { ok: false, ...(lastError === undefined ? {} : { error: lastError }) }
    }
    // A restart inside the window reuses the snapshot already on disk: the
    // upstream listings carry no validators, so this is the only way to skip
    // the re-read. Manual sync and a cold window still observe upstream.
    const startupIntervalMs = 10 * 60_000
    for (const provider of providers) await syncProvider(provider.provider, startupDeadline, startupIntervalMs)
    for (const route of agentRoutes) await syncProvider(route.provider, startupDeadline)
    for (const route of runtimeRoutes) await syncProvider(route.id, startupDeadline)
    for (const provider of providers) {
      for (const book of provider.books.values()) accounting.upsertBook(book)
      // A listing that carries reference rates but no price source still needs
      // a book, otherwise the day curve records tokens with no cost to plot.
      for (const model of catalog.listModels(provider.provider)) {
        if (model.referenceCost === undefined) continue
        if (accounting.listBooks(provider.provider).some((book) => book.model === model.model)) continue
        const at = new Date().toISOString()
        const draft: Omit<PriceBook, "version"> = {
          provider: provider.provider,
          model: model.model,
          currency: model.referenceCost.currency,
          unit: "per_million_tokens",
          base: {
            input: model.referenceCost.input,
            output: model.referenceCost.output,
            ...(model.referenceCost.cacheRead === undefined ? {} : { cacheRead: model.referenceCost.cacheRead }),
            ...(model.referenceCost.cacheWrite === undefined ? {} : { cacheWrite: model.referenceCost.cacheWrite }),
          },
          windows: [],
          promotions: [],
          source: "upstream",
          sourceId: `${provider.provider}-listing`,
          fetchedAt: at,
          verifiedAt: at,
        }
        accounting.upsertBook({ ...draft, version: priceBookVersion(draft) })
      }
    }
    // Agent routes publish a per-model credit multiplier or a token price list,
    // never both. One read per route serves both book shapes, and a route that
    // publishes nothing keeps the book a previous run persisted.
    const writeAgentBooks = async (provider: string, signal: AbortSignal): Promise<void> => {
      if (agentService?.billingFacts === undefined) return
      const facts = await agentService.billingFacts(provider, signal)
      const at = new Date().toISOString()
      for (const [model, multiplier] of Object.entries(facts.multipliers)) {
        const draft: Omit<PriceBook, "version"> = {
          provider,
          model,
          currency: "credit",
          unit: "per_credit",
          base: { input: multiplier, output: multiplier },
          windows: [],
          promotions: [],
          source: "upstream",
          sourceId: `${provider}-catalog`,
          fetchedAt: at,
          verifiedAt: at,
        }
        accounting.upsertBook({ ...draft, version: priceBookVersion(draft) })
      }
      for (const [model, cost] of Object.entries(facts.costs)) {
        const draft: Omit<PriceBook, "version"> = {
          provider,
          model,
          currency: cost.currency,
          unit: "per_million_tokens",
          base: {
            input: cost.input,
            output: cost.output,
            ...(cost.cacheRead === undefined ? {} : { cacheRead: cost.cacheRead }),
          },
          windows: [],
          promotions: [],
          source: "manual",
          sourceId: `${provider}-price-list`,
          fetchedAt: at,
          verifiedAt: at,
        }
        // A rate the price layer rejects must never reach the durable book.
        try {
          quotePrice({ ...draft, version: priceBookVersion(draft) }, new Date())
        } catch {
          continue
        }
        accounting.upsertBook({ ...draft, version: priceBookVersion(draft) })
      }
    }
    for (const route of agentRoutes) await writeAgentBooks(route.provider, requestSignal(startupDeadline))
    const refreshBalances = async (): Promise<void> => {
      if (lifecycle.signal.aborted) return
      for (const provider of providers) {
        const apiKey = await provider.resolveKey()
        if (apiKey === undefined) continue
        await accounting.refreshBalances([provider.balance], {
          fetch: globalThis.fetch,
          credential: { resolve: async () => apiKey },
          now: () => new Date(),
          signal: requestSignal(),
        })
      }
      await refreshAgentBalances()
      if (!lifecycle.signal.aborted) recordUsage()
    }
    sampleUsage = async (): Promise<void> => {
      await refreshBalances()
    }
    const controller = new LlmController(catalog, accounting, { now: () => new Date() })
    const writer = new LlmAccountingController(catalog, accounting)
    // Upstream consoles that publish a history feed win; the rest of the page
    // reads this machine's ledger, which already aggregates per day.
    usageByProvider = (): Readonly<Record<string, ProviderUsage>> => {
      const now = new Date()
      const rows: Record<string, ProviderUsage> = {}
      for (const provider of providers) {
        if (provider.descriptor.fetchUsageDays !== undefined) {
          rows[provider.provider] = { source: "upstream", days: usageDays }
          continue
        }
        const days = usageDaysFromPoints(controller.usageSeries({
          provider: provider.provider,
          from: usageWindowStart(now),
          to: now.toISOString().slice(0, 10),
          bucket: "day",
        }).points)
        rows[provider.provider] = { source: "ledger", days }
      }
      for (const route of agentRoutes) {
        rows[route.provider] = {
          source: "ledger",
          days: usageDaysFromPoints(controller.usageSeries({
            provider: route.provider,
            from: usageWindowStart(now),
            to: now.toISOString().slice(0, 10),
            bucket: "day",
          }).points),
        }
      }
      return rows
    }
    // Recompute served/selectable from the persisted overlays after a sync.
    for (const provider of providers) writer.applyServing(provider.provider)
    for (const route of agentRoutes) writer.applyServing(route.provider)
    read = controller
    write = writer
    for (const route of agentRoutes) syncAgentServing(route.provider)
    refresh = refreshBalances
    refreshCatalog = async (provider: string): Promise<void> => {
      const synced = await syncProvider(provider)
      if (!synced.ok) throw new Error(`catalog sync failed for "${provider}": ${synced.error ?? "unknown error"}`)
      for (const managed of providers) {
        if (managed.provider !== provider) continue
        for (const book of managed.books.values()) accounting.upsertBook(book)
      }
      write?.applyServing(provider)
      if (agentProviders.has(provider)) {
        syncAgentServing(provider)
        ;(ctx as unknown as { emit(event: string): void }).emit("llm/adapters-updated")
        // A manual sync must also restate the agent price books; otherwise a
        // multiplier the vendor changed stays stale until the next restart.
        await writeAgentBooks(provider, requestSignal())
        await refreshAgentBalances()
      }
      const route = PROVIDER_ROUTES.get(provider)
      const settings = ctx.get("settings") as SettingsLike | undefined
      if (settings === undefined || route === undefined) return
      const enabled = enabledModelsOf(controller, provider)
      await serializeSettings(() => writeOfficialModels(ctx, settings, provider, enabled, route, routeMayBeRemoved(controller, provider)))
    }
    // The persisted local state is authoritative; project it into the official
    // provider settings so the chat selector lists the same models.
    const settings = ctx.get("settings") as SettingsLike | undefined
    if (settings !== undefined && !lifecycle.signal.aborted) {
      for (const provider of providers) {
        try {
          const enabled = enabledModelsOf(controller, provider.provider)
          await serializeSettings(() => writeOfficialModels(ctx, settings, provider.provider, enabled, provider.route, routeMayBeRemoved(controller, provider.provider)))
        } catch {
          // A selector that cannot be updated keeps its previous configuration.
        }
      }
    }
    // The client may have loaded its model catalog before the async agent
    // routes registered; announce the completed startup projection once.
    if (!lifecycle.signal.aborted) {
      ;(ctx as unknown as { emit(event: string): void }).emit("llm/adapters-updated")
    }
  })()
  // Startup failures are observed by the Remote methods that await `ready`;
  // this handler keeps an early rejection from becoming an unhandled one.
  void ready.catch(() => undefined)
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
      if (read !== undefined && agentProviders.has(provider)) {
        syncAgentServing(provider)
        ;(ctx as unknown as { emit(event: string): void }).emit("llm/adapters-updated")
        return
      }
      const settings = ctx.get("settings") as SettingsLike | undefined
      const route = PROVIDER_ROUTES.get(provider)
      if (settings === undefined || read === undefined || route === undefined) return
      const controller = read
      const enabled = enabledModelsOf(controller, provider)
      await serializeSettings(() => writeOfficialModels(ctx, settings, provider, enabled, route, routeMayBeRemoved(controller, provider)))
    },
    (provider: string) => refreshCatalog(provider),
    () => usageHistory,
    () => usageByProvider(),
    (sessionId: string) => {
      const meter = ctx.get("tokenMeter") as TokenMeterLike | undefined
      if (meter === undefined) return undefined
      return tokenPressureOf(meter, ctx.get("agents") as TokenMeterAgents | undefined, sessionId)
    },
  )
  ctx.effect(() => {
    const timer = setInterval(() => { void sampleUsage().catch(() => undefined) }, 15 * 60_000)
    return () => {
      clearInterval(timer)
      lifecycle.abort()
    }
  }, "llm-controller: usage sampling")
}
