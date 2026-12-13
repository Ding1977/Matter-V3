/**
 * In-memory ledger repository. The write path is the reference behavior: one
 * hourly row per pricing reference, immutable cost, session watermark dedupe,
 * daily rollup before garbage collection.
 *
 * @module @matter/llm-ledger/repository
 */

import { modelKeyOf, providerKeyOf } from "@matter/llm-catalog-kit"
import type {
  AuditRow,
  BalanceRow,
  DailyUsageRow,
  JournalRequest,
  LedgerCost,
  LedgerDashboard,
  LedgerSnapshot,
  LedgerUnit,
  PlanRow,
  ProviderUsageCard,
  UsageFilter,
  UsagePoint,
  UsageRow,
  UsageSummary,
} from "./types.ts"

const DAY_MS = 86_400_000
const HOUR_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}$/
const PRECISION_RANK: Readonly<Record<LedgerCost["precision"], number>> = {
  exact: 0,
  estimated: 1,
  mixed: 2,
}

/** Validate an hour bucket. */
function assertHour(hour: string): void {
  if (!HOUR_PATTERN.test(hour)) throw new Error(`usage hour must be YYYY-MM-DDTHH, got "${hour}"`)
}

/** Validate one non-negative finite number. */
function assertNumber(label: string, value: number | undefined): void {
  if (value !== undefined && (!Number.isFinite(value) || value < 0)) {
    throw new Error(`${label} must be a non-negative finite number`)
  }
}

/** Validate a usage row before writing it. */
function assertUsage(row: UsageRow): void {
  if (row.provider.length === 0 || row.model.length === 0) throw new Error("usage needs a provider and model")
  assertHour(row.hour)
  assertNumber("metered.input", row.metered.input)
  assertNumber("metered.output", row.metered.output)
  assertNumber("metered.cacheRead", row.metered.cacheRead)
  assertNumber("metered.cacheWrite", row.metered.cacheWrite)
  assertNumber("metered.requests", row.metered.requests)
  if (row.cost !== undefined) {
    if (!Number.isFinite(row.cost.amount) || row.cost.amount < 0) throw new Error("cost.amount must be non-negative")
    if (row.cost.currency.length === 0) throw new Error("cost.currency must be non-empty")
  }
}

/** Storage key for one hourly usage bucket. */
function usageKey(row: UsageRow): string {
  return `${modelKeyOf(row.provider, row.model)}/${row.hour}/${row.unit}/${row.pricingRef ?? ""}`
}

/** Storage key for one dimensional daily bucket. */
function dailyKey(row: DailyUsageRow): string {
  return `${row.day}/${modelKeyOf(row.provider, row.model)}/${row.unit}/${row.pricingRef ?? ""}`
}

/** Sum two optional numbers. */
function sum(left: number | undefined, right: number | undefined): number | undefined {
  if (left === undefined) return right
  if (right === undefined) return left
  return left + right
}

/** Merge two metered bundles. */
function mergeMetered(left: UsageRow["metered"], right: UsageRow["metered"]): UsageRow["metered"] {
  const input = sum(left.input, right.input)
  const output = sum(left.output, right.output)
  const cacheRead = sum(left.cacheRead, right.cacheRead)
  const cacheWrite = sum(left.cacheWrite, right.cacheWrite)
  const requests = sum(left.requests, right.requests)
  return {
    ...(input === undefined ? {} : { input }),
    ...(output === undefined ? {} : { output }),
    ...(cacheRead === undefined ? {} : { cacheRead }),
    ...(cacheWrite === undefined ? {} : { cacheWrite }),
    ...(requests === undefined ? {} : { requests }),
  }
}

/** Higher-precision label wins. */
function maxPrecision(left: LedgerCost["precision"], right: LedgerCost["precision"]): LedgerCost["precision"] {
  return PRECISION_RANK[left] >= PRECISION_RANK[right] ? left : right
}

/** Merge two immutable costs. Different currencies never get summed silently. */
function mergeCost(left: LedgerCost | undefined, right: LedgerCost | undefined): LedgerCost | undefined {
  if (left === undefined) return right
  if (right === undefined) return left
  if (left.currency !== right.currency) return { ...left, precision: "mixed" }
  const original = left.original !== undefined && right.original !== undefined && left.original.currency === right.original.currency
    ? { amount: left.original.amount + right.original.amount, currency: left.original.currency }
    : left.original ?? right.original
  return {
    amount: left.amount + right.amount,
    currency: left.currency,
    precision: maxPrecision(left.precision, right.precision),
    ...(original === undefined ? {} : { original }),
    ...(left.fx === undefined ? {} : { fx: left.fx }),
    ...(left.fxMissing === true || right.fxMissing === true ? { fxMissing: true } : {}),
  }
}

/** One aggregation bucket while building a series. */
interface Bucket {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  requests: number
  readonly costs: Map<string, number>
}

/** Empty bucket. */
function emptyBucket(): Bucket {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, requests: 0, costs: new Map<string, number>() }
}

/** Zero-filled usage point. */
function zeroPoint(bucket: string): UsagePoint {
  return { bucket, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, requests: 0, currency: "CNY" }
}

/** Convert one bucket to a point. */
function pointOf(bucket: string, value: Bucket): UsagePoint {
  const currencies = [...value.costs.keys()]
  let currency = "CNY"
  if (currencies.length > 1) currency = "mixed"
  else if (currencies.length === 1) currency = currencies[0] ?? "CNY"
  const cost = currencies.length === 1 ? value.costs.get(currency) : undefined
  return {
    bucket,
    input: value.input,
    output: value.output,
    cacheRead: value.cacheRead,
    cacheWrite: value.cacheWrite,
    requests: value.requests,
    ...(cost === undefined ? {} : { cost }),
    currency,
  }
}

/** Add one metered bundle and optional cost to a bucket. */
function addMeteredToBucket(bucket: Bucket, metered: UsageRow["metered"], cost: LedgerCost | undefined): void {
  bucket.input += metered.input ?? 0
  bucket.output += metered.output ?? 0
  bucket.cacheRead += metered.cacheRead ?? 0
  bucket.cacheWrite += metered.cacheWrite ?? 0
  bucket.requests += metered.requests ?? 0
  if (cost !== undefined) {
    bucket.costs.set(cost.currency, (bucket.costs.get(cost.currency) ?? 0) + cost.amount)
  }
}

/** Add one usage row to a bucket. */
function addToBucket(bucket: Bucket, row: UsageRow): void {
  addMeteredToBucket(bucket, row.metered, row.cost)
}

/** Options for the ledger repository. */
export interface LedgerOptions {
  /** Called after every mutation; durable stores use it to persist. */
  readonly onChange?: () => void
}

/** In-memory ledger repository. */
export class LedgerRepository {
  private readonly usage = new Map<string, UsageRow>()
  private readonly daily = new Map<string, UsagePoint>()
  private readonly dailyRows = new Map<string, DailyUsageRow>()
  private readonly rolledUp = new Set<string>()
  private readonly balances = new Map<string, BalanceRow>()
  private readonly plans = new Map<string, PlanRow>()
  private readonly audits: AuditRow[] = []
  private readonly watermarks = new Map<string, number>()
  private readonly onChange: () => void
  private batching = 0
  private pendingChange = false

  /** @param options - persistence hook. */
  constructor(options: LedgerOptions = {}) {
    this.onChange = options.onChange ?? (() => undefined)
  }

  /** Notify the owner, coalescing while a batch is open. */
  private changed(): void {
    if (this.batching > 0) {
      this.pendingChange = true
      return
    }
    this.onChange()
  }

  /**
   * Run one mutation batch and notify the owner at most once.
   * @param task - synchronous mutations.
   * @returns the task's return value.
   */
  public batch<T>(task: () => T): T {
    this.batching += 1
    try {
      return task()
    } finally {
      this.batching -= 1
      if (this.batching === 0 && this.pendingChange) {
        this.pendingChange = false
        this.onChange()
      }
    }
  }

  /** Record one usage row, accumulating by default. */
  public recordUsage(row: UsageRow, mode: "accumulate" | "replace" = "accumulate"): void {
    assertUsage(row)
    const key = usageKey(row)
    const current = this.usage.get(key)
    if (mode === "replace" || current === undefined) {
      this.usage.set(key, structuredClone(row))
      this.changed()
      return
    }
    const cost = mergeCost(current.cost, row.cost)
    this.usage.set(key, {
      ...current,
      metered: mergeMetered(current.metered, row.metered),
      ...(cost === undefined ? {} : { cost }),
      source: row.source,
    })
    this.changed()
  }

  /** Record several rows atomically: validate every row before writing any. */
  public recordUsageBatch(rows: readonly UsageRow[]): void {
    for (const row of rows) assertUsage(row)
    this.batch(() => {
      for (const row of rows) this.recordUsage(row)
    })
  }

  /** Journal one event-sourced usage row with `(sessionId, seq)` dedupe. */
  public journalUsage(request: JournalRequest): { readonly recorded: boolean; readonly reason?: "duplicate" | "regression" } {
    const current = this.watermarks.get(request.sessionId)
    if (current !== undefined && request.seq <= current) {
      return { recorded: false, reason: "duplicate" }
    }
    this.recordUsage(request.row)
    this.watermarks.set(request.sessionId, request.seq)
    this.changed()
    return { recorded: true }
  }

  /** Rows matching a filter, in insertion order. */
  public listUsage(filter: UsageFilter = {}): readonly UsageRow[] {
    return [...this.usage.values()]
      .filter((row) => filter.provider === undefined || row.provider === filter.provider)
      .filter((row) => filter.model === undefined || row.model === filter.model)
      .filter((row) => filter.unit === undefined || row.unit === filter.unit)
      .filter((row) => filter.from === undefined || row.hour >= filter.from)
      .filter((row) => filter.to === undefined || row.hour.slice(0, filter.to.length) <= filter.to)
      .map((row) => structuredClone(row))
  }

  /** Aggregate token usage into hourly or daily points. */
  public usageSeries(filter: UsageFilter & { readonly bucket: "hour" | "day" }): UsageSummary {
    const buckets = new Map<string, Bucket>()
    const currencies = new Set<string>()
    const add = (key: string, metered: UsageRow["metered"], cost: LedgerCost | undefined): void => {
      const bucket = buckets.get(key) ?? emptyBucket()
      addMeteredToBucket(bucket, metered, cost)
      buckets.set(key, bucket)
      if (cost !== undefined) currencies.add(cost.currency)
    }
    if (filter.bucket === "day") {
      const dailyDays = new Set<string>()
      for (const row of this.dailyRows.values()) {
        if (row.unit !== "token") continue
        dailyDays.add(row.day)
        if (filter.from !== undefined && row.day < filter.from) continue
        if (filter.to !== undefined && row.day > filter.to) continue
        if (filter.provider !== undefined && row.provider !== filter.provider) continue
        if (filter.model !== undefined && row.model !== filter.model) continue
        add(row.day, row.metered, row.cost)
      }
      // A day with dimensional rollups is already represented above; hourly
      // rows that still exist before GC would otherwise double count it.
      for (const row of this.listUsage({ ...filter, unit: "token" })) {
        const day = row.hour.slice(0, 10)
        if (dailyDays.has(day)) continue
        add(day, row.metered, row.cost)
      }
    } else {
      for (const row of this.listUsage({ ...filter, unit: "token" })) {
        add(row.hour, row.metered, row.cost)
      }
    }
    const points = [...buckets.entries()]
      .sort((left, right) => left[0].localeCompare(right[0]))
      .map(([key, bucket]) => pointOf(key, bucket))
    const total = [...buckets.values()].reduce((acc, bucket) => {
      acc.input += bucket.input
      acc.output += bucket.output
      acc.cacheRead += bucket.cacheRead
      acc.cacheWrite += bucket.cacheWrite
      acc.requests += bucket.requests
      for (const [currency, amount] of bucket.costs) acc.costs.set(currency, (acc.costs.get(currency) ?? 0) + amount)
      return acc
    }, emptyBucket())
    const totals = pointOf("total", total)
    const denominator = totals.input + totals.cacheRead
    return {
      from: filter.from ?? "",
      to: filter.to ?? "",
      bucket: filter.bucket,
      points,
      totals,
      ...(denominator === 0 ? {} : { cacheHitRate: totals.cacheRead / denominator }),
      mixedCurrency: currencies.size > 1,
    }
  }

  /** Roll one day's hourly rows into the daily map. */
  public rollupDay(day: string): UsagePoint {
    const rows = [...this.usage.values()].filter((row) => row.hour.slice(0, 10) === day)
    if (rows.length === 0) {
      const existing = this.daily.get(day)
      if (existing !== undefined) return structuredClone(existing)
    }
    for (const [key, row] of this.dailyRows) {
      if (row.day === day) this.dailyRows.delete(key)
    }
    for (const row of rows) {
      const draft: DailyUsageRow = {
        day,
        provider: row.provider,
        model: row.model,
        unit: row.unit,
        metered: row.metered,
        ...(row.cost === undefined ? {} : { cost: row.cost }),
        ...(row.pricingRef === undefined ? {} : { pricingRef: row.pricingRef }),
      }
      const key = dailyKey(draft)
      const current = this.dailyRows.get(key)
      if (current === undefined) {
        this.dailyRows.set(key, draft)
        continue
      }
      const cost = mergeCost(current.cost, row.cost)
      this.dailyRows.set(key, {
        ...current,
        metered: mergeMetered(current.metered, row.metered),
        ...(cost === undefined ? {} : { cost }),
      })
    }
    const bucket = emptyBucket()
    for (const row of this.dailyRows.values()) {
      if (row.day !== day || row.unit !== "token") continue
      addMeteredToBucket(bucket, row.metered, row.cost)
    }
    const point = pointOf(day, bucket)
    this.daily.set(day, structuredClone(point))
    this.rolledUp.add(day)
    this.changed()
    return point
  }

  /** Delete hourly rows older than a cutoff, only for rolled-up days. */
  public gc(beforeHour: string): number {
    let deleted = 0
    for (const [key, row] of this.usage) {
      if (row.hour >= beforeHour) continue
      const day = row.hour.slice(0, 10)
      if (!this.rolledUp.has(day)) continue
      this.usage.delete(key)
      deleted += 1
    }
    if (deleted > 0) this.changed()
    return deleted
  }

  /** Upsert one balance row. */
  public recordBalance(row: BalanceRow): void {
    const key = `${providerKeyOf(row.provider)}/${row.scope}/${row.windowId ?? ""}/${row.unit}`
    this.balances.set(key, structuredClone(row))
    this.changed()
  }

  /** Balances, optionally filtered by provider. */
  public listBalances(provider?: string): readonly BalanceRow[] {
    return [...this.balances.values()]
      .filter((row) => provider === undefined || row.provider === provider)
      .map((row) => structuredClone(row))
  }

  /** Upsert one plan row. */
  public recordPlan(row: PlanRow): void {
    this.plans.set(`${providerKeyOf(row.provider)}/${row.planId}`, structuredClone(row))
    this.changed()
  }

  /** Plans, optionally filtered by provider. */
  public listPlans(provider?: string): readonly PlanRow[] {
    return [...this.plans.values()]
      .filter((row) => provider === undefined || row.provider === provider)
      .map((row) => structuredClone(row))
  }

  /** Append one audit row. */
  public recordAudit(row: AuditRow): void {
    this.audits.push(structuredClone(row))
    this.changed()
  }

  /** Audit rows in append order. */
  public listAudits(): readonly AuditRow[] {
    return this.audits.map((row) => structuredClone(row))
  }

  /** Current-month totals for one YYYY-MM prefix. */
  public overview(month: string): UsagePoint {
    return this.usageSeries({ from: `${month}-01`, to: `${month}-31`, bucket: "day" }).totals
  }

  /** Dashboard read model. */
  public dashboard(to: string): LedgerDashboard {
    const date = to.slice(0, 10)
    const month = date.slice(0, 7)
    const monthSeries = this.usageSeries({ from: `${month}-01`, to: `${month}-31`, bucket: "day" })
    const end = Date.parse(`${date}T00:00:00.000Z`)
    const days: string[] = []
    for (let offset = 363; offset >= 0; offset -= 1) {
      days.push(new Date(end - offset * DAY_MS).toISOString().slice(0, 10))
    }
    const heatSeries = this.usageSeries({ from: days[0], to: days[days.length - 1], bucket: "day" })
    const byDay = new Map(heatSeries.points.map((point) => [point.bucket, point]))
    const heatmap = days.map((day) => byDay.get(day) ?? zeroPoint(day))
    const providers = [...new Set([
      ...this.listUsage({ unit: "token" }).map((row) => row.provider),
      ...[...this.dailyRows.values()].filter((row) => row.unit === "token").map((row) => row.provider),
    ])]
      .map((provider): ProviderUsageCard => ({
        provider,
        usage: this.usageSeries({ provider, from: `${month}-01`, to: `${month}-31`, bucket: "day" }).totals,
        balances: this.listBalances(provider),
      }))
    return {
      month: monthSeries.totals,
      balances: this.listBalances(),
      heatmap,
      providers,
    }
  }

  /** Serialize the full repository state. */
  public snapshot(): LedgerSnapshot {
    return {
      version: 1,
      usage: this.listUsage(),
      daily: [...this.daily.entries()].map(([day, point]) => ({ day, point: structuredClone(point) })),
      dailyRows: [...this.dailyRows.values()].map((row) => structuredClone(row)),
      rolledUp: [...this.rolledUp],
      balances: this.listBalances(),
      plans: this.listPlans(),
      audits: this.listAudits(),
      watermarks: [...this.watermarks.entries()].map(([sessionId, seq]) => ({ sessionId, seq })),
    }
  }

  /** Replace the full repository state from a snapshot. */
  public restore(snapshot: LedgerSnapshot): void {
    this.usage.clear()
    this.daily.clear()
    this.dailyRows.clear()
    this.rolledUp.clear()
    this.balances.clear()
    this.plans.clear()
    this.audits.length = 0
    this.watermarks.clear()
    for (const row of snapshot.usage) this.usage.set(usageKey(row), structuredClone(row))
    for (const entry of snapshot.daily) this.daily.set(entry.day, structuredClone(entry.point))
    for (const row of snapshot.dailyRows ?? []) this.dailyRows.set(dailyKey(row), structuredClone(row))
    for (const day of snapshot.rolledUp) this.rolledUp.add(day)
    for (const row of snapshot.balances) {
      this.balances.set(`${providerKeyOf(row.provider)}/${row.scope}/${row.windowId ?? ""}/${row.unit}`, structuredClone(row))
    }
    for (const row of snapshot.plans) this.plans.set(`${providerKeyOf(row.provider)}/${row.planId}`, structuredClone(row))
    for (const row of snapshot.audits) this.audits.push(structuredClone(row))
    for (const entry of snapshot.watermarks) this.watermarks.set(entry.sessionId, entry.seq)
  }
}
