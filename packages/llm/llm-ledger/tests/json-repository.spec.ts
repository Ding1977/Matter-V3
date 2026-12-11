import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { JsonLedgerRepository } from "../src/json-repository.ts"

describe("json ledger repository", () => {
  it("round-trips usage, balances, and session watermarks", () => {
    const dir = mkdtempSync(join(tmpdir(), "dsh-ledger-"))
    try {
      const path = join(dir, "ledger.json")
      const ledger = new JsonLedgerRepository(path)
      const row = {
        provider: "deepseek",
        model: "deepseek-v4-pro",
        hour: "2026-12-10T01",
        attribution: "start" as const,
        unit: "token" as const,
        metered: { input: 1_000, output: 100 },
        cost: { amount: 1.5, currency: "CNY", precision: "estimated" as const },
        pricingRef: "v1",
        source: "token-meter" as const,
      }
      ledger.recordUsage(row)
      ledger.journalUsage({ sessionId: "s1", seq: 1, row })
      ledger.recordBalance({
        provider: "deepseek",
        scope: "account",
        unit: "money",
        quotaRemaining: 12,
        currency: "CNY",
        fetchedAt: "2026-12-10T00:00:00.000Z",
        stale: false,
      })

      const reopened = new JsonLedgerRepository(path)
      expect(reopened.listUsage()).toHaveLength(1)
      expect(reopened.listBalances("deepseek")[0]?.quotaRemaining).toBe(12)
      expect(reopened.journalUsage({ sessionId: "s1", seq: 1, row })).toEqual({ recorded: false, reason: "duplicate" })
      expect(reopened.journalUsage({ sessionId: "s1", seq: 2, row }).recorded).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
