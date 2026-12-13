import { describe, expect, it } from "vitest"
import { Context } from "@deepseek-ai/cordis"
import LlmRuntime, { LlmError } from "@deepseek-ai/dsh-llm"
import { AgentAdapter } from "../src/adapter.ts"
import { collectChunks, createFakeAgentUpstream, finishOf } from "../src/testing.ts"

function request(model = "fake-large") {
  return {
    provider: "fake-agent",
    model,
    messages: [{ role: "user" as const, content: [{ type: "text" as const, text: "hi" }] }],
  }
}

describe("AgentAdapter against the real LlmRuntime", () => {
  it("registers, streams, replaces routes, and disposes", async () => {
    const runtime = new LlmRuntime(new Context())
    const upstream = createFakeAgentUpstream()
    const adapter = new AgentAdapter({ upstream, provider: "fake-agent" })

    const handle = runtime.registerAdapter(["fake-agent"], adapter)
    expect(runtime.listProviders()).toEqual([{ id: "fake-agent", name: "Fake Agent" }])
    expect(finishOf(await collectChunks(runtime.stream(request()))).reason).toEqual({ kind: "stop" })

    handle.replace([])
    expect(runtime.listProviders()).toEqual([])

    handle()
    expect(runtime.listProviders()).toEqual([])
  })

  it("rejects a duplicate route without registering the batch", () => {
    const runtime = new LlmRuntime(new Context())
    const upstream = createFakeAgentUpstream()
    const adapter = new AgentAdapter({ upstream, provider: "fake-agent" })
    runtime.registerAdapter(["fake-agent"], adapter)

    let caught: unknown
    try {
      runtime.registerAdapter(["other", "fake-agent"], new AgentAdapter({ upstream, provider: "other" }))
    } catch (error) {
      caught = error
    }

    expect(caught).toBeInstanceOf(LlmError)
    expect((caught as LlmError).code).toBe("DUPLICATE_ADAPTER")
    expect(runtime.listProviders()).toEqual([{ id: "fake-agent", name: "Fake Agent" }])
  })
})
