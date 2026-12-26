import { describe, expect, it } from "vitest"
import { testConfig, authHeaders, issueKey, jsonResponse, sseResponse, startGateway } from "./helpers.ts"
import type { GatewayConfig } from "../src/config.ts"
import {
  COMMANDCODE_SESSION_SOURCE_HEADERS,
  applyCommandCodeSessionHeader,
  forwardCommandCodeSessionHeaders,
  resolveCommandCodeSessionId,
} from "../src/commandcode-session.ts"

const CC_BASE = "https://fake.commandcode/provider/v1"
const OC_BASE = "https://fake.opencode/v1"
const DS_BASE = "https://fake.deepseek/v1"
const CC_KEY = "sk-test-commandcode-secret"
const OC_KEY = "sk-test-opencode-secret"
const DS_KEY = "sk-test-deepseek-secret"
const CC_MODEL = "commandcode/cc-chat"

const PRINTABLE_SESSION_ID = /^[\x20-\x7E]{1,256}$/
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const CHAT_SSE = [
  'data: {"id":"c1","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"role":"assistant","content":"hi"},"finish_reason":null}]}\n\n',
  'data: {"id":"c1","object":"chat.completion.chunk","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":5,"completion_tokens":2}}\n\n',
  "data: [DONE]\n\n",
].join("")
const CHAT_COMPLETION = {
  id: "c1",
  object: "chat.completion",
  created: 1,
  model: "cc-chat",
  choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
  usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
}

interface CapturedCall {
  readonly url: string
  readonly headers: Record<string, string>
  readonly body: Record<string, unknown>
}

function headersOf(init: RequestInit | undefined): Record<string, string> {
  return Object.fromEntries(new Headers(init?.headers).entries())
}

function bodyOf(init: RequestInit | undefined): Record<string, unknown> {
  return JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>
}

function expectValidSessionId(value: string | null | undefined): void {
  expect(typeof value).toBe("string")
  expect(PRINTABLE_SESSION_ID.test(value ?? "")).toBe(true)
  expect((value ?? "").toLowerCase()).not.toBe("null")
  expect((value ?? "").toLowerCase()).not.toBe("undefined")
}

function fakeUpstream(calls: CapturedCall[]): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input))
    if (url.pathname.endsWith("/models")) {
      if (url.hostname === "fake.opencode") {
        return jsonResponse(200, { data: [{ id: "oc-chat", type: "chat", name: "OC Chat" }] })
      }
      return jsonResponse(200, {
        data: [{ id: "cc-chat", name: "CC Chat", supported_endpoints: ["/chat/completions"] }],
      })
    }
    const body = bodyOf(init)
    calls.push({ url: url.href, headers: headersOf(init), body })
    if (body.stream === true) return sseResponse([CHAT_SSE])
    return jsonResponse(200, CHAT_COMPLETION)
  }) as typeof fetch
}

function commandCodeConfig(headers?: Record<string, string>): GatewayConfig {
  return testConfig({
    enabled: ["commandcode"],
    providers: {
      commandcode: {
        baseURL: CC_BASE,
        apiKeyEnv: ["TEST_COMMANDCODE_KEY"],
        ...(headers === undefined ? {} : { headers }),
      },
    },
  })
}

function deepseekConfig(): GatewayConfig {
  return testConfig({
    enabled: ["deepseek"],
    providers: {
      deepseek: {
        baseURL: DS_BASE,
        apiKeyEnv: ["TEST_DEEPSEEK_KEY"],
        models: [{ id: "ds-chat", name: "DS Chat" }],
      },
    },
  })
}

function opencodeConfig(): GatewayConfig {
  return testConfig({
    enabled: ["opencode-go"],
    providers: {
      "opencode-go": {
        baseURL: OC_BASE,
        apiKeyEnv: ["TEST_OPENCODE_KEY"],
      },
    },
  })
}

async function setupGateway(
  config: GatewayConfig,
  env: Record<string, string> = { TEST_COMMANDCODE_KEY: CC_KEY },
): Promise<{ gateway: Awaited<ReturnType<typeof startGateway>>; calls: CapturedCall[]; key: string }> {
  const calls: CapturedCall[] = []
  const gateway = await startGateway({ config, env, fetchImpl: fakeUpstream(calls) })
  await gateway.gateway.refreshCatalog({ force: true })
  const issued = await issueKey(gateway.address, { agent: "session-test", label: "tests", allow: ["*"] })
  if (issued.status !== 200 || typeof issued.body.key !== "string") {
    throw new Error(`key issue failed: ${JSON.stringify(issued)}`)
  }
  return { gateway, calls, key: issued.body.key }
}

function post(
  url: string,
  key: string,
  path: string,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<Response> {
  return fetch(`${url}${path}`, {
    method: "POST",
    headers: { ...authHeaders(key), ...headers },
    body: JSON.stringify(body),
  })
}

function chatBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { model: CC_MODEL, messages: [{ role: "user", content: "hi" }], ...overrides }
}

describe("Command Code session-id resolution", () => {
  it("takes the first valid source header in priority order, trims it, and is case-insensitive", () => {
    for (const index of COMMANDCODE_SESSION_SOURCE_HEADERS.keys()) {
      const headers: Record<string, string> = {}
      for (const [offset, later] of COMMANDCODE_SESSION_SOURCE_HEADERS.slice(index).entries()) {
        headers[later] = `value-${String(index)}-${String(offset)}`
      }
      expect(resolveCommandCodeSessionId(headers)).toBe(`value-${String(index)}-0`)
    }
    expect(resolveCommandCodeSessionId({ "x-session-id": "  padded  " })).toBe("padded")
    expect(resolveCommandCodeSessionId({ "X-Claude-Code-Session-Id": "Mixed-Case" })).toBe("Mixed-Case")
    expect(resolveCommandCodeSessionId({ "session_id": ["first", "second"] })).toBe("first")
  })

  it("skips absent, reserved, and invalid candidates; uses body user, deterministic normalization, then UUID", () => {
    expect(resolveCommandCodeSessionId({ "commandcode-session-id": "null" })).toMatch(UUID_PATTERN)
    expect(resolveCommandCodeSessionId({ "commandcode-session-id": " Undefined " })).toMatch(UUID_PATTERN)
    expect(resolveCommandCodeSessionId({ "commandcode-session-id": "   " })).toMatch(UUID_PATTERN)
    expect(resolveCommandCodeSessionId({}, { user: "body-session" })).toBe("body-session")
    expect(resolveCommandCodeSessionId({ "x-session-id": "header-session" }, { user: "body-session" })).toBe("header-session")
    expect(resolveCommandCodeSessionId({ "x-session-id": "null" }, { user: "body-session" })).toBe("body-session")
    expect(resolveCommandCodeSessionId({ "commandcode-session-id": "x".repeat(300) }, { user: "body-session" })).toBe("body-session")

    const overlong = resolveCommandCodeSessionId({ "commandcode-session-id": "x".repeat(300) })
    expectValidSessionId(overlong)
    expect(overlong).toBe(resolveCommandCodeSessionId({ "commandcode-session-id": "x".repeat(300) }))

    const nonAscii = resolveCommandCodeSessionId({ "commandcode-session-id": "café-会话" })
    expectValidSessionId(nonAscii)
    expect(nonAscii).not.toContain("é")
    expect(nonAscii).toBe(resolveCommandCodeSessionId({ "commandcode-session-id": "café-会话" }))

    const first = resolveCommandCodeSessionId({})
    const second = resolveCommandCodeSessionId({})
    expect(first).toMatch(UUID_PATTERN)
    expect(second).toMatch(UUID_PATTERN)
    expect(first).not.toBe(second)
  })

  it("keeps configured headers, adds only for commandcode, and forwards loopback session headers safely", () => {
    const configured: Record<string, string> = { "CommandCode-Session-Id": "operator" }
    applyCommandCodeSessionHeader("commandcode", configured, { "commandcode-session-id": "client" })
    expect(configured).toEqual({ "CommandCode-Session-Id": "operator" })

    const configuredLower: Record<string, string> = { "commandcode-session-id": "operator-lower" }
    applyCommandCodeSessionHeader("commandcode", configuredLower, { "commandcode-session-id": "client" })
    expect(configuredLower).toEqual({ "commandcode-session-id": "operator-lower" })

    const other: Record<string, string> = { "content-type": "application/json" }
    applyCommandCodeSessionHeader("deepseek", other, { "commandcode-session-id": "client" })
    expect(other).toEqual({ "content-type": "application/json" })

    const applied: Record<string, string> = { "content-type": "application/json" }
    applyCommandCodeSessionHeader("commandcode", applied, { "x-claude-code-session-id": "c1" })
    expect(applied["CommandCode-Session-Id"]).toBe("c1")

    const loopback: Record<string, string> = { "content-type": "application/json" }
    forwardCommandCodeSessionHeaders({
      "commandcode-session-id": "cc-1",
      "x-claude-code-session-id": "claude-1",
      "x-session-id": "x-1",
      "x-opencode-session": "oc-1",
    }, loopback)
    expect(loopback).toMatchObject({
      "commandcode-session-id": "cc-1",
      "x-claude-code-session-id": "claude-1",
      "x-session-id": "x-1",
      "x-opencode-session": "oc-1",
    })

    const filtered: Record<string, string> = {}
    forwardCommandCodeSessionHeaders({ "commandcode-session-id": "café", "session-id": "ok" }, filtered)
    expect(filtered).toEqual({ "session-id": "ok" })
  })
})

describe("commandcode OpenAI chat entry", () => {
  it("injects every supported source header, honors priority, and covers non-stream and stream", async () => {
    const { gateway, calls, key } = await setupGateway(commandCodeConfig())
    try {
      for (const name of COMMANDCODE_SESSION_SOURCE_HEADERS) {
        const value = `chat-${name}`
        const response = await post(gateway.address.url, key, "/v1/chat/completions", chatBody(), { [name]: value })
        expect(response.status).toBe(200)
        const upstream = calls.at(-1)!
        expect(upstream.url).toBe(`${CC_BASE}/chat/completions`)
        expect(upstream.headers.authorization).toBe(`Bearer ${CC_KEY}`)
        expect(upstream.headers["commandcode-session-id"]).toBe(value)
        expect(upstream.headers["x-opencode-session"]).toBeUndefined()
      }
      expect(calls).toHaveLength(COMMANDCODE_SESSION_SOURCE_HEADERS.length)

      const allHeaders = Object.fromEntries(
        COMMANDCODE_SESSION_SOURCE_HEADERS.map((name, index) => [name, `chat-priority-${String(index)}`]),
      )
      expect((await post(gateway.address.url, key, "/v1/chat/completions", chatBody(), allHeaders)).status).toBe(200)
      expect(calls.at(-1)!.headers["commandcode-session-id"]).toBe("chat-priority-0")

      const streamResponse = await post(
        gateway.address.url,
        key,
        "/v1/chat/completions",
        chatBody({ stream: true }),
        { "x-claude-code-session-id": "chat-stream-session" },
      )
      expect(streamResponse.status).toBe(200)
      expect(streamResponse.headers.get("content-type")).toContain("text/event-stream")
      expect(await streamResponse.text()).toBe(CHAT_SSE)
      expect(calls.at(-1)!.headers["commandcode-session-id"]).toBe("chat-stream-session")
    } finally {
      await gateway.close()
    }
  })

  it("normalizes invalid values, falls back to body user or UUID, and keeps configured headers first", async () => {
    const { gateway, calls, key } = await setupGateway(commandCodeConfig())
    try {
      const bodyHint = await post(
        gateway.address.url,
        key,
        "/v1/chat/completions",
        chatBody({ user: "chat-body-session" }),
        {},
      )
      expect(bodyHint.status).toBe(200)
      expect(calls.at(-1)!.headers["commandcode-session-id"]).toBe("chat-body-session")

      for (const bad of ["null", "undefined", "   "]) {
        const response = await post(gateway.address.url, key, "/v1/chat/completions", chatBody(), { "commandcode-session-id": bad })
        expect(response.status).toBe(200)
        const session = calls.at(-1)!.headers["commandcode-session-id"]
        expectValidSessionId(session)
        expect(session).toMatch(UUID_PATTERN)
      }

      const nonAscii = await post(
        gateway.address.url,
        key,
        "/v1/chat/completions",
        chatBody(),
        { "commandcode-session-id": "café-session" },
      )
      expect(nonAscii.status).toBe(200)
      const normalizedNonAscii = calls.at(-1)!.headers["commandcode-session-id"]
      expectValidSessionId(normalizedNonAscii)
      expect(normalizedNonAscii).not.toContain("é")

      const overlong = await post(
        gateway.address.url,
        key,
        "/v1/chat/completions",
        chatBody(),
        { "commandcode-session-id": "x".repeat(300) },
      )
      expect(overlong.status).toBe(200)
      expectValidSessionId(calls.at(-1)!.headers["commandcode-session-id"])
    } finally {
      await gateway.close()
    }

    const configured = await setupGateway(commandCodeConfig({
      "commandcode-session-id": "operator-session",
      "x-extra": "1",
    }))
    try {
      const response = await post(
        configured.gateway.address.url,
        configured.key,
        "/v1/chat/completions",
        chatBody(),
        { "commandcode-session-id": "client-session", "x-session-id": "client-fallback" },
      )
      expect(response.status).toBe(200)
      expect(configured.calls.at(-1)!.headers["commandcode-session-id"]).toBe("operator-session")
      expect(configured.calls.at(-1)!.headers["x-extra"]).toBe("1")
    } finally {
      await configured.gateway.close()
    }
  })

  it("never adds CommandCode-Session-Id to another provider", async () => {
    const { gateway, calls, key } = await setupGateway(deepseekConfig(), { TEST_DEEPSEEK_KEY: DS_KEY })
    try {
      const response = await post(
        gateway.address.url,
        key,
        "/v1/chat/completions",
        { model: "deepseek/ds-chat", messages: [{ role: "user", content: "hi" }] },
        { "commandcode-session-id": "should-not-pass", "x-session-id": "also-not-passed" },
      )
      expect(response.status).toBe(200)
      expect(calls.at(-1)!.headers["commandcode-session-id"]).toBeUndefined()
      expect(calls.at(-1)!.headers.authorization).toBe(`Bearer ${DS_KEY}`)
    } finally {
      await gateway.close()
    }
  })
})

describe("commandcode Anthropic Messages entry", () => {
  it("injects for non-stream, stream, metadata user hint, priority, and invalid fallback", async () => {
    const { gateway, calls, key } = await setupGateway(commandCodeConfig())
    try {
      const body = {
        model: CC_MODEL,
        max_tokens: 64,
        messages: [{ role: "user", content: "hi" }],
      }
      const nonStream = await post(gateway.address.url, key, "/v1/messages", body, { "x-session-id": "messages-session" })
      expect(nonStream.status).toBe(200)
      expect(await nonStream.json()).toMatchObject({ type: "message", role: "assistant" })
      expect(calls.at(-1)!.url).toBe(`${CC_BASE}/chat/completions`)
      expect(calls.at(-1)!.headers.authorization).toBe(`Bearer ${CC_KEY}`)
      expect(calls.at(-1)!.headers["commandcode-session-id"]).toBe("messages-session")
      expect(calls.at(-1)!.headers["x-opencode-session"]).toBeUndefined()

      const stream = await post(
        gateway.address.url,
        key,
        "/v1/messages",
        { ...body, stream: true },
        { "x-claude-code-session-id": "messages-stream-session" },
      )
      expect(stream.status).toBe(200)
      expect(stream.headers.get("content-type")).toContain("text/event-stream")
      expect(await stream.text()).toContain("message_stop")
      expect(calls.at(-1)!.headers["commandcode-session-id"]).toBe("messages-stream-session")

      const metadata = await post(
        gateway.address.url,
        key,
        "/v1/messages",
        { ...body, metadata: { user_id: "anthropic-metadata-session" } },
        {},
      )
      expect(metadata.status).toBe(200)
      expect(calls.at(-1)!.headers["commandcode-session-id"]).toBe("anthropic-metadata-session")

      const priority = await post(
        gateway.address.url,
        key,
        "/v1/messages",
        body,
        { "commandcode-session-id": "messages-priority-cc", "x-claude-code-session-id": "messages-priority-claude" },
      )
      expect(priority.status).toBe(200)
      expect(calls.at(-1)!.headers["commandcode-session-id"]).toBe("messages-priority-cc")

      const reserved = await post(gateway.address.url, key, "/v1/messages", body, { "commandcode-session-id": "null" })
      expect(reserved.status).toBe(200)
      const session = calls.at(-1)!.headers["commandcode-session-id"]
      expectValidSessionId(session)
      expect(session).toMatch(UUID_PATTERN)
    } finally {
      await gateway.close()
    }

    const configured = await setupGateway(commandCodeConfig({ "CommandCode-Session-Id": "messages-operator" }))
    try {
      const body = { model: CC_MODEL, max_tokens: 64, messages: [{ role: "user", content: "hi" }] }
      const response = await post(
        configured.gateway.address.url,
        configured.key,
        "/v1/messages",
        body,
        { "commandcode-session-id": "messages-client" },
      )
      expect(response.status).toBe(200)
      expect(configured.calls.at(-1)!.headers["commandcode-session-id"]).toBe("messages-operator")
    } finally {
      await configured.gateway.close()
    }
  })

  it("keeps other providers and opencode-go session behavior intact on /v1/messages", async () => {
    const deepseek = await setupGateway(deepseekConfig(), { TEST_DEEPSEEK_KEY: DS_KEY })
    try {
      const response = await post(
        deepseek.gateway.address.url,
        deepseek.key,
        "/v1/messages",
        { model: "deepseek/ds-chat", max_tokens: 64, messages: [{ role: "user", content: "hi" }] },
        { "commandcode-session-id": "should-not-pass", "x-session-id": "also-not-passed" },
      )
      expect(response.status).toBe(200)
      expect(deepseek.calls.at(-1)!.headers["commandcode-session-id"]).toBeUndefined()
      expect(deepseek.calls.at(-1)!.headers["x-opencode-session"]).toBeUndefined()
    } finally {
      await deepseek.gateway.close()
    }

    const opencode = await setupGateway(opencodeConfig(), { TEST_OPENCODE_KEY: OC_KEY })
    try {
      const response = await post(
        opencode.gateway.address.url,
        opencode.key,
        "/v1/messages",
        { model: "opencode-go/oc-chat", max_tokens: 64, messages: [{ role: "user", content: "hi" }] },
        { "x-opencode-session": "opencode-client-session", "commandcode-session-id": "should-not-pass" },
      )
      expect(response.status).toBe(200)
      expect(opencode.calls.at(-1)!.headers["x-opencode-session"]).toBe("opencode-client-session")
      expect(opencode.calls.at(-1)!.headers["commandcode-session-id"]).toBeUndefined()
    } finally {
      await opencode.gateway.close()
    }
  })
})

describe("commandcode Responses entry", () => {
  it("forwards source headers through loopback for non-stream, stream, priority, and body hint", async () => {
    const { gateway, calls, key } = await setupGateway(commandCodeConfig())
    try {
      for (const name of COMMANDCODE_SESSION_SOURCE_HEADERS) {
        const value = `responses-${name}`
        const response = await post(
          gateway.address.url,
          key,
          "/v1/responses",
          { model: CC_MODEL, input: "hi" },
          { [name]: value },
        )
        expect(response.status).toBe(200)
        expect(await response.json()).toMatchObject({ object: "response", status: "completed" })
        const upstream = calls.at(-1)!
        expect(upstream.url).toBe(`${CC_BASE}/chat/completions`)
        expect(upstream.headers["commandcode-session-id"]).toBe(value)
        expect(upstream.headers["x-opencode-session"]).toBeUndefined()
      }

      const allHeaders = Object.fromEntries(
        COMMANDCODE_SESSION_SOURCE_HEADERS.map((name, index) => [name, `responses-priority-${String(index)}`]),
      )
      expect((await post(gateway.address.url, key, "/v1/responses", { model: CC_MODEL, input: "hi" }, allHeaders)).status).toBe(200)
      expect(calls.at(-1)!.headers["commandcode-session-id"]).toBe("responses-priority-0")

      const stream = await post(
        gateway.address.url,
        key,
        "/v1/responses",
        { model: CC_MODEL, input: "hi", stream: true },
        { "commandcode-session-id": "responses-stream-session" },
      )
      expect(stream.status).toBe(200)
      expect(stream.headers.get("content-type")).toContain("text/event-stream")
      expect(await stream.text()).toContain("response.completed")
      expect(calls.at(-1)!.headers["commandcode-session-id"]).toBe("responses-stream-session")

      const hint = await post(
        gateway.address.url,
        key,
        "/v1/responses",
        { model: CC_MODEL, input: "hi", prompt_cache_key: "responses-cache-session" },
        {},
      )
      expect(hint.status).toBe(200)
      expect(calls.at(-1)!.headers["commandcode-session-id"]).toBe("responses-cache-session")

      const reserved = await post(
        gateway.address.url,
        key,
        "/v1/responses",
        { model: CC_MODEL, input: "hi" },
        { "commandcode-session-id": "null" },
      )
      expect(reserved.status).toBe(200)
      const session = calls.at(-1)!.headers["commandcode-session-id"]
      expectValidSessionId(session)
      expect(session).toMatch(UUID_PATTERN)

      const overlong = await post(
        gateway.address.url,
        key,
        "/v1/responses",
        { model: CC_MODEL, input: "hi" },
        { "commandcode-session-id": "x".repeat(300) },
      )
      expect(overlong.status).toBe(200)
      expectValidSessionId(calls.at(-1)!.headers["commandcode-session-id"])
    } finally {
      await gateway.close()
    }
  })

  it("preserves configured commandcode headers and leaves other providers untouched", async () => {
    const configured = await setupGateway(commandCodeConfig({ "commandcode-session-id": "responses-operator" }))
    try {
      const response = await post(
        configured.gateway.address.url,
        configured.key,
        "/v1/responses",
        { model: CC_MODEL, input: "hi" },
        { "commandcode-session-id": "responses-client" },
      )
      expect(response.status).toBe(200)
      expect(configured.calls.at(-1)!.headers["commandcode-session-id"]).toBe("responses-operator")
    } finally {
      await configured.gateway.close()
    }

    const deepseek = await setupGateway(deepseekConfig(), { TEST_DEEPSEEK_KEY: DS_KEY })
    try {
      const response = await post(
        deepseek.gateway.address.url,
        deepseek.key,
        "/v1/responses",
        { model: "deepseek/ds-chat", input: "hi" },
        { "commandcode-session-id": "should-not-pass", "x-session-id": "also-not-passed" },
      )
      expect(response.status).toBe(200)
      expect(deepseek.calls.at(-1)!.headers["commandcode-session-id"]).toBeUndefined()
    } finally {
      await deepseek.gateway.close()
    }
  })
})
