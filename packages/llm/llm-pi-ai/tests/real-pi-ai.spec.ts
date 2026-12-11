import { describe, expect, it } from "vitest"
import { withFactsHash, type LlmModelDirectory } from "@dsh/llm-catalog-kit"
import { createPiAiRouteAdapter, loadPiAiExecutionModule } from "../src/execution.ts"

describe("real pi-ai module", () => {
  it("loads providers/all and adapts a deepseek route", async () => {
    const module = await loadPiAiExecutionModule()
    const deepseek = module.builtinProviders().find((provider) => provider.id === "deepseek")
    expect(deepseek).toBeDefined()
    if (deepseek === undefined) return
    const base = deepseek.getModels()
    expect(base.length).toBeGreaterThan(0)
    const first = base[0]
    if (first === undefined) return
    const facts = withFactsHash({
      provider: "deepseek",
      id: first.id,
      name: first.name,
      displayName: first.name,
      type: "chat",
      api: first.api,
      ...(first.contextWindow === undefined ? {} : { contextWindow: first.contextWindow }),
      ...(first.maxTokens === undefined ? {} : { maxTokens: first.maxTokens }),
      ...(first.input === undefined ? {} : { inputModalities: first.input }),
      source: "pi-ai",
    })
    const directory: LlmModelDirectory = {
      providerFacts: () => ({ provider: "deepseek", displayName: "DeepSeek" }),
      catalog: () => [facts],
      served: () => "all",
      blocked: () => [],
      overrides: () => ({}),
      selectable: () => [facts.id],
    }
    const adapter = createPiAiRouteAdapter({ provider: "deepseek" }, directory, module)
    expect(adapter.provider.id).toBe("deepseek")
    expect(adapter.provider.name).toBe("DeepSeek")
    expect(adapter.models[0]?.id).toBe(first.id)
    expect(adapter.models[0]?.contextWindow).toBe(first.contextWindow)
  })
})
