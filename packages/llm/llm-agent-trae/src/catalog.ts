/**
 * Trae CN system-model catalog from the local IDE state database.
 *
 * The IDE already stores the models it can route in `state.vscdb`; reading
 * that database read-only is more reliable than interrogating an undocumented
 * listing endpoint. BYOK rows (`provider//model`) and rows without a billing
 * level are excluded.
 *
 * @module @matter/llm-agent-trae/catalog
 */

import { existsSync } from "node:fs"
import { DatabaseSync } from "node:sqlite"
import { advertisedModalities, type AgentEffort, type AgentModel, type EffortMapping } from "@matter/llm-agent"
import { traeTokenCost } from "./prices.ts"

/** One raw `chat_v3` catalog entry. */
export interface TraeCatalogEntry {
  /** Upstream `config_name` accepted by the chat endpoint. */
  readonly name?: unknown
  /** Series display name; not unique. */
  readonly display_name?: unknown
  /** Billing level; `null` marks a BYOK row. */
  readonly fee_model_level?: unknown
  /** Context tiers keyed by tier name. */
  readonly context_window_size?: unknown
  /** Output cap. */
  readonly max_tokens?: unknown
  /** Whether the model accepts visual input. */
  readonly multimodal?: unknown
  /** Reasoning configuration. */
  readonly reasoning_effort_config?: unknown
}

const TRAE_EFFORT_WIRE: Readonly<Record<string, string>> = {
  low: "light",
  high: "high",
  max: "extra_high",
}

const TRAE_EFFORT_DEFAULT: Readonly<Record<string, string>> = {
  light: "low",
  high: "high",
  extra_high: "max",
}

/**
 * Groups the App has used for the chat model list, newest first. The App
 * renamed `chat_v3` to the solo-agent groups and kept both lists in the
 * database; the solo-agent list is the current one, so it wins, and the legacy
 * `chat_v3` group stays as a fallback. An unknown rename must not empty the
 * route, so the reader walks the list and takes the first populated group.
 */
export const TRAE_CATALOG_GROUPS = ["solo_agent", "solo_agent_remote", "chat_v3"] as const

/**
 * Read the chat model list from the Trae `state.vscdb`, read-only.
 * @param dbPath - App state database.
 * @param group - explicit group name, or candidate groups in preference order.
 * @returns system-model entries of the first populated candidate.
 */
export function readTraeCatalog(dbPath: string, group?: string | readonly string[]): readonly TraeCatalogEntry[] {
  const candidates = typeof group === "string" ? [group] : group ?? TRAE_CATALOG_GROUPS
  if (!existsSync(dbPath)) return []
  let db: DatabaseSync | undefined
  try {
    db = new DatabaseSync(dbPath, { readOnly: true })
    const rows = db.prepare("SELECT key, value FROM ItemTable").all() as { key: string; value: string }[]
    // Group preference wins over row order: the App may keep the preferred
    // group in either of the two rows.
    for (const candidate of candidates) {
      for (const row of rows) {
        if (!row.key.endsWith("_AI.agent.model.model_list_map") && !row.key.endsWith(":AI.agent.model.model_list_map")) continue
        const parsed = JSON.parse(row.value) as Record<string, unknown>
        const entries = parsed[candidate]
        if (!Array.isArray(entries)) continue
        const models = entries.filter((entry): entry is TraeCatalogEntry => isSystemModel(entry))
        if (models.length > 0) return models
      }
    }
    return []
  } catch {
    return []
  } finally {
    db?.close()
  }
}

/** Whether one entry is a system model rather than a BYOK row. */
export function isSystemModel(entry: unknown): entry is TraeCatalogEntry {
  if (entry === null || typeof entry !== "object") return false
  const name = Reflect.get(entry, "name")
  if (typeof name !== "string" || name === "") return false
  if (name.includes("//")) return false
  return Reflect.get(entry, "fee_model_level") !== null && Reflect.get(entry, "fee_model_level") !== undefined
}

/** Normalize system entries into agent model facts. */
export function traeModels(entries: readonly TraeCatalogEntry[]): readonly AgentModel[] {
  const labels = new Map<string, number>()
  for (const entry of entries) {
    const label = stringOf(entry.display_name) ?? stringOf(entry.name) ?? ""
    labels.set(label, (labels.get(label) ?? 0) + 1)
  }
  const models: AgentModel[] = []
  for (const entry of entries) {
    const id = stringOf(entry.name)
    if (id === undefined) continue
    const series = stringOf(entry.display_name) ?? id
    const name = (labels.get(series) ?? 0) > 1 ? id : series
    const reasoning = reasoningOf(entry.reasoning_effort_config)
    const contextWindow = contextWindowOf(entry)
    const maxTokens = positiveInteger(entry.max_tokens)
    const cost = traeTokenCost(id)
    models.push({
      id,
      name,
      ...(contextWindow === undefined ? {} : { contextWindow }),
      ...(maxTokens === undefined ? {} : { maxTokens }),
      ...(cost === undefined ? {} : { cost }),
      // The channel sends image parts, so the engine may release images for a
      // model the catalog marks multimodal; everything else stays text-only.
      inputModalities: advertisedModalities(entry.multimodal === true, true),
      toolCall: true,
      parallelToolCalls: true,
      ...(reasoning === undefined ? {} : { reasoning }),
    })
  }
  return models
}

/** Map one request-side effort id to Trae's wire spelling. */
export function traeWireEffort(id: string): string {
  return TRAE_EFFORT_WIRE[id] ?? id
}

function reasoningOf(raw: unknown): EffortMapping | undefined {
  if (raw === null || typeof raw !== "object") return undefined
  if (Reflect.get(raw, "support_thinking") !== true) return undefined
  const options = Reflect.get(raw, "options")
  if (!Array.isArray(options)) return undefined
  const efforts: AgentEffort[] = []
  for (const option of options) {
    if (typeof option !== "string") continue
    const id = TRAE_EFFORT_DEFAULT[option] ?? option
    efforts.push({ id, name: id, wire: option })
  }
  if (efforts.length === 0) return undefined
  const defaultWire = Reflect.get(raw, "default_level")
  const defaultEffort = typeof defaultWire === "string"
    ? TRAE_EFFORT_DEFAULT[defaultWire] ?? defaultWire
    : undefined
  return {
    efforts,
    ...(defaultEffort === undefined || !efforts.some((effort) => effort.id === defaultEffort)
      ? {}
      : { defaultEffort }),
  }
}

function contextWindowOf(entry: TraeCatalogEntry): number | undefined {
  const raw = entry.context_window_size
  if (raw !== null && typeof raw === "object") {
    const max = Reflect.get(raw, "max")
    if (Array.isArray(max)) {
      const sizes = max.map(positiveInteger).filter((size): size is number => size !== undefined)
      if (sizes.length > 0) return Math.max(...sizes)
    }
    const fallback = positiveInteger(Reflect.get(raw, "default"))
    if (fallback !== undefined) return fallback
  }
  return undefined
}

function positiveInteger(value: unknown): number | undefined {
  const number = Number(value)
  return Number.isInteger(number) && number > 0 ? number : undefined
}

function stringOf(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined
}
