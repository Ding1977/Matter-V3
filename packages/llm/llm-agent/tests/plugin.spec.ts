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

  it("does not read an undeclared service property off the context", async () => {
    const runtime = new FakeAgentRuntime()
    // Cordis throws when a plugin reads a service property that is not in its
    // `inject` list. Reading the optional attachment service must go through
    // `get`, so a throwing `attachments` getter must never be touched.
    const ctx = {
      llm: runtime,
      get(name: string): unknown {
        if (name === "attachments") return undefined
        return undefined
      },
      effect: () => undefined,
      provide: () => undefined,
      get attachments(): never {
        throw new Error('cannot get property "attachments" without inject')
      },
    }

    await apply(ctx, {
      routes: [ROUTE],
      upstreams: [createFakeAgentUpstream()],
      mode: "live",
    })

    expect(runtime.registered()).toEqual(["fake-agent"])
  })

  it("uses the attachment service the context exposes through get", async () => {
    const runtime = new FakeAgentRuntime()
    const store = { readImageRequest: async () => { throw new Error("unused") } }
    const ctx = {
      llm: runtime,
      get(name: string): unknown {
        return name === "attachments" ? store : undefined
      },
      effect: () => undefined,
      provide: () => undefined,
    }

    await apply(ctx, {
      routes: [ROUTE],
      upstreams: [createFakeAgentUpstream({ images: true })],
      mode: "live",
    })

    expect(runtime.registered()).toEqual(["fake-agent"])
  })
})
