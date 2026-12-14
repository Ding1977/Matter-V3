/**
 * Accounting facade: accounts, price books, FX, usage writes, balances, and
 * dashboard reads. Cost is computed once at write time from the effective quote.
 *
 * @module @matter/llm-accounting/accounting
 */

import { LlmEventBus, LLM_EVENTS } from "@matter/llm-catalog-kit"
import {
  quotePrice,
  type FxRate,
  type PlanRecord,
  type PriceBook,
  type PriceQuote,
  type PriceSource,
  type TokenRates,
} from "@matter/llm-pricing"
import {
  refreshAllBalances,
  type BalanceAdapter,
  type BalanceDeps,
  type BalanceFetchResult,
} from "@matter/llm-balance"
import {
  LedgerRepository,
  type BalanceRow,
  type LedgerDashboard,
  type UsageFilter,
  type UsagePoint,
  type UsageRow,
  type UsageSummary,
} from "@matter/llm-ledger"
import type { AccountingStore } from "./store.ts"
import type { PriceSourceState, ProviderAccount, UsageInput } from "./types.ts"

/** Options for the accounting facade. */
export interface LlmAccountingOptions {
  /** Clock; tests pin it. */
  readonly now?: () => Date
  /** Shared event bus. */
  readonly events?: LlmEventBus
}

/** Convert token counts and per-million rates into one amount. */
function amountOf(rates: TokenRates, metered: UsageInput["metered"]): number {
  const input = metered.input ?? 0
  const output = metered.output ?? 0
  const cacheRead = metered.cacheRead ?? 0
  const cacheWrite = metered.cacheWrite ?? 0
  return (input * rates.input
    + output * rates.output
    + cacheRead * (rates.cacheRead ?? 0)
    + cacheWrite * (rates.cacheWrite ?? 0)) / 1_000_000
}

/** Whether a balance window id is really an account/currency bucket. */
function isAccountWindow(id: string): boolean {
  return /^[A-Z]{3}$/.test(id)
}

/** Accounting service. */
export class LlmAccounting {
  private readonly store: AccountingStore
  private readonly ledger: LedgerRepository
  private readonly events: LlmEventBus
  private readonly now: () => Date
  private readonly balanceRefreshes = new Map<string, Promise<readonly BalanceFetchResult[]>>()

  /**
   * @param store - accounting state.
   * @param ledger - usage and balance ledger.
   * @param options - clock and event bus.
   */
  constructor(store: AccountingStore, ledger: LedgerRepository, options: LlmAccountingOptions = {}) {
    this.store = store
    this.ledger = ledger
    this.events = options.events ?? new LlmEventBus()
    this.now = options.now ?? (() => new Date())
  }

  /** Insert or replace one provider account. */
  public upsertAccount(account: ProviderAccount): void {
    this.store.putAccount(account)
    this.events.emit(LLM_EVENTS.accountChanged, { provider: account.provider })
  }

  /** One provider account. */
  public getAccount(provider: string): ProviderAccount | undefined {
    return this.store.getAccount(provider)
  }

  /** Every provider account. */
  public listAccounts(): readonly ProviderAccount[] {
    return this.store.listAccounts()
  }

  /** Insert or replace one price book. */
  public upsertBook(book: PriceBook): void {
    this.store.putBook(book)
    this.events.emit(LLM_EVENTS.priceChanged, { provider: book.provider, model: book.model })
  }

  /** Every current price book, optionally filtered by provider. */
  public listBooks(provider?: string): readonly PriceBook[] {
    return this.store.listBooks(provider)
  }

  /** Replace the manual USD→CNY rate. */
  public setFx(rate: FxRate): void {
    this.store.putFx(rate)
    this.events.emit(LLM_EVENTS.priceChanged, { reason: "fx" })
  }

  /**
   * Fetch every applicable price source for one provider and store the merge.
   * Sources are applied in caller order; the first book for a model wins.
   * A failed source leaves existing books untouched.
   */
  public async refreshPrices(
    sources: readonly PriceSource[],
    provider: string,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<{ readonly ok: boolean; readonly books: number; readonly plans: number; readonly sources: readonly { readonly source: string; readonly ok: boolean; readonly error?: string }[] }> {
    const applicable = sources.filter((source) => source.supports(provider))
    const results: { source: string; ok: boolean; error?: string }[] = []
    const writtenBooks = new Set<string>()
    const writtenPlans = new Set<string>()
    let books = 0
    let plans = 0
    for (const source of applicable) {
      try {
        const result = await source.fetch(provider, options)
        if (!result.ok) {
          results.push({ source: source.id, ok: false, error: result.error })
          const previous = this.store.getSourceState(provider, source.id)
          this.store.putSourceState({
            provider,
            source: source.id,
            version: previous?.version ?? "",
            observedAt: previous?.observedAt ?? this.now().toISOString(),
            lastError: result.error,
          })
          continue
        }
        for (const book of result.books) {
          try {
            quotePrice(book, new Date(book.verifiedAt))
          } catch (error) {
            throw new Error(`invalid price book ${book.provider}/${book.model}: ${error instanceof Error ? error.message : String(error)}`)
          }
        }
        const sourceBooks: PriceBook[] = []
        const sourcePlans: PlanRecord[] = []
        for (const book of result.books) {
          const key = `${book.provider}/${book.model}`
          if (writtenBooks.has(key)) continue
          writtenBooks.add(key)
          sourceBooks.push(book)
          books += 1
        }
        for (const plan of result.plans ?? []) {
          const key = `${plan.provider}/${plan.planId}`
          if (writtenPlans.has(key)) continue
          writtenPlans.add(key)
          sourcePlans.push(plan)
          plans += 1
        }
        if (sourceBooks.length > 0) {
          if (this.store.putBooks !== undefined) this.store.putBooks(sourceBooks)
          else for (const book of sourceBooks) this.store.putBook(book)
        }
        if (sourcePlans.length > 0) {
          if (this.store.putPlans !== undefined) this.store.putPlans(sourcePlans)
          else for (const plan of sourcePlans) this.store.putPlan(plan)
        }
        this.store.putSourceState({
          provider,
          source: source.id,
          version: result.version,
          observedAt: result.observedAt,
        })
        results.push({ source: source.id, ok: true })
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        results.push({ source: source.id, ok: false, error: message })
        const previous = this.store.getSourceState(provider, source.id)
        this.store.putSourceState({
          provider,
          source: source.id,
          version: previous?.version ?? "",
          observedAt: previous?.observedAt ?? this.now().toISOString(),
          lastError: message,
        })
      }
    }
    const ok = results.some((result) => result.ok)
    if (ok) this.events.emit(LLM_EVENTS.priceChanged, { provider, books, plans })
    return { ok, books, plans, sources: results }
  }

  /** Current manual FX rate. */
  public getFx(): FxRate | undefined {
    return this.store.getFx()
  }

  /** Record one price source cursor. */
  public recordPriceSource(state: PriceSourceState): void {
    this.store.putSourceState(state)
  }

  /** Price source cursors, optionally filtered by provider. */
  public listPriceSources(provider?: string): readonly PriceSourceState[] {
    return this.store.listSourceStates(provider)
  }

  /** Insert or replace one plan. */
  public upsertPlan(plan: PlanRecord): void {
    this.store.putPlan(plan)
  }

  /** Plans, optionally filtered by provider. */
  public listPlans(provider?: string): readonly PlanRecord[] {
    return this.store.listPlans(provider)
  }

  /** Effective quote for one model, or `undefined` without a price book. */
  public getQuote(provider: string, model: string, at: Date = this.now()): PriceQuote | undefined {
    const book = this.store.getBook(provider, model)
    if (book === undefined) return undefined
    return quotePrice(book, at, this.store.getFx())
  }

  /** Record one usage row, computing and freezing its cost. */
  public recordUsage(input: UsageInput): UsageRow {
    const quote = this.getQuote(input.provider, input.model, input.at ?? this.now())
    const windowId = quote?.applied.find((item) => item.kind === "window")?.id
    const promotionId = quote?.applied.find((item) => item.kind === "promotion")?.id
    const cost = this.costOf(input, quote)
    const row: UsageRow = {
      provider: input.provider,
      model: input.model,
      hour: input.hour,
      attribution: input.attribution,
      unit: input.unit,
      metered: input.metered,
      source: input.source,
      ...(quote === undefined ? {} : { pricingRef: quote.pricingRef }),
      ...(windowId === undefined ? {} : { windowId }),
      ...(promotionId === undefined ? {} : { promotionId }),
      ...(cost === undefined ? {} : { cost }),
    }
    this.ledger.recordUsage(row)
    this.events.emit(LLM_EVENTS.usageRecorded, { provider: row.provider, model: row.model, hour: row.hour })
    return row
  }

  /** Cost for one usage input, if it can be computed. */
  private costOf(input: UsageInput, quote: PriceQuote | undefined): UsageRow["cost"] {
    if (input.cost !== undefined) return input.cost
    if (quote === undefined) return undefined
    if (quote.unit !== "per_million_tokens" || input.unit !== "token") return undefined
    const amount = amountOf(quote.rates, input.metered)
    const original = quote.original === undefined
      ? undefined
      : { amount: amountOf(quote.original.rates, input.metered), currency: quote.original.currency }
    return {
      amount,
      currency: quote.currency,
      precision: "estimated",
      ...(original === undefined ? {} : { original }),
      ...(quote.fx === undefined ? {} : { fx: quote.fx }),
      ...(quote.fxMissing === true ? { fxMissing: true } : {}),
    }
  }

  /** Refresh every balance adapter and write the results. */
  public async refreshBalances(
    adapters: readonly BalanceAdapter[],
    deps: BalanceDeps,
  ): Promise<readonly BalanceFetchResult[]> {
    const groups = new Map<string, BalanceAdapter[]>()
    for (const adapter of adapters) {
      const group = groups.get(adapter.provider) ?? []
      group.push(adapter)
      groups.set(adapter.provider, group)
    }
    const results = await Promise.all([...groups.entries()].map(async ([provider, group]) => {
      const inFlight = this.balanceRefreshes.get(provider)
      if (inFlight !== undefined) return inFlight
      const task = (async (): Promise<readonly BalanceFetchResult[]> => {
        const fetched = await refreshAllBalances(group, deps)
        for (const result of fetched) this.applyBalance(result)
        return fetched
      })()
      this.balanceRefreshes.set(provider, task)
      try {
        return await task
      } finally {
        if (this.balanceRefreshes.get(provider) === task) this.balanceRefreshes.delete(provider)
      }
    }))
    return results.flat()
  }

  /** Apply one balance result to the ledger. */
  public applyBalance(result: BalanceFetchResult): void {
    if (!result.ok) {
      for (const row of this.ledger.listBalances(result.provider)) {
        this.ledger.recordBalance({ ...row, stale: true, errorKind: result.errorKind })
      }
      this.ledger.recordAudit({
        id: `balance-${result.provider}-${this.now().toISOString()}`,
        action: "refresh-balance",
        provider: result.provider,
        result: "failed",
        message: result.message,
        at: this.now().toISOString(),
      })
      this.events.emit(LLM_EVENTS.balanceChanged, { provider: result.provider, ok: false })
      return
    }
    for (const window of result.windows) {
      const row: BalanceRow = {
        provider: result.provider,
        scope: isAccountWindow(window.id) ? "account" : "window",
        windowId: window.id,
        unit: window.unit,
        ...(window.quotaTotal === undefined ? {} : { quotaTotal: window.quotaTotal }),
        ...(window.quotaUsed === undefined ? {} : { quotaUsed: window.quotaUsed }),
        ...(window.quotaRemaining === undefined ? {} : { quotaRemaining: window.quotaRemaining }),
        ...(window.resetAt === undefined ? {} : { resetAt: window.resetAt }),
        ...(window.currency === undefined ? {} : { currency: window.currency }),
        fetchedAt: result.fetchedAt,
        stale: false,
        ...(window.raw === undefined ? {} : { raw: window.raw }),
      }
      this.ledger.recordBalance(row)
    }
    const seen = new Set(result.windows.map((window) => (
      `${isAccountWindow(window.id) ? "account" : "window"}/${window.id}/${window.unit}`
    )))
    for (const row of this.ledger.listBalances(result.provider)) {
      const key = `${row.scope}/${row.windowId ?? ""}/${row.unit}`
      if (seen.has(key) || row.stale) continue
      this.ledger.recordBalance({ ...row, stale: true })
    }
    this.ledger.recordAudit({
      id: `balance-${result.provider}-${result.fetchedAt}`,
      action: "refresh-balance",
      provider: result.provider,
      result: "ok",
      at: result.fetchedAt,
    })
    this.events.emit(LLM_EVENTS.balanceChanged, { provider: result.provider, ok: true })
  }

  /** Current balances, optionally filtered by provider. */
  public listBalances(provider?: string): readonly BalanceRow[] {
    return this.ledger.listBalances(provider)
  }

  /** Usage series over the ledger. */
  public usageSeries(filter: UsageFilter & { readonly bucket: "hour" | "day" }): UsageSummary {
    return this.ledger.usageSeries(filter)
  }

  /** Roll one day's hourly rows into the daily map. */
  public rollupDay(day: string): UsagePoint {
    return this.ledger.rollupDay(day)
  }

  /** Delete rolled-up hourly rows older than a cutoff. */
  public gc(beforeHour: string): number {
    return this.ledger.gc(beforeHour)
  }

  /** Current-month totals. */
  public overview(month: string): UsagePoint {
    return this.ledger.overview(month)
  }

  /** Usage, balances, heatmap, and provider cards. */
  public dashboard(to: string): LedgerDashboard {
    return this.ledger.dashboard(to)
  }
}
