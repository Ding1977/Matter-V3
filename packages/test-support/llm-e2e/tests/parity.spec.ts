import { describe, expect, it } from "vitest"
import { LlmEventBus, withFactsHash, type CatalogSource } from "@matter/llm-catalog-kit"
import { LlmCatalogBus, MemoryCatalogStore } from "@matter/llm-catalog"
import { LedgerRepository } from "@matter/llm-ledger"
import { LlmAccounting, MemoryAccountingStore } from "@matter/llm-accounting"
import { LlmController } from "@matter/llm-controller"
import { modelRowViews, providerCardView } from "@matter/ui-settings-models"
import { usageOverviewView } from "@matter/ui-accounting"

const PROVIDER = "parity"
const MODEL = "parity-model"
const NOW = new Date("2026-12-10T01:00:00+08:00")

const SOURCE: CatalogSource = {
  id: "pi-ai",
  supports: (provider) => provider === PROVIDER,
  listProviders: () => [{ provider: PROVIDER, displayName: "Parity", baseUrl: "https://parity.test" }],
  async snapshot(provider) {
    return {
      ok: true,
      applicable: true,
      snapshot: {
        provider,
        source: "pi-ai",
        version: "parity-v1",
        observedAt: NOW.toISOString(),
        providerFacts: { provider, displayName: "Parity", baseUrl: "https://parity.test" },
        models: [withFactsHash({
          provider,
          id: MODEL,
          name: "Parity Model",
          displayName: "Parity Model",
          type: "chat",
          api: "openai-completions",
          contextWindow: 128_000,
          maxTokens: 8_192,
          inputModalities: ["text"],
          reasoning: {
            supported: true,
            efforts: [{ id: "low", name: "Low" }, { id: "high", name: "High" }],
            defaultEffort: "low",
          },
          source: "pi-ai",
        })],
      },
    }
  },
}

describe("product parity baseline", () => {
  it("keeps catalog, price, ledger, balance, settings, and token usage stable", async () => {
    const events = new LlmEventBus()
    const catalog = new LlmCatalogBus(new MemoryCatalogStore(), { now: () => NOW, events })
    catalog.registerSource(SOURCE)
    catalog.manage(PROVIDER)
    expect((await catalog.sync(PROVIDER)).ok).toBe(true)

    const ledger = new LedgerRepository()
    const accounting = new LlmAccounting(new MemoryAccountingStore(), ledger, { now: () => NOW, events })
    accounting.upsertAccount({
      provider: PROVIDER,
      billingMode: "payg",
      currency: "CNY",
      unit: "token",
      enabled: true,
    })
    accounting.upsertBook({
      provider: PROVIDER,
      model: MODEL,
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
      source: "manual",
      verifiedAt: NOW.toISOString(),
      version: "parity-book-v1",
    })
    const usage = accounting.recordUsage({
      provider: PROVIDER,
      model: MODEL,
      hour: "2026-12-10T01",
      attribution: "end",
      unit: "token",
      metered: { input: 1_000_000, output: 100_000, cacheRead: 20_000, requests: 1 },
      source: "token-meter",
      at: NOW,
    })
    accounting.applyBalance({
      ok: true,
      provider: PROVIDER,
      windows: [{
        id: "monthly",
        label: "Monthly",
        unit: "credit",
        quotaTotal: 100,
        quotaUsed: 25,
        quotaRemaining: 75,
        resetAt: "2027-01-01T00:00:00.000Z",
      }],
      fetchedAt: NOW.toISOString(),
    })

    const read = new LlmController(catalog, accounting, { now: () => NOW })
    const provider = read.listProviders().find((row) => row.provider === PROVIDER)
    const model = read.listModels(PROVIDER).find((row) => row.model === MODEL)
    const dashboard = read.dashboard("2026-12-10")
    const series = read.usageSeries({ from: "2026-12-10", to: "2026-12-10", bucket: "day" })

    expect(provider).toBeDefined()
    expect(model).toBeDefined()
    expect(provider === undefined ? undefined : providerCardView(provider)).toMatchSnapshot("settings-provider")
    expect(model === undefined ? undefined : modelRowViews([model])[0]).toMatchSnapshot("settings-model")
    expect(usageOverviewView(dashboard, series)).toMatchSnapshot("settings-usage")

    expect({
      catalog: {
        providers: read.listProviders().map((row) => ({
          provider: row.provider,
          displayName: row.displayName,
          enabled: row.enabled,
          inCatalog: row.inCatalog,
          servingMode: row.servingMode,
          modelCount: row.modelCount,
        })),
        models: read.listModels(PROVIDER).map((row) => ({
          provider: row.provider,
          model: row.model,
          name: row.name,
          status: row.status,
          source: row.source,
          served: row.served,
          selectable: row.selectable,
          contextWindow: row.contextWindow,
          maxTokens: row.maxTokens,
          priceState: row.priceState,
          quote: row.quote,
        })),
      },
      price: {
        state: model?.priceState,
        rates: model?.quote?.rates,
        currency: model?.quote?.currency,
      },
      ledger: {
        usage: ledger.listUsage().map((row) => ({
          provider: row.provider,
          model: row.model,
          hour: row.hour,
          attribution: row.attribution,
          unit: row.unit,
          metered: row.metered,
          cost: row.cost,
          pricingRef: row.pricingRef,
          windowId: row.windowId,
        })),
        daily: accounting.rollupDay("2026-12-10"),
      },
      balance: accounting.listBalances(PROVIDER).map((row) => ({
        provider: row.provider,
        scope: row.scope,
        windowId: row.windowId,
        unit: row.unit,
        quotaTotal: row.quotaTotal,
        quotaUsed: row.quotaUsed,
        quotaRemaining: row.quotaRemaining,
        resetAt: row.resetAt,
        stale: row.stale,
      })),
      tokenUsage: {
        metered: usage.metered,
        pricingRef: usage.pricingRef,
        windowId: usage.windowId,
      },
    }).toMatchSnapshot("domain-snapshot")
  })
})
