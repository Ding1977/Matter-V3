/**
 * Reasoning-effort vocabulary shared by every vendor upstream.
 *
 * The request side uses one stable id; the vendor wire value stays in the
 * mapping table. Unsupported explicit ids fail before provider I/O instead of
 * being silently clamped or aliased.
 *
 * @module @matter/llm-agent/effort
 */

import { ReasoningEffortId } from "@deepseek-ai/dsh-llm"
import type { LlmModelReasoningInfo } from "@deepseek-ai/dsh-llm"
import type { AgentEffort, AgentModel, AgentUpstream, EffortMapping } from "./contract.ts"
import { AgentFailureError } from "./failure.ts"

/** Validate one effort mapping before registration. */
export function validateEffortMapping(mapping: EffortMapping, path: string): string[] {
  const errors: string[] = []
  if (mapping.defaultEffort !== undefined && !mapping.efforts.some((effort) => effort.id === mapping.defaultEffort)) {
    errors.push(`${path}: defaultEffort ${JSON.stringify(mapping.defaultEffort)} is not listed`)
  }
  const ids = new Set<string>()
  for (const effort of mapping.efforts) {
    if (effort.id.trim() === "") errors.push(`${path}: effort id must be non-empty`)
    if (effort.name.trim() === "") errors.push(`${path}: effort ${JSON.stringify(effort.id)} needs a name`)
    if (ids.has(effort.id)) errors.push(`${path}: duplicate effort ${JSON.stringify(effort.id)}`)
    ids.add(effort.id)
  }
  return errors
}

/** Return the mapping one model uses: its own override, otherwise the upstream default. */
export function effortForModel(upstream: AgentUpstream, model: AgentModel): EffortMapping {
  return model.reasoning ?? upstream.efforts
}

/** Resolve one requested effort id to its vendor wire value. */
export function resolveEffort(mapping: EffortMapping, requested?: string): AgentEffort | undefined {
  if (requested === undefined) {
    return mapping.efforts.find((effort) => effort.id === mapping.defaultEffort)
  }
  const effort = mapping.efforts.find((candidate) => candidate.id === requested)
  if (effort === undefined) {
    throw new AgentFailureError({
      code: "UNSUPPORTED_REASONING_EFFORT",
      message: `reasoning effort ${JSON.stringify(requested)} is not offered`,
    })
  }
  return effort
}

/** Project one mapping into the DSH exact-model reasoning vocabulary. */
export function toReasoningInfo(mapping: EffortMapping): LlmModelReasoningInfo | undefined {
  if (mapping.efforts.length === 0) return undefined
  return {
    efforts: mapping.efforts.map((effort) => ({ id: ReasoningEffortId(effort.id), name: effort.name })),
    ...(mapping.defaultEffort === undefined ? {} : { defaultEffort: ReasoningEffortId(mapping.defaultEffort) }),
  }
}
