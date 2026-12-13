import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { withFactsHash } from "@matter/llm-catalog-kit"
import { JsonCatalogStore } from "../src/json-store.ts"
import type { ModelState } from "../src/types.ts"

function modelState(): ModelState {
  const facts = withFactsHash({
    provider: "deepseek",
    id: "deepseek-v4-pro",
    name: "DeepSeek V4 Pro",
    displayName: "DeepSeek V4 Pro",
    type: "chat",
    api: "openai-completions",
    contextWindow: 1_000_000,
    maxTokens: 384_000,
    inputModalities: ["text"],
    source: "pi-ai",
  })
  return {
    provider: "deepseek",
    model: facts.id,
    status: "known",
    source: "pi-ai",
    firstSeenAt: "2026-12-10T00:00:00.000Z",
    lastSeenAt: "2026-12-10T00:00:00.000Z",
    factsHash: facts.factsHash,
    facts,
    inCatalog: true,
    served: true,
    misses: 0,
  }
}

describe("json catalog store", () => {
  it("round-trips provider, model, overlay, and source state", () => {
    const dir = mkdtempSync(join(tmpdir(), "dsh-catalog-"))
    try {
      const path = join(dir, "catalog.json")
      const store = new JsonCatalogStore(path)
      store.putProvider({ provider: "deepseek", enabled: true, inCatalog: true, servingMode: "all" })
      store.putModel(modelState())
      store.putOverlay({ provider: "deepseek", model: "deepseek-v4-pro", hidden: true, blocked: false, alias: "V4" })
      store.putSourceState({ provider: "deepseek", source: "pi-ai", version: "v1", observedAt: "2026-12-10T00:00:00.000Z" })

      const reopened = new JsonCatalogStore(path)
      expect(reopened.getProvider("deepseek")?.enabled).toBe(true)
      expect(reopened.getModel("deepseek", "deepseek-v4-pro")?.facts.contextWindow).toBe(1_000_000)
      expect(reopened.getOverlay("deepseek", "deepseek-v4-pro")?.alias).toBe("V4")
      expect(reopened.getSourceState("deepseek", "pi-ai")?.version).toBe("v1")
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("writes a model batch in one store operation", () => {
    const dir = mkdtempSync(join(tmpdir(), "dsh-catalog-"))
    try {
      const path = join(dir, "catalog.json")
      const store = new JsonCatalogStore(path)
      const first = modelState()
      const second = { ...first, model: "deepseek-v4-flash", facts: { ...first.facts, id: "deepseek-v4-flash" } }
      store.putModels([first, second])
      expect(new JsonCatalogStore(path).listModels("deepseek")).toHaveLength(2)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
