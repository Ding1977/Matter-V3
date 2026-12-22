/**
 * Pure scheduling model for the timeline / progress view.
 *
 * Turns civil dates plus milestones into a pixel canvas: padded bounds, a
 * continuously zoomable day-width scale, density-driven tick bands, bar
 * rectangles, day-centered markers and the today line. Nothing here touches
 * React, the DOM or saved-view state, so every timeline surface shares one
 * geometry truth and the date math is unit-testable with fixed civil dates.
 *
 * Bounds and tick ranges are half-open (`startDay` inclusive, `endDay`
 * exclusive); a bar range covers whole inclusive civil days. Day numbers count
 * UTC midnights so formatting never shifts with the local timezone.
 *
 * Zoom is a continuous number of CSS pixels per civil day (clamped), not a set
 * of fixed presets: tick units are picked from the rendered density so zooming
 * changes smoothly without hard-coded levels.
 *
 * @module @matter/ui-matter/client/timeline-model
 */

/** Continuous zoom factor: CSS pixels per civil day. */
export type TimelineZoom = number

/** Smallest allowed zoom in pixels per day. */
export const TIMELINE_ZOOM_MIN = 0.5

/** Largest allowed zoom in pixels per day. */
export const TIMELINE_ZOOM_MAX = 24

/** Default zoom in pixels per day (about a month per 150px). */
export const DEFAULT_TIMELINE_ZOOM = 5

/** Multiplier for zoom in/out step buttons. */
export const TIMELINE_ZOOM_STEP = 1.25

/** Slider step in log2 zoom units. */
export const TIMELINE_ZOOM_SLIDER_STEP = 0.05

/** Minimum canvas width used when expanding bounds around a short range. */
export const MIN_CANVAS_WIDTH = 480

const MS_PER_DAY = 86_400_000

/** Legacy preset names kept readable when loading old saved views. */
const LEGACY_ZOOM_PX: Readonly<Record<string, number>> = {
  day: 22,
  month: 5,
  quarter: 1.6,
  half_year: 0.9,
  year: 0.5,
}

/**
 * Clamp a zoom value into the supported pixels-per-day range; invalid values
 * fall back to the default.
 * @param value - candidate zoom.
 * @returns finite zoom within bounds.
 */
export function clampTimelineZoom(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_TIMELINE_ZOOM
  return Math.min(TIMELINE_ZOOM_MAX, Math.max(TIMELINE_ZOOM_MIN, value))
}

/**
 * Step a zoom value by one in/out multiplier, clamped.
 * @param zoom - current zoom.
 * @param direction - +1 to zoom in, -1 to zoom out.
 * @returns the next clamped zoom.
 */
export function stepTimelineZoom(zoom: number, direction: 1 | -1): number {
  return clampTimelineZoom(clampTimelineZoom(zoom) * (direction > 0 ? TIMELINE_ZOOM_STEP : 1 / TIMELINE_ZOOM_STEP))
}

/**
 * Convert zoom to a logarithmic slider position in log2 pixels-per-day.
 * @param zoom - pixels per day.
 * @returns slider value.
 */
export function zoomToSlider(zoom: number): number {
  return Math.log2(clampTimelineZoom(zoom))
}

/**
 * Convert a logarithmic slider position back into a clamped zoom.
 * @param value - slider value in log2 space.
 * @returns clamped pixels per day.
 */
export function sliderToZoom(value: number): number {
  return clampTimelineZoom(2 ** value)
}

/** Inclusive civil-day range drawn on the canvas. */
export interface TimelineRange {
  readonly startDay: number
  readonly endDay: number
}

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
 * Compute padded canvas bounds around dated ranges. Padding scales with the
 * zoom so the edge margin stays near 20px; a minimum canvas width keeps very
 * short ranges readable and fills the visible pane.
 * @param ranges - dated ranges; undated entries are ignored.
 * @param zoom - pixels per day.
 * @param minWidth - minimum canvas width in pixels.
 * @returns half-open bounds, or undefined when no range is dated.
 */
export function timelineBounds(
  ranges: readonly (TimelineRange | undefined)[],
  zoom: number,
  minWidth = MIN_CANVAS_WIDTH,
): TimelineBounds | undefined {
  let first: number | undefined
  let last: number | undefined
  for (const range of ranges) {
    if (range === undefined) continue
    first = first === undefined ? range.startDay : Math.min(first, range.startDay)
    last = last === undefined ? range.endDay : Math.max(last, range.endDay)
  }
  if (first === undefined || last === undefined) return undefined
  const dayWidth = clampTimelineZoom(zoom)
  const pad = Math.max(2, Math.round(20 / dayWidth))
  let start = first - pad
  let end = last + 1 + pad
  const minSpan = Math.ceil(minWidth / dayWidth)
  if (end - start < minSpan) {
    const extra = minSpan - (end - start)
    start -= Math.floor(extra / 2)
    end = start + minSpan
  }
  return { startDay: start, endDay: end }
}

/**
 * Compute the zoom that fits the dated range into an available canvas width.
 * @param ranges - dated ranges; undated entries are ignored.
 * @param availableWidth - visible canvas width in pixels.
 * @returns clamped zoom, or undefined when no range is dated.
 */
export function fitTimelineZoom(
  ranges: readonly (TimelineRange | undefined)[],
  availableWidth: number,
): number | undefined {
  let first: number | undefined
  let last: number | undefined
  for (const range of ranges) {
    if (range === undefined) continue
    first = first === undefined ? range.startDay : Math.min(first, range.startDay)
    last = last === undefined ? range.endDay : Math.max(last, range.endDay)
  }
  if (first === undefined || last === undefined) return undefined
  const spanDays = Math.max(1, last - first + 1)
  const usable = Math.max(80, availableWidth - 40)
  return clampTimelineZoom(usable / spanDays)
}

/** One labeled header segment with pixel placement. */
export interface TimelineTick {
  readonly startDay: number
  readonly endDay: number
  readonly left: number
  readonly width: number
  readonly label: string
}

/** Calendar unit used by one tick band. */
export type TimelineTickUnit = "day" | "week" | "month" | "quarter" | "half_year" | "year"

/** Pixel geometry of the timeline canvas at one zoom and bounds. */
export interface TimelineScale {
  readonly zoom: TimelineZoom
  readonly bounds: TimelineBounds
  readonly dayWidth: number
  readonly width: number
  readonly majorUnit: TimelineTickUnit
  readonly minorUnit: TimelineTickUnit
  readonly major: readonly TimelineTick[]
  readonly minor: readonly TimelineTick[]
}

const UNIT_ORDER: readonly TimelineTickUnit[] = ["day", "week", "month", "quarter", "half_year", "year"]

const UNIT_APPROX_DAYS: Readonly<Record<TimelineTickUnit, number>> = {
  day: 1,
  week: 7,
  month: 30.4375,
  quarter: 91.3125,
  half_year: 182.625,
  year: 365.25,
}

/** Smallest readable width before a tick unit becomes too crowded. */
const UNIT_MIN_LABEL_PX: Readonly<Record<TimelineTickUnit, number>> = {
  day: 18,
  week: 32,
  month: 36,
  quarter: 28,
  half_year: 42,
  year: 32,
}

/** Smallest comfortable width for the coarser (major) tick band. */
const MIN_MAJOR_PX = 90

/**
 * Choose major/minor tick units for a rendered day width; denser zooms pick
 * finer units automatically.
 * @param dayWidth - pixels per civil day.
 * @returns unit pair for the two header bands.
 */
export function timelineTickUnits(dayWidth: number): { readonly minor: TimelineTickUnit; readonly major: TimelineTickUnit } {
  const width = clampTimelineZoom(dayWidth)
  const minor = UNIT_ORDER.find(unit => UNIT_APPROX_DAYS[unit] * width >= UNIT_MIN_LABEL_PX[unit]) ?? "year"
  const minorIndex = UNIT_ORDER.indexOf(minor)
  const coarser = UNIT_ORDER.slice(minorIndex + 1)
  const major = coarser.find(unit => UNIT_APPROX_DAYS[unit] * width >= MIN_MAJOR_PX) ?? coarser[0] ?? minor
  return { minor, major }
}

const EN_MONTHS: readonly string[] = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
]

function partsOf(day: number): { readonly year: number; readonly month: number; readonly day: number } {
  const date = new Date(day * MS_PER_DAY)
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate() }
}

function dayFromParts(year: number, month: number, day: number): number {
  return Date.UTC(year, month - 1, day) / MS_PER_DAY
}

function unitStart(day: number, unit: TimelineTickUnit): number {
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

function nextUnitStart(start: number, unit: TimelineTickUnit): number {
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

function tickLabel(unit: TimelineTickUnit, anchorDay: number, locale: "zh" | "en", withYear: boolean): string {
  const parts = partsOf(anchorDay)
  switch (unit) {
    case "day": return String(parts.day)
    case "week": return `${String(parts.month)}/${String(parts.day)}`
    case "month":
      if (locale === "zh") return withYear ? `${String(parts.year)}年${String(parts.month)}月` : `${String(parts.month)}月`
      return withYear
        ? `${EN_MONTHS[parts.month - 1] ?? String(parts.month)} ${String(parts.year)}`
        : EN_MONTHS[parts.month - 1] ?? String(parts.month)
    case "quarter": {
      const quarter = Math.floor((parts.month - 1) / 3) + 1
      if (!withYear) return `Q${String(quarter)}`
      return locale === "zh" ? `${String(parts.year)}年Q${String(quarter)}` : `Q${String(quarter)} ${String(parts.year)}`
    }
    case "half_year": {
      const half = parts.month <= 6 ? 1 : 2
      if (locale === "zh") {
        return withYear
          ? `${String(parts.year)}年${half === 1 ? "上半年" : "下半年"}`
          : half === 1 ? "上半年" : "下半年"
      }
      return withYear ? `H${String(half)} ${String(parts.year)}` : `H${String(half)}`
    }
    case "year": return locale === "zh" ? `${String(parts.year)}年` : String(parts.year)
  }
}

function ticksIn(
  bounds: TimelineBounds,
  unit: TimelineTickUnit,
  dayWidth: number,
  locale: "zh" | "en",
  withYear: boolean,
): TimelineTick[] {
  const ticks: TimelineTick[] = []
  let anchor = unitStart(bounds.startDay, unit)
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
    if (ticks.length > 12_000) break
  }
  return ticks
}

/**
 * Build the full pixel scale (ticks and canvas width) for one continuous zoom
 * and bounds.
 * @param bounds - half-open canvas bounds.
 * @param zoom - pixels per civil day.
 * @param locale - label language, `"zh"` or `"en"`.
 * @returns scale with density-selected major/minor tick bands.
 */
export function buildTimelineScale(
  bounds: TimelineBounds,
  zoom: number,
  locale: "zh" | "en" = "zh",
): TimelineScale {
  const dayWidth = clampTimelineZoom(zoom)
  const width = (bounds.endDay - bounds.startDay) * dayWidth
  const units = timelineTickUnits(dayWidth)
  return {
    zoom: dayWidth,
    bounds,
    dayWidth,
    width,
    majorUnit: units.major,
    minorUnit: units.minor,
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
  /** Continuous zoom in pixels per civil day. */
  readonly zoom: TimelineZoom
  /** Whether the left row-head column is visible. */
  readonly showHead: boolean
  /** Whether the today line is drawn. */
  readonly showToday: boolean
  /** Whether milestone markers are drawn. */
  readonly showMilestones: boolean
  /** Whether undated rows stay visible in the unscheduled rail. */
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
 * Validate a persisted timeline settings block; older preset names map to
 * their nearest pixels-per-day value and malformed fields fall back to defaults.
 * @param raw - stored settings object.
 * @returns normalized settings.
 */
export function parseTimelineViewSettings(raw: unknown): TimelineViewSettings {
  const record = raw !== null && typeof raw === "object" ? raw as Record<string, unknown> : {}
  const rawZoom = record["zoom"]
  let zoom = DEFAULT_TIMELINE_ZOOM
  if (typeof rawZoom === "number" && Number.isFinite(rawZoom)) zoom = clampTimelineZoom(rawZoom)
  else if (typeof rawZoom === "string" && LEGACY_ZOOM_PX[rawZoom] !== undefined) zoom = LEGACY_ZOOM_PX[rawZoom]!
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
