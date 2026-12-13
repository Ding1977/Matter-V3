import { describe, expect, it } from "vitest"
import { priceBookVersion, type FxRate, type PriceBook } from "@matter/llm-pricing"
import type { BalanceAdapter } from "@matter/llm-balance"
import { LedgerRepository } from "@matter/llm-ledger"
import { LlmAccounting } from "../src/accounting.ts"
import { MemoryAccountingStore } from "../src/store.ts"

const verifiedAt = "2026-12-10T00:00:00.000Z"

function book(overrides: Partial<Omit<PriceBook, "version">> = {}): PriceBook {
  const draft: Omit<PriceBook, "version"> = {
    provider: "deepseek",
    model: "deepseek-v4-pro",
    currency: "CNY",
    unit: "per_million_tokens",
    base: { input: 4, output: 12 },
    windows: [{
      id: "off-peak",
      label: "Off-peak",
      timezone: "Asia/Shanghai",
      startMinute: 30,
      endMinute: 510,
      rates: { input: 2, output: 6 },
    }],
    promotions: [],
    source: "upstream",
    verifiedAt,
    ...overrides,
  }
  return { ...draft, version: priceBookVersion(draft) }
}

function setup(): { accounting: LlmAccounting; ledger: LedgerRepository } {
  const ledger = new LedgerRepository()
  const accounting = new LlmAccounting(new MemoryAccountingStore(), ledger, {
    now: () => new Date("2026-12-10T01:00:00+08:00"),
  })
  return { accounting, ledger }
}

const fx: FxRate = {
  from: "USD",
  to: "CNY",
  rate: 7.2,
  asOf: "2026-12-09T00:00:00.000Z",
  source: "manual",
}

describe("accounting facade", () => {
  it("writes an off-peak cost with the applied window", () => {
    const { accounting, ledger } = setup()
    accounting.upsertBook(book())
    const row = accounting.recordUsage({
      provider: "deepseek",
      model: "deepseek-v4-pro",
      hour: "2026-12-10T01",
      attribution: "start",
      unit: "token",
      metered: { input: 1_000_000, output: 0 },
      source: "token-meter",
      at: new Date("2026-12-10T01:00:00+08:00"),
    })
    expect(row.cost?.amount).toBeCloseTo(2)
    expect(row.cost?.currency).toBe("CNY")
    expect(row.windowId).toBe("off-peak")
    expect(row.pricingRef).toBe(book().version)
    expect(ledger.listUsage()).toHaveLength(1)
  })

  it("converts a USD book to CNY and keeps the original amount", () => {
    const { accounting } = setup()
    accounting.upsertBook(book({ currency: "USD", base: { input: 2, output: 8 }, windows: [] }))
    accounting.setFx(fx)
    const row = accounting.recordUsage({
      provider: "deepseek",
      model: "deepseek-v4-pro",
      hour: "2026-12-10T12",
      attribution: "start",
      unit: "token",
      metered: { input: 1_000_000, output: 0 },
      source: "token-meter",
      at: new Date("2026-12-10T12:00:00+08:00"),
    })
    expect(row.cost?.amount).toBeCloseTo(14.4)
    expect(row.cost?.original?.amount).toBeCloseTo(2)
    expect(row.cost?.original?.currency).toBe("USD")
  })

  it("keeps the upstream currency when FX is missing", () => {
    const { accounting } = setup()
    accounting.upsertBook(book({ currency: "USD", base: { input: 2, output: 8 }, windows: [] }))
    const row = accounting.recordUsage({
      provider: "deepseek",
      model: "deepseek-v4-pro",
      hour: "2026-12-10T12",
      attribution: "start",
      unit: "token",
      metered: { input: 1_000_000 },
      source: "token-meter",
      at: new Date("2026-12-10T12:00:00+08:00"),
    })
    expect(row.cost?.currency).toBe("USD")
    expect(row.cost?.fxMissing).toBe(true)
  })

  it("records usage without a price book", () => {
    const { accounting } = setup()
    const row = accounting.recordUsage({
      provider: "unknown",
      model: "x",
      hour: "2026-12-10T12",
      attribution: "start",
      unit: "token",
      metered: { input: 10 },
      source: "token-meter",
    })
    expect(row.cost).toBeUndefined()
    expect(row.pricingRef).toBeUndefined()
  })

  it("stores accounts and plans", () => {
    const { accounting } = setup()
    accounting.upsertAccount({ provider: "opencode", billingMode: "plan", currency: "CNY", unit: "credit", enabled: true })
    accounting.upsertPlan({
      provider: "opencode",
      planId: "go",
      name: "Go",
      price: { amount: 10, currency: "USD", period: "month" },
      source: "upstream",
      verifiedAt,
    })
    expect(accounting.getAccount("opencode")?.billingMode).toBe("plan")
    expect(accounting.listPlans("opencode")).toHaveLength(1)
  })

  it("keeps the last good balance and marks it stale on failure", () => {
    const { accounting } = setup()
    accounting.applyBalance({
      ok: true,
      provider: "deepseek",
      windows: [{ id: "CNY", label: "Balance CNY", unit: "money", quotaRemaining: 12, currency: "CNY" }],
      fetchedAt: "2026-12-10T00:00:00.000Z",
    })
    expect(accounting.listBalances("deepseek")[0]?.stale).toBe(false)
    accounting.applyBalance({ ok: false, provider: "deepseek", errorKind: "network", message: "offline" })
    const [row] = accounting.listBalances("deepseek")
    expect(row?.quotaRemaining).toBe(12)
    expect(row?.stale).toBe(true)
    expect(row?.errorKind).toBe("network")
  })

  it("reads the dashboard", () => {
    const { accounting } = setup()
    accounting.upsertBook(book())
    accounting.recordUsage({
      provider: "deepseek",
      model: "deepseek-v4-pro",
      hour: "2026-12-10T01",
      attribution: "start",
      unit: "token",
      metered: { input: 1_000 },
      source: "token-meter",
      at: new Date("2026-12-10T01:00:00+08:00"),
    })
    const dashboard = accounting.dashboard("2026-12-10")
    expect(dashboard.heatmap).toHaveLength(364)
    expect(dashboard.month.input).toBe(1_000)
  })

  it("refreshes prices from sources and keeps the first book", async () => {
    const { accounting } = setup()
    const source = {
      id: "upstream",
      supports: () => true,
      fetch: async () => ({
        ok: true as const,
        applicable: true as const,
        books: [book()],
        plans: [{
          provider: "deepseek",
          planId: "go",
          name: "Go",
          price: { amount: 10, currency: "USD", period: "month" as const },
          source: "upstream" as const,
          verifiedAt,
        }],
        version: "v1",
        observedAt: "2026-12-10T00:00:00.000Z",
      }),
    }
    const result = await accounting.refreshPrices([source], "deepseek")
    expect(result.ok).toBe(true)
    expect(result.books).toBe(1)
    expect(result.plans).toBe(1)
    expect(accounting.getQuote("deepseek", "deepseek-v4-pro", new Date("2026-12-10T12:00:00+08:00"))?.rates.input).toBe(4)
    expect(accounting.listPriceSources("deepseek")[0]?.version).toBe("v1")
  })

  it("keeps the first source's book when several sources overlap", async () => {
    const { accounting } = setup()
    const first = {
      id: "upstream",
      supports: () => true,
      fetch: async () => ({
        ok: true as const,
        applicable: true as const,
        books: [book()],
        version: "v1",
        observedAt: verifiedAt,
      }),
    }
    const second = {
      id: "models.dev",
      supports: () => true,
      fetch: async () => ({
        ok: true as const,
        applicable: true as const,
        books: [book({ base: { input: 99, output: 99 } })],
        version: "v2",
        observedAt: verifiedAt,
      }),
    }
    await accounting.refreshPrices([first, second], "deepseek")
    expect(accounting.getQuote("deepseek", "deepseek-v4-pro", new Date("2026-12-10T12:00:00+08:00"))?.rates.input).toBe(4)
  })

  it("keeps old prices when every source fails", async () => {
    const { accounting } = setup()
    accounting.upsertBook(book())
    const source = {
      id: "upstream",
      supports: () => true,
      fetch: async () => ({ ok: false as const, applicable: true as const, error: "offline" }),
    }
    const result = await accounting.refreshPrices([source], "deepseek")
    expect(result.ok).toBe(false)
    expect(accounting.listPriceSources("deepseek")[0]?.lastError).toBe("offline")
    expect(accounting.getQuote("deepseek", "deepseek-v4-pro", new Date("2026-12-10T12:00:00+08:00"))?.rates.input).toBe(4)
  })

  it("rejects an invalid price book before storing it", async () => {
    const { accounting } = setup()
    const invalid = book({
      windows: [{
        id: "bad",
        label: "Bad",
        timezone: "UTC",
        startMinute: 2_000,
        endMinute: 60,
        rates: { input: 1, output: 1 },
      }],
    })
    const source = {
      id: "upstream",
      supports: () => true,
      fetch: async () => ({
        ok: true as const,
        applicable: true as const,
        books: [invalid],
        version: "v1",
        observedAt: verifiedAt,
      }),
    }
    const result = await accounting.refreshPrices([source], "deepseek")
    expect(result.ok).toBe(false)
    expect(accounting.listBooks("deepseek")).toHaveLength(0)
    expect(accounting.listPriceSources("deepseek")[0]?.lastError).toMatch(/invalid price book/)
  })

  it("marks windows missing from a successful refresh stale", () => {
    const { accounting } = setup()
    const at = "2026-12-10T00:00:00.000Z"
    accounting.applyBalance({
      ok: true,
      provider: "deepseek",
      fetchedAt: at,
      windows: [
        { id: "5h", label: "5h", unit: "percent", quotaRemaining: 60 },
        { id: "week", label: "week", unit: "percent", quotaRemaining: 40 },
      ],
    })
    accounting.applyBalance({
      ok: true,
      provider: "deepseek",
      fetchedAt: at,
      windows: [{ id: "5h", label: "5h", unit: "percent", quotaRemaining: 70 }],
    })
    const rows = accounting.listBalances("deepseek")
    expect(rows.find((row) => row.windowId === "5h")?.stale).toBe(false)
    expect(rows.find((row) => row.windowId === "week")?.stale).toBe(true)
  })

  it("keeps one in-flight balance refresh per provider", async () => {
    const { accounting } = setup()
    let calls = 0
    const adapter: BalanceAdapter = {
      id: "test-balance",
      provider: "deepseek",
      credentialRef: "DEEPSEEK_API_KEY",
      url: "https://example.test/balance",
      headers: () => ({}),
      parse: () => [{ id: "CNY", label: "CNY", unit: "money", quotaRemaining: 10, currency: "CNY" }],
    }
    const deps = {
      fetch: (async () => {
        calls += 1
        await new Promise((resolve) => setTimeout(resolve, 5))
        return new Response("{}", { status: 200 })
      }) as typeof globalThis.fetch,
      credential: { resolve: async () => "key" },
      now: () => new Date(),
    }
    const [first, second] = await Promise.all([
      accounting.refreshBalances([adapter], deps),
      accounting.refreshBalances([adapter], deps),
    ])
    expect(calls).toBe(1)
    expect(first).toEqual(second)
    expect(accounting.listBalances("deepseek")).toHaveLength(1)
  })
})
