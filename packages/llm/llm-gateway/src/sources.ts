/**
 * Catalog sources: live standard listings (OpenCode Go, Command Code, Z.ai,
 * DeepSeek, MiniMax, OpenRouter; Z.ai, MiniMax, and DeepSeek fall back to
 * built-in static entries when live observation fails) and private agent
 * upstreams (Qoder, Trae, WorkBuddy) via `AgentUpstream.listModels` backed by
 * `AgentCatalogCache`.
 *
 * @module @matter/llm-gateway/sources
 */

import { createHash } from "node:crypto"
import type { AgentCatalogCache, AgentModel, AgentUpstream } from "@matter/llm-agent"
import { AgentCatalogCache as AgentCatalogCacheClass } from "@matter/llm-agent"
import {
  withFactsHash,
  type CatalogCost,
  type CatalogModel,
  type CatalogModelOffer,
  type CatalogOfferWindow,
  type CatalogPriceTier,
  type CatalogProviderFacts,
  type CatalogReasoning,
  type CatalogSnapshot,
  type CatalogSource,
  type CatalogSourceResult,
  type ModelModality,
} from "@matter/llm-catalog-kit"
import { anthropicModelsUrl } from "./anthropic.ts"
import { DEFAULT_EFFORTS, defaultApiFor, staticModelsFor } from "./models.ts"
import type { GatewayConfig, GatewayProviderId, PrivateProviderId, ProviderConfig } from "./config.ts"
import { PROVIDER_LABELS, PRIVATE_PROVIDER_IDS, isGatewayProviderId } from "./config.ts"
import type { CredentialResolver } from "./credentials.ts"
import { safeMessage, type Logger } from "./logs.ts"

/** Options for building gateway catalog sources. */
export interface CatalogSourceOptions {
  readonly config: GatewayConfig
  readonly credentials: CredentialResolver
  readonly fetchImpl: typeof fetch
  readonly timeoutMs: number
  readonly upstreams: ReadonlyMap<PrivateProviderId, AgentUpstream>
  readonly now: () => Date
  readonly logger?: Logger
}

/** Built sources plus cache invalidation. */
export interface GatewayCatalogSources {
  readonly sources: readonly CatalogSource[]
  invalidateAgent(provider?: PrivateProviderId): void
  /** Error from the last live observation that fell back to static seeds; cleared on live success. */
  fallbackErrorOf(provider: GatewayProviderId): string | undefined
}

function signalFor(signal: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs)
  if (signal === undefined) return timeout
  return typeof AbortSignal.any === "function" ? AbortSignal.any([signal, timeout]) : timeout
}

function facts(provider: GatewayProviderId, config: ProviderConfig): CatalogProviderFacts {
  return {
    provider,
    displayName: PROVIDER_LABELS[provider],
    ...(config.baseURL === undefined ? {} : { baseUrl: config.baseURL }),
    ...(config.apiKeyEnv === undefined ? {} : { authEnv: config.apiKeyEnv }),
  }
}

function hashModels(models: readonly CatalogModel[]): string {
  return createHash("sha256").update(models.map((model) => model.factsHash).sort().join(":")).digest("hex")
}

function stringOf(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined
}

function numberOf(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined
}

function decimalOf(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined
}

function modalitiesOf(value: unknown): readonly ModelModality[] | undefined {
  if (!Array.isArray(value)) return undefined
  const found = new Set<ModelModality>()
  for (const item of value) {
    if (typeof item !== "string") continue
    const normalized = item.trim().toLowerCase()
    if (normalized === "text") found.add("text")
    else if (normalized === "image" || normalized.startsWith("image/")) found.add("image")
    else if (normalized === "audio" || normalized.startsWith("audio/")) found.add("audio")
    else if (normalized === "video" || normalized.startsWith("video/")) found.add("video")
    else if (normalized === "file" || normalized === "application/pdf" || normalized.startsWith("application/")) found.add("file")
  }
  const order: readonly ModelModality[] = ["text", "image", "audio", "video", "file"]
  const known = order.filter(item => found.has(item))
  return known.length === 0 ? undefined : known
}

function recordValue(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

const DAY_NAMES = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const

function clockMinutes(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1440) return Math.trunc(value)
  if (typeof value !== "string") return undefined
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim())
  if (match === null) return undefined
  const hours = Number(match[1])
  const minutes = Number(match[2])
  if (!Number.isFinite(hours) || !Number.isFinite(minutes) || hours > 24 || minutes > 59) return undefined
  return hours * 60 + minutes
}

function clockLabel(minute: number): string {
  return `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`
}

function peakDaysOf(value: unknown): readonly number[] | undefined {
  const daysRecord = recordValue(value)
  const list = Array.isArray(daysRecord?.in) ? daysRecord.in : undefined
  if (list === undefined) return undefined
  const days = list.flatMap((item) => {
    const name = typeof item === "string" ? item.trim().toLowerCase().slice(0, 3) : ""
    const index = DAY_NAMES.indexOf(name as (typeof DAY_NAMES)[number])
    return index === -1 ? [] : [index + 1]
  })
  return days.length === 0 ? undefined : [...new Set(days)].sort((a, b) => a - b)
}

function peakDaysLabel(days: readonly number[] | undefined): string {
  if (days === undefined) return "每天"
  if (days.length === 7) return "每天"
  if (days.length === 5 && days.every((day) => day >= 1 && day <= 5)) return "工作日"
  return days.map(day => DAY_NAMES[day - 1] ?? String(day)).join(",")
}

function openCodePeakWindows(value: unknown): readonly CatalogOfferWindow[] | undefined {
  if (!Array.isArray(value)) return undefined
  const out: CatalogOfferWindow[] = []
  for (const raw of value) {
    const entry = recordValue(raw)
    if (entry === undefined) continue
    const multiplier = decimalOf(entry.factor)
    if (multiplier === undefined || multiplier <= 1) continue
    const when = recordValue(entry.when)
    const days = peakDaysOf(when?.utc_days)
    const branches = Array.isArray(when?.any) ? when.any : [entry.when]
    let added = 0
    for (const branch of branches) {
      const branchRecord = recordValue(branch)
      const parts = Array.isArray(branchRecord?.all) ? branchRecord.all : [branch]
      let startMinutes: number | undefined
      let endMinutes: number | undefined
      for (const part of parts) {
        const hours = recordValue(recordValue(part)?.utc_hours)
        if (hours === undefined) continue
        const gte = clockMinutes(hours.gte)
        const lt = clockMinutes(hours.lt)
        if (gte !== undefined) startMinutes = gte
        if (lt !== undefined) endMinutes = lt
      }
      if (startMinutes === undefined || endMinutes === undefined || startMinutes >= endMinutes) continue
      out.push({
        id: `peak-${String(out.length + 1)}`,
        label: `${peakDaysLabel(days)} ${clockLabel(startMinutes)}–${clockLabel(endMinutes)} UTC`,
        multiplier,
        timezone: "UTC",
        ...(days === undefined ? {} : { daysOfWeek: days }),
        startMinute: startMinutes,
        endMinute: endMinutes,
      })
      added += 1
    }
    if (added === 0) {
      out.push({ id: `peak-${String(out.length + 1)}`, label: `高峰 ×${String(multiplier)}`, multiplier })
    }
  }
  return out.length === 0 ? undefined : out
}

function openCodeOfferOf(entry: Record<string, unknown>): CatalogModelOffer | undefined {
  const go = recordValue(entry.go)
  const monthly = recordValue(go?.monthly_usage)
  const planLimits: Record<string, number> = {}
  for (const [plan, raw] of Object.entries(monthly ?? {})) {
    const amount = decimalOf(raw)
    if (amount !== undefined && amount > 0) planLimits[plan] = amount
  }
  const cost = recordValue(entry.cost)?.text
  const textCost = recordValue(cost)
  const inputPrice = decimalOf(recordValue(textCost?.input)?.price)
  const outputPrice = decimalOf(recordValue(textCost?.output)?.price)
  const peakWindows = openCodePeakWindows(recordValue(entry.cost)?.multipliers)
  const featured = typeof go?.featured === "boolean" ? go.featured : undefined
  const beta = entry.status === "beta" ? true : undefined
  const free = inputPrice === 0 && outputPrice === 0 ? true : undefined
  if (Object.keys(planLimits).length === 0 && featured === undefined && beta === undefined && free === undefined && peakWindows === undefined) {
    return undefined
  }
  return {
    ...(featured === undefined ? {} : { featured }),
    ...(beta === undefined ? {} : { beta }),
    ...(free === undefined ? {} : { free }),
    ...(Object.keys(planLimits).length === 0 ? {} : { planLimits, planUnit: "allowance_usd" as const }),
    ...(peakWindows === undefined ? {} : { peakWindows }),
  }
}

function openRouterOfferOf(entry: Record<string, unknown>, id: string): CatalogModelOffer | undefined {
  const pricing = recordValue(entry.pricing)
  const prompt = decimalOf(pricing?.prompt)
  const completion = decimalOf(pricing?.completion)
  const free = id.endsWith(":free") || (prompt === 0 && completion === 0) ? true : undefined
  const expiresAt = stringOf(entry.expiration_date)
  const priceTiers: CatalogPriceTier[] = []
  if (Array.isArray(pricing?.overrides)) {
    for (const raw of pricing.overrides) {
      const tier = recordValue(raw)
      if (tier === undefined) continue
      const minTokens = typeof tier.min_prompt_tokens === "number" && Number.isFinite(tier.min_prompt_tokens)
        ? tier.min_prompt_tokens
        : undefined
      const input = perMillionUsdOf(tier.prompt)
      const output = perMillionUsdOf(tier.completion)
      if (minTokens === undefined || input === undefined || output === undefined) continue
      const cacheRead = perMillionUsdOf(tier.input_cache_read)
      priceTiers.push({
        label: `输入 > ${String(Math.round(minTokens / 1000))}K tokens`,
        input,
        output,
        ...(cacheRead === undefined ? {} : { cacheRead }),
      })
    }
  }
  if (free === undefined && expiresAt === undefined && priceTiers.length === 0) return undefined
  return {
    ...(free === undefined ? {} : { free }),
    ...(expiresAt === undefined ? {} : { expiresAt }),
    ...(priceTiers.length === 0 ? {} : { priceTiers }),
  }
}

const VERCEL_TOKEN_PASS_COVERAGE: Readonly<Record<string, number>> = {
  "moonshotai/kimi-k3": 25,
  "moonshotai/kimi-k3.1-pro": 25,
  "zai/glm-5.3": 100,
  "zai/glm-5.3-flash": 25,
  "zai/glm-5.4": 75,
  "deepseek/deepseek-v4.1-flash": 50,
  "deepseek/deepseek-v4.1-flash-1017": 50,
  "deepseek/deepseek-v4.1-flash-1214": 50,
  "amazon/ergo-1.0": 25,
}

function vercelOfferOf(id: string): CatalogModelOffer | undefined {
  const coverage = VERCEL_TOKEN_PASS_COVERAGE[id]
  if (coverage === undefined) return undefined
  return {
    tokenPass: true,
    planLimits: { "token-pass": coverage, "token-pass-plus": coverage * 2 },
    planUnit: "list_price_usd",
    listPriceMultiplier: Number((100 / coverage).toFixed(2)),
  }
}

function openCodeReasoningOf(value: unknown): CatalogReasoning | undefined {
  if (value === null || typeof value !== "object") return undefined
  const reasoning = value as Record<string, unknown>
  if (reasoning.supported === false) return undefined
  return reasoningFromLevels(reasoning.effort)
}

const THINKING_LEVELS = ["none", "off", "minimal", "low", "medium", "high", "xhigh", "max"] as const
const THINKING_LABELS: Readonly<Record<string, string>> = {
  none: "None",
  off: "Off",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra high",
  max: "Max",
}

function reasoningFromLevels(value: unknown): CatalogReasoning | undefined {
  if (!Array.isArray(value)) return undefined
  const efforts = value.flatMap((item) => {
    if (typeof item !== "string" || !(THINKING_LEVELS as readonly string[]).includes(item)) return []
    return [{ id: item, name: THINKING_LABELS[item] ?? item, wire: item === "off" ? null : item }]
  })
  return efforts.length === 0 ? undefined : { supported: efforts.some((effort) => effort.wire !== null), efforts }
}

function opencodeCostOf(value: unknown): CatalogCost | undefined {
  if (value === null || typeof value !== "object") return undefined
  const text = (value as { text?: unknown }).text
  if (text === null || typeof text !== "object") return undefined
  const input = (text as { input?: unknown }).input
  const output = (text as { output?: unknown }).output
  const inputPrice = input !== null && typeof input === "object" ? decimalOf((input as { price?: unknown }).price) : undefined
  const outputPrice = output !== null && typeof output === "object" ? decimalOf((output as { price?: unknown }).price) : undefined
  if (inputPrice === undefined || outputPrice === undefined) return undefined
  const cache = input !== null && typeof input === "object" ? (input as { cache?: unknown }).cache : undefined
  const cacheRead = cache !== null && typeof cache === "object" ? decimalOf((cache as { read?: unknown }).read) : undefined
  return {
    input: inputPrice,
    output: outputPrice,
    ...(cacheRead === undefined ? {} : { cacheRead }),
    currency: "USD",
  }
}

function parseOpenCodeModels(body: unknown): CatalogModel[] {
  const data = (body as { data?: unknown } | null)?.data
  if (!Array.isArray(data)) throw new Error("OpenCode Go model listing has no data array")
  const models: CatalogModel[] = []
  for (const raw of data) {
    if (raw === null || typeof raw !== "object") continue
    const entry = raw as Record<string, unknown>
    if (entry.type !== "chat") continue
    const id = stringOf(entry.id)
    if (id === undefined) continue
    const name = stringOf(entry.name) ?? stringOf(entry.display_name) ?? id
    const limit = entry.limit !== null && typeof entry.limit === "object" ? entry.limit as Record<string, unknown> : {}
    const contextWindow = numberOf(limit.context) ?? numberOf(entry.context_window)
    const maxTokens = numberOf(limit.output) ?? numberOf(entry.max_output_tokens)
    const modalities = entry.modalities !== null && typeof entry.modalities === "object" ? entry.modalities as Record<string, unknown> : {}
    const input = modalitiesOf(modalities.input ?? entry.input)
    const output = modalitiesOf(modalities.output ?? entry.output)
    const capabilities = entry.capabilities !== null && typeof entry.capabilities === "object" ? entry.capabilities as Record<string, unknown> : {}
    const reasoning = openCodeReasoningOf(capabilities.reasoning)
    const tools = capabilities.tools !== null && typeof capabilities.tools === "object" ? capabilities.tools as Record<string, unknown> : undefined
    const toolCall = tools !== undefined && typeof tools.supported === "boolean" ? tools.supported : undefined
    const family = stringOf(entry.family)
    const releaseDate = stringOf(entry.release_date)
    const cost = opencodeCostOf(entry.cost)
    const description = stringOf(entry.description)
    const offer = openCodeOfferOf(entry)
    models.push(withFactsHash({
      provider: "opencode-go",
      id,
      name,
      displayName: name,
      type: "chat",
      api: "openai-completions",
      baseUrl: "https://opencode.ai/inference/go/openai/v1",
      source: "live",
      ...(description === undefined ? {} : { description }),
      ...(family === undefined ? {} : { family }),
      ...(releaseDate === undefined ? {} : { releaseDate }),
      ...(contextWindow === undefined ? {} : { contextWindow }),
      ...(maxTokens === undefined ? {} : { maxTokens }),
      ...(input === undefined ? {} : { inputModalities: input }),
      ...(output === undefined ? {} : { outputModalities: output }),
      ...(reasoning === undefined ? {} : { reasoning }),
      ...(toolCall === undefined ? {} : { toolCall }),
      ...(cost === undefined ? {} : { cost }),
      ...(offer === undefined ? {} : { offer }),
    }))
  }
  if (models.length === 0) throw new Error("OpenCode Go model listing has no chat models")
  return models.sort((left, right) => left.id.localeCompare(right.id))
}

interface CommandCodeClientEntry {
  readonly context_length?: unknown
  readonly inputModalities?: unknown
  readonly maxOutputTokens?: unknown
  readonly reasoningEfforts?: unknown
  readonly pricing?: { readonly inputCost?: unknown; readonly outputCost?: unknown; readonly cacheReadCost?: unknown }
  readonly display?: { readonly description?: unknown }
}

function commandCodeClientIndex(body: unknown): Map<string, CommandCodeClientEntry> {
  const index = new Map<string, CommandCodeClientEntry>()
  const data = (body as { data?: unknown } | null)?.data
  if (!Array.isArray(data)) return index
  for (const raw of data) {
    if (raw === null || typeof raw !== "object") continue
    const entry = raw as Record<string, unknown>
    const id = stringOf(entry.id)
    if (id === undefined) continue
    index.set(id, entry as CommandCodeClientEntry)
    if (Array.isArray(entry.aliases)) {
      for (const alias of entry.aliases) {
        const name = stringOf(alias)
        if (name !== undefined) index.set(name, entry as CommandCodeClientEntry)
      }
    }
  }
  return index
}

function commandCodeOfferOf(rich: CommandCodeClientEntry | undefined): CatalogModelOffer | undefined {
  if (rich === undefined) return undefined
  const record = rich as Record<string, unknown>
  const display = recordValue(record.display)
  const badge = stringOf(display?.badge)
  const notice = stringOf(display?.notice)
  const minimumPlan = stringOf(record.minimumPlan)
  const free = badge === "free" ? true : undefined
  const zdr = typeof record.zdr === "boolean" ? record.zdr : undefined
  if (free === undefined && notice === undefined && minimumPlan === undefined && zdr === undefined) return undefined
  return {
    ...(free === undefined ? {} : { free }),
    ...(notice === undefined ? {} : { notice }),
    ...(minimumPlan === undefined ? {} : { minimumPlan }),
    ...(zdr === undefined ? {} : { zdr }),
  }
}

function parseCommandCodeModels(body: unknown, client?: unknown): CatalogModel[] {
  const data = (body as { data?: unknown } | null)?.data
  if (!Array.isArray(data)) throw new Error("Command Code model listing has no data array")
  const index = commandCodeClientIndex(client)
  const models: CatalogModel[] = []
  for (const raw of data) {
    if (raw === null || typeof raw !== "object") continue
    const entry = raw as Record<string, unknown>
    const id = stringOf(entry.id)
    const endpoints = Array.isArray(entry.supported_endpoints) ? entry.supported_endpoints : []
    if (id === undefined || !endpoints.includes("/chat/completions")) continue
    const rich = index.get(id)
    const name = stringOf(entry.name) ?? id
    const contextWindow = numberOf(entry.context_length) ?? numberOf(rich?.context_length)
    const maxTokens = numberOf(rich?.maxOutputTokens)
    const input = modalitiesOf(rich?.inputModalities)
    const reasoning = reasoningFromLevels(rich?.reasoningEfforts)
    const pricing = rich?.pricing as (NonNullable<CommandCodeClientEntry["pricing"]> & { readonly cacheWriteCost?: unknown }) | undefined
    const inputPrice = pricing === undefined ? undefined : decimalOf(pricing.inputCost)
    const outputPrice = pricing === undefined ? undefined : decimalOf(pricing.outputCost)
    const cacheRead = pricing === undefined ? undefined : decimalOf(pricing.cacheReadCost)
    const cacheWrite = pricing === undefined ? undefined : decimalOf(pricing.cacheWriteCost)
    const cost: CatalogCost | undefined = inputPrice !== undefined && outputPrice !== undefined
      ? {
          input: inputPrice,
          output: outputPrice,
          ...(cacheRead === undefined ? {} : { cacheRead }),
          ...(cacheWrite === undefined ? {} : { cacheWrite }),
          currency: "USD",
        }
      : undefined
    const offer = commandCodeOfferOf(rich)
    const description = stringOf(rich?.display?.description)
    models.push(withFactsHash({
      provider: "commandcode",
      id,
      name,
      displayName: name,
      type: "chat",
      api: "openai-completions",
      baseUrl: "https://api.commandcode.ai/provider/v1",
      source: "live",
      ...(description === undefined ? {} : { description }),
      ...(contextWindow === undefined ? {} : { contextWindow }),
      ...(maxTokens === undefined ? {} : { maxTokens }),
      ...(input === undefined ? {} : { inputModalities: input }),
      ...(reasoning === undefined ? {} : { reasoning }),
      ...(cost === undefined ? {} : { cost }),
      ...(offer === undefined ? {} : { offer }),
    }))
  }
  if (models.length === 0) throw new Error("Command Code model listing has no chat-completions models")
  return models.sort((left, right) => left.id.localeCompare(right.id))
}

function reasoningFromEffort(value: unknown): CatalogReasoning | undefined {
  if (value === null || typeof value !== "object") return undefined
  const effort = value as Record<string, unknown>
  const reasoning = reasoningFromLevels(effort.supported_levels)
  if (reasoning === undefined) return undefined
  const defaultEffort = stringOf(effort.default_level)
  return defaultEffort !== undefined && reasoning.efforts.some((item) => item.id === defaultEffort)
    ? { ...reasoning, defaultEffort }
    : reasoning
}

function staticSeedIndex(provider: GatewayProviderId, providerConfig: ProviderConfig): ReadonlyMap<string, CatalogModel> {
  return new Map(staticModelsFor(provider, providerConfig).map((model) => [model.id, model]))
}

interface LiveModelInput {
  readonly id: string
  readonly name?: string
  readonly displayName?: string
  readonly contextWindow?: number
  readonly maxTokens?: number
  readonly input?: readonly ModelModality[]
  readonly reasoning?: CatalogReasoning
  readonly cost?: CatalogCost
  readonly offer?: CatalogModelOffer
}

/** Live facts win; fields absent from the listing fall back to the built-in seed. */
function liveModelOf(
  provider: GatewayProviderId,
  providerConfig: ProviderConfig,
  input: LiveModelInput,
  seed: CatalogModel | undefined,
): CatalogModel {
  const name = input.name ?? seed?.name ?? input.id
  const displayName = input.displayName ?? seed?.displayName ?? name
  const contextWindow = input.contextWindow ?? seed?.contextWindow
  const maxTokens = input.maxTokens ?? seed?.maxTokens
  const inputModalities = input.input ?? seed?.inputModalities
  const reasoning = input.reasoning ?? seed?.reasoning
  const cost = input.cost ?? seed?.cost
  const offer = input.offer ?? seed?.offer
  const api = defaultApiFor(provider)
  return withFactsHash({
    provider,
    id: input.id,
    name,
    displayName,
    type: "chat",
    ...(api === undefined ? {} : { api }),
    ...(providerConfig.baseURL === undefined ? {} : { baseUrl: providerConfig.baseURL }),
    source: "live",
    ...(contextWindow === undefined ? {} : { contextWindow }),
    ...(maxTokens === undefined ? {} : { maxTokens }),
    ...(inputModalities === undefined ? {} : { inputModalities }),
    ...(reasoning === undefined ? {} : { reasoning }),
    ...(cost === undefined ? {} : { cost }),
    ...(offer === undefined ? {} : { offer }),
  })
}

function parseDeepSeekModels(body: unknown, providerConfig: ProviderConfig): CatalogModel[] {
  const data = (body as { data?: unknown } | null)?.data
  if (!Array.isArray(data)) throw new Error("DeepSeek model listing has no data array")
  const seeds = staticSeedIndex("deepseek", providerConfig)
  const models: CatalogModel[] = []
  for (const raw of data) {
    if (raw === null || typeof raw !== "object") continue
    const entry = raw as Record<string, unknown>
    const id = stringOf(entry.id)
    if (id === undefined) continue
    const name = stringOf(entry.name) ?? stringOf(entry.display_name)
    const contextWindow = numberOf(entry.context_window) ?? numberOf(entry.contextWindow)
    const maxTokens = numberOf(entry.max_output_tokens) ?? numberOf(entry.maxTokens)
    const input = modalitiesOf(entry.input_modalities) ?? modalitiesOf(entry.input)
    const reasoning = reasoningFromEffort(entry.effort)
    models.push(liveModelOf("deepseek", providerConfig, {
      id,
      ...(name === undefined ? {} : { name, displayName: name }),
      ...(contextWindow === undefined ? {} : { contextWindow }),
      ...(maxTokens === undefined ? {} : { maxTokens }),
      ...(input === undefined ? {} : { input }),
      ...(reasoning === undefined ? {} : { reasoning }),
    }, seeds.get(id)))
  }
  if (models.length === 0) throw new Error("DeepSeek model listing has no models")
  return models.sort((left, right) => left.id.localeCompare(right.id))
}

function parseZaiModels(body: unknown, providerConfig: ProviderConfig): CatalogModel[] {
  const data = (body as { data?: unknown } | null)?.data
  if (!Array.isArray(data)) throw new Error("Z.ai model listing has no data array")
  const seeds = staticSeedIndex("zai", providerConfig)
  const models: CatalogModel[] = []
  for (const raw of data) {
    if (raw === null || typeof raw !== "object") continue
    const entry = raw as Record<string, unknown>
    const id = stringOf(entry.id)
    if (id === undefined) continue
    const name = stringOf(entry.name) ?? stringOf(entry.display_name)
    models.push(liveModelOf("zai", providerConfig, {
      id,
      ...(name === undefined ? {} : { name, displayName: name }),
    }, seeds.get(id)))
  }
  if (models.length === 0) throw new Error("Z.ai model listing has no models")
  return models.sort((left, right) => left.id.localeCompare(right.id))
}

function parseMinimaxModels(body: unknown, providerConfig: ProviderConfig): CatalogModel[] {
  const data = (body as { data?: unknown } | null)?.data
  if (!Array.isArray(data)) throw new Error("MiniMax model listing has no data array")
  const seeds = staticSeedIndex("minimax", providerConfig)
  const models: CatalogModel[] = []
  for (const raw of data) {
    if (raw === null || typeof raw !== "object") continue
    const entry = raw as Record<string, unknown>
    const id = stringOf(entry.id)
    if (id === undefined) continue
    const name = stringOf(entry.display_name) ?? stringOf(entry.name)
    models.push(liveModelOf("minimax", providerConfig, {
      id,
      ...(name === undefined ? {} : { name, displayName: name }),
    }, seeds.get(id)))
  }
  if (models.length === 0) throw new Error("MiniMax model listing has no models")
  return models.sort((left, right) => left.id.localeCompare(right.id))
}

function perMillionUsdOf(value: unknown): number | undefined {
  const tokenPrice = typeof value === "number"
    ? (Number.isFinite(value) && value >= 0 ? value : undefined)
    : typeof value === "string" && value.trim() !== ""
      ? (() => {
          const parsed = Number(value)
          return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined
        })()
      : undefined
  if (tokenPrice === undefined) return undefined
  return Number((tokenPrice * 1_000_000).toPrecision(12))
}

function openRouterCostOf(value: unknown): CatalogCost | undefined {
  if (value === null || typeof value !== "object") return undefined
  const pricing = value as Record<string, unknown>
  const input = perMillionUsdOf(pricing.prompt)
  const output = perMillionUsdOf(pricing.completion)
  if (input === undefined || output === undefined) return undefined
  return { input, output, currency: "USD" }
}

function openRouterReasoningOf(entry: Record<string, unknown>): CatalogReasoning | undefined {
  const parameters = Array.isArray(entry.supported_parameters) ? entry.supported_parameters : []
  if (!parameters.some((parameter) => parameter === "reasoning" || parameter === "include_reasoning")) return undefined
  return {
    supported: true,
    efforts: DEFAULT_EFFORTS.map((id) => ({ id, name: id, wire: id })),
  }
}

/**
 * Parse an OpenRouter `/models` listing. Model ids keep their upstream
 * `vendor/model` form; pricing is per-token USD converted to per-million-token
 * USD, and missing or unusable fields stay omitted.
 * @param body - parsed `/models` response.
 * @param providerConfig - OpenRouter provider configuration.
 */
export function parseOpenRouterModels(body: unknown, providerConfig: ProviderConfig): CatalogModel[] {
  const data = (body as { data?: unknown } | null)?.data
  if (!Array.isArray(data)) throw new Error("OpenRouter model listing has no data array")
  const models: CatalogModel[] = []
  for (const raw of data) {
    if (raw === null || typeof raw !== "object") continue
    const entry = raw as Record<string, unknown>
    const id = stringOf(entry.id)
    if (id === undefined) continue
    const name = stringOf(entry.name) ?? id
    const topProvider = entry.top_provider !== null && typeof entry.top_provider === "object"
      ? entry.top_provider as Record<string, unknown>
      : undefined
    const architecture = entry.architecture !== null && typeof entry.architecture === "object"
      ? entry.architecture as Record<string, unknown>
      : undefined
    const contextWindow = numberOf(entry.context_length)
    const maxTokens = numberOf(topProvider?.max_completion_tokens)
    const input = modalitiesOf(architecture?.input_modalities) ?? (["text"] as const)
    const reasoning = openRouterReasoningOf(entry)
    const cost = openRouterCostOf(entry.pricing)
    const offer = openRouterOfferOf(entry, id)
    models.push(liveModelOf("openrouter", providerConfig, {
      id,
      name,
      displayName: name,
      ...(contextWindow === undefined ? {} : { contextWindow }),
      ...(maxTokens === undefined ? {} : { maxTokens }),
      input,
      ...(reasoning === undefined ? {} : { reasoning }),
      ...(cost === undefined ? {} : { cost }),
      ...(offer === undefined ? {} : { offer }),
    }, undefined))
  }
  if (models.length === 0) throw new Error("OpenRouter model listing has no models")
  return models.sort((left, right) => left.id.localeCompare(right.id))
}

function agentModelToCatalog(provider: PrivateProviderId, model: AgentModel, upstream: AgentUpstream): CatalogModel {
  const effortMapping = model.reasoning ?? upstream.efforts
  const efforts = effortMapping.efforts.map((effort) => ({ id: effort.id, name: effort.name, wire: effort.wire }))
  const reasoning: CatalogReasoning | undefined = efforts.length === 0
    ? undefined
    : {
        supported: efforts.some((effort) => effort.wire !== null),
        efforts,
        ...(effortMapping.defaultEffort === undefined ? {} : { defaultEffort: effortMapping.defaultEffort }),
      }
  const input = model.inputModalities ?? (model.images === true ? (["text", "image"] as const) : undefined)
  return withFactsHash({
    provider,
    id: model.id,
    name: model.name,
    displayName: model.name,
    type: "chat",
    source: "registry",
    ...(model.description === undefined ? {} : { description: model.description }),
    ...(model.contextWindow === undefined ? {} : { contextWindow: model.contextWindow }),
    ...(model.maxTokens === undefined ? {} : { maxTokens: model.maxTokens }),
    ...(input === undefined ? {} : { inputModalities: input }),
    ...(model.toolCall === undefined ? {} : { toolCall: model.toolCall }),
    ...(reasoning === undefined ? {} : { reasoning }),
    ...(model.cost === undefined
      ? {}
      : {
          cost: {
            input: model.cost.input,
            output: model.cost.output,
            ...(model.cost.cacheRead === undefined ? {} : { cacheRead: model.cost.cacheRead }),
            currency: model.cost.currency,
          },
        }),
  })
}

/**
 * Build all gateway catalog sources.
 * @param options - config, credentials, fetch, and injected upstreams.
 */
const AMR_REASONING_WIRES: Readonly<Record<string, string>> = {
  off: "none", minimal: "minimal", low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max",
}

/** Parse an OpenAI-style listing for AMR, Gemini, and Vercel live catalogs. */
function parseOpenAiModels(provider: "amr" | "gemini" | "vercel", body: unknown, providerConfig: ProviderConfig): CatalogModel[] {
  const data = (body as { data?: unknown } | null)?.data
  if (!Array.isArray(data)) throw new Error(`${provider} model listing has no data array`)
  const seeds = staticSeedIndex(provider, providerConfig)
  const models: CatalogModel[] = []
  for (const raw of data) {
    if (raw === null || typeof raw !== "object") continue
    const entry = raw as Record<string, unknown>
    let id = stringOf(entry.id)
    if (id === undefined) continue
    if (provider === "amr" && typeof entry.kind === "string" && entry.kind !== "chat") continue
    if (provider === "gemini" && id.startsWith("models/")) id = id.slice("models/".length)
    const name = stringOf(entry.display_name) ?? stringOf(entry.name)
    const architecture = entry.architecture !== null && typeof entry.architecture === "object" && !Array.isArray(entry.architecture)
      ? entry.architecture as Record<string, unknown>
      : undefined
    const contextWindow = numberOf(entry.context_length) ?? numberOf(entry.context_window) ?? numberOf(entry.contextWindow) ?? numberOf(entry.inputTokenLimit)
    const maxTokens = numberOf(entry.max_completion_tokens) ?? numberOf(entry.max_output_tokens) ?? numberOf(entry.maxTokens) ?? numberOf(entry.outputTokenLimit)
    const input = modalitiesOf(architecture?.input_modalities) ?? modalitiesOf(entry.input_modalities) ?? modalitiesOf(entry.input)
    let reasoning: CatalogReasoning | undefined
    if (provider === "amr" && entry.supports_reasoning === true) {
      const efforts = Object.entries(AMR_REASONING_WIRES).map(([effortId, wire]) => ({ id: effortId, name: THINKING_LABELS[effortId] ?? effortId, wire }))
      const metadata = entry.metadata !== null && typeof entry.metadata === "object" && !Array.isArray(entry.metadata)
        ? entry.metadata as Record<string, unknown>
        : undefined
      const defaultEffort = stringOf(metadata?.reasoning_effort)
      reasoning = {
        supported: true,
        efforts,
        ...(defaultEffort !== undefined && efforts.some(effort => effort.id === defaultEffort) ? { defaultEffort } : {}),
      }
    }
    const offer = provider === "vercel" ? vercelOfferOf(id) : undefined
    models.push(liveModelOf(provider, providerConfig, {
      id,
      ...(name === undefined ? {} : { name, displayName: name }),
      ...(contextWindow === undefined ? {} : { contextWindow }),
      ...(maxTokens === undefined ? {} : { maxTokens }),
      ...(input === undefined ? {} : { input }),
      ...(reasoning === undefined ? {} : { reasoning }),
      ...(offer === undefined ? {} : { offer }),
    }, seeds.get(id)))
  }
  if (models.length === 0) throw new Error(`${provider} model listing has no models`)
  return models.sort((left, right) => left.id.localeCompare(right.id))
}

export function createGatewayCatalogSources(options: CatalogSourceOptions): GatewayCatalogSources {
  const { config, credentials, fetchImpl, timeoutMs, upstreams, now } = options
  const liveProviders = ["opencode-go", "commandcode", "zai", "minimax", "deepseek", "openrouter", "vercel", "amr", "gemini"] as const
  const fallbackProviders = ["zai", "minimax", "deepseek"] as const
  const caches = new Map<PrivateProviderId, AgentCatalogCache>()
  const fallbackErrors = new Map<GatewayProviderId, string>()

  const snapshotOf = (
    provider: GatewayProviderId,
    source: "live" | "manual",
    models: readonly CatalogModel[],
  ): CatalogSnapshot => ({
    provider,
    source,
    version: hashModels(models),
    observedAt: now().toISOString(),
    providerFacts: facts(provider, config.providers[provider]),
    models,
  })

  const staticSnapshot = (provider: GatewayProviderId): CatalogSnapshot => (
    snapshotOf(provider, "manual", staticModelsFor(provider, config.providers[provider]))
  )

  const liveSource: CatalogSource = {
    id: "live",
    supports: (provider) => (liveProviders as readonly string[]).includes(provider),
    listProviders: () => liveProviders.map((provider) => facts(provider, config.providers[provider])),
    async snapshot(provider: string, snapshotOptions?: { readonly signal?: AbortSignal }): Promise<CatalogSourceResult> {
      if (!(liveProviders as readonly string[]).includes(provider)) {
        return { ok: false, applicable: false, error: `live source does not own ${provider}` }
      }
      const id = provider as (typeof liveProviders)[number]
      const providerConfig = config.providers[id]
      const fallback = (fallbackProviders as readonly string[]).includes(id)
      if (fallback && providerConfig.models !== undefined && providerConfig.models.length > 0) {
        // Manual model overrides replace the live/static listing for the provider.
        fallbackErrors.delete(id)
        return { ok: true, applicable: true, snapshot: staticSnapshot(id) }
      }
      const degraded = (error: string): CatalogSourceResult => {
        if (!fallback) return { ok: false, applicable: true, error }
        fallbackErrors.set(id, error)
        return { ok: true, applicable: true, snapshot: staticSnapshot(id) }
      }
      const apiKey = await credentials.resolveStandardKey(id, providerConfig)
      if (apiKey === undefined) {
        return degraded(`${PROVIDER_LABELS[id]} credential is missing`)
      }
      const baseURL = (providerConfig.baseURL ?? "").replace(/\/+$/, "")
      if (baseURL === "") return degraded(`${provider} baseURL is not configured`)
      const signal = signalFor(snapshotOptions?.signal, timeoutMs)
      try {
        let models: CatalogModel[]
        if (id === "opencode-go") {
          const response = await fetchImpl(`${baseURL}/models`, {
            headers: { authorization: `Bearer ${apiKey}` },
            signal,
          })
          if (!response.ok) throw new Error(`OpenCode Go model listing answered ${String(response.status)}`)
          models = parseOpenCodeModels(await response.json())
        } else if (id === "commandcode") {
          const [listing, client] = await Promise.all([
            fetchImpl(`${baseURL}/models`, { headers: { authorization: `Bearer ${apiKey}` }, signal }),
            fetchImpl(`${baseURL}/models?view=client`, { headers: { authorization: `Bearer ${apiKey}` }, signal }).catch(() => undefined),
          ])
          if (!listing.ok) throw new Error(`Command Code model listing answered ${String(listing.status)}`)
          const listingBody = await listing.json()
          let clientBody: unknown
          if (client !== undefined && client.ok) {
            clientBody = await client.json().catch(() => undefined)
          }
          models = parseCommandCodeModels(listingBody, clientBody)
        } else if (id === "openrouter") {
          const response = await fetchImpl(`${baseURL}/models`, {
            headers: { authorization: `Bearer ${apiKey}` },
            signal,
          })
          if (!response.ok) throw new Error(`OpenRouter model listing answered ${String(response.status)}`)
          models = parseOpenRouterModels(await response.json(), providerConfig)
        } else if (id === "vercel" || id === "amr" || id === "gemini") {
          const response = await fetchImpl(`${baseURL}/models`, {
            headers: { authorization: `Bearer ${apiKey}` },
            signal,
          })
          if (!response.ok) throw new Error(`${PROVIDER_LABELS[id]} model listing answered ${String(response.status)}`)
          models = parseOpenAiModels(id, await response.json(), providerConfig)
        } else {
          const url = id === "minimax" ? anthropicModelsUrl(baseURL) : `${baseURL}/models`
          const response = await fetchImpl(url, {
            headers: { authorization: `Bearer ${apiKey}` },
            signal,
          })
          if (!response.ok) {
            const label = id === "zai" ? "Z.ai" : id === "deepseek" ? "DeepSeek" : "MiniMax"
            throw new Error(`${label} model listing answered ${String(response.status)}`)
          }
          const body = await response.json() as unknown
          models = id === "zai"
            ? parseZaiModels(body, providerConfig)
            : id === "deepseek"
              ? parseDeepSeekModels(body, providerConfig)
              : parseMinimaxModels(body, providerConfig)
        }
        fallbackErrors.delete(id)
        return { ok: true, applicable: true, snapshot: snapshotOf(id, "live", models) }
      } catch (error) {
        return degraded(safeMessage(error, 200, [apiKey]))
      }
    },
  }

  const agentSource: CatalogSource = {
    id: "registry",
    supports: (provider) => (PRIVATE_PROVIDER_IDS as readonly string[]).includes(provider),
    listProviders: () => PRIVATE_PROVIDER_IDS.map((provider) => ({
      provider,
      displayName: PROVIDER_LABELS[provider],
      runtimePackage: "@matter/llm-agent",
    })),
    async snapshot(provider: string, snapshotOptions?: { readonly signal?: AbortSignal }): Promise<CatalogSourceResult> {
      if (!(PRIVATE_PROVIDER_IDS as readonly string[]).includes(provider)) {
        return { ok: false, applicable: false, error: `agent source does not own ${provider}` }
      }
      const id = provider as PrivateProviderId
      const upstream = upstreams.get(id)
      if (upstream === undefined) return { ok: false, applicable: true, error: `${id} upstream is not available` }
      const account = upstream.pool.accounts()[0]
      if (account === undefined) return { ok: false, applicable: true, error: `${id} has no account configured` }
      let cache = caches.get(id)
      if (cache === undefined) {
        cache = new AgentCatalogCacheClass(upstream, { ttlMs: 5 * 60_000, now: () => now().getTime() })
        caches.set(id, cache)
      }
      try {
        const signal = signalFor(snapshotOptions?.signal, timeoutMs)
        const models = await cache.models(account, signal)
        const catalogModels = models
          .map((model) => agentModelToCatalog(id, model, upstream))
          .sort((left, right) => left.id.localeCompare(right.id))
        if (catalogModels.length === 0) throw new Error(`${id} returned no models`)
        return {
          ok: true,
          applicable: true,
          snapshot: {
            provider: id,
            source: "registry",
            version: hashModels(catalogModels),
            observedAt: now().toISOString(),
            providerFacts: { provider: id, displayName: PROVIDER_LABELS[id], runtimePackage: "@matter/llm-agent" },
            models: catalogModels,
          },
        }
      } catch (error) {
        return { ok: false, applicable: true, error: safeMessage(error, 200) }
      }
    },
  }

  return {
    sources: [liveSource, agentSource],
    invalidateAgent(provider?: PrivateProviderId) {
      if (provider === undefined) {
        for (const cache of caches.values()) cache.invalidate()
      } else {
        caches.get(provider)?.invalidate()
      }
    },
    fallbackErrorOf(provider: GatewayProviderId) {
      return fallbackErrors.get(provider)
    },
  }
}

/** Type guard used by tests and config helpers. */
export function isKnownProvider(value: string): value is GatewayProviderId {
  return isGatewayProviderId(value)
}
