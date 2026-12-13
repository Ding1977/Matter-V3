import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { priceBookVersion, type PriceBook } from "@matter/llm-pricing"
import { JsonAccountingStore } from "../src/json-store.ts"

function book(): PriceBook {
  const draft: Omit<PriceBook, "version"> = {
    provider: "deepseek",
    model: "deepseek-v4-pro",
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

describe("json accounting store", () => {
  it("round-trips accounts, books, plans, FX, and sources", () => {
    const dir = mkdtempSync(join(tmpdir(), "dsh-accounting-"))
    try {
      const path = join(dir, "accounting.json")
      const store = new JsonAccountingStore(path)
      store.putAccount({ provider: "deepseek", billingMode: "payg", currency: "CNY", unit: "token", enabled: true })
      store.putBook(book())
      store.putFx({ from: "USD", to: "CNY", rate: 7.2, asOf: "2026-12-10T00:00:00.000Z", source: "manual" })
      store.putPlan({
        provider: "opencode",
        planId: "go",
        name: "Go",
        price: { amount: 10, currency: "USD", period: "month" },
        source: "upstream",
        verifiedAt: "2026-12-10T00:00:00.000Z",
      })
      store.putSourceState({ provider: "deepseek", source: "upstream", version: "v1", observedAt: "2026-12-10T00:00:00.000Z" })

      const reopened = new JsonAccountingStore(path)
      expect(reopened.getAccount("deepseek")?.billingMode).toBe("payg")
      expect(reopened.getBook("deepseek", "deepseek-v4-pro")?.base.input).toBe(4)
      expect(reopened.getFx()?.rate).toBe(7.2)
      expect(reopened.listPlans("opencode")).toHaveLength(1)
      expect(reopened.getSourceState("deepseek", "upstream")?.version).toBe("v1")
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("writes book and plan batches", () => {
    const dir = mkdtempSync(join(tmpdir(), "dsh-accounting-"))
    try {
      const path = join(dir, "accounting.json")
      const store = new JsonAccountingStore(path)
      const first = book()
      const second = { ...first, model: "deepseek-v4-flash" }
      store.putBooks([first, second])
      store.putPlans([{
        provider: "opencode",
        planId: "go",
        name: "Go",
        price: { amount: 10, currency: "USD", period: "month" },
        source: "upstream",
        verifiedAt: "2026-12-10T00:00:00.000Z",
      }])
      const reopened = new JsonAccountingStore(path)
      expect(reopened.listBooks("deepseek")).toHaveLength(2)
      expect(reopened.listPlans("opencode")).toHaveLength(1)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
