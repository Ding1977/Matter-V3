/**
 * Retry-policy resolution for one agent upstream.
 *
 * A normal policy must name its retryable codes explicitly and every named
 * code must also be marked retryable in the failure table. This keeps a new
 * vendor error from becoming retryable by accident.
 *
 * @module @matter/llm-agent/retry
 */

import { resolveRetryPolicy } from "@deepseek-ai/dsh-llm"
import type { ResolvedRetryPolicy } from "@deepseek-ai/dsh-llm"
import type { AgentUpstream } from "./contract.ts"
import { isRetryChoice } from "./failure.ts"

/** Validate and resolve the retry policy owned by one upstream. */
export function resolveAgentRetryPolicy(upstream: AgentUpstream): ResolvedRetryPolicy {
  const policy = resolveRetryPolicy(upstream.retryPolicy, `llm-agent:${upstream.id}`)
  if (policy.mode !== "normal") return policy
  if (policy.retryableCodes.length === 0) {
    throw new Error(`llm-agent:${upstream.id}: normal retry policy needs explicit retryableCodes`)
  }
  for (const code of policy.retryableCodes) {
    if (!isRetryChoice(code)) {
      throw new Error(`llm-agent:${upstream.id}: ${code} is not a retry choice`)
    }
    const rule = upstream.failures.rules.find((candidate) => candidate.code === code && candidate.retryable)
    if (rule === undefined) {
      throw new Error(`llm-agent:${upstream.id}: ${code} is not marked retryable in the failure table`)
    }
  }
  return policy
}
