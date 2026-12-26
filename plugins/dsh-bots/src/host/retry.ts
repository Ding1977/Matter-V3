/**
 * Retry backoff and failure classification shared by wake delivery and the
 * base scheduler (§16.14).
 */

/** Base retry delays in milliseconds: 2s → 5s → 15s → 60s → 300s → 900s. */
export const RETRY_BACKOFF_MS = [2_000, 5_000, 15_000, 60_000, 300_000, 900_000] as const

/** Fraction of symmetric jitter applied to each backoff delay (±20%). */
export const RETRY_JITTER_RATIO = 0.2

/** Inputs for one deterministic backoff decision. */
export interface BackoffOptions {
  /** Random source in [0, 1); defaults to `Math.random`. */
  readonly rng?: () => number
  /** Overrides the base schedule (tests or future tuning). */
  readonly schedule?: readonly number[]
  /** Overrides the symmetric jitter ratio; 0 disables jitter. */
  readonly jitterRatio?: number
}

/**
 * Base delay before retry number `attempt` (1-based, where 1 is the retry after
 * the first failed attempt). Attempts beyond the schedule length stay at the
 * last (cap) value.
 * @param attempt - attempts already used, positive integer.
 * @param schedule - override schedule.
 * @returns base delay in milliseconds.
 */
export function retryBackoffBaseMs(attempt: number, schedule: readonly number[] = RETRY_BACKOFF_MS): number {
  const list = schedule.length > 0 ? schedule : RETRY_BACKOFF_MS
  const index = Math.max(0, Math.min(list.length - 1, Math.trunc(attempt) - 1))
  return list[index] ?? list[list.length - 1] ?? 0
}

/**
 * Compute one retry delay including symmetric ±jitter.
 * @param attempt - attempts already used (1-based).
 * @param options - random source, schedule, and jitter overrides.
 * @returns non-negative integer delay in milliseconds.
 */
export function retryBackoffMs(attempt: number, options: BackoffOptions = {}): number {
  const base = retryBackoffBaseMs(attempt, options.schedule)
  const ratio = Math.max(0, Math.min(1, options.jitterRatio ?? RETRY_JITTER_RATIO))
  const rng = options.rng ?? Math.random
  const raw = rng()
  const sample = Number.isFinite(raw) ? Math.max(0, Math.min(1, raw)) : 0.5
  const factor = 1 + ratio * (sample * 2 - 1)
  return Math.max(0, Math.round(base * factor))
}

/** Stable classification outcome for one failure (§16.14). */
export interface FailureClassification {
  readonly retryable: boolean
  /** Stable error code when available, otherwise a generic classification code. */
  readonly code: string
}

const PERMANENT_CODES = new Set([
  'bots/invalid',
  'bots/not-found',
  'bots/conflict',
  'bots/forbidden',
  'bots/locked',
  'bots/blocker-in-matter',
  'bots/home-session-unavailable',
  'bots/limit-exceeded',
  'bots/budget-exceeded',
  'bots/dead-letter',
  'session/not-found',
  'schedule/input-invalid',
  'schedule/target-archived',
])

const RETRYABLE_CODES = new Set([
  'bots/not-ready',
  'bots/upstream-unavailable',
  'session/agent-busy',
  'session/writer-held',
  'gateway/internal',
  'timeout',
  'network',
  'http/408',
  'http/425',
  'http/429',
  'http/5xx',
])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function errorCodeOf(error: unknown): string | undefined {
  if (!isRecord(error)) return undefined
  const code = error.code
  if (typeof code === 'string' && code.length > 0) return code
  const cause = error.cause
  if (cause !== error) return errorCodeOf(cause)
  return undefined
}

function nestedReasonOf(error: unknown): string | undefined {
  if (!isRecord(error)) return undefined
  const details = isRecord(error.details) ? error.details : undefined
  if (details !== undefined && typeof details.reason === 'string') return details.reason
  const cause = error.cause
  if (cause !== undefined && cause !== error) return nestedReasonOf(cause)
  return undefined
}

function httpStatusOf(error: unknown): number | undefined {
  if (!isRecord(error)) return undefined
  for (const key of ['status', 'statusCode', 'httpStatus']) {
    const value = error[key]
    if (typeof value === 'number' && Number.isInteger(value)) return value
  }
  const response = error.response
  if (isRecord(response) && typeof response.status === 'number') return response.status
  return undefined
}

/**
 * Whether an error means the target session belongs to subagent routing.
 * @param error - thrown or returned failure.
 * @returns true for the installed `session/agent-busy` subagent ownership error.
 */
export function isSubagentOwnershipError(error: unknown): boolean {
  if (!isRecord(error)) return false
  const code = errorCodeOf(error)
  const reason = nestedReasonOf(error)
  const message = typeof error.message === 'string' ? error.message : ''
  if (reason === 'use subagent delivery for this child session') return true
  if (code === 'session/agent-busy' && message.includes('owned by subagent routing')) return true
  return false
}

/**
 * Classify one failure as retryable or permanent using §16.14.
 * Network/timeouts/408/425/429/5xx and transient session states retry;
 * validation, permission, archived, and budget errors are permanent.
 * Unknown failures default to retryable unless the error marks `retryable: false`.
 * @param error - thrown failure or returned error value.
 * @returns classification with a stable code.
 */
export function classifyFailure(error: unknown): FailureClassification {
  const code = errorCodeOf(error)
  if (isSubagentOwnershipError(error)) return { retryable: false, code: 'target-subagent' }
  if (isRecord(error)) {
    if (error.retryable === false) return { retryable: false, code: code ?? 'permanent' }
    if (error.permanent === true) return { retryable: false, code: code ?? 'permanent' }
  }
  if (code !== undefined) {
    if (PERMANENT_CODES.has(code)) return { retryable: false, code }
    if (RETRYABLE_CODES.has(code)) return { retryable: true, code }
    if (code.startsWith('http/5')) return { retryable: true, code }
  }
  const status = httpStatusOf(error)
  if (status !== undefined) {
    if (status === 408 || status === 425 || status === 429 || status >= 500) {
      return { retryable: true, code: code ?? `http/${status}` }
    }
    if (status >= 400) return { retryable: false, code: code ?? `http/${status}` }
  }
  if (error instanceof Error) {
    if (error.name === 'AbortError' || error.name === 'TimeoutError') {
      return { retryable: true, code: code ?? error.name.toLowerCase() }
    }
    return { retryable: true, code: code ?? 'unknown' }
  }
  if (typeof error === 'string' && error.length > 0) return { retryable: false, code: error }
  return { retryable: true, code: 'unknown' }
}
