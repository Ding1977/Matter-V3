import { describe, expect, it } from "vitest"
import { apply } from "../src/plugin.ts"
import type { AgentRouteDescriptor } from "../src/registry.ts"
import type { LlmAgentService } from "../src/service.ts"
import { createFakeAgentUpstream, FakeAgentRuntime } from "../src/testing.ts"

const ROUTE: AgentRouteDescriptor = {
  kind: "agent",
  provider: "fake-agent",
  upstream: "fake-agent",
  settingsNs: "llm-agent",
}

describe("llm-agent plugin", () => {
  it("publishes the service and disposes registrations with the host fiber", async () => {
    const runtime = new FakeAgentRuntime()
    const provided = new Map<string, LlmAgentService>()
    const disposers: (() => void)[] = []

    await apply({
      llm: runtime,
      provide: (key, value) => {
        provided.set(key, value)
      },
      effect: (effect) => {
        disposers.push(effect())
      },
    }, {
      routes: [ROUTE],
      upstreams: [createFakeAgentUpstream()],
      mode: "live",
    })

    const service = provided.get("llmAgent")
    expect(service).toBeDefined()
    expect(runtime.registered()).toEqual(["fake-agent"])
    expect(disposers).toHaveLength(1)

    disposers[0]()
    expect(runtime.registered()).toEqual([])
  })

  it("requires an llm runtime", async () => {
    await expect(apply({}, {
      routes: [ROUTE],
      upstreams: [createFakeAgentUpstream()],
      mode: "live",
    })).rejects.toThrow("llm-agent plugin needs ctx.llm")
  })
})
