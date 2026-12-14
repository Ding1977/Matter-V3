import { afterEach, describe, expect, it, vi } from "vitest"
import {
  MINIMAX_API,
  MINIMAX_BASE_URL,
  MINIMAX_DESCRIPTOR,
  MINIMAX_LISTING_URL,
  MINIMAX_PROVIDER,
  resolveMinimaxCredential,
} from "../src/minimax.ts"

/** Answer the listing endpoint with the given ids under the vendor's spelling. */
function listing(...ids: readonly string[]): void {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ data: ids.map((id) => ({ id })) }))))
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe("MiniMax descriptor", () => {
  it("declares the CN Anthropic route and the token-plan account", () => {
    expect(MINIMAX_DESCRIPTOR.provider).toBe(MINIMAX_PROVIDER)
    expect(MINIMAX_DESCRIPTOR.displayName).toBe("MiniMax")
    expect(MINIMAX_DESCRIPTOR.route).toEqual({
      api: MINIMAX_API,
      baseURL: MINIMAX_BASE_URL,
      extras: { displayName: "MiniMax", apiKeyEnv: "MINIMAX_TOKEN_PLAN_CN_API_KEY" },
    })
    expect(MINIMAX_DESCRIPTOR.account).toMatchObject({
      billingMode: "plan",
      currency: "CNY",
      unit: "percent",
      planId: "minimax",
      quotaWindows: [
        { id: "5h", label: "5h", period: "5h" },
        { id: "week", label: "Week", period: "week" },
      ],
      enabled: true,
    })
    expect(MINIMAX_DESCRIPTOR.balance()).toMatchObject({ id: "minimax-balance", provider: MINIMAX_PROVIDER })
  })

  it("serves the Token Plan models on the Anthropic-compatible route", async () => {
    listing("DeepSeek-Flash", "MiniMax-M4", "MiniMax-M3.1-Flash", "MiniMax-M3")
    const books = new Map()
    const source = MINIMAX_DESCRIPTOR.createSource({ resolveKey: async () => "key", books })
    expect(source.supports(MINIMAX_PROVIDER)).toBe(true)
    expect(source.supports("zai")).toBe(false)
    const result = await source.snapshot(MINIMAX_PROVIDER)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.snapshot.models.map((model) => model.id)).toEqual([
      "DeepSeek-Flash",
      "MiniMax-M3",
      "MiniMax-M3.1-Flash",
      "MiniMax-M4",
    ])
    for (const model of result.snapshot.models) {
      expect(model).toMatchObject({
        provider: MINIMAX_PROVIDER,
        api: MINIMAX_API,
        baseUrl: MINIMAX_BASE_URL,
        type: "chat",
        source: "live",
      })
    }
    expect(result.snapshot.models.find((model) => model.id === "MiniMax-M4")).toMatchObject({
      inputModalities: ["text", "image"],
      contextWindow: 1_000_000,
      maxTokens: 262_144,
    })
    expect(result.snapshot.models.find((model) => model.id === "MiniMax-M4")?.reasoning?.efforts.map((effort) => effort.id))
      .toEqual(["low", "medium", "high", "xhigh", "max"])
    // A model the installed catalog gives no level map keeps the ordinary
    // levels, because the adapter refuses `xhigh` and `max` without a map.
    // `minimal` stays undeclared: a declared level must name its wire value,
    // and only `off` may leave it empty.
    expect(result.snapshot.models.find((model) => model.id === "MiniMax-M3")?.reasoning?.efforts.map((effort) => effort.id))
      .toEqual(["off", "low", "medium", "high"])
    expect(books.size).toBe(4)
  })

  it("reads the listing the plan publishes", async () => {
    listing("MiniMax-M4")
    const source = MINIMAX_DESCRIPTOR.createSource({ resolveKey: async () => "key", books: new Map() })
    await source.snapshot(MINIMAX_PROVIDER)
    expect(fetch).toHaveBeenCalledWith(MINIMAX_LISTING_URL, expect.objectContaining({
      headers: { authorization: "Bearer key" },
    }))
  })

  it("never serves a retired model the plan still lists", async () => {
    listing("DeepSeek-Flash", "MiniMax-M4", "MiniMax-M3.1-Flash", "MiniMax-M3", "MiniMax-M2.7", "MiniMax-M2.1")
    const source = MINIMAX_DESCRIPTOR.createSource({ resolveKey: async () => "key", books: new Map() })
    const result = await source.snapshot(MINIMAX_PROVIDER)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.snapshot.models.map((model) => model.id)).not.toContain("MiniMax-M2.7")
    expect(result.snapshot.models.map((model) => model.id)).not.toContain("MiniMax-M2.1")
  })

  it("drops a model the plan no longer lists", async () => {
    listing("MiniMax-M4", "MiniMax-M3.1-Flash")
    const source = MINIMAX_DESCRIPTOR.createSource({ resolveKey: async () => "key", books: new Map() })
    const result = await source.snapshot(MINIMAX_PROVIDER)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.snapshot.models.map((model) => model.id)).toEqual(["MiniMax-M3.1-Flash", "MiniMax-M4"])
  })

  it("keeps the declared models when the listing is unreadable", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("no", { status: 503 })))
    const source = MINIMAX_DESCRIPTOR.createSource({ resolveKey: async () => "key", books: new Map() })
    const result = await source.snapshot(MINIMAX_PROVIDER)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.snapshot.models).toHaveLength(4)
  })

  it("resolves the token-plan key before the platform key", async () => {
    const seen: string[] = []
    const credentials = {
      resolve: async (ref: string) => {
        seen.push(ref)
        return ref === "MINIMAX_CN_API_KEY" ? { value: "platform-key" } : undefined
      },
    }
    await expect(resolveMinimaxCredential({ credentials })).resolves.toBe("platform-key")
    expect(seen).toEqual(["MINIMAX_TOKEN_PLAN_CN_API_KEY", "MINIMAX_CN_API_KEY"])

    vi.stubEnv("MINIMAX_TOKEN_PLAN_CN_API_KEY", "env-key")
    await expect(resolveMinimaxCredential({})).resolves.toBe("env-key")
  })

  it("reports no credential when neither the seam nor the environment has one", async () => {
    const credentials = { resolve: async () => undefined }
    await expect(resolveMinimaxCredential({ credentials })).resolves.toBeUndefined()
    await expect(resolveMinimaxCredential({})).resolves.toBeUndefined()
  })
})
