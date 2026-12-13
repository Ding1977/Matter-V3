import { describe, expect, it } from "vitest"
import { LlmEventBus, withFactsHash, type CatalogSource } from "@matter/llm-catalog-kit"
import { LlmCatalogBus, MemoryCatalogStore } from "@matter/llm-catalog"
import { createUpstreamPriceSource, deepseekPricingAdapter } from "@matter/llm-price-upstream"
import { LedgerRepository } from "@matter/llm-ledger"
import { LlmAccounting, MemoryAccountingStore } from "@matter/llm-accounting"
import { LlmController } from "@matter/llm-controller"
import { LlmAccountingController } from "@matter/llm-accounting-controller"
import { modelRowViews, providerCardView } from "@matter/ui-settings-models"
import { usageOverviewView } from "@matter/ui-accounting"

const now = new Date("2026-12-10T01:00:00+08:00")

const source: CatalogSource = {
  id: "pi-ai",
  supports: (provider) => provider === "deepseek",
  listProviders: () => [{ provider: "deepseek", displayName: "DeepSeek", baseUrl: "https://api.deepseek.com" }],
  async snapshot(provider) {
    if (provider !== "deepseek") return { ok: false, applicable: false, error: "not a fixture provider" }
    return {
      ok: true,
      applicable: true,
      snapshot: {
        provider,
        source: "pi-ai",
        version: "fixture",
        observedAt: now.toISOString(),
        providerFacts: { provider, displayName: "DeepSeek", baseUrl: "https://api.deepseek.com" },
        models: [withFactsHash({
          provider,
          id: "deepseek-v4-pro",
          name: "DeepSeek V4 Pro",
          displayName: "DeepSeek V4 Pro",
          type: "chat",
          api: "openai-completions",
          contextWindow: 1_000_000,
          maxTokens: 384_000,
          inputModalities: ["text"],
          reasoning: {
            supported: true,
            efforts: [{ id: "low", name: "low" }, { id: "high", name: "high" }],
          },
          cost: { input: 1.32, output: 3.96, cacheRead: 0.044, cacheWrite: 0, currency: "USD" },
          source: "pi-ai",
        })],
      },
    }
  },
}

describe("LLM domain end to end", () => {
  it("catalogs, prices, records usage, and projects settings views", async () => {
    const events = new LlmEventBus()
    const catalog = new LlmCatalogBus(new MemoryCatalogStore(), { now: () => now, events })
    catalog.registerSource(source)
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
