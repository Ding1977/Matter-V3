import { describe, expect, it } from "vitest"
import { priceBookVersion } from "../src/version.ts"
import { priceBookWarnings } from "../src/validate.ts"
import type { PriceBook } from "../src/types.ts"

function book(overrides: Partial<Omit<PriceBook, "version">> = {}): PriceBook {
  const draft: Omit<PriceBook, "version"> = {
    provider: "deepseek",
    model: "m",
    currency: "CNY",
    unit: "per_million_tokens",
    base: { input: 4, output: 12 },
    windows: [],
    promotions: [],
    source: "manual",
    verifiedAt: "2026-12-10T00:00:00.000Z",
    ...overrides,
  }
  return { ...draft, version: priceBookVersion(draft) }
}

describe("price book warnings", () => {
  it("accepts a clean book", () => {
    expect(priceBookWarnings(book())).toEqual([])
  })

  it("versions stackPolicy and ignores key order", () => {
    expect(priceBookVersion(book({ stackPolicy: "stack" }))).not.toBe(priceBookVersion(book()))
    const left = priceBookVersion(book({ base: { input: 4, output: 12 } }))
    const right = priceBookVersion(book({ base: { output: 12, input: 4 } as { input: number; output: number } }))
    expect(left).toBe(right)
  })

  it("reports overlapping windows", () => {
    const warnings = priceBookWarnings(book({
      windows: [
        { id: "a", label: "A", timezone: "Asia/Shanghai", startMinute: 0, endMinute: 600, rates: { input: 1, output: 1 } },
        { id: "b", label: "B", timezone: "Asia/Shanghai", startMinute: 300, endMinute: 900, rates: { input: 2, output: 2 } },
      ],
    }))
    expect(warnings.some((warning) => warning.code === "window-overlap")).toBe(true)
  })

  it("catches a sub-hour window overlap", () => {
    const warnings = priceBookWarnings(book({
      windows: [
        { id: "a", label: "A", timezone: "Asia/Shanghai", startMinute: 540, endMinute: 570, rates: { input: 1, output: 1 } },
        { id: "b", label: "B", timezone: "Asia/Shanghai", startMinute: 560, endMinute: 580, rates: { input: 2, output: 2 } },
      ],
    }))
    expect(warnings.some((warning) => warning.code === "window-overlap")).toBe(true)
  })

  it("reports overlapping promotions and the stack policy", () => {
    const warnings = priceBookWarnings(book({
      stackPolicy: "stack",
      promotions: [
        { id: "a", label: "A", startsAt: "2026-12-01T00:00:00.000Z", endsAt: "2026-12-20T00:00:00.000Z", effect: { kind: "multiplier", value: 0.5 }, priority: 1, source: "manual", verifiedAt: "2026-12-01T00:00:00.000Z" },
        { id: "b", label: "B", startsAt: "2026-12-10T00:00:00.000Z", endsAt: "2026-12-30T00:00:00.000Z", effect: { kind: "free" }, priority: 2, source: "manual", verifiedAt: "2026-12-01T00:00:00.000Z" },
      ],
    }))
    expect(warnings.some((warning) => warning.code === "stack-not-implemented")).toBe(true)
    expect(warnings.some((warning) => warning.code === "promotion-overlap")).toBe(true)
  })
})
