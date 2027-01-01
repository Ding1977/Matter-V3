import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import type { AgentDelta } from "@matter/llm-agent"
import { defaultConfig, loadGatewayConfig, parseGatewayConfig, assertLoopbackHost } from "../src/config.ts"
import { isModelAllowed, KeyStore, validateAllow } from "../src/keys.ts"
import {
  AgentResponseAggregator,
  AgentStreamTranslator,
  agentCompletionOf,
  buildUpstreamCompletionsBody,
  openAiError,
  openAiToAgentCall,
  parseChatRequest,
  sseFrame,
} from "../src/openai.ts"
import {
  ANTHROPIC_THINKING_BUDGETS,
  AnthropicStreamTranslator,
  anthropicMessagesUrl,
  anthropicModelsUrl,
  fromAnthropicResponse,
  toAnthropicRequest,
} from "../src/anthropic.ts"
import {
  classifyStatus,
  createUsageTap,
  dayKey,
  pruneOldUsage,
  readGatewayUsage,
  recordGatewayCall,
  usagePathForDay,
} from "../src/usage.ts"
import { parseCliArgs } from "../src/cli.ts"

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "llm-gateway-unit-"))
}

function parseSseFrames(text: string): string[] {
  return text.split("\n\n").map((block) => block.split("\n").find((line) => line.startsWith("data:"))).filter((line): line is string => line !== undefined)
}

describe("gateway config", () => {
  it("validates the default config and keeps loopback defaults", () => {
    const config = parseGatewayConfig(defaultConfig())
    expect(config.host).toBe("127.0.0.1")
    expect(config.port).toBe(4320)
    expect(config.auth).toBe("required")
    expect(Object.keys(config.providers).sort()).toEqual([
      "amr", "commandcode", "deepseek", "gemini", "minimax", "opencode-go", "openrouter", "qoder-agent", "trae-agent", "vercel", "workbuddy-agent", "zai",
    ])
    expect(config.providers["opencode-go"].baseURL).toBe("https://opencode.ai/inference/go/openai/v1")
    expect(config.providers["opencode-go"].apiKeyEnv).toEqual(["OPENCODE_GO_API_KEY"])
    expect(config.providers.minimax.baseURL).toBe("https://api.minimaxi.com/anthropic")
    expect(config.providers.openrouter.baseURL).toBe("https://openrouter.ai/api/v1")
    expect(config.providers.openrouter.apiKeyEnv).toEqual(["OPENROUTER_API_KEY"])
  })

  it("rejects invalid configs fast", () => {
    const base = defaultConfig()
    expect(() => parseGatewayConfig({ ...base, version: 2 })).toThrow(/version must be 1/)
    expect(() => parseGatewayConfig({ ...base, host: "0.0.0.0" })).toThrow(/wildcard/)
    expect(() => parseGatewayConfig({ ...base, host: "::" })).toThrow(/wildcard/)
    expect(() => parseGatewayConfig({ ...base, host: "192.168.1.4" })).toThrow(/loopback/)
    expect(() => parseGatewayConfig({ ...base, port: 70000 })).toThrow(/port/)
    expect(() => parseGatewayConfig({ ...base, port: "4320" })).toThrow(/port/)
    expect(() => parseGatewayConfig({ ...base, auth: "open" })).toThrow(/auth/)
    expect(() => parseGatewayConfig({ ...base, extra: true })).toThrow(/unknown field extra/)
    expect(() => parseGatewayConfig({ ...base, providers: { ...base.providers, deepseek: { apiKey: "sk-plaintext" } } })).toThrow(/plaintext apiKey/)
    expect(() => parseGatewayConfig({ ...base, providers: { ...base.providers, unknown: { enabled: true } } })).toThrow(/unknown provider/)
    expect(() => parseGatewayConfig({ ...base, providers: { ...base.providers, deepseek: { baseURL: "ftp://x" } } })).toThrow(/http or https/)
    expect(() => parseGatewayConfig({ ...base, providers: { ...base.providers, deepseek: { apiKeyEnv: [] } } })).toThrow(/apiKeyEnv/)
    expect(() => parseGatewayConfig({ ...base, providers: { ...base.providers, zai: { models: [{ id: "a" }, { id: "a" }] } } })).toThrow(/duplicate id/)
    expect(() => parseGatewayConfig({ ...base, providers: { ...base.providers, zai: { models: [{ id: "a", input: ["smell"] }] } } })).toThrow(/input/)
    expect(() => parseGatewayConfig({ ...base, providers: { ...base.providers, "qoder-agent": { region: "mars" } } })).toThrow(/region/)
  })

  it("accepts loopback host aliases and rejects wildcard addresses", () => {
    expect(assertLoopbackHost("127.0.0.1")).toBe("127.0.0.1")
    expect(assertLoopbackHost("localhost")).toBe("localhost")
    expect(assertLoopbackHost("::1")).toBe("::1")
    expect(() => assertLoopbackHost("0.0.0.0")).toThrow(/wildcard/)
    expect(() => assertLoopbackHost("10.0.0.2")).toThrow(/loopback/)
  })

  it("creates the default gateway.json on first load with 0600 permissions and fails on explicit missing files", () => {
    const dir = tempDir()
    try {
      const loaded = loadGatewayConfig({ dataDir: dir, createIfMissing: true })
      expect(loaded.created).toBe(true)
      expect(loaded.path).toBe(join(dir, "gateway.json"))
      const mode = statSync(loaded.path).mode & 0o777
      expect(mode).toBe(0o600)
      const text = readFileSync(loaded.path, "utf8")
      expect(text).not.toMatch(/sk-[A-Za-z0-9]/)
      expect(() => loadGatewayConfig({ dataDir: dir, configPath: join(dir, "missing.json") })).toThrow(/not found/)
      writeFileSync(join(dir, "bad.json"), "{ not json")
      expect(() => loadGatewayConfig({ dataDir: dir, configPath: join(dir, "bad.json") })).toThrow(/not valid JSON/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe("virtual keys", () => {
  it("requires an explicit allow array and validates patterns", () => {
    expect(validateAllow(["*"])).toEqual(["*"])
    expect(validateAllow(["zai/*", " deepseek/deepseek-chat "])).toEqual(["zai/*", "deepseek/deepseek-chat"])
    expect(validateAllow([])).toEqual([])
    expect(() => validateAllow(undefined)).toThrow(/explicit array/)
    expect(() => validateAllow("zai/*")).toThrow(/explicit array/)
    expect(() => validateAllow([1])).toThrow(/strings/)
    expect(() => validateAllow([""])).toThrow(/empty/)
    expect(() => validateAllow(["a*b"])).toThrow(/trailing/)
    expect(() => validateAllow(["*a"])).toThrow(/trailing/)
  })

  it("issues, verifies, lists, and revokes keys with 0600 atomic storage", () => {
    const dir = tempDir()
    try {
      const path = join(dir, "gateway-keys.json")
      const store = new KeyStore(path)
      // Never signed any key: auth is still enforced.
      expect(store.verify({})).toMatchObject({ ok: false, status: 401, code: "missing_key" })
      expect(() => store.issue({ allow: undefined })).toThrow(/explicit array/)
      const record = store.issue({ agent: "opencode", label: "main", allow: ["*"] })
      expect(record.id).toMatch(/^GK-/)
      expect(record.key).toMatch(/^vk-[0-9a-f]{32}$/)
      expect((statSync(path).mode & 0o777)).toBe(0o600)
      expect(store.verify({ authorization: `Bearer ${record.key}` })).toMatchObject({ ok: true, record: { id: record.id } })
      expect(store.verify({ Authorization: `bearer ${record.key}` })).toMatchObject({ ok: true })
      expect(store.verify({ authorization: "Bearer vk-wrong" })).toMatchObject({ ok: false, code: "invalid_key" })
      const listed = store.list()
      expect(listed[0]).not.toHaveProperty("key")
      expect(listed[0]?.keyHint).toBe(`${record.key.slice(0, 8)}…`)
      expect(store.counts()).toEqual({ total: 1, active: 1, revoked: 0 })
      // Revoking the last key must not re-open auth.
      expect(store.revoke(record.id)).toBe(true)
      expect(store.verify({ authorization: `Bearer ${record.key}` })).toMatchObject({ ok: false, code: "invalid_key" })
      expect(store.revoke(record.id)).toBe(false)
      expect(store.verify({})).toMatchObject({ ok: false })
      // Re-opened store reads the revoked state.
      const reopened = new KeyStore(path)
      expect(reopened.counts()).toEqual({ total: 1, active: 0, revoked: 1 })
      expect(reopened.list()[0]?.revokedAt).toBeTypeOf("string")
      // A second key can be revoked by its plaintext value.
      const second = store.issue({ agent: "oc", allow: ["zai/*"] })
      expect(store.revoke(second.key)).toBe(true)
      expect(store.verify({ authorization: `Bearer ${second.key}` }).ok).toBe(false)
      expect(store.verify({ authorization: `Bearer ${record.key}` }).ok).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("enforces allow semantics: *, provider/*, exact, and empty deny-all", () => {
    const record = (allow: string[]) => ({ allow })
    expect(isModelAllowed(undefined, "zai/glm-5.4")).toBe(false)
    expect(isModelAllowed(record([]), "zai/glm-5.4")).toBe(false)
    expect(isModelAllowed(record(["*"]), "any/thing")).toBe(true)
    expect(isModelAllowed(record(["zai/*"]), "zai/glm-5.4")).toBe(true)
    expect(isModelAllowed(record(["commandcode/*"]), "commandcode/deepseek/deepseek-v4.1-flash")).toBe(true)
    expect(isModelAllowed(record(["zai/*"]), "deepseek/deepseek-chat")).toBe(false)
    expect(isModelAllowed(record(["zai/glm-5.4"]), "zai/glm-5.4")).toBe(true)
    expect(isModelAllowed(record(["zai/glm-5.4"]), "zai/glm-5.3")).toBe(false)
  })
})

describe("usage log", () => {
  it("records metadata rows without secrets and classifies failures", () => {
    const dir = tempDir()
    try {
      const now = new Date(2026, 11, 24, 12, 0, 0).getTime()
      recordGatewayCall(dir, {
        kid: "GK-1",
        agent: "oc",
        provider: "deepseek",
        model: "deepseek-chat",
        stream: true,
        status: 200,
        code: "ok",
        ms: 120,
        firstByteMs: 30,
        inTok: 10,
        outTok: 5,
      }, { now: () => now, pruneSample: 0 })
      recordGatewayCall(dir, {
        kid: null,
        agent: null,
        provider: null,
        model: null,
        stream: false,
        status: 401,
        code: "invalid_key",
        detail: "missing",
        ms: 5,
      }, { now: () => now, pruneSample: 0 })
      recordGatewayCall(dir, {
        kid: "GK-1",
        agent: "oc",
        provider: null,
        model: "deepseek-chat",
        stream: false,
        status: 409,
        code: "ambiguous_model",
        detail: "ambiguous",
        ms: 2,
      }, { now: () => now + 1000, pruneSample: 0 })
      recordGatewayCall(dir, {
        kid: "GK-1",
        agent: "oc",
        provider: "deepseek",
        model: "deepseek-chat",
        stream: false,
        status: 500,
        upstreamStatus: 500,
        code: "upstream_error",
        detail: "upstream HTTP 500",
        ms: 7,
      }, { now: () => now + 2000, pruneSample: 0 })
      const path = usagePathForDay(dir, dayKey(now))
      const lines = readFileSync(path, "utf8").trim().split("\n")
      expect(lines).toHaveLength(4)
      const first = JSON.parse(lines[0] ?? "{}") as Record<string, unknown>
      expect(first).toMatchObject({
        kid: "GK-1",
        agent: "oc",
        provider: "deepseek",
        model: "deepseek-chat",
        stream: true,
        status: 200,
        code: "ok",
        ms: 120,
        firstByteMs: 30,
        inTok: 10,
        outTok: 5,
      })
      expect(first.t).toBe(now)
      expect(statSync(path).mode & 0o777).toBe(0o600)
      const text = lines.join("\n")
      expect(text).not.toContain("Authorization")
      expect(text).not.toContain("Bearer")
      expect(text).not.toContain("vk-")
      expect(text).not.toContain("sk-")

      // write failure never throws: directory path is a regular file
      const notADir = join(dir, "plain-file")
      writeFileSync(notADir, "x")
      expect(() => recordGatewayCall(notADir, { status: 200, code: "ok" }, { pruneSample: 0 })).not.toThrow()

      // status-derived classification
      expect(classifyStatus(401)).toBe("invalid_key")
      expect(classifyStatus(403)).toBe("model_not_allowed")
      expect(classifyStatus(404)).toBe("model_not_routed")
      expect(classifyStatus(409)).toBe("ambiguous_model")
      expect(classifyStatus(502)).toBe("upstream_unreachable")
      expect(classifyStatus(503)).toBe("not_configured")
      expect(classifyStatus(500)).toBe("other")
      expect(classifyStatus(500, 401)).toBe("upstream_auth_failed")
      expect(classifyStatus(500, 429)).toBe("rate_limited")
      expect(classifyStatus(500, 503)).toBe("upstream_error")
      expect(classifyStatus(200)).toBe("ok")
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("aggregates days, buckets, and percentiles and prunes old files", () => {
    const dir = tempDir()
    try {
      const base = new Date(2026, 11, 24, 12, 0, 0).getTime()
      const day = 86_400_000
      recordGatewayCall(dir, { kid: "k", agent: "a", provider: "deepseek", model: "m1", stream: true, status: 200, code: "ok", ms: 100, firstByteMs: 10, inTok: 100, outTok: 20 }, { now: () => base - day, pruneSample: 0 })
      recordGatewayCall(dir, { kid: "k", agent: "a", provider: "deepseek", model: "m1", stream: false, status: 200, code: "ok", ms: 300, firstByteMs: 20, inTok: 50, outTok: 5 }, { now: () => base, pruneSample: 0 })
      recordGatewayCall(dir, { kid: "k", agent: "b", provider: "zai", model: "m2", stream: false, status: 403, code: "model_not_allowed", ms: 50 }, { now: () => base + 1000, pruneSample: 0 })
      // torn line is skipped
      writeFileSync(usagePathForDay(dir, dayKey(base)), "{broken\n", { flag: "a" })
      const summary = readGatewayUsage(dir, { days: 2, now: base + 2000 })
      expect(summary.totals.calls).toBe(3)
      expect(summary.totals.ok).toBe(2)
      expect(summary.totals.failed).toBe(1)
      expect(summary.totals.stream).toBe(1)
      expect(summary.totals.inputTokens).toBe(150)
      expect(summary.totals.outputTokens).toBe(25)
      expect(summary.totals.avgMs).toBe(150)
      expect(summary.totals.p95Ms).toBe(300)
      expect(summary.firstByte.avgMs).toBe(15)
      expect(summary.byCode).toEqual({ ok: 2, model_not_allowed: 1 })
      expect(summary.byProvider[0]).toMatchObject({ key: "deepseek", calls: 2, ok: 2, inputTokens: 150, outputTokens: 25 })
      expect(summary.byModel[0]).toMatchObject({ key: "m1", calls: 2 })
      expect(summary.byAgent.find((bucket) => bucket.key === "b")).toMatchObject({ calls: 1, failed: 1 })
      expect(summary.byDay).toHaveLength(2)
      expect(summary.byDay.find((entry) => entry.day === dayKey(base))?.calls).toBe(2)
      // Clamp
      expect(readGatewayUsage(dir, { days: 999, now: base }).days).toBe(90)
      expect(readGatewayUsage(dir, { days: Number.NaN, now: base }).days).toBe(7)
      // Prune old files
      const oldDay = dayKey(base - 40 * day)
      writeFileSync(usagePathForDay(dir, oldDay), "{}\n")
      pruneOldUsage(dir, base)
      expect(existsSync(usagePathForDay(dir, oldDay))).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("aggregates the last 24 local hour buckets across midnight with zero-filled gaps", () => {
    const dir = tempDir()
    try {
      const now = new Date(2026, 11, 25, 1, 15, 0).getTime()
      const at = (hour: number, minute: number, day = 25): number => new Date(2026, 11, day, hour, minute, 0).getTime()
      recordGatewayCall(dir, { status: 200, code: "ok", ms: 10 }, { now: () => at(1, 5), pruneSample: 0 })
      recordGatewayCall(dir, { status: 409, code: "ambiguous_model", ms: 10 }, { now: () => at(1, 20), pruneSample: 0 })
      recordGatewayCall(dir, { status: 200, code: "ok", ms: 10 }, { now: () => at(1, 40), pruneSample: 0 })
      recordGatewayCall(dir, { status: 401, code: "invalid_key", ms: 10 }, { now: () => at(0, 30), pruneSample: 0 })
      recordGatewayCall(dir, { status: 200, code: "ok", ms: 10 }, { now: () => at(23, 30, 24), pruneSample: 0 })

      const summary = readGatewayUsage(dir, { days: 2, now })
      expect(summary.byHour).toHaveLength(24)
      expect(summary.byHour[0]?.hour).toBe("2026-12-24T02:00")
      expect(summary.byHour.at(-1)?.hour).toBe("2026-12-25T01:00")
      const bucket = (hour: string) => summary.byHour.find(entry => entry.hour === hour)
      expect(bucket("2026-12-25T01:00")).toEqual({ hour: "2026-12-25T01:00", calls: 3, ok: 2, failed: 1 })
      expect(bucket("2026-12-25T00:00")).toEqual({ hour: "2026-12-25T00:00", calls: 1, ok: 0, failed: 1 })
      expect(bucket("2026-12-24T23:00")).toEqual({ hour: "2026-12-24T23:00", calls: 1, ok: 1, failed: 0 })
      expect(bucket("2026-12-24T12:00")).toEqual({ hour: "2026-12-24T12:00", calls: 0, ok: 0, failed: 0 })
      const parseHour = (hour: string): number => {
        const [datePart, hourPart] = hour.split("T")
        const [year, month, day] = (datePart ?? "").split("-").map(Number)
        const hours = Number((hourPart ?? "").slice(0, 2))
        return new Date(year ?? 0, (month ?? 1) - 1, day ?? 1, hours, 0, 0).getTime()
      }
      for (let index = 1; index < summary.byHour.length; index += 1) {
        const previous = summary.byHour[index - 1]?.hour ?? ""
        const current = summary.byHour[index]?.hour ?? ""
        expect(parseHour(current) - parseHour(previous)).toBe(3_600_000)
      }
      // byDay keeps its existing day-window semantics.
      expect(summary.byDay).toHaveLength(2)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("extracts usage from SSE chunks split across arbitrary boundaries", () => {
    const tap = createUsageTap()
    tap.push("data: {\"choices\":[{\"delta\":{\"content\":\"hi\"}}]}\n\n")
    tap.push("data: {\"choices\":[{\"delta\":{}}],\"usage\":{\"prompt_")
    tap.push("tokens\":12,\"completion_tokens\":4}}\n\ndata: [DONE]\n\n")
    tap.push("data: not-json \"usage\"\n\n")
    expect(tap.result()).toEqual({ inputTokens: 12, outputTokens: 4, cacheTokens: null, allowanceMicros: null })
  })
})

describe("OpenAI helpers", () => {
  it("validates request shape", () => {
    expect(() => parseChatRequest(null)).toThrow(/JSON object/)
    expect(() => parseChatRequest({ messages: [] })).toThrow(/model/)
    expect(() => parseChatRequest({ model: "x", messages: "no" })).toThrow(/messages/)
    const request = parseChatRequest({ model: " deepseek/deepseek-chat ", messages: [] })
    expect(request.model).toBe(" deepseek/deepseek-chat ")
  })

  it("converts OpenAI requests to AgentChatCall with tools, effort, images, and tool results", () => {
    const image = "data:image/png;base64,AAAA"
    const call = openAiToAgentCall(parseChatRequest({
      model: "qoder-agent/m",
      messages: [
        { role: "system", content: "be brief" },
        { role: "user", content: [{ type: "text", text: "look" }, { type: "image_url", image_url: { url: image } }, { type: "image_url", image_url: { url: "https://remote.test/a.png" } }] },
        { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "lookup", arguments: "{\"q\":1}" } }] },
        { role: "tool", tool_call_id: "c1", content: "result text" },
      ],
      tools: [{ type: "function", function: { name: "lookup", description: "d", parameters: { type: "object", properties: { q: { type: "number" } } } } }],
      reasoning_effort: "high",
      max_completion_tokens: 77,
      max_tokens: 10,
      temperature: 0.2,
      stop: "END",
      stream: true,
    }), "m")

    expect(call.request.model).toBe("m")
    expect(call.request.tools).toEqual([{ name: "lookup", description: "d", parameters: { type: "object", properties: { q: { type: "number" } } } }])
    expect(call.request.reasoningEffort).toBe("high")
    expect(call.request.maxTokens).toBe(77)
    expect(call.request.temperature).toBe(0.2)
    expect(call.request.stop).toEqual(["END"])
    expect(call.images.size).toBe(1)
    const [first] = [...call.images.entries()]
    expect(first?.[1]).toBe(image)
    const messages = call.request.messages as unknown as { role: string; content: Record<string, unknown>[]; toolCallId?: string }[]
    expect(messages.map((message) => message.role)).toEqual(["system", "user", "assistant", "tool"])
    const userImages = messages[1]?.content.filter((block) => block.type === "image") ?? []
    expect(userImages).toHaveLength(2)
    const mappedIds = messages[1]?.content
      .filter((block) => block.type === "image")
      .map((block) => (block.attachment as { attachmentId: string }).attachmentId) ?? []
    expect(mappedIds).toContain(first?.[0])
    expect(mappedIds).toHaveLength(2)
    expect(messages[2]?.content.some((block) => block.type === "tool-call")).toBe(true)
    expect(messages[3]?.role).toBe("tool")
    expect(messages[3]?.toolCallId).toBe("c1")
  })

  it("builds standard upstream bodies with bare model and whitelisted options", () => {
    const input = parseChatRequest({
      model: "deepseek/deepseek-chat",
      messages: [{ role: "user", content: "hi" }],
      stream: true,
      tools: [{ type: "function", function: { name: "f" } }],
      reasoning_effort: "high",
      top_p: 0.9,
      stream_options: { include_usage: true },
      gatewaySecret: "drop-me",
      parallel_tool_calls: false,
    })
    const body = buildUpstreamCompletionsBody(input, "deepseek-chat")
    expect(body.model).toBe("deepseek-chat")
    expect(body.stream).toBe(true)
    expect(body.tools).toBe(input.tools)
    expect(body.reasoning_effort).toBe("high")
    expect(body.top_p).toBe(0.9)
    expect(body.stream_options).toEqual({ include_usage: true })
    expect(body.parallel_tool_calls).toBe(false)
    expect(body).not.toHaveProperty("gatewaySecret")
    const nonStream = buildUpstreamCompletionsBody(parseChatRequest({ model: "x", messages: [] }), "bare")
    expect(nonStream.stream).toBe(false)
  })

  it("translates AgentDelta streams to OpenAI chunks with role, tools, usage, finish, and [DONE]", () => {
    const translator = new AgentStreamTranslator("requested-model", { id: "cmpl-1", created: 123 })
    const frames: string[] = []
    const deltas: AgentDelta[] = [
      { kind: "thinking", index: 0, text: "plan" },
      { kind: "text", index: 1, text: "hel" },
      { kind: "text", index: 1, text: "lo" },
      { kind: "tool", index: 2, id: "call_1", name: "lookup", argumentsDelta: "{\"q\":" },
      { kind: "tool", index: 2, id: "call_1", argumentsDelta: "1}" },
      { kind: "usage", usage: { inputTokens: 5, outputTokens: 7, cacheReadTokens: 2, reasoningTokens: 1 } },
      { kind: "end", reason: "tool-calls" },
    ]
    for (const delta of deltas) frames.push(...translator.push(delta))
    expect(translator.finished).toBe(true)
    expect(translator.usageOut).toEqual({ inputTokens: 5, outputTokens: 7 })
    expect(translator.finishReason).toBe("tool_calls")
    const data = parseSseFrames(frames.join("")).map((line) => line === "data: [DONE]" ? "[DONE]" : JSON.parse(line.slice(5).trim()) as Record<string, unknown>)
    const chunks = data.filter((entry): entry is Record<string, unknown> => entry !== "[DONE]")
    expect(chunks[0]?.choices).toEqual([{ index: 0, delta: { role: "assistant", reasoning_content: "plan" }, finish_reason: null }])
    const textChunks = chunks.filter((chunk) => {
      const choices = chunk.choices as { delta?: { content?: string } }[] | undefined
      return choices?.[0]?.delta?.content !== undefined
    })
    expect(textChunks.map((chunk) => ((chunk.choices as { delta: { content: string } }[])[0]?.delta.content)).join("")).toBe("hello")
    const toolDeltas = chunks.flatMap((chunk) => (chunk.choices as { delta?: { tool_calls?: unknown[] } }[] | undefined)?.[0]?.delta?.tool_calls ?? [])
    expect(toolDeltas[0]).toEqual({ index: 2, id: "call_1", type: "function", function: { name: "lookup", arguments: "{\"q\":" } })
    expect(toolDeltas[1]).toEqual({ index: 2, function: { arguments: "1}" } })
    const finish = chunks.find((chunk) => (chunk.choices as { finish_reason?: unknown }[] | undefined)?.[0]?.finish_reason === "tool_calls")
    expect(finish).toBeDefined()
    const usage = chunks.find((chunk) => chunk.usage !== undefined)
    expect(usage?.usage).toEqual({
      prompt_tokens: 5,
      completion_tokens: 7,
      total_tokens: 12,
      prompt_tokens_details: { cached_tokens: 2 },
      completion_tokens_details: { reasoning_tokens: 1 },
    })
    expect(data.at(-1)).toBe("[DONE]")
    // flush after done is a no-op
    expect(translator.flush()).toEqual([])
  })

  it("aggregates non-stream responses with text, reasoning, tools, usage, and finish reason", () => {
    const aggregator = new AgentResponseAggregator()
    aggregator.push({ kind: "thinking", index: 0, text: "why" })
    aggregator.push({ kind: "text", index: 1, text: "ans" })
    aggregator.push({ kind: "tool", index: 2, id: "c1", name: "lookup", argumentsDelta: "{\"a\":" })
    aggregator.push({ kind: "tool", index: 2, id: "c1", argumentsDelta: "1}" })
    aggregator.push({ kind: "usage", usage: { inputTokens: 3, outputTokens: 2 } })
    aggregator.push({ kind: "end", reason: "tool-calls" })
    const completion = agentCompletionOf(aggregator.result(), { model: "req", id: "id-1", created: 9 })
    expect(completion).toMatchObject({
      id: "id-1",
      object: "chat.completion",
      model: "req",
      choices: [{
        index: 0,
        message: {
          role: "assistant",
          content: "ans",
          reasoning_content: "why",
          tool_calls: [{ id: "c1", type: "function", function: { name: "lookup", arguments: "{\"a\":1}" } }],
        },
        finish_reason: "tool_calls",
      }],
      usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
    })
    const empty = new AgentResponseAggregator()
    const emptyCompletion = agentCompletionOf(empty.result(), { model: "m" })
    expect((emptyCompletion.choices as { message: { content: unknown } }[])[0]?.message.content).toBe("")
    expect(openAiError("m", "t", "c", ["x"])).toEqual({ error: { message: "m", type: "t", code: "c", candidates: ["x"] } })
  })
})

describe("MiniMax Anthropic conversion", () => {
  it("maps OpenAI requests to Anthropic Messages requests", () => {
    const request = toAnthropicRequest(parseChatRequest({
      model: "minimax/MiniMax-M4",
      messages: [
        { role: "system", content: "sys" },
        { role: "developer", content: "dev" },
        { role: "user", content: [{ type: "text", text: "hi" }, { type: "image_url", image_url: { url: "data:image/jpeg;base64,BBBB" } }, { type: "image_url", image_url: { url: "https://remote.test/x.png" } }] },
        { role: "assistant", content: "calling", tool_calls: [{ id: "tc1", type: "function", function: { name: "lookup", arguments: "{\"q\":\"x\"}" } }] },
        { role: "tool", tool_call_id: "tc1", content: "out" },
        { role: "user", content: "again" },
      ],
      tools: [{ type: "function", function: { name: "lookup", description: "find", parameters: { type: "object", properties: {} } } }],
      tool_choice: { type: "function", function: { name: "lookup" } },
      max_tokens: 500,
      temperature: 0.4,
      top_p: 0.8,
      stop: ["STOP"],
      stream: true,
    }), "MiniMax-M4")
    expect(request.model).toBe("MiniMax-M4")
    expect(request.max_tokens).toBe(500)
    expect(request.system).toBe("sys\n\ndev")
    expect(request.temperature).toBe(0.4)
    expect(request.top_p).toBe(0.8)
    expect(request.stop_sequences).toEqual(["STOP"])
    expect(request.stream).toBe(true)
    expect(request.tools).toEqual([{ name: "lookup", description: "find", input_schema: { type: "object", properties: {} } }])
    expect(request.tool_choice).toEqual({ type: "tool", name: "lookup" })
    const messages = request.messages as { role: string; content: Record<string, unknown>[] }[]
    expect(messages.map((message) => message.role)).toEqual(["user", "assistant", "user"])
    const userContent = messages[0]?.content ?? []
    expect(userContent[0]).toEqual({ type: "text", text: "hi" })
    expect(userContent[1]).toEqual({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: "BBBB" } })
    expect(userContent[2]).toMatchObject({ type: "text" })
    expect(messages[1]?.content[0]).toEqual({ type: "text", text: "calling" })
    expect(messages[1]?.content[1]).toEqual({ type: "tool_use", id: "tc1", name: "lookup", input: { q: "x" } })
    // tool result and trailing user merge into one user message
    expect(messages[2]?.content[0]).toEqual({ type: "tool_result", tool_use_id: "tc1", content: "out" })
    expect(messages[2]?.content[1]).toEqual({ type: "text", text: "again" })
    expect(toAnthropicRequest(parseChatRequest({ model: "m", messages: [{ role: "user", content: "x" }] }), "m").max_tokens).toBe(8_192)
    expect(anthropicMessagesUrl("https://api.minimaxi.com/anthropic")).toBe("https://api.minimaxi.com/anthropic/v1/messages")
    expect(anthropicMessagesUrl("https://x.test/v1/")).toBe("https://x.test/v1/messages")
    expect(anthropicModelsUrl("https://api.minimaxi.com/anthropic")).toBe("https://api.minimaxi.com/anthropic/v1/models")
    expect(anthropicModelsUrl("https://x.test/v1/")).toBe("https://x.test/v1/models")
  })

  it("maps each reasoning_effort level to its Anthropic thinking budget", () => {
    const expected: Record<string, number> = {
      minimal: 1_024,
      low: 2_048,
      medium: 4_096,
      high: 8_192,
      xhigh: 16_384,
      max: 32_000,
    }
    expect(ANTHROPIC_THINKING_BUDGETS).toEqual(expected)
    for (const [effort, budget] of Object.entries(expected)) {
      const request = toAnthropicRequest(parseChatRequest({
        model: "minimax/MiniMax-M4",
        messages: [{ role: "user", content: "x" }],
        reasoning_effort: effort,
        max_tokens: 100_000,
      }), "MiniMax-M4")
      expect(request.thinking).toEqual({ type: "enabled", budget_tokens: budget })
      expect(request.max_tokens).toBe(100_000)
    }
  })

  it("raises max_tokens above the budget and drops conflicting params while thinking", () => {
    const request = toAnthropicRequest(parseChatRequest({
      model: "minimax/MiniMax-M3",
      messages: [{ role: "user", content: "x" }],
      reasoning_effort: "high",
      max_tokens: 500,
      temperature: 0.3,
      top_p: 0.8,
      tools: [{ type: "function", function: { name: "lookup", parameters: { type: "object", properties: {} } } }],
      tool_choice: "required",
    }), "MiniMax-M3")
    expect(request.thinking).toEqual({ type: "enabled", budget_tokens: 8_192 })
    expect(request.max_tokens).toBe(9_216)
    expect(request).not.toHaveProperty("temperature")
    expect(request).not.toHaveProperty("top_p")
    // Anthropic thinking only accepts tool_choice auto/none; forced choices are dropped.
    expect(request).not.toHaveProperty("tool_choice")
    expect(request.tools).toHaveLength(1)
    expect(request.stream).toBeUndefined()
    const explicit = toAnthropicRequest(parseChatRequest({
      model: "m",
      messages: [{ role: "user", content: "x" }],
      reasoning_effort: "high",
      max_tokens: 20_000,
      top_p: 0.9,
    }), "m")
    expect(explicit.max_tokens).toBe(20_000)
    expect(explicit).not.toHaveProperty("top_p")
    const defaultCap = toAnthropicRequest(parseChatRequest({
      model: "m",
      messages: [{ role: "user", content: "x" }],
      reasoning_effort: "high",
    }), "m")
    expect(defaultCap.max_tokens).toBe(9_216)
    const completionCap = toAnthropicRequest(parseChatRequest({
      model: "m",
      messages: [{ role: "user", content: "x" }],
      reasoning_effort: "max",
      max_completion_tokens: 100,
      tools: [{ type: "function", function: { name: "lookup", parameters: { type: "object", properties: {} } } }],
      tool_choice: "auto",
    }), "m")
    expect(completionCap.max_tokens).toBe(33_024)
    expect(completionCap.tool_choice).toEqual({ type: "auto" })
  })

  it("ignores unknown or non-string reasoning_effort values", () => {
    for (const effort of ["extreme", "", "constructor", 42, null, undefined]) {
      const request = toAnthropicRequest(parseChatRequest({
        model: "m",
        messages: [{ role: "user", content: "x" }],
        reasoning_effort: effort,
        max_tokens: 256,
        temperature: 0.5,
        top_p: 0.9,
      }), "m")
      expect(request).not.toHaveProperty("thinking")
      expect(request.max_tokens).toBe(256)
      expect(request.temperature).toBe(0.5)
      expect(request.top_p).toBe(0.9)
    }
  })

  it("maps non-stream Anthropic responses to OpenAI completions", () => {
    const { completion, usage } = fromAnthropicResponse({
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
    }, { model: "minimax/MiniMax-M4" })
    expect(usage).toEqual({ inputTokens: 11, outputTokens: 4, cacheReadTokens: 2 })
    expect(completion).toMatchObject({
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
      usage: {
        prompt_tokens: 11,
        completion_tokens: 4,
        total_tokens: 15,
        prompt_tokens_details: { cached_tokens: 2 },
      },
    })
    const plain = fromAnthropicResponse({ content: [{ type: "text", text: "ok" }], stop_reason: "end_turn" }, { model: "m" })
    expect(plain.completion).not.toHaveProperty("usage")
    expect((plain.completion.choices as { finish_reason: string }[])[0]?.finish_reason).toBe("stop")
  })

  it("translates Anthropic SSE events into OpenAI chunks", () => {
    const translator = new AnthropicStreamTranslator({ model: "minimax/MiniMax-M4", id: "msg_1", created: 5 })
    const event = (type: string, data: unknown): string => `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`
    const events = [
      event("message_start", { type: "message_start", message: { id: "msg_1", usage: { input_tokens: 6, cache_read_input_tokens: 1 } } }),
      event("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }),
      event("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "hel" } }),
      event("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "lo" } }),
      event("content_block_stop", { type: "content_block_stop", index: 0 }),
      event("content_block_start", { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "toolu_1", name: "search" } }),
      event("content_block_delta", { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: "{\"a\":" } }),
      event("content_block_delta", { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: "1}" } }),
      event("message_delta", { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 4 } }),
      event("message_stop", { type: "message_stop" }),
    ]
    const frames: string[] = []
    // Feed in irregular chunks to test buffering.
    for (const event of events) {
      frames.push(...translator.push(event.slice(0, 17)))
      frames.push(...translator.push(event.slice(17)))
    }
    frames.push(...translator.end())
    expect(translator.finished).toBe(true)
    expect(translator.errorSeen).toBe(false)
    expect(translator.usageOut).toEqual({ inputTokens: 7, outputTokens: 4, cacheReadTokens: 1 })
    const data = parseSseFrames(frames.join("")).map((line) => line === "data: [DONE]" ? "[DONE]" : JSON.parse(line.slice(5).trim()) as Record<string, unknown>)
    const chunks = data.filter((entry): entry is Record<string, unknown> => entry !== "[DONE]")
    expect(chunks[0]?.choices).toEqual([{ index: 0, delta: { role: "assistant" }, finish_reason: null }])
    const text = chunks.flatMap((chunk) => (chunk.choices as { delta?: { content?: string } }[] | undefined)?.map((choice) => choice.delta?.content ?? "") ?? []).join("")
    expect(text).toBe("hello")
    const toolDeltas = chunks.flatMap((chunk) => (chunk.choices as { delta?: { tool_calls?: unknown[] } }[] | undefined)?.[0]?.delta?.tool_calls ?? [])
    expect(toolDeltas[0]).toEqual({ index: 0, id: "toolu_1", type: "function", function: { name: "search", arguments: "" } })
    expect(toolDeltas[1]).toEqual({ index: 0, function: { arguments: "{\"a\":" } })
    expect(toolDeltas[2]).toEqual({ index: 0, function: { arguments: "1}" } })
    const finish = chunks.find((chunk) => (chunk.choices as { finish_reason?: unknown }[] | undefined)?.[0]?.finish_reason === "tool_calls")
    expect(finish).toBeDefined()
    const usageChunk = chunks.find((chunk) => chunk.usage !== undefined)
    expect(usageChunk?.usage).toEqual({
      prompt_tokens: 7,
      completion_tokens: 4,
      total_tokens: 11,
      prompt_tokens_details: { cached_tokens: 1 },
    })
    expect(data.at(-1)).toBe("[DONE]")
  })

  it("maps Anthropic thinking_delta SSE events to reasoning_content", () => {
    const translator = new AnthropicStreamTranslator({ model: "minimax/MiniMax-M3", id: "msg_think", created: 7 })
    const event = (type: string, data: unknown): string => `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`
    const events = [
      event("message_start", { type: "message_start", message: { id: "msg_think", usage: { input_tokens: 4 } } }),
      event("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } }),
      event("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "step 1; " } }),
      event("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "step 2" } }),
      event("content_block_stop", { type: "content_block_stop", index: 0 }),
      event("content_block_start", { type: "content_block_start", index: 1, content_block: { type: "text", text: "" } }),
      event("content_block_delta", { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "answer" } }),
      event("message_delta", { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 9 } }),
      event("message_stop", { type: "message_stop" }),
    ].join("")
    const frames = [...translator.push(events), ...translator.end()]
    expect(translator.finished).toBe(true)
    const data = parseSseFrames(frames.join("")).map((line) => line === "data: [DONE]" ? "[DONE]" : JSON.parse(line.slice(5).trim()) as Record<string, unknown>)
    const chunks = data.filter((entry): entry is Record<string, unknown> => entry !== "[DONE]")
    const deltas = chunks.flatMap((chunk) => (chunk.choices as { delta?: Record<string, unknown> }[] | undefined)?.map((choice) => choice.delta ?? {}) ?? [])
    expect(deltas.map((delta) => delta.reasoning_content ?? "").join("")).toBe("step 1; step 2")
    expect(deltas.map((delta) => delta.content ?? "").join("")).toBe("answer")
    expect(data.at(-1)).toBe("[DONE]")
  })

  it("emits an SSE error frame for Anthropic error events without DONE", () => {
    const translator = new AnthropicStreamTranslator({ model: "m" })
    const frames = translator.push("data: {\"type\":\"error\",\"error\":{\"message\":\"bad\"}}\n\n")
    expect(translator.errorSeen).toBe(true)
    expect(frames.join("")).toContain("\"error\"")
    expect(frames.join("")).not.toContain("[DONE]")
    expect(translator.end()).toEqual([])
  })
})

describe("CLI argument parsing", () => {
  it("parses flags and rejects invalid input", () => {
    expect(parseCliArgs(["--port", "4321", "--host", "127.0.0.1", "--config", "/tmp/g.json", "--data-dir=/tmp/d"]))
      .toEqual({ port: 4321, host: "127.0.0.1", config: "/tmp/g.json", dataDir: "/tmp/d" })
    expect(parseCliArgs(["--port=0"])).toEqual({ port: 0 })
    expect(parseCliArgs(["--help"])).toEqual({ help: true })
    expect(parseCliArgs(["--version"])).toEqual({ version: true })
    expect(() => parseCliArgs(["--port", "abc"])).toThrow(/invalid port/)
    expect(() => parseCliArgs(["--port"])).toThrow(/missing value/)
    expect(() => parseCliArgs(["--pord", "1"])).toThrow(/unknown option/)
  })
})
