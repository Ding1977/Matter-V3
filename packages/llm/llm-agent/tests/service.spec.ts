import { describe, expect, it } from "vitest"
import { AgentRegistry } from "../src/registry.ts"
import type { AgentRouteDescriptor } from "../src/registry.ts"
import { LlmAgentService } from "../src/service.ts"
import { RotatingAccountPool } from "../src/pool.ts"
import { createFakeAgentUpstream, FakeAgentRuntime } from "../src/testing.ts"

const ROUTE: AgentRouteDescriptor = {
  kind: "agent",
  provider: "fake-agent",
  upstream: "fake-agent",
  settingsNs: "llm-agent",
}

async function fixture(upstream = createFakeAgentUpstream()) {
  const runtime = new FakeAgentRuntime()
  const registry = new AgentRegistry({
    llm: runtime,
    routes: [ROUTE],
    upstreams: [upstream],
    mode: "live",
  })
  await registry.start()
  return {
    upstream,
    runtime,
    registry,
    service: new LlmAgentService({ registry, routes: [ROUTE], upstreams: [upstream] }),
  }
}

describe("LlmAgentService", () => {
  it("reads accounts and quota through the owning upstream", async () => {
    const { service } = await fixture()

    expect(service.accounts("fake-agent")).toEqual([{ id: "fake-account", label: "Fake" }])
    await expect(service.quota("fake-agent")).resolves.toEqual([
      { id: "daily", label: "Daily", unit: "requests", used: 1, limit: 100, accountId: "fake-account" },
    ])
    expect(service.listUpstreams()[0]).toMatchObject({ provider: "fake-agent", registered: true })
  })

  it("reads every account in a rotating pool and tags each window", async () => {
    const pool = new RotatingAccountPool({
      accounts: [{ id: "a", label: "A" }, { id: "b", label: "B" }],
    })
    const upstream = createFakeAgentUpstream({ pool })
    upstream.quota = async (account) => [{
      id: "credits",
      label: account.label ?? account.id,
      unit: "credits",
      used: account.id === "a" ? 1 : 2,
      limit: 10,
    }]
    const { service } = await fixture(upstream)

    expect(service.accounts("fake-agent").map((account) => account.id)).toEqual(["a", "b"])
    await expect(service.quota("fake-agent")).resolves.toEqual([
      { id: "credits", label: "A", unit: "credits", used: 1, limit: 10, accountId: "a" },
      { id: "credits", label: "B", unit: "credits", used: 2, limit: 10, accountId: "b" },
    ])
  })

  it("reports an unavailable quota read and returns an empty list", async () => {
    const upstream = createFakeAgentUpstream({ quotaError: new Error("quota endpoint down") })
    const { service } = await fixture(upstream)

    await expect(service.quota("fake-agent")).resolves.toEqual([])
    expect(service.diagnostics().map((entry) => entry.code)).toContain("quota-failed")
  })

  it("returns no data for an unknown route", async () => {
    const { service } = await fixture()

    expect(service.accounts("other")).toEqual([])
    await expect(service.quota("other")).resolves.toEqual([])
    expect(service.diagnostics().map((entry) => entry.code)).toContain("quota-failed")
  })
})
