import { describe, expect, it } from "vitest"
import type { AgentDelta } from "@matter/llm-agent"
import { decodeEnvelope, translateQoderStream } from "../src/stream.ts"

function streamOf(lines: readonly string[]): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(lines.join("\n")))
      controller.close()
    },
  })
}

async function deltasOf(lines: readonly string[]): Promise<AgentDelta[]> {
  const out: AgentDelta[] = []
  for await (const delta of translateQoderStream(streamOf(lines), "qmodel")) out.push(delta)
  return out
}

function frame(inner: unknown): string {
  return `data:${JSON.stringify({ headers: {}, body: JSON.stringify(inner) })}`
}

describe("Qoder stream translation", () => {
  it("decodes the outer envelope and ignores sentinels", () => {
    expect(decodeEnvelope(JSON.stringify({ body: JSON.stringify({ choices: [] }) }))).toEqual({ choices: [] })
    expect(decodeEnvelope("")).toBeUndefined()
    expect(decodeEnvelope("[DONE]")).toBeUndefined()
    expect(decodeEnvelope(JSON.stringify({ body: "[NOT_EXCEED_QUOTA]" }))).toBeUndefined()
  })

  it("translates text, reasoning, tool calls, usage, and the terminal end", async () => {
    const deltas = await deltasOf([
      frame({ choices: [{ delta: { reasoning_content: "think" } }] }),
      frame({ choices: [{ delta: { content: "hello" } }] }),
      frame({ choices: [{ delta: { tool_calls: [{ index: 0, id: "call-1", function: { name: "lookup", arguments: "{\"q\":" } }] } }] }),
      frame({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: "1}" } }] } }] }),
      frame({ choices: [{ finish_reason: "tool_calls", delta: {} }] }),
      frame({ usage: { prompt_tokens: 10, completion_tokens: 2, prompt_tokens_details: { cached_tokens: 4 } } }),
      "data:[DONE]",
    ])

    expect(deltas).toEqual([
      { kind: "thinking", index: 1, text: "think" },
      { kind: "text", index: 0, text: "hello" },
      { kind: "tool", index: 2, id: "call-1", name: "lookup", argumentsDelta: "{\"q\":" },
      { kind: "tool", index: 2, id: "call-1", name: "lookup", argumentsDelta: "1}" },
      { kind: "usage", usage: { inputTokens: 6, outputTokens: 2, totalTokens: 12, cacheReadTokens: 4 } },
      { kind: "end", reason: "tool-calls" },
    ])
  })

  it("keeps reading after the first finish reason", async () => {
    const deltas = await deltasOf([
      frame({ choices: [{ finish_reason: "stop", delta: { content: "first" } }] }),
      frame({ choices: [{ delta: { content: " second" } }] }),
      "data:[DONE]",
    ])

    expect(deltas.filter((delta) => delta.kind === "text")).toEqual([
      { kind: "text", index: 0, text: "first" },
      { kind: "text", index: 0, text: " second" },
    ])
    expect(deltas.at(-1)).toEqual({ kind: "end", reason: "stop" })
  })

  it("marks a length finish as max-tokens", async () => {
    const deltas = await deltasOf([
      frame({ choices: [{ finish_reason: "length", delta: { content: "truncated" } }] }),
      "data:[DONE]",
    ])

    expect(deltas.at(-1)).toEqual({ kind: "end", reason: "max-tokens" })
  })

  it("throws a typed failure for an in-band error", async () => {
    await expect(deltasOf([
      frame({ error: { code: 10605, message: "agent_router flow nodes found for router" } }),
    ])).rejects.toMatchObject({ failure: { code: "ACCOUNT_QUOTA" } })
  })
})
