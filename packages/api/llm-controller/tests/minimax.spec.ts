import { afterEach, describe, expect, it, vi } from "vitest"
import {
  MINIMAX_API,
  MINIMAX_BASE_URL,
  MINIMAX_DESCRIPTOR,
  MINIMAX_PROVIDER,
  resolveMinimaxCredential,
} from "../src/minimax.ts"

afterEach(() => {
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

  it("curates the CN models on the Anthropic-compatible route", async () => {
    const books = new Map()
    const source = MINIMAX_DESCRIPTOR.createSource({ resolveKey: async () => undefined, books })
    expect(source.supports(MINIMAX_PROVIDER)).toBe(true)
    expect(source.supports("zai")).toBe(false)
    const result = await source.snapshot(MINIMAX_PROVIDER)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.snapshot.models.map((model) => model.id)).toEqual([
      "MiniMax-M2.7",
      "MiniMax-M2.7-highspeed",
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
        source: "manual",
      })
    }
    const flagship = result.snapshot.models.find((model) => model.id === "MiniMax-M4")
    expect(flagship).toMatchObject({
      inputModalities: ["text", "image"],
      contextWindow: 1_000_000,
      maxTokens: 262_144,
    })
    expect(flagship?.reasoning?.efforts.map((effort) => effort.id)).toEqual([
      "off",
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ])
    // Models without a published level map keep the runtime default instead of
    // declaring a level the settings profile cannot name.
    expect(result.snapshot.models.find((model) => model.id === "MiniMax-M3")?.reasoning).toBeUndefined()
    expect(books.size).toBe(5)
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
