import assert from "node:assert/strict"
import { test } from "node:test"
import { resolveConfig } from "../src/config.ts"
import { MatterHttpClient } from "../src/client.ts"
import { decodeCursor, encodeCursor, MatterEventBridge, SseParser } from "../src/events.ts"
import { MatterGateway } from "../src/gateway.ts"
import { MatterCallError, PLUGIN_ERROR_CODES, type MatterResult } from "../src/errors.ts"

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  })
}

function optionsUrl(url: string): { url: string } {
  return { url }
}

test("config resolves options, environment fallback and diagnostics", () => {
  const fromOptions = resolveConfig({ url: "http://127.0.0.1:3211/", tokenEnv: "MY_TOKEN" }, { MY_TOKEN: "pat-1" })
  assert.equal(fromOptions.configured, true)
  assert.equal(fromOptions.baseUrl, "http://127.0.0.1:3211")
  assert.equal(fromOptions.tokenEnv, "MY_TOKEN")
  assert.equal(fromOptions.token, "pat-1")

  const fromEnv = resolveConfig({}, { MATTER_URL: "http://client.local:3211/prefix/", MATTER_TOKEN: "pat-2" })
  assert.equal(fromEnv.configured, true)
  assert.equal(fromEnv.baseUrl, "http://client.local:3211/prefix")

  const missingUrl = resolveConfig({}, { MATTER_TOKEN: "pat" })
  assert.equal(missingUrl.configured, false)
  assert.equal(missingUrl.problemKind, "missing-url")

  const invalidUrl = resolveConfig(optionsUrl("ftp://nope"), { MATTER_TOKEN: "pat" })
  assert.equal(invalidUrl.configured, false)
  assert.equal(invalidUrl.problemKind, "invalid-url")

  const missingToken = resolveConfig(optionsUrl("http://127.0.0.1:3211"), {})
  assert.equal(missingToken.configured, false)
  assert.equal(missingToken.problemKind, "missing-token")
  assert.match(missingToken.problem ?? "", /MATTER_TOKEN/)
})

test("client parses envelopes and preserves error details", async () => {
  const calls: Array<{ url: string; auth: string | null; body: unknown }> = []
  const fetchImpl: typeof fetch = async (input, init) => {
    calls.push({
      url: String(input),
      auth: new Headers(init?.headers).get("authorization"),
      body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
    })
    return jsonResponse({ ok: true, value: [{ id: "ISS-1" }] })
  }
  const client = new MatterHttpClient({ baseUrl: "http://matter.local:3211", token: "pat", fetchImpl })
  const result = await client.call<Array<{ id: string }>>("matterIssues/list", {})
  assert.deepEqual(result, [{ id: "ISS-1" }])
  assert.equal(calls[0]?.url, "http://matter.local:3211/api/matterIssues/list")
  assert.equal(calls[0]?.auth, "Bearer pat")
  assert.deepEqual(calls[0]?.body, { args: {} })

  const failingFetch: typeof fetch = async () =>
    jsonResponse({ ok: false, error: { code: "issue/conflict", message: "stale", details: { issueId: "ISS-1", rev: 3 } } })
  const failing = new MatterHttpClient({ baseUrl: "http://matter.local:3211", token: "pat", fetchImpl: failingFetch })
  await assert.rejects(
    () => failing.call("matterIssues/update", { request: {} }),
    (error: unknown) => {
      assert.ok(error instanceof MatterCallError)
      assert.equal(error.code, "issue/conflict")
      assert.deepEqual(error.details, { issueId: "ISS-1", rev: 3 })
      return true
    },
  )
})

test("client rejects invalid envelopes and transport errors are typed", async () => {
  const invalid = new MatterHttpClient({
    baseUrl: "http://matter.local:3211",
    token: "pat",
    fetchImpl: async () => new Response("<html>oops</html>", { status: 502 }),
  })
  await assert.rejects(
    () => invalid.callRaw("matterIssues/list", {}),
    (error: unknown) => error instanceof MatterCallError && error.code === PLUGIN_ERROR_CODES.invalidResponse,
  )

  const broken = new MatterHttpClient({
    baseUrl: "http://matter.local:3211",
    token: "pat",
    fetchImpl: async () => {
      throw new Error("ECONNREFUSED")
    },
  })
  await assert.rejects(
    () => broken.callRaw("matterIssues/list", {}),
    (error: unknown) => error instanceof MatterCallError && error.code === PLUGIN_ERROR_CODES.unreachable,
  )
})

test("gateway forwards backend envelopes and maps auth/transport/config failures", async () => {
  const seen: Array<{ url: string; auth: string | null }> = []
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input)
    seen.push({ url, auth: new Headers(init?.headers).get("authorization") })
    if (url.endsWith("/api/matterIssues/list")) return jsonResponse({ ok: true, value: [{ id: "ISS-1" }] })
    if (url.endsWith("/api/matterIssues/get")) {
      return jsonResponse({ ok: false, error: { code: "issue/not-found", message: "missing", details: { issueId: "ISS-404" } } })
    }
    if (url.endsWith("/api/matterIssues/update")) {
      return jsonResponse({ ok: false, error: { code: "identity/unauthorized", message: "bad token" } }, 401)
    }
    return jsonResponse({ error: "unknown" }, 404)
  }
  const gateway = new MatterGateway({
    options: { url: "http://matter.local:3211" },
    env: { MATTER_TOKEN: "secret-pat" },
    fetchImpl,
  })
  try {
    const listed = await gateway.call("matterIssues", "list", {})
    assert.deepEqual(listed, { ok: true, value: [{ id: "ISS-1" }] })
    assert.equal(seen[0]?.auth, "Bearer secret-pat")

    const missing = await gateway.call("matterIssues", "get", { issueId: "ISS-404" })
    assert.deepEqual(missing, {
      ok: false,
      error: { code: "issue/not-found", message: "missing", details: { issueId: "ISS-404" } },
    })

    const denied = await gateway.call("matterIssues", "update", { request: {} })
    assert.equal(denied.ok, false)
    if (!denied.ok) {
      assert.equal(denied.error.code, PLUGIN_ERROR_CODES.unauthorized)
      assert.equal(denied.error.message, "bad token")
    }

    const status = await gateway.call("matterSystem", "status", {})
    assert.equal(status.ok, true)
    if (status.ok) {
      const value = status.value as Record<string, unknown>
      assert.equal(value["configured"], true)
      assert.equal(value["baseUrl"], "http://matter.local:3211")
      assert.equal(value["hasToken"], true)
      assert.equal(JSON.stringify(value).includes("secret-pat"), false)
    }
  } finally {
    await gateway.stop()
  }
})

test("gateway reports missing configuration before touching the network", async () => {
  let touched = false
  const gateway = new MatterGateway({
    options: {},
    env: {},
    fetchImpl: async () => {
      touched = true
      return jsonResponse({ ok: true, value: [] })
    },
  })
  try {
    const result = await gateway.call("matterIssues", "list", {})
    assert.equal(result.ok, false)
    if (!result.ok) assert.equal(result.error.code, PLUGIN_ERROR_CODES.notConfigured)
    assert.equal(touched, false)
    const status = await gateway.call("matterSystem", "status", {})
    assert.equal(status.ok, true)
    if (status.ok) assert.equal((status.value as Record<string, unknown>)["configured"], false)
  } finally {
    await gateway.stop()
  }
})

test("gateway system test checks health then authentication", async () => {
  const calls: string[] = []
  const fetchImpl: typeof fetch = async (input) => {
    const url = String(input)
    calls.push(url)
    if (url.endsWith("/healthz")) return jsonResponse({ ok: true })
    if (url.endsWith("/api/matterIssues/list")) return jsonResponse({ ok: true, value: [] })
    return jsonResponse({ error: "unknown" }, 404)
  }
  const gateway = new MatterGateway({
    options: { url: "http://matter.local:3211" },
    env: { MATTER_TOKEN: "pat" },
    fetchImpl,
  })
  try {
    const result = await gateway.call("matterSystem", "test", {})
    assert.equal(result.ok, true)
    if (result.ok) assert.deepEqual(result.value, {
      baseUrl: "http://matter.local:3211",
      tokenEnv: "MATTER_TOKEN",
      health: true,
      authenticated: true,
    })
    assert.deepEqual(calls, ["http://matter.local:3211/healthz", "http://matter.local:3211/api/matterIssues/list"])
  } finally {
    await gateway.stop()
  }

  const unauthorizedGateway = new MatterGateway({
    options: { url: "http://matter.local:3211" },
    env: { MATTER_TOKEN: "bad" },
    fetchImpl: async (input) => {
      const url = String(input)
      if (url.endsWith("/healthz")) return jsonResponse({ ok: true })
      return jsonResponse({ ok: false, error: { code: "identity/unauthorized", message: "bad token" } }, 401)
    },
  })
  try {
    const result = await unauthorizedGateway.call("matterSystem", "test", {})
    assert.equal(result.ok, false)
    if (!result.ok) assert.equal(result.error.code, PLUGIN_ERROR_CODES.unauthorized)
  } finally {
    await unauthorizedGateway.stop()
  }
})

const encoder = new TextEncoder()

function sse(frames: unknown[], extra = ""): string {
  let text = ""
  for (const frame of frames) {
    const record = frame as { seq: number; type: string }
    text += `id: ${String(record.seq)}\nevent: ${record.type}\ndata: ${JSON.stringify(frame)}\n\n`
  }
  return text + extra
}

function event(seq: number, entityId = "ISS-1"): Record<string, unknown> {
  return {
    seq,
    type: "issue/changed",
    entityKind: "issue",
    entityId,
    at: 1000 + seq,
  }
}

async function waitFor(check: () => boolean, timeoutMs = 1500): Promise<void> {
  const started = Date.now()
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error("timed out waiting for condition")
    await new Promise<void>(resolve => setTimeout(resolve, 5))
  }
}

test("SSE parser handles chunk boundaries, comments and invalid blocks", () => {
  const parser = new SseParser()
  assert.deepEqual(parser.push(": ping\n\ndata: {\"seq\":1"), [])
  const parsed = parser.push(
    ",\"type\":\"issue/changed\",\"entityKind\":\"issue\",\"entityId\":\"ISS-1\",\"at\":5}\n\n" +
      "data: not-json\n\n",
  )
  assert.equal(parsed.length, 1)
  assert.equal(parsed[0]?.seq, 1)
  assert.equal(parsed[0]?.entityId, "ISS-1")
})

test("event bridge buffers frames, serves cursors and reports resets", async () => {
  let streamController: ReadableStreamDefaultController<Uint8Array> | undefined
  const fetchImpl: typeof fetch = async (input, init) => {
    assert.equal(String(input), "http://matter.local:3211/api/v1/events?since=0")
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer pat")
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        streamController = controller
        controller.enqueue(encoder.encode(sse([event(1), event(2)])))
      },
    })
    return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } })
  }
  const bridge = new MatterEventBridge({
    resolve: () => resolveConfig({ url: "http://matter.local:3211" }, { MATTER_TOKEN: "pat" }),
    fetchImpl,
    maxBuffer: 16,
  })
  bridge.ensureStarted()
  await waitFor(() => bridge.status().state === "connected")
  await waitFor(() => bridge.poll(0).events.length === 2)

  const first = bridge.poll(0)
  assert.equal(first.reset, false)
  assert.deepEqual(first.events.map(frame => frame.seq), [1, 2])
  assert.equal(decodeCursor(first.next).seq, 2)
  assert.deepEqual(bridge.poll(first.next).events, [])

  streamController?.enqueue(encoder.encode(sse([{ seq: 0, type: "reset", entityKind: "", entityId: "", at: 1009, reset: true }])))
  await waitFor(() => decodeCursor(bridge.poll(first.next).next).generation === 1)
  const reset = bridge.poll(first.next)
  assert.equal(reset.reset, true)
  assert.deepEqual(reset.events, [])
  assert.equal(decodeCursor(reset.next).generation, 1)

  const resetCursor = bridge.poll(reset.next)
  assert.equal(resetCursor.reset, false)
  streamController?.enqueue(encoder.encode(sse([event(10), event(11)])))
  await waitFor(() => bridge.poll(resetCursor.next).events.length === 2)
  const afterReset = bridge.poll(resetCursor.next)
  assert.deepEqual(afterReset.events.map(frame => frame.seq), [10, 11])
  assert.equal(decodeCursor(afterReset.next).seq, 11)

  await bridge.stop()
})

test("event bridge drops old cursors when the buffer trims and classifies auth failure", async () => {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(sse([event(1), event(2), event(3)])))
    },
  })
  const bridge = new MatterEventBridge({
    resolve: () => resolveConfig({ url: "http://matter.local:3211" }, { MATTER_TOKEN: "pat" }),
    fetchImpl: async () => new Response(stream, { status: 200 }),
    maxBuffer: 2,
  })
  bridge.ensureStarted()
  await waitFor(() => bridge.poll(0).reset)
  const trimmed = bridge.poll(0)
  assert.equal(trimmed.reset, true)
  const kept = bridge.poll(encodeCursor(0, 2))
  assert.deepEqual(kept.events.map(frame => frame.seq), [3])
  await bridge.stop()

  const unauthorized = new MatterEventBridge({
    resolve: () => resolveConfig({ url: "http://matter.local:3211" }, { MATTER_TOKEN: "bad" }),
    fetchImpl: async () => new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 }),
  })
  unauthorized.ensureStarted()
  await waitFor(() => unauthorized.status().state === "unauthorized")
  await unauthorized.stop()
})

test("gateway poll reports not-configured and forwards poll results", async () => {
  const configured = new MatterGateway({
    options: { url: "http://matter.local:3211" },
    env: { MATTER_TOKEN: "pat" },
    fetchImpl: async (input) => {
      if (String(input).includes("/api/v1/events")) {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoder.encode(sse([event(4)])))
            controller.close()
          },
        })
        return new Response(stream, { status: 200 })
      }
      return jsonResponse({ ok: true, value: [] })
    },
  })
  try {
    let result: MatterResult<unknown> | undefined
    for (let attempt = 0; attempt < 50; attempt += 1) {
      result = await configured.call("matterEvents", "poll", { since: 0 })
      if (result.ok && (result.value as { events: unknown[] }).events.length > 0) break
      await new Promise<void>(resolve => setTimeout(resolve, 10))
    }
    assert.ok(result?.ok)
    if (result?.ok) {
      const value = result.value as { events: Array<{ seq: number }>; next: number; reset: boolean }
      assert.deepEqual(value.events.map(frame => frame.seq), [4])
      assert.equal(value.reset, false)
    }
  } finally {
    await configured.stop()
  }

  const empty = new MatterGateway({ options: {}, env: {} })
  try {
    const result = await empty.call("matterEvents", "poll", { since: 0 })
    assert.equal(result.ok, false)
    if (!result.ok) assert.equal(result.error.code, PLUGIN_ERROR_CODES.notConfigured)
  } finally {
    await empty.stop()
  }
})
