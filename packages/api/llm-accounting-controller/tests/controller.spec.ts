import { describe, expect, it } from "vitest"
import { LlmEventBus, withFactsHash, type CatalogModel, type CatalogSnapshot, type CatalogSource, type CatalogSourceResult } from "@matter/llm-catalog-kit"
import { LlmCatalogBus, MemoryCatalogStore } from "@matter/llm-catalog"
import { LedgerRepository } from "@matter/llm-ledger"
import { LlmAccounting, MemoryAccountingStore } from "@matter/llm-accounting"
import { priceBookVersion, type PriceBook } from "@matter/llm-pricing"
import { LlmAccountingController } from "../src/index.ts"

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
  public async snapshot(provider: string): Promise<CatalogSourceResult> {
    const snapshot: CatalogSnapshot = {
      provider,
      source: "pi-ai",
      version: "v1",
      observedAt: "2026-12-10T00:00:00.000Z",
      models: [model("a"), model("b")],
    }
    return { ok: true, applicable: true, snapshot }
  }
}

function book(): PriceBook {
  const draft: Omit<PriceBook, "version"> = {
    provider: "deepseek",
    model: "a",
    currency: "CNY",
    unit: "per_million_tokens",
    base: { input: 4, output: 12 },
    windows: [],
    promotions: [],
    source: "upstream",
    verifiedAt: "2026-12-10T00:00:00.000Z",
  }
  return { ...draft, version: priceBookVersion(draft) }
}

async function setup(): Promise<{ write: LlmAccountingController; ledger: LedgerRepository; catalog: LlmCatalogBus }> {
  const events = new LlmEventBus()
  const catalog = new LlmCatalogBus(new MemoryCatalogStore(), {
    now: () => new Date("2026-12-10T00:00:00.000Z"),
    events,
  })
  catalog.registerSource(new Source())
  await catalog.sync("deepseek")
  const ledger = new LedgerRepository()
  const accounting = new LlmAccounting(new MemoryAccountingStore(), ledger, {
    now: () => new Date("2026-12-10T00:00:00.000Z"),
    events,
  })
  return { write: new LlmAccountingController(catalog, accounting), ledger, catalog }
}

describe("llm accounting controller", () => {
  it("hides a model without changing served", async () => {
    const { write, catalog } = await setup()
    write.patchOverlay("deepseek", "a", { hidden: true })
    const row = catalog.listModels("deepseek").find((item) => item.model === "a")
    expect(row?.hidden).toBe(true)
    expect(row?.served).toBe(true)
    expect(row?.selectable).toBe(false)
  })

  it("applies serving for all providers", async () => {
    const { write, catalog } = await setup()
    write.patchOverlay("deepseek", "b", { blocked: true })
    const result = write.applyServing()
    expect(result.providers).toBe(1)
    expect(result.served).toBe(1)
    expect(catalog.listModels("deepseek").find((item) => item.model === "b")?.served).toBe(false)
  })

  it("switches to subset serving", async () => {
    const { write, catalog } = await setup()
    write.setServingMode("deepseek", "subset", ["a"])
    write.applyServing("deepseek")
    expect(catalog.directory("deepseek").served("deepseek")).toEqual(["a"])
  })

  it("writes account, book, usage, and FX", async () => {
    const { write, ledger } = await setup()
    write.upsertAccount({ provider: "deepseek", billingMode: "payg", currency: "CNY", unit: "token", enabled: true })
    write.upsertBook(book())
    write.setFx({ from: "USD", to: "CNY", rate: 7.2, asOf: "2026-12-10T00:00:00.000Z", source: "manual" })
    const row = write.recordUsage({
      provider: "deepseek",
      model: "a",
      hour: "2026-12-10T01",
      attribution: "start",
      unit: "token",
      metered: { input: 1_000_000 },
      source: "token-meter",
    })
    expect(row.cost?.amount).toBe(4)
    expect(ledger.listUsage()).toHaveLength(1)
  })
})
