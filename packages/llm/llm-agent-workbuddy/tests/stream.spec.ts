import { describe, expect, it } from "vitest"
import type { AgentDelta } from "@matter/llm-agent"
import { translateWorkBuddyStream } from "../src/stream.ts"

function bodyOf(payloads: readonly string[]): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(payloads.map((payload) => `data:${payload}`).join("\n")))
      controller.close()
    },
  })
}

async function deltasOf(payloads: readonly string[]): Promise<AgentDelta[]> {
  const out: AgentDelta[] = []
  for await (const delta of translateWorkBuddyStream(bodyOf(payloads), "deepseek-v4.1-flash")) out.push(delta)
  return out
}

describe("WorkBuddy SSE", () => {
  it("translates text, reasoning, tools, usage, and done", async () => {
    const deltas = await deltasOf([
      JSON.stringify({ choices: [{ delta: { reasoning_content: "think" } }] }),
      JSON.stringify({ choices: [{ delta: { content: "hello" } }] }),
      JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: "call-1", function: { name: "lookup", arguments: "{\"q\":" } }] } }] }),
      JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, function: { name: "", arguments: "1}" } }] } }] }),
      JSON.stringify({ usage: { prompt_tokens: 10, completion_tokens: 2, prompt_tokens_details: { cached_tokens: 4 } } }),
      JSON.stringify({ choices: [{ finish_reason: "tool_calls" }] }),
      "[DONE]",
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

  it("maps the in-band 11128 channel rejection", async () => {
    await expect(deltasOf([
      JSON.stringify({ code: 11128, msg: "Illegal API invocation from an unapproved channel" }),
    ])).rejects.toMatchObject({ failure: { code: "INVALID_REQUEST" } })
  })
})
