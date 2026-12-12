import { describe, expect, it } from "vitest"
import { parseUsageDays, tapStreamUsage, usageDaysFromPoints, usageWindowStart } from "../src/usage.ts"

describe("account usage projection", () => {
  it("turns ledger points into day rows with tokens and cost", () => {
    const days = usageDaysFromPoints([
      { bucket: "2026-12-11", input: 1_000, output: 200, cacheRead: 50, cacheWrite: 5, requests: 3, cost: 1.25, currency: "CNY" },
    ])
    expect(days).toEqual([
      { date: "2026-12-11", cost: 1.25, currency: "CNY", tokens: 1_255, requests: 3 },
    ])
  })

  it("drops days without traffic so the chart keeps its gaps", () => {
    expect(usageDaysFromPoints([
      { bucket: "2026-12-10", input: 0, output: 0, cacheRead: 0, cacheWrite: 0, requests: 0, currency: "CNY" },
      { bucket: "2026-12-11", input: 10, output: 0, cacheRead: 0, cacheWrite: 0, requests: 1, cost: 0, currency: "CNY" },
    ])).toHaveLength(1)
  })

  it("falls back to the ledger currency for mixed buckets", () => {
    const [day] = usageDaysFromPoints([
      { bucket: "2026-12-11", input: 10, output: 0, cacheRead: 0, cacheWrite: 0, requests: 1, currency: "mixed" },
    ])
    expect(day).toMatchObject({ currency: "CNY", cost: 0 })
  })

  it("reads the cached upstream rows and the pre-currency shape", () => {
    expect(parseUsageDays([
      { date: "2026-12-11", cost: 2, currency: "USD", tokens: 10, requests: 1 },
      { date: "2026-12-10", costUsd: 1.5, tokens: 5, requests: 2 },
      { date: 42 },
      null,
    ])).toEqual([
      { date: "2026-12-11", cost: 2, currency: "USD", tokens: 10, requests: 1 },
      { date: "2026-12-10", cost: 1.5, currency: "USD", tokens: 5, requests: 2 },
    ])
  })

  it("rejects a file that is not an array", () => {
    expect(parseUsageDays({ date: "2026-12-11" })).toEqual([])
  })

  it("starts the window far enough back for the heatmap", () => {
    const start = usageWindowStart(new Date("2026-12-12T00:00:00Z"))
    expect(start).toBe("2026-04-27")
  })
})

describe("stream usage tap", () => {
  const usage = { inputTokens: 12, outputTokens: 3, cacheReadTokens: 4 }

  it("reports terminal usage and passes every chunk through", async () => {
    const reported: unknown[] = []
    const chunks = [{ type: "text" }, { type: "usage", usage }, { type: "finish" }]
    const seen: string[] = []
    for await (const chunk of tapStreamUsage(streamOf(chunks), (value) => reported.push(value))) {
      seen.push(chunk.type)
    }
    expect(seen).toEqual(["text", "usage", "finish"])
    expect(reported).toEqual([usage])
  })

  it("reports the last usage when a consumer aborts mid-stream", async () => {
    const reported: unknown[] = []
    const iterator = tapStreamUsage(streamOf([{ type: "usage", usage }, { type: "text" }]), (value) => reported.push(value))
    await iterator.next()
    await iterator.return(undefined)
    expect(reported).toEqual([usage])
  })

  it("stays silent when the stream never reports usage", async () => {
    const reported: unknown[] = []
    for await (const _chunk of tapStreamUsage(streamOf([{ type: "text" }]), (value) => reported.push(value))) {
      // drain
    }
    expect(reported).toEqual([])
  })
})

/** Async iterable over fixed chunks. */
async function* streamOf(chunks: readonly { readonly type: string; readonly usage?: unknown }[]) {
  for (const chunk of chunks) yield chunk as never
}
