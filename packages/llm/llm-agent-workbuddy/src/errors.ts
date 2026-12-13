/**
 * WorkBuddy HTTP and in-band failure shapes.
 *
 * `11128` is the upstream's unapproved-channel rejection. It is surfaced as
 * an invalid request with a stable provider code so the adapter can fail loud
 * rather than silently retry.
 *
 * @module @matter/llm-agent-workbuddy/errors
 */

import { AgentFailureError } from "@matter/llm-agent"

/** Map one non-success HTTP response to a typed failure. */
export function httpFailure(status: number, body: string, operation: string): AgentFailureError {
  const detail = body.replace(/\s+/g, " ").slice(0, 200)
  return new AgentFailureError({
    code: status === 401 || status === 403
      ? "AUTH"
      : status === 429
        ? "RATE_LIMIT"
        : status >= 500
          ? `HTTP_${status}`
          : "INVALID_REQUEST",
    message: detail === "" ? `WorkBuddy ${operation} failed with HTTP ${status}` : `WorkBuddy ${operation} failed with HTTP ${status}: ${detail}`,
    status,
    providerCode: `HTTP_${status}`,
  })
}

/** Map one in-band error frame to a typed failure. */
export function streamFailure(message: string, data: Record<string, unknown>): AgentFailureError {
  const raw = data.code
  const code = Number(raw)
  return new AgentFailureError({
    code: code === 1001
      ? "AUTH"
      : code === 429
        ? "RATE_LIMIT"
        : "INVALID_REQUEST",
    message: code === 11128
      ? `WorkBuddy rejected the channel fingerprint (11128): ${message}`
      : message,
    ...(Number.isFinite(code) ? { providerCode: `WB_${String(code)}` } : {}),
  })
}
