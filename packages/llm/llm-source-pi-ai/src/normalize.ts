/**
 * Normalize pi-ai generated facts into the catalog shape. This is the only
 * place pi-ai field names are mapped.
 *
 * @module @dsh/llm-source-pi-ai/normalize
 */

import {
  displayNameOf,
  withFactsHash,
  type CatalogModel,
  type CatalogReasoningEffort,
  type ModelModality,
} from "@dsh/llm-catalog-kit"
import type { PiAiCatalogModel } from "./types.ts"

const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const

/** Keep only model types the catalog contract understands. */
function typeOf(value: string | undefined): CatalogModel["type"] {
  return value === "chat" || value === "image" || value === "classifier" || value === "embedding"
    || value === "realtime" || value === "transcription" || value === "video" || value === "decision"
    ? value
    : "chat"
}

/** Keep only modalities the catalog contract understands. */
function modalitiesOf(input: readonly string[] | undefined): readonly ModelModality[] | undefined {
  if (input === undefined) return undefined
  const kept = input.filter((item): item is ModelModality =>
    item === "text" || item === "image" || item === "audio" || item === "video" || item === "file")
  return kept.length === 0 ? undefined : kept
}

/** Capitalize a level id for display. */
function levelName(level: string): string {
  return level.charAt(0).toUpperCase() + level.slice(1)
}

/** Map pi-ai thinking levels to catalog efforts in escalation order. */
function reasoningOf(model: PiAiCatalogModel): CatalogModel["reasoning"] {
  if (model.reasoning !== true) return undefined
  const map = model.thinkingLevelMap
  const efforts: CatalogReasoningEffort[] = []
  if (map !== undefined) {
    for (const level of THINKING_LEVELS) {
      if (!(level in map) || map[level] === null) continue
      efforts.push({ id: level, name: levelName(level), wire: map[level] })
    }
  }
  if (efforts.length === 0) efforts.push({ id: "default", name: "Default" })
  return {
    supported: true,
    efforts,
    defaultEffort: efforts.some((effort) => effort.id === "medium") ? "medium" : efforts[0]?.id,
  }
}

/**
 * Normalize one pi-ai model.
 * @param provider - canonical provider id.
 * @param model - installed pi-ai model.
 * @returns catalog facts with a content digest.
 */
export function normalizePiAiModel(provider: string, model: PiAiCatalogModel): CatalogModel {
  const modalities = modalitiesOf(model.input)
  const reasoning = reasoningOf(model)
  return withFactsHash({
    provider,
    id: model.id,
    name: model.name,
    displayName: displayNameOf(model.name, model.id),
    type: typeOf(model.type),
    api: model.api,
    ...(model.baseUrl === undefined ? {} : { baseUrl: model.baseUrl }),
    ...(model.contextWindow === undefined ? {} : { contextWindow: model.contextWindow }),
    ...(model.maxTokens === undefined ? {} : { maxTokens: model.maxTokens }),
    ...(modalities === undefined ? {} : { inputModalities: modalities }),
    outputModalities: ["text"],
    ...(model.cost === undefined
      ? {}
      : {
          cost: {
            input: model.cost.input,
            output: model.cost.output,
            ...(model.cost.cacheRead === undefined ? {} : { cacheRead: model.cost.cacheRead }),
            ...(model.cost.cacheWrite === undefined ? {} : { cacheWrite: model.cost.cacheWrite }),
            currency: "USD",
          },
        }),
    ...(reasoning === undefined ? {} : { reasoning }),
    ...(model.compat === undefined ? {} : { compat: model.compat }),
    ...(model.family === undefined ? {} : { family: model.family }),
    ...(model.releaseDate === undefined ? {} : { releaseDate: model.releaseDate }),
    source: "pi-ai",
  })
}
