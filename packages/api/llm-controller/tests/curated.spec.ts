import { describe, expect, it } from "vitest"
import type { PriceBook } from "@dsh/llm-pricing"
import { curatedSource } from "../src/curated.ts"

function source(books?: Map<string, PriceBook>) {
  return curatedSource({
    provider: "demo",
    displayName: "Demo",
    baseURL: "https://example.test/v1",
    api: "openai-completions",
    authEnv: ["DEMO_API_KEY"],
    doc: "https://example.test/docs",
    ...(books === undefined ? {} : { books }),
    models: [
      {
        id: "demo-large",
        name: "Demo Large",
        contextWindow: 1_000_000,
        maxTokens: 8_192,
        input: ["text", "image"],
        cost: { input: 1.4, output: 4.4, cacheRead: 0.26, currency: "USD" },
        reasoning: [
          { id: "off", wire: null },
          { id: "high", wire: "high" },
        ],
      },
    ],
  })
}

describe("curated catalog source", () => {
  it("answers only for its provider and reports its facts", async () => {
    const catalog = source()
    expect(catalog.id).toBe("manual")
    expect(catalog.supports("demo")).toBe(true)
    expect(catalog.supports("other")).toBe(false)
    expect(catalog.listProviders?.()).toEqual([{
      provider: "demo",
      displayName: "Demo",
      baseUrl: "https://example.test/v1",
      authEnv: ["DEMO_API_KEY"],
      doc: "https://example.test/docs",
    }])
  })

  it("projects declared facts into a manual snapshot", async () => {
    const result = await source().snapshot("demo")
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.snapshot.source).toBe("manual")
    expect(result.snapshot.version).toMatch(/^[0-9a-f]{64}$/)
    expect(result.snapshot.models).toHaveLength(1)
    expect(result.snapshot.models[0]).toMatchObject({
      provider: "demo",
      id: "demo-large",
      name: "Demo Large",
      displayName: "Demo Large",
      type: "chat",
      api: "openai-completions",
      baseUrl: "https://example.test/v1",
      contextWindow: 1_000_000,
      maxTokens: 8_192,
      inputModalities: ["text", "image"],
      outputModalities: ["text"],
      cost: { input: 1.4, output: 4.4, cacheRead: 0.26, currency: "USD" },
      reasoning: {
        supported: true,
        efforts: [
          { id: "off", name: "Off", wire: null },
          { id: "high", name: "High", wire: "high" },
        ],
      },
      source: "manual",
    })
  })

  it("keeps the version stable when nothing changed", async () => {
    const catalog = source()
    const first = await catalog.snapshot("demo")
    const second = await catalog.snapshot("demo")
    expect(first.ok && second.ok).toBe(true)
    if (!first.ok || !second.ok) return
    expect(first.snapshot.version).toBe(second.snapshot.version)
  })

  it("fills reference price books from the declared rates", async () => {
    const books = new Map<string, PriceBook>()
    await source(books).snapshot("demo")
    expect(books.get("demo-large")).toMatchObject({
      source: "manual",
      sourceId: "demo-curated",
      currency: "USD",
      base: { input: 1.4, output: 4.4, cacheRead: 0.26 },
    })
  })

  it("reports an inapplicable provider and an empty declaration", async () => {
    const other = await source().snapshot("other")
    expect(other).toMatchObject({ ok: false, applicable: false })
    const empty = await curatedSource({
      provider: "demo",
      displayName: "Demo",
      baseURL: "https://example.test/v1",
      api: "openai-completions",
      authEnv: [],
      models: [],
    }).snapshot("demo")
    expect(empty).toMatchObject({ ok: false, applicable: true })
  })
})
