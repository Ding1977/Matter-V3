/**
 * MiniMax (CN) Token Plan provider.
 *
 * MiniMax exposes its chat models on an Anthropic-compatible endpoint and its
 * token-plan quota as remaining percentages, so the managed route speaks
 * `anthropic-messages` at `api.minimaxi.com/anthropic`.
 *
 * The plan's listing endpoint decides which models it serves, but it answers
 * ids only. Every fact describing them comes from the installed pi-ai catalog,
 * and a model the catalog does not describe is never served.
 *
 * @module @matter/llm-controller/minimax
 */

import { minimaxBalance } from "@matter/llm-balance"
import { planSource, type PlanModel, type PlanReasoningLevel } from "./plan-source.ts"
import type { OfficialRoute, ProviderCredentialContext, ProviderDescriptor } from "./provider-types.ts"

/** Provider id managed for MiniMax. */
export const MINIMAX_PROVIDER = "minimax"

/** Provider label shown by settings surfaces. */
export const MINIMAX_DISPLAY_NAME = "MiniMax"

/** Wire protocol every model on this route speaks. */
export const MINIMAX_API = "anthropic-messages"

/** CN Anthropic-compatible endpoint. */
export const MINIMAX_BASE_URL = "https://api.minimaxi.com/anthropic"

/**
 * Credential reference written into the pi-ai route. The Token Plan key is the
 * subscription credential, so it is also the ref the balance adapter reads.
 */
export const MINIMAX_API_KEY_ENV = "MINIMAX_TOKEN_PLAN_CN_API_KEY"

/** Ordered credential environment names for the catalog and balance reads. */
export const MINIMAX_AUTH_ENV = [MINIMAX_API_KEY_ENV, "MINIMAX_CN_API_KEY", "MINIMAX_API_KEY"] as const

/** Documentation URL reported with the provider facts. */
export const MINIMAX_DOC_URL = "https://platform.minimaxi.com/docs/api-reference/models/anthropic/list-models"

/** Token-plan model listing; membership only, and it answers ids. */
export const MINIMAX_LISTING_URL = "https://api.minimaxi.com/v1/models"

/**
 * Levels the tunable-thinking models expose. The installed catalog maps `off`
 * and `minimal` to `null`, so thinking cannot be turned off on this route.
 */
const MINIMAX_REASONING: readonly PlanReasoningLevel[] = [
  { id: "low", wire: "low" },
  { id: "medium", wire: "medium" },
  { id: "high", wire: "high" },
  { id: "xhigh", wire: "xhigh" },
  { id: "max", wire: "max" },
]

/**
 * Levels for a model the catalog gives no thinking map: the ordinary ones,
 * with `xhigh` and `max` left undeclared so the adapter refuses them.
 *
 * `off` carries no wire value, which is what makes "send no reasoning option"
 * reachable. `minimal` is left out rather than pinned to `null`: a declared
 * level must name the wire value dispatch sends, so only `off` may stay empty,
 * and an omitted level is already unsupported.
 */
const MINIMAX_PLAIN_REASONING: readonly PlanReasoningLevel[] = [
  { id: "off", wire: null },
  { id: "low", wire: "low" },
  { id: "medium", wire: "medium" },
  { id: "high", wire: "high" },
]

/**
 * Models the Token Plan serves, with the facts the installed pi-ai catalog
 * records. Rates are reference prices in USD: the plan itself is billed as a
 * subscription.
 *
 * The plan still lists the M2.7 pair, but they are retired models and are not
 * served here. The M2.1 pair and M2 are both retired and delisted.
 */
export const MINIMAX_MODELS: readonly PlanModel[] = [
  {
    id: "DeepSeek-Flash",
    name: "DeepSeek-Flash",
    contextWindow: 1_000_000,
    maxTokens: 384_000,
    input: ["text", "image"],
    cost: { input: 0.3, output: 1.2, cacheRead: 0.006, cacheWrite: 0, currency: "USD" },
    reasoning: [
      { id: "off", wire: null },
      { id: "low", wire: "low" },
      { id: "high", wire: "high" },
      { id: "max", wire: "max" },
    ],
  },
  {
    id: "MiniMax-M4",
    name: "MiniMax-M4",
    contextWindow: 1_000_000,
    maxTokens: 262_144,
    input: ["text", "image"],
    cost: { input: 0.7491, output: 2.9963, cacheRead: 0.0449, cacheWrite: 0, currency: "USD" },
    reasoning: MINIMAX_REASONING,
  },
  {
    id: "MiniMax-M3.1-Flash",
    name: "MiniMax-M3.1-Flash",
    contextWindow: 1_000_000,
    maxTokens: 524_288,
    input: ["text", "image"],
    cost: { input: 0.1494, output: 0.5976, cacheRead: 0.0149, cacheWrite: 0, currency: "USD" },
    reasoning: MINIMAX_REASONING,
  },
  {
    id: "MiniMax-M3",
    name: "MiniMax-M3",
    contextWindow: 1_000_000,
    maxTokens: 524_288,
    input: ["text", "image"],
    cost: { input: 0.3137, output: 1.2549, cacheRead: 0.0627, cacheWrite: 0, currency: "USD" },
    reasoning: MINIMAX_PLAIN_REASONING,
  },
]

/**
 * Resolve the MiniMax credential through the host seam, then the environment.
 * @param ctx - credential service context.
 * @returns the active key, when one exists.
 */
export async function resolveMinimaxCredential(ctx: ProviderCredentialContext): Promise<string | undefined> {
  const credentials = ctx.credentials
  if (credentials !== undefined) {
    for (const ref of MINIMAX_AUTH_ENV) {
      try {
        const value = (await credentials.resolve(ref))?.value
        if (typeof value === "string" && value.length > 0) return value
      } catch {
        // A credential seam that cannot answer falls through to the next ref.
      }
    }
  }
  for (const name of MINIMAX_AUTH_ENV) {
    const value = process.env[name]
    if (typeof value === "string" && value.length > 0) return value
  }
  return undefined
}

/** MiniMax provider declaration. */
export const MINIMAX_DESCRIPTOR: ProviderDescriptor = {
  provider: MINIMAX_PROVIDER,
  displayName: MINIMAX_DISPLAY_NAME,
  route: {
    api: MINIMAX_API,
    baseURL: MINIMAX_BASE_URL,
    extras: { displayName: MINIMAX_DISPLAY_NAME, apiKeyEnv: MINIMAX_API_KEY_ENV },
  } satisfies OfficialRoute,
  account: {
    billingMode: "plan",
    currency: "CNY",
    unit: "percent",
    planId: MINIMAX_PROVIDER,
    quotaWindows: [
      { id: "5h", label: "5h", period: "5h" },
      { id: "week", label: "Week", period: "week" },
    ],
    enabled: true,
  },
  balance: () => minimaxBalance(),
  createSource: ({ books, resolveKey }) => planSource({
    provider: MINIMAX_PROVIDER,
    displayName: MINIMAX_DISPLAY_NAME,
    baseURL: MINIMAX_BASE_URL,
    api: MINIMAX_API,
    authEnv: MINIMAX_AUTH_ENV,
    doc: MINIMAX_DOC_URL,
    listingUrl: MINIMAX_LISTING_URL,
    models: MINIMAX_MODELS,
    books,
    resolveKey,
  }),
  resolveKey: resolveMinimaxCredential,
}
