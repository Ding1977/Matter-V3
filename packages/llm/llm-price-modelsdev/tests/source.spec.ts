import { describe, expect, it } from "vitest"
import { createModelsDevPriceSource } from "../src/source.ts"

const payload = {
  deepseek: {
    id: "deepseek",
    models: {
      "deepseek-chat": {
        id: "deepseek-chat",
        name: "DeepSeek Chat",
        cost: { input: 0.28, output: 0.42, cache_read: 0.028 },
        limit: { context: 128_000, output: 8_192 },
      },
      "no-price": { id: "no-price" },
    },
  },
}

function source(body: unknown = payload): ReturnType<typeof createModelsDevPriceSource> {
  return createModelsDevPriceSource("https://example.test/api.json", {
    fetch: async () => new Response(JSON.stringify(body)),
    now: () => new Date("2026-12-10T00:00:00.000Z"),
  })
}

describe("models.dev price source", () => {
  it("maps cost fields to USD books", async () => {
    const result = await source().fetch("deepseek")
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.books).toHaveLength(1)
      expect(result.books[0]?.base).toEqual({ input: 0.28, output: 0.42, cacheRead: 0.028 })
      expect(result.books[0]?.currency).toBe("USD")
      expect(result.books[0]?.windows).toEqual([])
    }
  })

  it("reports a provider absent from models.dev as not applicable", async () => {
    const result = await source().fetch("unknown")
    expect(result).toEqual({ ok: false, applicable: false, error: "provider is not in models.dev" })
  })

  it("reports an HTTP failure", async () => {
    const failing = createModelsDevPriceSource("https://example.test/api.json", {
      fetch: async () => new Response("{}", { status: 500 }),
      now: () => new Date(),
    })
    expect(await failing.fetch("deepseek")).toMatchObject({ ok: false, applicable: true })
  })
})
