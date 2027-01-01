/**
 * Pure display and fingerprint helpers shared by every catalog consumer.
 *
 * @module @matter/llm-catalog-kit/normalize
 */

import { createHash } from "node:crypto"
import type { CatalogModel } from "./types.ts"

/** Deterministic JSON for hashing: object keys sorted, `undefined` omitted. */
function stableValue(value: unknown): unknown {
  if (value === undefined) return undefined
  if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return value
  }
  if (Array.isArray(value)) return value.map(stableValue)
  if (typeof value === "object") {
    const record = value as Record<string, unknown>
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(record).sort()) {
      const next = stableValue(record[key])
      if (next !== undefined) out[key] = next
    }
    return out
  }
  throw new Error(`cannot hash a ${typeof value} value`)
}

/** Stable JSON string for content hashing. */
export function stableStringify(value: unknown): string {
  return JSON.stringify(stableValue(value)) ?? "null"
}

/** Short display name: strip a vendor prefix and collapse whitespace. */
export function displayNameOf(name: string, id: string): string {
  const trimmed = name.trim()
  if (trimmed.length === 0) return id
  const colon = trimmed.indexOf(": ")
  const withoutVendor = colon > 0 ? trimmed.slice(colon + 2) : trimmed
  const slash = /^[a-z0-9][a-z0-9._-]*\/(.+)$/.exec(withoutVendor)
  const candidate = slash?.[1] ?? withoutVendor
  const collapsed = candidate.trim().replace(/\s+/g, " ")
  return collapsed.length > 0 ? collapsed : id
}

/**
 * Display badge derived from catalog facts. An explicit badge wins; otherwise
 * the upstream name is read for a tier word. The name is never rewritten.
 * @param model - upstream name plus any explicit badge.
 * @returns the badge to render, or undefined when the model carries no tier.
 */
export function modelBadgeOf(model: Pick<CatalogModel, "name" | "badge">): CatalogModel["badge"] | undefined {
  if (model.badge !== undefined) {
    const text = model.badge.text.trim()
    if (text.length === 0) return undefined
    return { text: text.charAt(0).toUpperCase() + text.slice(1), tone: model.badge.tone }
  }
  if (/\bfree\b/i.test(model.name)) return { text: "Free", tone: "success" }
  if (/\bcontributor\b/i.test(model.name)) return { text: "Contributor", tone: "info" }
  if (/\b(preview|exp)\b/i.test(model.name)) return { text: "Preview", tone: "neutral" }
  return undefined
}

/** Stable digest of the facts that must invalidate a snapshot when they change. */
export function factsHashOf(model: Omit<CatalogModel, "factsHash">): string {
  const facts = {
    provider: model.provider,
    id: model.id,
    upstreamId: model.upstreamId,
    name: model.name,
    displayName: model.displayName,
    description: model.description,
    family: model.family,
    type: model.type,
    releaseDate: model.releaseDate,
    api: model.api,
    baseUrl: model.baseUrl,
    contextWindow: model.contextWindow,
    inputLimit: model.inputLimit,
    maxTokens: model.maxTokens,
    inputModalities: model.inputModalities,
    outputModalities: model.outputModalities,
    toolCall: model.toolCall,
    freeformInput: model.freeformInput,
    reasoning: model.reasoning,
    cost: model.cost,
    offer: model.offer,
    badge: model.badge,
    compat: model.compat,
  }
  return createHash("sha256").update(stableStringify(facts)).digest("hex")
}

/** Fill {@link CatalogModel.factsHash} from the model's own facts. */
export function withFactsHash(model: Omit<CatalogModel, "factsHash">): CatalogModel {
  return { ...model, factsHash: factsHashOf(model) }
}
