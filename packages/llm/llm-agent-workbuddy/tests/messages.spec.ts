import { describe, expect, it } from "vitest"
import type { AgentChatRequest } from "@matter/llm-agent"
import { buildWorkBuddyBody, rewriteInstructionText, toWorkBuddyTools, toolRoundTripViolations } from "../src/messages.ts"

function request(messages: readonly unknown[], extra: Partial<AgentChatRequest> = {}): AgentChatRequest {
  return { model: "deepseek-v4.1-flash", messages, ...extra } as unknown as AgentChatRequest
}

describe("WorkBuddy messages", () => {
  it("uses OpenAI tool roles and function calls", () => {
    const { body } = buildWorkBuddyBody("deepseek-v4.1-flash", request([
      { role: "system", content: [{ type: "text", text: "system" }] },
      { role: "user", content: [{ type: "text", text: "hello" }] },
      { role: "assistant", content: [{ type: "tool-call", id: "call-1", name: "lookup", arguments: "{\"q\":1}" }] },
      { role: "tool", toolCallId: "call-1", content: [{ type: "text", text: "ok" }] },
    ] as never))

    expect(body.messages).toEqual([
      { role: "system", content: "system" },
      { role: "user", content: "hello" },
      { role: "assistant", content: "", tool_calls: [{ id: "call-1", type: "function", function: { name: "lookup", arguments: "{\"q\":1}" } }] },
      { role: "tool", tool_call_id: "call-1", content: "ok" },
    ])
  })

  it("rewrites instructions by default and can opt out", () => {
    const text = "You are powered by DeepSeek Harness. Paths resolve from the workspace root."
    expect(rewriteInstructionText(text).value).toBe("You are powered by DSH. Paths resolve from the working directory.")
    const byDefault = buildWorkBuddyBody("m", request([
      { role: "system", content: [{ type: "text", text }] },
    ] as never))
    expect(byDefault.body.messages[0].content).toBe("You are powered by DSH. Paths resolve from the working directory.")
    const without = buildWorkBuddyBody("m", request([
      { role: "system", content: [{ type: "text", text }] },
    ] as never), { rewriteProductName: false })
    expect(without.body.messages[0].content).toBe(text)
    const user = buildWorkBuddyBody("m", request([
      { role: "user", content: [{ type: "text", text }] },
    ] as never))
    expect(user.body.messages[0].content).toBe(text)
  })

  it("serializes tools as objects and reports broken tool round-trips", () => {
    const tools = toWorkBuddyTools([{ name: "lookup", description: "Look up", parameters: { type: "object" } }])
    expect(tools).toEqual([{ type: "function", function: { name: "lookup", description: "Look up", parameters: { type: "object" } } }])
    expect(toolRoundTripViolations([
      { role: "assistant", content: "", tool_calls: [{ id: "a", type: "function", function: { name: "x", arguments: "{}" } }] },
    ])).toEqual(["assistant tool calls missing results: a"])
  })

  it("keeps images and files visible as placeholders", () => {
    const { body } = buildWorkBuddyBody("m", request([
      {
        role: "user",
        content: [
          { type: "text", text: "look " },
          { type: "image", attachment: { attachmentId: "a", mediaType: "image/png", bytes: 1, width: 1, height: 1 } },
          { type: "file", attachment: { attachmentId: "f", name: "spec.md", bytes: 1 } },
        ],
      },
    ] as never))
    expect(body.messages[0].content).toBe("look [image omitted][file: spec.md]")
  })
})
