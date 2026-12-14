import { describe, expect, it } from "vitest"
import type { AgentChatRequest } from "@matter/llm-agent"
import { buildQoderPayload, toQoderTools, translateMessages } from "../src/messages.ts"

function request(messages: readonly unknown[], extra: Partial<AgentChatRequest> = {}): AgentChatRequest {
  return { model: "qmodel", messages, ...extra } as unknown as AgentChatRequest
}

describe("Qoder message translation", () => {
  it("folds system and developer text into one system string", () => {
    const translated = translateMessages([
      { role: "system", content: [{ type: "text", text: "system" }] },
      { role: "developer", content: [{ type: "text", text: "developer" }] },
      { role: "user", content: [{ type: "text", text: "hello" }] },
    ] as never)

    expect(translated.system).toBe("system\n\ndeveloper")
    expect(translated.messages).toEqual([{ role: "user", content: "hello" }])
    expect(translated.lastUserText).toBe("hello")
  })

  it("keeps assistant tool calls and tool results correlated", () => {
    const translated = translateMessages([
      {
        role: "assistant",
        content: [
          { type: "text", text: "calling" },
          { type: "tool-call", id: "call-1", name: "lookup", arguments: "{\"q\":1}" },
        ],
      },
      {
        role: "tool",
        toolCallId: "call-1",
        content: [{ type: "text", text: "ok" }],
      },
    ] as never)

    expect(translated.messages).toEqual([
      {
        role: "assistant",
        content: "calling",
        tool_calls: [{ id: "call-1", type: "function", function: { name: "lookup", arguments: "{\"q\":1}" } }],
      },
      { role: "tool", tool_call_id: "call-1", content: "ok" },
    ])
  })

  it("keeps image and file content visible as placeholders", () => {
    const translated = translateMessages([
      {
        role: "user",
        content: [
          { type: "text", text: "look " },
          { type: "image", attachment: { attachmentId: "a", mediaType: "image/png", bytes: 1, width: 1, height: 1 } },
          { type: "file", attachment: { attachmentId: "f", name: "spec.md", bytes: 1 } },
        ],
      },
    ] as never)

    expect(translated.messages).toEqual([{ role: "user", content: "look [image omitted][file: spec.md]" }])
  })

  it("builds the official payload shape", () => {
    const payload = buildQoderPayload("qmodel", request([
      { role: "system", content: [{ type: "text", text: "system" }] },
      { role: "user", content: [{ type: "text", text: "hello" }] },
    ], {
      tools: [{ name: "lookup", description: "Look up", parameters: { type: "object" } }],
      maxTokens: 128,
      temperature: 0.2,
      reasoningEffort: "high",
    } as never), { now: () => 1_700_000_000_000 })

    expect(payload).toMatchObject({
      system: "system",
      messages: [{ role: "user", content: "hello" }],
      parameters: { reasoning_effort: "high" },
      stream: true,
      model_config: { key: "qmodel", source: "system" },
      max_tokens: 128,
      temperature: 0.2,
      business: { begin_at: 1_700_000_000_000, name: "hello", product: "cli", type: "agent", stage: "start" },
      tools: [{ type: "function", function: { name: "lookup", description: "Look up" } }],
    })
  })

  it("converts tool schemas without inventing parameters", () => {
    expect(toQoderTools([{ name: "lookup", description: "Look up", parameters: { type: "object" } }])).toEqual([
      { type: "function", function: { name: "lookup", description: "Look up", parameters: { type: "object" } } },
    ])
  })

  it("builds multimodal parts from the image bytes the adapter read", () => {
    const translated = translateMessages([
      {
        role: "user",
        content: [
          { type: "text", text: "look " },
          { type: "image", attachment: { attachmentId: "sha256:aaa", mediaType: "image/png", bytes: 3, width: 2, height: 2 } },
        ],
      },
    ] as never, new Map([["sha256:aaa", "data:image/png;base64,AQID"]]))

    expect(translated.messages).toEqual([{
      role: "user",
      content: [
        { type: "text", text: "look " },
        { type: "image_url", image_url: { url: "data:image/png;base64,AQID" } },
      ],
    }])
  })

  it("falls back to placeholder text when the image bytes are missing", () => {
    const translated = translateMessages([
      {
        role: "user",
        content: [
          { type: "text", text: "look " },
          { type: "image", attachment: { attachmentId: "sha256:aaa", mediaType: "image/png", bytes: 3, width: 2, height: 2 } },
        ],
      },
    ] as never, new Map())

    expect(translated.messages).toEqual([{ role: "user", content: "look [image omitted]" }])
  })
})
