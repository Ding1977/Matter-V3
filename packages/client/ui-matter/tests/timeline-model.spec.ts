import { describe, expect, it } from "vitest"
import {
  DEFAULT_TIMELINE_COLUMNS,
  DEFAULT_TIMELINE_ZOOM,
  TIMELINE_BAR_MIN_WIDTH,
  TIMELINE_VIEW_BUFFER_PX,
  TIMELINE_ZOOM_LEVELS,
  TIMELINE_ZOOM_MAX,
  TIMELINE_ZOOM_MIN,
  TIMELINE_ZOOM_PRESETS,
  TIMELINE_TICK_LABEL_PADDING,
  anchorTimelineZoom,
  buildTimelineWindowScale,
  civilDay,
  clampTimelineZoom,
  dateRange,
  estimateTimelineLabelWidth,
  fitTimelineView,
  fitTimelineZoom,
  initialTimelineViewStart,
  isoDay,
  panTimelineViewStart,
  parseTimelineColumnSettings,
  parseTimelineViewSettings,
  sliderToZoom,
  stepTimelineZoom,
  timelineBar,
  timelineDatedBounds,
  timelineMarker,
  timelineRangeLabel,
  timelineTickLabelFits,
  timelineTickUnits,
  timelineViewStartForDayCenter,
  timelineViewStartForRangeCenter,
  timelineWindowBounds,
  timelineZoomLevel,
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
    expect(clampTimelineZoom(0.001)).toBe(TIMELINE_ZOOM_MIN)
    expect(clampTimelineZoom(999)).toBe(TIMELINE_ZOOM_MAX)
    expect(TIMELINE_ZOOM_MIN).toBeLessThanOrEqual(0.12)
    expect(TIMELINE_ZOOM_MAX).toBe(24)
    expect(stepTimelineZoom(5, 1)).toBeCloseTo(6.25, 6)
    expect(stepTimelineZoom(5, -1)).toBeCloseTo(4, 6)
    for (const zoom of [0.12, 1.6, 5, 12, 24]) {
      expect(sliderToZoom(zoomToSlider(zoom))).toBeCloseTo(zoom, 6)
    }
  })

  it("maps each density level preset to its tick unit", () => {
    expect(TIMELINE_ZOOM_LEVELS).toEqual(["day", "week", "month", "quarter", "half_year", "year"])
    for (const level of TIMELINE_ZOOM_LEVELS) {
      expect(timelineZoomLevel(TIMELINE_ZOOM_PRESETS[level])).toBe(level)
    }
    expect(timelineZoomLevel(5)).toBe("week")
  })

  it("maps legacy preset names to pixels-per-day and parses continuous settings", () => {
    expect(parseTimelineViewSettings({ zoom: "quarter" }).zoom).toBeCloseTo(1.6, 6)
    expect(parseTimelineViewSettings({ zoom: "day" }).zoom).toBe(22)
    expect(parseTimelineViewSettings({ zoom: "bogus" }).zoom).toBe(DEFAULT_TIMELINE_ZOOM)
    expect(parseTimelineViewSettings({ zoom: 7.5, showHead: false })).toEqual({
      zoom: 7.5, showHead: false, showToday: true, showMilestones: true, showUnscheduled: true,
      columns: DEFAULT_TIMELINE_COLUMNS,
    })
    expect(parseTimelineViewSettings(undefined)).toEqual({
      zoom: DEFAULT_TIMELINE_ZOOM, showHead: true, showToday: true, showMilestones: true, showUnscheduled: true,
      columns: DEFAULT_TIMELINE_COLUMNS,
    })
    expect(DEFAULT_TIMELINE_COLUMNS).toMatchObject({
      id: true, type: true, priority: true, start: true, due: true, status: false,
    })
  })

  it("parses row-head column settings per key and falls back to the supplied defaults", () => {
    const parsed = parseTimelineColumnSettings({ id: false, labels: true, health: "bogus" })
    expect(parsed.id).toBe(false)
    expect(parsed.labels).toBe(true)
    expect(parsed.health).toBe(false)
    expect(parsed.due).toBe(true)
    const projectDefaults = { ...DEFAULT_TIMELINE_COLUMNS, type: false, status: true, progress: true }
    expect(parseTimelineViewSettings({ zoom: 5 }, projectDefaults).columns).toEqual(projectDefaults)
    expect(parseTimelineViewSettings({ zoom: 5, columns: { status: true, type: false } }, projectDefaults).columns).toMatchObject({ status: true, type: false, progress: true })
  })

  it("picks tick units from rendered density without fixed presets", () => {
    expect(timelineTickUnits(22)).toEqual({ minor: "day", major: "week" })
    expect(timelineTickUnits(12)).toEqual({ minor: "week", major: "month" })
    expect(timelineTickUnits(5)).toEqual({ minor: "week", major: "month" })
    expect(timelineTickUnits(2.5)).toEqual({ minor: "month", major: "quarter" })
    expect(timelineTickUnits(1.6)).toEqual({ minor: "month", major: "quarter" })
    expect(timelineTickUnits(0.9)).toEqual({ minor: "quarter", major: "half_year" })
    expect(timelineTickUnits(0.5)).toEqual({ minor: "quarter", major: "half_year" })
    expect(timelineTickUnits(0.25)).toEqual({ minor: "half_year", major: "year" })
    expect(timelineTickUnits(0.12)).toEqual({ minor: "year", major: "year" })
  })
})

describe("timeline view placement and zoom anchors", () => {
  it("computes enclosing bounds, viewport buffers and centered starts", () => {
    expect(timelineDatedBounds([undefined])).toBeUndefined()
    expect(timelineDatedBounds([dateRange("2027-01-05", "2027-01-20"), dateRange("2027-02-10", "2027-02-10")]))
      .toEqual({ startDay: day("2027-01-05"), endDay: day("2027-02-10") + 1 })
    const window = timelineWindowBounds({ startDay: 100, dayWidth: 5, width: 500 }, 100)
    expect(window.startDay).toBe(80)
    expect(window.endDay).toBe(220)
    expect(timelineWindowBounds({ startDay: 100, dayWidth: 5, width: 500 })).toEqual({
      startDay: 100 - TIMELINE_VIEW_BUFFER_PX / 5,
      endDay: 100 + (500 + TIMELINE_VIEW_BUFFER_PX) / 5,
    })
    expect(timelineViewStartForDayCenter(1000, 600, 5)).toBe(1000 + 0.5 - 60)
    expect(timelineViewStartForRangeCenter([], 600, 5)).toBeUndefined()
    const centered = timelineViewStartForRangeCenter([dateRange("2027-01-01", "2027-01-11")], 600, 5)
    expect(centered).toBeCloseTo((day("2027-01-01") + day("2027-01-11") + 1) / 2 - 60, 6)
  })

  it("centers data first and falls back to today when nothing is dated", () => {
    const ranges = [dateRange("2027-01-05", "2027-01-20")]
    const start = initialTimelineViewStart(ranges, day("2026-12-23"), 600, 5)
    expect(start).toBe(timelineViewStartForRangeCenter(ranges, 600, 5))
    expect(initialTimelineViewStart([], day("2026-12-23"), 600, 5)).toBe(day("2026-12-23") + 0.5 - 60)
  })

  it("fits and centers a dated range into an available time-pane width", () => {
    expect(fitTimelineZoom([undefined], 800)).toBeUndefined()
    expect(fitTimelineZoom([dateRange("2027-01-01", "2027-04-10")], 800)).toBeCloseTo(760 / 100, 6)
    expect(fitTimelineZoom([dateRange("2027-01-01", "2027-01-01")], 8000)).toBe(24)
    const fitted = fitTimelineView([dateRange("2027-01-01", "2027-02-10")], 600)
    expect(fitted?.zoom).toBeCloseTo(560 / 41, 6)
    expect(fitted?.startDay).toBeLessThan(day("2027-01-01"))
    const midpoint = (day("2027-01-01") + day("2027-02-10") + 1) / 2
    expect(fitted!.startDay).toBeCloseTo(midpoint - 600 / (2 * fitted!.zoom), 6)
    expect(fitTimelineView([], 600)).toBeUndefined()
  })

  it("pans without boundaries and keeps anchor days fixed while zooming", () => {
    expect(panTimelineViewStart(100, 50, 5)).toBeCloseTo(110, 6)
    const start = day("2027-01-10")
    const zoomedCenter = anchorTimelineZoom(start, 5, 10, 600)
    const beforeCenter = start + 300 / 5
    expect(zoomedCenter + 300 / 10).toBeCloseTo(beforeCenter, 6)
    const pointerStart = day("2027-01-10")
    const pointerX = 120
    const pointerDay = pointerStart + pointerX / 5
    const zoomedPointer = anchorTimelineZoom(pointerStart, 5, 12, 600, pointerX)
    expect(zoomedPointer + pointerX / 12).toBeCloseTo(pointerDay, 6)
    expect(timelineRangeLabel(day("2027-01-01"), 600, 5)).toBe("2027-01-01 – 2027-04-30")
    expect(timelineRangeLabel(day("2040-06-15"), 600, 5)).toBe(`2040-06-15 – ${isoDay(day("2040-06-15") + 119)}`)
    expect(timelineRangeLabel(day("1995-03-02"), 600, 5)).toBe(`1995-03-02 – ${isoDay(day("1995-03-02") + 119)}`)
  })
})

describe("timeline window scale", () => {
  it("generates tick bands only for the viewport and buffer", () => {
    const canvas = { startDay: day("2026-12-01"), dayWidth: 5, width: 600 }
    const scale = buildTimelineWindowScale(canvas, "zh", 0)
    expect(scale.dayWidth).toBe(5)
    expect(scale.window).toEqual({ startDay: day("2026-12-01"), endDay: day("2026-12-01") + 120 })
    expect(scale.majorUnit).toBe("month")
    expect(scale.minorUnit).toBe("week")
    expect(scale.major.map(tick => tick.label)).toEqual(["2026年12月", "2027年1月", "2027年2月", "2027年3月"])
    expect(scale.major[0]?.left).toBe(0)
    expect(scale.major[1]?.left).toBe(31 * 5)
    expect(scale.minor.length).toBeLessThan(20)
    expect(scale.minor.every(tick => tick.endDay > scale.window.startDay && tick.startDay < scale.window.endDay)).toBe(true)
  })

  it("keeps the tick DOM bounded at every decade and zoom", () => {
    const dense = buildTimelineWindowScale({ startDay: day("2040-01-01"), dayWidth: 24, width: 600 }, "en")
    expect(dense.minorUnit).toBe("day")
    expect(dense.minor.length).toBeLessThan(80)
    expect(dense.major.length).toBeLessThan(20)
    const sparse = buildTimelineWindowScale({ startDay: day("1990-01-01"), dayWidth: 0.12, width: 600 }, "en")
    expect(sparse.minorUnit).toBe("year")
    expect(sparse.minor.length).toBeLessThan(40)
    expect(sparse.major.length).toBeLessThan(40)
    expect(sparse.major[0]?.startDay).toBeLessThan(day("1990-01-01"))
  })

  it("produces full labels that fit their tick cells across levels and locales", () => {
    for (const level of TIMELINE_ZOOM_LEVELS) {
      const zoom = TIMELINE_ZOOM_PRESETS[level]
      for (const locale of ["zh", "en"] as const) {
        const scale = buildTimelineWindowScale(
          { startDay: day("2026-12-01"), dayWidth: zoom, width: 900 },
          locale,
          0,
        )
        const ticks = [...scale.major, ...scale.minor]
        expect(ticks.length).toBeGreaterThan(0)
        for (const tick of ticks) {
          expect(tick.label).not.toBe("")
          expect(estimateTimelineLabelWidth(tick.label) + TIMELINE_TICK_LABEL_PADDING).toBeLessThanOrEqual(tick.width + 0.5)
        }
      }
    }
  })

  it("hides labels clipped by the canvas edges instead of truncating them", () => {
    const tick = { startDay: 0, endDay: 31, left: 100, width: 155, label: "2026年12月" }
    expect(timelineTickLabelFits(tick, "month", true, "zh", 500)).toBe(true)
    expect(timelineTickLabelFits({ ...tick, left: -20 }, "month", true, "zh", 500)).toBe(false)
    expect(timelineTickLabelFits({ ...tick, left: 470 }, "month", true, "zh", 500)).toBe(false)
    expect(timelineTickLabelFits({ ...tick, width: 30 }, "month", true, "zh", 500)).toBe(false)
  })
})

describe("timeline geometry", () => {
  const canvas = { startDay: day("2027-01-01"), dayWidth: 22, width: 220 }

  it("places bars by civil day span without clamping them to the viewport", () => {
    expect(timelineBar({ startDay: day("2027-01-01"), endDay: day("2027-01-02") }, canvas))
      .toEqual({ left: 0, width: 44, singleDay: false })
    const middle = timelineBar({ startDay: day("2027-01-05"), endDay: day("2027-01-06") }, canvas)
    expect(middle.left).toBeCloseTo(4 * 22, 6)
    expect(middle.width).toBe(44)
    const far = timelineBar({ startDay: day("2035-01-01"), endDay: day("2035-01-02") }, canvas)
    expect(far.left).toBeGreaterThan(canvas.width * 100)
    const past = timelineBar({ startDay: day("2010-01-01"), endDay: day("2010-01-02") }, canvas)
    expect(past.left + past.width).toBeLessThan(0)
  })

  it("turns a same-day entry into a readable centered pill instead of a sliver", () => {
    const single = { startDay: day("2027-01-05"), endDay: day("2027-01-05") }
    const pill = timelineBar(single, { startDay: day("2027-01-01"), dayWidth: 5, width: 600 })
    expect(pill.singleDay).toBe(true)
    expect(pill.width).toBe(TIMELINE_BAR_MIN_WIDTH)
    expect(pill.left + pill.width / 2).toBeCloseTo((4 + 0.5) * 5, 6)
    const roomy = timelineBar(single, canvas)
    expect(roomy.width).toBe(22)
    expect(roomy.left).toBeCloseTo(4 * 22, 6)
  })

  it("places day-centered markers even far outside the viewport", () => {
    expect(timelineMarker(day("2027-01-01"), canvas)).toEqual({ left: 11 })
    expect(timelineMarker(day("2027-01-03"), canvas)).toEqual({ left: 2 * 22 + 11 })
    expect(timelineMarker(day("2026-12-31"), canvas).left).toBeLessThan(0)
    expect(timelineMarker(day("2027-01-11"), canvas).left).toBeGreaterThan(canvas.width)
  })
})
