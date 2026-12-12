import { describe, expect, it } from "vitest"
import { PricingError } from "../src/errors.ts"
import { quotePrice } from "../src/quote.ts"
import type { FxRate, PriceBook, PriceWindow, Promotion } from "../src/types.ts"

const AT = new Date("2026-12-10T12:00:00+08:00")

const baseBook = (overrides: Partial<PriceBook> = {}): PriceBook => ({
  provider: "deepseek",
  model: "deepseek-v4-pro",
  currency: "CNY",
  unit: "per_million_tokens",
  base: { input: 4, output: 12, cacheRead: 0.4, cacheWrite: 0 },
  windows: [],
  promotions: [],
  source: "upstream",
  verifiedAt: "2026-12-10T00:00:00.000Z",
  version: "v1",
  ...overrides,
})

const offPeak: PriceWindow = {
  id: "off-peak",
  label: "Off-peak",
  timezone: "Asia/Shanghai",
  startMinute: 30,
  endMinute: 8 * 60 + 30,
  rates: { input: 2, output: 6 },
}

const promotion = (overrides: Partial<Promotion> = {}): Promotion => ({
  id: "launch",
  label: "Launch",
  startsAt: "2026-12-01T00:00:00.000Z",
  endsAt: "2027-01-01T00:00:00.000Z",
  effect: { kind: "multiplier", value: 0.5 },
  priority: 1,
  source: "manual",
  verifiedAt: "2026-12-01T00:00:00.000Z",
  ...overrides,
})

const fx = (overrides: Partial<FxRate> = {}): FxRate => ({
  from: "USD",
  to: "CNY",
  rate: 7.2,
  asOf: "2026-12-09T00:00:00.000Z",
  source: "manual",
  ...overrides,
})

describe("quotePrice", () => {
  it("returns the base rates when nothing applies", () => {
    const quote = quotePrice(baseBook(), AT)
    expect(quote.rates.input).toBe(4)
    expect(quote.rates.output).toBe(12)
    expect(quote.currency).toBe("CNY")
    expect(quote.applied).toEqual([])
  })

  it("applies an off-peak window in the provider time zone", () => {
    const book = baseBook({ windows: [offPeak] })
    const offPeakQuote = quotePrice(book, new Date("2026-12-10T01:00:00+08:00"))
    expect(offPeakQuote.rates.input).toBe(2)
    expect(offPeakQuote.rates.output).toBe(6)
    expect(offPeakQuote.applied[0]?.id).toBe("off-peak")

    const peakQuote = quotePrice(book, AT)
    expect(peakQuote.rates.input).toBe(4)
    expect(peakQuote.applied).toEqual([])
  })

  it("handles a window that crosses midnight", () => {
    const window: PriceWindow = {
      id: "night",
      label: "Night",
      timezone: "Asia/Shanghai",
      startMinute: 22 * 60,
      endMinute: 2 * 60,
      rates: { input: 1, output: 2 },
    }
    const book = baseBook({ windows: [window] })
    expect(quotePrice(book, new Date("2026-12-10T23:00:00+08:00")).rates.input).toBe(1)
    expect(quotePrice(book, new Date("2026-12-11T01:00:00+08:00")).rates.input).toBe(1)
    expect(quotePrice(book, new Date("2026-12-11T12:00:00+08:00")).rates.input).toBe(4)
  })

  it("honors the local weekday", () => {
    const window: PriceWindow = {
      id: "monday",
      label: "Monday",
      timezone: "Asia/Shanghai",
      daysOfWeek: [1],
      startMinute: 10 * 60,
      endMinute: 12 * 60,
      rates: { input: 1, output: 1 },
    }
    const book = baseBook({ windows: [window] })
    expect(quotePrice(book, new Date("2026-12-14T11:00:00+08:00")).rates.input).toBe(1)
    expect(quotePrice(book, new Date("2026-12-15T11:00:00+08:00")).rates.input).toBe(4)
  })

  it("applies a promotion on top of the window", () => {
    const quote = quotePrice(baseBook({ windows: [offPeak], promotions: [promotion()] }), new Date("2026-12-10T01:00:00+08:00"))
    expect(quote.rates.input).toBe(1)
    expect(quote.applied.map((item) => item.kind)).toEqual(["window", "promotion"])
  })

  it("picks the highest-priority active promotion", () => {
    const quote = quotePrice(baseBook({
      promotions: [
        promotion({ id: "low", priority: 1 }),
        promotion({ id: "high", priority: 2, effect: { kind: "rates", rates: { input: 1, output: 2 } } }),
      ],
    }), AT)
    expect(quote.rates.input).toBe(1)
    expect(quote.applied[0]?.id).toBe("high")
  })

  it("refuses stackPolicy stack", () => {
    expect(() => quotePrice(baseBook({ stackPolicy: "stack" }), AT)).toThrowError(PricingError)
    try {
      quotePrice(baseBook({ stackPolicy: "stack" }), AT)
    } catch (error) {
      expect(error).toMatchObject({ code: "STACK_POLICY_NOT_IMPLEMENTED" })
    }
  })

  it("refuses overlapping windows", () => {
    const other: PriceWindow = { ...offPeak, id: "overlap", startMinute: 0, endMinute: 24 * 60 - 1 }
    expect(() => quotePrice(baseBook({ windows: [offPeak, other] }), new Date("2026-12-10T01:00:00+08:00")))
      .toThrowError(PricingError)
  })

  it("converts a USD book to CNY", () => {
    const book = baseBook({ currency: "USD", base: { input: 2, output: 8 } })
    const quote = quotePrice(book, AT, fx())
    expect(quote.currency).toBe("CNY")
    expect(quote.rates.input).toBeCloseTo(14.4)
    expect(quote.rates.output).toBeCloseTo(57.6)
    expect(quote.original?.currency).toBe("USD")
    expect(quote.fxStatus).toBe("ok")
  })

  it("keeps the upstream currency when FX is missing", () => {
    const book = baseBook({ currency: "USD", base: { input: 2, output: 8 } })
    const quote = quotePrice(book, AT)
    expect(quote.currency).toBe("USD")
    expect(quote.fxMissing).toBe(true)
    expect(quote.rates.input).toBe(2)
  })

  it("does not convert a non-USD book with a USD rate", () => {
    const book = baseBook({ currency: "EUR", base: { input: 2, output: 8 } })
    const quote = quotePrice(book, AT, fx())
    expect(quote.currency).toBe("EUR")
    expect(quote.fxMissing).toBe(true)
  })

  it("marks a stale FX rate but still converts", () => {
    const book = baseBook({ currency: "USD", base: { input: 2, output: 8 } })
    const quote = quotePrice(book, AT, fx({ asOf: "2026-12-01T00:00:00.000Z" }))
    expect(quote.currency).toBe("CNY")
    expect(quote.fxStatus).toBe("stale")
  })

  it("reports the next window boundary", () => {
    const quote = quotePrice(baseBook({ windows: [offPeak] }), new Date("2026-12-10T01:00:00+08:00"))
    expect(quote.nextChangeAt).toBe("2026-12-10T00:30:00.000Z")
  })

  it("reports the next promotion boundary", () => {
    const quote = quotePrice(baseBook({
      promotions: [promotion({ startsAt: "2026-12-15T00:00:00.000Z", endsAt: "2026-12-20T00:00:00.000Z" })],
    }), AT)
    expect(quote.nextChangeAt).toBe("2026-12-15T00:00:00.000Z")
  })
})
