import { describe, expect, it } from "vitest"
import type { AgentDelta } from "@matter/llm-agent"
import { traeFrames, translateTraeStream } from "../src/stream.ts"

function bodyOf(frames: readonly string[]): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(frames.join("\n")))
      controller.close()
    },
  })
}

function frame(event: string, data: unknown): string {
  return `event:${event}\ndata:${JSON.stringify(data)}`
}

async function deltasOf(frames: readonly string[]): Promise<AgentDelta[]> {
  const out: AgentDelta[] = []
  for await (const delta of translateTraeStream(bodyOf(frames), "doubao-seed")) out.push(delta)
  return out
}

describe("Trae SSE", () => {
  it("reads named event/data pairs", async () => {
    const frames: unknown[] = []
    for await (const entry of traeFrames(bodyOf([frame("output", { response: "hi" }), frame("done", {})]))) frames.push(entry)
    expect(frames).toEqual([
      { event: "output", data: { response: "hi" } },
      { event: "done", data: {} },
    ])
  })

  it("translates output, reasoning, tool calls, usage, and done", async () => {
    const deltas = await deltasOf([
      frame("output", { reasoning_content: "think" }),
      frame("output", { response: "hello" }),
      frame("output", { tool_calls: [[{ index: 0, id: "call-1", function_call: { name: "lookup", arguments: "{\"q\":" } }]] }),
      frame("output", { tool_calls: [[{ index: 0, id: "", function_call: { name: "", partial_arguments: "1}" } }]] }),
      frame("token_usage", { prompt_tokens: 10, completion_tokens: 2, cache_read_input_tokens: 4 }),
      frame("done", {}),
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

  it("maps a rate-limit event to RATE_LIMIT", async () => {
    await expect(deltasOf([
      frame("error", { code: 4011, message: "rate limit" }),
    ])).rejects.toMatchObject({ failure: { code: "RATE_LIMIT" } })
  })
})
