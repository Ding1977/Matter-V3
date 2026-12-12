import { describe, expect, it } from "vitest"
import { createPiAiSource, readerFromPiAiModule } from "../src/source.ts"
import { normalizePiAiModel } from "../src/normalize.ts"
import type { PiAiCatalogReader } from "../src/types.ts"

const reader: PiAiCatalogReader = {
  builtinProviders: () => [
    { id: "deepseek", name: "DeepSeek", baseUrl: "https://api.deepseek.com", authEnv: ["DEEPSEEK_API_KEY"] },
    { id: "zai", name: "Z.ai", baseUrl: "https://api.z.ai" },
  ],
  getBuiltinModels: (provider) => provider === "deepseek"
    ? [
        {
          id: "deepseek-v4-pro",
          name: "DeepSeek V4 Pro",
          api: "openai-completions",
          baseUrl: "https://api.deepseek.com",
          contextWindow: 1_000_000,
          maxTokens: 384_000,
          input: ["text"],
          reasoning: true,
          thinkingLevelMap: { minimal: null, low: "low", medium: null, high: "high", max: "max" },
          cost: { input: 1.32, output: 3.96, cacheRead: 0.044, cacheWrite: 0 },
        },
      ]
    : [],
  generatedAt: () => "2026-12-03T12:16:54.054Z",
}

describe("pi-ai source", () => {
  it("supports only installed catalog providers", () => {
    const source = createPiAiSource(reader)
    expect(source.supports("deepseek")).toBe(true)
    expect(source.supports("unknown")).toBe(false)
  })

  it("lists provider facts without creating state", () => {
    const source = createPiAiSource(reader)
    expect(source.listProviders?.()).toEqual([
      { provider: "deepseek", displayName: "DeepSeek", baseUrl: "https://api.deepseek.com", authEnv: ["DEEPSEEK_API_KEY"] },
      { provider: "zai", displayName: "Z.ai", baseUrl: "https://api.z.ai" },
    ])
  })

  it("snapshots without touching the network", async () => {
    const original = globalThis.fetch
    globalThis.fetch = () => {
      throw new Error("network must not be used")
    }
    try {
      const source = createPiAiSource(reader)
      const result = await source.snapshot("deepseek")
      expect(result.ok).toBe(true)
      if (result.ok) {
        expect(result.snapshot.models).toHaveLength(1)
        expect(result.snapshot.models[0]?.id).toBe("deepseek-v4-pro")
        expect(result.snapshot.models[0]?.cost?.currency).toBe("USD")
        expect(result.snapshot.models[0]?.reasoning?.efforts.map((effort) => effort.id)).toEqual(["low", "high", "max"])
        expect(result.snapshot.version).toMatch(/^[0-9a-f]{64}$/)
      }
    } finally {
      globalThis.fetch = original
    }
  })

  it("reports an inapplicable provider as a non-failure", async () => {
    const source = createPiAiSource(reader)
    const result = await source.snapshot("unknown")
    expect(result).toEqual({ ok: false, applicable: false, error: "not a pi-ai catalog provider" })
  })

  it("normalizes a model without optional facts", () => {
    const model = normalizePiAiModel("zai", { id: "glm-5", name: "GLM-5", api: "openai-completions" })
    expect(model.provider).toBe("zai")
    expect(model.type).toBe("chat")
    expect(model.outputModalities).toEqual(["text"])
    expect(model.contextWindow).toBeUndefined()
    expect(model.cost).toBeUndefined()
  })

  it("keeps a declared non-chat model type", () => {
    const model = normalizePiAiModel("zai", {
      id: "image-1",
      name: "Image 1",
      api: "openai-completions",
      type: "image",
    })
    expect(model.type).toBe("image")
  })

  it("adapts the real providers module", async () => {
    const reader = readerFromPiAiModule({
      builtinProviders: () => [{ id: "deepseek", name: "DeepSeek" }],
      getBuiltinModels: () => [{ id: "m", name: "M", api: "openai-completions" }],
      getBuiltinModelDataGeneratedAt: () => Date.parse("2026-12-03T12:16:54.054Z"),
    })
    expect(reader.generatedAt()).toBe("2026-12-03T12:16:54.054Z")
    const result = await createPiAiSource(reader).snapshot("deepseek")
    expect(result.ok).toBe(true)
  })
})
