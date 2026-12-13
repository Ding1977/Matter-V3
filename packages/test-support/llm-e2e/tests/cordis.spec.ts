import { Context } from "@deepseek-ai/cordis"
import { describe, expect, it } from "vitest"
import { apply as applyCatalog, LlmCatalogBus, MemoryCatalogStore } from "@matter/llm-catalog"
import { apply as applyAccounting, LlmAccounting, MemoryAccountingStore } from "@matter/llm-accounting"
import { apply as applyRead, LlmController } from "@matter/llm-controller"
import { apply as applyWrite, LlmAccountingController } from "@matter/llm-accounting-controller"
import { LedgerRepository } from "@matter/llm-ledger"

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
  })
})
