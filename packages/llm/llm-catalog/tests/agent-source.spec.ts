import { describe, expect, it } from "vitest"
import { AgentCatalogSource, type AgentCatalogRead } from "../src/agent-source.ts"

const READ: AgentCatalogRead = {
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

function source(read: AgentCatalogRead = READ) {
  return new AgentCatalogSource({
    routes: [{ provider: "qoder-agent", displayName: "Qoder" }],
    llm: read,
    now: () => new Date("2026-12-13T00:00:00.000Z"),
  })
}

describe("AgentCatalogSource", () => {
  it("owns only configured routes", () => {
    expect(source().supports("qoder-agent")).toBe(true)
    expect(source().supports("other")).toBe(false)
  })

  it("maps live model facts into one registry snapshot", async () => {
    const result = await source().snapshot("qoder-agent")
    if (!result.ok) throw new Error(result.error)

    expect(result.snapshot).toMatchObject({
      provider: "qoder-agent",
      source: "registry",
      observedAt: "2026-12-13T00:00:00.000Z",
      providerFacts: {
        provider: "qoder-agent",
        displayName: "Qoder",
        runtimePackage: "@matter/llm-agent",
      },
    })
    expect(result.snapshot.models[0]).toMatchObject({
      provider: "qoder-agent",
      id: "qoder-large",
      name: "Qoder Large",
      displayName: "Qoder Large",
      type: "chat",
      source: "registry",
      contextWindow: 200_000,
      maxTokens: 8_192,
      reasoning: { supported: true, defaultEffort: "low" },
    })
    expect(result.snapshot.models[0].factsHash).toMatch(/^[0-9a-f]{64}$/)
  })

  it("reports an empty observation as applicable failure", async () => {
    const result = await source({ ...READ, listModels: async () => [] }).snapshot("qoder-agent")

    expect(result).toEqual({
      ok: false,
      applicable: true,
      error: "agent route qoder-agent advertises no models",
    })
  })

  it("reports a runtime read failure as applicable failure", async () => {
    const result = await source({
      ...READ,
      async listModels() {
        throw new Error("registry unavailable")
      },
    }).snapshot("qoder-agent")

    expect(result).toEqual({ ok: false, applicable: true, error: "registry unavailable" })
  })

  it("publishes catalog-only provider facts", () => {
    expect(source().listProviders()).toEqual([{
      provider: "qoder-agent",
      displayName: "Qoder",
      runtimePackage: "@matter/llm-agent",
    }])
  })
})
