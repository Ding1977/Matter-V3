import { describe, expect, it } from "vitest"
import { dayKey, readUsageDay } from "../src/usage.ts"
import { issueKey, jsonResponse, sseResponse, startGateway, testConfig, waitFor } from "./helpers.ts"

const DEEPSEEK_BASE = "https://fake.deepseek/v1"
const DEEPSEEK_KEY = "sk-test-deepseek-secret"

function usageRows(dir: string) {
  return readUsageDay(dir, dayKey())
}

function headersOf(init: RequestInit | undefined): Record<string, string> {
  return Object.fromEntries(new Headers(init?.headers).entries())
}

function bodyOf(init: RequestInit | undefined): Record<string, unknown> {
  return JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>
}

interface AnthropicSseFrame {
  readonly event: string
  readonly data: Record<string, unknown>
}

function parseAnthropicSse(text: string): AnthropicSseFrame[] {
  const frames: AnthropicSseFrame[] = []
  for (const block of text.split("\n\n")) {
    const lines = block.split("\n")
    const eventLine = lines.find((line) => line.startsWith("event:"))
    const dataLine = lines.find((line) => line.startsWith("data:"))
    if (eventLine === undefined || dataLine === undefined) continue
    frames.push({
      event: eventLine.slice(6).trim(),
      data: JSON.parse(dataLine.slice(5).trim()) as Record<string, unknown>,
    })
  }
  return frames
}

async function setup(
  handler: (url: URL, init: RequestInit | undefined) => Response | Promise<Response>,
  env: Record<string, string | undefined> = { TEST_DEEPSEEK_KEY: DEEPSEEK_KEY },
) {
  const calls: { url: string; headers: Record<string, string>; body: Record<string, unknown> }[] = []
  const gateway = await startGateway({
    config: testConfig({
      enabled: ["deepseek"],
      providers: {
        deepseek: {
          baseURL: DEEPSEEK_BASE,
          apiKeyEnv: ["TEST_DEEPSEEK_KEY"],
          models: [{ id: "deepseek-chat", name: "DeepSeek Chat" }],
        },
      },
    }),
    env,
    fetchImpl: (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input))
      if (url.pathname.endsWith("/v1/models")) return jsonResponse(200, { data: [] })
      calls.push({
        url: url.href,
        headers: headersOf(init),
        body: bodyOf(init),
      })
      return await handler(url, init)
    }) as typeof fetch,
  })
  await gateway.gateway.refreshCatalog({ force: true })
  const issued = await issueKey(gateway.address, { agent: "claude-test", label: "claude-code", allow: ["*"] })
  return { gateway, calls, key: issued.body.key as string }
}

function messages(address: { url: string }, headers: Record<string, string>, body: unknown): Promise<Response> {
  return fetch(`${address.url}/v1/messages`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  })
}

describe("Anthropic Messages gateway entry", () => {
  it("translates a non-stream request to OpenAI chat and back", async () => {
    const upstream = {
      id: "chatcmpl-1",
      object: "chat.completion",
      created: 123,
      model: "deepseek-chat",
      choices: [{
        index: 0,
        message: {
          role: "assistant",
          content: "answer",
          reasoning_content: "ignored",
          tool_calls: [{ id: "call_1", type: "function", function: { name: "lookup", arguments: "{\"q\":\"x\"}" } }],
        },
        finish_reason: "tool_calls",
      }],
      usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 },
    }
    const { gateway, calls, key } = await setup(() => jsonResponse(200, upstream))
    try {
      const response = await messages(gateway.address, { authorization: `Bearer ${key}` }, {
        model: "deepseek/deepseek-chat",
        max_tokens: 512,
        system: [{ type: "text", text: "sys", cache_control: { type: "ephemeral" } }],
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: "hi", cache_control: { type: "ephemeral" } },
              { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } },
            ],
          },
          {
            role: "assistant",
            content: [
              { type: "text", text: "looking" },
              { type: "tool_use", id: "toolu_1", name: "lookup", input: { q: "y" } },
            ],
          },
          { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "result text" }] },
        ],
        tools: [{
          name: "lookup",
          description: "find",
          input_schema: { type: "object", properties: { q: { type: "string" } } },
          cache_control: { type: "ephemeral" },
        }],
        tool_choice: { type: "auto" },
        temperature: 0.3,
        top_p: 0.9,
        stop_sequences: ["END"],
        metadata: { user_id: "u1" },
        thinking: { type: "enabled", budget_tokens: 1024 },
      })
      expect(response.status).toBe(200)
      const body = await response.json() as Record<string, unknown>
      expect(body).toMatchObject({
        type: "message",
        role: "assistant",
        model: "deepseek/deepseek-chat",
        content: [
          { type: "text", text: "answer" },
          { type: "tool_use", id: "call_1", name: "lookup", input: { q: "x" } },
        ],
        stop_reason: "tool_use",
        stop_sequence: null,
        usage: { input_tokens: 11, output_tokens: 7 },
      })
      expect(typeof body.id).toBe("string")
      expect((body.id as string).startsWith("msg_")).toBe(true)

      expect(calls).toHaveLength(1)
      expect(calls[0]?.url).toBe(`${DEEPSEEK_BASE}/chat/completions`)
      expect(calls[0]?.headers.authorization).toBe(`Bearer ${DEEPSEEK_KEY}`)
      const sent = calls[0]!.body
      expect(sent).toMatchObject({
        model: "deepseek-chat",
        stream: false,
        max_tokens: 512,
        temperature: 0.3,
        top_p: 0.9,
        tool_choice: "auto",
        stop: ["END"],
        user: "u1",
        tools: [{
          type: "function",
          function: {
            name: "lookup",
            description: "find",
            parameters: { type: "object", properties: { q: { type: "string" } } },
          },
        }],
        messages: [
          { role: "system", content: "sys" },
          {
            role: "user",
            content: [
              { type: "text", text: "hi" },
              { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } },
            ],
          },
          {
            role: "assistant",
            content: "looking",
            tool_calls: [{ id: "toolu_1", type: "function", function: { name: "lookup", arguments: "{\"q\":\"y\"}" } }],
          },
          { role: "tool", tool_call_id: "toolu_1", content: "result text" },
        ],
      })
      expect(sent).not.toHaveProperty("thinking")
      expect(JSON.stringify(sent)).not.toContain("cache_control")

      await waitFor(() => usageRows(gateway.dir).length === 1)
      expect(usageRows(gateway.dir)[0]).toMatchObject({
        agent: "claude-test",
        provider: "deepseek",
        model: "deepseek-chat",
        stream: false,
        status: 200,
        code: "ok",
        inTok: 11,
        outTok: 7,
      })
    } finally {
      await gateway.close()
    }
  })

  it("maps claude-* model aliases to the configured default gateway model", async () => {
    const { gateway, key } = await setup(
      () => jsonResponse(200, {
        id: "chatcmpl-2",
        object: "chat.completion",
        choices: [{ index: 0, message: { role: "assistant", content: "pong" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 5, completion_tokens: 2 },
      }),
      { TEST_DEEPSEEK_KEY: DEEPSEEK_KEY, MATTER_GATEWAY_DEFAULT_MODEL: "deepseek/deepseek-chat" },
    )
    try {
      const response = await messages(gateway.address, { "x-api-key": key }, {
        model: "claude-sonnet-4-5-20250929",
        max_tokens: 64,
        messages: [{ role: "user", content: "ping" }],
      })
      expect(response.status).toBe(200)
      expect(await response.json()).toMatchObject({
        type: "message",
        model: "deepseek/deepseek-chat",
        content: [{ type: "text", text: "pong" }],
        stop_reason: "end_turn",
        usage: { input_tokens: 5, output_tokens: 2 },
      })
    } finally {
      await gateway.close()
    }
  })

  it("streams Anthropic SSE events and translates tool_call increments", async () => {
    const chunks = [
      'data: {"id":"c1","object":"chat.completion.chunk","created":1,"model":"deepseek-chat","choices":[{"index":0,"delta":{"role":"assistant","content":"hel"},"finish_reason":null}]}\n\n',
      'data: {"id":"c1","object":"chat.completion.chunk","created":1,"model":"deepseek-chat","choices":[{"index":0,"delta":{"content":"lo"},"finish_reason":null}]}\n\n',
      'data: {"id":"c1","object":"chat.completion.chunk","created":1,"model":"deepseek-chat","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"lookup","arguments":""}}]},"finish_reason":null}]}\n\n',
      'data: {"id":"c1","object":"chat.completion.chunk","created":1,"model":"deepseek-chat","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{\\"a\\":"}}]},"finish_reason":null}]}\n\n',
      'data: {"id":"c1","object":"chat.completion.chunk","created":1,"model":"deepseek-chat","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"1}"}}]},"finish_reason":null}]}\n\n',
      'data: {"id":"c1","object":"chat.completion.chunk","created":1,"model":"deepseek-chat","choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":6,"completion_tokens":4}}\n\n',
      "data: [DONE]\n\n",
    ]
    const sse = chunks.join("")
    // Split the raw bytes mid-frame to exercise buffering.
    const split = [
      sse.slice(0, 37),
      sse.slice(37, 190),
      sse.slice(190, 411),
      sse.slice(411),
    ]
    const { gateway, calls, key } = await setup(() => sseResponse(split))
    try {
      const response = await messages(gateway.address, { authorization: `Bearer ${key}` }, {
        model: "deepseek/deepseek-chat",
        stream: true,
        max_tokens: 128,
        messages: [{ role: "user", content: "hi" }],
      })
      expect(response.status).toBe(200)
      expect(response.headers.get("content-type")).toContain("text/event-stream")
      const frames = parseAnthropicSse(await response.text())
      const events = frames.map((frame) => frame.event)
      expect(events[0]).toBe("message_start")
      expect(events.at(-1)).toBe("message_stop")
      expect(events).toContain("content_block_start")
      expect(events).toContain("content_block_delta")
      expect(events).toContain("content_block_stop")
      expect(events).toContain("message_delta")
      expect(events).not.toContain("error")
      expect(frames[0]?.data).toMatchObject({
        type: "message_start",
        message: {
          type: "message",
          role: "assistant",
          model: "deepseek/deepseek-chat",
          content: [],
          usage: { input_tokens: 0, output_tokens: 0 },
        },
      })
      const starts = frames.filter((frame) => frame.event === "content_block_start")
      expect(starts.map((frame) => frame.data.content_block)).toEqual([
        { type: "text", text: "" },
        { type: "tool_use", id: "call_1", name: "lookup", input: {} },
      ])
      expect(starts.map((frame) => frame.data.index)).toEqual([0, 1])
      const deltas = frames.filter((frame) => frame.event === "content_block_delta")
      expect(deltas.map((frame) => frame.data.delta)).toEqual([
        { type: "text_delta", text: "hel" },
        { type: "text_delta", text: "lo" },
        { type: "input_json_delta", partial_json: "{\"a\":" },
        { type: "input_json_delta", partial_json: "1}" },
      ])
      expect(frames.filter((frame) => frame.event === "content_block_stop").map((frame) => frame.data.index)).toEqual([0, 1])
      const messageDelta = frames.find((frame) => frame.event === "message_delta")
      expect(messageDelta?.data).toMatchObject({
        delta: { stop_reason: "tool_use", stop_sequence: null },
        usage: { input_tokens: 6, output_tokens: 4 },
      })
      expect(calls[0]?.body).toMatchObject({ model: "deepseek-chat", stream: true })
      expect(calls[0]?.body).not.toHaveProperty("stream_options")
      await waitFor(() => usageRows(gateway.dir).length === 1)
      expect(usageRows(gateway.dir)[0]).toMatchObject({
        agent: "claude-test",
        provider: "deepseek",
        model: "deepseek-chat",
        stream: true,
        status: 200,
        code: "ok",
        inTok: 6,
        outTok: 4,
      })
    } finally {
      await gateway.close()
    }
  })

  it("accepts x-api-key and Bearer auth, and returns Anthropic 401 on bad keys", async () => {
    const { gateway, calls, key } = await setup(() => jsonResponse(200, {
      id: "chatcmpl-3",
      object: "chat.completion",
      choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 1, completion_tokens: 1 },
    }))
    try {
      const body = { model: "deepseek/deepseek-chat", max_tokens: 32, messages: [{ role: "user", content: "hi" }] }
      const missing = await messages(gateway.address, {}, body)
      expect(missing.status).toBe(401)
      expect(await missing.json()).toMatchObject({ type: "error", error: { type: "authentication_error" } })

      const invalid = await messages(gateway.address, { "x-api-key": "vk-invalid" }, body)
      expect(invalid.status).toBe(401)
      expect(await invalid.json()).toMatchObject({ type: "error", error: { type: "authentication_error" } })

      const viaXApiKey = await messages(gateway.address, { "x-api-key": key }, body)
      expect(viaXApiKey.status).toBe(200)
      expect(await viaXApiKey.json()).toMatchObject({ type: "message", role: "assistant", content: [{ type: "text", text: "ok" }] })

      const viaBearer = await messages(gateway.address, { authorization: `Bearer ${key}` }, body)
      expect(viaBearer.status).toBe(200)
      expect(await viaBearer.json()).toMatchObject({ type: "message", role: "assistant", content: [{ type: "text", text: "ok" }] })

      expect(calls).toHaveLength(2)
      for (const call of calls) expect(call.headers.authorization).toBe(`Bearer ${DEEPSEEK_KEY}`)
      await waitFor(() => usageRows(gateway.dir).length === 4)
      const rows = usageRows(gateway.dir)
      expect(rows.filter((row) => row.code === "invalid_key")).toHaveLength(2)
      expect(rows.filter((row) => row.status === 200 && row.agent === "claude-test")).toHaveLength(2)
    } finally {
      await gateway.close()
    }
  })

  it("counts tokens with an Anthropic-shaped response and enforces auth", async () => {
    const { gateway, calls, key } = await setup(() => jsonResponse(500, {}))
    try {
      const payload = {
        model: "deepseek/deepseek-chat",
        system: "You are a coding agent.",
        messages: [{ role: "user", content: [{ type: "text", text: "hello world" }] }],
        tools: [{ name: "lookup", description: "find", input_schema: { type: "object", properties: {} } }],
      }
      const response = await fetch(`${gateway.address.url}/v1/messages/count_tokens`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": key },
        body: JSON.stringify(payload),
      })
      expect(response.status).toBe(200)
      const body = await response.json() as { input_tokens: number }
      expect(typeof body.input_tokens).toBe("number")
      expect(body.input_tokens).toBeGreaterThan(0)

      const bearerResponse = await fetch(`${gateway.address.url}/v1/messages/count_tokens`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
        body: JSON.stringify(payload),
      })
      expect(bearerResponse.status).toBe(200)
      expect(await bearerResponse.json()).toEqual(body)

      const unauthorized = await fetch(`${gateway.address.url}/v1/messages/count_tokens`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      })
      expect(unauthorized.status).toBe(401)
      expect(await unauthorized.json()).toMatchObject({ type: "error", error: { type: "authentication_error" } })
      expect(calls).toHaveLength(0)
    } finally {
      await gateway.close()
    }
  })
})
