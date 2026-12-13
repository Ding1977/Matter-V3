/**
 * Trae HTTP and in-band failure shapes.
 *
 * Trae reports business failures inside HTTP 200 as `event:error` frames.
 * The numeric upstream code selects the neutral DSH code here; the shared
 * failure table decides retry and account disposition.
 *
 * @module @matter/llm-agent-trae/errors
 */

import { AgentFailureError } from "@matter/llm-agent"

/** Map one non-success HTTP response to a typed Trae failure. */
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
    message: detail === "" ? `Trae ${operation} failed with HTTP ${status}` : `Trae ${operation} failed with HTTP ${status}: ${detail}`,
    status,
    providerCode: `HTTP_${status}`,
  })
}

/** Map one in-band `event:error` payload to a typed failure. */
export function streamFailure(data: unknown): AgentFailureError {
  const code = data !== null && typeof data === "object" ? Reflect.get(data, "code") : undefined
  const message = data !== null && typeof data === "object"
    ? Reflect.get(data, "message") ?? Reflect.get(data, "error")
    : undefined
  const text = typeof message === "string" && message !== "" ? message : `upstream error ${String(code)}`
  const numeric = Number(code)
  return new AgentFailureError({
    code: numeric === 1001
      ? "AUTH"
      : numeric === 4011
        ? "RATE_LIMIT"
        : numeric === 4001
          ? "INVALID_REQUEST"
          : numeric === 4023
            ? "SERVER"
            : "UNKNOWN",
    message: text,
    ...(Number.isFinite(numeric) ? { providerCode: `TRAE_${String(numeric)}` } : {}),
  })
}
