import { describe, expect, it } from "vitest"
import { tokenPressureOf, type TokenMeterLike } from "../src/token-meter.ts"

const SESSION = { id: "session-1" }

const METER: TokenMeterLike = {
  contextPressure(session) {
    expect(session).toBe(SESSION)
    return { pressureTokens: 1_200, contextWindow: 128_000 }
  },
  measure(session) {
    expect(session).toBe(SESSION)
    return { totalTokens: 1_350, surfaceTokens: 1_200 }
  },
}

describe("token meter bridge", () => {
  it("reads pressure for a resident session", () => {
    const agents = { get: (id: string) => id === SESSION.id ? { session: SESSION } : undefined }

    expect(tokenPressureOf(METER, agents, SESSION.id)).toEqual({
      sessionId: "session-1",
      pressureTokens: 1_200,
      contextWindow: 128_000,
      totalTokens: 1_350,
      surfaceTokens: 1_200,
    })
  })

  it("omits optional pressure when the meter has no provider sample", () => {
    const meter: TokenMeterLike = {
      contextPressure: () => ({}),
      measure: () => ({ totalTokens: 40, surfaceTokens: 40 }),
    }

    expect(tokenPressureOf(meter, { get: () => ({ session: SESSION }) }, SESSION.id)).toEqual({
      sessionId: "session-1",
      totalTokens: 40,
      surfaceTokens: 40,
    })
  })

  it("returns undefined when no agent is resident", () => {
    expect(tokenPressureOf(METER, { get: () => undefined }, SESSION.id)).toBeUndefined()
    expect(tokenPressureOf(METER, undefined, SESSION.id)).toBeUndefined()
  })
})
