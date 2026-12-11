import { Context } from "@deepseek-ai/cordis"
import { describe, expect, it } from "vitest"
import { LlmCatalogBus } from "../src/bus.ts"
import { apply } from "../src/plugin.ts"
import { MemoryCatalogStore } from "../src/store.ts"

describe("catalog plugin under Cordis", () => {
  it("publishes the service on a real context", () => {
    const ctx = new Context()
    apply(ctx, { store: new MemoryCatalogStore() })
    expect(ctx.reflect.get("llmCatalog")).toBeInstanceOf(LlmCatalogBus)
  })
})
