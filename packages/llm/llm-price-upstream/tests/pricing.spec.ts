import { describe, expect, it } from "vitest"
import {
  commandcodePricingAdapter,
  deepseekPricingAdapter,
  minimaxPricingAdapter,
  opencodeGoPricingAdapter,
  opencodePricingAdapter,
  zaiPricingAdapter,
} from "../src/adapters.ts"
import { createUpstreamPriceSource } from "../src/source.ts"

describe("upstream price adapters", () => {
  it("parses DeepSeek base rates and the off-peak window", () => {
    const parsed = deepseekPricingAdapter().parse({
      currency: "CNY",
      models: {
        "deepseek-v4-pro": {
          input: 4,
          output: 12,
          cacheRead: 0.4,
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
    })
    expect(parsed.books).toHaveLength(1)
    expect(parsed.books[0]?.base).toEqual({ input: 4, output: 12, cacheRead: 0.4 })
    expect(parsed.books[0]?.windows[0]?.id).toBe("off-peak")
    expect(parsed.books[0]?.version).toMatch(/^[0-9a-f]{64}$/)
  })

  it("parses OpenCode and CommandCode plans", () => {
    const plan = {
      planId: "go",
      name: "Go",
      price: { amount: 10, currency: "USD", period: "month" },
      credits: 100,
      limits: [{ id: "month", label: "Month", period: "month" }],
    }
    expect(opencodePricingAdapter().parse({ plans: [plan] }).plans?.[0]?.planId).toBe("go")
    expect(commandcodePricingAdapter().parse({ plans: [plan] }).plans?.[0]?.price.amount).toBe(10)
    expect(opencodeGoPricingAdapter().provider).toBe("opencode-go")
  })

  it("parses Z.ai and MiniMax books plus plans", () => {
    const payload = {
      currency: "CNY",
      models: { "glm-5": { input: 2, output: 8 } },
      plans: [{ planId: "coding", name: "Coding", price: { amount: 20, currency: "CNY", period: "month" } }],
    }
    expect(zaiPricingAdapter().parse(payload).books[0]?.model).toBe("glm-5")
    expect(minimaxPricingAdapter().parse(payload).plans?.[0]?.planId).toBe("coding")
  })

  it("rejects malformed payloads", () => {
    expect(() => deepseekPricingAdapter().parse({})).toThrow()
    expect(() => opencodePricingAdapter().parse({})).toThrow()
  })
})

describe("upstream price source", () => {
  it("fetches and versions one provider", async () => {
    const source = createUpstreamPriceSource([deepseekPricingAdapter("https://example.test/deepseek")], {
      fetch: async () => new Response(JSON.stringify({
        currency: "CNY",
        models: { "deepseek-v4-pro": { input: 4, output: 12 } },
      })),
      now: () => new Date("2026-12-10T00:00:00.000Z"),
    })
    expect(source.supports("deepseek")).toBe(true)
    expect(source.supports("zai")).toBe(false)
    const result = await source.fetch("deepseek")
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.books[0]?.provider).toBe("deepseek")
      expect(result.observedAt).toBe("2026-12-10T00:00:00.000Z")
      expect(result.version).toMatch(/^[0-9a-f]{64}$/)
    }
  })

  it("returns a structured failure for an HTTP error", async () => {
    const source = createUpstreamPriceSource([deepseekPricingAdapter("https://example.test/deepseek")], {
      fetch: async () => new Response("{}", { status: 503 }),
      now: () => new Date("2026-12-10T00:00:00.000Z"),
    })
    const result = await source.fetch("deepseek")
    expect(result).toMatchObject({ ok: false, applicable: true })
  })

  it("reports an inapplicable provider", async () => {
    const source = createUpstreamPriceSource([], {
      fetch: async () => new Response("{}"),
      now: () => new Date(),
    })
    const result = await source.fetch("zai")
    expect(result).toEqual({ ok: false, applicable: false, error: "no upstream price adapter for this provider" })
  })
})
