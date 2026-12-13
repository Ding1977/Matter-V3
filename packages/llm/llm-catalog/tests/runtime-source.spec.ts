import { describe, expect, it } from "vitest"
import type { CatalogModel } from "@matter/llm-catalog-kit"
import { AgentCatalogSource, type AgentCatalogRead } from "../src/agent-source.ts"
import { RuntimeCatalogSource, type RuntimeCatalogRead } from "../src/runtime-source.ts"

const READ: RuntimeCatalogRead = {
  listProviders() {
    return [{ id: "qoder-agent", name: "Qoder" }]
  },
  async listModels() {
    return [{ provider: "qoder-agent", id: "qoder-large", name: "Qoder Large", inputModalities: ["text"] }]
  },
  async resolveModelInfo() {
    return {
      provider: "qoder-agent",
      id: "qoder-large",
      name: "Qoder Large",
      inputModalities: ["text"],
      context: { contextWindow: 200_000 },
      defaultMaxTokens: 8_192,
      reasoning: {
        efforts: [{ id: "low", name: "Low" }, { id: "high", name: "High" }],
        defaultEffort: "low",
      },
    }
  },
}

function runtime(read: RuntimeCatalogRead = READ) {
  return new RuntimeCatalogSource({
    llm: read,
    now: () => new Date("2026-12-13T00:00:00.000Z"),
  })
}

function agent(read: AgentCatalogRead = READ) {
  return new AgentCatalogSource({
    routes: [{ provider: "qoder-agent", displayName: "Qoder" }],
    llm: read,
    now: () => new Date("2026-12-13T00:00:00.000Z"),
  })
}

describe("RuntimeCatalogSource", () => {
  it("owns every route the runtime reports and honors exclusions", () => {
    expect(runtime().supports("qoder-agent")).toBe(true)
    expect(runtime().supports("other")).toBe(false)
    expect(new RuntimeCatalogSource({ llm: READ, exclude: ["qoder-agent"] }).supports("qoder-agent")).toBe(false)
  })

  it("matches the explicit agent source on shared model facts", async () => {
    const live = await runtime().snapshot("qoder-agent")
    const registry = await agent().snapshot("qoder-agent")
    if (!live.ok) throw new Error(live.error)
    if (!registry.ok) throw new Error(registry.error)

    expect(live.snapshot.providerFacts).toEqual({
      provider: "qoder-agent",
      displayName: "Qoder",
      runtimePackage: "@deepseek-ai/dsh-llm",
    })
    expect(strip(live.snapshot.models)).toEqual(strip(registry.snapshot.models))
    expect(live.snapshot.models[0]).toMatchObject({
      provider: "qoder-agent",
      id: "qoder-large",
      type: "chat",
      source: "live",
      contextWindow: 200_000,
      maxTokens: 8_192,
      reasoning: { supported: true, defaultEffort: "low" },
    })
  })

  it("reports an empty observation as applicable failure", async () => {
    const result = await runtime({ ...READ, listModels: async () => [] }).snapshot("qoder-agent")

    expect(result).toEqual({
      ok: false,
      applicable: true,
      error: "runtime route qoder-agent advertises no models",
    })
  })

  it("reports an unknown route as not applicable", async () => {
    await expect(runtime().snapshot("other")).resolves.toEqual({
      ok: false,
      applicable: false,
      error: "runtime source does not own other",
    })
  })

  it("reports a runtime read failure as applicable failure", async () => {
    const result = await runtime({
      ...READ,
      async listModels() {
        throw new Error("runtime unavailable")
      },
    }).snapshot("qoder-agent")

    expect(result).toEqual({ ok: false, applicable: true, error: "runtime unavailable" })
  })

  it("publishes catalog-only provider facts", () => {
    expect(runtime().listProviders()).toEqual([{
      provider: "qoder-agent",
      displayName: "Qoder",
      runtimePackage: "@deepseek-ai/dsh-llm",
    }])
  })
})

function strip(models: readonly CatalogModel[]) {
  return models.map(({ source: _source, factsHash: _factsHash, ...rest }) => rest)
}
