/**
 * Command Code Provider API catalog source.
 *
 * The public listing names every model and the wires that serve it; the
 * authenticated `view=client` listing carries the facts a selector needs but
 * the public listing omits: reasoning levels, input modalities, output caps,
 * pricing, and display text. This source merges both, keeps the models that
 * answer on OpenAI Chat Completions, and leaves `/messages`-only models out.
 *
 * @module @matter/llm-controller/commandcode
 */

import { createHash } from "node:crypto"
import {
  withFactsHash,
  type CatalogCost,
  type CatalogModel,
  type CatalogProviderFacts,
  type CatalogReasoning,
  type CatalogSource,
  type CatalogSourceResult,
  type ModelModality,
} from "@matter/llm-catalog-kit"
import { commandcodeBalance } from "@matter/llm-balance"
import { resolveCommandCodeKey } from "@matter/llm-accounting"
import type { OfficialRoute, ProviderCredentialContext, ProviderDescriptor } from "./provider-types.ts"

/** Provider id managed for Command Code. */
export const COMMANDCODE_PROVIDER = "commandcode"

/** Provider label shown by settings surfaces. */
export const COMMANDCODE_DISPLAY_NAME = "Command Code"

/** Wire protocol every model on this route speaks. */
export const COMMANDCODE_API = "openai-completions"

/** Provider API root. */
export const COMMANDCODE_BASE_URL = "https://api.commandcode.ai/provider/v1"

/** Live model listing. */
export const COMMANDCODE_MODELS_URL = `${COMMANDCODE_BASE_URL}/models`

/** Client-view listing with reasoning, modalities, pricing, and display facts. */
export const COMMANDCODE_CLIENT_MODELS_URL = `${COMMANDCODE_MODELS_URL}?view=client`

/** Credential reference written into the pi-ai route. */
export const COMMANDCODE_API_KEY_ENV = "COMMAND_CODE_API_KEY"

/** Endpoint tag the source requires before it keeps a model. */
const CHAT_COMPLETIONS_ENDPOINT = "/chat/completions"

/** Reasoning levels pi-ai understands. */
const THINKING_LEVELS = ["off", "low", "medium", "high", "xhigh", "max"] as const

/** Human labels for the offered reasoning levels. */
const THINKING_LABELS: Readonly<Record<string, string>> = {
  off: "Off",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra high",
  max: "Max",
}

/** Modalities the catalog contract can describe. */
const MODALITIES = ["text", "image", "audio", "video", "file"] as const

/** One entry in the public listing. */
interface UpstreamEntry {
  readonly id?: unknown
  readonly name?: unknown
  readonly context_length?: unknown
  readonly supported_endpoints?: unknown
}

/** One entry in the authenticated client listing. */
interface ClientEntry {
  readonly id?: unknown
  readonly aliases?: unknown
  readonly context_length?: unknown
  readonly inputModalities?: unknown
  readonly maxOutputTokens?: unknown
  readonly reasoningEfforts?: unknown
  readonly pricing?: unknown
  readonly display?: unknown
}

/** Client listing envelope. */
interface ClientBody {
  readonly catalogVersion?: unknown
  readonly data?: unknown
}

/** Public listing envelope. */
interface UpstreamBody {
  readonly data?: unknown
}

/** Client display facts. */
interface ClientDisplay {
  readonly badge?: unknown
  readonly description?: unknown
}

/** Client per-million-token rates. */
interface ClientPricing {
  readonly inputCost?: unknown
  readonly outputCost?: unknown
  readonly cacheReadCost?: unknown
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

/** Read known input modalities. */
function modalitiesOf(value: unknown): readonly ModelModality[] | undefined {
  if (!Array.isArray(value)) return undefined
  const known = value.filter((item): item is ModelModality => (
    typeof item === "string" && (MODALITIES as readonly string[]).includes(item)
  ))
  return known.length === 0 ? undefined : known
}

/** Read reasoning levels and their wire spellings. */
function reasoningOf(value: unknown): CatalogReasoning | undefined {
  if (!Array.isArray(value)) return undefined
  const efforts = value.flatMap((item) => {
    if (typeof item !== "string" || !(THINKING_LEVELS as readonly string[]).includes(item)) return []
    return [{
      id: item,
      name: THINKING_LABELS[item] ?? item,
      // `off` means "send no reasoning option"; pi-ai reads an empty wire value
      // as supported and leaves the protocol's own default in place.
      ...(item === "off" ? { wire: null } : { wire: item }),
    }]
  })
  return { supported: efforts.length > 0, efforts }
}

/** Read per-million-token reference prices. */
function costOf(value: unknown): CatalogCost | undefined {
  if (value === null || typeof value !== "object") return undefined
  const pricing = value as ClientPricing
  const input = decimalOf(pricing.inputCost)
  const output = decimalOf(pricing.outputCost)
  if (input === undefined || output === undefined) return undefined
  const cacheRead = decimalOf(pricing.cacheReadCost)
  return {
    input,
    output,
    ...(cacheRead === undefined ? {} : { cacheRead }),
    currency: "USD",
  }
}

/** Index the client listing by id and alias. */
function clientIndex(body: unknown): Map<string, ClientEntry> {
  const data = (body as ClientBody | null)?.data
  if (!Array.isArray(data)) return new Map()
  const index = new Map<string, ClientEntry>()
  for (const raw of data) {
    if (raw === null || typeof raw !== "object") continue
    const entry = raw as ClientEntry
    const id = stringOf(entry.id)
    if (id === undefined) continue
    index.set(id, entry)
    if (Array.isArray(entry.aliases)) {
      for (const alias of entry.aliases) {
        const name = stringOf(alias)
        if (name !== undefined) index.set(name, entry)
      }
    }
  }
  return index
}

/** Provider facts reported before any state exists. */
function providerFacts(): CatalogProviderFacts {
  return {
    provider: COMMANDCODE_PROVIDER,
    displayName: COMMANDCODE_DISPLAY_NAME,
    baseUrl: COMMANDCODE_BASE_URL,
    authEnv: [COMMANDCODE_API_KEY_ENV, "COMMANDCODE_API_KEY"],
    doc: "https://commandcode.ai/docs/provider",
  }
}

/**
 * Normalize one Command Code listing into catalog facts.
 * @param body - parsed `/provider/v1/models` payload.
 * @param client - parsed `/provider/v1/models?view=client` payload, when available.
 * @returns chat-completions models, sorted by id.
 */
export function parseCommandCodeModels(body: unknown, client?: unknown): CatalogModel[] {
  const data = (body as UpstreamBody | null)?.data
  if (!Array.isArray(data)) throw new Error("Command Code model listing has no data array")
  const facts = clientIndex(client)
  const models: CatalogModel[] = []
  for (const raw of data) {
    if (raw === null || typeof raw !== "object") continue
    const entry = raw as UpstreamEntry
    const id = stringOf(entry.id)
    const endpoints = Array.isArray(entry.supported_endpoints) ? entry.supported_endpoints : []
    if (id === undefined || !endpoints.includes(CHAT_COMPLETIONS_ENDPOINT)) continue
    const name = stringOf(entry.name) ?? id
    const rich = facts.get(id)
    const display = rich?.display as ClientDisplay | undefined
    const contextWindow = numberOf(entry.context_length) ?? numberOf(rich?.context_length)
    const inputModalities = modalitiesOf(rich?.inputModalities)
    const maxTokens = numberOf(rich?.maxOutputTokens)
    const reasoning = reasoningOf(rich?.reasoningEfforts)
    const cost = costOf(rich?.pricing)
    const description = stringOf(display?.description)
    const badge = stringOf(display?.badge)
    models.push(withFactsHash({
      provider: COMMANDCODE_PROVIDER,
      id,
      name,
      displayName: name,
      type: "chat",
      api: COMMANDCODE_API,
      baseUrl: COMMANDCODE_BASE_URL,
      source: "live",
      ...(description === undefined ? {} : { description }),
      ...(contextWindow === undefined ? {} : { contextWindow }),
      ...(maxTokens === undefined ? {} : { maxTokens }),
      ...(inputModalities === undefined ? {} : { inputModalities }),
      ...(reasoning === undefined ? {} : { reasoning }),
      ...(cost === undefined ? {} : { cost }),
      ...(badge === undefined
        ? {}
        : { badge: { text: badge, tone: badge.toLowerCase() === "free" ? "success" : "info" } }),
    }))
  }
  return models.sort((left, right) => left.id.localeCompare(right.id))
}

/**
 * Build the zero-state Command Code catalog source over the live listings.
 * @param resolveKey - resolves the current credential on each observation, so a
 *   key saved after startup is picked up by the next sync.
 * @returns a source that only answers for `commandcode`.
 */
export function createCommandCodeSource(resolveKey: () => Promise<string | undefined>): CatalogSource {
  const facts = providerFacts()
  return {
    id: "live",
    supports: (provider: string) => provider === COMMANDCODE_PROVIDER,
    listProviders: () => [facts],
    async snapshot(provider: string, options?: { readonly signal?: AbortSignal }): Promise<CatalogSourceResult> {
      if (provider !== COMMANDCODE_PROVIDER) return { ok: false, applicable: false, error: "not the managed provider" }
      const apiKey = await resolveKey()
      const headers = apiKey === undefined ? undefined : { authorization: `Bearer ${apiKey}` }
      const signal = options?.signal
      try {
        const [listing, client] = await Promise.all([
          fetch(COMMANDCODE_MODELS_URL, {
            ...(headers === undefined ? {} : { headers }),
            ...(signal === undefined ? {} : { signal }),
          }),
          apiKey === undefined
            ? Promise.resolve(undefined)
            : fetch(COMMANDCODE_CLIENT_MODELS_URL, {
              headers: { authorization: `Bearer ${apiKey}` },
              ...(signal === undefined ? {} : { signal }),
            }).catch(() => undefined),
        ])
        if (!listing.ok) throw new Error(`Command Code model listing answered ${String(listing.status)}`)
        const body = await listing.json()
        if (apiKey !== undefined) {
          if (client === undefined) throw new Error("Command Code client model listing is unavailable")
          if (!client.ok) throw new Error(`Command Code client model listing answered ${String(client.status)}`)
        }
        const clientBody = client === undefined ? undefined : await client.json()
        const models = parseCommandCodeModels(body, clientBody)
        if (models.length === 0) throw new Error("Command Code model listing has no chat-completions models")
        const catalogVersion = stringOf((clientBody as ClientBody | undefined)?.catalogVersion)
        return {
          ok: true,
          applicable: true,
          snapshot: {
            provider,
            source: "live",
            version: createHash("sha256")
              .update([
                catalogVersion ?? "",
                ...models.map((model) => model.factsHash).sort(),
              ].join(":"))
              .digest("hex"),
            observedAt: new Date().toISOString(),
            providerFacts: facts,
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
 * Resolve the Command Code credential through the host seam, then the CLI
 * environment/file sources.
 * @param ctx - credential service context.
 * @returns the active key, when one exists.
 */
export async function resolveCommandCodeCredential(ctx: ProviderCredentialContext): Promise<string | undefined> {
  const credentials = ctx.credentials
  if (credentials !== undefined) {
    try {
      const value = (await credentials.resolve(COMMANDCODE_API_KEY_ENV))?.value
      if (typeof value === "string" && value.length > 0) return value
    } catch {
      // A credential seam that cannot answer falls through to local sources.
    }
  }
  return resolveCommandCodeKey()
}

/**
 * Store a key read from the CLI auth file under the route's credential
 * reference. Keys already in the seam or environment are left untouched.
 * @param ctx - credential service context.
 * @param key - resolved key.
 */
export async function prepareCommandCodeKey(ctx: ProviderCredentialContext, key: string): Promise<void> {
  const credentials = ctx.credentials
  if (credentials?.set === undefined) return
  try {
    const stored = (await credentials.resolve(COMMANDCODE_API_KEY_ENV))?.value
    if (stored !== undefined && stored.length > 0) return
  } catch {
    // A read-only seam is checked again by the set call below.
  }
  const fromEnv = process.env[COMMANDCODE_API_KEY_ENV] !== undefined
    || process.env.COMMANDCODE_API_KEY !== undefined
  if (fromEnv) return
  try {
    await credentials.set(COMMANDCODE_API_KEY_ENV, key)
  } catch {
    // A read-only seam keeps the local source for catalog and balance reads.
  }
}

/** Command Code provider declaration. */
export const COMMANDCODE_DESCRIPTOR: ProviderDescriptor = {
  provider: COMMANDCODE_PROVIDER,
  displayName: COMMANDCODE_DISPLAY_NAME,
  route: {
    api: COMMANDCODE_API,
    baseURL: COMMANDCODE_BASE_URL,
    extras: { displayName: COMMANDCODE_DISPLAY_NAME, apiKeyEnv: COMMANDCODE_API_KEY_ENV },
  } satisfies OfficialRoute,
  account: {
    billingMode: "credits",
    currency: "CNY",
    unit: "credit",
    planId: COMMANDCODE_PROVIDER,
    enabled: true,
  },
  balance: () => commandcodeBalance(),
  createSource: ({ resolveKey }) => createCommandCodeSource(resolveKey),
  resolveKey: resolveCommandCodeCredential,
  prepareKey: prepareCommandCodeKey,
}
