import { describe, expect, it } from "vitest"
import { dayKey, readUsageDay } from "../src/usage.ts"
import { authHeaders, chat, fakeAgent, fakeModels, issueKey, parseSse, sseResponse, startGateway, testConfig, waitFor } from "./helpers.ts"

function usageRows(dir: string) {
  return readUsageDay(dir, dayKey())
}

async function setup(script: Parameters<typeof fakeAgent>[0] = {}) {
  const upstream = fakeAgent(script)
  const gateway = await startGateway({
    config: testConfig({
      enabled: ["qoder-agent"],
      providers: { "qoder-agent": { enabled: true } },
    }),
    upstreams: {
      "qoder-agent": upstream,
      "trae-agent": fakeAgent(),
      "workbuddy-agent": fakeAgent(),
    },
  })
  await gateway.gateway.refreshCatalog({ force: true })
  const issued = await issueKey(gateway.address, { agent: "opencode", label: "tests", allow: ["*"] })
  expect(issued.status).toBe(200)
  return { gateway, upstream, key: issued.body.key as string, kid: issued.body.id as string }
}

describe("private agent routes", () => {
  it("sends converted requests through the upstream and streams OpenAI chunks for text, thinking, tools, usage, and end", async () => {
    const { gateway, upstream, key, kid } = await setup({
      images: true,
      models: fakeModels({ id: "qoder-model", name: "Qoder Model", inputModalities: ["text", "image"], images: true }),
      response: [
        { kind: "thinking", index: 0, text: "plan" },
        { kind: "text", index: 1, text: "hello " },
        { kind: "text", index: 1, text: "world" },
        { kind: "tool", index: 2, id: "call_1", name: "lookup", argumentsDelta: "{\"q\":" },
        { kind: "tool", index: 2, id: "call_1", argumentsDelta: "1}" },
        { kind: "usage", usage: { inputTokens: 5, outputTokens: 7, cacheReadTokens: 2 } },
        { kind: "end", reason: "tool-calls" },
      ],
    })
    try {
      const image = "data:image/png;base64,AAAA"
      const response = await chat(gateway.address, key, {
        model: "qoder-agent/qoder-model",
        stream: true,
        messages: [
          { role: "system", content: "be brief" },
          { role: "user", content: [{ type: "text", text: "look" }, { type: "image_url", image_url: { url: image } }] },
          { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "lookup", arguments: "{\"q\":1}" } }] },
          { role: "tool", tool_call_id: "c1", content: "result text" },
        ],
        tools: [{ type: "function", function: { name: "lookup", description: "find", parameters: { type: "object", properties: {} } } }],
        reasoning_effort: "high",
        max_tokens: 77,
      })
      expect(response.status).toBe(200)
      expect(response.headers.get("content-type")).toContain("text/event-stream")
      const frames = parseSse(await response.text())
      expect(frames.at(-1)).toBe("[DONE]")
      const chunks = frames.filter((frame): frame is Record<string, unknown> => frame !== "[DONE]")
      const first = chunks[0] as { choices: { delta: Record<string, unknown>; finish_reason: string | null }[] }
      expect(first.choices[0]?.delta.role).toBe("assistant")
      const deltas = chunks.map((chunk) => (chunk.choices as { delta: Record<string, unknown> }[] | undefined)?.[0]?.delta ?? {})
      expect(deltas.map((delta) => delta.content).filter(Boolean).join("")).toBe("hello world")
      expect(deltas.map((delta) => delta.reasoning_content).filter(Boolean).join("")).toBe("plan")
      const toolDeltas = deltas.flatMap((delta) => (delta.tool_calls as Record<string, unknown>[] | undefined) ?? [])
      expect(toolDeltas[0]).toEqual({ index: 2, id: "call_1", type: "function", function: { name: "lookup", arguments: "{\"q\":" } })
      expect(toolDeltas[1]).toEqual({ index: 2, function: { arguments: "1}" } })
      const finish = chunks.find((chunk) => (chunk.choices as { finish_reason?: string }[] | undefined)?.[0]?.finish_reason === "tool_calls")
      expect(finish).toBeDefined()
      const usageChunk = chunks.find((chunk) => chunk.usage !== undefined)
      expect(usageChunk?.usage).toEqual({
        prompt_tokens: 5,
        completion_tokens: 7,
        total_tokens: 12,
        prompt_tokens_details: { cached_tokens: 2 },
      })

      expect(upstream.calls).toHaveLength(1)
      const call = upstream.calls[0]!
      expect(call.images.size).toBe(1)
      const imageEntry = [...call.images.entries()][0]
      expect(imageEntry?.[1]).toBe(image)
      expect(call.request.model).toBe("qoder-model")
      expect(call.request.reasoningEffort).toBe("high")
      expect(call.request.maxTokens).toBe(77)
      expect(call.request.tools?.[0]).toMatchObject({ name: "lookup", description: "find" })
      const messages = call.request.messages as unknown as { role: string; content: { type: string; attachment?: { attachmentId: string } }[]; toolCallId?: string }[]
      expect(messages.map((message) => message.role)).toEqual(["system", "user", "assistant", "tool"])
      const imageBlock = messages[1]?.content.find((block) => block.type === "image")
      expect(imageBlock?.attachment?.attachmentId).toBe(imageEntry?.[0])
      expect(messages[2]?.content.some((block) => block.type === "tool-call")).toBe(true)
      expect(messages[3]?.toolCallId).toBe("c1")

      await waitFor(() => usageRows(gateway.dir).length === 1)
      expect(usageRows(gateway.dir)[0]).toMatchObject({
        kid,
        agent: "opencode",
        provider: "qoder-agent",
        model: "qoder-model",
        stream: true,
        status: 200,
        code: "ok",
        inTok: 5,
        outTok: 7,
      })
    } finally {
      await gateway.close()
    }
  })

  it("aggregates non-stream text and tool responses into chat.completion", async () => {
    const { gateway, upstream, key, kid } = await setup({
      models: fakeModels({ id: "qoder-text", name: "Qoder Text" }),
      response: [
        { kind: "thinking", index: 0, text: "why" },
        { kind: "text", index: 1, text: "answer" },
        { kind: "usage", usage: { inputTokens: 3, outputTokens: 2, totalTokens: 5 } },
        { kind: "end", reason: "stop" },
      ],
    })
    try {
      const response = await chat(gateway.address, key, { model: "qoder-text", messages: [{ role: "user", content: "hi" }] })
      expect(response.status).toBe(200)
      expect(response.headers.get("content-type")).toContain("application/json")
      const body = await response.json() as Record<string, unknown>
      expect(body).toMatchObject({
        object: "chat.completion",
        model: "qoder-text",
        choices: [{
          index: 0,
          message: { role: "assistant", content: "answer", reasoning_content: "why" },
          finish_reason: "stop",
        }],
        usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
      })
      await waitFor(() => usageRows(gateway.dir).length === 1)
      expect(usageRows(gateway.dir)[0]).toMatchObject({ provider: "qoder-agent", model: "qoder-text", stream: false, code: "ok", inTok: 3, outTok: 2 })
      expect(upstream.calls[0]?.request.messages[0]).toMatchObject({ role: "user" })
    } finally {
      await gateway.close()
    }
  })

  it("aggregates tool-call deltas into a non-stream completion with finish_reason tool_calls", async () => {
    const { gateway, key } = await setup({
      models: fakeModels({ id: "qoder-tool", name: "Qoder Tool" }),
      response: [
        { kind: "tool", index: 0, id: "call_9", name: "lookup", argumentsDelta: "{\"a\":" },
        { kind: "tool", index: 0, id: "call_9", argumentsDelta: "1}" },
        { kind: "end", reason: "tool-calls" },
      ],
    })
    try {
      const response = await chat(gateway.address, key, { model: "qoder-agent/qoder-tool", messages: [{ role: "user", content: "hi" }] })
      expect(response.status).toBe(200)
      const body = await response.json() as { choices: { message: { content: unknown; tool_calls: unknown[] }; finish_reason: string }[] }
      expect(body.choices[0]?.message.content).toBeNull()
      expect(body.choices[0]?.message.tool_calls).toEqual([{ id: "call_9", type: "function", function: { name: "lookup", arguments: "{\"a\":1}" } }])
      expect(body.choices[0]?.finish_reason).toBe("tool_calls")
    } finally {
      await gateway.close()
    }
  })

  it("maps agent failures to HTTP status and usage codes", async () => {
    const cases: { name: string; script: Parameters<typeof fakeAgent>[0]; status: number; code: string }[] = [
      { name: "AUTH", script: { streamError: Object.assign(new Error("bad upstream credential"), { code: "AUTH", status: 401 }) }, status: 502, code: "upstream_auth_failed" },
      { name: "RATE_LIMIT", script: { streamError: Object.assign(new Error("too many"), { code: "RATE_LIMIT", status: 429 }) }, status: 429, code: "rate_limited" },
      { name: "TIMEOUT", script: { streamError: Object.assign(new Error("timed out"), { code: "TIMEOUT" }) }, status: 504, code: "upstream_unreachable" },
      { name: "TRANSPORT", script: { streamError: Object.assign(new Error("reset"), { code: "TRANSPORT" }) }, status: 502, code: "upstream_unreachable" },
      { name: "HTTP_500", script: { streamError: Object.assign(new Error("server error"), { code: "HTTP_500", status: 500 }) }, status: 502, code: "upstream_error" },
    ]
    for (const item of cases) {
      const { gateway, key } = await setup({
        models: fakeModels({ id: "fail-model", name: "Fail" }),
        ...item.script,
      })
      try {
        for (const stream of [false, true]) {
          const response = await chat(gateway.address, key, { model: "qoder-agent/fail-model", stream, messages: [{ role: "user", content: "hi" }] })
          expect(response.status).toBe(item.status)
          expect(await response.json()).toMatchObject({ error: { code: item.code } })
        }
        await waitFor(() => usageRows(gateway.dir).length === 2)
        expect(usageRows(gateway.dir).map((row) => row.code)).toEqual([item.code, item.code])
      } finally {
        await gateway.close()
      }
    }
  })

  it("returns 503 not_configured when the private credential is missing", async () => {
    const { gateway, key } = await setup({ credential: null })
    try {
      const response = await chat(gateway.address, key, { model: "qoder-agent/fake-large", messages: [{ role: "user", content: "hi" }] })
      expect(response.status).toBe(503)
      expect(await response.json()).toMatchObject({ error: { code: "not_configured" } })
      await waitFor(() => usageRows(gateway.dir).length === 1)
      expect(usageRows(gateway.dir)[0]).toMatchObject({ status: 503, code: "not_configured" })
    } finally {
      await gateway.close()
    }
  })

  it("emits an SSE error frame when the upstream fails after streaming started", async () => {
    const { gateway, key } = await setup({
      models: fakeModels({ id: "mid-model", name: "Mid" }),
      responder: async function* () {
        yield { kind: "text", index: 0, text: "partial" }
        throw Object.assign(new Error("connection reset"), { code: "TRANSPORT" })
      },
    })
    try {
      const response = await chat(gateway.address, key, { model: "qoder-agent/mid-model", stream: true, messages: [{ role: "user", content: "hi" }] })
      expect(response.status).toBe(200)
      const text = await response.text()
      expect(text).toContain("partial")
      expect(text).not.toContain("[DONE]")
      const frames = parseSse(text)
      expect(frames.some((frame) => frame !== "[DONE]" && "error" in frame)).toBe(true)
      await waitFor(() => usageRows(gateway.dir).length === 1)
      expect(usageRows(gateway.dir)[0]).toMatchObject({ stream: true, code: "upstream_unreachable", status: 200 })
    } finally {
      await gateway.close()
    }
  })

  it("allows a key allowlist to restrict private models", async () => {
    const { gateway, key } = await setup({ models: fakeModels({ id: "allowed-model", name: "Allowed" }) })
    try {
      const narrow = await issueKey(gateway.address, { agent: "narrow", allow: ["qoder-agent/other-model"] })
      const narrowKey = narrow.body.key as string
      const denied = await chat(gateway.address, narrowKey, { model: "qoder-agent/allowed-model", messages: [{ role: "user", content: "hi" }] })
      expect(denied.status).toBe(403)
      const allowed = await chat(gateway.address, key, { model: "qoder-agent/allowed-model", messages: [{ role: "user", content: "hi" }] })
      expect(allowed.status).toBe(200)
    } finally {
      await gateway.close()
    }
  })
})
