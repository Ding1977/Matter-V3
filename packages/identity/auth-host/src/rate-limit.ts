/**
 * Small in-memory failure limiter for browser sign-in and invitation attempts.
 *
 * The service is one process; a fixed-window counter keyed by client address
 * stops password guessing and invite-token enumeration without adding a
 * dependency or shared store. A successful attempt clears its bucket.
 *
 * @module @matter/auth-host/rate-limit
 */

/** One fixed-window attempt budget. */
export interface AttemptLimit {
  /** Maximum failed attempts inside one window. */
  readonly max: number
  /** Window length in milliseconds. */
  readonly windowMs: number
}

/** Default login budget: 10 failed attempts per minute per client address. */
export const DEFAULT_LOGIN_LIMIT: AttemptLimit = { max: 10, windowMs: 60_000 }

/** Default invitation-accept budget: 20 failed attempts per minute per client address. */
export const DEFAULT_INVITE_LIMIT: AttemptLimit = { max: 20, windowMs: 60_000 }

interface Bucket {
  failures: number
  resetAt: number
}

/** Fixed-window failure counter keyed by client address. */
export class AttemptLimiter {
  private readonly buckets = new Map<string, Bucket>()

  /**
   * @param limit - attempt budget.
   * @param now - clock override.
   */
  constructor(
    private readonly limit: AttemptLimit,
    private readonly now: () => number = Date.now,
  ) {}

  /**
   * Remaining block time for one key.
   * @param key - client address or other bucket key.
   * @returns milliseconds until the window resets, or `0` when not blocked.
   */
  blocked(key: string): number {
    const bucket = this.buckets.get(key)
    if (bucket === undefined) return 0
    const remaining = bucket.resetAt - this.now()
    if (remaining <= 0) {
      this.buckets.delete(key)
      return 0
    }
    return bucket.failures >= this.limit.max ? remaining : 0
  }

  /**
   * Record one failed attempt.
   * @param key - client address or other bucket key.
   */
  fail(key: string): void {
    const at = this.now()
    const current = this.buckets.get(key)
    if (current === undefined || current.resetAt <= at) {
      this.buckets.set(key, { failures: 1, resetAt: at + this.limit.windowMs })
      return
    }
    current.failures += 1
  }

  /**
   * Clear one key's failures after a successful attempt.
   * @param key - client address or other bucket key.
   */
  clear(key: string): void {
    this.buckets.delete(key)
  }
}
