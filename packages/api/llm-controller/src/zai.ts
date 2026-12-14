/**
 * Z.ai (智谱 GLM) Coding Plan provider.
 *
 * The route speaks OpenAI Chat Completions at
 * `open.bigmodel.cn/api/coding/paas/v4`, the quota console reports 5-hour and
 * weekly windows, and the credential is the coding plan key.
 *
 * The plan's own listing decides which models it serves and prunes one it has
 * retired, but that listing is a coding-agent catalogue: alongside the three
 * real models it repeats vendor aliases under their own slugs. So the served
 * set is declared here, and every fact describing it comes from the installed
 * pi-ai catalog.
 *
 * @module @matter/llm-controller/zai
 */

import { zaiBalance } from "@matter/llm-balance"
import { planSource, type PlanModel, type PlanReasoningLevel } from "./plan-source.ts"
import type { OfficialRoute, ProviderCredentialContext, ProviderDescriptor } from "./provider-types.ts"

/** Provider id managed for Z.ai Coding Plan. */
export const ZAI_PROVIDER = "zai"

/** Provider label shown by settings surfaces. */
export const ZAI_DISPLAY_NAME = "智谱 GLM"

/** Wire protocol every model on this route speaks. */
export const ZAI_API = "openai-completions"

/** CN Coding Plan endpoint. */
export const ZAI_BASE_URL = "https://open.bigmodel.cn/api/coding/paas/v4"

/** Credential reference written into the pi-ai route. */
export const ZAI_API_KEY_ENV = "ZAI_CODING_CN_API_KEY"

/** Ordered credential environment names for the catalog and balance reads. */
export const ZAI_AUTH_ENV = [ZAI_API_KEY_ENV, "ZAI_API_KEY"] as const

/** Documentation URL reported with the provider facts. */
export const ZAI_DOC_URL = "https://docs.bigmodel.cn/cn/coding-plan/overview"

/** Coding-plan model listing; membership only, and it answers slugs. */
export const ZAI_LISTING_URL = "https://open.bigmodel.cn/api/v1/models"

/**
 * Reasoning levels the Coding Plan models expose. The installed catalog maps
 * `off`, `minimal`, `medium` and `xhigh` to `null`, so thinking cannot be
 * disabled on this route and only these three levels are selectable.
 */
const ZAI_REASONING: readonly PlanReasoningLevel[] = [
  { id: "low", wire: "low" },
  { id: "high", wire: "high" },
  { id: "max", wire: "max" },
]

/**
 * Coding Plan models this route serves, with the facts the installed pi-ai
 * catalog records. Rates are reference prices in USD: the plan itself is billed
 * as a subscription.
 *
 * `glm-5-turbo` is listed by the plan but is a vendor alias answered as
 * `glm-5.3-flash`, so it is not served as its own model.
 */
export const ZAI_MODELS: readonly PlanModel[] = [
  {
    id: "glm-5.4",
    name: "GLM-5.4",
    contextWindow: 1_000_000,
    maxTokens: 131_072,
    input: ["text", "image"],
    cost: { input: 1.4, output: 4.4, cacheRead: 0.26, cacheWrite: 0, currency: "USD" },
    reasoning: ZAI_REASONING,
  },
  {
    id: "glm-5.3",
    name: "GLM-5.3",
    contextWindow: 1_000_000,
    maxTokens: 131_072,
    input: ["text"],
    cost: { input: 1.4, output: 4.4, cacheRead: 0.26, cacheWrite: 0, currency: "USD" },
    reasoning: ZAI_REASONING,
  },
  {
    id: "glm-5.3-flash",
    name: "GLM-5.3-Flash",
    contextWindow: 1_000_000,
    maxTokens: 131_072,
    input: ["text", "image"],
    cost: { input: 0.15, output: 0.5, cacheRead: 0.03, cacheWrite: 0, currency: "USD" },
    reasoning: ZAI_REASONING,
  },
]

/**
 * Resolve the Z.ai credential through the host seam, then the environment.
 * @param ctx - credential service context.
 * @returns the active key, when one exists.
 */
export async function resolveZaiCredential(ctx: ProviderCredentialContext): Promise<string | undefined> {
  const credentials = ctx.credentials
  if (credentials !== undefined) {
    for (const ref of ZAI_AUTH_ENV) {
      try {
        const value = (await credentials.resolve(ref))?.value
        if (typeof value === "string" && value.length > 0) return value
      } catch {
        // A credential seam that cannot answer falls through to the next ref.
      }
    }
  }
  for (const name of ZAI_AUTH_ENV) {
    const value = process.env[name]
    if (typeof value === "string" && value.length > 0) return value
  }
  return undefined
}

/** Z.ai Coding Plan provider declaration. */
export const ZAI_DESCRIPTOR: ProviderDescriptor = {
  provider: ZAI_PROVIDER,
  displayName: ZAI_DISPLAY_NAME,
  route: {
    api: ZAI_API,
    baseURL: ZAI_BASE_URL,
    extras: { displayName: ZAI_DISPLAY_NAME, apiKeyEnv: ZAI_API_KEY_ENV },
  } satisfies OfficialRoute,
  account: {
    billingMode: "plan",
    currency: "CNY",
    unit: "credit",
    planId: ZAI_PROVIDER,
    quotaWindows: [
      { id: "5h", label: "5h", period: "5h" },
      { id: "week", label: "Week", period: "week" },
    ],
    enabled: true,
  },
  balance: () => zaiBalance(),
  createSource: ({ books, resolveKey }) => planSource({
    provider: ZAI_PROVIDER,
    displayName: ZAI_DISPLAY_NAME,
    baseURL: ZAI_BASE_URL,
    api: ZAI_API,
    authEnv: ZAI_AUTH_ENV,
    doc: ZAI_DOC_URL,
    listingUrl: ZAI_LISTING_URL,
    models: ZAI_MODELS,
    books,
    resolveKey,
  }),
  resolveKey: resolveZaiCredential,
}
