/**
 * MiniMax (CN) provider.
 *
 * MiniMax exposes its chat models on an Anthropic-compatible endpoint and its
 * Token Plan quota as remaining percentages, so the managed route speaks
 * `anthropic-messages` at `api.minimaxi.com/anthropic`. The CN platform has no
 * capability listing, so the catalog is curated from the vendor's published
 * model table.
 *
 * @module @dsh/llm-controller/minimax
 */

import { minimaxBalance } from "@dsh/llm-balance"
import { curatedSource, type CuratedModel } from "./curated.ts"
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

/** Reasoning levels the tunable-thinking models expose. */
const MINIMAX_REASONING = [
  { id: "off", wire: null },
  { id: "low", wire: "low" },
  { id: "medium", wire: "medium" },
  { id: "high", wire: "high" },
  { id: "xhigh", wire: "xhigh" },
  { id: "max", wire: "max" },
] as const

/**
 * Chat models published for the CN endpoint, with the reference rates the
 * vendor quotes. Rates are reference prices: the Token Plan is billed as a
 * subscription.
 */
export const MINIMAX_MODELS: readonly CuratedModel[] = [
  {
    id: "MiniMax-M4",
    name: "MiniMax-M4",
    contextWindow: 1_000_000,
    maxTokens: 262_144,
    input: ["text", "image"],
    cost: { input: 0.7491, output: 2.9963, cacheRead: 0.0449, currency: "USD" },
    reasoning: MINIMAX_REASONING,
  },
  {
    id: "MiniMax-M3.1-Flash",
    name: "MiniMax-M3.1-Flash",
    contextWindow: 1_000_000,
    maxTokens: 524_288,
    input: ["text", "image"],
    cost: { input: 0.1494, output: 0.5976, cacheRead: 0.0149, currency: "USD" },
    reasoning: MINIMAX_REASONING,
  },
  {
    id: "MiniMax-M3",
    name: "MiniMax-M3",
    contextWindow: 1_000_000,
    maxTokens: 524_288,
    input: ["text", "image"],
    cost: { input: 0.3137, output: 1.2549, cacheRead: 0.0627, currency: "USD" },
  },
  {
    id: "MiniMax-M2.7",
    name: "MiniMax-M2.7",
    contextWindow: 204_800,
    maxTokens: 131_072,
    input: ["text"],
    cost: { input: 0.3137, output: 1.2549, cacheRead: 0.0627, cacheWrite: 0.3922, currency: "USD" },
  },
  {
    id: "MiniMax-M2.7-highspeed",
    name: "MiniMax-M2.7-highspeed",
    contextWindow: 204_800,
    maxTokens: 131_072,
    input: ["text"],
    cost: { input: 0.6275, output: 2.5098, cacheRead: 0.0627, cacheWrite: 0.3922, currency: "USD" },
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
  createSource: ({ books }) => curatedSource({
    provider: MINIMAX_PROVIDER,
    displayName: MINIMAX_DISPLAY_NAME,
    baseURL: MINIMAX_BASE_URL,
    api: MINIMAX_API,
    authEnv: MINIMAX_AUTH_ENV,
    doc: MINIMAX_DOC_URL,
    models: MINIMAX_MODELS,
    books,
  }),
  resolveKey: resolveMinimaxCredential,
}
