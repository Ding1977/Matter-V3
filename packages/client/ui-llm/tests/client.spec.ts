import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import type { ModelCard, ProviderCard } from "@matter/llm-controller"
import type { ModelsSectionSource } from "../src/client/contract/index.ts"
import { enablePatch, initialPageState, modelEnabled, priceTagsOf, selectTab, toggleProvider, usageOf, visibleModels } from "../src/client/domain/index.ts"
import { apply, type SettingsSectionRegistration } from "../src/client/apply/index.ts"
import { ModelsSection } from "../src/client/apply/ModelsSection.ts"
import { createTranslator } from "../src/client/apply/locales.ts"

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
  balances: [],
  month: { bucket: "total", input: 1, output: 1, cacheRead: 0, cacheWrite: 0, requests: 1, currency: "CNY" },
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
}

const source: ModelsSectionSource = {
  load: async () => ({ providers: [provider], models: [model] }),
}

describe("models client domain", () => {
  it("starts with every provider collapsed", () => {
    const state = initialPageState()
    expect(state.selectedProvider).toBeUndefined()
  })

  it("filters models by query", () => {
    expect(visibleModels({ providers: [provider], models: [model] }, "deepseek", "v4")).toHaveLength(1)
    expect(visibleModels({ providers: [provider], models: [model] }, "deepseek", "zzz")).toHaveLength(0)
  })

  it("toggles one provider open and closed", () => {
    const open = toggleProvider({ tab: "models", query: "" }, "deepseek")
    expect(open.selectedProvider).toBe("deepseek")
    expect(toggleProvider(open, "deepseek").selectedProvider).toBeUndefined()
  })

  it("keeps the selected provider when switching tabs", () => {
    const state = selectTab({ selectedProvider: "deepseek", tab: "models", query: "v4" }, "account")
    expect(state).toEqual({ selectedProvider: "deepseek", tab: "account", query: "v4" })
  })

  it("reads one provider's usage history and its source", () => {
    const usage = {
      deepseek: {
        source: "ledger" as const,
        days: [{ date: "2026-12-11", cost: 1.5, currency: "CNY", tokens: 100, requests: 2 }],
      },
    }
    expect(usageOf({ providers: [provider], models: [model], usage }, "deepseek")).toEqual(usage.deepseek)
    expect(usageOf({ providers: [provider], models: [model], usage }, "other")).toBeUndefined()
    expect(usageOf({ providers: [provider], models: [model] }, "deepseek")).toBeUndefined()
  })

  it("maps the single switch to blocked and visible state", () => {
    expect(modelEnabled(model)).toBe(true)
    expect(modelEnabled({ ...model, blocked: true })).toBe(false)
    expect(modelEnabled({ ...model, hidden: true })).toBe(false)
    expect(enablePatch(true)).toEqual({ blocked: false, hidden: false })
    expect(enablePatch(false)).toEqual({ blocked: true, hidden: false })
  })
})

describe("models client apply", () => {
  it("registers settings.section#models and injects the source", () => {
    let definition: SettingsSectionRegistration | undefined
    const ctx = {
      slots: {
        inject: (_name: "settings.section", callback: () => unknown) => callback(),
        register: (next: SettingsSectionRegistration) => {
          definition = next
          return next
        },
      },
      locale: { bind: () => createTranslator() },
    }
    apply(ctx, { source, initialProvider: "deepseek" })
    expect(definition?.id).toBe("models")
    expect(definition?.order).toBe(10)
    expect(definition?.label()).toBe("模型")
    expect(definition?.inject().source).toBe(source)
    expect(definition?.inject().initialProvider).toBe("deepseek")
  })

  it("reads reactive config entries supplied by the client runtime", () => {
    let definition: SettingsSectionRegistration | undefined
    const ctx = {
      slots: {
        inject: (_name: "settings.section", callback: () => unknown) => callback(),
        register: (next: SettingsSectionRegistration) => {
          definition = next
          return next
        },
      },
      locale: { bind: () => createTranslator() },
    }
    const reactive = <T>(value: T) => ({ get: () => value })
    apply(ctx, { source: reactive(source), initialProvider: reactive("deepseek") })
    expect(definition?.inject().source).toBe(source)
    expect(definition?.inject().initialProvider).toBe("deepseek")
  })

  it("renders the loading state server-side", () => {
    const html = renderToStaticMarkup(createElement(ModelsSection, { source, t: createTranslator() }))
    expect(html).toContain("正在加载")
  })

  it("compresses discounts and keeps the price state after them", () => {
    const tags = priceTagsOf({
      ...model,
      priceState: "peak",
      quote: {
        provider: "deepseek",
        model: "deepseek-v4-pro",
        currency: "CNY",
        unit: "per_million_tokens",
        rates: { input: 1, output: 2 },
        applied: [{ kind: "promotion", id: "p", label: "限时五折" }],
        pricingRef: "v1",
      },
    }, createTranslator())
    expect(tags).toEqual([
      { text: "-50%", tone: "info" },
      { text: "峰时", tone: "warning" },
    ])
  })

  it("drops a free promotion that repeats the model badge", () => {
    const tags = priceTagsOf({
      ...model,
      badge: { text: "Free", tone: "success" },
      priceState: "off-peak",
      quote: {
        provider: "deepseek",
        model: "deepseek-v4-pro",
        currency: "CNY",
        unit: "per_million_tokens",
        rates: { input: 0, output: 0 },
        applied: [{ kind: "promotion", id: "p", label: "免费" }],
        pricingRef: "v1",
      },
    }, createTranslator())
    expect(tags).toEqual([{ text: "谷时", tone: "success" }])
  })

  it("falls back to Promo and marks reference-only rows", () => {
    expect(priceTagsOf({
      ...model,
      quote: {
        provider: "deepseek",
        model: "deepseek-v4-pro",
        currency: "CNY",
        unit: "per_million_tokens",
        rates: { input: 1, output: 2 },
        applied: [{ kind: "promotion", id: "p", label: "新用户首月" }],
        pricingRef: "v1",
      },
    }, createTranslator())).toEqual([{ text: "Promo", tone: "info" }])
    expect(priceTagsOf({
      ...model,
      referenceCost: { input: 1, output: 2, currency: "USD" },
    }, createTranslator())).toEqual([{ text: "仅参考价", tone: "neutral" }])
  })
})
