import { describe, expect, it } from "vitest"
import { LlmEventBus, withFactsHash, type CatalogModel, type CatalogSnapshot, type CatalogSource, type CatalogSourceResult } from "@matter/llm-catalog-kit"
import { LlmCatalogBus, MemoryCatalogStore } from "@matter/llm-catalog"
import { LedgerRepository } from "@matter/llm-ledger"
import { LlmAccounting, MemoryAccountingStore } from "@matter/llm-accounting"
import { priceBookVersion, type PriceBook } from "@matter/llm-pricing"
import { LlmController } from "../src/index.ts"

function model(id: string): CatalogModel {
  return withFactsHash({
    provider: "deepseek",
    id,
    name: `DeepSeek ${id}`,
    displayName: `DeepSeek ${id}`,
    type: "chat",
    api: "openai-completions",
    contextWindow: 1_000_000,
    maxTokens: 384_000,
    inputModalities: ["text"],
    source: "pi-ai",
  })
}

class Source implements CatalogSource {
  public readonly id = "pi-ai"
  public supports(provider: string): boolean {
    return provider === "deepseek"
  }
  public listProviders(): readonly { provider: string; displayName: string }[] {
    return [{ provider: "deepseek", displayName: "DeepSeek" }]
  }
  public async snapshot(provider: string): Promise<CatalogSourceResult> {
    const snapshot: CatalogSnapshot = {
      provider,
      source: "pi-ai",
      version: "v1",
      observedAt: "2026-12-10T00:00:00.000Z",
      providerFacts: { provider, displayName: "DeepSeek" },
      models: [model("deepseek-v4-pro")],
    }
    return { ok: true, applicable: true, snapshot }
  }
}

function book(): PriceBook {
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
    verifiedAt: "2026-12-10T00:00:00.000Z",
  }
  return { ...draft, version: priceBookVersion(draft) }
}

async function setup(): Promise<{ controller: LlmController; accounting: LlmAccounting }> {
  const events = new LlmEventBus()
  const bus = new LlmCatalogBus(new MemoryCatalogStore(), {
    now: () => new Date("2026-12-10T01:00:00+08:00"),
    events,
  })
  bus.registerSource(new Source())
  await bus.sync("deepseek")
  const ledger = new LedgerRepository()
  const accounting = new LlmAccounting(new MemoryAccountingStore(), ledger, {
    now: () => new Date("2026-12-10T01:00:00+08:00"),
    events,
  })
  accounting.upsertAccount({ provider: "deepseek", billingMode: "payg", currency: "CNY", unit: "token", enabled: true })
  accounting.upsertBook(book())
  accounting.recordUsage({
    provider: "deepseek",
    model: "deepseek-v4-pro",
    hour: "2026-12-10T01",
    attribution: "start",
    unit: "token",
    metered: { input: 1_000, output: 100 },
    source: "token-meter",
  })
  const controller = new LlmController(bus, accounting, { now: () => new Date("2026-12-10T01:00:00+08:00") })
  return { controller, accounting }
}

describe("llm controller", () => {
  it("joins provider cards with account and month usage", async () => {
    const { controller } = await setup()
    const [provider] = controller.listProviders()
    expect(provider?.provider).toBe("deepseek")
    expect(provider?.billingMode).toBe("payg")
    expect(provider?.currency).toBe("CNY")
    expect(provider?.month.input).toBe(1_000)
  })

  it("adds the effective quote and price state to model rows", async () => {
    const { controller } = await setup()
    const [row] = controller.listModels("deepseek")
    expect(row?.quote?.rates.input).toBe(2)
    expect(row?.priceState).toBe("off-peak")
    expect(row?.selectable).toBe(true)
  })

  it("returns selector, usage, and dashboard shapes", async () => {
    const { controller } = await setup()
    expect(controller.selectableOverview().total).toBe(1)
    const series = controller.usageSeries({ from: "2026-12-10", to: "2026-12-10", bucket: "day" })
    expect(series.totals.input).toBe(1_000)
    const dashboard = controller.dashboard("2026-12-10")
    expect(dashboard.heatmap).toHaveLength(364)
    expect(dashboard.priceStates[0]?.state).toBe("off-peak")
  })

  it("previews a quote and lists sources", async () => {
    const { controller } = await setup()
    expect(controller.previewQuote("deepseek", "deepseek-v4-pro")?.rates.input).toBe(2)
    expect(controller.listCatalogProviders()).toEqual([{ provider: "deepseek", displayName: "DeepSeek" }])
  })
})
