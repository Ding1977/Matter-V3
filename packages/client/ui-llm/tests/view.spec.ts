import { describe, expect, it } from "vitest"
import type { ModelCard, ProviderCard } from "@matter/llm-controller"
import { balanceView, priceText } from "../src/client/domain/index.ts"
import { modelRowViews, providerCardView } from "../src/view.ts"

const provider: ProviderCard = {
  provider: "deepseek",
  displayName: "DeepSeek",
  enabled: true,
  inCatalog: true,
  servingMode: "all",
  modelCount: 1,
  selectableCount: 1,
  billingMode: "payg",
  currency: "CNY",
  balances: [{
    provider: "deepseek",
    scope: "account",
    windowId: "CNY",
    unit: "money",
    quotaRemaining: 12.5,
    currency: "CNY",
    fetchedAt: "2026-12-10T00:00:00.000Z",
    stale: false,
  }],
  month: { bucket: "total", input: 1_000, output: 100, cacheRead: 10, cacheWrite: 0, requests: 1, cost: 1.5, currency: "CNY" },
}

const model: ModelCard = {
  provider: "deepseek",
  model: "deepseek-v4-pro",
  name: "DeepSeek V4 Pro",
  displayName: "DeepSeek V4 Pro",
  type: "chat",
  status: "known",
  source: "pi-ai",
  factsHash: "x",
  providerEnabled: true,
  providerInCatalog: true,
  inCatalog: true,
  served: true,
  selectable: true,
  hidden: false,
  blocked: false,
  pinned: false,
  contextWindow: 1_000_000,
  maxTokens: 384_000,
  inputModalities: ["text"],
  referenceCost: { input: 1.32, output: 3.96, currency: "USD" },
  quote: {
    provider: "deepseek",
    model: "deepseek-v4-pro",
    currency: "CNY",
    unit: "per_million_tokens",
    rates: { input: 2, output: 6 },
    applied: [{ kind: "window", id: "off-peak", label: "Off-peak" }],
    nextChangeAt: "2026-12-10T00:30:00.000Z",
    pricingRef: "v1",
  },
  priceState: "off-peak",
}

describe("settings view models", () => {
  it("formats a provider card", () => {
    const view = providerCardView(provider)
    expect(view.title).toBe("DeepSeek")
    expect(view.subtitle).toContain("payg")
    expect(view.balances[0]?.value).toContain("12.50")
    expect(view.month.cost).toContain("1.50")
    expect(view.warnings).toEqual([])
  })

  it("formats model reference and effective prices", () => {
    const [view] = modelRowViews([model])
    expect(view?.referencePrice).toContain("$")
    expect(view?.effectivePrice).toContain("¥")
    expect(view?.priceState).toBe("off-peak")
    expect(view?.modalities).toBe("text")
  })

  it("renders every window with a total as a remaining percentage", () => {
    const credit = balanceView({
      provider: "commandcode",
      scope: "window",
      windowId: "5h",
      unit: "credit",
      quotaTotal: 14,
      quotaRemaining: 13.882,
      fetchedAt: "2026-12-12T00:00:00.000Z",
      stale: false,
    })
    expect(credit.text).toBe("99%")
    expect(credit.percent).toBeCloseTo(99.157, 3)
    expect(balanceView({
      provider: "opencode-go",
      scope: "window",
      windowId: "week",
      unit: "percent",
      quotaRemaining: 12,
      fetchedAt: "2026-12-12T00:00:00.000Z",
      stale: false,
    })).toEqual({ percent: 12, text: "12%" })
  })

  it("keeps the absolute amount when the row reports no total", () => {
    expect(balanceView({
      provider: "commandcode",
      scope: "account",
      windowId: "month",
      unit: "credit",
      quotaRemaining: 45.05,
      fetchedAt: "2026-12-12T00:00:00.000Z",
      stale: false,
    })).toEqual({ text: "45.1 credits" })
    expect(balanceView({
      provider: "deepseek",
      scope: "account",
      windowId: "CNY",
      unit: "money",
      quotaRemaining: 12.5,
      currency: "CNY",
      fetchedAt: "2026-12-12T00:00:00.000Z",
      stale: false,
    })).toEqual({ text: "12.5 CNY" })
  })

  it("shows credit-billed rows as a multiplier", () => {
    expect(priceText({ currency: "credit", input: 0.5, output: 0.5 }, "未配置")).toBe("×0.5")
    expect(priceText({ currency: "credit", input: 1, output: 1 }, "未配置")).toBe("×1")
    expect(priceText({ currency: "credit", input: 0.003, output: 0.003 }, "未配置")).toBe("×0.003")
    expect(priceText(undefined, "未配置")).toBe("未配置")
    expect(priceText({ currency: "CNY", input: 2, output: 6 }, "未配置")).toBe("CNY 2 / 6")
  })
})
