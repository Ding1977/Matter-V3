import { describe, expect, it } from "vitest"
import {
  DEFAULT_TIMELINE_ZOOM,
  MIN_CANVAS_WIDTH,
  buildTimelineScale,
  civilDay,
  clampTimelineZoom,
  dateRange,
  fitTimelineZoom,
  isoDay,
  parseTimelineViewSettings,
  sliderToZoom,
  stepTimelineZoom,
  timelineBar,
  timelineBounds,
  timelineMarker,
  timelineTickUnits,
  todayCivilDay,
  zoomToSlider,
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

describe("continuous timeline zoom", () => {
  it("clamps zoom, steps in/out, and round-trips the logarithmic slider", () => {
    expect(clampTimelineZoom(Number.NaN)).toBe(DEFAULT_TIMELINE_ZOOM)
    expect(clampTimelineZoom(0.01)).toBe(0.5)
    expect(clampTimelineZoom(999)).toBe(24)
    expect(stepTimelineZoom(5, 1)).toBeCloseTo(6.25, 6)
    expect(stepTimelineZoom(5, -1)).toBeCloseTo(4, 6)
    for (const zoom of [0.5, 1.6, 5, 12, 24]) {
      expect(sliderToZoom(zoomToSlider(zoom))).toBeCloseTo(zoom, 6)
    }
  })

  it("maps legacy preset names to pixels-per-day and parses continuous settings", () => {
    expect(parseTimelineViewSettings({ zoom: "quarter" }).zoom).toBeCloseTo(1.6, 6)
    expect(parseTimelineViewSettings({ zoom: "day" }).zoom).toBe(22)
    expect(parseTimelineViewSettings({ zoom: "bogus" }).zoom).toBe(DEFAULT_TIMELINE_ZOOM)
    expect(parseTimelineViewSettings({ zoom: 7.5, showHead: false })).toEqual({
      zoom: 7.5, showHead: false, showToday: true, showMilestones: true, showUnscheduled: true,
    })
    expect(parseTimelineViewSettings(undefined)).toEqual({
      zoom: DEFAULT_TIMELINE_ZOOM, showHead: true, showToday: true, showMilestones: true, showUnscheduled: true,
    })
  })

  it("picks tick units from rendered density without fixed presets", () => {
    expect(timelineTickUnits(22)).toEqual({ minor: "day", major: "week" })
    expect(timelineTickUnits(12)).toEqual({ minor: "week", major: "month" })
    expect(timelineTickUnits(5)).toEqual({ minor: "week", major: "month" })
    expect(timelineTickUnits(1.6)).toEqual({ minor: "month", major: "quarter" })
    expect(timelineTickUnits(0.9)).toEqual({ minor: "quarter", major: "half_year" })
    expect(timelineTickUnits(0.5)).toEqual({ minor: "quarter", major: "half_year" })
  })

  it("fits a dated range into an available canvas width", () => {
    expect(fitTimelineZoom([undefined], 800)).toBeUndefined()
    expect(fitTimelineZoom([dateRange("2027-01-01", "2027-04-10")], 800)).toBeCloseTo(760 / 100, 6)
    expect(fitTimelineZoom([dateRange("2027-01-01", "2027-01-01")], 8000)).toBe(24)
  })
})

describe("timeline bounds and scale", () => {
  it("computes padding from zoom and enforces a minimum canvas width", () => {
    expect(timelineBounds([undefined], 5)).toBeUndefined()
    const single = timelineBounds([dateRange("2027-01-15", "2027-01-15")], 22)
    expect(single).toBeDefined()
    expect((single!.endDay - single!.startDay) * 22).toBeGreaterThanOrEqual(MIN_CANVAS_WIDTH)
    expect(single!.startDay).toBeLessThan(day("2027-01-15"))
    expect(single!.endDay).toBeGreaterThan(day("2027-01-15") + 1)

    const spread = timelineBounds(
      [dateRange("2026-12-01", "2027-02-01"), dateRange("2026-12-20", "2027-01-10")],
      5,
    )
    expect(spread).toBeDefined()
    expect(spread!.startDay).toBeLessThan(day("2026-12-01"))
    expect(spread!.endDay).toBeGreaterThan(day("2027-02-01") + 1)
    expect((spread!.endDay - spread!.startDay) * 5).toBeGreaterThanOrEqual(MIN_CANVAS_WIDTH)
  })

  it("builds labeled major and minor ticks whose widths fill the canvas", () => {
    const start = day("2026-12-01")
    const end = day("2027-02-01")
    const scale = buildTimelineScale({ startDay: start, endDay: end }, 5, "zh")
    expect(scale.dayWidth).toBe(5)
    expect(scale.width).toBe((end - start) * 5)
    expect(scale.minorUnit).toBe("week")
    expect(scale.majorUnit).toBe("month")
    expect(scale.major.map(tick => tick.label)).toEqual(["2026年12月", "2027年1月"])
    expect(scale.major.map(tick => tick.width)).toEqual([31 * 5, 31 * 5])
    expect(scale.major[0]?.left).toBe(0)
    expect(scale.minor.every(tick => tick.left >= 0 && tick.left + tick.width <= scale.width + 1e-6)).toBe(true)
    expect(scale.minor.length).toBeGreaterThan(0)
    expect(scale.minor[0]?.label).toMatch(/^\d+\/\d+$/)
    const totalMinorWidth = scale.minor.reduce((sum, tick) => sum + tick.width, 0)
    expect(totalMinorWidth).toBeCloseTo(scale.width, 6)
  })

  it("labels each adaptive tick band at high, medium and low density", () => {
    const bounds = { startDay: day("2026-01-01"), endDay: day("2028-01-01") }
    const dense = buildTimelineScale(bounds, 22, "zh")
    expect(dense.majorUnit).toBe("week")
    expect(dense.minorUnit).toBe("day")
    expect(dense.minor[0]?.label).toBe("1")
    expect(dense.minor[1]?.label).toBe("2")

    const monthScale = buildTimelineScale(bounds, 5, "zh")
    expect(monthScale.major[0]?.label).toBe("2026年1月")
    expect(monthScale.minorUnit).toBe("week")

    const quarterScale = buildTimelineScale(bounds, 1.6, "zh")
    expect(quarterScale.major[0]?.label).toBe("2026年Q1")
    expect(quarterScale.minor[0]?.label).toBe("1月")

    const sparse = buildTimelineScale(bounds, 0.5, "zh")
    expect(sparse.major[0]?.label).toBe("2026年上半年")
    expect(sparse.minor[0]?.label).toBe("Q1")
    expect(sparse.major[0]?.width).toBeGreaterThan(0)
  })
})

describe("timeline geometry", () => {
  const bounds = { startDay: day("2027-01-01"), endDay: day("2027-01-11") }
  const scale = buildTimelineScale(bounds, 22, "zh")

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
