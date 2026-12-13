/**
 * Ledger rows and read models. Usage is written per hour and per pricing
 * reference, so a later price change never rewrites history.
 *
 * @module @matter/llm-ledger/types
 */

/** Ledger billing unit. */
export type LedgerUnit = "token" | "credit" | "request" | "percent" | "money"

/** Which side of a request owns the usage instant. */
export type UsageAttribution = "start" | "end"

/** Money with optional upstream original and FX evidence. */
export interface LedgerCost {
  /** Amount in the ledger currency, normally CNY. */
  readonly amount: number
  /** Currency of {@link amount}; upstream currency when FX was missing. */
  readonly currency: string
  /** Precision of the amount. */
  readonly precision: "exact" | "estimated" | "mixed"
  /** Upstream amount before conversion. */
  readonly original?: { readonly amount: number; readonly currency: string }
  /** Conversion evidence. */
  readonly fx?: { readonly rate: number; readonly asOf: string; readonly source: string }
  /** FX was missing, so the amount stayed in the upstream currency. */
  readonly fxMissing?: boolean
}

/** One hourly usage bucket. */
export interface UsageRow {
  /** Canonical provider id. */
  readonly provider: string
  /** Catalog model id. */
  readonly model: string
  /** `YYYY-MM-DDTHH` in the ledger time zone. */
  readonly hour: string
  /** Which side of the request owns the bucket. */
  readonly attribution: UsageAttribution
  /** Billing unit. */
  readonly unit: LedgerUnit
  /** Raw upstream usage. */
  readonly metered: {
    readonly input?: number
    readonly output?: number
    readonly cacheRead?: number
    readonly cacheWrite?: number
    readonly requests?: number
  }
  /** Immutable cost written with the quote. */
  readonly cost?: LedgerCost
  /** Price-book version applied at write time. */
  readonly pricingRef?: string
  /** Peak/off-peak window applied at write time. */
  readonly windowId?: string
  /** Promotion applied at write time. */
  readonly promotionId?: string
  /** Usage source. */
  readonly source: "token-meter" | "backfill" | "manual"
}

/** One point in a usage series. */
export interface UsagePoint {
  /** Hour or day bucket. */
  readonly bucket: string
  /** Input tokens. */
  readonly input: number
  /** Output tokens. */
  readonly output: number
  /** Cache-read tokens. */
  readonly cacheRead: number
  /** Cache-write tokens. */
  readonly cacheWrite: number
  /** Requests. */
  readonly requests: number
  /** Cost in the ledger currency, omitted when buckets mix currencies. */
  readonly cost?: number
  /** Currency of {@link cost}, or `"mixed"`. */
  readonly currency: string
}

/** Usage series result. */
export interface UsageSummary {
  /** Inclusive start filter. */
  readonly from: string
  /** Inclusive end filter. */
  readonly to: string
  /** Bucket size. */
  readonly bucket: "hour" | "day"
  /** Points in ascending order. */
  readonly points: readonly UsagePoint[]
  /** Totals across the range. */
  readonly totals: UsagePoint
  /** Cache-read share of input plus cache reads. */
  readonly cacheHitRate?: number
  /** Whether more than one currency was summed. */
  readonly mixedCurrency: boolean
}

/** One balance window or account balance. */
export interface BalanceRow {
  /** Canonical provider id. */
  readonly provider: string
  /** Account or quota window scope. */
  readonly scope: "account" | "window"
  /** Window id when `scope` is `window`. */
  readonly windowId?: string
  /** Unit of the totals. */
  readonly unit: LedgerUnit
  /** Quota total. */
  readonly quotaTotal?: number
  /** Quota used. */
  readonly quotaUsed?: number
  /** Quota remaining. */
  readonly quotaRemaining?: number
  /** Reset instant. */
  readonly resetAt?: string
  /** Currency for money rows. */
  readonly currency?: string
  /** FX was missing for a money row. */
  readonly fxMissing?: boolean
  /** Last successful fetch. */
  readonly fetchedAt: string
  /** Whether the last refresh failed. */
  readonly stale: boolean
  /** Graded failure. */
  readonly errorKind?: "auth" | "quota" | "upstream-changed" | "network"
  /** Raw upstream payload. */
  readonly raw?: unknown
}

/** One plan or subscription row. */
export interface PlanRow {
  /** Canonical provider id. */
  readonly provider: string
  /** Plan id. */
  readonly planId: string
  /** Plan name. */
  readonly name: string
  /** Plan price. */
  readonly price: { readonly amount: number; readonly currency: string; readonly period: "month" | "year" | "one-off" }
  /** Granted credits. */
  readonly credits?: number
  /** Quota windows. */
  readonly limits?: readonly { readonly id: string; readonly label: string; readonly period: "5h" | "day" | "week" | "month" }[]
  /** Source. */
  readonly source: "upstream" | "models.dev" | "manual"
  /** Verification instant. */
  readonly verifiedAt: string
}

/** One append-only audit row. */
export interface AuditRow {
  /** Audit id. */
  readonly id: string
  /** Action name. */
  readonly action: string
  /** Canonical provider id, when scoped. */
  readonly provider?: string
  /** Result. */
  readonly result: "ok" | "failed"
  /** Message. */
  readonly message?: string
  /** Instant. */
  readonly at: string
}

/** Filter accepted by reads. */
export interface UsageFilter {
  /** Inclusive hour or date start. */
  readonly from?: string
  /** Inclusive hour or date end. */
  readonly to?: string
  /** Provider filter. */
  readonly provider?: string
  /** Model filter. */
  readonly model?: string
  /** Unit filter. */
  readonly unit?: LedgerUnit
}

/** One provider's usage card in the dashboard. */
export interface ProviderUsageCard {
  /** Canonical provider id. */
  readonly provider: string
  /** Month usage. */
  readonly usage: UsagePoint
  /** Latest balances. */
  readonly balances: readonly BalanceRow[]
}

/** Accounting dashboard read model. */
export interface LedgerDashboard {
  /** Current month totals. */
  readonly month: UsagePoint
  /** Current balances. */
  readonly balances: readonly BalanceRow[]
  /** 364 days of usage, oldest first. */
  readonly heatmap: readonly UsagePoint[]
  /** Per-provider cards. */
  readonly providers: readonly ProviderUsageCard[]
}

/** Journal request for one event-sourced usage write. */
export interface JournalRequest {
  /** Session id. */
  readonly sessionId: string
  /** Monotonic sequence inside the session. */
  readonly seq: number
  /** Usage row to write. */
  readonly row: UsageRow
}

/** One day's aggregate for one provider/model/unit/pricing reference. */
export interface DailyUsageRow {
  /** Day bucket, `YYYY-MM-DD`. */
  readonly day: string
  /** Canonical provider id. */
  readonly provider: string
  /** Catalog model id. */
  readonly model: string
  /** Billing unit. */
  readonly unit: LedgerUnit
  /** Aggregated meter counts. */
  readonly metered: UsageRow["metered"]
  /** Frozen cost, when the hourly rows carried one. */
  readonly cost?: LedgerCost
  /** Price-book version the cost was frozen against. */
  readonly pricingRef?: string
}

/** Serialized ledger state for a durable store. */
export interface LedgerSnapshot {
  /** Format version. */
  readonly version: 1
  /** Direct usage rows. */
  readonly usage: readonly UsageRow[]
  /** Daily rollups. */
  readonly daily: readonly { readonly day: string; readonly point: UsagePoint }[]
  /**
   * Dimensional daily rollups. Older snapshots omit this; their `daily` points
   * remain readable for the global series but cannot answer provider/model
   * filters after their hourly rows are collected.
   */
  readonly dailyRows?: readonly DailyUsageRow[]
  /** Days whose hourly rows were rolled up. */
  readonly rolledUp: readonly string[]
  /** Balance rows. */
  readonly balances: readonly BalanceRow[]
  /** Plan rows. */
  readonly plans: readonly PlanRow[]
  /** Audit rows. */
  readonly audits: readonly AuditRow[]
  /** Session watermarks. */
  readonly watermarks: readonly { readonly sessionId: string; readonly seq: number }[]
}
