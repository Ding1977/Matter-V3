import { describe, expect, it } from "vitest"
import {
  commandcodeBalance,
  deepseekBalance,
  minimaxBalance,
  opencodeBalance,
  opencodeGoBalance,
  zaiBalance,
} from "../src/adapters.ts"
import { dueProviders, fetchBalance, nextRefreshAt, refreshAllBalances } from "../src/fetch.ts"
import type { BalanceCredential, BalanceDeps } from "../src/types.ts"

const credential: BalanceCredential = { resolve: async () => "key" }
const now = new Date("2026-12-10T12:00:00.000Z")

function deps(fetcher: typeof globalThis.fetch): BalanceDeps {
  return { fetch: fetcher, credential, now: () => now }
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

  it("parses OpenCode percentage windows", () => {
    const windows = opencodeBalance().parse({
      usage: {
        rolling: { percent: 40, resetsAt: "2026-12-10T17:00:00.000Z" },
        weekly: { percent: 10, resetsAt: "2026-12-15T00:00:00.000Z" },
        monthly: { percent: 0 },
      },
    })
    expect(windows.map((window) => window.id)).toEqual(["5h", "week", "month"])
    expect(windows[0]?.quotaRemaining).toBe(60)
    expect(windows[2]?.resetAt).toBeUndefined()
    expect(opencodeGoBalance().provider).toBe("opencode-go")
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
    expect(windows[0]?.unit).toBe("percent")
    expect(windows[0]?.quotaRemaining).toBe(80)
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
