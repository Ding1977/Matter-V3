import { describe, expect, it } from "vitest"
import type { AgentChatRequest } from "@matter/llm-agent"
import { buildTraePayload, toTraeTools, toolRoundTripViolations } from "../src/messages.ts"

function request(messages: readonly unknown[], extra: Partial<AgentChatRequest> = {}): AgentChatRequest {
  return { model: "doubao-seed", messages, ...extra } as unknown as AgentChatRequest
}

describe("Trae messages", () => {
  it("uses content arrays, tool_call_id, and function_call", () => {
    const messages = buildTraePayload("doubao-seed", request([
      { role: "system", content: [{ type: "text", text: "system" }] },
      { role: "user", content: [{ type: "text", text: "hello" }] },
      {
        role: "assistant",
        content: [{ type: "tool-call", id: "call-1", name: "lookup", arguments: "{\"q\":1}" }],
      },
      { role: "tool", toolCallId: "call-1", content: [{ type: "text", text: "ok" }] },
    ] as never)).messages

    expect(messages).toEqual([
      { role: "system", content: [{ type: "text", text: "system" }] },
      { role: "user", content: [{ type: "text", text: "hello" }] },
      {
        role: "assistant",
        content: [],
        tool_calls: [{ id: "call-1", type: "function", function_call: { name: "lookup", arguments: "{\"q\":1}" } }],
      },
      { role: "tool", tool_call_id: "call-1", content: [{ type: "text", text: "ok" }] },
    ])
  })

  it("serializes tool parameters and maps effort", () => {
    const payload = buildTraePayload("doubao-seed", request([
      { role: "user", content: [{ type: "text", text: "hi" }] },
    ] as never, {
      tools: [{ name: "lookup", description: "Look up", parameters: { type: "object", properties: {} } }],
      reasoningEffort: "max",
    } as never))

    expect(payload).toMatchObject({
      function: "chat_v3",
      stream: true,
      config_name: "doubao-seed",
      config_source: 1,
      access_type: 1,
      metadata: {},
      is_remote_req: false,
      reasoning_effort_level: "extra_high",
      tools: [{ type: "function", function: { name: "lookup", parameters: "{\"type\":\"object\",\"properties\":{}}" } }],
    })
    expect(payload).not.toHaveProperty("model")
    expect(payload).not.toHaveProperty("model_name")
    expect(payload.session_id).toBe(payload.conversation_id)
    expect(payload.session_id).toMatch(/^[0-9a-f-]{36}$/)
  })

  it("keeps the caller-supplied session id across retries", () => {
    const first = buildTraePayload("doubao-seed", request([] as never), { sessionId: "session-1" })
    const second = buildTraePayload("doubao-seed", request([] as never), { sessionId: "session-1" })
    expect(first.session_id).toBe("session-1")
    expect(second.conversation_id).toBe("session-1")
  })

  it("flags assistant tool calls without their contiguous results", () => {
    expect(toolRoundTripViolations([
      { role: "assistant", content: [], tool_calls: [{ id: "a", type: "function", function_call: { name: "x", arguments: "{}" } }] },
    ])).toEqual(["assistant tool calls missing results: a"])
    expect(toolRoundTripViolations([
      { role: "assistant", content: [], tool_calls: [{ id: "a", type: "function", function_call: { name: "x", arguments: "{}" } }] },
      { role: "tool", tool_call_id: "a", content: [{ type: "text", text: "ok" }] },
    ])).toEqual([])
  })

  it("keeps image and file content visible as placeholders", () => {
    const payload = buildTraePayload("doubao-seed", request([
      {
        role: "user",
        content: [
          { type: "text", text: "look " },
          { type: "image", attachment: { attachmentId: "a", mediaType: "image/png", bytes: 1, width: 1, height: 1 } },
          { type: "file", attachment: { attachmentId: "f", name: "spec.md", bytes: 1 } },
        ],
      },
    ] as never))
    expect(payload.messages).toEqual([{
      role: "user",
      content: [
        { type: "text", text: "look " },
        { type: "text", text: "[image omitted]" },
        { type: "text", text: "[file: spec.md]" },
      ],
    }])
  })
})
