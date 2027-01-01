/**
 * WorkBuddy App catalog cache.
 *
 * The App writes versioned product-config snapshots; the chat list is the
 * `models` array in the newest usable snapshot. Internal completion models
 * and entries without a credit multiplier are excluded.
 *
 * @module @matter/llm-agent-workbuddy/catalog
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { advertisedModalities, type AgentEffort, type AgentModel, type EffortMapping } from "@matter/llm-agent"

/** One raw WorkBuddy catalog entry. */
export interface WorkBuddyCatalogEntry {
  /** Wire model id. */
  readonly id?: unknown
  /** Display name. */
  readonly name?: unknown
  /** Credit multiplier; empty means not a chat model. */
  readonly credits?: unknown
  /** Whether the model supports tool calls. */
  readonly supportsToolCall?: unknown
  /** Whether the catalog claims visual input; the endpoint's claim is not trustworthy on its own. */
  readonly supportsImages?: unknown
  /** Context budget declaration. */
  readonly contextWindow?: unknown
  /** Hard input limit. */
  readonly maxInputTokens?: unknown
  /** Output cap. */
  readonly maxOutputTokens?: unknown
  /** Reasoning levels. */
  readonly reasoning?: unknown
}

/** Options for one catalog read. */
export interface WorkBuddyCatalogOptions {
  /** Cache directory; defaults to `~/.workbuddy/cache`. */
  readonly cacheDir?: string
  /** Explicit file, mainly for tests and offline fixtures. */
  readonly cacheFile?: string
  /** Maximum candidates to inspect; defaults to three. */
  readonly maxCandidates?: number
}

/** Read the newest usable catalog from the WorkBuddy cache. */
export function readWorkBuddyCatalog(options: WorkBuddyCatalogOptions = {}): readonly WorkBuddyCatalogEntry[] {
  return usableCatalogOf(options)?.models ?? []
}

/** The file one read actually used, with its entries. */
function usableCatalogOf(options: WorkBuddyCatalogOptions): { readonly path: string; readonly models: readonly WorkBuddyCatalogEntry[] } | undefined {
  const candidates = options.cacheFile === undefined
    ? candidatesOf(options.cacheDir ?? join(homedir(), ".workbuddy", "cache"), options.maxCandidates ?? 3)
    : [options.cacheFile]
  for (const path of candidates) {
    const models = readCatalogFile(path)
    if (models.length > 0) return { path, models }
  }
  return undefined
}

/**
 * Fingerprint the catalog source by the newest cache file's modification time,
 * so a fresh snapshot is read without waiting for a TTL to expire.
 * @param options - same cache options the catalog read uses.
 * @returns the modification time as a string, or `undefined` when no file exists.
 */
export function workbuddyCatalogRevision(options: WorkBuddyCatalogOptions = {}): string | undefined {
  // Fingerprint the file the read would use, not merely the newest one: a
  // fallback file can change while the newest stays unreadable.
  const used = usableCatalogOf(options)?.path
  if (used === undefined) return undefined
  try {
    return String(statSync(used).mtimeMs)
  } catch {
    return undefined
  }
}

/**
 * Models whose image input this channel has actually delivered.
 *
 * Measured 2027-01-02 from the 47 chat models in the App cache: the listed
 * models read a seven-segment digit from an image; deepseek-v3-2-volc and
 * glm-5.0-turbo refused the image, and models answering service-not-found or
 * deprecated stayed text-only. A model outside this list keeps `["text"]`:
 * the engine then projects images to placeholder text instead of sending
 * bytes the endpoint would refuse.
 */
export const WORKBUDDY_VISION_MEASURED: ReadonlySet<string> = new Set([
  "balanced-model",
  "deep-model",
  "deepseek-v4-flash",
  "deepseek-v4-pro",
  "deepseek-v4.1-flash",
  "deepseek-v4.1-flash-paid",
  "fast-model",
  "glm-5.3",
  "glm-5.3-flash",
  "glm-5.3-flash-paid",
  "glm-5.3-flashx",
  "glm-5.4",
  "hy4.1-flash",
  "hy4.1-flash-paid",
  "hy4ctrl",
  "hy4std",
  "kimi-k2.5",
  "kimi-k2.8-preview",
  "kimi-k3-2",
  "kimi-k3.1-pro",
  "kimi-k3.1-pro-highspeed",
  "kimi-k3.2-flash",
  "mimo-v2.6-pro",
  "minimax-m3.1-flash",
  "minimax-m4",
  "minimax-m4-highspeed",
  "qwen4-max",
  "step-5",
])

/** Normalize catalog entries into agent model facts. */
export function workbuddyModels(entries: readonly WorkBuddyCatalogEntry[]): readonly AgentModel[] {
  const models: AgentModel[] = []
  for (const entry of entries) {
    const id = stringOf(entry.id)
    if (id === undefined) continue
    const name = stringOf(entry.name) ?? id
    const creditMultiplier = multiplierOf(entry.credits)
    models.push({
      id,
      name,
      ...(effectiveContextOf(entry) === undefined ? {} : { contextWindow: effectiveContextOf(entry) }),
      ...(positiveInteger(entry.maxOutputTokens) === undefined
        ? {}
        : { maxTokens: positiveInteger(entry.maxOutputTokens) }),
      ...(creditMultiplier === undefined ? {} : { creditMultiplier }),
      inputModalities: advertisedModalities(WORKBUDDY_VISION_MEASURED.has(id), true),
      toolCall: true,
      parallelToolCalls: true,
      ...(reasoningOf(entry.reasoning) === undefined ? {} : { reasoning: reasoningOf(entry.reasoning) }),
    })
  }
  return models
}

/** Whether one entry can serve an agent chat request. */
export function isChatModel(entry: WorkBuddyCatalogEntry): boolean {
  const id = stringOf(entry.id)
  if (id === undefined) return false
  if (/^(completion-|nes-|enhance-)/.test(id)) return false
  if (entry.credits === null || entry.credits === undefined || entry.credits === "") return false
  return entry.supportsToolCall === true
}

/** Maximum supported context: largest supported length, else defaultLength, never above maxInputTokens. */
export function effectiveContextOf(entry: WorkBuddyCatalogEntry): number | undefined {
  const hard = positiveInteger(entry.maxInputTokens)
  const declared = entry.contextWindow
  let picked: number | undefined
  if (declared !== null && typeof declared === "object") {
    const lengths = Reflect.get(declared, "supportedLengths")
    if (Array.isArray(lengths)) {
      const values = lengths.map(positiveInteger).filter((value): value is number => value !== undefined)
      if (values.length > 0) picked = Math.max(...values)
    }
    if (picked === undefined) picked = positiveInteger(Reflect.get(declared, "defaultLength"))
  }
  if (picked === undefined) return hard
  return hard === undefined ? picked : Math.min(picked, hard)
}

function candidatesOf(dir: string, max: number): readonly string[] {
  if (!existsSync(dir)) return []
  try {
    return readdirSync(dir)
      .filter((name) => name.startsWith("acc-product-config-v3") && name.endsWith(".json"))
      .map((name) => {
        const path = join(dir, name)
        return { path, mtime: statSync(path).mtimeMs }
      })
      .sort((left, right) => right.mtime - left.mtime)
      .slice(0, max)
      .map((entry) => entry.path)
  } catch {
    return []
  }
}

function readCatalogFile(path: string): readonly WorkBuddyCatalogEntry[] {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>
    const models = parsed.models
    if (!Array.isArray(models)) return []
    const selectable = cliModelsOf(parsed)
    return models.filter((entry): entry is WorkBuddyCatalogEntry => (
      entry !== null
      && typeof entry === "object"
      && isChatModel(entry)
      && (selectable === undefined || selectable.has(String((entry as { id?: unknown }).id)))
    ))
  } catch {
    return []
  }
}

/** Model ids the App's `cli` agent offers in its picker, when the snapshot declares them. */
function cliModelsOf(parsed: Record<string, unknown>): ReadonlySet<string> | undefined {
  const agents = parsed.agents
  if (!Array.isArray(agents)) return undefined
  const cli = agents.find((agent) => agent !== null && typeof agent === "object" && Reflect.get(agent, "name") === "cli")
  const models = cli !== null && typeof cli === "object" ? Reflect.get(cli, "models") : undefined
  if (!Array.isArray(models)) return undefined
  const ids = models.filter((value): value is string => typeof value === "string" && value.trim() !== "")
  return ids.length === 0 ? undefined : new Set(ids)
}

function reasoningOf(raw: unknown): EffortMapping | undefined {
  if (raw === null || typeof raw !== "object") return undefined
  const list = Reflect.get(raw, "supportedEfforts")
  const efforts: AgentEffort[] = []
  if (Array.isArray(list)) {
    for (const value of list) {
      if (typeof value !== "string" || value.trim() === "") continue
      efforts.push({ id: value, name: value, wire: value })
    }
  }
  let fixed: string | undefined
  if (efforts.length === 0) {
    fixed = stringOf(Reflect.get(raw, "effort"))
    if (fixed === undefined) return undefined
    efforts.push({ id: fixed, name: fixed, wire: fixed })
  }
  const declared = stringOf(Reflect.get(raw, "defaultEffort")) ?? fixed
  return {
    efforts,
    ...(declared !== undefined && efforts.some((effort) => effort.id === declared)
      ? { defaultEffort: declared }
      : {}),
  }
}

function positiveInteger(value: unknown): number | undefined {
  const number = Number(value)
  return Number.isInteger(number) && number > 0 ? number : undefined
}

/** Read the credit multiplier from a `x0.21` string or a plain number. */
function multiplierOf(value: unknown): number | undefined {
  if (typeof value === "number") return Number.isFinite(value) && value >= 0 ? value : undefined
  if (typeof value !== "string") return undefined
  const match = /\d+(?:\.\d+)?/.exec(value)
  if (match === null) return undefined
  const parsed = Number(match[0])
  return Number.isFinite(parsed) ? parsed : undefined
}

function stringOf(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined
}
