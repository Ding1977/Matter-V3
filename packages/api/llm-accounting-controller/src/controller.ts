/**
 * Write facade for settings: provider gates, overlays, serving projection,
 * accounts, price books, FX, plans, balances, and usage.
 *
 * @module @matter/llm-accounting-controller
 */

import type { CatalogOverlay, CatalogOverlayPatch, ModelRow, ServingMode } from "@matter/llm-catalog"
import type { LlmCatalogBus } from "@matter/llm-catalog"
import { LLM_EVENTS } from "@matter/llm-catalog-kit"
import type { FxRate, PlanRecord, PriceBook, PriceSource } from "@matter/llm-pricing"
import type { LlmAccounting, PriceSourceState, ProviderAccount, UsageInput } from "@matter/llm-accounting"
import type { BalanceAdapter, BalanceDeps, BalanceFetchResult } from "@matter/llm-balance"
import type { UsageRow } from "@matter/llm-ledger"
import { planServing } from "@matter/llm-serving"

/** One serving apply result. */
export interface ApplyServingResult {
  /** Providers processed. */
  readonly providers: number
  /** Models marked served. */
  readonly served: number
}

/** Write facade over catalog and accounting. */
export class LlmAccountingController {
  private readonly catalog: LlmCatalogBus
  private readonly accounting: LlmAccounting

  /**
   * @param catalog - catalog bus.
   * @param accounting - accounting facade.
   */
  constructor(catalog: LlmCatalogBus, accounting: LlmAccounting) {
    this.catalog = catalog
    this.accounting = accounting
  }

  /** Set the provider soft-disable gate. */
  public setProviderEnabled(provider: string, enabled: boolean): void {
    this.catalog.setProviderEnabled(provider, enabled)
  }

  /** Merge one model overlay edit. */
  public patchOverlay(provider: string, model: string, patch: CatalogOverlayPatch): CatalogOverlay {
    return this.catalog.patchOverlay(provider, model, patch)
  }

  /** Set how a provider selects served models. */
  public setServingMode(provider: string, mode: ServingMode, allowlist?: readonly string[]): void {
    this.catalog.setServingMode(provider, mode, allowlist)
  }

  /** Recompute and persist served ids for one provider or all providers. */
  public applyServing(provider?: string): ApplyServingResult {
    const providers = provider === undefined
      ? this.catalog.listProviders()
      : this.catalog.listProviders().filter((row) => row.provider === provider)
    let served = 0
    for (const view of providers) {
      const rows = this.catalog.listModels(view.provider)
      const plan = planServing({
        providerEnabled: view.enabled,
        mode: view.servingMode,
        ...(view.allowlist === undefined ? {} : { allowlist: view.allowlist }),
        models: rows.map((row) => servingModelOf(row)),
      })
      this.catalog.recordServing(view.provider, plan.servedIds, view.catalogVersion)
      served += plan.servedIds.length
    }
    return { providers: providers.length, served }
  }

  /** Insert or replace one provider account. */
  public upsertAccount(account: ProviderAccount): void {
    this.accounting.upsertAccount(account)
  }

  /** Insert or replace one price book. */
  public upsertBook(book: PriceBook): void {
    this.accounting.upsertBook(book)
  }

  /** Fetch applicable price sources and store the merge. */
  public async refreshPrices(
    sources: readonly PriceSource[],
    provider: string,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<{ readonly ok: boolean; readonly books: number; readonly plans: number; readonly sources: readonly { readonly source: string; readonly ok: boolean; readonly error?: string }[] }> {
    return this.accounting.refreshPrices(sources, provider, options)
  }

  /** Replace the manual FX rate. */
  public setFx(rate: FxRate): void {
    this.accounting.setFx(rate)
  }

  /** Insert or replace one plan. */
  public upsertPlan(plan: PlanRecord): void {
    this.accounting.upsertPlan(plan)
  }

  /** Record one price source cursor. */
  public recordPriceSource(state: PriceSourceState): void {
    this.accounting.recordPriceSource(state)
  }

  /** Roll one day's hourly rows into the daily map. */
  public rollupDay(day: string): void {
    this.accounting.rollupDay(day)
  }

  /** Delete rolled-up hourly rows older than a cutoff. */
  public gc(beforeHour: string): number {
    return this.accounting.gc(beforeHour)
  }

  /** Record one usage row. */
  public recordUsage(input: UsageInput): UsageRow {
    return this.accounting.recordUsage(input)
  }

  /** Refresh balances through the injected adapters. */
  public async refreshBalances(
    adapters: readonly BalanceAdapter[],
    deps: BalanceDeps,
  ): Promise<readonly BalanceFetchResult[]> {
    return this.accounting.refreshBalances(adapters, deps)
  }

  /** Refresh prices when a provider's catalog version upgrades. */
  public watchCatalogPrices(sources: readonly PriceSource[]): () => void {
    return this.catalog.eventBus().on(LLM_EVENTS.catalogUpgraded, (payload) => {
      const provider = providerOf(payload)
      if (provider !== undefined) void this.accounting.refreshPrices(sources, provider).catch(() => undefined)
    })
  }
}

/** Read a provider id from an event payload. */
function providerOf(payload: unknown): string | undefined {
  if (payload === null || typeof payload !== "object") return undefined
  const record = payload as { readonly provider?: unknown }
  return typeof record.provider === "string" ? record.provider : undefined
}

/** Map one catalog row to the serving input. */
function servingModelOf(row: ModelRow): {
  model: string
  status: ModelRow["status"]
  inCatalog: boolean
  hidden: boolean
  blocked: boolean
} {
  return {
    model: row.model,
    status: row.status,
    inCatalog: row.inCatalog,
    hidden: row.hidden,
    blocked: row.blocked,
  }
}
