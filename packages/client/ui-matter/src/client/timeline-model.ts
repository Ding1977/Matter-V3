/**
 * Pure scheduling model for the timeline / progress view.
 *
 * Turns civil dates plus milestones into a pixel canvas: padded bounds for a
 * chosen zoom, major/minor tick bands, bar rectangles, day-centered markers and
 * the today line. Nothing here touches React, the DOM or saved-view state, so
 * every view that draws a timeline shares one geometry truth and the date math
 * is unit-testable with fixed civil dates.
 *
 * Bounds and tick ranges are half-open (`startDay` inclusive, `endDay`
 * exclusive); a bar range covers whole inclusive civil days. Day numbers count
 * UTC midnights so formatting never shifts with the local timezone.
 *
 * @module @matter/ui-matter/client/timeline-model
 */

import { PROJECT_DATE_RESOLUTIONS, type ProjectDateResolution } from "@matter/vocab"

/** Zoom level; reuses the shared project plan-date granularity vocabulary. */
export type TimelineZoom = ProjectDateResolution

/** Zoom choices in display order, finest to coarsest. */
export const TIMELINE_ZOOMS: readonly TimelineZoom[] = [...PROJECT_DATE_RESOLUTIONS].reverse()

/** Initial zoom when a view has no stored preference. */
export const DEFAULT_TIMELINE_ZOOM: TimelineZoom = "month"

const MS_PER_DAY = 86_400_000

/** Whole days of empty space kept before and after the dated range per zoom. */
const ZOOM_PADDING_DAYS: Readonly<Record<TimelineZoom, number>> = {
  day: 2,
  month: 3,
  quarter: 7,
  half_year: 14,
  year: 30,
}

/** Minimum visible span so a short project still has room for ticks. */
const MIN_SPAN_DAYS: Readonly<Record<TimelineZoom, number>> = {
  day: 14,
  month: 90,
  quarter: 300,
  half_year: 600,
  year: 1200,
}

/** Pixel width of one civil day at each zoom level. */
const ZOOM_DAY_WIDTH: Readonly<Record<TimelineZoom, number>> = {
  day: 22,
  month: 5,
  quarter: 1.6,
  half_year: 0.9,
  year: 0.5,
}

/** Tick unit used for each header band. */
type TickUnit = "day" | "week" | "month" | "quarter" | "half_year" | "year"

const ZOOM_TICK_UNITS: Readonly<Record<TimelineZoom, { readonly minor: TickUnit; readonly major: TickUnit }>> = {
  day: { minor: "day", major: "month" },
  month: { minor: "week", major: "month" },
  quarter: { minor: "month", major: "quarter" },
  half_year: { minor: "quarter", major: "half_year" },
  year: { minor: "quarter", major: "year" },
}

const EN_MONTHS: readonly string[] = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
]

/**
 * Parse a civil `YYYY-MM-DD` date as a UTC day number; impossible dates and
 * malformed values return undefined.
 * @param date - civil date string.
 * @returns UTC day number since 1970-01-01.
 */
export function civilDay(date: string | undefined): number | undefined {
  if (date === undefined) return undefined
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date)
  if (match === null) return undefined
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (month < 1 || month > 12 || day < 1 || day > 31) return undefined
  const ms = Date.UTC(year, month - 1, day)
  const parsed = new Date(ms)
  if (parsed.getUTCFullYear() !== year || parsed.getUTCMonth() !== month - 1 || parsed.getUTCDate() !== day) return undefined
  return ms / MS_PER_DAY
}

/**
 * Format a UTC day number as civil `YYYY-MM-DD`.
 * @param day - UTC day number.
 * @returns civil date string.
 */
export function isoDay(day: number): string {
  const date = new Date(day * MS_PER_DAY)
  const year = String(date.getUTCFullYear()).padStart(4, "0")
  const month = String(date.getUTCMonth() + 1).padStart(2, "0")
  const dateOfMonth = String(date.getUTCDate()).padStart(2, "0")
  return `${year}-${month}-${dateOfMonth}`
}

/**
 * Today's local civil date as a UTC day number.
 * @param now - clock instant; defaults to current time.
 * @returns UTC day number of the local calendar date.
 */
export function todayCivilDay(now: Date = new Date()): number {
  return Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / MS_PER_DAY
}

/** Inclusive civil-day range drawn on the canvas. */
export interface TimelineRange {
  readonly startDay: number
  readonly endDay: number
}

/**
 * Build an inclusive range from an optional start/end pair. A single date
 * becomes a same-day range; reversed pairs are ordered; invalid dates yield
 * undefined so the caller can place the row in unscheduled.
 * @param startDate - civil start date.
 * @param endDate - civil end date.
 * @returns ordered inclusive day range, or undefined.
 */
export function dateRange(startDate: string | undefined, endDate: string | undefined): TimelineRange | undefined {
  const from = civilDay(startDate)
  const to = civilDay(endDate)
  if (startDate !== undefined && from === undefined) return undefined
  if (endDate !== undefined && to === undefined) return undefined
  const start = from ?? to
  const end = to ?? from
  if (start === undefined || end === undefined) return undefined
  return { startDay: Math.min(start, end), endDay: Math.max(start, end) }
}

/** Half-open canvas bounds in UTC day numbers. */
export interface TimelineBounds {
  readonly startDay: number
  readonly endDay: number
}

/**
 * Compute padded canvas bounds around dated ranges, enforcing a minimum span
 * for the active zoom.
 * @param ranges - dated ranges; undated entries are ignored.
 * @param zoom - active zoom level.
 * @returns half-open bounds, or undefined when no range is dated.
 */
export function timelineBounds(
  ranges: readonly (TimelineRange | undefined)[],
  zoom: TimelineZoom,
): TimelineBounds | undefined {
  let first: number | undefined
  let last: number | undefined
  for (const range of ranges) {
    if (range === undefined) continue
    first = first === undefined ? range.startDay : Math.min(first, range.startDay)
    last = last === undefined ? range.endDay : Math.max(last, range.endDay)
  }
  if (first === undefined || last === undefined) return undefined
  const pad = ZOOM_PADDING_DAYS[zoom]
  let start = first - pad
  let end = last + 1 + pad
  const minSpan = MIN_SPAN_DAYS[zoom]
  if (end - start < minSpan) {
    const extra = minSpan - (end - start)
    start -= Math.floor(extra / 2)
    end = start + minSpan
  }
  return { startDay: start, endDay: end }
}

/** One labeled header segment with pixel placement. */
export interface TimelineTick {
  readonly startDay: number
  readonly endDay: number
  readonly left: number
  readonly width: number
  readonly label: string
}

/** Pixel geometry of the timeline canvas at one zoom and bounds. */
export interface TimelineScale {
  readonly zoom: TimelineZoom
  readonly bounds: TimelineBounds
  readonly dayWidth: number
  readonly width: number
  readonly major: readonly TimelineTick[]
  readonly minor: readonly TimelineTick[]
}

function partsOf(day: number): { readonly year: number; readonly month: number; readonly day: number } {
  const date = new Date(day * MS_PER_DAY)
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate() }
}

function dayFromParts(year: number, month: number, day: number): number {
  return Date.UTC(year, month - 1, day) / MS_PER_DAY
}

function unitStart(day: number, unit: TickUnit): number {
  const parts = partsOf(day)
  switch (unit) {
    case "day": return day
    case "week": {
      const offset = ((day + 3) % 7 + 7) % 7
      return day - offset
    }
    case "month": return dayFromParts(parts.year, parts.month, 1)
    case "quarter": return dayFromParts(parts.year, Math.floor((parts.month - 1) / 3) * 3 + 1, 1)
    case "half_year": return dayFromParts(parts.year, parts.month <= 6 ? 1 : 7, 1)
    case "year": return dayFromParts(parts.year, 1, 1)
  }
}

function nextUnitStart(start: number, unit: TickUnit): number {
  const parts = partsOf(start)
  switch (unit) {
    case "day": return start + 1
    case "week": return start + 7
    case "month": return Date.UTC(parts.year, parts.month, 1) / MS_PER_DAY
    case "quarter": return Date.UTC(parts.year, Math.floor((parts.month - 1) / 3) * 3 + 3, 1) / MS_PER_DAY
    case "half_year": return parts.month <= 6
      ? Date.UTC(parts.year, 6, 1) / MS_PER_DAY
      : Date.UTC(parts.year + 1, 0, 1) / MS_PER_DAY
    case "year": return Date.UTC(parts.year + 1, 0, 1) / MS_PER_DAY
  }
}

function tickLabel(unit: TickUnit, anchorDay: number, locale: "zh" | "en", withYear: boolean): string {
  const parts = partsOf(anchorDay)
  switch (unit) {
    case "day": return String(parts.day)
    case "week": return `${String(parts.month)}/${String(parts.day)}`
    case "month":
      if (locale === "zh") return withYear ? `${String(parts.year)}年${String(parts.month)}月` : `${String(parts.month)}月`
      return withYear
        ? `${EN_MONTHS[parts.month - 1] ?? String(parts.month)} ${String(parts.year)}`
        : EN_MONTHS[parts.month - 1] ?? String(parts.month)
    case "quarter": return `Q${String(Math.floor((parts.month - 1) / 3) + 1)}`
    case "half_year": return locale === "zh" ? (parts.month <= 6 ? "上半年" : "下半年") : (parts.month <= 6 ? "H1" : "H2")
    case "year": return locale === "zh" ? `${String(parts.year)}年` : String(parts.year)
  }
}

function ticksIn(
  bounds: TimelineBounds,
  unit: TickUnit,
  dayWidth: number,
  locale: "zh" | "en",
  withYear: boolean,
): TimelineTick[] {
  const ticks: TimelineTick[] = []
  const anchorStart = unitStart(bounds.startDay, unit)
  let anchor = anchorStart
  while (anchor < bounds.endDay) {
    const next = nextUnitStart(anchor, unit)
    const startDay = Math.max(anchor, bounds.startDay)
    const endDay = Math.min(next, bounds.endDay)
    if (endDay > startDay) {
      ticks.push({
        startDay,
        endDay,
        left: (startDay - bounds.startDay) * dayWidth,
        width: (endDay - startDay) * dayWidth,
        label: tickLabel(unit, anchor, locale, withYear),
      })
    }
    anchor = next
    if (ticks.length > 5_000) break
  }
  return ticks
}

/**
 * Build the full pixel scale (ticks and canvas width) for one zoom and bounds.
 * @param bounds - half-open canvas bounds.
 * @param zoom - active zoom level.
 * @param locale - label language, `"zh"` or `"en"`.
 * @returns scale with major/minor tick bands.
 */
export function buildTimelineScale(
  bounds: TimelineBounds,
  zoom: TimelineZoom,
  locale: "zh" | "en" = "zh",
): TimelineScale {
  const dayWidth = ZOOM_DAY_WIDTH[zoom]
  const width = (bounds.endDay - bounds.startDay) * dayWidth
  const units = ZOOM_TICK_UNITS[zoom]
  return {
    zoom,
    bounds,
    dayWidth,
    width,
    major: ticksIn(bounds, units.major, dayWidth, locale, true),
    minor: ticksIn(bounds, units.minor, dayWidth, locale, false),
  }
}

/** Pixel rectangle of one bar inside the canvas. */
export interface TimelineBarGeometry {
  readonly left: number
  readonly width: number
}

/**
 * Position an inclusive range as a pixel bar; slivers keep `minWidth` and stay
 * inside the right canvas edge.
 * @param range - inclusive day range.
 * @param scale - active canvas scale.
 * @param minWidth - smallest visible bar width in pixels.
 * @returns bar geometry.
 */
export function timelineBar(range: TimelineRange, scale: TimelineScale, minWidth = 6): TimelineBarGeometry {
  const start = Math.max(range.startDay, scale.bounds.startDay)
  const boundedEnd = Math.max(range.endDay, start)
  const end = Math.min(boundedEnd, scale.bounds.endDay - 1)
  const rawLeft = (start - scale.bounds.startDay) * scale.dayWidth
  const rawWidth = (Math.max(start, end) - start + 1) * scale.dayWidth
  const width = Math.max(minWidth, Math.min(scale.width, rawWidth))
  const left = Math.max(0, Math.min(rawLeft, scale.width - width))
  return { left, width }
}

/** Pixel placement of one day-centered marker. */
export interface TimelineMarkerGeometry {
  readonly left: number
}

/**
 * Center a milestone or today marker in its civil day cell; markers outside the
 * bounds return undefined.
 * @param day - UTC day number.
 * @param scale - active canvas scale.
 * @returns marker geometry, or undefined outside bounds.
 */
export function timelineMarker(day: number, scale: TimelineScale): TimelineMarkerGeometry | undefined {
  if (day < scale.bounds.startDay || day >= scale.bounds.endDay) return undefined
  return { left: (day - scale.bounds.startDay + 0.5) * scale.dayWidth }
}

/** Timeline display options persisted inside a saved project or work-item view. */
export interface TimelineViewSettings {
  /** Scale density: day, month, quarter, half-year or year. */
  readonly zoom: TimelineZoom
  /** Whether the left row-head column is visible. */
  readonly showHead: boolean
  /** Whether the today line is drawn. */
  readonly showToday: boolean
  /** Whether milestone markers are drawn. */
  readonly showMilestones: boolean
  /** Whether undated rows stay visible in the unscheduled drawer. */
  readonly showUnscheduled: boolean
}

/** Default timeline settings, applied to views saved before timeline options existed. */
export const DEFAULT_TIMELINE_VIEW_SETTINGS: TimelineViewSettings = {
  zoom: DEFAULT_TIMELINE_ZOOM,
  showHead: true,
  showToday: true,
  showMilestones: true,
  showUnscheduled: true,
}

/**
 * Validate a persisted timeline settings block; older or malformed views get
 * the defaults field by field instead of failing the whole view.
 * @param raw - stored settings object.
 * @returns normalized settings.
 */
export function parseTimelineViewSettings(raw: unknown): TimelineViewSettings {
  const record = raw !== null && typeof raw === "object" ? raw as Record<string, unknown> : {}
  const zoom = typeof record["zoom"] === "string" && (TIMELINE_ZOOMS as readonly string[]).includes(record["zoom"])
    ? record["zoom"] as TimelineZoom
    : DEFAULT_TIMELINE_ZOOM
  return {
    zoom,
    showHead: record["showHead"] !== false,
    showToday: record["showToday"] !== false,
    showMilestones: record["showMilestones"] !== false,
    showUnscheduled: record["showUnscheduled"] !== false,
  }
}

/**
 * Whether two timeline settings blocks are equal.
 * @param left - first settings block.
 * @param right - second settings block.
 * @returns true when every display choice matches.
 */
export function sameTimelineViewSettings(left: TimelineViewSettings, right: TimelineViewSettings): boolean {
  return left.zoom === right.zoom
    && left.showHead === right.showHead
    && left.showToday === right.showToday
    && left.showMilestones === right.showMilestones
    && left.showUnscheduled === right.showUnscheduled
}
