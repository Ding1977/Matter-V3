import { describe, expect, it } from "vitest"
import { ReasoningEffortId } from "@deepseek-ai/dsh-llm"
import { AttachmentId } from "@deepseek-ai/dsh-attachment"
import { AgentAdapter } from "../src/adapter.ts"
import { collectChunks, createFakeAgentUpstream, finishOf } from "../src/testing.ts"
import type { AgentDelta } from "../src/contract.ts"

const TEXT_RESPONSE: readonly AgentDelta[] = [
  { kind: "text", index: 0, text: "hello" },
  { kind: "usage", usage: { inputTokens: 3, outputTokens: 1 } },
  { kind: "end", reason: "stop" },
]

const TOOL_RESPONSE: readonly AgentDelta[] = [
  { kind: "tool", index: 0, id: "call-1", name: "lookup", argumentsDelta: "{\"q\":" },
  { kind: "tool", index: 0, id: "call-1", argumentsDelta: "\"x\"}" },
  { kind: "usage", usage: { inputTokens: 3, outputTokens: 4 } },
  { kind: "end", reason: "tool-calls" },
]

function fixture(script: Parameters<typeof createFakeAgentUpstream>[0] = {}) {
  const upstream = createFakeAgentUpstream(script)
  return { upstream, adapter: new AgentAdapter({ upstream, provider: "fake-agent" }) }
}

function request(extra: Record<string, unknown> = {}) {
  return {
    provider: "fake-agent",
    model: "fake-large",
    messages: [{ role: "user" as const, content: [{ type: "text" as const, text: "hi" }] }],
    ...extra,
  }
}

describe("AgentAdapter", () => {
  it("projects a text response into the DSH chunk order", async () => {
    const { adapter } = fixture({ response: TEXT_RESPONSE })
    const chunks = await collectChunks(adapter.stream(request()))

    expect(chunks.map((chunk) => chunk.type)).toEqual([
      "block-start",
      "text-delta",
      "usage",
      "block-end",
      "finish",
    ])
    expect(chunks[3]).toEqual({ type: "block-end", index: 0, block: { type: "text", text: "hello" } })
    expect(finishOf(chunks).reason).toEqual({ kind: "stop" })
  })

  it("assembles one tool block from partial argument deltas", async () => {
    const { adapter } = fixture({ response: TOOL_RESPONSE })
    const chunks = await collectChunks(adapter.stream(request()))

    const end = chunks.find((chunk) => chunk.type === "block-end")
    expect(end).toEqual({
      type: "block-end",
      index: 0,
      block: { type: "tool-call", id: "call-1", name: "lookup", arguments: "{\"q\":\"x\"}" },
    })
    expect(finishOf(chunks).reason).toEqual({ kind: "tool-calls" })
  })

  it("maps an abort to an aborted finish without throwing", async () => {
    const { adapter } = fixture({
      responder: async function* () {
        yield { kind: "text", index: 0, text: "partial" }
        throw Object.assign(new Error("aborted"), { name: "AbortError" })
      },
    })
    const chunks = await collectChunks(adapter.stream(request()))
    const finish = finishOf(chunks)

    expect(finish.reason).toEqual({ kind: "aborted", failure: { code: "ABORTED", message: "agent stream aborted" } })
  })

  it("classifies a vendor failure through the failure table", async () => {
    const { adapter } = fixture({
      streamError: { code: "RATE_LIMIT", message: "slow down", providerCode: "rate_limit" },
    })
    const chunks = await collectChunks(adapter.stream(request()))
    const finish = finishOf(chunks)

    expect(finish.reason).toMatchObject({ kind: "error", failure: { code: "RATE_LIMIT" } })
  })

  it("rejects an empty response instead of yielding an empty message", async () => {
    const { adapter } = fixture({ response: [{ kind: "end", reason: "stop" }] })
    const chunks = await collectChunks(adapter.stream(request()))
    const finish = finishOf(chunks)

    expect(finish.reason).toMatchObject({ kind: "error", failure: { code: "EMPTY_RESPONSE" } })
  })

  it("rejects an effort the model does not offer before vendor I/O", async () => {
    const { upstream, adapter } = fixture({ response: TEXT_RESPONSE })
    const chunks = await collectChunks(adapter.stream(request({ reasoningEffort: ReasoningEffortId("max") })))

    expect(finishOf(chunks).reason).toMatchObject({
      kind: "error",
      failure: { code: "UNSUPPORTED_REASONING_EFFORT" },
    })
    expect(upstream.requests).toHaveLength(0)
  })

  it("projects catalog and exact-model facts without quota fields", async () => {
    const { adapter } = fixture()

    expect(adapter.providerInfo("fake-agent")).toEqual({ id: "fake-agent", name: "Fake Agent" })
    await expect(adapter.listModels("fake-agent")).resolves.toEqual([
      {
        provider: "fake-agent",
        id: "fake-large",
        name: "Fake Large",
        inputModalities: ["text"],
      },
    ])
    const resolved = await adapter.resolveModel("fake-agent", "fake-large")
    expect(resolved.context).toEqual({ contextWindow: 200_000 })
    expect(resolved.defaultMaxTokens).toBe(8_192)
    expect(resolved.reasoning?.efforts.map((effort) => effort.id)).toEqual(["low", "high"])
  })

  it("binds a prepared call to the selected catalog generation", async () => {
    const { adapter } = fixture({ response: TEXT_RESPONSE })
    const prepared = await adapter.prepareCall("fake-agent", "fake-large")
    const chunks = await collectChunks(prepared.stream(request()))

    expect(prepared.model.id).toBe("fake-large")
    expect(finishOf(chunks).reason).toEqual({ kind: "stop" })
  })

  it("rejects a prepared call streamed with another model", async () => {
    const { adapter } = fixture({ response: TEXT_RESPONSE })
    const prepared = await adapter.prepareCall("fake-agent", "fake-large")
    const chunks = await collectChunks(prepared.stream(request({ model: "other-model" })))

    expect(finishOf(chunks).reason).toMatchObject({ kind: "error", failure: { code: "INVALID_REQUEST" } })
  })

  it("preserves the normalized image when the vendor declares no cap", () => {
    const { adapter } = fixture()

    expect(adapter.imageRequestTarget("fake-agent", "fake-large", {
      attachmentId: AttachmentId("a"),
      mediaType: "image/png",
      bytes: 10,
      width: 100,
      height: 50,
    })).toEqual({ width: 100, height: 50, maxImageBytes: 10, imageTargetBytes: 10 })
    expect(adapter.imageRequestPricing("fake-agent", "fake-large")).toBeUndefined()
  })

  it("reports the resolved retry policy for its own route", () => {
    const { adapter } = fixture()

    expect(adapter.providerRetryPolicy("fake-agent")).toMatchObject({
      mode: "normal",
      retryableCodes: ["RATE_LIMIT", "HTTP_500"],
    })
    expect(adapter.providerRetryPolicy("other")).toBeUndefined()
  })
})
