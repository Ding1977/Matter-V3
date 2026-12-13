import { describe, expect, it } from "vitest"
import { RotatingAccountPool, SingleAccountPool, type RotatingAccountPoolOptions } from "../src/pool.ts"
import type { AgentChatRequest, AgentQuotaWindow } from "../src/contract.ts"

describe("SingleAccountPool", () => {
  it("exposes one account and records the latest outcome", async () => {
    const account = { id: "a", label: "A" }
    const pool = new SingleAccountPool({ account })

    expect(pool.size).toBe(1)
    expect(pool.accounts()).toEqual([account])
    await expect(pool.acquire({} as AgentChatRequest)).resolves.toEqual(account)
    pool.report(account, { ok: false, failure: { code: "RATE_LIMIT", message: "slow" } })
    expect(pool.lastOutcome).toEqual({ ok: false, failure: { code: "RATE_LIMIT", message: "slow" } })
    pool.release(account)
  })
})

describe("RotatingAccountPool", () => {
  const a = { id: "a", label: "A" }
  const b = { id: "b", label: "B" }

  function poolOf(options: Partial<RotatingAccountPoolOptions> = {}) {
    let now = 1_000
    const pool = new RotatingAccountPool({
      accounts: [a, b],
      now: () => now,
      rateLimitCooldownMs: 1_000,
      authCooldownMs: 60_000,
      quotaCooldownMs: 5_000,
      ...options,
    })
    return { pool, advance: (ms: number) => { now += ms } }
  }

  it("rotates to the least recently used account", async () => {
    const { pool, advance } = poolOf()
    await expect(pool.acquire({} as AgentChatRequest)).resolves.toEqual(a)
    pool.release(a)
    advance(1)
    await expect(pool.acquire({} as AgentChatRequest)).resolves.toEqual(b)
    pool.release(b)
    advance(1)
    await expect(pool.acquire({} as AgentChatRequest)).resolves.toEqual(a)
  })

  it("keeps one session on its first account until that account fails", async () => {
    const { pool, advance } = poolOf()
    const request = { sessionId: "s-1" } as AgentChatRequest
    await expect(pool.acquire(request)).resolves.toEqual(a)
    pool.release(a)
    advance(1)
    await expect(pool.acquire(request)).resolves.toEqual(a)

    pool.report(a, { ok: false, failure: { code: "RATE_LIMIT", message: "slow" } })
    advance(1)
    await expect(pool.acquire(request)).resolves.toEqual(b)
  })

  it("cools a rate-limited account down before selecting it again", async () => {
    const { pool, advance } = poolOf()
    await expect(pool.acquire({} as AgentChatRequest)).resolves.toEqual(a)
    pool.release(a)
    pool.report(a, { ok: false, failure: { code: "RATE_LIMIT", message: "slow" } })
    advance(1)
    await expect(pool.acquire({} as AgentChatRequest)).resolves.toEqual(b)
    pool.release(b)
    advance(2_000)
    await expect(pool.acquire({} as AgentChatRequest)).resolves.toEqual(a)
  })

  it("uses the provider retry-after delay for cooldown", async () => {
    const { pool, advance } = poolOf({ rateLimitCooldownMs: 1_000, maxCooldownMs: 60_000 })
    pool.report(a, { ok: false, failure: { code: "RATE_LIMIT", message: "slow", retryAfterMs: 5_000 } })
    advance(4_999)
    await expect(pool.acquire({} as AgentChatRequest)).resolves.toEqual(b)
    pool.report(b, { ok: false, failure: { code: "RATE_LIMIT", message: "slow" } })
    advance(2)
    await expect(pool.acquire({} as AgentChatRequest)).resolves.toEqual(a)
  })

  it("prefers the account with the most remaining quota", async () => {
    const { pool } = poolOf({
      quota: async (account): Promise<readonly AgentQuotaWindow[]> => [{
        id: "q",
        label: "Q",
        unit: "credits",
        used: account.id === "a" ? 9 : 1,
        limit: 10,
      }],
    })
    await expect(pool.acquire({} as AgentChatRequest)).resolves.toEqual(b)
  })

  it("skips an exhausted account and fails with QUOTA when all are exhausted", async () => {
    const { pool } = poolOf({
      quota: async (account): Promise<readonly AgentQuotaWindow[]> => [{
        id: "q",
        label: "Q",
        unit: "credits",
        used: account.id === "a" ? 10 : 1,
        limit: 10,
      }],
    })
    await expect(pool.acquire({} as AgentChatRequest)).resolves.toEqual(b)

    const exhausted = poolOf({
      quota: async (): Promise<readonly AgentQuotaWindow[]> => [{ id: "q", label: "Q", unit: "credits", used: 10, limit: 10 }],
    }).pool
    await expect(exhausted.acquire({} as AgentChatRequest)).rejects.toMatchObject({
      failure: { code: "QUOTA" },
    })
  })

  it("refreshes quota after its reset time passes", async () => {
    let used = 10
    const { pool, advance } = poolOf({
      accounts: [a],
      quotaTtlMs: 60_000,
      quota: async (): Promise<readonly AgentQuotaWindow[]> => [{
        id: "q",
        label: "Q",
        unit: "credits",
        used,
        limit: 10,
        resetsAt: new Date(1_500).toISOString(),
      }],
    })
    await expect(pool.acquire({} as AgentChatRequest)).rejects.toMatchObject({ failure: { code: "QUOTA" } })
    used = 0
    advance(1_000)
    await expect(pool.acquire({} as AgentChatRequest)).resolves.toEqual(a)
  })

  it("falls back to rotation when quota is unknown", async () => {
    const { pool, advance } = poolOf({ quota: async (): Promise<readonly AgentQuotaWindow[]> => [] })
    await expect(pool.acquire({} as AgentChatRequest)).resolves.toEqual(a)
    pool.release(a)
    advance(1)
    await expect(pool.acquire({} as AgentChatRequest)).resolves.toEqual(b)
  })

  it("does not exceed the cooldown cap for provider delays", async () => {
    const { pool, advance } = poolOf({ rateLimitCooldownMs: 1_000, maxCooldownMs: 2_000 })
    pool.report(a, { ok: false, failure: { code: "RATE_LIMIT", message: "slow", retryAfterMs: 60_000 } })
    advance(2_001)
    await expect(pool.acquire({} as AgentChatRequest)).resolves.toEqual(a)
  })
})
