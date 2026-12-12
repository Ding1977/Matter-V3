import { describe, expect, it } from "vitest"
import { withFactsHash, type CatalogModel, type LlmModelDirectory } from "@dsh/llm-catalog-kit"
import type { RouteIntent } from "../src/materialize.ts"
import { createPiAiRouteAdapter, type PiAiExecutionModule, type PiAiExecutionProvider } from "../src/execution.ts"

function model(id: string, contextWindow = 1_000_000): CatalogModel {
  return withFactsHash({
    provider: "deepseek",
    id,
    name: `DeepSeek ${id}`,
    displayName: `DeepSeek ${id}`,
    type: "chat",
    api: "openai-completions",
    baseUrl: "https://api.deepseek.com",
    contextWindow,
    maxTokens: 384_000,
    inputModalities: ["text"],
    cost: { input: 2, output: 6, currency: "CNY" },
    source: "pi-ai",
  })
}

const catalog = [model("m"), model("catalog-only", 200_000)]

function directory(): LlmModelDirectory {
  return {
    providerFacts: () => ({ provider: "deepseek", displayName: "DeepSeek" }),
    catalog: () => catalog,
    served: () => "all",
    blocked: () => [],
    overrides: () => ({}),
    selectable: () => ["m"],
  }
}

function moduleWith(provider: PiAiExecutionProvider): PiAiExecutionModule {
  return { builtinProviders: () => [provider] }
}

const intent: RouteIntent = { provider: "deepseek", apiKeyEnv: "DEEPSEEK_API_KEY" }

describe("pi-ai execution adapter", () => {
  it("wraps the installed provider and materialized models", () => {
    const calls: string[] = []
    const base: PiAiExecutionProvider = {
      id: "deepseek",
      name: "DeepSeek",
      baseUrl: "https://api.deepseek.com",
      getModels: () => [{ id: "m", name: "Base M", api: "openai-completions", contextWindow: 1_000 }],
      stream: async function* (model) {
        calls.push(model.id)
        yield { type: "done" }
      },
    }
    const adapter = createPiAiRouteAdapter(intent, directory(), moduleWith(base))
    expect(adapter.provider.id).toBe("deepseek")
    expect(adapter.models).toHaveLength(2)
    expect(adapter.models[0]?.contextWindow).toBe(1_000_000)
    expect(adapter.models[0]?.name).toBe("Base M")
    expect(adapter.models[1]?.id).toBe("catalog-only")
    expect(adapter.provider.getModels()).toHaveLength(2)
  })

  it("projects catalog reasoning into the execution model", () => {
    const reasoning = withFactsHash({
      ...model("r"),
      reasoning: {
        supported: true,
        efforts: [
          { id: "off", name: "Off", wire: null },
          { id: "low", name: "Low", wire: "low" },
          { id: "high", name: "High", wire: "high" },
        ],
      },
    })
    const base: PiAiExecutionProvider = {
      id: "deepseek",
      name: "DeepSeek",
      getModels: () => [],
      stream: async function* () { yield undefined },
    }
    const adapter = createPiAiRouteAdapter({ provider: "deepseek" }, {
      ...directory(),
      catalog: () => [reasoning],
      served: () => ["r"],
    }, moduleWith(base))
    expect(adapter.models[0]?.reasoning).toBe(true)
    expect(adapter.models[0]?.thinkingLevelMap).toEqual({ off: null, low: "low", high: "high" })
  })

  it("delegates stream to the installed provider", async () => {
    const calls: string[] = []
    const base = {
      id: "deepseek",
      name: "DeepSeek",
      getModels: () => [],
      stream: async function* (model: { readonly id: string }) {
        calls.push(model.id)
        yield { type: "chunk" }
      },
    }
    const adapter = createPiAiRouteAdapter(intent, directory(), moduleWith(base))
    const chunks: unknown[] = []
    for await (const chunk of adapter.stream("m", {}, {})) chunks.push(chunk)
    expect(calls).toEqual(["m"])
    expect(chunks).toEqual([{ type: "chunk" }])
  })

  it("rejects an unknown installed provider and unknown model", () => {
    const base = { id: "zai", name: "Z.ai", getModels: () => [], stream: async function* () { yield undefined } }
    expect(() => createPiAiRouteAdapter(intent, directory(), moduleWith(base))).toThrow()
    const adapter = createPiAiRouteAdapter(intent, directory(), moduleWith({ ...base, id: "deepseek" }))
    expect(() => adapter.stream("missing", {}, {})).toThrow()
  })
})
