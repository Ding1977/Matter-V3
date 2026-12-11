import { Context } from "@deepseek-ai/cordis"
import { describe, expect, it } from "vitest"
import { withFactsHash, type LlmModelDirectory } from "@dsh/llm-catalog-kit"
import { apply as applyCatalog, LlmCatalogBus, MemoryCatalogStore } from "@dsh/llm-catalog"
import { apply as applyAccounting, LlmAccounting, MemoryAccountingStore } from "@dsh/llm-accounting"
import { apply as applyRead, LlmController } from "@dsh/llm-controller"
import { apply as applyWrite, LlmAccountingController } from "@dsh/llm-accounting-controller"
import { apply as applyPiAi, loadPiAiExecutionModule, type PiAiRouteAdapter } from "@dsh/llm-pi-ai"
import { LedgerRepository } from "@dsh/llm-ledger"

describe("real Cordis wiring", () => {
  it("publishes every LLM service on one context", async () => {
    const ctx = new Context()
    applyCatalog(ctx, { store: new MemoryCatalogStore() })
    applyAccounting(ctx, { store: new MemoryAccountingStore(), ledger: new LedgerRepository() })
    const catalog = ctx.reflect.get("llmCatalog")
    const accounting = ctx.reflect.get("llmAccounting")
    expect(catalog).toBeInstanceOf(LlmCatalogBus)
    expect(accounting).toBeInstanceOf(LlmAccounting)
    applyRead(ctx, { catalog, accounting })
    applyWrite(ctx, { catalog, accounting })
    expect(ctx.reflect.get("llmAdmin")).toBeInstanceOf(LlmController)
    expect(ctx.reflect.get("llmAccount")).toBeInstanceOf(LlmAccountingController)

    const module = await loadPiAiExecutionModule()
    const deepseek = module.builtinProviders().find((provider) => provider.id === "deepseek")
    expect(deepseek).toBeDefined()
    if (deepseek === undefined) return
    const base = deepseek.getModels()[0]
    if (base === undefined) return
    const facts = withFactsHash({
      provider: "deepseek",
      id: base.id,
      name: base.name,
      displayName: base.name,
      type: "chat",
      api: base.api,
      ...(base.contextWindow === undefined ? {} : { contextWindow: base.contextWindow }),
      ...(base.maxTokens === undefined ? {} : { maxTokens: base.maxTokens }),
      ...(base.input === undefined ? {} : { inputModalities: base.input }),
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
    applyPiAi(ctx, { intent: { provider: "deepseek" }, directory, module })
    expect(ctx.reflect.get("llmPiAiRoute")).toBeInstanceOf(Object)
    const adapter: PiAiRouteAdapter = ctx.reflect.get("llmPiAiRoute")
    expect(adapter.models[0]?.id).toBe(base.id)
  })
})
