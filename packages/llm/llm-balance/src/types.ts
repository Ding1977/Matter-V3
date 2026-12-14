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
}

/** Graded balance failure. */
export type BalanceErrorKind = "auth" | "quota" | "upstream-changed" | "network"

/** Result of one balance fetch. */
export type BalanceFetchResult =
  | { readonly ok: true; readonly provider: string; readonly windows: readonly BalanceWindow[]; readonly fetchedAt: string }
  | { readonly ok: false; readonly provider: string; readonly errorKind: BalanceErrorKind; readonly message: string }

/** One provider balance adapter. */
export interface BalanceAdapter {
  /** Adapter id. */
  readonly id: string
  /** Canonical provider id. */
  readonly provider: string
  /** Credential reference, when the endpoint needs a key. */
  readonly credentialRef?: string
  /** Endpoint. */
  readonly url: string
  /** Request headers for one key. */
  headers(apiKey: string | undefined): Record<string, string>
  /** Parse one payload into windows; throw on malformed data. */
  parse(payload: unknown): readonly BalanceWindow[]
  /**
   * Optional follow-up read whose payload refines the parsed windows. The
   * follow-up only adds detail, so a failed read keeps the parsed windows.
   */
  readonly refine?: BalanceRefinement
}
