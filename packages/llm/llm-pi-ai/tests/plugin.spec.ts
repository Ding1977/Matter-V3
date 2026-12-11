import { describe, expect, it } from "vitest"
import { withFactsHash, type CatalogModel, type LlmModelDirectory } from "@dsh/llm-catalog-kit"
import { apply } from "../src/plugin.ts"
import type { PiAiExecutionModule } from "../src/execution.ts"

const model: CatalogModel = withFactsHash({
  provider: "deepseek",
  id: "m",
  name: "M",
  displayName: "M",
  type: "chat",
  api: "openai-completions",
  source: "pi-ai",
})

const directory: LlmModelDirectory = {
  providerFacts: () => ({ provider: "deepseek", displayName: "DeepSeek" }),
  catalog: () => [model],
  served: () => "all",
  blocked: () => [],
  overrides: () => ({}),
  selectable: () => ["m"],
}

const module: PiAiExecutionModule = {
  builtinProviders: () => [{
    id: "deepseek",
    name: "DeepSeek",
    getModels: () => [],
    stream: async function* () {
      yield { type: "done" }
    },
  }],
}

describe("pi-ai route plugin", () => {
  it("publishes the materialized route adapter", () => {
    const provided = new Map<string, unknown>()
    const adapter = apply({
      provide: (key, value) => {
        provided.set(key, value)
      },
    }, { intent: { provider: "deepseek" }, directory, module })
    expect(provided.get("llmPiAiRoute")).toBe(adapter)
    expect(adapter.models).toHaveLength(1)
  })
})
