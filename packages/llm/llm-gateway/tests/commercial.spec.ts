import { describe, expect, it } from "vitest"
import { modelCommercialOf } from "../src/commercial.ts"
import { PriceCatalog, parsePricingConfig } from "../src/pricing.ts"
import { parseOpenRouterModels } from "../src/sources.ts"

function catalog(): PriceCatalog {
  return new PriceCatalog(parsePricingConfig({
    version: 1,
    books: [{
      provider: "opencode-go",
      model: "glm-5.3",
      currency: "USD",
      unit: "per_million_tokens",
      base: { input: 0.5, output: 1.5, cacheRead: 0.1 },
      windows: [{ id: "peak", label: "Peak", timezone: "UTC", startMinute: 60, endMinute: 240, multiplier: 2 }],
      promotions: [],
      source: "manual",
      verifiedAt: "2027-01-01T00:00:00.000Z",
      version: "v1",
    }],
  }))
}

describe("model commercial summary", () => {
  it("joins the price book, FX, offer facts, and monthly allowance usage", () => {
    const commercial = modelCommercialOf({
      provider: "opencode-go",
      model: "glm-5.3",
      offer: {
        featured: true,
        planLimits: { go: 200 },
        planUnit: "allowance_usd",
        peakWindows: [{ id: "peak-1", label: "工作日 01:00–04:00 UTC", multiplier: 2 }],
      },
    }, {
      pricing: catalog(),
      fx: { from: "USD", to: "CNY", rate: 7 },
      allowanceUsedMicros: 12_300_000,
      now: new Date("2027-01-01T00:00:00.000Z"),
    })
    expect(commercial?.price).toMatchObject({
      currency: "CNY", unit: "per_million_tokens", input: 3.5, output: 10.5, cacheRead: 0.7, source: "price-book", verifiedAt: "2027-01-01T00:00:00.000Z",
    })
    expect(commercial?.price?.windows).toEqual([{ label: "Peak", multiplier: 2 }])
    expect(commercial?.allowanceUsedMicros).toBe(12_300_000)
    expect(commercial?.offer?.planLimits).toEqual({ go: 200 })
    expect(commercial?.offer?.featured).toBe(true)
  })

  it("falls back to upstream reference cost and keeps tiers", () => {
    const commercial = modelCommercialOf({
      provider: "openrouter",
      model: "x/long",
      referenceCost: { input: 1, output: 2, currency: "USD" },
      offer: { free: false, expiresAt: "2027-01-10", priceTiers: [{ label: "输入 > 272K tokens", input: 2, output: 4 }] },
    }, {
      pricing: new PriceCatalog(),
      fx: { from: "USD", to: "CNY", rate: 7 },
      now: new Date("2027-01-01T00:00:00.000Z"),
    })
    expect(commercial?.price).toMatchObject({ currency: "CNY", unit: "per_million_tokens", input: 7, output: 14, source: "upstream" })
    expect(commercial?.price?.tiers).toEqual([{ label: "输入 > 272K tokens", input: 14, output: 28 }])
  })

  it("keeps the per-credit unit for multiplier books", () => {
    const pricing = new PriceCatalog(parsePricingConfig({
      version: 1,
      books: [{
        provider: "workbuddy-agent",
        model: "deepseek-v4-pro",
        currency: "credit",
        unit: "per_credit",
        base: { input: 0.51, output: 0.51 },
        windows: [],
        promotions: [],
        source: "upstream",
        verifiedAt: "2027-01-01T00:00:00.000Z",
        version: "v1",
      }],
    }))
    const commercial = modelCommercialOf({ provider: "workbuddy-agent", model: "deepseek-v4-pro" }, {
      pricing,
      now: new Date("2027-01-01T00:00:00.000Z"),
    })
    expect(commercial?.price).toMatchObject({ currency: "credit", unit: "per_credit", input: 0.51, output: 0.51 })
  })

  it("parses OpenRouter free flags, expiry dates, and long-context price tiers", () => {
    const models = parseOpenRouterModels({
      data: [{
        id: "vendor/model:free",
        name: "Vendor: Model",
        context_length: 300_000,
        pricing: {
          prompt: "0",
          completion: "0",
          overrides: [{ min_prompt_tokens: 272_000, prompt: "0.000002", completion: "0.000004", input_cache_read: "0.0000005" }],
        },
        expiration_date: "2027-01-10",
      }],
    }, { enabled: true } as never)
    expect(models[0]?.offer).toMatchObject({
      free: true,
      expiresAt: "2027-01-10",
      priceTiers: [{ label: "输入 > 272K tokens", input: 2, output: 4, cacheRead: 0.5 }],
    })
  })
})
