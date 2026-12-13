/**
 * Dual-run parity for the capabilities DSH 0.3 actually owns.
 *
 * Catalog and settings read the same live `LlmRuntime`. Pricing, hourly ledger,
 * and balances are product-only capabilities: DSH has no corresponding seam,
 * so their parity is the product golden snapshot, not a second reader.
 */
import { Context } from "@deepseek-ai/cordis"
import LlmRuntime from "@deepseek-ai/dsh-llm"
import { describe, expect, it } from "vitest"
import { AgentAdapter } from "@matter/llm-agent"
import { createFakeAgentUpstream } from "@matter/llm-agent/testing"
import { AgentCatalogSource, LlmCatalogBus, MemoryCatalogStore } from "@matter/llm-catalog"

const NOW = new Date("2026-12-13T00:00:00.000Z")

describe("official and product readers", () => {
  it("project the same provider and model facts from one runtime", async () => {
    const ctx = new Context()
    const runtime = new LlmRuntime(ctx)
    const upstream = createFakeAgentUpstream({ accountId: "parity" })
    runtime.registerAdapter(["parity-agent"], new AgentAdapter({ upstream, provider: "parity-agent" }))

    const catalog = new LlmCatalogBus(new MemoryCatalogStore(), { now: () => NOW })
    catalog.registerSource(new AgentCatalogSource({
      routes: [{ provider: "parity-agent", displayName: "Parity Agent" }],
      llm: runtime,
      now: () => NOW,
    }))
    catalog.manage("parity-agent")
    expect((await catalog.sync("parity-agent")).ok).toBe(true)

    const officialProviders = runtime.listProviders()
    const officialModels = await runtime.listModels("parity-agent")
    const productProviders = catalog.listProviders()
    const productModels = catalog.listModels("parity-agent")

    expect(productProviders.map((provider) => provider.provider))
      .toEqual(officialProviders.map((provider) => provider.id))
    expect(productModels.map((model) => model.model))
      .toEqual(officialModels.map((model) => model.id))
    expect(productModels.map((model) => ({
      model: model.model,
      name: model.displayName,
      contextWindow: model.contextWindow,
      maxTokens: model.maxTokens,
    }))).toEqual(await Promise.all(officialModels.map(async (model) => {
      const detail = await runtime.resolveModelInfo("parity-agent", model.id)
      return {
        model: model.id,
        name: detail.name,
        contextWindow: detail.context?.contextWindow,
        maxTokens: detail.defaultMaxTokens,
      }
    })))
  })
})
