/**
 * Pure view models for provider and model settings. The backend supplies all
 * amounts and states; this module formats them for display.
 *
 * @module @matter/ui-settings-models
 */

import type { ModelCard, ProviderCard } from "@matter/llm-controller"

/** One formatted balance value. */
export interface BalanceView {
  /** Window label. */
  readonly label: string
  /** Formatted total. */
  readonly value: string
  /** Whether the value is stale. */
  readonly stale: boolean
  /** Failure kind, when stale. */
  readonly error?: string
}

/** One provider card view. */
export interface ProviderCardView {
  /** Canonical provider id. */
  readonly provider: string
  /** Display title. */
  readonly title: string
  /** Billing and catalog summary. */
  readonly subtitle: string
  /** Whether the provider is enabled. */
  readonly enabled: boolean
  /** Current balance values. */
  readonly balances: readonly BalanceView[]
  /** Formatted current-month input/output/cost. */
  readonly month: { readonly input: string; readonly output: string; readonly cost?: string }
  /** Warning badges. */
  readonly warnings: readonly string[]
}

/** One model row view. */
export interface ModelRowView {
  /** Canonical provider id. */
  readonly provider: string
  /** Catalog model id. */
  readonly model: string
  /** Display title. */
  readonly title: string
  /** Source and status summary. */
  readonly subtitle: string
  /** Lifecycle status. */
  readonly status: ModelCard["status"]
  /** Whether the adapter may execute it. */
  readonly served: boolean
  /** Whether the picker may show it. */
  readonly selectable: boolean
  /** Hidden from the picker. */
  readonly hidden: boolean
  /** Execution blocked. */
  readonly blocked: boolean
  /** Upstream reference price, formatted in its own currency. */
  readonly referencePrice?: string
  /** Effective quote, formatted in its own currency. */
  readonly effectivePrice?: string
  /** Current price state. */
  readonly priceState?: ModelCard["priceState"]
  /** Next price change. */
  readonly nextChangeAt?: string
  /** Context capacity. */
  readonly contextWindow?: number
  /** Output cap. */
  readonly maxTokens?: number
  /** Accepted input modalities. */
  readonly modalities?: string
}

/** Format one amount in one currency. */
function money(amount: number, currency: string): string {
  return new Intl.NumberFormat("zh-CN", { style: "currency", currency }).format(amount)
}

/** Format a per-million token rate pair. */
function ratePair(rates: { readonly input: number; readonly output: number }, currency: string): string {
  return `${money(rates.input, currency)} / ${money(rates.output, currency)}`
}

/** Build one provider card view. */
export function providerCardView(card: ProviderCard): ProviderCardView {
  return {
    provider: card.provider,
    title: card.displayName,
    subtitle: `${card.billingMode ?? "unconfigured"} · ${card.provider}`,
    enabled: card.enabled,
    balances: card.balances.map((balance) => ({
      label: balance.windowId ?? balance.scope,
      value: balance.unit === "money" && balance.currency !== undefined && balance.quotaRemaining !== undefined
        ? money(balance.quotaRemaining, balance.currency)
        : String(balance.quotaRemaining ?? balance.quotaTotal ?? "-"),
      stale: balance.stale,
      ...(balance.errorKind === undefined ? {} : { error: balance.errorKind }),
    })),
    month: {
      input: String(card.month.input),
      output: String(card.month.output),
      ...(card.month.cost === undefined ? {} : { cost: money(card.month.cost, card.month.currency) }),
    },
    warnings: [
      ...(card.enabled ? [] : ["disabled"]),
      ...(card.inCatalog ? [] : ["not-in-catalog"]),
      ...(card.lastError === undefined ? [] : ["sync-error"]),
    ],
  }
}

/** Build model row views. */
export function modelRowViews(rows: readonly ModelCard[]): readonly ModelRowView[] {
  return rows.map((row) => ({
    provider: row.provider,
    model: row.model,
    title: row.displayName,
    subtitle: `${row.source} · ${row.api ?? "unknown-api"}`,
    status: row.status,
    served: row.served,
    selectable: row.selectable,
    hidden: row.hidden,
    blocked: row.blocked,
    ...(row.referenceCost === undefined
      ? {}
      : { referencePrice: ratePair(row.referenceCost, row.referenceCost.currency) }),
    ...(row.quote === undefined ? {} : { effectivePrice: ratePair(row.quote.rates, row.quote.currency) }),
    ...(row.priceState === undefined ? {} : { priceState: row.priceState }),
    ...(row.quote?.nextChangeAt === undefined ? {} : { nextChangeAt: row.quote.nextChangeAt }),
    ...(row.contextWindow === undefined ? {} : { contextWindow: row.contextWindow }),
    ...(row.maxTokens === undefined ? {} : { maxTokens: row.maxTokens }),
    ...(row.inputModalities === undefined ? {} : { modalities: row.inputModalities.join(", ") }),
  }))
}
