import { describe, expect, it } from "vitest"
import { SingleAccountPool } from "../src/pool.ts"
import type { AgentChatRequest } from "../src/contract.ts"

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
