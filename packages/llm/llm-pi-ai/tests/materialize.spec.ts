import { describe, expect, it } from "vitest"
import { withFactsHash, type CatalogModel, type LlmModelDirectory } from "@dsh/llm-catalog-kit"
import { materializeRoute, type RouteIntent } from "../src/materialize.ts"

function model(id: string, contextWindow = 100_000): CatalogModel {
  return withFactsHash({
    provider: "deepseek",
    id,
    name: `DeepSeek ${id}`,
    displayName: `DeepSeek ${id}`,
    type: "chat",
    api: "openai-completions",
    baseUrl: "https://api.deepseek.com",
    contextWindow,
    maxTokens: 8_000,
    inputModalities: ["text"],
    source: "pi-ai",
  })
}

const catalog = [model("a"), model("b"), model("c")]

function directory(overrides: Partial<LlmModelDirectory> = {}): LlmModelDirectory {
  return {
    providerFacts: () => ({ provider: "deepseek", displayName: "DeepSeek" }),
    catalog: () => catalog,
    served: () => "all",
    blocked: () => [],
    overrides: () => ({}),
    selectable: () => ["a", "b"],
    ...overrides,
  }
}

const intent: RouteIntent = { provider: "deepseek", apiKeyEnv: "DEEPSEEK_API_KEY" }

describe("route materialization", () => {
  it("serves all catalog models with route intent", () => {
    const route = materializeRoute(intent, directory())
    expect(route.models.map((item) => item.id)).toEqual(["a", "b", "c"])
    expect(route.models[0]?.api).toBe("openai-completions")
    expect(route.models[0]?.baseUrl).toBe("https://api.deepseek.com")
    expect(route.diagnostics).toEqual([])
  })

  it("skips blocked models and keeps hidden ones dispatchable", () => {
    const route = materializeRoute(intent, directory({ blocked: () => ["c"] }))
    expect(route.models.map((item) => item.id)).toEqual(["a", "b"])
  })

  it("applies catalog overrides then profile overrides", () => {
    const route = materializeRoute(
      { ...intent, modelOverrides: { a: { contextWindow: 300_000, displayName: "Profile A" } } },
      directory({ overrides: () => ({ a: { contextWindow: 200_000 }, b: { maxTokens: 4_000 } }) }),
    )
    const a = route.models.find((item) => item.id === "a")
    const b = route.models.find((item) => item.id === "b")
    expect(a?.contextWindow).toBe(300_000)
    expect(a?.patchSources).toEqual(["catalog", "profile"])
    expect(b?.maxTokens).toBe(4_000)
  })

  it("reports served ids missing from the catalog", () => {
    const route = materializeRoute(intent, directory({ served: () => ["a", "missing"] }))
    expect(route.models.map((item) => item.id)).toEqual(["a"])
    expect(route.diagnostics).toEqual(["served model \"missing\" is not in the catalog"])
  })

  it("replaces reasoning efforts from a patch", () => {
    const route = materializeRoute(
      { ...intent, modelOverrides: { a: { reasoningEfforts: [{ id: "high", name: "High", wire: "high" }] } } },
      directory(),
    )
    expect(route.models[0]?.reasoning?.efforts.map((effort) => effort.id)).toEqual(["high"])
  })
})
