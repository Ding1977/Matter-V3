/**
 * Durable JSON accounting store. The snapshot is small (accounts, current
 * books, plans, one FX rate, source cursors) and is rewritten atomically.
 *
 * @module @matter/llm-accounting/json-store
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"
import { modelKeyOf, providerKeyOf } from "@matter/llm-catalog-kit"
import type { FxRate, PlanRecord, PriceBook } from "@matter/llm-pricing"
import type { AccountingStore } from "./store.ts"
import type { PriceSourceState, ProviderAccount } from "./types.ts"

/** On-disk accounting shape. */
export interface AccountingStoreSnapshot {
  /** Format version. */
  readonly version: 1
  /** Provider accounts. */
  readonly accounts: readonly ProviderAccount[]
  /** Current price books. */
  readonly books: readonly PriceBook[]
  /** Plans. */
  readonly plans: readonly PlanRecord[]
  /** Manual FX rate. */
  readonly fx?: FxRate
  /** Price source cursors. */
  readonly sources: readonly PriceSourceState[]
}

/** Empty snapshot. */
function emptySnapshot(): AccountingStoreSnapshot {
  return { version: 1, accounts: [], books: [], plans: [], sources: [] }
}

/** Read a snapshot; a missing file is empty state. */
function readSnapshot(path: string): AccountingStoreSnapshot {
  if (!existsSync(path)) return emptySnapshot()
  const parsed: unknown = JSON.parse(readFileSync(path, "utf8"))
  if (parsed === null || typeof parsed !== "object") throw new Error(`accounting store ${path}: not an object`)
  const record = parsed as Partial<AccountingStoreSnapshot>
  if (record.version !== 1) throw new Error(`accounting store ${path}: unsupported version`)
  return {
    version: 1,
    accounts: Array.isArray(record.accounts) ? record.accounts : [],
    books: Array.isArray(record.books) ? record.books : [],
    plans: Array.isArray(record.plans) ? record.plans : [],
    ...(record.fx === undefined ? {} : { fx: record.fx }),
    sources: Array.isArray(record.sources) ? record.sources : [],
  }
}

/** Write one snapshot atomically. */
function writeSnapshot(path: string, snapshot: AccountingStoreSnapshot): void {
  mkdirSync(dirname(path), { recursive: true })
  const temporary = `${path}.tmp`
  writeFileSync(temporary, `${JSON.stringify(snapshot, null, 2)}\n`)
  renameSync(temporary, path)
}

/** Durable accounting store backed by one JSON file. */
export class JsonAccountingStore implements AccountingStore {
  private readonly path: string
  private readonly accounts = new Map<string, ProviderAccount>()
  private readonly books = new Map<string, PriceBook>()
  private readonly plans = new Map<string, PlanRecord>()
  private readonly sources = new Map<string, PriceSourceState>()
  private fx: FxRate | undefined

  /** @param path - snapshot file. */
  constructor(path: string) {
    this.path = path
    const snapshot = readSnapshot(path)
    for (const row of snapshot.accounts) this.accounts.set(providerKeyOf(row.provider), structuredClone(row))
    for (const row of snapshot.books) this.books.set(modelKeyOf(row.provider, row.model), structuredClone(row))
    for (const row of snapshot.plans) this.plans.set(`${providerKeyOf(row.provider)}/${row.planId}`, structuredClone(row))
    for (const row of snapshot.sources) this.sources.set(`${providerKeyOf(row.provider)}/${row.source}`, structuredClone(row))
    this.fx = snapshot.fx === undefined ? undefined : structuredClone(snapshot.fx)
  }

  /** Persist the current state. */
  private flush(): void {
    writeSnapshot(this.path, {
      version: 1,
      accounts: [...this.accounts.values()],
      books: [...this.books.values()],
      plans: [...this.plans.values()],
      ...(this.fx === undefined ? {} : { fx: this.fx }),
      sources: [...this.sources.values()],
    })
  }

  public getAccount(provider: string): ProviderAccount | undefined {
    const row = this.accounts.get(providerKeyOf(provider))
    return row === undefined ? undefined : structuredClone(row)
  }

  public putAccount(account: ProviderAccount): void {
    this.accounts.set(providerKeyOf(account.provider), structuredClone(account))
    this.flush()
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
    this.flush()
  }

  public putBooks(books: readonly PriceBook[]): void {
    for (const book of books) this.books.set(modelKeyOf(book.provider, book.model), structuredClone(book))
    this.flush()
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
    this.flush()
  }

  public putPlans(plans: readonly PlanRecord[]): void {
    for (const plan of plans) this.plans.set(`${providerKeyOf(plan.provider)}/${plan.planId}`, structuredClone(plan))
    this.flush()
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
    this.flush()
  }

  public getSourceState(provider: string, source: string): PriceSourceState | undefined {
    const row = this.sources.get(`${providerKeyOf(provider)}/${source}`)
    return row === undefined ? undefined : structuredClone(row)
  }

  public putSourceState(state: PriceSourceState): void {
    this.sources.set(`${providerKeyOf(state.provider)}/${state.source}`, structuredClone(state))
    this.flush()
  }

  public listSourceStates(provider?: string): readonly PriceSourceState[] {
    return [...this.sources.values()]
      .filter((row) => provider === undefined || row.provider === provider)
      .map((row) => structuredClone(row))
  }
}
