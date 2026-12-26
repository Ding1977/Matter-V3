import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { createGateway } from "../src/server.ts"
import { silentLogger } from "../src/logs.ts"
import { authHeaders, chat, issueKey, jsonResponse, sseResponse, startGateway, testConfig, waitFor } from "./helpers.ts"
import { readGatewayUsage, readUsageDay, dayKey } from "../src/usage.ts"

const DEEPSEEK_BASE = "https://fake.deepseek/v1"
const DEEPSEEK_KEY = "sk-real-deepseek-secret"

function headersOf(init: RequestInit | undefined): Record<string, string> {
  return Object.fromEntries(new Headers(init?.headers).entries())
}

function bodyOf(init: RequestInit | undefined): Record<string, unknown> {
  return JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>
}

function usageRows(dir: string) {
  const files = readdirSync(dir).filter((name) => name.startsWith("gateway-usage-"))
  return files.flatMap((name) => readUsageDay(dir, name.replace(/^gateway-usage-/, "").replace(/\.jsonl$/, "")))
}

async function issue(gateway: Awaited<ReturnType<typeof startGateway>>["gateway"], allow: string[] = ["*"], agent = "tester") {
  return gateway.keys.issue({ agent, label: "tests", allow })
}

describe("standard OpenAI passthrough", () => {
  it("passes streaming SSE bytes through, forwards whitelisted options with bare model, and taps usage", async () => {
    const calls: { url: string; headers: Record<string, string>; body: Record<string, unknown> }[] = []
    const upstreamSse = [
      'data: {"id":"c1","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"content":"hi"},"finish_reason":null}]}\n\n',
      'data: {"id":"c1","object":"chat.completion.chunk","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":9,"completion_tokens":4}}\n\n',
      "data: [DONE]\n\n",
    ].join("")
    const gateway = await startGateway({
      config: testConfig({
        enabled: ["deepseek"],
        providers: { deepseek: { baseURL: DEEPSEEK_BASE, apiKeyEnv: ["TEST_DEEPSEEK_KEY"], models: [{ id: "deepseek-chat", name: "DeepSeek Chat" }] } },
      }),
      env: { TEST_DEEPSEEK_KEY: DEEPSEEK_KEY },
      fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
        calls.push({ url: String(url), headers: headersOf(init), body: bodyOf(init) })
        return sseResponse([upstreamSse.slice(0, 40), upstreamSse.slice(40)])
      }) as typeof fetch,
    })
    try {
      await gateway.gateway.refreshCatalog({ force: true })
      const record = await issue(gateway.gateway)
      const tools = [{ type: "function", function: { name: "lookup", description: "d", parameters: { type: "object", properties: {} } } }]
      const response = await chat(gateway.address, record.key, {
        model: "deepseek/deepseek-chat",
        stream: true,
        messages: [{ role: "user", content: "secret prompt text" }],
        tools,
        reasoning_effort: "high",
        top_p: 0.5,
        max_tokens: 100,
        unknown_gateway_field: "drop",
      })
      expect(response.status).toBe(200)
      expect(response.headers.get("content-type")).toContain("text/event-stream")
      expect(await response.text()).toBe(upstreamSse)
      expect(calls).toHaveLength(1)
      expect(calls[0]?.url).toBe(`${DEEPSEEK_BASE}/chat/completions`)
      expect(calls[0]?.headers.authorization).toBe(`Bearer ${DEEPSEEK_KEY}`)
      expect(calls[0]?.body).toMatchObject({
        model: "deepseek-chat",
        stream: true,
        tools,
        reasoning_effort: "high",
        top_p: 0.5,
        max_tokens: 100,
        messages: [{ role: "user", content: "secret prompt text" }],
      })
      expect(calls[0]?.body).not.toHaveProperty("unknown_gateway_field")
      await waitFor(() => usageRows(gateway.dir).length === 1)
      const row = usageRows(gateway.dir)[0]!
      expect(row).toMatchObject({ kid: record.id, agent: "tester", provider: "deepseek", model: "deepseek-chat", stream: true, status: 200, code: "ok", inTok: 9, outTok: 4 })
      expect(row.ms).toBeGreaterThanOrEqual(0)
      expect(typeof row.firstByteMs).toBe("number")
      const raw = readdirSync(gateway.dir).filter((name) => name.startsWith("gateway-usage-")).map((name) => readFileSync(join(gateway.dir, name), "utf8")).join("\n")
      expect(raw).not.toContain(record.key)
      expect(raw).not.toContain(DEEPSEEK_KEY)
      expect(raw).not.toContain("secret prompt text")
      expect(raw).not.toContain("Authorization")
      // File permissions.
      expect(statSync(join(gateway.dir, "gateway-keys.json")).mode & 0o777).toBe(0o600)
      expect(statSync(join(gateway.dir, "gateway-catalog.json")).mode & 0o777).toBe(0o600)
      expect(statSync(gateway.dir).mode & 0o777).toBe(0o700)
    } finally {
      await gateway.close()
    }
  })

  it("passes non-stream JSON through and records usage", async () => {
    const upstreamBody = {
      id: "c2",
      object: "chat.completion",
      created: 123,
      model: "deepseek-chat",
      choices: [{ index: 0, message: { role: "assistant", content: "answer" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 },
    }
    let seen: { url: string; body: Record<string, unknown> } | undefined
    const gateway = await startGateway({
      config: testConfig({
        enabled: ["deepseek"],
        providers: { deepseek: { baseURL: DEEPSEEK_BASE, apiKeyEnv: ["TEST_DEEPSEEK_KEY"], models: [{ id: "deepseek-chat", name: "DeepSeek Chat" }] } },
      }),
      env: { TEST_DEEPSEEK_KEY: DEEPSEEK_KEY },
      fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
        seen = { url: String(url), body: bodyOf(init) }
        return jsonResponse(200, upstreamBody)
      }) as typeof fetch,
    })
    try {
      await gateway.gateway.refreshCatalog({ force: true })
      const record = await issue(gateway.gateway)
      const response = await chat(gateway.address, record.key, { model: "deepseek/deepseek-chat", messages: [{ role: "user", content: "hi" }] })
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual(upstreamBody)
      expect(seen?.url).toBe(`${DEEPSEEK_BASE}/chat/completions`)
      expect(seen?.body.model).toBe("deepseek-chat")
      expect(seen?.body.stream).toBe(false)
      await waitFor(() => usageRows(gateway.dir).length === 1)
      expect(usageRows(gateway.dir)[0]).toMatchObject({ provider: "deepseek", model: "deepseek-chat", stream: false, status: 200, code: "ok", inTok: 11, outTok: 7 })
    } finally {
      await gateway.close()
    }
  })

  it("passes upstream 4xx/5xx through with original status and classifies the failure", async () => {
    const cases: { status: number; text: string; contentType: string; code: string; expectBodyEquals?: unknown }[] = [
      { status: 401, text: JSON.stringify({ error: { message: "bad upstream key" } }), contentType: "application/json", code: "upstream_auth_failed", expectBodyEquals: { error: { message: "bad upstream key" } } },
      { status: 429, text: JSON.stringify({ error: { message: "slow down" } }), contentType: "application/json", code: "rate_limited" },
      { status: 500, text: JSON.stringify({ error: { message: "boom" } }), contentType: "application/json", code: "upstream_error" },
      { status: 503, text: "service down", contentType: "text/plain", code: "upstream_error" },
      { status: 400, text: JSON.stringify({ error: { message: "bad request" } }), contentType: "application/json", code: "upstream_error" },
    ]
    const gateway = await startGateway({
      config: testConfig({
        enabled: ["deepseek"],
        providers: { deepseek: { baseURL: DEEPSEEK_BASE, apiKeyEnv: ["TEST_DEEPSEEK_KEY"], models: [{ id: "deepseek-chat", name: "DeepSeek Chat" }] } },
      }),
      env: { TEST_DEEPSEEK_KEY: DEEPSEEK_KEY },
      fetchImpl: (async () => {
        const current = queue.shift()
        if (current === undefined) throw new Error("no queued response")
        return new Response(current.text, { status: current.status, headers: { "content-type": current.contentType } })
      }) as typeof fetch,
    })
    const queue = [...cases]
    try {
      await gateway.gateway.refreshCatalog({ force: true })
      const record = await issue(gateway.gateway)
      for (const item of cases) {
        const response = await chat(gateway.address, record.key, { model: "deepseek/deepseek-chat", messages: [{ role: "user", content: "hi" }] })
        expect(response.status).toBe(item.status)
        const text = await response.text()
        if (item.expectBodyEquals !== undefined) expect(JSON.parse(text)).toEqual(item.expectBodyEquals)
        else if (item.contentType.includes("json")) expect(JSON.parse(text)).toEqual(JSON.parse(item.text))
        else expect(JSON.parse(text)).toMatchObject({ error: { code: item.code, message: "service down" } })
      }
      await waitFor(() => usageRows(gateway.dir).length === cases.length)
      const rows = usageRows(gateway.dir)
      expect(rows.map((row) => row.code)).toEqual(cases.map((item) => item.code))
      expect(rows.map((row) => row.status)).toEqual(cases.map((item) => item.status))
      expect(rows.every((row) => row.kid === record.id && row.provider === "deepseek")).toBe(true)
    } finally {
      await gateway.close()
    }
  })

  it("maps network failures to 502 and missing credentials to 503", async () => {
    const gateway = await startGateway({
      config: testConfig({
        enabled: ["deepseek"],
        providers: { deepseek: { baseURL: DEEPSEEK_BASE, apiKeyEnv: ["TEST_DEEPSEEK_KEY"], models: [{ id: "deepseek-chat", name: "DeepSeek Chat" }] } },
      }),
      env: { TEST_DEEPSEEK_KEY: DEEPSEEK_KEY },
      fetchImpl: (async () => {
        throw new Error("connect ECONNREFUSED")
      }) as typeof fetch,
    })
    try {
      await gateway.gateway.refreshCatalog({ force: true })
      const record = await issue(gateway.gateway)
      const failed = await chat(gateway.address, record.key, { model: "deepseek/deepseek-chat", messages: [{ role: "user", content: "hi" }] })
      expect(failed.status).toBe(502)
      expect(await failed.json()).toMatchObject({ error: { code: "upstream_unreachable" } })
      await waitFor(() => usageRows(gateway.dir).length === 1)
      expect(usageRows(gateway.dir)[0]).toMatchObject({ status: 502, code: "upstream_unreachable" })
    } finally {
      await gateway.close()
    }

    const noKey = await startGateway({
      config: testConfig({
        enabled: ["deepseek"],
        providers: { deepseek: { baseURL: DEEPSEEK_BASE, apiKeyEnv: ["TEST_DEEPSEEK_KEY"], models: [{ id: "deepseek-chat", name: "DeepSeek Chat" }] } },
      }),
      env: {},
    })
    try {
      await noKey.gateway.refreshCatalog({ force: true })
      const record = await issue(noKey.gateway)
      const response = await chat(noKey.address, record.key, { model: "deepseek/deepseek-chat", messages: [{ role: "user", content: "hi" }] })
      expect(response.status).toBe(503)
      expect(await response.json()).toMatchObject({ error: { code: "not_configured" } })
      await waitFor(() => usageRows(noKey.dir).length === 1)
      expect(usageRows(noKey.dir)[0]).toMatchObject({ status: 503, code: "not_configured" })
    } finally {
      await noKey.close()
    }
  })

  it("enforces virtual key auth, allowlists, unknown/ambiguous models, and input errors", async () => {
    const fetchImpl = (async () => jsonResponse(200, { id: "x", object: "chat.completion", created: 1, model: "m", choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }] })) as typeof fetch
    // Configure both providers with the same bare model id to exercise ambiguity.
    const amb = await startGateway({
      config: testConfig({
        enabled: ["deepseek", "zai"],
        providers: {
          deepseek: { baseURL: DEEPSEEK_BASE, apiKeyEnv: ["TEST_DEEPSEEK_KEY"], models: [{ id: "shared", name: "Shared D" }, { id: "deepseek-chat", name: "DeepSeek Chat" }] },
          zai: { baseURL: "https://fake.zai/v4", apiKeyEnv: ["TEST_ZAI_KEY"], models: [{ id: "shared", name: "Shared Z" }] },
        },
      }),
      env: { TEST_DEEPSEEK_KEY: DEEPSEEK_KEY, TEST_ZAI_KEY: "sk-real-zai-secret" },
      fetchImpl,
    })
    try {
      await amb.gateway.refreshCatalog({ force: true })
      // 401: missing and wrong key.
      const missing = await fetch(`${amb.address.url}/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model: "deepseek/shared", messages: [] }) })
      expect(missing.status).toBe(401)
      expect(await missing.json()).toMatchObject({ error: { code: "missing_key" } })
      const wrong = await fetch(`${amb.address.url}/v1/chat/completions`, { method: "POST", headers: authHeaders("vk-wrong"), body: "{}" })
      expect(wrong.status).toBe(401)
      expect(await wrong.json()).toMatchObject({ error: { code: "invalid_key" } })

      const wide = await issue(amb.gateway, ["*"])
      // 409 ambiguous bare id, 404 unknown, 400 bad body.
      const ambiguous = await chat(amb.address, wide.key, { model: "shared", messages: [{ role: "user", content: "hi" }] })
      expect(ambiguous.status).toBe(409)
      expect(await ambiguous.json()).toMatchObject({ error: { code: "ambiguous_model", candidates: ["deepseek/shared", "zai/shared"] } })
      const unknown = await chat(amb.address, wide.key, { model: "nope-model", messages: [{ role: "user", content: "hi" }] })
      expect(unknown.status).toBe(404)
      expect(await unknown.json()).toMatchObject({ error: { code: "unknown_model" } })
      const badBody = await chat(amb.address, wide.key, { messages: [{ role: "user", content: "hi" }] })
      expect(badBody.status).toBe(400)
      const badJson = await fetch(`${amb.address.url}/v1/chat/completions`, { method: "POST", headers: { authorization: `Bearer ${wide.key}`, "content-type": "application/json" }, body: "{bad" })
      expect(badJson.status).toBe(400)

      // 403 whitelist, and /v1/models filtering by allow.
      const narrow = await issue(amb.gateway, ["deepseek/*"], "narrow")
      const denied = await chat(amb.address, narrow.key, { model: "zai/shared", messages: [{ role: "user", content: "hi" }] })
      expect(denied.status).toBe(403)
      expect(await denied.json()).toMatchObject({ error: { code: "model_not_allowed", type: "permission_error" } })
      const deniedEmpty = await issue(amb.gateway, [], "empty")
      const emptyModels = await (await fetch(`${amb.address.url}/v1/models`, { headers: { authorization: `Bearer ${deniedEmpty.key}` } })).json() as { data: unknown[] }
      expect(emptyModels.data).toHaveLength(0)
      const narrowModels = await (await fetch(`${amb.address.url}/v1/models`, { headers: { authorization: `Bearer ${narrow.key}` } })).json() as { data: { id: string }[] }
      expect(narrowModels.data.length).toBeGreaterThan(0)
      expect(narrowModels.data.every((entry) => entry.id.startsWith("deepseek/"))).toBe(true)
      const exact = await issue(amb.gateway, ["zai/shared"], "exact")
      const exactModels = await (await fetch(`${amb.address.url}/v1/models`, { headers: { authorization: `Bearer ${exact.key}` } })).json() as { data: { id: string }[] }
      expect(exactModels.data.map((entry) => entry.id)).toEqual(["zai/shared"])

      // Revoked key is rejected immediately (even when it is the last live key).
      amb.gateway.keys.revoke(narrow.id)
      expect((await chat(amb.address, narrow.key, { model: "zai/shared", messages: [{ role: "user", content: "hi" }] })).status).toBe(401)

      // Namespaced request works through the fake upstream.
      const ok = await chat(amb.address, wide.key, { model: "zai/shared", messages: [{ role: "user", content: "hi" }] })
      expect(ok.status).toBe(200)
      await waitFor(() => usageRows(amb.dir).length >= 6)
      const rows = usageRows(amb.dir)
      const codes = rows.map((row) => row.code)
      expect(codes).toContain("invalid_key")
      expect(codes).toContain("ambiguous_model")
      expect(codes).toContain("model_not_routed")
      expect(codes).toContain("model_not_allowed")
      expect(codes).toContain("other")
      expect(codes).toContain("ok")
      const invalid = rows.find((row) => row.code === "invalid_key")
      expect(invalid?.kid).toBeNull()
    } finally {
      await amb.close()
    }
  })

  it("hides hidden models from the list while still routing, blocks blocked models, and gates disabled providers", async () => {
    let calls = 0
    const gateway = await startGateway({
      config: testConfig({
        enabled: ["deepseek"],
        providers: { deepseek: { baseURL: DEEPSEEK_BASE, apiKeyEnv: ["TEST_DEEPSEEK_KEY"], models: [{ id: "deepseek-chat", name: "DeepSeek Chat" }] } },
      }),
      env: { TEST_DEEPSEEK_KEY: DEEPSEEK_KEY },
      fetchImpl: (async () => {
        calls += 1
        return jsonResponse(200, { id: "x", object: "chat.completion", created: 1, model: "deepseek-chat", choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }] })
      }) as typeof fetch,
    })
    try {
      await gateway.gateway.refreshCatalog({ force: true })
      const record = await issue(gateway.gateway)
      const listIds = async (): Promise<string[]> => {
        const body = await (await fetch(`${gateway.address.url}/v1/models`, { headers: { authorization: `Bearer ${record.key}` } })).json() as { data: { id: string }[] }
        return body.data.map((entry) => entry.id)
      }
      expect(await listIds()).toContain("deepseek/deepseek-chat")
      gateway.gateway.catalog.patchOverlay("deepseek", "deepseek-chat", { hidden: true })
      expect(await listIds()).not.toContain("deepseek/deepseek-chat")
      expect((await chat(gateway.address, record.key, { model: "deepseek/deepseek-chat", messages: [{ role: "user", content: "hi" }] })).status).toBe(200)
      expect(calls).toBe(1)

      gateway.gateway.catalog.patchOverlay("deepseek", "deepseek-chat", { hidden: false, blocked: true })
      expect(await listIds()).not.toContain("deepseek/deepseek-chat")
      const blocked = await chat(gateway.address, record.key, { model: "deepseek/deepseek-chat", messages: [{ role: "user", content: "hi" }] })
      expect(blocked.status).toBe(403)
      expect(await blocked.json()).toMatchObject({ error: { code: "model_not_allowed" } })

      gateway.gateway.catalog.patchOverlay("deepseek", "deepseek-chat", { hidden: false, blocked: false })
      gateway.gateway.catalog.setProviderEnabled("deepseek", false)
      expect(await listIds()).not.toContain("deepseek/deepseek-chat")
      const disabled = await chat(gateway.address, record.key, { model: "deepseek/deepseek-chat", messages: [{ role: "user", content: "hi" }] })
      expect(disabled.status).toBe(404)
      expect(await disabled.json()).toMatchObject({ error: { code: "unknown_model" } })
      gateway.gateway.catalog.setProviderEnabled("deepseek", true)
      expect(await listIds()).toContain("deepseek/deepseek-chat")
    } finally {
      await gateway.close()
    }
  })

  it("adds x-opencode-session for opencode-go and never leaks the real key", async () => {
    const calls: { headers: Record<string, string>; body: Record<string, unknown> }[] = []
    const gateway = await startGateway({
      config: testConfig({
        enabled: ["opencode-go"],
        providers: { "opencode-go": { baseURL: "https://fake.opencode/v1", apiKeyEnv: ["TEST_OPENCODE_KEY"] } },
      }),
      env: { TEST_OPENCODE_KEY: "sk-real-opencode-secret" },
      fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
        if (String(url).endsWith("/models")) {
          return jsonResponse(200, { data: [{ id: "deepseek-v4.1-flash", type: "chat", name: "DeepSeek V4.1 Flash" }] })
        }
        calls.push({ headers: headersOf(init), body: bodyOf(init) })
        return jsonResponse(200, { id: "x", object: "chat.completion", created: 1, model: "deepseek-v4.1-flash", choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }] })
      }) as typeof fetch,
    })
    try {
      await gateway.gateway.refreshCatalog({ force: true })
      const record = await issue(gateway.gateway)
      const first = await chat(gateway.address, record.key, { model: "opencode-go/deepseek-v4.1-flash", messages: [{ role: "user", content: "hi" }] })
      expect(first.status).toBe(200)
      expect(calls[0]?.headers.authorization).toBe("Bearer sk-real-opencode-secret")
      expect(calls[0]?.headers["x-opencode-session"]).toBeTruthy()
      expect(calls[0]?.body.model).toBe("deepseek-v4.1-flash")
      const second = await fetch(`${gateway.address.url}/v1/chat/completions`, {
        method: "POST",
        headers: { ...authHeaders(record.key), "x-opencode-session": "client-session-1" },
        body: JSON.stringify({ model: "opencode-go/deepseek-v4.1-flash", messages: [{ role: "user", content: "hi" }] }),
      })
      expect(second.status).toBe(200)
      expect(calls[1]?.headers["x-opencode-session"]).toBe("client-session-1")
    } finally {
      await gateway.close()
    }
  })

  it("aborts the upstream request and logs client_aborted when the client disconnects", async () => {
    let upstreamAborted = false
    const gateway = await startGateway({
      config: testConfig({
        enabled: ["deepseek"],
        providers: { deepseek: { baseURL: DEEPSEEK_BASE, apiKeyEnv: ["TEST_DEEPSEEK_KEY"], models: [{ id: "deepseek-chat", name: "DeepSeek Chat" }] } },
      }),
      env: { TEST_DEEPSEEK_KEY: DEEPSEEK_KEY },
      fetchImpl: (async (_url: string | URL | Request, init?: RequestInit) => {
        const encoder = new TextEncoder()
        const signal = init?.signal ?? undefined
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"one"}}]}\n\n'))
            signal?.addEventListener("abort", () => {
              upstreamAborted = true
              try {
                controller.error(new DOMException("aborted", "AbortError"))
              } catch {
                // ignore
              }
            })
          },
        })
        return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } })
      }) as typeof fetch,
    })
    try {
      await gateway.gateway.refreshCatalog({ force: true })
      const record = await issue(gateway.gateway)
      const clientController = new AbortController()
      const response = await fetch(`${gateway.address.url}/v1/chat/completions`, {
        method: "POST",
        headers: authHeaders(record.key),
        body: JSON.stringify({ model: "deepseek/deepseek-chat", stream: true, messages: [{ role: "user", content: "hi" }] }),
        signal: clientController.signal,
      })
      expect(response.status).toBe(200)
      const reader = response.body!.getReader()
      const first = await reader.read()
      expect(new TextDecoder().decode(first.value)).toContain("one")
      clientController.abort()
      await waitFor(() => upstreamAborted)
      await waitFor(() => usageRows(gateway.dir).some((row) => row.code === "client_aborted"))
      const row = usageRows(gateway.dir).find((entry) => entry.code === "client_aborted")
      expect(row).toMatchObject({ provider: "deepseek", model: "deepseek-chat", stream: true })
      expect(row?.kid).toBe(record.id)
      try {
        await reader.cancel()
      } catch {
        // ignore
      }
    } finally {
      await gateway.close()
    }
  })

  it("records a usage row for every failure kind and aggregates via readGatewayUsage", async () => {
    const gateway = await startGateway({
      config: testConfig({
        enabled: ["deepseek"],
        providers: { deepseek: { baseURL: DEEPSEEK_BASE, apiKeyEnv: ["TEST_DEEPSEEK_KEY"], models: [{ id: "deepseek-chat", name: "DeepSeek Chat" }] } },
      }),
      env: { TEST_DEEPSEEK_KEY: DEEPSEEK_KEY },
      fetchImpl: (async () => jsonResponse(200, { id: "x", object: "chat.completion", created: 1, model: "deepseek-chat", choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }], usage: { prompt_tokens: 2, completion_tokens: 3 } })) as typeof fetch,
    })
    try {
      await gateway.gateway.refreshCatalog({ force: true })
      const record = await issue(gateway.gateway)
      await chat(gateway.address, "vk-invalid", { model: "deepseek/deepseek-chat", messages: [] })
      await chat(gateway.address, record.key, { model: "deepseek/deepseek-chat", messages: [{ role: "user", content: "hi" }] })
      await chat(gateway.address, record.key, { model: "missing-model", messages: [] })
      const narrow = await issue(gateway.gateway, ["zai/*"], "narrow")
      await chat(gateway.address, narrow.key, { model: "deepseek/deepseek-chat", messages: [] })
      await waitFor(() => usageRows(gateway.dir).length === 4)
      const summary = readGatewayUsage(gateway.dir, { days: 1 })
      expect(summary.totals.calls).toBe(4)
      expect(summary.totals.ok).toBe(1)
      expect(summary.totals.failed).toBe(3)
      expect(summary.totals.inputTokens).toBe(2)
      expect(summary.totals.outputTokens).toBe(3)
      expect(summary.byCode).toMatchObject({ invalid_key: 1, ok: 1, model_not_routed: 1, model_not_allowed: 1 })
      expect(summary.byProvider.find((bucket) => bucket.key === "deepseek")?.calls).toBe(2)
      expect(summary.byAgent.find((bucket) => bucket.key === "tester")?.calls).toBe(2)
      expect(summary.byAgent.find((bucket) => bucket.key === "narrow")?.calls).toBe(1)
      expect(summary.byDay).toHaveLength(1)
      expect(summary.byDay[0]?.day).toBe(dayKey())
    } finally {
      await gateway.close()
    }
  })
})
