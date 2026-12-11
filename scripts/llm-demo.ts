import { LlmEventBus } from "../packages/llm/llm-catalog-kit/src/index.ts"
import { LlmCatalogBus, MemoryCatalogStore } from "../packages/llm/llm-catalog/src/index.ts"
import { createPiAiSource, type PiAiCatalogReader } from "../packages/llm/llm-source-pi-ai/src/index.ts"
import { createUpstreamPriceSource, deepseekPricingAdapter } from "../packages/llm/llm-price-upstream/src/index.ts"
import { LlmAccounting, MemoryAccountingStore } from "../packages/llm/llm-accounting/src/index.ts"
import { LedgerRepository } from "../packages/llm/llm-ledger/src/index.ts"
import { LlmController } from "../packages/api/llm-controller/src/index.ts"
import { modelRowViews, providerCardView } from "../packages/client/ui-settings-models/src/index.ts"
import { usageOverviewView } from "../packages/client/ui-accounting/src/index.ts"

const now = new Date("2026-12-10T01:00:00+08:00")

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

async function main(): Promise<void> {
  const events = new LlmEventBus()
  const catalog = new LlmCatalogBus(new MemoryCatalogStore(), { now: () => now, events })
  catalog.registerSource(createPiAiSource(reader))
  const sync = await catalog.sync("deepseek")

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

  const ledger = new LedgerRepository()
  const accounting = new LlmAccounting(new MemoryAccountingStore(), ledger, { now: () => now, events })
  accounting.upsertAccount({ provider: "deepseek", billingMode: "payg", currency: "CNY", unit: "token", enabled: true })
  const prices = await accounting.refreshPrices([priceSource], "deepseek")
  const usage = accounting.recordUsage({
    provider: "deepseek",
    model: "deepseek-v4-pro",
    hour: "2026-12-10T01",
    attribution: "start",
    unit: "token",
    metered: { input: 1_000_000, output: 100_000 },
    source: "token-meter",
  })

  const read = new LlmController(catalog, accounting, { now: () => now })
  const provider = read.listProviders()[0]
  const model = read.listModels("deepseek")[0]
  const dashboard = read.dashboard("2026-12-10")
  const usageView = usageOverviewView(dashboard, read.usageSeries({ from: "2026-12-10", to: "2026-12-10", bucket: "day" }))

  console.log(JSON.stringify({
    sync: { ok: sync.ok, created: sync.created, version: sync.version?.slice(0, 12) },
    prices: { ok: prices.ok, books: prices.books },
    usage: { hour: usage.hour, cost: usage.cost, windowId: usage.windowId },
    provider: provider === undefined ? null : providerCardView(provider),
    model: modelRowViews([model]).map((row) => ({ title: row.title, state: row.priceState, effectivePrice: row.effectivePrice })),
    usageView,
  }, null, 2))
}

main().catch((error: unknown) => {
  console.error(error)
  process.exitCode = 1
})
