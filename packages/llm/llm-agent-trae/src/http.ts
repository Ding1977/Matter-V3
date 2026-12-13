/**
 * Request cancellation helper shared by Trae HTTP calls.
 *
 * @module @matter/llm-agent-trae/http
 */

/** Combine caller cancellation with one request timeout. */
export function signalWithTimeout(signal: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs)
  return signal === undefined ? timeout : AbortSignal.any([signal, timeout])
}
