import { describe, expect, it } from "vitest"
import { LlmEventBus } from "@dsh/llm-catalog-kit"
import { LlmCatalogBus, MemoryCatalogStore } from "@dsh/llm-catalog"
import { createPiAiSource, type PiAiCatalogReader } from "@dsh/llm-source-pi-ai"
import { createUpstreamPriceSource, deepseekPricingAdapter } from "@dsh/llm-price-upstream"
import { LedgerRepository } from "@dsh/llm-ledger"
import { LlmAccounting, MemoryAccountingStore } from "@dsh/llm-accounting"
import { LlmController } from "@dsh/llm-controller"
import { LlmAccountingController } from "@dsh/llm-accounting-controller"
import { modelRowViews, providerCardView } from "@dsh/ui-settings-models"
import { usageOverviewView } from "@dsh/ui-accounting"

const reader: PiAiCatalogReader = {
  builtinProviders: () => [{ id: "deepseek", name: "DeepSeek", baseUrl: "https://api.deepseek.com" }],
  getBuiltinModels: () => [{
    id: "deepseek-v4-pro",
    name: "DeepSeek V4 Pro",
    api: "openai-completions",
    contextWindow: 1_000_000,
    maxTokens: 384_000,
    input: ["text"],
    reasoning: true,
    thinkingLevelMap: { low: "low", high: "high" },
    cost: { input: 1.32, output: 3.96, cacheRead: 0.044, cacheWrite: 0 },
  }],
  generatedAt: () => "2026-12-03T12:16:54.054Z",
}

const now = new Date("2026-12-10T01:00:00+08:00")

describe("LLM domain end to end", () => {
  it("catalogs, prices, records usage, and projects settings views", async () => {
    const events = new LlmEventBus()
    const catalog = new LlmCatalogBus(new MemoryCatalogStore(), { now: () => now, events })
    catalog.registerSource(createPiAiSource(reader))
    const synced = await catalog.sync("deepseek")
    expect(synced.ok).toBe(true)
    expect(catalog.listModels("deepseek")).toHaveLength(1)

    const priceSource = createUpstreamPriceSource([deepseekPricingAdapter("https://example.test/deepseek")], {
      fetch: async () => new Response(JSON.stringify({
        currency: "CNY",
        models: {
          "deepseek-v4-pro": {
            input: 4,
            output: 12,
            offPeak: {
              id: "off-peak",
              label: "Off-peak",
              timezone: "Asia/Shanghai",
              startMinute: 30,
              endMinute: 510,
              rates: { input: 2, output: 6 },
            },
          },
        },
      })),
      now: () => now,
    })
    const priced = await priceSource.fetch("deepseek")
    expect(priced.ok).toBe(true)
    if (!priced.ok) return

    const ledger = new LedgerRepository()
    const accounting = new LlmAccounting(new MemoryAccountingStore(), ledger, { now: () => now, events })
    accounting.upsertAccount({ provider: "deepseek", billingMode: "payg", currency: "CNY", unit: "token", enabled: true })
    for (const book of priced.books) accounting.upsertBook(book)
    accounting.recordUsage({
      provider: "deepseek",
      model: "deepseek-v4-pro",
      hour: "2026-12-10T01",
      attribution: "start",
      unit: "token",
      metered: { input: 1_000_000, output: 100_000 },
      source: "token-meter",
    })

    const read = new LlmController(catalog, accounting, { now: () => now })
    const [model] = read.listModels("deepseek")
    expect(model?.priceState).toBe("off-peak")
    expect(model?.quote?.rates.input).toBe(2)
    expect(read.dashboard("2026-12-10").priceStates[0]?.state).toBe("off-peak")

    const [providerCard] = read.listProviders()
    expect(providerCard).toBeDefined()
    if (providerCard === undefined) return
    const providerView = providerCardView(providerCard)
    expect(providerView.month.cost).toBeDefined()
    const [rowView] = modelRowViews(read.listModels("deepseek"))
    expect(rowView?.effectivePrice).toContain("¥")

    const usageView = usageOverviewView(read.dashboard("2026-12-10"), read.usageSeries({
      from: "2026-12-10",
      to: "2026-12-10",
      bucket: "day",
    }))
    expect(usageView.month.input).toBe("1000000")
    expect(usageView.prices[0]?.state).toBe("off-peak")

    const write = new LlmAccountingController(catalog, accounting)
    write.patchOverlay("deepseek", "deepseek-v4-pro", { hidden: true })
    write.applyServing("deepseek")
    expect(read.listModels("deepseek")[0]?.selectable).toBe(false)
    expect(read.priceWarnings("deepseek")).toEqual([{ provider: "deepseek", model: "deepseek-v4-pro", warnings: [] }])
  })
})
