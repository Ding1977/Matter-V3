/**
 * Merge several source snapshots into one catalog and diff it against stored
 * model state. Membership is a union; fields keep the highest-priority source.
 *
 * @module @matter/llm-catalog/merge
 */

import { createHash } from "node:crypto"
import {
  stableStringify,
  withFactsHash,
  type CatalogModel,
  type CatalogProviderFacts,
  type CatalogSnapshot,
  type CatalogSourceId,
} from "@matter/llm-catalog-kit"
import type { ModelState } from "./types.ts"

const SOURCE_PRIORITY: Readonly<Record<CatalogSourceId, number>> = {
  manual: 5,
  "pi-ai": 4,
  "models.dev": 3,
  registry: 2,
  live: 1,
}

/** Prefer the already-selected value, then the incoming one. */
function prefer<T>(first: T | undefined, second: T | undefined): T | undefined {
  return first === undefined ? second : first
}

/** Merge one lower-priority model into the current higher-priority model. */
function mergeModel(current: CatalogModel, incoming: CatalogModel): CatalogModel {
  const merged = {
    provider: current.provider,
    id: current.id,
    upstreamId: prefer(current.upstreamId, incoming.upstreamId),
    name: prefer(current.name, incoming.name) ?? current.id,
    displayName: prefer(current.displayName, incoming.displayName) ?? current.id,
    description: prefer(current.description, incoming.description),
    family: prefer(current.family, incoming.family),
    type: prefer(current.type, incoming.type) ?? "chat",
    releaseDate: prefer(current.releaseDate, incoming.releaseDate),
    api: prefer(current.api, incoming.api),
    baseUrl: prefer(current.baseUrl, incoming.baseUrl),
    contextWindow: prefer(current.contextWindow, incoming.contextWindow),
    inputLimit: prefer(current.inputLimit, incoming.inputLimit),
    maxTokens: prefer(current.maxTokens, incoming.maxTokens),
    inputModalities: prefer(current.inputModalities, incoming.inputModalities),
    outputModalities: prefer(current.outputModalities, incoming.outputModalities),
    toolCall: prefer(current.toolCall, incoming.toolCall),
    freeformInput: prefer(current.freeformInput, incoming.freeformInput),
    reasoning: prefer(current.reasoning, incoming.reasoning),
    cost: prefer(current.cost, incoming.cost),
    offer: prefer(current.offer, incoming.offer),
    badge: prefer(current.badge, incoming.badge),
    compat: prefer(current.compat, incoming.compat),
    source: current.source,
  }
  return withFactsHash(merged)
}

/** Merged catalog for one provider. */
export interface MergedCatalog {
  /** Normalized models, sorted by id. */
  readonly models: readonly CatalogModel[]
  /** Provider facts from the highest-priority source that supplied them. */
  readonly providerFacts?: CatalogProviderFacts
  /** Content digest of the merged membership and facts. */
  readonly version: string
}

/**
 * Merge one provider's successful snapshots.
 * @param provider - canonical provider id.
 * @param snapshots - successful snapshots, in any order.
 * @returns merged models, provider facts, and a content version.
 */
export function mergeSnapshots(provider: string, snapshots: readonly CatalogSnapshot[]): MergedCatalog {
  const ordered = [...snapshots].sort((left, right) => SOURCE_PRIORITY[right.source] - SOURCE_PRIORITY[left.source])
  const byId = new Map<string, CatalogModel>()
  let providerFacts: CatalogProviderFacts | undefined
  for (const snapshot of ordered) {
    providerFacts = providerFacts ?? snapshot.providerFacts
    for (const model of snapshot.models) {
      const current = byId.get(model.id)
      byId.set(model.id, current === undefined ? model : mergeModel(current, model))
    }
  }
  const models = [...byId.values()].sort((left, right) => left.id.localeCompare(right.id))
  const version = createHash("sha256")
    .update(stableStringify({ provider, facts: models.map((model) => model.factsHash) }))
    .digest("hex")
  return {
    models,
    ...(providerFacts === undefined ? {} : { providerFacts }),
    version,
  }
}

/** Model diff for one sync. */
export interface ModelDiff {
  /** Next model states. */
  readonly rows: readonly ModelState[]
  /** Newly observed models. */
  readonly created: number
  /** Models whose facts changed. */
  readonly updated: number
  /** Models confirmed gone this round. */
  readonly gone: number
}

/**
 * Diff merged catalog facts against stored state.
 * @param previous - current model states.
 * @param merged - merged catalog for this sync.
 * @param at - observation timestamp.
 * @param allowGone - whether absent models may advance toward `gone`.
 * @returns next states and created/updated/gone counts.
 */
export function diffModelStates(
  previous: readonly ModelState[],
  merged: readonly CatalogModel[],
  at: string,
  allowGone: boolean,
): ModelDiff {
  const before = new Map(previous.map((row) => [row.model, row]))
  const seen = new Set<string>()
  const rows: ModelState[] = []
  let created = 0
  let updated = 0
  for (const model of merged) {
    seen.add(model.id)
    const prior = before.get(model.id)
    if (prior === undefined) created += 1
    if (prior !== undefined && prior.factsHash !== model.factsHash) updated += 1
    rows.push({
      provider: model.provider,
      model: model.id,
      status: "known",
      source: model.source,
      firstSeenAt: prior?.firstSeenAt ?? at,
      lastSeenAt: at,
      factsHash: model.factsHash,
      facts: model,
      inCatalog: true,
      served: prior?.served ?? true,
      misses: 0,
      ...(!prior?.appliedVersion ? {} : { appliedVersion: prior.appliedVersion }),
    })
  }
  let gone = 0
  for (const prior of previous) {
    if (seen.has(prior.model)) continue
    if (!allowGone) {
      rows.push(prior)
      continue
    }
    const misses = prior.misses + 1
    if (misses >= 2 && prior.status !== "gone") gone += 1
    const nextStatus = misses >= 2 ? "gone" : prior.status
    rows.push({
      ...prior,
      status: nextStatus,
      inCatalog: nextStatus !== "gone",
      served: nextStatus === "gone" ? false : prior.served,
      misses,
    })
  }
  return { rows, created, updated, gone }
}
