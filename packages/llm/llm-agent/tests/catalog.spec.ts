import { describe, expect, it } from "vitest"
import { AgentCatalogCache, toLlmModelInfo, toResolvedModelInfo } from "../src/catalog.ts"
import { createFakeAgentUpstream } from "../src/testing.ts"

describe("agent catalog", () => {
  it("reuses a fresh observation and invalidates on demand", async () => {
    const upstream = createFakeAgentUpstream()
    const cache = new AgentCatalogCache(upstream, { now: () => 0 })
    const account = upstream.pool.accounts()[0]

    await cache.models(account)
    await cache.models(account)
    expect(upstream.catalogCalls).toBe(1)

    cache.invalidate()
    await cache.models(account)
    expect(upstream.catalogCalls).toBe(2)
  })

  it("does not cache when the TTL is zero", async () => {
    const upstream = createFakeAgentUpstream()
    const cache = new AgentCatalogCache(upstream, { ttlMs: 0, now: () => 0 })
    const account = upstream.pool.accounts()[0]

    await cache.models(account)
    await cache.models(account)
    expect(upstream.catalogCalls).toBe(2)
  })

  it("re-reads when the catalog source revision changes", async () => {
    let revision = "1"
    const upstream = createFakeAgentUpstream({ catalogRevision: () => revision })
    const cache = new AgentCatalogCache(upstream, { now: () => 0 })
    const account = upstream.pool.accounts()[0]

    await cache.models(account)
    await cache.models(account)
    expect(upstream.catalogCalls).toBe(1)

    revision = "2"
    await cache.models(account)
    expect(upstream.catalogCalls).toBe(2)
  })

  it("rejects an empty catalog", async () => {
    const upstream = createFakeAgentUpstream({ models: [] })
    const cache = new AgentCatalogCache(upstream)
    const account = upstream.pool.accounts()[0]

    await expect(cache.models(account)).rejects.toThrow("catalog is empty")
  })

  it("projects selector facts without context or reasoning", () => {
    expect(toLlmModelInfo("fake-agent", {
      id: "m",
      name: "M",
      description: "desc",
      contextWindow: 100,
      inputModalities: ["text"],
      toolCall: true,
    })).toEqual({
      provider: "fake-agent",
      id: "m",
      name: "M",
      description: "desc",
      inputModalities: ["text"],
    })
  })

  it("projects exact-model facts with context and reasoning", () => {
    expect(toResolvedModelInfo("fake-agent", {
      id: "m",
      name: "M",
      contextWindow: 100,
      maxTokens: 10,
      toolCall: true,
      reasoning: {
        efforts: [{ id: "low", name: "Low", wire: "low" }],
        defaultEffort: "low",
      },
    })).toMatchObject({
      provider: "fake-agent",
      id: "m",
      context: { contextWindow: 100 },
      defaultMaxTokens: 10,
      reasoning: { defaultEffort: "low" },
    })
  })
})
