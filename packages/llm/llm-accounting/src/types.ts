/**
 * Accounting state rows owned by the deployment: provider accounts, price
 * books, plans, FX rates, and source cursors.
 *
 * @module @matter/llm-accounting/types
 */

import type { FxRate, PlanRecord, PriceBook } from "@matter/llm-pricing"

/** Billing posture for one provider. */
export type BillingMode = "payg" | "plan" | "credits" | "free" | "hybrid"

/** One provider account. */
export interface ProviderAccount {
  /** Canonical provider id. */
  readonly provider: string
  /** Billing posture. */
  readonly billingMode: BillingMode
  /** Ledger currency. */
  readonly currency: "CNY"
  /** Primary unit. */
  readonly unit: "token" | "credit" | "request" | "percent" | "money"
  /** Active plan id. */
  readonly planId?: string
  /** Balance adapter id. */
  readonly balanceSource?: string
  /** Quota windows. */
  readonly quotaWindows?: readonly { readonly id: string; readonly label: string; readonly period: "5h" | "day" | "week" | "month" }[]
  /** Soft-disable gate. */
  readonly enabled: boolean
  /** Free-form note. */
  readonly note?: string
}

/** Last observation of one price source for one provider. */
export interface PriceSourceState {
  /** Canonical provider id. */
  readonly provider: string
  /** Source id. */
  readonly source: string
  /** Source version. */
  readonly version: string
  /** Observation instant. */
  readonly observedAt: string
  /** Last failure. */
  readonly lastError?: string
}

/** Input for one accounting usage write. */
export interface UsageInput {
  /** Canonical provider id. */
  readonly provider: string
  /** Catalog model id. */
  readonly model: string
  /** `YYYY-MM-DDTHH`. */
  readonly hour: string
  /** Which side of the request owns the bucket. */
  readonly attribution: "start" | "end"
  /** Billing unit. */
  readonly unit: "token" | "credit" | "request" | "percent" | "money"
  /** Raw usage. */
  readonly metered: {
    readonly input?: number
    readonly output?: number
    readonly cacheRead?: number
    readonly cacheWrite?: number
    readonly requests?: number
  }
  /** Optional caller-supplied amount; quote math is used when omitted. */
  readonly cost?: { readonly amount: number; readonly currency: string; readonly precision: "exact" | "estimated" | "mixed" }
  /** Usage source. */
  readonly source: "token-meter" | "backfill" | "manual"
  /** Quote instant; defaults to the service clock. */
  readonly at?: Date
}

/** Re-export the book and plan contracts at the accounting boundary. */
export type { FxRate, PlanRecord, PriceBook }
