import { describe, expect, it } from "vitest"
import type { LlmDashboard } from "@matter/llm-controller"
import type { UsageSummary } from "@matter/llm-ledger"
import { emptyUsagePoint, usageOverviewView } from "../src/accounting.ts"

const point = (bucket: string, input: number): ReturnType<typeof emptyUsagePoint> => ({
  ...emptyUsagePoint(bucket),
  input,
})

const dashboard: LlmDashboard = {
  month: { ...point("total", 1_000), cost: 1.5 },
  balances: [],
  heatmap: [point("2026-12-09", 0), point("2026-12-10", 1_000)],
  providers: [{ provider: "deepseek", usage: point("total", 1_000), balances: [] }],
  priceStates: [
    { provider: "deepseek", model: "deepseek-v4-pro", state: "off-peak", currency: "CNY", nextChangeAt: "2026-12-10T00:30:00.000Z" },
  ],
}

const series: UsageSummary = {
  from: "2026-12-10",
  to: "2026-12-10",
  bucket: "day",
  points: [point("2026-12-10", 1_000)],
  totals: point("total", 1_000),
  cacheHitRate: 0.5,
  mixedCurrency: false,
}

describe("accounting view models", () => {
  it("formats totals, heatmap, providers, and prices", () => {
    const view = usageOverviewView(dashboard, series)
    expect(view.month.input).toBe("1000")
    expect(view.month.cost).toContain("1.50")
    expect(view.month.cacheHitRate).toBe("50.0%")
    expect(view.heatmap.map((cell) => cell.level)).toEqual([0, 4])
    expect(view.providers[0]?.provider).toBe("deepseek")
    expect(view.prices[0]?.state).toBe("off-peak")
  })
})
