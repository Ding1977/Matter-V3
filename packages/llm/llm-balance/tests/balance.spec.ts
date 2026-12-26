import { describe, expect, it } from "vitest"
import {
  commandcodeBalance,
  deepseekBalance,
  minimaxBalance,
  opencodeBalance,
  opencodeGoBalance,
  openrouterBalance,
  zaiBalance,
} from "../src/adapters.ts"
import { dueProviders, fetchBalance, nextRefreshAt, refreshAllBalances, type BalanceFetchDeps } from "../src/fetch.ts"
import type { BalanceCredential } from "../src/types.ts"

const credential: BalanceCredential = { resolve: async () => "key" }
const now = new Date("2026-12-10T12:00:00.000Z")

function deps(
  fetcher: typeof globalThis.fetch,
  delay: (milliseconds: number) => Promise<void> = () => Promise.resolve(),
): BalanceFetchDeps {
  return { fetch: fetcher, credential, now: () => now, delay }
}

describe("balance adapters", () => {
  it("parses DeepSeek money windows", () => {
    const windows = deepseekBalance().parse({
      is_available: true,
      balance_infos: [{ currency: "CNY", total_balance: "12.50", granted_balance: "0", topped_up_balance: "12.50" }],
    })
    expect(windows).toEqual([{ id: "CNY", label: "Balance CNY", unit: "money", quotaRemaining: 12.5, currency: "CNY", raw: expect.anything() }])
  })

  it("rejects a DeepSeek payload with no usable entries", () => {
    expect(() => deepseekBalance().parse({ balance_infos: [{ currency: "CNY" }] })).toThrow(/no usable/)
  })

  it("parses an OpenRouter USD credits window", () => {
    const adapter = openrouterBalance()
    expect(adapter).toMatchObject({
      id: "openrouter-balance",
      provider: "openrouter",
      credentialRef: "OPENROUTER_API_KEY",
      url: "https://openrouter.ai/api/v1/credits",
    })
    const windows = adapter.parse({ data: { total_credits: 10, total_usage: 6.564718849 } })
    expect(windows).toHaveLength(1)
    expect(windows[0]).toMatchObject({
      id: "USD",
      label: "Balance USD",
      unit: "money",
      currency: "USD",
      quotaTotal: 10,
      quotaUsed: 6.564718849,
    })
    expect(windows[0]?.quotaRemaining).toBeCloseTo(3.435281151, 9)
  })

  it("parses numeric strings and clamps OpenRouter remaining at zero", () => {
    const windows = openrouterBalance().parse({ data: { total_credits: "10", total_usage: "6.5" } })
    expect(windows[0]).toMatchObject({ quotaTotal: 10, quotaUsed: 6.5, quotaRemaining: 3.5 })
    expect(openrouterBalance().parse({ data: { total_credits: 5, total_usage: 8 } })[0]).toMatchObject({
      quotaTotal: 5,
      quotaUsed: 8,
      quotaRemaining: 0,
    })
  })

  it("rejects malformed OpenRouter payloads", () => {
    expect(() => openrouterBalance().parse({})).toThrow(/openrouter balance: missing data/)
    expect(() => openrouterBalance().parse({ data: {} })).toThrow(/openrouter balance: missing data\.total_credits/)
    expect(() => openrouterBalance().parse({ data: { total_credits: 10 } })).toThrow(/openrouter balance: missing data\.total_usage/)
    expect(() => openrouterBalance().parse({ data: { total_credits: "n/a", total_usage: 1 } })).toThrow(/openrouter balance/)
    expect(() => openrouterBalance().parse({ data: { total_credits: 1, total_usage: Number.POSITIVE_INFINITY } })).toThrow(/openrouter balance/)
  })

  it("parses OpenCode percentage windows", () => {
    const windows = opencodeBalance().parse({
      usage: {
        rolling: { percent: 40, resetsAt: "2026-12-10T17:00:00.000Z" },
        weekly: { percent: 10, resetsAt: "2026-12-15T00:00:00.000Z" },
        monthly: { percent: 0 },
      },
    })
    expect(windows.map((window) => window.id)).toEqual(["5h", "week", "month"])
    expect(windows.map((window) => window.unit)).toEqual(["percent", "percent", "percent"])
    expect(windows.map((window) => window.quotaTotal)).toEqual([100, 100, 100])
    expect(windows.map((window) => window.quotaUsed)).toEqual([40, 10, 0])
    expect(windows.map((window) => window.quotaRemaining)).toEqual([60, 90, 100])
    expect(windows[2]?.resetAt).toBeUndefined()
    expect(opencodeGoBalance().provider).toBe("opencode-go")
  })

  it("clamps OpenCode percentages and skips windows without a usable percent", () => {
    const windows = opencodeBalance().parse({
      usage: {
        rolling: { percent: 150, resetsAt: "2026-12-10T17:00:00.000Z" },
        weekly: { percent: -20 },
        monthly: { status: "ok" },
      },
    })
    expect(windows.map((window) => window.id)).toEqual(["5h", "week"])
    expect(windows[0]).toMatchObject({ unit: "percent", quotaTotal: 100, quotaUsed: 100, quotaRemaining: 0 })
    expect(windows[1]).toMatchObject({ unit: "percent", quotaTotal: 100, quotaUsed: 0, quotaRemaining: 100 })
    expect(() => opencodeBalance().parse({
      usage: { rolling: { percent: "n/a" }, weekly: {}, monthly: { percent: Number.NaN } },
    })).toThrow(/no usage window has percent/)
  })

  it("parses CommandCode credits and windows", () => {
    const windows = commandcodeBalance().parse({
      credits: { monthlyCredits: 50 },
      windowLimits: {
        fiveHour: { cap: 100, used: 20, resetAt: "2026-12-10T17:00:00.000Z" },
        weekly: { cap: 500, used: 100 },
      },
    })
    expect(windows[0]).toMatchObject({ id: "month", unit: "credit", quotaRemaining: 50 })
    expect(windows[1]).toMatchObject({ id: "5h", quotaTotal: 100, quotaUsed: 20, quotaRemaining: 80 })
  })

  it("adds the plan's monthly total to the CommandCode month window", () => {
    const adapter = commandcodeBalance()
    const windows = adapter.parse({ credits: { monthlyCredits: 41.2 } })
    const merged = adapter.refine?.merge(windows, { data: { planId: "individual-goat" } })
    expect(merged?.[0]).toMatchObject({ id: "month", quotaRemaining: 41.2, quotaTotal: 70 })
  })

  it("keeps the CommandCode month amount without a usable plan total", () => {
    const adapter = commandcodeBalance()
    const windows = adapter.parse({ credits: { monthlyCredits: 41.2 } })
    expect(adapter.refine?.merge(windows, {})).toEqual(windows)
    expect(adapter.refine?.merge(windows, { data: { planId: "individual-new" } })).toEqual(windows)
    expect(adapter.refine?.merge(windows, { data: { planId: "individual-go" } })).toEqual(windows)
  })

  it("parses Z.ai quota windows", () => {
    const windows = zaiBalance().parse({
      code: 200,
      data: { limits: [{ unit: 3, usage: 100, currentValue: 10, remaining: 90, nextResetTime: 1_766_000_000_000 }] },
    })
    expect(windows[0]).toMatchObject({ id: "5h", unit: "credit", quotaTotal: 100, quotaUsed: 10, quotaRemaining: 90 })
  })

  it("parses MiniMax token-plan percentages", () => {
    const windows = minimaxBalance().parse({
      base_resp: { status_code: 0 },
      model_remains: [{ model_name: "general", current_interval_remaining_percent: 80, current_weekly_remaining_percent: 60 }],
    })
    expect(windows.map((window) => window.id)).toEqual(["5h", "week"])
    expect(windows.map((window) => window.unit)).toEqual(["percent", "percent"])
    expect(windows.map((window) => window.quotaTotal)).toEqual([100, 100])
    expect(windows.map((window) => window.quotaUsed)).toEqual([20, 40])
    expect(windows.map((window) => window.quotaRemaining)).toEqual([80, 60])
    const clamped = minimaxBalance().parse({
      base_resp: { status_code: 0 },
      model_remains: [{ model_name: "general", current_interval_remaining_percent: 130, current_weekly_remaining_percent: -10 }],
    })
    expect(clamped.map((window) => window.quotaUsed)).toEqual([0, 100])
  })

  it("throws on malformed payloads", () => {
    expect(() => deepseekBalance().parse({})).toThrow()
    expect(() => opencodeBalance().parse({})).toThrow()
    expect(() => zaiBalance().parse({})).toThrow()
    expect(() => minimaxBalance().parse({})).toThrow()
  })
})

describe("balance fetch", () => {
  it("maps HTTP failures to graded kinds", async () => {
    const auth = await fetchBalance(deepseekBalance(), deps(async () => new Response("{}", { status: 401 })))
    const quota = await fetchBalance(deepseekBalance(), deps(async () => new Response("{}", { status: 402 })))
    const changed = await fetchBalance(deepseekBalance(), deps(async () => new Response("{}", { status: 500 })))
    const network = await fetchBalance(deepseekBalance(), deps(async () => {
      throw new Error("offline")
    }))
    expect(auth).toMatchObject({ ok: false, errorKind: "auth" })
    expect(quota).toMatchObject({ ok: false, errorKind: "quota" })
    expect(changed).toMatchObject({ ok: false, errorKind: "upstream-changed" })
    expect(network).toMatchObject({ ok: false, errorKind: "network" })
  })

  it("retries a transient fetch failure and succeeds on the second attempt", async () => {
    const delays: number[] = []
    let calls = 0
    const result = await fetchBalance(deepseekBalance(), deps(async () => {
      calls += 1
      if (calls === 1) throw new TypeError("fetch failed")
      return new Response(JSON.stringify({ balance_infos: [{ currency: "CNY", total_balance: "3" }] }), { status: 200 })
    }, (milliseconds) => {
      delays.push(milliseconds)
      return Promise.resolve()
    }))
    expect(result).toMatchObject({ ok: true, provider: "deepseek" })
    expect(calls).toBe(2)
    expect(delays).toEqual([250])
  })

  it("returns a network error after three failed attempts", async () => {
    const delays: number[] = []
    let calls = 0
    const result = await fetchBalance(deepseekBalance(), deps(async () => {
      calls += 1
      throw new TypeError("fetch failed")
    }, (milliseconds) => {
      delays.push(milliseconds)
      return Promise.resolve()
    }))
    expect(result).toMatchObject({ ok: false, provider: "deepseek", errorKind: "network", message: "fetch failed" })
    expect(calls).toBe(3)
    expect(delays).toEqual([250, 600])
  })

  it("does not retry HTTP 4xx responses or aborted calls", async () => {
    let calls = 0
    const unauthorized = await fetchBalance(deepseekBalance(), deps(async () => {
      calls += 1
      return new Response("{}", { status: 401 })
    }))
    expect(unauthorized).toMatchObject({ ok: false, errorKind: "auth" })
    expect(calls).toBe(1)

    calls = 0
    const controller = new AbortController()
    controller.abort()
    const aborted = await fetchBalance(deepseekBalance(), {
      ...deps(async () => {
        calls += 1
        throw new TypeError("fetch failed")
      }),
      signal: controller.signal,
    })
    expect(aborted).toMatchObject({ ok: false, errorKind: "network" })
    expect(calls).toBe(1)
  })

  it("retries HTTP 5xx responses and succeeds", async () => {
    const delays: number[] = []
    let calls = 0
    const result = await fetchBalance(deepseekBalance(), deps(async () => {
      calls += 1
      if (calls < 3) return new Response("{}", { status: 503 })
      return new Response(JSON.stringify({ balance_infos: [{ currency: "CNY", total_balance: "3" }] }), { status: 200 })
    }, (milliseconds) => {
      delays.push(milliseconds)
      return Promise.resolve()
    }))
    expect(result).toMatchObject({ ok: true, provider: "deepseek" })
    expect(calls).toBe(3)
    expect(delays).toEqual([250, 600])
  })

  it("returns windows on success and keeps other providers running", async () => {
    const fetcher = async (input: string | URL | Request) => new Response(JSON.stringify(String(input).includes("deepseek")
      ? { balance_infos: [{ currency: "CNY", total_balance: "3" }] }
      : { usage: { rolling: { percent: 10 } } }), { status: 200 })
    const results = await refreshAllBalances([deepseekBalance(), opencodeBalance()], deps(fetcher))
    expect(results[0]?.ok).toBe(true)
    expect(results[1]?.ok).toBe(true)
  })

  it("merges a follow-up read and keeps the parsed windows when it fails", async () => {
    const credits = async () => new Response(JSON.stringify({ credits: { monthlyCredits: 41.2 } }), { status: 200 })
    const answered = await fetchBalance(commandcodeBalance(), deps(async (input: string | URL | Request) => (
      String(input).includes("subscriptions")
        ? new Response(JSON.stringify({ data: { planId: "individual-goat" } }), { status: 200 })
        : credits()
    )))
    expect(answered).toMatchObject({ ok: true, windows: [{ id: "month", quotaRemaining: 41.2, quotaTotal: 70 }] })
    const refused = await fetchBalance(commandcodeBalance(), deps(async (input: string | URL | Request) => (
      String(input).includes("subscriptions") ? new Response("{}", { status: 404 }) : credits()
    )))
    expect(refused).toMatchObject({ ok: true, windows: [{ id: "month", quotaRemaining: 41.2 }] })
    const offline = await fetchBalance(commandcodeBalance(), deps(async (input: string | URL | Request) => {
      if (String(input).includes("subscriptions")) throw new Error("offline")
      return credits()
    }))
    expect(offline).toMatchObject({ ok: true, windows: [{ id: "month", quotaRemaining: 41.2 }] })
  })

  it("reports a missing credential as auth without fetching", async () => {
    let called = false
    const result = await fetchBalance(deepseekBalance(), {
      ...deps(async () => {
        called = true
        return new Response("{}")
      }),
      credential: { resolve: async () => undefined },
    })
    expect(result).toMatchObject({ ok: false, errorKind: "auth" })
    expect(called).toBe(false)
  })
})

describe("refresh plan", () => {
  it("uses the fast and slow intervals", () => {
    const fast = nextRefreshAt("2026-12-10T11:55:00.000Z", "fast", now)
    const slow = nextRefreshAt("2026-12-10T11:55:00.000Z", "slow", now)
    expect(fast.toISOString()).toBe("2026-12-10T12:05:00.000Z")
    expect(slow.toISOString()).toBe("2026-12-10T12:55:00.000Z")
  })

  it("returns providers whose interval elapsed", () => {
    const due = dueProviders(
      [
        { provider: "deepseek", fetchedAt: "2026-12-10T10:30:00.000Z" },
        { provider: "opencode", fetchedAt: "2026-12-10T11:55:00.000Z" },
      ],
      { fastProviders: ["opencode"], now },
    )
    expect(due).toEqual(["deepseek"])
  })
})
