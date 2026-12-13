/**
 * Qoder HTTP and stream failure shapes.
 *
 * Status codes select the neutral DSH code here; the shared failure table
 * decides retry and account disposition. Human text is diagnostic only.
 *
 * @module @matter/llm-agent-qoder/errors
 */

import { AgentFailureError } from "@matter/llm-agent"

/** Map one non-success HTTP response to a typed Qoder failure. */
export function httpFailure(status: number, body: string, operation: string): AgentFailureError {
  const detail = body.replace(/\s+/g, " ").slice(0, 200)
  const message = detail === "" ? `Qoder ${operation} failed with HTTP ${status}` : `Qoder ${operation} failed with HTTP ${status}: ${detail}`
  return new AgentFailureError({
    code: status === 401 || status === 403
      ? "AUTH"
      : status === 402
        ? "ACCOUNT_QUOTA"
        : status === 429
          ? "RATE_LIMIT"
          : status >= 500
            ? `HTTP_${status}`
            : "INVALID_REQUEST",
    message,
    status,
    providerCode: `HTTP_${status}`,
  })
}

/** Map one upstream in-band error object to a typed failure. */
export function streamFailure(text: string): AgentFailureError {
  const quota = /agent_router|flow nodes found for router|quota/i.test(text)
  return new AgentFailureError({
    code: quota ? "ACCOUNT_QUOTA" : "UNKNOWN",
    message: quota
      ? `Qoder reported an account quota failure: ${text}`
      : `Qoder stream error: ${text}`,
    ...(quota ? { providerCode: "agent_router" } : {}),
  })
}
