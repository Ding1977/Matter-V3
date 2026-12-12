import { describe, expect, it } from "vitest"
import { LedgerRepository } from "../src/repository.ts"
import type { UsageRow } from "../src/types.ts"

function row(overrides: Partial<UsageRow> = {}): UsageRow {
  return {
    provider: "deepseek",
    model: "deepseek-v4-pro",
    hour: "2026-12-10T01",
    attribution: "start",
    unit: "token",
    metered: { input: 1_000, output: 200, cacheRead: 100, requests: 1 },
    cost: { amount: 1.5, currency: "CNY", precision: "exact" },
    pricingRef: "v1",
    windowId: "off-peak",
    source: "token-meter",
    ...overrides,
  }
}

describe("ledger repository", () => {
  it("accumulates the same hourly key", () => {
    const ledger = new LedgerRepository()
    ledger.recordUsage(row())
    ledger.recordUsage(row())
    const [stored] = ledger.listUsage()
    expect(stored?.metered.input).toBe(2_000)
    expect(stored?.cost?.amount).toBe(3)
  })

  it("keeps separate rows for different pricing references in one hour", () => {
    const ledger = new LedgerRepository()
    ledger.recordUsage(row({ pricingRef: "peak" }))
    ledger.recordUsage(row({ pricingRef: "off-peak" }))
    expect(ledger.listUsage()).toHaveLength(2)
    const series = ledger.usageSeries({ from: "2026-12-10", to: "2026-12-10", bucket: "day" })
    expect(series.totals.input).toBe(2_000)
  })

  it("deduplicates journaled events by session watermark", () => {
    const ledger = new LedgerRepository()
    expect(ledger.journalUsage({ sessionId: "s1", seq: 1, row: row() }).recorded).toBe(true)
    expect(ledger.journalUsage({ sessionId: "s1", seq: 1, row: row() })).toEqual({ recorded: false, reason: "duplicate" })
    expect(ledger.journalUsage({ sessionId: "s1", seq: 0, row: row() })).toEqual({ recorded: false, reason: "duplicate" })
    expect(ledger.journalUsage({ sessionId: "s1", seq: 2, row: row() }).recorded).toBe(true)
    expect(ledger.listUsage()).toHaveLength(1)
  })

  it("aggregates hourly and daily series", () => {
    const ledger = new LedgerRepository()
    ledger.recordUsage(row({ hour: "2026-12-10T01" }))
    ledger.recordUsage(row({ hour: "2026-12-10T02" }))
    const hourly = ledger.usageSeries({ from: "2026-12-10", to: "2026-12-10", bucket: "hour" })
    const daily = ledger.usageSeries({ from: "2026-12-10", to: "2026-12-10", bucket: "day" })
    expect(hourly.points).toHaveLength(2)
    expect(daily.points).toHaveLength(1)
    expect(daily.totals.input).toBe(2_000)
    expect(daily.cacheHitRate).toBeCloseTo(200 / 2_200)
  })

  it("reports mixed currencies instead of summing them", () => {
    const ledger = new LedgerRepository()
    ledger.recordUsage(row({ cost: { amount: 1, currency: "CNY", precision: "exact" } }))
    ledger.recordUsage(row({ hour: "2026-12-10T02", cost: { amount: 1, currency: "USD", precision: "exact" } }))
    const series = ledger.usageSeries({ from: "2026-12-10", to: "2026-12-10", bucket: "day" })
    expect(series.mixedCurrency).toBe(true)
    expect(series.totals.cost).toBeUndefined()
  })

  it("rolls up before garbage collection", () => {
    const ledger = new LedgerRepository()
    ledger.recordUsage(row({ hour: "2026-12-10T01" }))
    ledger.recordUsage(row({ hour: "2026-12-10T02" }))
    ledger.recordUsage(row({ hour: "2026-12-11T01" }))
    ledger.rollupDay("2026-12-10")
    expect(ledger.gc("2026-12-11T00")).toBe(2)
    expect(ledger.listUsage()).toHaveLength(1)
    expect(ledger.gc("2026-12-12T00")).toBe(0)
    expect(ledger.overview("2026-12").input).toBe(3_000)
    expect(ledger.usageSeries({ from: "2026-12-10", to: "2026-12-10", bucket: "day" }).totals.input).toBe(2_000)
    expect(ledger.usageSeries({ provider: "deepseek", from: "2026-12-10", to: "2026-12-10", bucket: "day" }).totals.input).toBe(2_000)
    const dashboard = ledger.dashboard("2026-12-12")
    expect(dashboard.heatmap.find((point) => point.bucket === "2026-12-10")?.input).toBe(2_000)
    expect(dashboard.providers.find((provider) => provider.provider === "deepseek")?.usage.input).toBe(3_000)
    const restored = new LedgerRepository()
    restored.restore(ledger.snapshot())
    expect(restored.usageSeries({ from: "2026-12-10", to: "2026-12-10", bucket: "day" }).totals.input).toBe(2_000)
  })

  it("validates a batch before writing any row", () => {
    const ledger = new LedgerRepository()
    expect(() => ledger.recordUsageBatch([row(), row({ hour: "bad" })])).toThrow()
    expect(ledger.listUsage()).toHaveLength(0)
  })

  it("notifies once for a usage batch", () => {
    let changes = 0
    const ledger = new LedgerRepository({ onChange: () => { changes += 1 } })
    ledger.recordUsageBatch([row(), row({ hour: "2026-12-10T02" })])
    expect(changes).toBe(1)
  })

  it("stores balances, plans, and audits", () => {
    const ledger = new LedgerRepository()
    ledger.recordBalance({
      provider: "deepseek",
      scope: "account",
      unit: "money",
      quotaRemaining: 12,
      currency: "CNY",
      fetchedAt: "2026-12-10T00:00:00.000Z",
      stale: false,
    })
    ledger.recordPlan({
      provider: "opencode",
      planId: "go",
      name: "Go",
      price: { amount: 10, currency: "USD", period: "month" },
      source: "upstream",
      verifiedAt: "2026-12-10T00:00:00.000Z",
    })
    ledger.recordAudit({ id: "a1", action: "refresh", result: "ok", at: "2026-12-10T00:00:00.000Z" })
    expect(ledger.listBalances()).toHaveLength(1)
    expect(ledger.listPlans("opencode")).toHaveLength(1)
    expect(ledger.listAudits()).toHaveLength(1)
  })

  it("builds a 364-day dashboard", () => {
    const ledger = new LedgerRepository()
    ledger.recordUsage(row())
    const dashboard = ledger.dashboard("2026-12-10")
    expect(dashboard.heatmap).toHaveLength(364)
    expect(dashboard.month.input).toBe(1_000)
    expect(dashboard.providers[0]?.provider).toBe("deepseek")
  })
})
