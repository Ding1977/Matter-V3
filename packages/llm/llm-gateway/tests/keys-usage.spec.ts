import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it, vi } from "vitest"
import { parseGatewayConfig } from "../src/config.ts"
import { KeyStore, bearerOf, isModelAllowed, validateAllow } from "../src/keys.ts"
import { PriceCatalog, parsePricingConfig } from "../src/pricing.ts"
import {
  USAGE_CODES,
  classifyStatus,
  createUsageTap,
  dayKey,
  pruneOldUsage,
  readGatewayUsage,
  readModelAllowanceUsage,
  readUsageDay,
  recordGatewayCall,
  usagePathForDay,
} from "../src/usage.ts"

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "llm-gateway-keys-"))
}

describe("virtual keys", () => {
  it("validates explicit allow arrays", () => {
    expect(validateAllow([])).toEqual([])
    expect(validateAllow(["*"])).toEqual(["*"])
    expect(validateAllow(["opencode-go/*", "deepseek/deepseek-chat"])).toEqual(["opencode-go/*", "deepseek/deepseek-chat"])
    expect(() => validateAllow(undefined)).toThrow(/explicit array/)
    expect(() => validateAllow("*")).toThrow(/explicit array/)
    expect(() => validateAllow(["a*b"])).toThrow(/trailing/)
    expect(() => validateAllow(["a*b*"])).toThrow(/trailing/)
    expect(() => validateAllow([""])).toThrow(/empty/)
    expect(() => validateAllow([null])).toThrow(/strings/)
  })

  it("issues, lists, verifies, and revokes keys with 0600 storage", () => {
    const dir = tempDir()
    try {
      const path = join(dir, "gateway-keys.json")
      const store = new KeyStore(path)
      expect(() => store.issue({ allow: undefined })).toThrow(/explicit array/)
      expect(store.verify({})).toEqual({ ok: false, status: 401, code: "missing_key", enforced: true })
      const record = store.issue({ agent: "opencode", label: "laptop", allow: ["*"] })
      expect(record.key).toMatch(/^vk-[0-9a-f]{32}$/)
      expect(record.id).toMatch(/^GK-/)
      expect(statSync(path).mode & 0o777).toBe(0o600)
      expect(store.verify({ authorization: `Bearer ${record.key}` })).toMatchObject({ ok: true, record: { id: record.id } })
      expect(store.verify({ authorization: `bearer   ${record.key}  ` })).toMatchObject({ ok: true })
      expect(store.verify({ authorization: "Bearer vk-wrong" })).toEqual({ ok: false, status: 401, code: "invalid_key", enforced: true })
      expect(store.verify({ authorization: "Basic abc" })).toEqual({ ok: false, status: 401, code: "missing_key", enforced: true })
      const listed = store.list()
      expect(listed).toHaveLength(1)
      expect("key" in listed[0]!).toBe(false)
      expect(listed[0]!.keyHint).toBe(`${record.key.slice(0, 8)}…`)
      expect(listed[0]!.allow).toEqual(["*"])
      expect(store.counts()).toEqual({ total: 1, active: 1, revoked: 0 })

      expect(store.revoke(record.id)).toBe(true)
      expect(store.revoke(record.id)).toBe(false)
      expect(store.verify({ authorization: `Bearer ${record.key}` })).toMatchObject({ ok: false, code: "invalid_key" })
      // Revoking the last key never falls back to open access.
      expect(store.verify({})).toMatchObject({ ok: false, status: 401 })
      expect(store.counts()).toEqual({ total: 1, active: 0, revoked: 1 })

      const second = store.issue({ agent: "ci", allow: ["deepseek/*"] })
      expect(store.revoke(second.key)).toBe(true)
      expect(new KeyStore(path).list()).toHaveLength(2)
      expect(store.issue({ allow: [] }).allow).toEqual([])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("enforces allow semantics: *, provider/*, exact, and [] deny-all", () => {
    expect(isModelAllowed({ allow: ["*"] }, "zai/glm-5.4")).toBe(true)
    expect(isModelAllowed({ allow: ["opencode-go/*"] }, "opencode-go/deepseek-v4.1-flash")).toBe(true)
    expect(isModelAllowed({ allow: ["opencode-go/*"] }, "opencode-go/")).toBe(true)
    expect(isModelAllowed({ allow: ["opencode-go/*"] }, "commandcode/opencode-go/x")).toBe(false)
    expect(isModelAllowed({ allow: ["commandcode/deepseek/deepseek-v4.1-flash"] }, "commandcode/deepseek/deepseek-v4.1-flash")).toBe(true)
    expect(isModelAllowed({ allow: ["commandcode/deepseek/deepseek-v4.1-flash"] }, "commandcode/deepseek/other")).toBe(false)
    expect(isModelAllowed({ allow: [] }, "zai/glm-5.4")).toBe(false)
    expect(isModelAllowed(undefined, "zai/glm-5.4")).toBe(false)
    expect(bearerOf({ Authorization: "Bearer abc" })).toBe("abc")
    expect(bearerOf({ authorization: "Token abc" })).toBeUndefined()
  })
})

describe("usage logs", () => {
  it("classifies fixed codes", () => {
    expect(USAGE_CODES).toContain("model_not_allowed")
    expect(USAGE_CODES).toContain("client_aborted")
    expect(classifyStatus(200)).toBe("ok")
    expect(classifyStatus(401)).toBe("invalid_key")
    expect(classifyStatus(403)).toBe("model_not_allowed")
    expect(classifyStatus(404)).toBe("model_not_routed")
    expect(classifyStatus(409)).toBe("ambiguous_model")
    expect(classifyStatus(429)).toBe("rate_limited")
    expect(classifyStatus(502)).toBe("upstream_unreachable")
    expect(classifyStatus(503)).toBe("not_configured")
    expect(classifyStatus(502, 401)).toBe("upstream_auth_failed")
    expect(classifyStatus(502, 429)).toBe("rate_limited")
    expect(classifyStatus(502, 500)).toBe("upstream_error")
    expect(classifyStatus(400)).toBe("other")
  })

  it("writes JSONL rows without secrets and aggregates correctly", () => {
    const dir = tempDir()
    try {
      const day1 = Date.UTC(2026, 11, 20, 12, 0, 0)
      const day2 = Date.UTC(2026, 11, 21, 12, 0, 0)
      recordGatewayCall(dir, { kid: "GK-1", agent: "opencode", provider: "deepseek", model: "deepseek-chat", stream: true, status: 200, ms: 100, firstByteMs: 20, inTok: 10, outTok: 5 }, { now: () => day1, pruneSample: 0 })
      recordGatewayCall(dir, { kid: "GK-2", agent: "codex", provider: "deepseek", model: "deepseek-chat", stream: false, status: 200, ms: 300, firstByteMs: 40, inTok: 20, outTok: 10 }, { now: () => day1, pruneSample: 0 })
      recordGatewayCall(dir, { kid: "GK-1", agent: "opencode", provider: "zai", model: "glm-5.4", stream: false, status: 401, ms: 5 }, { now: () => day2, pruneSample: 0 })
      recordGatewayCall(dir, { kid: "GK-1", agent: "opencode", provider: "zai", model: "glm-5.4", stream: false, status: 502, upstreamStatus: 429, ms: 10 }, { now: () => day2, pruneSample: 0 })
      recordGatewayCall(dir, { kid: "GK-1", agent: "opencode", provider: "zai", model: "glm-5.4", stream: true, status: 200, code: "client_aborted", ms: 30 }, { now: () => day2, pruneSample: 0 })
      recordGatewayCall(dir, { kid: "GK-1", agent: "opencode", provider: "zai", model: "glm-5.4", stream: false, status: 403, code: "model_not_allowed", detail: "secret-looking-detail ".repeat(20), ms: 5 }, { now: () => day2, pruneSample: 0 })

      const path = usagePathForDay(dir, dayKey(day1))
      const raw = readFileSync(path, "utf8")
      expect(raw).not.toContain("vk-")
      expect(raw).not.toContain("Authorization")
      expect(raw).toContain('"code":"ok"')
      const row = JSON.parse(raw.trim().split("\n")[0]!) as Record<string, unknown>
      expect(Object.keys(row).sort()).toEqual(["agent", "allowanceMicros", "cacheTok", "code", "firstByteMs", "inTok", "kid", "ms", "model", "outTok", "provider", "stream", "t", "status"].sort())
      expect(row.cacheTok).toBeNull()
      expect(row.allowanceMicros).toBeNull()
      expect(row.kid).toBe("GK-1")

      const summary = readGatewayUsage(dir, { days: 2, now: day2 + 1000 })
      expect(summary.totals.calls).toBe(6)
      expect(summary.totals.ok).toBe(2)
      expect(summary.totals.failed).toBe(4)
      expect(summary.totals.stream).toBe(2)
      expect(summary.totals.inputTokens).toBe(30)
      expect(summary.totals.outputTokens).toBe(15)
      expect(summary.totals.avgMs).toBe(Math.round((100 + 300 + 5 + 10 + 30 + 5) / 6))
      expect(summary.firstByte.p95Ms).toBe(40)
      expect(summary.byCode).toMatchObject({ ok: 2, invalid_key: 1, rate_limited: 1, client_aborted: 1, model_not_allowed: 1 })
      expect(summary.byProvider.find((bucket) => bucket.key === "deepseek")?.calls).toBe(2)
      expect(summary.byAgent.find((bucket) => bucket.key === "opencode")?.calls).toBe(5)
      expect(summary.byModel.find((bucket) => bucket.key === "glm-5.4")?.calls).toBe(4)
      expect(summary.byDay).toHaveLength(2)
      const rowDetail = readUsageDay(dir, dayKey(day2)).find((entry) => entry.code === "model_not_allowed")
      expect(rowDetail?.detail?.length).toBeLessThanOrEqual(120)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("never throws on write failures, skips malformed lines, and prunes old files", () => {
    const dir = tempDir()
    try {
      const blocker = join(dir, "blocker")
      writeFileSync(blocker, "x")
      expect(() => recordGatewayCall(blocker, { status: 200 })).not.toThrow()
      const usageDir = join(dir, "usage")
      mkdirSync(usageDir)
      const now = Date.UTC(2026, 11, 22, 12)
      const oldDay = dayKey(now - 40 * 86_400_000)
      const freshDay = dayKey(now)
      writeFileSync(usagePathForDay(usageDir, oldDay), "{}\n")
      writeFileSync(usagePathForDay(usageDir, freshDay), `${JSON.stringify({ t: now, code: "ok", ms: 1, inTok: null, outTok: null })}\nnot json\n`)
      pruneOldUsage(usageDir, now)
      expect(existsSync(usagePathForDay(usageDir, oldDay))).toBe(false)
      expect(existsSync(usagePathForDay(usageDir, freshDay))).toBe(true)
      const summary = readGatewayUsage(usageDir, { days: 1, now })
      expect(summary.totals.calls).toBe(1)
      expect(readGatewayUsage(usageDir, { days: Number.NaN, now }).days).toBe(7)
      expect(readGatewayUsage(usageDir, { days: 500, now }).days).toBe(90)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("aggregates model allowance micros for the current month", () => {
    const dir = tempDir()
    try {
      const day = Date.UTC(2026, 11, 24, 12)
      recordGatewayCall(dir, { provider: "opencode-go", model: "glm-5.3", status: 200, inTok: 10, outTok: 2, allowanceMicros: 1250 }, { now: () => day, pruneSample: 0 })
      recordGatewayCall(dir, { provider: "opencode-go", model: "glm-5.3", status: 200, inTok: 4, outTok: 1, allowanceMicros: 750 }, { now: () => day, pruneSample: 0 })
      recordGatewayCall(dir, { provider: "opencode-go", model: "deepseek-v4.1-flash", status: 200, inTok: 1, outTok: 1, allowanceMicros: 500 }, { now: () => day, pruneSample: 0 })
      const totals = readModelAllowanceUsage(dir, day)
      expect(totals.get("opencode-go/glm-5.3")).toBe(2000)
      expect(totals.get("opencode-go/deepseek-v4.1-flash")).toBe(500)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("writes and aggregates cost micros while keeping unpriced rows separate", () => {
    const dir = tempDir()
    try {
      const day = Date.UTC(2026, 11, 24, 12)
      const at = (): number => day
      recordGatewayCall(dir, { provider: "deepseek", model: "deepseek-chat", status: 200, ms: 10, inTok: 1000, outTok: 500, cost: { currency: "CNY", amountMicros: 6000 } }, { now: at, pruneSample: 0 })
      recordGatewayCall(dir, { provider: "deepseek", model: "deepseek-chat", status: 200, ms: 10, inTok: 10, outTok: 5, cost: { currency: "USD", amountMicros: 25 } }, { now: at, pruneSample: 0 })
      recordGatewayCall(dir, { provider: "zai", model: "glm-5.4", status: 200, ms: 10, inTok: 1, outTok: 1 }, { now: at, pruneSample: 0 })
      recordGatewayCall(dir, { provider: "deepseek", model: "deepseek-reasoner", status: 502, ms: 5 }, { now: at, pruneSample: 0 })
      // A legacy row written before cost fields existed must read as unpriced.
      appendFileSync(usagePathForDay(dir, dayKey(day)), `${JSON.stringify({ t: day, kid: null, agent: null, provider: "deepseek", model: "deepseek-chat", stream: false, status: 200, code: "ok", ms: 1, firstByteMs: null, inTok: 10, outTok: 2 })}\n`)
      const lines = readFileSync(usagePathForDay(dir, dayKey(day)), "utf8").trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>)
      expect(lines[0]?.cost).toEqual({ currency: "CNY", amountMicros: 6000 })
      expect(lines[2]).not.toHaveProperty("cost")
      expect(lines[4]).not.toHaveProperty("cost")

      const summary = readGatewayUsage(dir, { days: 1, now: day })
      expect(summary.totals).toMatchObject({ calls: 5, costCny: 6000, costUsd: 25, unpriced: 3 })
      expect(summary.byProvider.find((bucket) => bucket.key === "deepseek")).toMatchObject({ calls: 4, costCny: 6000, costUsd: 25, unpriced: 2 })
      expect(summary.byProvider.find((bucket) => bucket.key === "zai")).toMatchObject({ calls: 1, costCny: 0, costUsd: 0, unpriced: 1 })
      expect(summary.byModel.find((bucket) => bucket.key === "deepseek-chat")).toMatchObject({ calls: 3, costCny: 6000, costUsd: 25, unpriced: 1 })
      expect(summary.byModel.find((bucket) => bucket.key === "deepseek-reasoner")).toMatchObject({ calls: 1, unpriced: 1 })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("taps usage from SSE streams across chunk boundaries without throwing", () => {
    const tap = createUsageTap()
    expect(() => tap.push("data: {\"choices\":[{\"delta\":{\"content\":\"hi\"}}]}\n\n")).not.toThrow()
    expect(tap.result()).toEqual({ inputTokens: null, outputTokens: null, cacheTokens: null, allowanceMicros: null })
    tap.push("data: {\"choices\":[],\"usa")
    tap.push("ge\":{\"prompt_tokens\":11,\"completion_tokens\":7,\"prompt_tokens_details\":{\"cached_tokens\":9},\"opencode\":{\"allowance\":0.0015}}}\n\ndata: [DONE]\n\n")
    expect(tap.result()).toEqual({ inputTokens: 11, outputTokens: 7, cacheTokens: 9, allowanceMicros: 1500 })
    tap.push("data: {broken\n")
    expect(tap.result()).toEqual({ inputTokens: 11, outputTokens: 7, cacheTokens: 9, allowanceMicros: 1500 })
  })
})

describe("pricing", () => {
  const FX = { from: "USD", to: "CNY", rate: 7, asOf: "2026-12-20T00:00:00.000Z", source: "manual" }
  const baseBook = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
    provider: "deepseek",
    model: "deepseek-chat",
    currency: "CNY",
    unit: "per_million_tokens",
    base: { input: 2, output: 8 },
    windows: [],
    promotions: [],
    source: "manual",
    verifiedAt: "2026-12-24T00:00:00.000Z",
    version: "v1",
    ...overrides,
  })

  it("prices CNY books with peak/off-peak windows, promotions, and USD FX via @matter/llm-pricing", () => {
    const catalog = new PriceCatalog(parsePricingConfig({
      version: 1,
      fx: FX,
      books: [
        baseBook({
          windows: [{ id: "off-peak", label: "低谷", timezone: "Asia/Shanghai", startMinute: 0, endMinute: 480, multiplier: 0.5 }],
        }),
        baseBook({ provider: "zai", model: "glm-5.4", currency: "USD", base: { input: 1, output: 3 } }),
        baseBook({
          provider: "commandcode",
          model: "promo-model",
          promotions: [{
            id: "promo",
            label: "限时半价",
            startsAt: "2026-12-01T00:00:00.000Z",
            endsAt: "2027-01-01T00:00:00.000Z",
            effect: { kind: "multiplier", value: 0.5 },
            priority: 1,
            source: "manual",
            verifiedAt: "2026-12-01T00:00:00.000Z",
          }],
        }),
      ],
    }))
    expect(catalog.size).toBe(3)
    // 12:00 Asia/Shanghai = 04:00 UTC: outside the 00:00–08:00 off-peak window.
    expect(catalog.costOf("deepseek", "deepseek-chat", 1000, 500, new Date("2026-12-24T04:00:00.000Z")))
      .toEqual({ currency: "CNY", amountMicros: 1000 * 2 + 500 * 8 })
    // 03:00 Asia/Shanghai = 19:00 UTC the previous day: half rates.
    expect(catalog.costOf("deepseek", "deepseek-chat", 1000, 500, new Date("2026-12-23T19:00:00.000Z")))
      .toEqual({ currency: "CNY", amountMicros: 1000 * 1 + 500 * 4 })
    // USD base (1/3) converts to CNY rates (7/21) through the configured FX rate.
    expect(catalog.costOf("zai", "glm-5.4", 1000, 500, new Date("2026-12-24T04:00:00.000Z")))
      .toEqual({ currency: "CNY", amountMicros: 1000 * 7 + 500 * 21 })
    // Active promotion halves base (2/8 → 1/4).
    expect(catalog.costOf("commandcode", "promo-model", 1000, 1000, new Date("2026-12-24T04:00:00.000Z")))
      .toEqual({ currency: "CNY", amountMicros: 1000 * 1 + 1000 * 4 })
  })

  it("prices prompt-cache reads separately from uncached input", () => {
    const catalog = new PriceCatalog(parsePricingConfig({
      version: 1,
      books: [
        baseBook({ model: "cached", base: { input: 10, output: 20, cacheRead: 1 } }),
        baseBook({ model: "uncached", base: { input: 2, output: 8 } }),
      ],
    }))
    const at = new Date("2026-12-24T04:00:00.000Z")
    expect(catalog.costOf("deepseek", "cached", 1000, 500, at, 800))
      .toEqual({ currency: "CNY", amountMicros: 200 * 10 + 800 * 1 + 500 * 20 })
    // Without a cache rate the cached tokens fall back to the input rate.
    expect(catalog.costOf("deepseek", "uncached", 1000, 500, at, 800))
      .toEqual({ currency: "CNY", amountMicros: 1000 * 2 + 500 * 8 })
  })

  it("leaves cost empty on missing price, tokens, unit, or unsupported currency", () => {
    const catalog = new PriceCatalog(parsePricingConfig({
      version: 1,
      books: [
        baseBook(),
        baseBook({ provider: "minimax", model: "MiniMax-M4", currency: "USD", base: { input: 1, output: 2 } }),
        baseBook({ provider: "opencode-go", model: "per-credit", unit: "per_credit", base: { input: 1, output: 1 } }),
        baseBook({ provider: "other", model: "eur-model", currency: "EUR", base: { input: 1, output: 1 } }),
      ],
    }))
    const at = new Date("2026-12-24T04:00:00.000Z")
    expect(catalog.costOf("deepseek", "not-priced", 10, 10, at)).toBeUndefined()
    expect(catalog.costOf("deepseek", "deepseek-chat", null, 10, at)).toBeUndefined()
    expect(catalog.costOf("deepseek", "deepseek-chat", 10, undefined, at)).toBeUndefined()
    expect(catalog.costOf("minimax", "MiniMax-M4", 10, 5, at)).toEqual({ currency: "USD", amountMicros: 10 * 1 + 5 * 2 })
    expect(catalog.costOf("opencode-go", "per-credit", 10, 5, at)).toBeUndefined()
    expect(catalog.costOf("other", "eur-model", 10, 5, at)).toBeUndefined()
    expect(new PriceCatalog().size).toBe(0)
  })

  it("rejects malformed pricing sections and books", () => {
    expect(() => parsePricingConfig({ version: 2, books: [] })).toThrow(/version must be 1/)
    expect(() => parsePricingConfig({ version: 1, books: [], extra: true })).toThrow(/unknown field/)
    expect(() => parsePricingConfig({ version: 1, fx: { ...FX, to: "EUR" }, books: [] })).toThrow(/must be "CNY"/)
    expect(() => parsePricingConfig({ version: 1, books: [baseBook(), baseBook()] })).toThrow(/duplicates/)
    // The two windows overlap only from 05:00 to 10:00 Asia/Shanghai; pin the
    // clock inside that interval so the validation assertion is deterministic.
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date("2026-12-24T00:00:00.000Z"))
      expect(() => parsePricingConfig({
        version: 1,
        books: [baseBook({ windows: [
          { id: "a", label: "A", timezone: "Asia/Shanghai", startMinute: 0, endMinute: 600, multiplier: 0.5 },
          { id: "b", label: "B", timezone: "Asia/Shanghai", startMinute: 300, endMinute: 900, multiplier: 0.5 },
        ] })],
      })).toThrow(/is invalid/)
    } finally {
      vi.useRealTimers()
    }
    expect(() => parseGatewayConfig({ version: 1, pricing: { version: 1, books: [{ provider: "x" }] } })).toThrow(/pricing\.books\[0\]/)
    const config = parseGatewayConfig({ version: 1, pricing: { version: 1, books: [baseBook()] } })
    expect(new PriceCatalog(config.pricing).size).toBe(1)
  })
})
