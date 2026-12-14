/**
 * Qoder catalog observation and model-fact normalization.
 *
 * The gateway groups the same model under several entry points, so the
 * response is deduplicated by `key` before any model reaches DSH. Model facts
 * stay vendor-neutral; credit multipliers and UI badges are not part of the
 * `AgentModel` contract.
 *
 * @module @matter/llm-agent-qoder/catalog
 */

import { advertisedModalities, type AgentEffort, type AgentModel } from "@matter/llm-agent"
import type { QoderCredential } from "./credential.ts"
import { httpFailure } from "./errors.ts"
import { signalWithTimeout } from "./http.ts"
import { authHeaders } from "./signing.ts"

/** One raw Qoder catalog entry; only the fields this adapter reads. */
export interface QoderCatalogEntry {
  /** Upstream model id. */
  readonly key?: unknown
  /** Series display name, not unique. */
  readonly display_name?: unknown
  /** Whether the model accepts visual input. */
  readonly is_vl?: unknown
  /** Whether the model is enabled for the account. */
  readonly enable?: unknown
  /** Context tiers keyed by tier name. */
  readonly context_config?: unknown
  /** Input token cap. */
  readonly max_input_tokens?: unknown
  /** Output token cap. */
  readonly max_output_tokens?: unknown
  /** Reasoning levels keyed by wire id. */
  readonly thinking_config?: unknown
  /** Credit multiplier. */
  readonly price_factor?: unknown
}

/** Options for one catalog observation. */
export interface QoderCatalogOptions {
  /** Gateway base URL, without `/algo`. */
  readonly baseUrl: string
  /** Fetch implementation. */
  readonly fetch: typeof fetch
  /** Cancellation from the caller. */
  readonly signal?: AbortSignal
  /** Request timeout in milliseconds. */
  readonly timeoutMs: number
  /** Clock for COSY date. */
  readonly now?: () => number
}

const EFFORT_ORDER = ["off", "none", "minimal", "low", "medium", "high", "xhigh", "max"] as const

/**
 * Observe one Qoder catalog.
 * @param credential - decrypted login state.
 * @param options - endpoint, fetch, cancellation, and clock.
 * @returns deduplicated models in upstream group order.
 */
export async function fetchQoderCatalog(
  credential: QoderCredential,
  options: QoderCatalogOptions,
): Promise<readonly AgentModel[]> {
  const url = `${options.baseUrl}/algo/api/v2/model/list?Encode=1`
  const response = await options.fetch(url, {
    method: "GET",
    headers: authHeaders(Buffer.alloc(0), url, credential, options.now),
    signal: signalWithTimeout(options.signal, options.timeoutMs),
  })
  if (!response.ok) throw httpFailure(response.status, await response.text().catch(() => ""), "catalog")
  const body = await response.json().catch(() => undefined)
  return modelsOf(entriesOf(body))
}

/** Flatten every grouped catalog entry. */
export function entriesOf(body: unknown): readonly QoderCatalogEntry[] {
  if (body === null || typeof body !== "object") return []
  const entries: QoderCatalogEntry[] = []
  for (const value of Object.values(body)) {
    if (!Array.isArray(value)) continue
    for (const entry of value) {
      if (entry !== null && typeof entry === "object") entries.push(entry as QoderCatalogEntry)
    }
  }
  return entries
}

/** Deduplicate entries by `key` and normalize them. */
export function modelsOf(entries: readonly QoderCatalogEntry[]): readonly AgentModel[] {
  const unique = new Map<string, QoderCatalogEntry>()
  for (const entry of entries) {
    const id = stringOf(entry.key)
    if (id === undefined || unique.has(id)) continue
    unique.set(id, entry)
  }
  const labels = new Map<string, number>()
  for (const entry of unique.values()) {
    const label = stringOf(entry.display_name) ?? stringOf(entry.key) ?? ""
    labels.set(label, (labels.get(label) ?? 0) + 1)
  }
  const models: AgentModel[] = []
  for (const [id, entry] of unique) {
    const series = stringOf(entry.display_name) ?? id
    const name = (labels.get(series) ?? 0) > 1 ? id : series
    const contextWindow = contextWindowOf(entry)
    const maxTokens = positiveInteger(entry.max_output_tokens)
    const efforts = effortsOf(entry)
    const creditMultiplier = numberOrUndefined(entry.price_factor)
    models.push({
      id,
      name,
      ...(contextWindow === undefined ? {} : { contextWindow }),
      ...(maxTokens === undefined ? {} : { maxTokens }),
      ...(creditMultiplier === undefined ? {} : { creditMultiplier }),
      // The channel sends image parts, so the engine may release images for a
      // model the catalog marks visual; everything else stays text-only.
      inputModalities: advertisedModalities(entry.is_vl === true, true),
      toolCall: true,
      parallelToolCalls: true,
      ...(efforts === undefined ? {} : { reasoning: efforts }),
    })
  }
  return models
}

/** Read a finite non-negative number, accepting numeric strings. */
function numberOrUndefined(value: unknown): number | undefined {
  const parsed = typeof value === "string" && value.trim() !== "" ? Number(value) : value
  return typeof parsed === "number" && Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined
}

function contextWindowOf(entry: QoderCatalogEntry): number | undefined {
  const config = entry.context_config
  if (config !== null && typeof config === "object") {
    const sizes = Object.values(config)
      .map((tier) => (tier !== null && typeof tier === "object" ? positiveInteger(Reflect.get(tier, "token_count")) : undefined))
      .filter((size): size is number => size !== undefined)
    if (sizes.length > 0) return Math.max(...sizes)
  }
  return positiveInteger(entry.max_input_tokens)
}

function effortsOf(entry: QoderCatalogEntry): { readonly efforts: readonly AgentEffort[]; readonly defaultEffort?: string } | undefined {
  const config = entry.thinking_config
  if (config === null || typeof config !== "object") return undefined
  const enabled = Reflect.get(config, "enabled")
  if (enabled === null || typeof enabled !== "object") return undefined
  const raw = Reflect.get(enabled, "efforts")
  if (raw === null || typeof raw !== "object") return undefined
  const keys = Object.keys(raw)
  if (keys.length === 0) return undefined
  const known = EFFORT_ORDER.filter((id) => keys.includes(id))
  const unknown = keys.filter((id) => !(EFFORT_ORDER as readonly string[]).includes(id))
  const efforts = [...known, ...unknown].map((id) => ({ id, name: id, wire: id }))
  const defaultEffort = efforts.find((effort) => {
    const value = Reflect.get(raw, effort.id)
    return value !== null && typeof value === "object" && Reflect.get(value, "is_default") === true
  })?.id
  return {
    efforts,
    ...(defaultEffort === undefined ? {} : { defaultEffort }),
  }
}

function positiveInteger(value: unknown): number | undefined {
  const number = Number(value)
  return Number.isInteger(number) && number > 0 ? number : undefined
}

function stringOf(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined
}
