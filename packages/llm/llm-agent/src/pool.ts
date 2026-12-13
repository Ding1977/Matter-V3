/**
 * Account selection policies for one agent upstream.
 *
 * `SingleAccountPool` is the compatibility baseline. `RotatingAccountPool`
 * adds rotation, quota-aware selection, cooldown, and session stickiness
 * without changing the vendor contract.
 *
 * @module @matter/llm-agent/pool
 */

import type {
  AgentAccount,
  AgentAccountPool,
  AgentAttemptOutcome,
  AgentChatRequest,
  AgentQuotaWindow,
} from "./contract.ts"
import { AgentFailureError } from "./failure.ts"

/** Options for one single-account pool. */
export interface SingleAccountPoolOptions {
  /** Account every request dispatches with. */
  readonly account: AgentAccount
}

/** Pool of exactly one account. */
export class SingleAccountPool implements AgentAccountPool {
  /** Pool size; always one. */
  readonly size = 1
  private readonly account: AgentAccount
  private last: AgentAttemptOutcome | undefined

  /**
   * @param options - the one account this pool exposes.
   */
  constructor(options: SingleAccountPoolOptions) {
    this.account = options.account
  }

  /** The one account, in selection order. */
  accounts(): readonly AgentAccount[] {
    return [this.account]
  }

  /**
   * Select the one account.
   * @param _request - request being dispatched.
   * @returns the only account.
   */
  async acquire(_request: AgentChatRequest): Promise<AgentAccount> {
    return this.account
  }

  /**
   * Record the latest attempt outcome.
   * @param _account - account the attempt used.
   * @param outcome - classified attempt result.
   */
  report(_account: AgentAccount, outcome: AgentAttemptOutcome): void {
    this.last = outcome
  }

  /**
   * Release the account.
   * @param _account - account the attempt used.
   */
  release(_account: AgentAccount): void {
    // A single account has no lease to release.
  }

  /** Most recent reported outcome, when a caller observed one. */
  get lastOutcome(): AgentAttemptOutcome | undefined {
    return this.last
  }
}

/** Options for one rotating account pool. */
export interface RotatingAccountPoolOptions {
  /** Accounts in stable configuration order. Ids must be unique and non-empty. */
  readonly accounts: readonly AgentAccount[]
  /** Optional quota read used for exhaustion checks and quota-first ordering. */
  readonly quota?: (account: AgentAccount, signal?: AbortSignal) => Promise<readonly AgentQuotaWindow[]>
  /** Quota observation lifetime in milliseconds; defaults to 30 seconds. */
  readonly quotaTtlMs?: number
  /** Clock override, mainly for tests. */
  readonly now?: () => number
  /** Cooldown after a rate-limit failure; defaults to 30 seconds. */
  readonly rateLimitCooldownMs?: number
  /** Cooldown after an auth or credential failure; defaults to 10 minutes. */
  readonly authCooldownMs?: number
  /** Fallback cooldown after a quota failure without `resetsAt`; defaults to 5 minutes. */
  readonly quotaCooldownMs?: number
  /** Upper bound for provider-requested rate-limit delays; defaults to 1 hour. */
  readonly maxCooldownMs?: number
  /** Keep one session on its first account until that account fails; defaults to on. */
  readonly sessionStickiness?: boolean
  /** Session binding lifetime in milliseconds; defaults to 30 minutes. */
  readonly sessionTtlMs?: number
  /** Maximum retained session bindings; defaults to 1024. */
  readonly maxSessions?: number
}

interface AccountState {
  readonly account: AgentAccount
  active: number
  lastUsedAt: number
  cooldownUntil: number
  lastFailureCode?: string
  quota?: { readonly windows: readonly AgentQuotaWindow[]; readonly at: number }
}

interface SessionBinding {
  readonly accountId: string
  readonly at: number
}

/**
 * Rotate across accounts, skip cooling or exhausted ones, and keep sessions
 * sticky until their account fails.
 */
export class RotatingAccountPool implements AgentAccountPool {
  /** Number of configured accounts. */
  readonly size: number
  private readonly states: AccountState[]
  private readonly byId = new Map<string, AccountState>()
  private readonly sessions = new Map<string, SessionBinding>()
  private readonly quota?: RotatingAccountPoolOptions["quota"]
  private readonly quotaTtlMs: number
  private readonly now: () => number
  private readonly rateLimitCooldownMs: number
  private readonly authCooldownMs: number
  private readonly quotaCooldownMs: number
  private readonly maxCooldownMs: number
  private readonly sessionStickiness: boolean
  private readonly sessionTtlMs: number
  private readonly maxSessions: number
  private refreshing: Promise<void> | undefined

  /**
   * @param options - accounts, quota source, cooldowns, and session policy.
   */
  constructor(options: RotatingAccountPoolOptions) {
    if (options.accounts.length === 0) throw new Error("rotating account pool needs at least one account")
    const states: AccountState[] = []
    for (const account of options.accounts) {
      if (account.id.trim() === "") throw new Error("rotating account pool account id must be non-empty")
      if (this.byId.has(account.id)) throw new Error(`duplicate account id ${JSON.stringify(account.id)}`)
      const state: AccountState = { account, active: 0, lastUsedAt: 0, cooldownUntil: 0 }
      states.push(state)
      this.byId.set(account.id, state)
    }
    this.states = states
    this.size = states.length
    this.quota = options.quota
    this.quotaTtlMs = options.quotaTtlMs ?? 30_000
    this.now = options.now ?? Date.now
    this.rateLimitCooldownMs = options.rateLimitCooldownMs ?? 30_000
    this.authCooldownMs = options.authCooldownMs ?? 10 * 60_000
    this.quotaCooldownMs = options.quotaCooldownMs ?? 5 * 60_000
    this.maxCooldownMs = options.maxCooldownMs ?? 60 * 60_000
    this.sessionStickiness = options.sessionStickiness !== false
    this.sessionTtlMs = options.sessionTtlMs ?? 30 * 60_000
    this.maxSessions = options.maxSessions ?? 1024
  }

  /** Every account in configuration order. */
  accounts(): readonly AgentAccount[] {
    return this.states.map((state) => state.account)
  }

  /**
   * Select one account for a request.
   * @param request - request being dispatched.
   * @returns an available account with its lease marked active.
   */
  async acquire(request: AgentChatRequest): Promise<AgentAccount> {
    await this.refreshQuota(request.signal)
    this.pruneSessions()
    const now = this.now()
    const candidates = this.states.filter((state) => state.cooldownUntil <= now && !quotaExhausted(state, now))
    if (candidates.length === 0) throw this.exhaustedFailure(now)

    const key = sessionKeyOf(request)
    if (key !== undefined) {
      const binding = this.sessions.get(key)
      if (binding !== undefined) {
        const bound = candidates.find((state) => state.account.id === binding.accountId)
        if (bound !== undefined) return this.lease(bound, key)
        this.sessions.delete(key)
      }
    }

    const chosen = this.choose(candidates)
    return this.lease(chosen, key)
  }

  /**
   * Record one attempt outcome. Failures that belong to the account cool it
   * down and clear every session bound to it.
   * @param account - account the attempt used.
   * @param outcome - classified attempt result.
   */
  report(account: AgentAccount, outcome: AgentAttemptOutcome): void {
    const state = this.byId.get(account.id)
    if (state === undefined) return
    if (outcome.ok) {
      state.cooldownUntil = 0
      state.lastFailureCode = undefined
      return
    }
    const failure = outcome.failure
    if (failure === undefined) return
    state.lastFailureCode = failure.code
    const now = this.now()
    const until = this.cooldownFor(state, failure.code, failure.retryAfterMs, now)
    if (until > now) state.cooldownUntil = Math.max(state.cooldownUntil, until)
    this.clearSessionsFor(account.id)
  }

  /**
   * Release one account lease.
   * @param account - account the attempt used.
   */
  release(account: AgentAccount): void {
    const state = this.byId.get(account.id)
    if (state !== undefined && state.active > 0) state.active -= 1
  }

  private lease(state: AccountState, key: string | undefined): AgentAccount {
    state.active += 1
    state.lastUsedAt = this.now()
    if (key !== undefined) this.bind(key, state.account.id)
    return state.account
  }

  private bind(key: string | undefined, accountId: string): void {
    if (key === undefined || !this.sessionStickiness) return
    this.sessions.delete(key)
    this.sessions.set(key, { accountId, at: this.now() })
    while (this.sessions.size > this.maxSessions) {
      const oldest = this.sessions.keys().next().value
      if (oldest === undefined) break
      this.sessions.delete(oldest)
    }
  }

  private pruneSessions(): void {
    const now = this.now()
    for (const [key, binding] of this.sessions) {
      if (now - binding.at >= this.sessionTtlMs) this.sessions.delete(key)
    }
  }

  private clearSessionsFor(accountId: string): void {
    for (const [key, binding] of this.sessions) {
      if (binding.accountId === accountId) this.sessions.delete(key)
    }
  }

  private choose(candidates: readonly AccountState[]): AccountState {
    const known = candidates.filter((state) => remainingOf(state) !== undefined)
    const unknown = candidates.filter((state) => remainingOf(state) === undefined)
    if (known.length > 0) {
      known.sort((left, right) => {
        const quota = (remainingOf(right) ?? 0) - (remainingOf(left) ?? 0)
        return quota !== 0 ? quota : leastLoaded(left, right)
      })
      return known[0]
    }
    const sorted = [...unknown].sort(leastLoaded)
    return sorted[0]
  }

  private async refreshQuota(signal?: AbortSignal): Promise<void> {
    const quota = this.quota
    if (quota === undefined) return
    const now = this.now()
    const stale = this.states.filter((state) => {
      if (state.quota === undefined) return true
      if (now - state.quota.at >= this.quotaTtlMs) return true
      return state.quota.windows.some((window) => window.resetsAt !== undefined && Date.parse(window.resetsAt) <= now)
    })
    if (stale.length === 0) return
    if (this.refreshing !== undefined) return this.refreshing
    this.refreshing = (async () => {
      await Promise.all(stale.map(async (state) => {
        try {
          const windows = await quota(state.account, signal)
          state.quota = { windows, at: now }
        } catch {
          // Quota is advisory; a failed read leaves the account selectable.
        }
      }))
    })()
    try {
      await this.refreshing
    } finally {
      this.refreshing = undefined
    }
  }

  private exhaustedFailure(now: number): AgentFailureError {
    if (this.states.every((state) => quotaExhausted(state, now))) {
      return new AgentFailureError({
        code: "QUOTA",
        message: `all ${this.size} account(s) are out of quota`,
      })
    }
    const codes = this.states.map((state) => state.lastFailureCode).filter((code): code is string => code !== undefined)
    const authOnly = codes.length > 0 && codes.every(isAuthCode)
    return new AgentFailureError({
      code: authOnly ? "AUTH" : "RATE_LIMIT",
      message: `all ${this.size} account(s) are cooling down`,
    })
  }

  private cooldownFor(state: AccountState, code: string, retryAfterMs: number | undefined, now: number): number {
    if (isRateLimitCode(code)) {
      const delay = retryAfterMs === undefined ? this.rateLimitCooldownMs : Math.max(0, retryAfterMs)
      return Math.min(now + delay, now + this.maxCooldownMs)
    }
    if (isAuthCode(code)) return now + this.authCooldownMs
    if (isQuotaCode(code)) {
      const reset = resetAtOf(state)
      return reset === undefined ? now + this.quotaCooldownMs : Math.max(reset, now + 1)
    }
    return 0
  }
}

function leastLoaded(left: AccountState, right: AccountState): number {
  return left.active !== right.active ? left.active - right.active : left.lastUsedAt - right.lastUsedAt
}

function remainingOf(state: AccountState): number | undefined {
  const windows = state.quota?.windows
  if (windows === undefined) return undefined
  let remaining = 0
  let known = false
  for (const window of windows) {
    if (window.limit === undefined) continue
    known = true
    remaining += Math.max(0, window.limit - window.used)
  }
  return known ? remaining : undefined
}

function quotaExhausted(state: AccountState, now: number): boolean {
  const windows = state.quota?.windows
  if (windows === undefined) return false
  const limited = windows.filter((window) => window.limit !== undefined)
  return limited.length > 0 && limited.every((window) => window.used >= (window.limit as number)
    && (window.resetsAt === undefined || Date.parse(window.resetsAt) > now))
}

function resetAtOf(state: AccountState): number | undefined {
  const windows = state.quota?.windows
  if (windows === undefined) return undefined
  const resets = windows
    .filter((window) => window.limit !== undefined && window.used >= window.limit && window.resetsAt !== undefined)
    .map((window) => Date.parse(window.resetsAt as string))
    .filter((value) => Number.isFinite(value))
  return resets.length === 0 ? undefined : Math.max(...resets)
}

function sessionKeyOf(request: AgentChatRequest): string | undefined {
  const id = request.sessionId
  if (id === undefined) return undefined
  const key = String(id).trim()
  return key === "" ? undefined : key
}

function isRateLimitCode(code: string): boolean {
  return code === "RATE_LIMIT" || code === "HTTP_429"
}

function isAuthCode(code: string): boolean {
  return code === "AUTH"
    || code === "ACCOUNT_TOKEN_INVALID"
    || code === "ACCOUNT_SIGN_IN_REQUIRED"
    || code === "MISSING_CREDENTIAL"
    || code === "INVALID_CREDENTIAL"
}

function isQuotaCode(code: string): boolean {
  return code === "QUOTA" || code === "ACCOUNT_QUOTA"
}
