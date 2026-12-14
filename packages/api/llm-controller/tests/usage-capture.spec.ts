import { describe, expect, it } from "vitest"
import { usageInputOf, type SessionUsageEventLike, type SessionUsageLike } from "../src/usage-capture.ts"

const SESSION: SessionUsageLike = {
  requestHeader: () => ({ config: { provider: "qoder-agent", model: "auto" } }),
}

function event(usage: SessionUsageEventLike["data"]["usage"], time = Date.parse("2026-12-13T14:05:00Z")): SessionUsageEventLike {
  return { type: "assistant/message", time, data: { usage } }
}

describe("session usage capture", () => {
  it("attributes committed usage through the request header", () => {
    expect(usageInputOf(SESSION, event({ inputTokens: 10, outputTokens: 2, cacheReadTokens: 4 }))).toEqual({
      provider: "qoder-agent",
      model: "auto",
      hour: "2026-12-13T14",
      attribution: "end",
      unit: "token",
      metered: { input: 10, output: 2, cacheRead: 4, cacheWrite: 0, requests: 1 },
      source: "token-meter",
    })
  })

  it("ignores non-settlement events and empty samples", () => {
    expect(usageInputOf(SESSION, { ...event({ inputTokens: 1 }), type: "assistant/attempt" })).toBeUndefined()
    expect(usageInputOf(SESSION, event(undefined))).toBeUndefined()
    expect(usageInputOf(SESSION, event({}))).toBeUndefined()
  })

  it("ignores a session without a resolved route", () => {
    expect(usageInputOf({ requestHeader: () => undefined }, event({ inputTokens: 1 }))).toBeUndefined()
  })
})
