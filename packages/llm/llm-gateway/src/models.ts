/**
 * Manual static model facts: built-in seeds used as live-catalog fallback for
 * Z.ai, MiniMax, and DeepSeek.
 *
 * @module @matter/llm-gateway/models
 */

import { withFactsHash, type CatalogCost, type CatalogModel, type CatalogReasoning, type ModelModality } from "@matter/llm-catalog-kit"
import type { ManualModelConfig, GatewayProviderId, ProviderConfig } from "./config.ts"
import { PROVIDER_LABELS } from "./config.ts"

/** Default reasoning levels for models that accept effort hints. */
export const DEFAULT_EFFORTS = ["low", "medium", "high", "max"] as const

interface StaticSeed {
  readonly id: string
  readonly name?: string
  readonly contextWindow?: number
  readonly maxTokens?: number
  readonly input?: readonly ModelModality[]
  readonly reasoning?: readonly string[]
  readonly cost?: CatalogCost
}

const ZAI_SEEDS: readonly StaticSeed[] = [
  { id: "glm-5.4", name: "GLM-5.4", contextWindow: 1_000_000, maxTokens: 131_072, input: ["text", "image"], reasoning: DEFAULT_EFFORTS, cost: { input: 1.4, output: 4.4, cacheRead: 0.26, cacheWrite: 0, currency: "USD" } },
  { id: "glm-5.3", name: "GLM-5.3", contextWindow: 1_000_000, maxTokens: 131_072, input: ["text"], reasoning: DEFAULT_EFFORTS, cost: { input: 1.4, output: 4.4, cacheRead: 0.26, cacheWrite: 0, currency: "USD" } },
  { id: "glm-5.3-flash", name: "GLM-5.3-Flash", contextWindow: 1_000_000, maxTokens: 131_072, input: ["text", "image"], reasoning: DEFAULT_EFFORTS, cost: { input: 0.15, output: 0.5, cacheRead: 0.03, cacheWrite: 0, currency: "USD" } },
]

const MINIMAX_SEEDS: readonly StaticSeed[] = [
  { id: "DeepSeek-Flash", name: "DeepSeek-Flash", contextWindow: 1_000_000, maxTokens: 384_000, input: ["text", "image"], reasoning: ["off", "low", "high", "max"], cost: { input: 0.3, output: 1.2, cacheRead: 0.006, cacheWrite: 0, currency: "USD" } },
  { id: "MiniMax-M4", name: "MiniMax-M4", contextWindow: 1_000_000, maxTokens: 262_144, input: ["text", "image"], reasoning: ["low", "medium", "high", "xhigh", "max"], cost: { input: 0.7491, output: 2.9963, cacheRead: 0.0449, cacheWrite: 0, currency: "USD" } },
  { id: "MiniMax-M3.1-Flash", name: "MiniMax-M3.1-Flash", contextWindow: 1_000_000, maxTokens: 524_288, input: ["text", "image"], reasoning: ["low", "medium", "high", "xhigh", "max"], cost: { input: 0.1494, output: 0.5976, cacheRead: 0.0149, cacheWrite: 0, currency: "USD" } },
  { id: "MiniMax-M3", name: "MiniMax-M3", contextWindow: 1_000_000, maxTokens: 524_288, input: ["text", "image"], reasoning: ["off", "low", "medium", "high"], cost: { input: 0.3137, output: 1.2549, cacheRead: 0.0627, cacheWrite: 0, currency: "USD" } },
]

const DEEPSEEK_SEEDS: readonly StaticSeed[] = [
  { id: "deepseek-chat", name: "DeepSeek Chat", contextWindow: 128_000, maxTokens: 8_192, input: ["text"] },
  { id: "deepseek-reasoner", name: "DeepSeek Reasoner", contextWindow: 128_000, maxTokens: 8_192, input: ["text"], reasoning: DEFAULT_EFFORTS },
  { id: "deepseek-v4-pro", name: "DeepSeek V4 Pro", contextWindow: 1_048_576, maxTokens: 65_536, input: ["text"], reasoning: DEFAULT_EFFORTS },
  { id: "deepseek-v4-flash", name: "DeepSeek V4 Flash", contextWindow: 1_048_576, maxTokens: 65_536, input: ["text"], reasoning: DEFAULT_EFFORTS },
]

const SEEDS: Partial<Record<GatewayProviderId, readonly StaticSeed[]>> = {
  zai: ZAI_SEEDS,
  minimax: MINIMAX_SEEDS,
  deepseek: DEEPSEEK_SEEDS,
}

const DEFAULT_API: Partial<Record<GatewayProviderId, string>> = {
  "opencode-go": "openai-completions",
  commandcode: "openai-completions",
  zai: "openai-completions",
  deepseek: "openai-completions",
  openrouter: "openai-completions",
  minimax: "anthropic-messages",
}

/** Whether a provider has built-in static model seeds. */
export function hasStaticSeeds(provider: GatewayProviderId): boolean {
  return SEEDS[provider] !== undefined
}

/** Default wire protocol for one provider. */
export function defaultApiFor(provider: GatewayProviderId): string | undefined {
  return DEFAULT_API[provider]
}

function reasoningOf(input: NonNullable<ManualModelConfig["reasoningEfforts"]> | readonly string[]): CatalogReasoning {
  const entries: [string, string | null | undefined][] = Array.isArray(input)
    ? input.map((level) => [level, level === "off" ? null : level])
    : Object.entries(input)
  const efforts = entries
    .filter(([id]) => id.trim() !== "")
    .map(([id, wire]) => ({ id, name: id, wire: wire === undefined ? (id === "off" ? null : id) : wire }))
  return { supported: efforts.some((effort) => effort.wire !== null), efforts }
}

/**
 * Build one normalized static catalog model.
 * @param provider - canonical provider id.
 * @param config - provider configuration (baseURL/api).
 * @param seed - static model facts.
 */
function modelOf(
  provider: GatewayProviderId,
  config: ProviderConfig,
  seed: Pick<ManualModelConfig, "id" | "name" | "displayName" | "contextWindow" | "maxTokens" | "input" | "reasoningEfforts" | "cost">,
): CatalogModel {
  const name = seed.name ?? seed.id
  const displayName = seed.displayName ?? name
  return withFactsHash({
    provider,
    id: seed.id,
    name,
    displayName,
    type: "chat",
    api: DEFAULT_API[provider],
    ...(config.baseURL === undefined ? {} : { baseUrl: config.baseURL }),
    source: "manual",
    ...(seed.contextWindow === undefined ? {} : { contextWindow: seed.contextWindow }),
    ...(seed.maxTokens === undefined ? {} : { maxTokens: seed.maxTokens }),
    ...(seed.input === undefined ? {} : { inputModalities: seed.input }),
    ...(seed.reasoningEfforts === undefined ? {} : { reasoning: reasoningOf(seed.reasoningEfforts) }),
    ...(seed.cost === undefined ? {} : { cost: seed.cost }),
  })
}

/**
 * Build the static model list for one standard provider.
 * @param provider - provider with static seeds.
 * @param config - provider configuration; `models` overrides the built-in seeds.
 */
export function staticModelsFor(provider: GatewayProviderId, config: ProviderConfig): CatalogModel[] {
  const overrides = config.models
  if (overrides !== undefined && overrides.length > 0) {
    return overrides.map((entry) => modelOf(provider, config, {
      id: entry.id,
      ...(entry.name === undefined ? {} : { name: entry.name }),
      ...(entry.displayName === undefined ? {} : { displayName: entry.displayName }),
      ...(entry.contextWindow === undefined ? {} : { contextWindow: entry.contextWindow }),
      ...(entry.maxTokens === undefined ? {} : { maxTokens: entry.maxTokens }),
      ...(entry.input === undefined ? {} : { input: entry.input }),
      ...(entry.reasoningEfforts === undefined ? {} : { reasoningEfforts: entry.reasoningEfforts }),
      ...(entry.cost === undefined ? {} : { cost: { ...entry.cost, cacheWrite: entry.cost.cacheWrite ?? 0 } }),
    })).sort((left, right) => left.id.localeCompare(right.id))
  }
  const seeds = SEEDS[provider] ?? []
  return seeds.map((seed) => modelOf(provider, config, {
    id: seed.id,
    ...(seed.name === undefined ? {} : { name: seed.name }),
    ...(seed.contextWindow === undefined ? {} : { contextWindow: seed.contextWindow }),
    ...(seed.maxTokens === undefined ? {} : { maxTokens: seed.maxTokens }),
    ...(seed.input === undefined ? {} : { input: seed.input }),
    ...(seed.reasoning === undefined ? {} : { reasoningEfforts: seed.reasoning }),
    ...(seed.cost === undefined ? {} : { cost: seed.cost }),
  })).sort((left, right) => left.id.localeCompare(right.id))
}

/** Provider display label for catalog output. */
export function providerLabel(provider: GatewayProviderId): string {
  return PROVIDER_LABELS[provider]
}
