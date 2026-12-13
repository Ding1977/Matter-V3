import { describe, expect, it } from "vitest"
import { AgentAdapter } from "../src/adapter.ts"
import { AgentRegistry } from "../src/registry.ts"
import type { AgentRouteDescriptor } from "../src/registry.ts"
import { createFakeAgentUpstream, FakeAgentRuntime } from "../src/testing.ts"

function route(provider = "fake-agent", upstream = "fake-agent"): AgentRouteDescriptor {
  return { kind: "agent", provider, upstream, settingsNs: "llm-agent" }
}

describe("AgentRegistry", () => {
  it("registers a ready route in live mode", async () => {
    const runtime = new FakeAgentRuntime()
    const registry = new AgentRegistry({
      llm: runtime,
      routes: [route()],
      upstreams: [createFakeAgentUpstream()],
      mode: "live",
    })

    await registry.start()

    expect(runtime.registered()).toEqual(["fake-agent"])
    expect(registry.statuses()).toEqual([{
      provider: "fake-agent",
      upstream: "fake-agent",
      mode: "live",
      registered: true,
      credential: "ready",
      catalog: "ready",
    }])
  })

  it("keeps shadow mode observable without registering an adapter", async () => {
    const runtime = new FakeAgentRuntime()
    const registry = new AgentRegistry({
      llm: runtime,
      routes: [route()],
      upstreams: [createFakeAgentUpstream()],
      mode: "shadow",
    })

    await registry.start()

    expect(runtime.registered()).toEqual([])
    expect(registry.statuses()[0]).toMatchObject({ registered: false, credential: "ready", catalog: "ready" })
  })

  it("does not register without a credential", async () => {
    const runtime = new FakeAgentRuntime()
    const registry = new AgentRegistry({
      llm: runtime,
      routes: [route()],
      upstreams: [createFakeAgentUpstream({ credential: null })],
      mode: "live",
    })

    await registry.start()

    expect(runtime.registered()).toEqual([])
    expect(registry.statuses()[0]).toMatchObject({ registered: false, credential: "missing" })
    expect(registry.diagnostics().map((entry) => entry.code)).toContain("credential-missing")
  })

  it("does not register an empty catalog", async () => {
    const runtime = new FakeAgentRuntime()
    const registry = new AgentRegistry({
      llm: runtime,
      routes: [route()],
      upstreams: [createFakeAgentUpstream({ models: [] })],
      mode: "live",
    })

    await registry.start()

    expect(runtime.registered()).toEqual([])
    expect(registry.statuses()[0]).toMatchObject({ registered: false, catalog: "empty" })
    expect(registry.diagnostics().map((entry) => entry.code)).toContain("catalog-empty")
  })

  it("reports a route collision and leaves the existing route alone", async () => {
    const runtime = new FakeAgentRuntime()
    const upstream = createFakeAgentUpstream()
    runtime.registerAdapter(["fake-agent"], new AgentAdapter({ upstream, provider: "fake-agent" }))
    const registry = new AgentRegistry({
      llm: runtime,
      routes: [route()],
      upstreams: [upstream],
      mode: "live",
    })

    await registry.start()

    expect(runtime.registered()).toEqual(["fake-agent"])
    expect(registry.statuses()[0]).toMatchObject({ registered: false })
    expect(registry.diagnostics().map((entry) => entry.code)).toContain("duplicate-route")
  })

  it("disposes every registration", async () => {
    const runtime = new FakeAgentRuntime()
    const registry = new AgentRegistry({
      llm: runtime,
      routes: [route()],
      upstreams: [createFakeAgentUpstream()],
      mode: "live",
    })
    await registry.start()

    registry.dispose()

    expect(runtime.registered()).toEqual([])
  })

  it("reloads routes and keeps surviving registrations", async () => {
    const runtime = new FakeAgentRuntime()
    const registry = new AgentRegistry({
      llm: runtime,
      routes: [route("fake-a"), route("fake-b")],
      upstreams: [createFakeAgentUpstream()],
      mode: "live",
    })
    await registry.start()
    expect(runtime.registered()).toEqual(["fake-a", "fake-b"])

    await registry.reload([route("fake-a")])
    expect(runtime.registered()).toEqual(["fake-a"])
    expect(registry.statuses()).toHaveLength(1)

    await registry.reload([route("fake-a"), route("fake-b")])
    expect(runtime.registered()).toEqual(["fake-a", "fake-b"])
    expect(registry.statuses().map((status) => status.registered)).toEqual([true, true])
  })
})
