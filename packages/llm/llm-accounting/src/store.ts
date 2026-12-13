/**
 * In-memory accounting state store. A persistent store must preserve one
 * account per provider, one active book per provider/model, and one FX row.
 *
 * @module @matter/llm-accounting/store
 */

import { modelKeyOf, providerKeyOf } from "@matter/llm-catalog-kit"
import type { FxRate, PlanRecord, PriceBook } from "@matter/llm-pricing"
import type { PriceSourceState, ProviderAccount } from "./types.ts"

/** Read/write seam for accounting state. */
export interface AccountingStore {
  /** One account, or `undefined`. */
  getAccount(provider: string): ProviderAccount | undefined
  /** Insert or replace one account. */
  putAccount(account: ProviderAccount): void
  /** Every account. */
  listAccounts(): readonly ProviderAccount[]
  /** One current book, or `undefined`. */
  getBook(provider: string, model: string): PriceBook | undefined
  /** Insert or replace one current book. */
  putBook(book: PriceBook): void
  /** Insert or replace several current books as one storage operation. */
  putBooks?(books: readonly PriceBook[]): void
  /** Books, optionally filtered by provider. */
  listBooks(provider?: string): readonly PriceBook[]
  /** One plan, or `undefined`. */
  getPlan(provider: string, planId: string): PlanRecord | undefined
  /** Insert or replace one plan. */
  putPlan(plan: PlanRecord): void
  /** Insert or replace several plans as one storage operation. */
  putPlans?(plans: readonly PlanRecord[]): void
  /** Plans, optionally filtered by provider. */
  listPlans(provider?: string): readonly PlanRecord[]
  /** Current USD→CNY rate, or `undefined`. */
  getFx(): FxRate | undefined
  /** Replace the current FX rate. */
  putFx(rate: FxRate): void
  /** One source cursor, or `undefined`. */
  getSourceState(provider: string, source: string): PriceSourceState | undefined
  /** Insert or replace one source cursor. */
  putSourceState(state: PriceSourceState): void
  /** Source cursors, optionally filtered by provider. */
  listSourceStates(provider?: string): readonly PriceSourceState[]
}

/** In-memory accounting store. */
export class MemoryAccountingStore implements AccountingStore {
  private readonly accounts = new Map<string, ProviderAccount>()
  private readonly books = new Map<string, PriceBook>()
  private readonly plans = new Map<string, PlanRecord>()
  private readonly sources = new Map<string, PriceSourceState>()
  private fx: FxRate | undefined

  public getAccount(provider: string): ProviderAccount | undefined {
    const row = this.accounts.get(providerKeyOf(provider))
    return row === undefined ? undefined : structuredClone(row)
  }

  public putAccount(account: ProviderAccount): void {
    this.accounts.set(providerKeyOf(account.provider), structuredClone(account))
  }

  public listAccounts(): readonly ProviderAccount[] {
    return [...this.accounts.values()].map((row) => structuredClone(row))
  }

  public getBook(provider: string, model: string): PriceBook | undefined {
    const row = this.books.get(modelKeyOf(provider, model))
    return row === undefined ? undefined : structuredClone(row)
  }

  public putBook(book: PriceBook): void {
    this.books.set(modelKeyOf(book.provider, book.model), structuredClone(book))
  }

  public putBooks(books: readonly PriceBook[]): void {
    for (const book of books) this.books.set(modelKeyOf(book.provider, book.model), structuredClone(book))
  }

  public listBooks(provider?: string): readonly PriceBook[] {
    return [...this.books.values()]
      .filter((row) => provider === undefined || row.provider === provider)
      .map((row) => structuredClone(row))
  }

  public getPlan(provider: string, planId: string): PlanRecord | undefined {
    const row = this.plans.get(`${providerKeyOf(provider)}/${planId}`)
    return row === undefined ? undefined : structuredClone(row)
  }

  public putPlan(plan: PlanRecord): void {
    this.plans.set(`${providerKeyOf(plan.provider)}/${plan.planId}`, structuredClone(plan))
  }

  public putPlans(plans: readonly PlanRecord[]): void {
    for (const plan of plans) this.plans.set(`${providerKeyOf(plan.provider)}/${plan.planId}`, structuredClone(plan))
  }

  public listPlans(provider?: string): readonly PlanRecord[] {
    return [...this.plans.values()]
      .filter((row) => provider === undefined || row.provider === provider)
      .map((row) => structuredClone(row))
  }

  public getFx(): FxRate | undefined {
    return this.fx === undefined ? undefined : structuredClone(this.fx)
  }

  public putFx(rate: FxRate): void {
    this.fx = structuredClone(rate)
  }

  public getSourceState(provider: string, source: string): PriceSourceState | undefined {
    const row = this.sources.get(`${providerKeyOf(provider)}/${source}`)
    return row === undefined ? undefined : structuredClone(row)
  }

  public putSourceState(state: PriceSourceState): void {
    this.sources.set(`${providerKeyOf(state.provider)}/${state.source}`, structuredClone(state))
  }

  public listSourceStates(provider?: string): readonly PriceSourceState[] {
    return [...this.sources.values()]
      .filter((row) => provider === undefined || row.provider === provider)
      .map((row) => structuredClone(row))
  }
}
