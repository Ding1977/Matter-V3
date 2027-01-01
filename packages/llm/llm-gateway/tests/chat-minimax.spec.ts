import { describe, expect, it } from "vitest"
import { dayKey, readUsageDay } from "../src/usage.ts"
import { chat, issueKey, jsonResponse, parseSse, sseResponse, startGateway, testConfig, waitFor } from "./helpers.ts"

const MINIMAX_BASE = "https://fake.minimax/anthropic"
const MINIMAX_KEY = "sk-mm-secret"

function usageRows(dir: string) {
  return readUsageDay(dir, dayKey())
}

async function setup(handler: (url: URL, init: RequestInit | undefined) => Response | Promise<Response>, env: Record<string, string | undefined> = { TEST_MINIMAX_KEY: MINIMAX_KEY }) {
  const calls: { url: string; headers: Record<string, string>; body: Record<string, unknown> }[] = []
  const gateway = await startGateway({
    config: testConfig({
      enabled: ["minimax"],
      providers: { minimax: { enabled: true, baseURL: MINIMAX_BASE, apiKeyEnv: ["TEST_MINIMAX_KEY"] } },
    }),
    env,
    fetchImpl: (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input))
      if (url.pathname.endsWith("/v1/models")) {
        return jsonResponse(200, {
          data: [
            { id: "MiniMax-M3", type: "model", display_name: "MiniMax-M3" },
            { id: "MiniMax-M4", type: "model", display_name: "MiniMax-M4" },
          ],
        })
      }
      calls.push({
        url: url.href,
        headers: Object.fromEntries(new Headers(init?.headers).entries()),
        body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
      })
      return await handler(url, init)
    }) as typeof fetch,
  })
  await gateway.gateway.refreshCatalog({ force: true })
  const issued = await issueKey(gateway.address, { agent: "minimax-client", allow: ["*"] })
  return { gateway, calls, key: issued.body.key as string }
}

const event = (type: string, data: unknown): string => `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`

describe("MiniMax Anthropic conversion over HTTP", () => {
  it("converts a non-stream request and response", async () => {
    const { gateway, calls, key } = await setup(() => jsonResponse(200, {
      id: "msg_1",
      type: "message",
      role: "assistant",
      content: [
        { type: "thinking", thinking: "hmm" },
        { type: "text", text: "answer" },
        { type: "tool_use", id: "tu_1", name: "lookup", input: { q: "x" } },
      ],
      stop_reason: "tool_use",
      usage: { input_tokens: 9, output_tokens: 4, cache_read_input_tokens: 2 },
    }))
    try {
      const response = await chat(gateway.address, key, {
        model: "minimax/MiniMax-M4",
        messages: [
          { role: "system", content: "sys" },
          { role: "user", content: [{ type: "text", text: "hi" }, { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } }] },
          { role: "assistant", content: null, tool_calls: [{ id: "tc1", type: "function", function: { name: "lookup", arguments: "{\"q\":\"x\"}" } }] },
          { role: "tool", tool_call_id: "tc1", content: "result" },
        ],
        tools: [{ type: "function", function: { name: "lookup", description: "find", parameters: { type: "object", properties: { q: { type: "string" } } } } }],
        tool_choice: "auto",
        max_tokens: 512,
        temperature: 0.3,
        stop: ["END"],
      })
      expect(response.status).toBe(200)
      const body = await response.json() as Record<string, unknown>
      expect(body).toMatchObject({
        id: "msg_1",
        object: "chat.completion",
        model: "minimax/MiniMax-M4",
        choices: [{
          index: 0,
          message: {
            role: "assistant",
            content: "answer",
            reasoning_content: "hmm",
            tool_calls: [{ id: "tu_1", type: "function", function: { name: "lookup", arguments: "{\"q\":\"x\"}" } }],
          },
          finish_reason: "tool_calls",
        }],
        usage: { prompt_tokens: 11, completion_tokens: 4, total_tokens: 15, prompt_tokens_details: { cached_tokens: 2 } },
      })
      expect(calls).toHaveLength(1)
      expect(calls[0]?.url).toBe(`${MINIMAX_BASE}/v1/messages`)
      expect(calls[0]?.headers["x-api-key"]).toBe(MINIMAX_KEY)
      expect(calls[0]?.headers["anthropic-version"]).toBe("2023-06-01")
      expect(calls[0]?.headers.authorization).toBe(`Bearer ${MINIMAX_KEY}`)
      const sent = calls[0]!.body
      expect(sent.model).toBe("MiniMax-M4")
      expect(sent.max_tokens).toBe(512)
      expect(sent.system).toBe("sys")
      expect(sent.temperature).toBe(0.3)
      expect(sent.stop_sequences).toEqual(["END"])
      expect(sent.tools).toEqual([{ name: "lookup", description: "find", input_schema: { type: "object", properties: { q: { type: "string" } } } }])
      expect(sent.tool_choice).toEqual({ type: "auto" })
      const messages = sent.messages as { role: string; content: Record<string, unknown>[] }[]
      expect(messages.map((message) => message.role)).toEqual(["user", "assistant", "user"])
      expect(messages[0]?.content[1]).toEqual({ type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } })
      expect(messages[1]?.content[0]).toEqual({ type: "tool_use", id: "tc1", name: "lookup", input: { q: "x" } })
      expect(messages[2]?.content[0]).toEqual({ type: "tool_result", tool_use_id: "tc1", content: "result" })
      await waitFor(() => usageRows(gateway.dir).length === 1)
      expect(usageRows(gateway.dir)[0]).toMatchObject({
        agent: "minimax-client",
        provider: "minimax",
        model: "MiniMax-M4",
        stream: false,
        status: 200,
        code: "ok",
        inTok: 11,
        outTok: 4,
        cacheTok: 2,
      })
    } finally {
      await gateway.close()
    }
  })

  it("converts Anthropic SSE events into OpenAI chunks", async () => {
    const sse = [
      event("message_start", { type: "message_start", message: { id: "msg_stream", usage: { input_tokens: 6, cache_read_input_tokens: 1 } } }),
      event("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }),
      event("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "hel" } }),
      event("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "lo" } }),
      event("content_block_stop", { type: "content_block_stop", index: 0 }),
      event("content_block_start", { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "toolu_1", name: "search" } }),
      event("content_block_delta", { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: "{\"a\":" } }),
      event("content_block_delta", { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: "1}" } }),
      event("message_delta", { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 4 } }),
      event("message_stop", { type: "message_stop" }),
    ].join("")
    // Feed through the upstream as split chunks.
    const chunks = sse.match(/.{1,23}/gs) ?? [sse]
    const { gateway, calls, key } = await setup(() => sseResponse(chunks))
    try {
      const response = await chat(gateway.address, key, {
        model: "minimax/MiniMax-M4",
        stream: true,
        messages: [{ role: "user", content: "hi" }],
      })
      expect(response.status).toBe(200)
      expect(response.headers.get("content-type")).toContain("text/event-stream")
      const frames = parseSse(await response.text())
      expect(frames.at(-1)).toBe("[DONE]")
      const outChunks = frames.filter((frame): frame is Record<string, unknown> => frame !== "[DONE]")
      expect(outChunks[0]?.id).toBe("msg_stream")
      const deltas = outChunks.map((chunk) => (chunk.choices as { delta?: Record<string, unknown> }[] | undefined)?.[0]?.delta ?? {})
      expect(deltas.map((delta) => delta.content).filter(Boolean).join("")).toBe("hello")
      const toolDeltas = deltas.flatMap((delta) => (delta.tool_calls as Record<string, unknown>[] | undefined) ?? [])
      expect(toolDeltas[0]).toEqual({ index: 0, id: "toolu_1", type: "function", function: { name: "search", arguments: "" } })
      expect(toolDeltas[1]).toEqual({ index: 0, function: { arguments: "{\"a\":" } })
      expect(toolDeltas[2]).toEqual({ index: 0, function: { arguments: "1}" } })
      expect(outChunks.some((chunk) => (chunk.choices as { finish_reason?: string }[] | undefined)?.[0]?.finish_reason === "tool_calls")).toBe(true)
      const usageChunk = outChunks.find((chunk) => chunk.usage !== undefined)
      expect(usageChunk?.usage).toEqual({ prompt_tokens: 7, completion_tokens: 4, total_tokens: 11, prompt_tokens_details: { cached_tokens: 1 } })
      expect(calls[0]?.body.stream).toBe(true)
      expect(calls[0]?.body.model).toBe("MiniMax-M4")
      await waitFor(() => usageRows(gateway.dir).length === 1)
      expect(usageRows(gateway.dir)[0]).toMatchObject({ provider: "minimax", model: "MiniMax-M4", stream: true, status: 200, code: "ok", inTok: 7, outTok: 4, cacheTok: 1 })
    } finally {
      await gateway.close()
    }
  })

  it("maps reasoning_effort to a thinking budget and returns reasoning_content", async () => {
    const { gateway, calls, key } = await setup(() => jsonResponse(200, {
      id: "msg_think",
      type: "message",
      role: "assistant",
      content: [
        { type: "thinking", thinking: "deliberate" },
        { type: "text", text: "done" },
      ],
      stop_reason: "end_turn",
      usage: { input_tokens: 5, output_tokens: 6 },
    }))
    try {
      const response = await chat(gateway.address, key, {
        model: "minimax/MiniMax-M3",
        messages: [{ role: "user", content: "hi" }],
        reasoning_effort: "high",
        max_tokens: 256,
        temperature: 0.2,
        top_p: 0.9,
      })
      expect(response.status).toBe(200)
      expect(await response.json()).toMatchObject({
        choices: [{ message: { role: "assistant", content: "done", reasoning_content: "deliberate" }, finish_reason: "stop" }],
      })
      const sent = calls[0]!.body
      expect(sent.model).toBe("MiniMax-M3")
      expect(sent.thinking).toEqual({ type: "enabled", budget_tokens: 8_192 })
      expect(sent.max_tokens).toBe(9_216)
      expect(sent).not.toHaveProperty("temperature")
      expect(sent).not.toHaveProperty("top_p")
    } finally {
      await gateway.close()
    }
  })

  it("produces reasoning_content from Anthropic thinking_delta SSE events", async () => {
    const sse = [
      event("message_start", { type: "message_start", message: { id: "msg_reason", usage: { input_tokens: 3 } } }),
      event("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } }),
      event("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "plan " } }),
      event("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "more" } }),
      event("content_block_stop", { type: "content_block_stop", index: 0 }),
      event("content_block_start", { type: "content_block_start", index: 1, content_block: { type: "text", text: "" } }),
      event("content_block_delta", { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "ok" } }),
      event("message_delta", { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 5 } }),
      event("message_stop", { type: "message_stop" }),
    ].join("")
    const { gateway, calls, key } = await setup(() => sseResponse([sse]))
    try {
      const response = await chat(gateway.address, key, {
        model: "minimax/MiniMax-M3",
        stream: true,
        reasoning_effort: "medium",
        messages: [{ role: "user", content: "hi" }],
      })
      expect(response.status).toBe(200)
      const frames = parseSse(await response.text())
      expect(frames.at(-1)).toBe("[DONE]")
      const chunks = frames.filter((frame): frame is Record<string, unknown> => frame !== "[DONE]")
      const deltas = chunks.map((chunk) => (chunk.choices as { delta?: Record<string, unknown> }[] | undefined)?.[0]?.delta ?? {})
      expect(deltas.map((delta) => delta.reasoning_content ?? "").join("")).toBe("plan more")
      expect(deltas.map((delta) => delta.content ?? "").join("")).toBe("ok")
      expect(calls[0]?.body.thinking).toEqual({ type: "enabled", budget_tokens: 4_096 })
      expect(calls[0]?.body.max_tokens).toBe(8_192)
      await waitFor(() => usageRows(gateway.dir).length === 1)
      expect(usageRows(gateway.dir)[0]).toMatchObject({ provider: "minimax", model: "MiniMax-M3", stream: true, status: 200, code: "ok", inTok: 3, outTok: 5 })
    } finally {
      await gateway.close()
    }
  })

  it("maps upstream errors and missing credentials", async () => {
    const unauthorized = await setup(() => jsonResponse(401, { type: "error", error: { type: "authentication_error", message: "bad key" } }))
    try {
      const response = await chat(unauthorized.gateway.address, unauthorized.key, { model: "minimax/MiniMax-M4", messages: [{ role: "user", content: "hi" }] })
      expect(response.status).toBe(502)
      expect(await response.json()).toMatchObject({ error: { code: "upstream_auth_failed", message: "bad key" } })
      await waitFor(() => usageRows(unauthorized.gateway.dir).length === 1)
      expect(usageRows(unauthorized.gateway.dir)[0]).toMatchObject({ status: 502, code: "upstream_auth_failed" })
    } finally {
      await unauthorized.gateway.close()
    }

    const limited = await setup(() => jsonResponse(429, { type: "error", error: { type: "rate_limit_error", message: "slow" } }))
    try {
      const response = await chat(limited.gateway.address, limited.key, { model: "minimax/MiniMax-M4", messages: [{ role: "user", content: "hi" }] })
      expect(response.status).toBe(429)
      expect(await response.json()).toMatchObject({ error: { code: "rate_limited" } })
    } finally {
      await limited.gateway.close()
    }

    const failing = await setup(() => jsonResponse(500, { type: "error", error: { type: "api_error", message: "boom" } }))
    try {
      const response = await chat(failing.gateway.address, failing.key, { model: "minimax/MiniMax-M4", messages: [{ role: "user", content: "hi" }] })
      expect(response.status).toBe(500)
      expect(await response.json()).toMatchObject({ error: { code: "upstream_error" } })
    } finally {
      await failing.gateway.close()
    }

    const noKey = await setup(() => jsonResponse(200, {}), {})
    try {
      const response = await chat(noKey.gateway.address, noKey.key, { model: "minimax/MiniMax-M4", messages: [{ role: "user", content: "hi" }] })
      expect(response.status).toBe(503)
      expect(await response.json()).toMatchObject({ error: { code: "not_configured" } })
      await waitFor(() => usageRows(noKey.gateway.dir).length === 1)
      expect(usageRows(noKey.gateway.dir)[0]).toMatchObject({ status: 503, code: "not_configured" })
    } finally {
      await noKey.gateway.close()
    }
  })
})
