import { describe, expect, it } from "vitest"
import {
  AgentFailureError,
  classifyAgentFailure,
  isKnownFailureCode,
  normalizeAgentFailure,
  validateFailureTable,
} from "../src/failure.ts"
import type { FailureTable } from "../src/contract.ts"

const TABLE: FailureTable = {
  provider: "fake-agent",
  rules: [
    { providerCode: "rate_limit", code: "RATE_LIMIT", retryable: true, accountFault: "rate-limit" },
    { providerCode: "quota", code: "ACCOUNT_QUOTA", retryable: false, accountFault: "quota" },
    { status: 401, code: "AUTH", retryable: false, accountFault: "auth" },
    { status: 500, code: "HTTP_500", retryable: true },
    { providerCode: "invalid", code: "INVALID_RESPONSE", retryable: false },
  ],
  fallbackCode: "UNKNOWN",
}

describe("failure table", () => {
  it("matches a provider code before a status", () => {
    const classified = classifyAgentFailure(TABLE, {
      code: "HTTP_500",
      message: "upstream failed",
      status: 500,
      providerCode: "rate_limit",
    })

    expect(classified.failure.code).toBe("RATE_LIMIT")
    expect(classified.disposition).toBe("retry")
    expect(classified.rule?.providerCode).toBe("rate_limit")
  })

  it("falls back to UNKNOWN and never retries an unmatched failure", () => {
    const classified = classifyAgentFailure(TABLE, { code: "SOMETHING_NEW", message: "teapot", status: 418 })

    expect(classified.failure.code).toBe("UNKNOWN")
    expect(classified.disposition).toBe("terminal")
    expect(classified.rule).toBeUndefined()
  })

  it("preserves an explicit neutral code that no vendor rule maps", () => {
    const classified = classifyAgentFailure(TABLE, new AgentFailureError({
      code: "EMPTY_RESPONSE",
      message: "no content",
    }))

    expect(classified.failure.code).toBe("EMPTY_RESPONSE")
    expect(classified.disposition).toBe("retry")
  })

  it("normalizes a typed vendor failure", () => {
    const error = new AgentFailureError({
      code: "RATE_LIMIT",
      message: "slow down",
      status: 429,
      providerCode: "rate_limit",
      retryAfterMs: 500,
      requestId: "req-1",
    })

    expect(normalizeAgentFailure(error)).toEqual({
      code: "RATE_LIMIT",
      message: "slow down",
      status: 429,
      providerCode: "rate_limit",
      retryAfterMs: 500,
      requestId: "req-1",
    })
  })

  it("rejects an empty table and a non-UNKNOWN fallback", () => {
    expect(validateFailureTable({ provider: "fake", rules: [], fallbackCode: "UNKNOWN" })).toContain(
      "failure table needs at least one rule",
    )
    expect(validateFailureTable({ ...TABLE, fallbackCode: "AUTH" })).toContain(
      "failure table fallbackCode must be UNKNOWN",
    )
  })

  it("rejects a retryable code that is not a retry choice", () => {
    const errors = validateFailureTable({
      provider: "fake",
      rules: [{ providerCode: "x", code: "AUTH", retryable: true }],
      fallbackCode: "UNKNOWN",
    })

    expect(errors).toContain("failure rule 0: AUTH is not a retry choice")
  })

  it("rejects a rule without a matcher", () => {
    expect(validateFailureTable({
      provider: "fake",
      rules: [{ code: "AUTH", retryable: false }],
      fallbackCode: "UNKNOWN",
    })).toContain("failure rule 0: needs providerCode or status")
  })

  it("recognizes built-in and HTTP failure codes", () => {
    expect(isKnownFailureCode("RATE_LIMIT")).toBe(true)
    expect(isKnownFailureCode("HTTP_503")).toBe(true)
    expect(isKnownFailureCode("NOT_A_CODE")).toBe(false)
  })
})
