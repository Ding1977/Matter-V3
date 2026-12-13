/**
 * Pure view models for the accounting page. The backend supplies usage,
 * balances, and price state; this module formats them and maps tokens to
 * heatmap intensity.
 *
 * @module @matter/ui-accounting
 */

import type { LlmDashboard } from "@matter/llm-controller"
import type { UsagePoint, UsageSummary } from "@matter/llm-ledger"

/** One heatmap cell. */
export interface HeatmapCell {
  /** Date. */
  readonly date: string
  /** Total tokens. */
  readonly tokens: number
  /** Intensity level 0–4. */
  readonly level: 0 | 1 | 2 | 3 | 4
}

/** One provider usage row. */
export interface ProviderUsageRow {
  /** Canonical provider id. */
  readonly provider: string
  /** Input tokens. */
  readonly input: string
  /** Output tokens. */
  readonly output: string
  /** Formatted cost, when available. */
  readonly cost?: string
}

/** One price timeline entry. */
export interface PriceTimelineEntry {
  /** Canonical provider id. */
  readonly provider: string
  /** Catalog model id. */
  readonly model: string
  /** Current price state. */
  readonly state: string
  /** Next change. */
  readonly nextChangeAt?: string
}

/** Accounting page view model. */
export interface UsageOverviewView {
  /** Month totals. */
  readonly month: {
    readonly input: string
    readonly output: string
    readonly requests: string
    readonly cost?: string
    readonly cacheHitRate?: string
  }
  /** 364-day heatmap. */
  readonly heatmap: readonly HeatmapCell[]
  /** Per-provider usage. */
  readonly providers: readonly ProviderUsageRow[]
  /** Current price timeline. */
  readonly prices: readonly PriceTimelineEntry[]
}

/** Format one amount in one currency. */
function money(amount: number, currency: string): string {
  return new Intl.NumberFormat("zh-CN", { style: "currency", currency }).format(amount)
}

/** Intensity level for a token count. */
function levelOf(tokens: number, max: number): HeatmapCell["level"] {
  if (tokens <= 0) return 0
  if (max <= 0) return 1
  const share = tokens / max
  if (share >= 0.8) return 4
  if (share >= 0.5) return 3
  if (share >= 0.2) return 2
  return 1
}

/** Build the accounting page view. */
export function usageOverviewView(dashboard: LlmDashboard, series: UsageSummary): UsageOverviewView {
  const max = Math.max(0, ...dashboard.heatmap.map((point) => point.input + point.output))
  return {
    month: {
      input: String(dashboard.month.input),
      output: String(dashboard.month.output),
      requests: String(dashboard.month.requests),
      ...(dashboard.month.cost === undefined
        ? {}
        : { cost: money(dashboard.month.cost, dashboard.month.currency) }),
      ...(series.cacheHitRate === undefined
        ? {}
        : { cacheHitRate: `${(series.cacheHitRate * 100).toFixed(1)}%` }),
    },
    heatmap: dashboard.heatmap.map((point) => ({
      date: point.bucket,
      tokens: point.input + point.output,
      level: levelOf(point.input + point.output, max),
    })),
    providers: dashboard.providers.map((card) => ({
      provider: card.provider,
      input: String(card.usage.input),
      output: String(card.usage.output),
      ...(card.usage.cost === undefined ? {} : { cost: money(card.usage.cost, card.usage.currency) }),
    })),
    prices: dashboard.priceStates.map((state) => ({
      provider: state.provider,
      model: state.model,
      state: state.state,
      ...(state.nextChangeAt === undefined ? {} : { nextChangeAt: state.nextChangeAt }),
    })),
  }
}

/** Zero-point helper for tests and empty states. */
export function emptyUsagePoint(bucket: string): UsagePoint {
  return { bucket, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, requests: 0, currency: "CNY" }
}
