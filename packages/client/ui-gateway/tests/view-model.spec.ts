import { describe, expect, it } from "vitest"
import {
  actualCostView,
  buildDayBars,
  buildFailureReasons,
  buildHourBars,
  buildModelsView,
  buildOverviewView,
  filterModelGroups,
  formatAllowList,
  formatDateTime,
  formatDuration,
  formatMicros,
  formatQuotaValue,
  formatTokenCount,
  groupVisibilitySummary,
  isDisplayableResetAt,
  isModelHidden,
  modelFlagLines,
  modelPlanAllowance,
  parseAllowList,
  redactErrorMessage,
  toBalanceView,
  toModelView,
  toUsageView,
} from "../src/client/view-model.ts"
import { createTranslator, en, zh } from "../src/client/locale.ts"

const overviewSample = {
  generatedAt: "2026-12-24T00:22:45.753Z",
  providers: [
    {
      provider: "deepseek", displayName: "DeepSeek", kind: "openai", enabled: true, modelCount: 2, availableCount: 1,
      credential: "ready", credentialSource: "env", lastSyncedAt: "2026-12-24T00:12:07.813Z", stale: false,
      baseURL: "https://api.deepseek.com/v1", apiKeyEnv: ["DEEPSEEK_API_KEY"],
    },
    {
      provider: "volcengine", displayName: "火山方舟", kind: "openai", enabled: false, modelCount: 1, availableCount: 0,
      credential: "missing", credentialReason: "not found", stale: true, lastError: "401 unauthorized",
      baseURL: null, apiKeyEnv: [],
    },
  ],
  models: [
    {
      id: "volcengine/ark-code", provider: "volcengine", model: "ark-code", name: "Ark Code", displayName: "Ark Code",
      hidden: false, blocked: true, served: false, selectable: false, providerEnabled: false, inCatalog: true,
      contextWindow: 1024000, maxTokens: 65536,
    },
    {
      id: "deepseek/deepseek-chat", provider: "deepseek", model: "deepseek-chat", name: "DeepSeek Chat", displayName: "DeepSeek Chat",
      hidden: true, blocked: false, alias: "日常", served: true, selectable: false, providerEnabled: true, inCatalog: true,
      contextWindow: 128000, maxTokens: 8192, input: ["text"],
    },
    {
      id: "deepseek/deepseek-reasoner", provider: "deepseek", model: "deepseek-reasoner", name: "DeepSeek Reasoner",
      displayName: "DeepSeek Reasoner", hidden: false, blocked: false, served: true, selectable: true,
      providerEnabled: true, inCatalog: true, contextWindow: 128000,
    },
  ],
  keys: [
    { id: "GK-1", agent: "dsh", label: "dsh-gateway", allow: ["*"], createdAt: "2026-12-23T23:27:33.797Z", keyHint: "vk-ae8fa…" },
    { id: "GK-2", agent: "opencode", label: "old", allow: ["deepseek/*"], createdAt: "2026-12-23T20:21:14.606Z", revokedAt: "2026-12-23T20:23:11.851Z", keyHint: "vk-33486…" },
  ],
  usage: {
    fromDay: "2026-12-24", toDay: "2026-12-24", days: 1,
    totals: {
      calls: 64, ok: 56, failed: 8, stream: 54, inputTokens: 13228035, outputTokens: 113140, msSum: 942973,
      avgMs: 14734, p95Ms: 35501, costCny: 0, costUsd: 4261, unpriced: 59,
    },
    firstByte: { avgMs: 4273, p95Ms: 6710 },
    byCode: { ok: 56, rate_limited: 4, client_aborted: 2, not_configured: 1, upstream_auth_failed: 1 },
    byProvider: [
      { key: "trae-agent", calls: 48, ok: 47, failed: 1, inputTokens: 13214571, outputTokens: 113071, avgMs: 19242, costCny: 0, costUsd: 0, unpriced: 48 },
    ],
    byModel: [
      { key: "deepseek-v4.1-flash-1214", calls: 48, ok: 47, failed: 1, inputTokens: 13214571, outputTokens: 113071, avgMs: 19242, costCny: 0, costUsd: 0, unpriced: 48 },
    ],
    byAgent: [
      { key: "dsh", calls: 64, ok: 56, failed: 8, inputTokens: 13228035, outputTokens: 113140, avgMs: 14734, costCny: 0, costUsd: 4261, unpriced: 59 },
    ],
    byDay: [{ day: "2026-12-24", calls: 64, ok: 56, failed: 8 }],
    byHour: [
      { hour: "2026-12-24T13:00", calls: 10, ok: 9, failed: 1 },
      { hour: "2026-12-24T14:00", calls: 54, ok: 47, failed: 7 },
    ],
  },
  cost: { days: 1, fromDay: "2026-12-24", toDay: "2026-12-24", costCny: 0, costUsd: 4261, unpriced: 59 },
  balance: {
    checkedAt: "2026-12-24T00:22:45.753Z",
    providers: [
      {
        provider: "deepseek", displayName: "DeepSeek", available: true, currency: "CNY", remaining: 47.82,
        windows: [{ id: "CNY", label: "Balance CNY", unit: "money", currency: "CNY", remaining: 47.82 }],
      },
      {
        provider: "volcengine", displayName: "火山方舟", available: false, reason: "no_adapter",
        error: "no balance adapter for provider volcengine", windows: [],
      },
    ],
  },
}

describe("overview view model", () => {
  it("normalizes overview, counts and groups models by provider", () => {
    const view = buildOverviewView(overviewSample)
    expect(view.generatedAt).toBe("2026-12-24T00:22:45.753Z")
    expect(view.providers).toHaveLength(2)
    expect(view.providers[1]).toMatchObject({
      provider: "volcengine", enabled: false, credential: "missing",
      credentialReason: "not found", stale: true, lastError: "401 unauthorized", baseURL: null, apiKeyEnv: [],
    })
    expect(view.providers[1]?.credentialSource).toBeUndefined()
    expect(view.models).toHaveLength(3)
    expect(view.models[0]).toMatchObject({ id: "volcengine/ark-code", blocked: true, contextWindow: 1024000, maxTokens: 65536 })
    expect(view.modelGroups.map(group => group.provider)).toEqual(["deepseek", "volcengine"])
    expect(view.modelGroups[0]?.models.map(model => model.id)).toEqual(["deepseek/deepseek-chat", "deepseek/deepseek-reasoner"])
    expect(view.keys.map(key => key.revoked)).toEqual([false, true])
    expect(view.activeKeyCount).toBe(1)
    expect(view.enabledProviderCount).toBe(1)
    expect(view.cost).toMatchObject({ costCny: 0, costUsd: 4261, unpriced: 59 })
    expect(view.usage.byCode[0]).toEqual({ code: "ok", calls: 56 })
    expect(view.usage.byProvider[0]?.key).toBe("trae-agent")
    expect(view.usage.byHour).toEqual([
      { hour: "2026-12-24T13:00", calls: 10, ok: 9, failed: 1 },
      { hour: "2026-12-24T14:00", calls: 54, ok: 47, failed: 7 },
    ])
    expect(view.balance.providers[1]).toMatchObject({ available: false, reason: "no_adapter", windows: [] })
    expect(view.balance.providers[0]?.windows[0]).toMatchObject({ currency: "CNY", remaining: 47.82 })
  })

  it("filters grouped models by search and provider", () => {
    const view = buildOverviewView(overviewSample)
    expect(filterModelGroups(view.modelGroups, "日常").map(group => group.models[0]?.id)).toEqual(["deepseek/deepseek-chat"])
    expect(filterModelGroups(view.modelGroups, "ark").map(group => group.provider)).toEqual(["volcengine"])
    expect(filterModelGroups(view.modelGroups, "", "deepseek")[0]?.models).toHaveLength(2)
    expect(filterModelGroups(view.modelGroups, "missing")).toEqual([])
  })

  it("renders localized model flag lines for hover summaries and detail dialogs", () => {
    const view = buildOverviewView(overviewSample)
    const model = view.models.find(entry => entry.id === "deepseek/deepseek-chat")
    expect(model).toBeDefined()
    const t = createTranslator()
    expect(modelFlagLines(model!, t)).toEqual([
      "hidden: 是", "blocked: 否", "served: 是", "selectable: 否",
    ])
    expect(modelFlagLines(model!, createTranslator(en))).toEqual([
      "hidden: Yes", "blocked: No", "served: Yes", "selectable: No",
    ])
  })

  it("uses /admin/models rows for serving flags, overlays and catalog filtering", () => {
    const modelsRaw = {
      models: [
        {
          id: "deepseek/deepseek-chat", provider: "deepseek", model: "deepseek-chat", name: "DeepSeek Chat", displayName: "DeepSeek Chat",
          hidden: true, blocked: false, alias: "日常", served: true, selectable: false, providerEnabled: true, inCatalog: true, status: "known",
        },
        {
          id: "deepseek/old-model", provider: "deepseek", model: "old-model", name: "Old", displayName: "Old",
          hidden: false, blocked: false, served: false, selectable: false, providerEnabled: true, inCatalog: false, status: "gone",
        },
      ],
    }
    const models = buildModelsView(modelsRaw)
    expect(models).toHaveLength(1)
    expect(models[0]).toMatchObject({ id: "deepseek/deepseek-chat", hidden: true, alias: "日常", served: true, selectable: false })
    const view = buildOverviewView(overviewSample, modelsRaw)
    expect(view.models).toHaveLength(1)
    expect(view.modelGroups[0]?.models[0]?.served).toBe(true)
  })

  it("tolerates missing or malformed overview fields", () => {
    const view = buildOverviewView(undefined)
    expect(view.providers).toEqual([])
    expect(view.models).toEqual([])
    expect(view.keys).toEqual([])
    expect(view.usage.totals.calls).toBe(0)
    expect(view.usage.byHour).toEqual([])
    expect(view.balance.providers).toEqual([])
  })
})

describe("formatters", () => {
  it("formats integer micros without floating point drift", () => {
    expect(formatMicros(4261, "USD")).toBe("USD 0.00")
    expect(formatMicros(1_250_000, "USD")).toBe("USD 1.25")
    expect(formatMicros(25_333_333, "CNY")).toBe("CNY 25.33")
    expect(formatMicros(0, "CNY")).toBe("CNY 0.00")
    expect(formatMicros(1_000_000_000, "CNY")).toBe("CNY 1,000.00")
    expect(formatMicros(null, "USD")).toBe("—")
    expect(formatMicros(undefined, "")).toBe("—")
  })

  it("formats compact token units up to billions", () => {
    expect(formatTokenCount(0)).toBe("0")
    expect(formatTokenCount(999)).toBe("999")
    expect(formatTokenCount(1_500)).toBe("1.5K")
    expect(formatTokenCount(113_095_905)).toBe("113.1M")
    expect(formatTokenCount(2_777_380)).toBe("2.8M")
    expect(formatTokenCount(999_960_000)).toBe("1B")
    expect(formatTokenCount(1_234_567_890)).toBe("1.2B")
    expect(formatTokenCount(undefined)).toBe("—")
    expect(formatTokenCount(Number.NaN)).toBe("—")
  })

  it("formats durations, timestamps and quota values", () => {
    expect(formatDuration(950)).toBe("950 ms")
    expect(formatDuration(1234)).toBe("1.2 s")
    expect(formatDuration(null)).toBe("—")
    expect(formatDateTime("2026-12-24T00:22:45.753Z")).toBe("2026-12-24 00:22:45")
    expect(formatDateTime("not-a-date")).toBe("—")
    expect(formatDateTime(undefined)).toBe("—")
    expect(formatQuotaValue(47.82, "money", "CNY")).toBe("CNY 47.82")
    expect(formatQuotaValue(99, "percent")).toBe("99%")
    expect(formatQuotaValue(34.9850979268, "credit")).toBe("34.99")
    expect(formatQuotaValue(undefined, "credit")).toBe("—")
  })

  it("redacts key material from error messages", () => {
    expect(redactErrorMessage("bad key vk-0123456789abcdef for Bearer secret-token")).toBe("bad key vk-[redacted] for Bearer [redacted]")
    expect(redactErrorMessage("authorization=vk-1234567890abcdef")).toBe("authorization=[redacted]")
  })
})

describe("allow list parsing and rendering", () => {
  it("parses comma/whitespace patterns, dedupes and allows empty deny-all", () => {
    expect(parseAllowList("*")).toEqual({ ok: true, allow: ["*"] })
    expect(parseAllowList(" *, deepseek/*\nzai/glm-5.3, * ")).toEqual({ ok: true, allow: ["*", "deepseek/*", "zai/glm-5.3"] })
    expect(parseAllowList("   ")).toEqual({ ok: true, allow: [] })
    expect(parseAllowList("foo*bar")).toEqual({ ok: false, reason: "allow-bad-wildcard" })
    expect(parseAllowList("foo/*/bar")).toEqual({ ok: false, reason: "allow-bad-wildcard" })
    expect(formatAllowList([])).toBe("[]")
    expect(formatAllowList(["*", "deepseek/*"])).toBe("*, deepseek/*")
  })
})

describe("group visibility", () => {
  it("treats hidden or blocked as effectively hidden", () => {
    const models = buildModelsView({ models: overviewSample.models })
    expect(isModelHidden({ ...models[0]!, hidden: false, blocked: true })).toBe(true)
    expect(isModelHidden({ ...models[1]!, hidden: true, blocked: false })).toBe(true)
    expect(isModelHidden({ ...models[1]!, hidden: false, blocked: false })).toBe(false)
  })

  it("reports allVisible only when every model is listed", () => {
    const models = buildModelsView({ models: overviewSample.models })
    const group = {
      provider: "deepseek",
      displayName: "DeepSeek",
      models: [
        { ...models[0]!, hidden: false, blocked: false },
        { ...models[1]!, hidden: true, blocked: false },
      ],
    }
    expect(groupVisibilitySummary(group)).toEqual({ allVisible: false, hiddenCount: 1 })
    expect(groupVisibilitySummary({ ...group, models: [group.models[0]!] })).toEqual({ allVisible: true, hiddenCount: 0 })
    expect(groupVisibilitySummary({ ...group, models: [group.models[1]!] })).toEqual({ allVisible: false, hiddenCount: 1 })
    expect(groupVisibilitySummary({ ...group, models: [{ ...group.models[0]!, hidden: false, blocked: true }] }))
      .toEqual({ allVisible: false, hiddenCount: 1 })
    expect(groupVisibilitySummary({ ...group, models: [] })).toEqual({ allVisible: false, hiddenCount: 0 })
  })
})

describe("chart helpers and failure reasons", () => {
  it("computes proportional bar ratios for hours and days", () => {
    const bars = buildHourBars([
      { hour: "2026-12-24T13:00", calls: 2, ok: 2, failed: 0 },
      { hour: "2026-12-24T14:00", calls: 4, ok: 3, failed: 1 },
    ])
    expect(bars.map(bar => bar.ratio)).toEqual([0.5, 1])
    expect(buildHourBars([])).toEqual([])

    const dayBars = buildDayBars([
      { day: "2026-12-23", calls: 2, ok: 2, failed: 0 },
      { day: "2026-12-24", calls: 8, ok: 6, failed: 2 },
    ])
    expect(dayBars.map(bar => bar.ratio)).toEqual([0.25, 1])
    expect(buildDayBars([])).toEqual([])
  })

  it("keeps only failure codes, localizes known ones and falls back to raw codes", () => {
    const byCode = [
      { code: "ok", calls: 56 },
      { code: "rate_limited", calls: 4 },
      { code: "not_configured", calls: 1 },
    ]
    expect(buildFailureReasons(byCode, createTranslator())).toEqual([
      { code: "rate_limited", label: "上游限流", calls: 4 },
      { code: "not_configured", label: "not_configured", calls: 1 },
    ])
    expect(buildFailureReasons([{ code: "ok", calls: 3 }], createTranslator())).toEqual([])
    expect(buildFailureReasons([
      { code: "upstream_auth_failed", calls: 2 },
      { code: "timeout", calls: 1 },
    ], createTranslator(en)).map(reason => reason.label)).toEqual(["Upstream auth failed", "Upstream timeout"])
  })
})

describe("locale dictionaries", () => {
  it("keeps zh and en keys identical and non-empty", () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(zh).sort())
    for (const [key, value] of Object.entries(zh)) expect(value.trim(), key).not.toBe("")
    for (const [key, value] of Object.entries(en)) expect(value.trim(), key).not.toBe("")
  })

  it("interpolates variables and falls back to Chinese copy", () => {
    const t = createTranslator()
    expect(t("models_count", { count: 258 })).toBe("258 个模型")
    expect(t("missing_key")).toBe("missing_key")
    expect(createTranslator({ panel_title: "Gateway" })("panel_title")).toBe("Gateway")
  })
})

describe("actual cost", () => {
  it("prorates plan fees and counts only payg traffic", () => {
    const usage = toUsageView({
      fromDay: "2026-12-24", toDay: "2026-12-30", days: 7,
      totals: { calls: 12, ok: 10, failed: 2, stream: 0, inputTokens: 0, outputTokens: 0, avgMs: 1, p95Ms: 2, costCny: 0, costUsd: 0, unpriced: 0 },
      firstByte: { avgMs: 1, p95Ms: 2 }, byCode: {},
      byProvider: [
        { key: "amr", calls: 10, ok: 10, failed: 0, inputTokens: 0, outputTokens: 0, avgMs: 1, costCny: 0, costUsd: 900_000_000, unpriced: 0 },
        { key: "vercel", calls: 2, ok: 0, failed: 2, inputTokens: 0, outputTokens: 0, avgMs: 1, costCny: 0, costUsd: 2_000_000, unpriced: 1 },
      ],
      byModel: [], byAgent: [], byDay: [], byHour: [],
    })
    const balance = toBalanceView({
      checkedAt: "2026-12-24T00:00:00.000Z",
      fx: { from: "USD", to: "CNY", rate: 7 },
      providers: [
        { provider: "amr", displayName: "AMR", billingMode: "plan", plan: { amount: 10, currency: "USD", interval: "monthly" }, available: true, windows: [] },
        { provider: "vercel", displayName: "Vercel", billingMode: "payg", available: true, windows: [] },
      ],
    })
    const actual = actualCostView(usage, balance)
    const plan = Math.round(Math.round(10 * 1_000_000 * 7 / 30) * 7)
    expect(actual.plan).toBe(plan)
    // Token-priced payg traffic is an estimate and stays out of actual cost.
    expect(actual.api).toBe(0)
    expect(actual.estimate).toBe(14_000_000)
    expect(actual.total).toBe(plan)
    expect(actual.unpricedApi).toBe(1)
    expect(actual.byProvider.vercel).toMatchObject({ estimated: true, reported: false })
  })

  it("charges plan fees for Vercel and reported spend for OpenRouter", () => {
    const usage = toUsageView({
      fromDay: "2026-12-26", toDay: "2027-01-01", days: 7,
      totals: { calls: 12, ok: 10, failed: 2, stream: 0, inputTokens: 0, outputTokens: 0, avgMs: 1, p95Ms: 2, costCny: 0, costUsd: 999_000_000, unpriced: 0 },
      firstByte: { avgMs: 1, p95Ms: 2 }, byCode: {},
      byProvider: [
        { key: "vercel", calls: 10, ok: 10, failed: 0, inputTokens: 0, outputTokens: 0, avgMs: 1, costCny: 0, costUsd: 500_000_000, unpriced: 0 },
        { key: "openrouter", calls: 2, ok: 0, failed: 2, inputTokens: 0, outputTokens: 0, avgMs: 1, costCny: 0, costUsd: 46_000_000, unpriced: 2 },
      ],
      byModel: [], byAgent: [], byDay: [], byHour: [],
    })
    const balance = toBalanceView({
      checkedAt: "2027-01-01T00:00:00.000Z",
      fx: { from: "USD", to: "CNY", rate: 7 },
      providers: [
        { provider: "vercel", displayName: "Vercel", billingMode: "plan", plan: { name: "Token Pass", amount: 5, currency: "USD", interval: "monthly" }, available: true, windows: [] },
        {
          provider: "openrouter", displayName: "OpenRouter", billingMode: "payg", available: true, windows: [],
          spend: [
            { days: 0, currency: "USD", amount: 9.5, scope: "lifetime" },
            { days: 1, currency: "USD", amount: 0, scope: "rolling" },
            { days: 7, currency: "USD", amount: 2.355, scope: "rolling" },
          ],
        },
      ],
    })
    const actual = actualCostView(usage, balance)
    const plan = Math.round(Math.round(5 * 1_000_000 * 7 / 30) * 7)
    const api = Math.round(2_355_000 * 7)
    expect(actual.plan).toBe(plan)
    expect(actual.api).toBe(api)
    // Official API usage is reference only; actual cost stays the prorated plan fee.
    expect(actual.total).toBe(plan)
    expect(actual.unpricedApi).toBe(0)
    expect(actual.byProvider.vercel).toMatchObject({ included: true, amount: plan })
    expect(actual.byProvider.openrouter).toMatchObject({ reported: true, amount: api })
  })

  it("prorates a mid-window subscription only over its active days", () => {
    const usage = toUsageView({
      fromDay: "2026-12-26", toDay: "2027-01-01", days: 7,
      totals: { calls: 0, ok: 0, failed: 0, stream: 0, inputTokens: 0, outputTokens: 0, avgMs: null, p95Ms: null, costCny: 0, costUsd: 0, unpriced: 0 },
      firstByte: { avgMs: null, p95Ms: null }, byCode: {},
      byProvider: [], byModel: [], byAgent: [], byDay: [], byHour: [],
    })
    const balance = toBalanceView({
      checkedAt: "2027-01-01T00:00:00.000Z",
      fx: { from: "USD", to: "CNY", rate: 7 },
      providers: [{
        provider: "amr", displayName: "AMR", billingMode: "plan", available: true, windows: [],
        plan: { amount: 30, currency: "USD", interval: "monthly", subscribedAt: "2026-12-30T00:00:00.000Z" },
      }],
    })
    // Dec 30, 31 and Jan 1 are active inside the 7-day window.
    expect(actualCostView(usage, balance).plan).toBe(21_000_000)
  })
})

describe("model commercial view", () => {
  it("parses price, offer, and resolves plan allowance from the balance plan name", () => {
    const model = toModelView({
      id: "opencode-go/glm-5.3",
      provider: "opencode-go",
      model: "glm-5.3",
      name: "GLM-5.3",
      input: ["text"],
      reasoning_efforts: { low: "low", high: "high" },
      tool_call: true,
      commercial: {
        price: {
          currency: "CNY", unit: "per_million_tokens", input: 9.33, output: 29.33, cacheRead: 1.73, source: "price-book",
          windows: [{ label: "Peak", multiplier: 2 }],
        },
        offer: {
          featured: true,
          planLimits: { go: 200, "go-plus": 400 },
          planUnit: "allowance_usd",
          peakWindows: [{ label: "工作日 01:00–04:00 UTC", multiplier: 2 }],
          listPriceMultiplier: 2,
        },
        allowanceUsedMicros: 12_300_000,
      },
    })
    expect(model.commercial?.price).toMatchObject({ currency: "CNY", unit: "per_million_tokens", input: 9.33, output: 29.33, cacheRead: 1.73 })
    expect(model.reasoningEfforts).toEqual(["low", "high"])
    expect(model.commercial?.offer).toMatchObject({ featured: true, planLimits: { go: 200, "go-plus": 400 } })
    const balance = toBalanceView({
      checkedAt: "2027-01-01T00:00:00.000Z",
      providers: [{
        provider: "opencode-go", displayName: "OpenCode Go", billingMode: "plan",
        plan: { name: "Go", amount: 10, currency: "USD", interval: "monthly" }, available: true, windows: [],
      }],
    })
    expect(modelPlanAllowance(model, balance.providers[0])).toEqual({
      planKey: "go", amount: 200, unit: "allowance_usd", usedMicros: 12_300_000,
    })
    const vercel = toModelView({
      id: "vercel/deepseek/deepseek-v4.1-flash", provider: "vercel", model: "deepseek/deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash",
      commercial: { offer: { tokenPass: true, planLimits: { "token-pass": 50, "token-pass-plus": 100 }, planUnit: "list_price_usd", listPriceMultiplier: 2 } },
    })
    const vercelBalance = toBalanceView({
      checkedAt: "2027-01-01T00:00:00.000Z",
      providers: [{ provider: "vercel", displayName: "Vercel", billingMode: "plan", plan: { name: "Token Pass Plus" }, available: true, windows: [] }],
    })
    expect(modelPlanAllowance(vercel, vercelBalance.providers[0])).toEqual({
      planKey: "token-pass-plus", amount: 100, unit: "list_price_usd",
    })
    const cc = toModelView({
      id: "commandcode/x/y", provider: "commandcode", model: "x/y", name: "Model Y",
      commercial: { offer: { minimumPlan: "individual-pro", notice: "shared capacity", zdr: true, free: true } },
    })
    expect(cc.commercial?.offer).toMatchObject({
      minimumPlan: "individual-pro", notice: "shared capacity", zdr: true, free: true,
    })
  })
})

describe("quota reset formatting", () => {
  it("hides epoch, invalid and pre-1971 reset sentinels", () => {
    expect(isDisplayableResetAt(0)).toBe(false)
    expect(isDisplayableResetAt("0")).toBe(false)
    expect(isDisplayableResetAt("1970-01-01T00:00:00.000Z")).toBe(false)
    expect(isDisplayableResetAt("1970-06-01T00:00:00.000Z")).toBe(false)
    expect(isDisplayableResetAt("not-a-date")).toBe(false)
    expect(isDisplayableResetAt(Number.NaN)).toBe(false)
    expect(isDisplayableResetAt(undefined)).toBe(false)
    expect(isDisplayableResetAt("2026-12-25T00:00:00.000Z")).toBe(true)
  })
})
