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

interface ResponsesSseFrame {
  readonly event: string
  readonly data: Record<string, unknown>
}

function parseResponsesSse(text: string): ResponsesSseFrame[] {
  const frames: ResponsesSseFrame[] = []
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
      calls.push({ url: url.href, headers: headersOf(init), body: bodyOf(init) })
      return await handler(url, init)
    }) as typeof fetch,
  })
  await gateway.gateway.refreshCatalog({ force: true })
  const issued = await issueKey(gateway.address, { agent: "codex", label: "codex-cli", allow: ["*"] })
  return { gateway, calls, key: issued.body.key as string }
}

function responses(address: { url: string }, headers: Record<string, string>, body: unknown): Promise<Response> {
  return fetch(`${address.url}/v1/responses`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  })
}

describe("Responses API gateway entry for Codex", () => {
  it("translates a non-stream Responses request to OpenAI chat and back", async () => {
    const upstream = {
      id: "chatcmpl-1",
      object: "chat.completion",
      created: 123,
      model: "deepseek-chat",
      choices: [{
        index: 0,
        message: {
          role: "assistant",
          content: "pong",
          reasoning_content: "ignored",
          tool_calls: [{ id: "call_1", type: "function", function: { name: "exec_command", arguments: "{\"cmd\":\"echo hi\"}" } }],
        },
        finish_reason: "tool_calls",
      }],
      usage: {
        prompt_tokens: 12,
        completion_tokens: 5,
        total_tokens: 17,
        prompt_tokens_details: { cached_tokens: 3 },
        completion_tokens_details: { reasoning_tokens: 2 },
      },
    }
    const { gateway, calls, key } = await setup(() => jsonResponse(200, upstream))
    try {
      const response = await responses(gateway.address, { authorization: `Bearer ${key}` }, {
        model: "deepseek/deepseek-chat",
        instructions: "top-level instructions",
        input: [
          {
            type: "message",
            role: "developer",
            content: [{ type: "input_text", text: "developer rules" }],
          },
          {
            type: "message",
            role: "user",
            content: [
              { type: "input_text", text: "run echo hi" },
              { type: "input_image", image_url: "data:image/png;base64,AAAA" },
            ],
          },
          { type: "function_call", id: "fc_1", call_id: "call_1", name: "exec_command", arguments: "{\"cmd\":\"echo hi\"}" },
          { type: "function_call_output", call_id: "call_1", output: "hi\n" },
        ],
        tools: [
          {
            type: "function",
            name: "exec_command",
            description: "Run a command",
            strict: false,
            parameters: { type: "object", properties: { cmd: { type: "string" } } },
          },
          { type: "namespace", name: "multi_agent_v1", description: "agents", tools: [{ type: "function", name: "close_agent" }] },
          { type: "web_search", external_web_access: false },
        ],
        tool_choice: "auto",
        parallel_tool_calls: true,
        reasoning: { effort: "high", summary: "auto" },
        max_output_tokens: 256,
        temperature: 0.2,
        prompt_cache_key: "session-123",
        stream: false,
      })
      expect(response.status).toBe(200)
      const body = await response.json() as Record<string, unknown>
      expect(body).toMatchObject({
        object: "response",
        status: "completed",
        model: "deepseek/deepseek-chat",
        usage: {
          input_tokens: 12,
          output_tokens: 5,
          total_tokens: 17,
          input_tokens_details: { cached_tokens: 3 },
          output_tokens_details: { reasoning_tokens: 2 },
        },
      })
      expect((body.id as string).startsWith("resp_")).toBe(true)
      const output = body.output as Record<string, unknown>[]
      expect(output).toHaveLength(2)
      expect(output[0]).toMatchObject({
        type: "message",
        role: "assistant",
        status: "completed",
        content: [{ type: "output_text", text: "pong" }],
      })
      expect(output[1]).toMatchObject({
        type: "function_call",
        call_id: "call_1",
        name: "exec_command",
        arguments: "{\"cmd\":\"echo hi\"}",
        status: "completed",
      })

      expect(calls).toHaveLength(1)
      expect(calls[0]?.url).toBe(`${DEEPSEEK_BASE}/chat/completions`)
      expect(calls[0]?.headers.authorization).toBe(`Bearer ${DEEPSEEK_KEY}`)
      const sent = calls[0]!.body
      expect(sent).toMatchObject({
        model: "deepseek-chat",
        stream: false,
        tool_choice: "auto",
        parallel_tool_calls: true,
        reasoning_effort: "high",
        max_tokens: 256,
        temperature: 0.2,
        user: "session-123",
        tools: [{
          type: "function",
          function: {
            name: "exec_command",
            description: "Run a command",
            parameters: { type: "object", properties: { cmd: { type: "string" } } },
          },
        }],
        messages: [
          { role: "system", content: "top-level instructions" },
          { role: "system", content: "developer rules" },
          {
            role: "user",
            content: [
              { type: "text", text: "run echo hi" },
              { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } },
            ],
          },
          {
            role: "assistant",
            content: null,
            tool_calls: [{ id: "call_1", type: "function", function: { name: "exec_command", arguments: "{\"cmd\":\"echo hi\"}" } }],
          },
          { role: "tool", tool_call_id: "call_1", content: "hi\n" },
        ],
      })
      expect(sent).not.toHaveProperty("reasoning")
      expect(sent).not.toHaveProperty("max_output_tokens")
      await waitFor(() => usageRows(gateway.dir).length === 1)
      expect(usageRows(gateway.dir)[0]).toMatchObject({
        agent: "codex",
        provider: "deepseek",
        model: "deepseek-chat",
        stream: false,
        status: 200,
        code: "ok",
        inTok: 12,
        outTok: 5,
      })
    } finally {
      await gateway.close()
    }
  })

  it("streams Responses SSE events for text and tool_call increments", async () => {
    const chunks = [
      'data: {"id":"c1","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"role":"assistant","content":"hel"},"finish_reason":null}]}\n\n',
      'data: {"id":"c1","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"content":"lo"},"finish_reason":null}]}\n\n',
      'data: {"id":"c1","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"exec_command","arguments":""}}]},"finish_reason":null}]}\n\n',
      'data: {"id":"c1","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{\\"cmd\\":"}}]},"finish_reason":null}]}\n\n',
      'data: {"id":"c1","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"echo hi\\"}"}}]},"finish_reason":null}]}\n\n',
      'data: {"id":"c1","object":"chat.completion.chunk","choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":6,"completion_tokens":4}}\n\n',
      "data: [DONE]\n\n",
    ]
    const sse = chunks.join("")
    const split = [sse.slice(0, 37), sse.slice(37, 220), sse.slice(220, 430), sse.slice(430)]
    const { gateway, calls, key } = await setup(() => sseResponse(split))
    try {
      const response = await responses(gateway.address, { "x-api-key": key }, {
        model: "deepseek/deepseek-chat",
        stream: true,
        input: [{ type: "message", role: "user", content: [{ type: "input_text", text: "hi" }] }],
        tools: [{ type: "function", name: "exec_command", parameters: { type: "object", properties: {} } }],
      })
      expect(response.status).toBe(200)
      expect(response.headers.get("content-type")).toContain("text/event-stream")
      const frames = parseResponsesSse(await response.text())
      const events = frames.map((frame) => frame.event)
      expect(events[0]).toBe("response.created")
      expect(events.at(-1)).toBe("response.completed")
      expect(events).not.toContain("response.failed")
      expect(events).toContain("response.output_text.delta")
      expect(events).toContain("response.function_call_arguments.delta")
      expect(events).toContain("response.output_item.done")

      const textDeltas = frames
        .filter((frame) => frame.event === "response.output_text.delta")
        .map((frame) => frame.data.delta)
      expect(textDeltas).toEqual(["hel", "lo"])
      const added = frames.filter((frame) => frame.event === "response.output_item.added")
      expect(added.map((frame) => (frame.data.item as Record<string, unknown>).type)).toEqual(["message", "function_call"])
      expect(added[1]?.data.item).toMatchObject({ type: "function_call", call_id: "call_1", name: "exec_command" })
      const argDeltas = frames
        .filter((frame) => frame.event === "response.function_call_arguments.delta")
        .map((frame) => frame.data.delta)
      expect(argDeltas).toEqual(["{\"cmd\":", "\"echo hi\"}"])
      const completed = frames.at(-1)!.data.response as Record<string, unknown>
      expect(completed).toMatchObject({
        object: "response",
        status: "completed",
        model: "deepseek/deepseek-chat",
        usage: { input_tokens: 6, output_tokens: 4, total_tokens: 10 },
      })
      const output = completed.output as Record<string, unknown>[]
      expect(output).toHaveLength(2)
      expect(output[0]).toMatchObject({ type: "message", content: [{ type: "output_text", text: "hello" }] })
      expect(output[1]).toMatchObject({
        type: "function_call",
        call_id: "call_1",
        name: "exec_command",
        arguments: "{\"cmd\":\"echo hi\"}",
      })
      expect(calls[0]?.body).toMatchObject({ model: "deepseek-chat", stream: true })
      await waitFor(() => usageRows(gateway.dir).length === 1)
      expect(usageRows(gateway.dir)[0]).toMatchObject({
        agent: "codex",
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

  it("maps legacy gpt model aliases and enforces Anthropic-style auth headers", async () => {
    const { gateway, key } = await setup(
      () => jsonResponse(200, {
        id: "chatcmpl-3",
        object: "chat.completion",
        choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 2, completion_tokens: 1 },
      }),
      { TEST_DEEPSEEK_KEY: DEEPSEEK_KEY, MATTER_GATEWAY_DEFAULT_MODEL: "deepseek/deepseek-chat" },
    )
    try {
      const body = {
        model: "gpt-6-astra",
        input: "hi",
        max_output_tokens: 32,
      }
      const missing = await responses(gateway.address, {}, body)
      expect(missing.status).toBe(401)
      expect(await missing.json()).toMatchObject({ error: { code: "missing_key" } })

      const invalid = await responses(gateway.address, { authorization: "Bearer vk-invalid" }, body)
      expect(invalid.status).toBe(401)
      expect(await invalid.json()).toMatchObject({ error: { code: "invalid_key" } })

      const viaBearer = await responses(gateway.address, { authorization: `Bearer ${key}` }, body)
      expect(viaBearer.status).toBe(200)
      expect(await viaBearer.json()).toMatchObject({
        status: "completed",
        model: "gpt-6-astra",
        output: [{ type: "message", content: [{ type: "output_text", text: "ok" }] }],
      })

      const viaXApiKey = await responses(gateway.address, { "x-api-key": key }, body)
      expect(viaXApiKey.status).toBe(200)
      expect(await viaXApiKey.json()).toMatchObject({ status: "completed", output: [{ type: "message" }] })
    } finally {
      await gateway.close()
    }
  })
})
