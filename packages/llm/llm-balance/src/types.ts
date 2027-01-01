/**
 * Balance adapter contracts. Adapters normalize one provider payload into
 * quota windows; the caller maps them onto ledger rows.
 *
 * @module @matter/llm-balance/types
 */

/** One quota or money window. */
export interface BalanceWindow {
  /** Window id, such as `5h`, `week`, `month`, or a currency. */
  readonly id: string
  /** Human-readable label. */
  readonly label: string
  /** Unit of the totals. */
  readonly unit: "token" | "credit" | "request" | "percent" | "money"
  /** Quota total. */
  readonly quotaTotal?: number
  /** Quota used. */
  readonly quotaUsed?: number
  /** Quota remaining. */
  readonly quotaRemaining?: number
  /** Reset instant. */
  readonly resetAt?: string
  /** Currency for money windows. */
  readonly currency?: string
  /** Raw upstream payload for diagnosis. */
  readonly raw?: unknown
}

/** Credential resolver supplied by the assembly layer. */
export interface BalanceCredential {
  /** Resolve one credential reference. */
  resolve(reference: string): Promise<string | undefined>
}

/** Network and clock dependencies. */
export interface BalanceDeps {
  /** Fetch implementation. */
  readonly fetch: typeof globalThis.fetch
  /** Credential resolver. */
  readonly credential: BalanceCredential
  /** Clock. */
  readonly now: () => Date
  /** Optional cancellation. */
  readonly signal?: AbortSignal
}

/** One optional follow-up read that refines an adapter's parsed windows. */
export interface BalanceRefinement {
  /** Absolute URL of the follow-up read. */
  readonly url: string
  /** Request headers for one key. */
  headers(apiKey: string | undefined): Record<string, string>
  /**
   * Fold the follow-up payload into the windows parsed from the adapter's own URL.
   * @param windows - windows parsed from the primary payload.
   * @param payload - parsed follow-up payload.
   * @returns the final windows.
   */
  merge(windows: readonly BalanceWindow[], payload: unknown): readonly BalanceWindow[]
  /** Optional plan facts derived from the follow-up payload. */
  plan?(payload: unknown): BalancePlanInfo | undefined
}

/** Graded balance failure. */
export type BalanceErrorKind = "auth" | "quota" | "upstream-changed" | "network"

/** How one provider charges: a subscription plan or metered API balance. */
export type BalanceBillingMode = "plan" | "payg"

/** Plan/subscription facts reported by one provider, when upstream exposes them. */
export interface BalancePlanInfo {
  /** Plan display name or upstream plan id. */
  readonly name?: string
  /** Recurring plan fee, when known from the upstream or pricing catalog. */
  readonly amount?: number
  /** Currency of `amount`. */
  readonly currency?: string
  /** Billing interval: `monthly` or `yearly`. */
  readonly interval?: string
  /** Subscription status, such as `active`. */
  readonly status?: string
  /** Subscription start (or current period start) instant. */
  readonly subscribedAt?: string
  /** Next renewal / current period end instant. */
  readonly renewsAt?: string
}

/** Graded failure thrown by an adapter's multistep read. */
export class BalanceReadError extends Error {
  /** Failure category surfaced on the provider row. */
  readonly errorKind: BalanceErrorKind

  constructor(errorKind: BalanceErrorKind, message: string) {
    super(message)
    this.name = "BalanceReadError"
    this.errorKind = errorKind
  }
}

/** Request primitives handed to a multistep adapter read. */
export interface BalanceReadContext {
  /** Fetch implementation. */
  readonly fetch: typeof globalThis.fetch
  /** Resolved API key, when the adapter names a credential reference. */
  readonly apiKey: string | undefined
  /** Optional cancellation. */
  readonly signal?: AbortSignal
}

/**
 * Provider-reported metered spend for one time window. Amounts are already in
 * currency units (not micros); "lifetime" covers all account history.
 */
export interface BalanceSpend {
  /** Window length in days; 0 marks the account's entire history. */
  readonly days: number
  /** Currency reported by the provider. */
  readonly currency: string
  /** Amount actually charged or consumed in this window. */
  readonly amount: number
  /** Whether the figure is a rolling window or all-time usage. */
  readonly scope: "rolling" | "lifetime"
  /** Optional upstream source label. */
  readonly source?: string
}

/** Result of a multistep adapter read. */
export interface BalanceReadResult {
  /** Normalized quota or money windows. */
  readonly windows: readonly BalanceWindow[]
  /** Plan/subscription facts, when the read found them. */
  readonly plan?: BalancePlanInfo
  /** Provider-reported spend windows, when the read found them. */
  readonly spend?: readonly BalanceSpend[]
}

/** Result of one balance fetch. */
export type BalanceFetchResult =
  | {
    readonly ok: true
    readonly provider: string
    readonly windows: readonly BalanceWindow[]
    readonly plan?: BalancePlanInfo
    readonly spend?: readonly BalanceSpend[]
    readonly fetchedAt: string
  }
  | { readonly ok: false; readonly provider: string; readonly errorKind: BalanceErrorKind; readonly message: string }

/** One provider balance adapter. */
export interface BalanceAdapter {
  /** Adapter id. */
  readonly id: string
  /** Canonical provider id. */
  readonly provider: string
  /** Billing posture shown on the provider row, when known. */
  readonly billingMode?: BalanceBillingMode
  /** Per-adapter timeout override for balance reads, in milliseconds. */
  readonly timeoutMs?: number
  /** Credential reference, when the endpoint needs a key. */
  readonly credentialRef?: string
  /**
   * Where the credential comes from. `provider` (default) resolves the
   * provider's own key first and falls back to `credentialRef`; `reference`
   * resolves only `credentialRef` and never falls back to the provider key,
   * for account APIs that reject runtime keys.
   */
  readonly credentialMode?: "provider" | "reference"
  /** Endpoint. */
  readonly url: string
  /** Request headers for one key. */
  headers(apiKey: string | undefined): Record<string, string>
  /** Parse one payload into windows; throw on malformed data. */
  parse(payload: unknown): readonly BalanceWindow[]
  /** Optional plan facts derived from the primary payload. */
  plan?(payload: unknown): BalancePlanInfo | undefined
  /**
   * Optional follow-up read whose payload refines the parsed windows. The
   * follow-up only adds detail, so a failed read keeps the parsed windows.
   */
  readonly refine?: BalanceRefinement
  /**
   * Multistep read for providers whose windows span several requests. When
   * present, `fetchBalance` calls this instead of fetching `url` and parsing.
   * Throw {@link BalanceReadError} to grade a failure.
   */
  readonly read?: (context: BalanceReadContext) => Promise<readonly BalanceWindow[] | BalanceReadResult>
}
