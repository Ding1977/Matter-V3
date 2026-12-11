import { describe, expect, it } from "vitest"
import { LlmCatalogBus } from "../src/bus.ts"
import { MemoryCatalogStore } from "../src/store.ts"
import { apply } from "../src/plugin.ts"

describe("catalog plugin", () => {
  it("publishes the catalog service", () => {
    const provided = new Map<string, unknown>()
    const bus = apply({
      provide: (key, value) => {
        provided.set(key, value)
      },
    }, { store: new MemoryCatalogStore(), now: () => new Date("2026-12-10T00:00:00.000Z") })
    expect(bus).toBeInstanceOf(LlmCatalogBus)
    expect(provided.get("llmCatalog")).toBe(bus)
  })
})
