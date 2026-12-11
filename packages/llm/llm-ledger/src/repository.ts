/**
 * In-memory ledger repository. The write path is the reference behavior: one
 * hourly row per pricing reference, immutable cost, session watermark dedupe,
 * daily rollup before garbage collection.
 *
 * @module @dsh/llm-ledger/repository
 */

import { modelKeyOf, providerKeyOf } from "@dsh/llm-catalog-kit"
import type {
  AuditRow,
  BalanceRow,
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

/** Add one usage row to a bucket. */
function addToBucket(bucket: Bucket, row: UsageRow): void {
  bucket.input += row.metered.input ?? 0
  bucket.output += row.metered.output ?? 0
  bucket.cacheRead += row.metered.cacheRead ?? 0
  bucket.cacheWrite += row.metered.cacheWrite ?? 0
  bucket.requests += row.metered.requests ?? 0
  if (row.cost !== undefined) {
    bucket.costs.set(row.cost.currency, (bucket.costs.get(row.cost.currency) ?? 0) + row.cost.amount)
  }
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
  private readonly rolledUp = new Set<string>()
  private readonly balances = new Map<string, BalanceRow>()
  private readonly plans = new Map<string, PlanRow>()
  private readonly audits: AuditRow[] = []
  private readonly watermarks = new Map<string, number>()
  private readonly onChange: () => void

  /** @param options - persistence hook. */
  constructor(options: LedgerOptions = {}) {
    this.onChange = options.onChange ?? (() => undefined)
  }

  /** Record one usage row, accumulating by default. */
  public recordUsage(row: UsageRow, mode: "accumulate" | "replace" = "accumulate"): void {
    assertUsage(row)
    const key = usageKey(row)
    const current = this.usage.get(key)
    if (mode === "replace" || current === undefined) {
      this.usage.set(key, structuredClone(row))
      this.onChange()
      return
    }
    const cost = mergeCost(current.cost, row.cost)
    this.usage.set(key, {
      ...current,
      metered: mergeMetered(current.metered, row.metered),
      ...(cost === undefined ? {} : { cost }),
      source: row.source,
    })
    this.onChange()
  }

  /** Record several rows atomically: validate every row before writing any. */
  public recordUsageBatch(rows: readonly UsageRow[]): void {
    for (const row of rows) assertUsage(row)
    for (const row of rows) this.recordUsage(row)
  }

  /** Journal one event-sourced usage row with `(sessionId, seq)` dedupe. */
  public journalUsage(request: JournalRequest): { readonly recorded: boolean; readonly reason?: "duplicate" | "regression" } {
    const current = this.watermarks.get(request.sessionId)
    if (current !== undefined && request.seq <= current) {
      return { recorded: false, reason: "duplicate" }
    }
    this.recordUsage(request.row)
    this.watermarks.set(request.sessionId, request.seq)
    this.onChange()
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
    const rows = this.listUsage({ ...filter, unit: "token" })
    const buckets = new Map<string, Bucket>()
    const currencies = new Set<string>()
    for (const row of rows) {
      const key = filter.bucket === "day" ? row.hour.slice(0, 10) : row.hour
      const bucket = buckets.get(key) ?? emptyBucket()
      addToBucket(bucket, row)
      buckets.set(key, bucket)
      if (row.cost !== undefined) currencies.add(row.cost.currency)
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
    const series = this.usageSeries({ from: day, to: day, bucket: "day" })
    const point = series.points.find((item) => item.bucket === day) ?? zeroPoint(day)
    this.daily.set(day, structuredClone(point))
    this.rolledUp.add(day)
    this.onChange()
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
    if (deleted > 0) this.onChange()
    return deleted
  }

  /** Upsert one balance row. */
  public recordBalance(row: BalanceRow): void {
    const key = `${providerKeyOf(row.provider)}/${row.scope}/${row.windowId ?? ""}/${row.unit}`
    this.balances.set(key, structuredClone(row))
    this.onChange()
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
    this.onChange()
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
    this.onChange()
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
    const providers = [...new Set(this.listUsage({ unit: "token" }).map((row) => row.provider))]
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
    this.rolledUp.clear()
    this.balances.clear()
    this.plans.clear()
    this.audits.length = 0
    this.watermarks.clear()
    for (const row of snapshot.usage) this.usage.set(usageKey(row), structuredClone(row))
    for (const entry of snapshot.daily) this.daily.set(entry.day, structuredClone(entry.point))
    for (const day of snapshot.rolledUp) this.rolledUp.add(day)
    for (const row of snapshot.balances) {
      this.balances.set(`${providerKeyOf(row.provider)}/${row.scope}/${row.windowId ?? ""}/${row.unit}`, structuredClone(row))
    }
    for (const row of snapshot.plans) this.plans.set(`${providerKeyOf(row.provider)}/${row.planId}`, structuredClone(row))
    for (const row of snapshot.audits) this.audits.push(structuredClone(row))
    for (const entry of snapshot.watermarks) this.watermarks.set(entry.sessionId, entry.seq)
  }
}
