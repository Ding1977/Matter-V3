import { afterEach, describe, expect, it, vi } from "vitest"
import {
  ZAI_API,
  ZAI_BASE_URL,
  ZAI_DESCRIPTOR,
  ZAI_LISTING_URL,
  ZAI_PROVIDER,
  resolveZaiCredential,
} from "../src/zai.ts"

/** Answer the listing endpoint with the given ids under the vendor's spelling. */
function listing(...ids: readonly string[]): void {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ models: ids.map((slug) => ({ slug })) }))))
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe("Z.ai Coding Plan descriptor", () => {
  it("declares the CN coding route and the coding-plan account", () => {
    expect(ZAI_DESCRIPTOR.provider).toBe(ZAI_PROVIDER)
    expect(ZAI_DESCRIPTOR.displayName).toBe("智谱 GLM")
    expect(ZAI_DESCRIPTOR.route).toEqual({
      api: ZAI_API,
      baseURL: ZAI_BASE_URL,
      extras: { displayName: "智谱 GLM", apiKeyEnv: "ZAI_CODING_CN_API_KEY" },
    })
    expect(ZAI_DESCRIPTOR.account).toMatchObject({
      billingMode: "plan",
      currency: "CNY",
      unit: "credit",
      planId: "zai",
      quotaWindows: [
        { id: "5h", label: "5h", period: "5h" },
        { id: "week", label: "Week", period: "week" },
      ],
      enabled: true,
    })
    expect(ZAI_DESCRIPTOR.balance()).toMatchObject({ id: "zai-balance", provider: ZAI_PROVIDER })
  })

  it("serves the Coding Plan models on the OpenAI-compatible route", async () => {
    listing("glm-5.4", "glm-5.3", "glm-5.3-flash")
    const books = new Map()
    const source = ZAI_DESCRIPTOR.createSource({ resolveKey: async () => "key", books })
    expect(source.supports(ZAI_PROVIDER)).toBe(true)
    expect(source.supports("minimax")).toBe(false)
    const result = await source.snapshot(ZAI_PROVIDER)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.snapshot.models.map((model) => model.id)).toEqual([
      "glm-5.3",
      "glm-5.3-flash",
      "glm-5.4",
    ])
    for (const model of result.snapshot.models) {
      expect(model).toMatchObject({
        provider: ZAI_PROVIDER,
        api: ZAI_API,
        baseUrl: ZAI_BASE_URL,
        type: "chat",
        source: "live",
      })
      expect(model.reasoning?.efforts.map((effort) => effort.id)).toEqual(["low", "high", "max"])
    }
    expect(result.snapshot.models.find((model) => model.id === "glm-5.4")).toMatchObject({
      inputModalities: ["text", "image"],
      contextWindow: 1_000_000,
      maxTokens: 131_072,
      cost: { input: 1.4, output: 4.4, cacheRead: 0.26, currency: "USD" },
    })
    expect(result.snapshot.models.find((model) => model.id === "glm-5.3")).toMatchObject({
      inputModalities: ["text"],
    })
    expect(books.size).toBe(3)
  })

  it("reads the listing the plan publishes", async () => {
    listing("glm-5.4", "glm-5.3", "glm-5.3-flash")
    const source = ZAI_DESCRIPTOR.createSource({ resolveKey: async () => "key", books: new Map() })
    await source.snapshot(ZAI_PROVIDER)
    expect(fetch).toHaveBeenCalledWith(ZAI_LISTING_URL, expect.objectContaining({
      headers: { authorization: "Bearer key" },
    }))
  })

  it("drops a model the plan no longer lists", async () => {
    listing("glm-5.4", "glm-5.3")
    const source = ZAI_DESCRIPTOR.createSource({ resolveKey: async () => "key", books: new Map() })
    const result = await source.snapshot(ZAI_PROVIDER)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.snapshot.models.map((model) => model.id)).toEqual(["glm-5.3", "glm-5.4"])
  })

  it("keeps the declared models when the listing is unreadable", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("no", { status: 503 })))
    const source = ZAI_DESCRIPTOR.createSource({ resolveKey: async () => "key", books: new Map() })
    const result = await source.snapshot(ZAI_PROVIDER)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.snapshot.models).toHaveLength(3)
  })

  it("keeps the declared models when the listing names nothing", async () => {
    listing()
    const source = ZAI_DESCRIPTOR.createSource({ resolveKey: async () => "key", books: new Map() })
    const result = await source.snapshot(ZAI_PROVIDER)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.snapshot.models).toHaveLength(3)
  })

  it("keeps the declared models when there is no credential to read the listing", async () => {
    const fetchSpy = vi.fn()
    vi.stubGlobal("fetch", fetchSpy)
    const source = ZAI_DESCRIPTOR.createSource({ resolveKey: async () => undefined, books: new Map() })
    const result = await source.snapshot(ZAI_PROVIDER)
    expect(result.ok).toBe(true)
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it("resolves the key through the seam before the environment", async () => {
    const seen: string[] = []
    const credentials = {
      resolve: async (ref: string) => {
        seen.push(ref)
        return ref === "ZAI_API_KEY" ? { value: "seam-key" } : undefined
      },
    }
    await expect(resolveZaiCredential({ credentials })).resolves.toBe("seam-key")
    expect(seen).toEqual(["ZAI_CODING_CN_API_KEY", "ZAI_API_KEY"])

    vi.stubEnv("ZAI_CODING_CN_API_KEY", "env-key")
    await expect(resolveZaiCredential({})).resolves.toBe("env-key")
  })

  it("falls through a failing or empty seam", async () => {
    const failing = {
      resolve: async (ref: string) => {
        if (ref === "ZAI_CODING_CN_API_KEY") throw new Error("seam offline")
        return { value: "" }
      },
    }
    await expect(resolveZaiCredential({ credentials: failing })).resolves.toBeUndefined()
  })

  it("reports no credential when neither the seam nor the environment has one", async () => {
    await expect(resolveZaiCredential({})).resolves.toBeUndefined()
  })
})
