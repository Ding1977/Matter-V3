/**
 * Pre-registration validation for upstreams, models, and catalogs.
 *
 * Validation returns diagnostics instead of throwing so a host can report
 * every repairable problem in one pass. Retry-policy resolution still throws
 * because an invalid policy cannot be represented safely.
 *
 * @module @matter/llm-agent/validate
 */

import type { AgentModel, AgentUpstream } from "./contract.ts"
import { validateEffortMapping } from "./effort.ts"
import { validateFailureTable } from "./failure.ts"
import { resolveAgentRetryPolicy } from "./retry.ts"

/** Validate one model fact before it reaches a catalog. */
export function validateAgentModel(model: AgentModel, path: string): string[] {
  const errors: string[] = []
  if (model.id.trim() === "") errors.push(`${path}: model id must be non-empty`)
  if (model.name.trim() === "") errors.push(`${path}: model ${JSON.stringify(model.id)} needs a name`)
  if (model.contextWindow !== undefined
    && (!Number.isInteger(model.contextWindow) || model.contextWindow <= 0)) {
    errors.push(`${path}: contextWindow must be a positive integer`)
  }
  if (model.maxTokens !== undefined && (!Number.isInteger(model.maxTokens) || model.maxTokens <= 0)) {
    errors.push(`${path}: maxTokens must be a positive integer`)
  }
  if (model.inputModalities !== undefined) {
    const seen = new Set<string>()
    for (const modality of model.inputModalities) {
      if (modality.trim() === "") errors.push(`${path}: empty input modality`)
      if (seen.has(modality)) errors.push(`${path}: duplicate input modality ${JSON.stringify(modality)}`)
      seen.add(modality)
    }
  }
  if (model.reasoning !== undefined) {
    errors.push(...validateEffortMapping(model.reasoning, `${path}: reasoning`))
  }
  if (model.creditMultiplier !== undefined
    && (!Number.isFinite(model.creditMultiplier) || model.creditMultiplier < 0)) {
    errors.push(`${path}: creditMultiplier must be a non-negative number`)
  }
  return errors
}

/** Validate one upstream before it may be registered. */
export function validateAgentUpstream(upstream: AgentUpstream): string[] {
  const errors: string[] = []
  const path = `llm-agent:${upstream.id}`
  if (upstream.id.trim() === "") errors.push(`${path}: upstream id must be non-empty`)
  if (upstream.displayName.trim() === "") errors.push(`${path}: displayName must be non-empty`)
  if (upstream.identity.id.trim() === "") errors.push(`${path}: identity.id must be non-empty`)
  if (upstream.identity.displayName.trim() === "") errors.push(`${path}: identity.displayName must be non-empty`)
  if (upstream.identity.vendor.trim() === "") errors.push(`${path}: identity.vendor must be non-empty`)
  if (upstream.transport !== "in-process"
    && upstream.transport !== "spawn-stdio"
    && upstream.transport !== "local-http"
    && upstream.transport !== "file-bridge") {
    errors.push(`${path}: unknown transport ${JSON.stringify(upstream.transport)}`)
  }
  if (upstream.capabilities.toolExecution !== "upstream" && upstream.capabilities.toolExecution !== "host") {
    errors.push(`${path}: toolExecution must be upstream or host`)
  }
  if (upstream.capabilities.images && !upstream.images.supportsImages) {
    errors.push(`${path}: capabilities.images requires images.supportsImages`)
  }
  if (upstream.pool.size < 1) errors.push(`${path}: account pool needs at least one account`)
  if (upstream.pool.accounts().length !== upstream.pool.size) {
    errors.push(`${path}: pool size must match the account list`)
  }
  if (upstream.failures.provider !== upstream.id) {
    errors.push(`${path}: failure table provider must equal the upstream id`)
  }
  errors.push(...validateFailureTable(upstream.failures))
  errors.push(...validateEffortMapping(upstream.efforts, `${path}: efforts`))
  try {
    resolveAgentRetryPolicy(upstream)
  } catch (error) {
    errors.push(error instanceof Error ? error.message : String(error))
  }
  return errors
}

/** Validate one observed catalog against its upstream capabilities. */
export function validateAgentCatalog(upstream: AgentUpstream, models: readonly AgentModel[]): string[] {
  const errors: string[] = []
  const path = `llm-agent:${upstream.id}:catalog`
  if (models.length === 0) return [`${path}: catalog is empty`]
  const ids = new Set<string>()
  for (const model of models) {
    errors.push(...validateAgentModel(model, `${path}:${model.id}`))
    if (ids.has(model.id)) errors.push(`${path}: duplicate model ${JSON.stringify(model.id)}`)
    ids.add(model.id)
    if (model.toolCall && !upstream.capabilities.tools) {
      errors.push(`${path}:${model.id}: model accepts tools but the upstream does not declare them`)
    }
    if (model.images === true && !upstream.capabilities.images) {
      errors.push(`${path}:${model.id}: model accepts images but the upstream does not declare them`)
    }
    if (model.reasoning !== undefined && !upstream.capabilities.reasoning) {
      errors.push(`${path}:${model.id}: model exposes reasoning but the upstream does not declare it`)
    }
  }
  return errors
}
