/**
 * Request timing for agent upstreams.
 *
 * One total deadline cannot describe a streamed answer: the vendor keeps
 * sending long after the headers arrive, so a total cap kills healthy long
 * generations while still letting a silent connection hang. Two bounds
 * replace it — a connect deadline that ends at the response headers, and an
 * idle watchdog that measures the gap between stream reads.
 *
 * @module @matter/llm-agent/timeout
 */

import { AgentFailureError } from "./failure.ts"

/** Default time allowed to reach the response headers, in milliseconds. */
export const DEFAULT_CONNECT_TIMEOUT_MS = 60_000

/** Default longest tolerated gap between stream reads, in milliseconds. */
export const DEFAULT_STREAM_IDLE_TIMEOUT_MS = 300_000

/** Combined timing policy owned by one upstream. */
export interface AgentTimeoutOptions {
  /** Time allowed to reach the response headers; defaults to {@link DEFAULT_CONNECT_TIMEOUT_MS}. */
  readonly connectTimeoutMs?: number
  /** Longest tolerated gap between stream reads; defaults to {@link DEFAULT_STREAM_IDLE_TIMEOUT_MS}. */
  readonly streamIdleTimeoutMs?: number
}

/** Resolved timing policy; both bounds are positive safe integers. */
export interface ResolvedAgentTimeouts {
  /** Time allowed to reach the response headers. */
  readonly connectTimeoutMs: number
  /** Longest tolerated gap between stream reads. */
  readonly streamIdleTimeoutMs: number
}

/**
 * Resolve and validate one timing policy.
 * @param options - optional overrides.
 * @returns both bounds, with defaults applied.
 * @throws RangeError when an override is not a positive safe integer.
 */
export function resolveAgentTimeouts(options: AgentTimeoutOptions = {}): ResolvedAgentTimeouts {
  return {
    connectTimeoutMs: positiveMillis(options.connectTimeoutMs, DEFAULT_CONNECT_TIMEOUT_MS, "connectTimeoutMs"),
    streamIdleTimeoutMs: positiveMillis(
      options.streamIdleTimeoutMs,
      DEFAULT_STREAM_IDLE_TIMEOUT_MS,
      "streamIdleTimeoutMs",
    ),
  }
}

/** One request's connect deadline and its release handle. */
export interface ConnectGuard {
  /** Signal for the fetch call up to and including the response headers. */
  readonly signal: AbortSignal
  /**
   * Stop the connect deadline.
   *
   * Call once the response arrives. Leaving it armed would abort the body of a
   * healthy long response, because a fetch signal covers the whole exchange.
   */
  release(): void
}

/**
 * Arm one connect deadline.
 * @param signal - caller cancellation to honour as well.
 * @param timeoutMs - connect bound.
 * @returns the combined signal and the release handle.
 */
export function connectGuard(signal: AbortSignal | undefined, timeoutMs: number): ConnectGuard {
  const controller = new AbortController()
  const timer = setTimeout(() => {
    controller.abort(new DOMException(`no response headers within ${timeoutMs}ms`, "TimeoutError"))
  }, timeoutMs)
  const combined = signal === undefined ? controller.signal : AbortSignal.any([signal, controller.signal])
  return {
    signal: combined,
    release() {
      clearTimeout(timer)
    },
  }
}

/**
 * Guard one response body with an idle watchdog.
 *
 * The watchdog restarts on every chunk, so a stream that keeps writing is
 * never cut short; only silence trips it. A tripped watchdog errors the
 * returned stream with a `TimeoutError`, which {@link normalizeAgentFailure}
 * maps to the `TIMEOUT` code.
 *
 * @param body - response body to guard.
 * @param idleTimeoutMs - longest tolerated gap between reads.
 * @returns the guarded body.
 */
export function idleGuardedBody(
  body: ReadableStream<Uint8Array>,
  idleTimeoutMs: number,
): ReadableStream<Uint8Array> {
  const reader = body.getReader()
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      let timer: ReturnType<typeof setTimeout> | undefined
      const silence = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new DOMException(`stream produced no data for ${idleTimeoutMs}ms`, "TimeoutError"))
        }, idleTimeoutMs)
      })
      try {
        const { done, value } = await Promise.race([reader.read(), silence])
        if (done) {
          controller.close()
          return
        }
        controller.enqueue(value)
      } catch (error) {
        controller.error(error)
        await reader.cancel(error).catch(() => undefined)
      } finally {
        if (timer !== undefined) clearTimeout(timer)
      }
    },
    cancel(reason) {
      return reader.cancel(reason)
    },
  })
}

/**
 * Whether one thrown value is a timeout rather than a caller cancellation.
 *
 * Node raises `TimeoutError` for an expired deadline and for an aborted
 * fetch, both as a `DOMException`. A caller cancellation wins: when the
 * caller's signal is already aborted, the outcome is `ABORTED`, not `TIMEOUT`.
 * @param error - thrown value.
 * @param signal - caller signal, used to tell cancellation apart.
 * @returns whether this is a timeout.
 */
export function isTimeoutError(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted === true) return false
  return error instanceof Error && error.name === "TimeoutError"
}

/**
 * Turn one idle-watchdog timeout into a classified vendor failure.
 *
 * Stream translation runs inside the vendor's own try/catch, so the abort
 * surfaces as a bare `DOMException`. Without this conversion the failure
 * reaches classification with a numeric code and lands on `UNKNOWN`, which is
 * not retryable.
 * @param error - thrown value from a guarded stream.
 * @param vendor - vendor name used in the diagnostic.
 * @param idleTimeoutMs - the bound that was exceeded.
 * @returns the typed failure, or `undefined` when this was not a timeout.
 */
export function asStreamIdleFailure(
  error: unknown,
  vendor: string,
  idleTimeoutMs: number,
): AgentFailureError | undefined {
  if (!isTimeoutError(error)) return undefined
  return new AgentFailureError({
    code: "TIMEOUT",
    message: `${vendor} stream produced no data for ${idleTimeoutMs}ms`,
    providerCode: "timeout",
  })
}

function positiveMillis(value: number | undefined, fallback: number, field: string): number {
  if (value === undefined) return fallback
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new RangeError(`llm-agent: ${field} must be a positive integer number of milliseconds`)
  }
  return value
}
