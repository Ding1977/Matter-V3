import { describe, expect, it } from "vitest"
import {
  TIMELINE_ZOOMS,
  buildTimelineScale,
  civilDay,
  dateRange,
  isoDay,
  timelineBar,
  timelineBounds,
  timelineMarker,
  todayCivilDay,
} from "../src/client/timeline-model.ts"

const day = (value: string): number => {
  const result = civilDay(value)
  if (result === undefined) throw new Error(`invalid civil date ${value}`)
  return result
}

describe("timeline calendar helpers", () => {
  it("maps valid civil dates to UTC day numbers and rejects malformed or impossible dates", () => {
    expect(isoDay(day("2026-12-23"))).toBe("2026-12-23")
    expect(civilDay("2024-02-29")).toBeDefined()
    expect(civilDay("2026-02-30")).toBeUndefined()
    expect(civilDay("2026-13-01")).toBeUndefined()
    expect(civilDay("2026-1-1")).toBeUndefined()
    expect(civilDay(undefined)).toBeUndefined()
    expect(isoDay(day("2027-01-01") - 1)).toBe("2026-12-31")
  })

  it("orders a date range ascending and turns a single date into a same-day range", () => {
    expect(dateRange("2027-02-10", "2027-01-05")).toEqual({
      startDay: day("2027-01-05"),
      endDay: day("2027-02-10"),
    })
    expect(dateRange(undefined, "2027-01-05")).toEqual({
      startDay: day("2027-01-05"),
      endDay: day("2027-01-05"),
    })
    expect(dateRange("2027-01-05", undefined)).toEqual({
      startDay: day("2027-01-05"),
      endDay: day("2027-01-05"),
    })
    expect(dateRange(undefined, undefined)).toBeUndefined()
    expect(dateRange("bad", "2027-01-05")).toBeUndefined()
  })

  it("reads today from the local calendar date", () => {
    expect(isoDay(todayCivilDay(new Date(2026, 11, 23, 15, 30)))).toBe("2026-12-23")
  })
})

describe("timeline bounds and scale", () => {
  it("orders the zoom choices from finest to coarsest", () => {
    expect([...TIMELINE_ZOOMS]).toEqual(["day", "month", "quarter", "half_year", "year"])
  })

  it("computes padded bounds across dated ranges and enforces a minimum span per zoom", () => {
    expect(timelineBounds([undefined], "month")).toBeUndefined()
    const single = timelineBounds([dateRange("2027-01-15", "2027-01-15")], "day")
    expect(single).toBeDefined()
    expect(single!.endDay - single!.startDay).toBe(14)
    expect(single!.startDay).toBeLessThan(day("2027-01-15"))
    expect(single!.endDay).toBeGreaterThan(day("2027-01-15") + 1)

    const spread = timelineBounds(
      [dateRange("2026-12-01", "2027-02-01"), dateRange("2026-12-20", "2027-01-10")],
      "month",
    )
    expect(spread).toBeDefined()
    expect(spread!.startDay).toBeLessThan(day("2026-12-01"))
    expect(spread!.endDay).toBeGreaterThan(day("2027-02-01") + 1)
    expect(spread!.endDay - spread!.startDay).toBe(90)
  })

  it("builds labeled major and minor ticks whose widths fill the canvas", () => {
    const start = day("2026-12-01")
    const end = day("2027-02-01")
    const scale = buildTimelineScale({ startDay: start, endDay: end }, "month", "zh")
    expect(scale.zoom).toBe("month")
    expect(scale.dayWidth).toBe(5)
    expect(scale.width).toBe((end - start) * 5)
    expect(scale.major.map(tick => tick.label)).toEqual(["2026年12月", "2027年1月"])
    expect(scale.major.map(tick => tick.width)).toEqual([31 * 5, 31 * 5])
    expect(scale.major[0]?.left).toBe(0)
    expect(scale.minor.every(tick => tick.left >= 0 && tick.left + tick.width <= scale.width + 1e-6)).toBe(true)
    expect(scale.minor.length).toBeGreaterThan(0)
    expect(scale.minor[0]?.label).toMatch(/^\d+\/\d+$/)
    const totalMinorWidth = scale.minor.reduce((sum, tick) => sum + tick.width, 0)
    expect(totalMinorWidth).toBeCloseTo(scale.width, 6)
  })

  it("uses the right tick units and labels for every zoom", () => {
    const bounds = { startDay: day("2026-01-01"), endDay: day("2028-01-01") }
    const dayScale = buildTimelineScale(bounds, "day", "zh")
    expect(dayScale.major[0]?.label).toBe("2026年1月")
    expect(dayScale.minor[0]?.label).toBe("1")
    expect(dayScale.minor[1]?.label).toBe("2")

    const quarterScale = buildTimelineScale(bounds, "quarter", "zh")
    expect(quarterScale.major[0]?.label).toBe("Q1")
    expect(quarterScale.minor[0]?.label).toBe("1月")

    const halfYearScale = buildTimelineScale(bounds, "half_year", "zh")
    expect(halfYearScale.major[0]?.label).toBe("上半年")
    expect(halfYearScale.minor[0]?.label).toBe("Q1")

    const yearScale = buildTimelineScale(bounds, "year", "en")
    expect(yearScale.major.map(tick => tick.label)).toEqual(["2026", "2027"])
    expect(yearScale.minor[0]?.label).toBe("Q1")

    const zhYear = buildTimelineScale(bounds, "year", "zh")
    expect(zhYear.major[0]?.label).toBe("2026年")
  })
})

describe("timeline geometry", () => {
  const bounds = { startDay: day("2027-01-01"), endDay: day("2027-01-11") }
  const scale = buildTimelineScale(bounds, "day", "zh")

  it("places bars by civil day span and keeps narrow bars inside the canvas", () => {
    expect(timelineBar({ startDay: day("2027-01-01"), endDay: day("2027-01-02") }, scale)).toEqual({ left: 0, width: 44 })
    const middle = timelineBar({ startDay: day("2027-01-05"), endDay: day("2027-01-06") }, scale)
    expect(middle).toEqual({ left: 4 * 22, width: 44 })
    const sliver = timelineBar({ startDay: day("2027-01-09"), endDay: day("2027-01-09") }, scale, 30)
    expect(sliver.width).toBe(30)
    expect(sliver.left).toBeGreaterThanOrEqual(0)
    expect(sliver.left + sliver.width).toBeLessThanOrEqual(scale.width + 1e-6)
    const lastDay = timelineBar({ startDay: day("2027-01-10"), endDay: day("2027-01-10") }, scale)
    expect(lastDay.left + lastDay.width).toBeCloseTo(scale.width, 6)
  })

  it("places day-centered markers and drops markers outside the bounds", () => {
    expect(timelineMarker(day("2027-01-01"), scale)).toEqual({ left: 11 })
    expect(timelineMarker(day("2027-01-03"), scale)).toEqual({ left: 2 * 22 + 11 })
    expect(timelineMarker(day("2026-12-31"), scale)).toBeUndefined()
    expect(timelineMarker(day("2027-01-11"), scale)).toBeUndefined()
  })
})
