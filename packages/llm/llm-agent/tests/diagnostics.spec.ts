import { describe, expect, it } from "vitest"
import { AgentDiagnosticSink, redactSecrets } from "../src/diagnostics.ts"

describe("agent diagnostics", () => {
  it("retains a bounded snapshot with the route and timestamp", () => {
    const sink = new AgentDiagnosticSink({ now: () => new Date("2026-12-13T00:00:00.000Z"), limit: 2 })
    sink.add("warn", "catalog-empty", "no models", "qoder-agent")
    sink.add("error", "credential-missing", "no credential", "trae-agent")
    sink.add("info", "quota-failed", "quota unavailable", "workbuddy-agent")

    expect(sink.list()).toEqual([
      {
        level: "error",
        code: "credential-missing",
        message: "no credential",
        provider: "trae-agent",
        at: "2026-12-13T00:00:00.000Z",
      },
      {
        level: "info",
        code: "quota-failed",
        message: "quota unavailable",
        provider: "workbuddy-agent",
        at: "2026-12-13T00:00:00.000Z",
      },
    ])
  })

  it("redacts every occurrence of a known secret", () => {
    expect(redactSecrets("token abcdef and abcdef", ["abcdef", "x"])).toBe("token [redacted] and [redacted]")
  })
})
