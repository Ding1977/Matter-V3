/**
 * Read facade for the settings page: provider cards, model rows, quotes,
 * balances, usage, and the dashboard. It only joins services; no business
 * calculation happens here.
 *
 * @module @matter/llm-controller
 */

import type { ModelRow, ProviderView, SelectableOverview, SourceState } from "@matter/llm-catalog"
import type { LlmCatalogBus } from "@matter/llm-catalog"
import type { PriceQuote } from "@matter/llm-pricing"
import type { BalanceRow, LedgerDashboard, UsagePoint, UsageSummary } from "@matter/llm-ledger"
import type { LlmAccounting, PriceSourceState, ProviderAccount } from "@matter/llm-accounting"
import { priceBookWarnings, type PriceBookWarning } from "@matter/llm-pricing"

/** Current price state for one model. */
export type PriceState = "base" | "peak" | "off-peak" | "promotion"

/** Price state row for settings and timelines. */
export interface ModelPriceState {
  /** Canonical provider id. */
  readonly provider: string
  /** Catalog model id. */
  readonly model: string
  /** Current state. */
  readonly state: PriceState
  /** Currency of the current quote. */
  readonly currency: string
  /** Next change instant. */
  readonly nextChangeAt?: string
}

/** One model row plus its current quote. */
export interface ModelCard extends ModelRow {
  /** Effective quote at read time. */
  readonly quote?: PriceQuote
  /** Current price state. */
  readonly priceState?: PriceState
}

/** One provider card for settings. */
export interface ProviderCard extends ProviderView {
  /** Billing posture, when configured. */
  readonly billingMode?: ProviderAccount["billingMode"]
  /** Ledger currency. */
  readonly currency: "CNY"
  /** Active plan id. */
  readonly planId?: string
  /** Current balances. */
  readonly balances: readonly BalanceRow[]
  /** Current-month usage for this provider. */
  readonly month: UsagePoint
}

/** Dashboard with price state. */
export interface LlmDashboard extends LedgerDashboard {
  /** Current state for every book. */
  readonly priceStates: readonly ModelPriceState[]
}

/** Options for the read facade. */
export interface LlmControllerOptions {
  /** Clock; tests pin it. */
  readonly now?: () => Date
}

/** Resolve the display state from a quote's applied layers. */
function priceStateOf(quote: PriceQuote): PriceState {
  const promotion = quote.applied.find((item) => item.kind === "promotion")
  if (promotion !== undefined) return "promotion"
  const window = quote.applied.find((item) => item.kind === "window")
  if (window === undefined) return "base"
  return window.id.includes("off") ? "off-peak" : "peak"
}

/** Read facade over catalog and accounting. */
export class LlmController {
  private readonly catalog: LlmCatalogBus
  private readonly accounting: LlmAccounting
  private readonly now: () => Date

  /**
   * @param catalog - catalog bus.
   * @param accounting - accounting facade.
   * @param options - clock.
   */
  constructor(catalog: LlmCatalogBus, accounting: LlmAccounting, options: LlmControllerOptions = {}) {
    this.catalog = catalog
    this.accounting = accounting
    this.now = options.now ?? (() => new Date())
  }

  /** Providers any source can describe. */
  public listCatalogProviders(): readonly { readonly provider: string; readonly displayName: string }[] {
    return this.catalog.listCatalogProviders().map((facts) => ({ provider: facts.provider, displayName: facts.displayName }))
  }

  /** Provider cards with account, balances, and current month. */
  public listProviders(): readonly ProviderCard[] {
    const month = this.now().toISOString().slice(0, 7)
    return this.catalog.listProviders().map((row) => {
      const account = this.accounting.getAccount(row.provider)
      return {
        ...row,
        ...(account === undefined
          ? {}
          : { billingMode: account.billingMode, ...(account.planId === undefined ? {} : { planId: account.planId }) }),
        currency: "CNY",
        balances: this.accounting.listBalances(row.provider),
        month: this.accounting.usageSeries({
          provider: row.provider,
          from: `${month}-01`,
          to: `${month}-31`,
          bucket: "day",
        }).totals,
      }
    })
  }

  /** Model rows plus the current quote. */
  public listModels(provider?: string): readonly ModelCard[] {
    const at = this.now()
    return this.catalog.listModels(provider).map((row) => {
      const quote = this.accounting.getQuote(row.provider, row.model, at)
      return {
        ...row,
        ...(quote === undefined ? {} : { quote, priceState: priceStateOf(quote) }),
      }
    })
  }

  /** Selector projection. */
  public selectableOverview(options: { readonly provider?: string } = {}): SelectableOverview {
    return this.catalog.selectableOverview(options)
  }

  /** Current balances. */
  public listBalances(provider?: string): readonly BalanceRow[] {
    return this.accounting.listBalances(provider)
  }

  /** Current-month totals. */
  public overview(month = this.now().toISOString().slice(0, 7)): UsagePoint {
    return this.accounting.overview(month)
  }

  /** Usage series. */
  public usageSeries(options: { readonly from: string; readonly to: string; readonly bucket: "hour" | "day"; readonly provider?: string; readonly model?: string }): UsageSummary {
    return this.accounting.usageSeries(options)
  }

  /** Dashboard with price states. */
  public dashboard(to = this.now().toISOString().slice(0, 10)): LlmDashboard {
    const dashboard = this.accounting.dashboard(to)
    return { ...dashboard, priceStates: this.priceStates() }
  }

  /** Price source cursors. */
  public listPriceSources(provider?: string): readonly PriceSourceState[] {
    return this.accounting.listPriceSources(provider)
  }

  /** Source cursors for the catalog face. */
  public listModelSources(provider: string): readonly SourceState[] {
    return this.catalog.listModelSources(provider)
  }

  /** Preview one quote. */
  public previewQuote(provider: string, model: string, at = this.now()): PriceQuote | undefined {
    return this.accounting.getQuote(provider, model, at)
  }

  /** Editor warnings for one book or every book of a provider. */
  public priceWarnings(provider: string, model?: string): readonly { readonly provider: string; readonly model: string; readonly warnings: readonly PriceBookWarning[] }[] {
    return this.accounting.listBooks(provider)
      .filter((book) => model === undefined || book.model === model)
      .map((book) => ({ provider: book.provider, model: book.model, warnings: priceBookWarnings(book) }))
  }

  /** Current price state for every book. */
  private priceStates(): readonly ModelPriceState[] {
    const at = this.now()
    return this.accounting.listBooks().flatMap((book) => {
      const quote = this.accounting.getQuote(book.provider, book.model, at)
      if (quote === undefined) return []
      return [{
        provider: book.provider,
        model: book.model,
        state: priceStateOf(quote),
        currency: quote.currency,
        ...(quote.nextChangeAt === undefined ? {} : { nextChangeAt: quote.nextChangeAt }),
      }]
    })
  }
}
