/**
 * Pure scheduling model for the timeline / progress view.
 *
 * Turns civil dates into an unbounded pixel canvas: a continuously zoomable
 * day-width scale, a pannable view-start day, density-driven tick bands
 * generated only for the visible window, bar rectangles, day-centered markers
 * and the today marker. Nothing here touches React, the DOM or saved-view
 * state, so every timeline surface shares one geometry truth and the date math
 * is unit-testable with fixed civil dates.
 *
 * Ranges are half-open (`startDay` inclusive, `endDay` exclusive); a bar range
 * covers whole inclusive civil days. Day numbers count UTC midnights so
 * formatting never shifts with the local timezone. The canvas has no fixed
 * start or end: `startDay` can be any past or future day and ticks are
 * generated on demand for the viewport plus buffer.
 *
 * Zoom is a continuous number of CSS pixels per civil day (clamped), not a set
 * of fixed presets: tick units are picked from the rendered density so zooming
 * changes smoothly without hard-coded levels. The six named levels only drive
 * the zoom control presets and the displayed density label.
 *
 * @module @matter/ui-matter/client/timeline-model
 */

/** Continuous zoom factor: CSS pixels per civil day. */
export type TimelineZoom = number

/** Smallest allowed zoom in pixels per day. */
export const TIMELINE_ZOOM_MIN = 0.1

/** Largest allowed zoom in pixels per day. */
export const TIMELINE_ZOOM_MAX = 24

/** Default zoom in pixels per day (about a month per 150px). */
export const DEFAULT_TIMELINE_ZOOM = 5

/** Multiplier for zoom in/out step buttons. */
export const TIMELINE_ZOOM_STEP = 1.25

/** Slider step in log2 zoom units kept for legacy callers. */
export const TIMELINE_ZOOM_SLIDER_STEP = 0.05

/** Horizontal buffer rendered around the viewport so panning stays seamless. */
export const TIMELINE_VIEW_BUFFER_PX = 160

/** Smallest readable bar width in pixels, also used for same-day pills. */
export const TIMELINE_BAR_MIN_WIDTH = 20

const MS_PER_DAY = 86_400_000

/** Named density levels shown in the zoom control. */
export type TimelineLevel = "day" | "week" | "month" | "quarter" | "half_year" | "year"

/** Named density levels in fine-to-coarse display order. */
export const TIMELINE_ZOOM_LEVELS: readonly TimelineLevel[] = [
  "day", "week", "month", "quarter", "half_year", "year",
]

/** Pixels-per-day value selected by each density level preset. */
export const TIMELINE_ZOOM_PRESETS: Readonly<Record<TimelineLevel, number>> = {
  day: 22,
  week: 8,
  month: 2.5,
  quarter: 0.9,
  half_year: 0.25,
  year: 0.12,
}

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

/** Inclusive civil-day range used by entries and date helpers. */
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

/** Half-open day interval (`startDay` inclusive, `endDay` exclusive). */
export interface TimelineBounds {
  readonly startDay: number
  readonly endDay: number
}

/**
 * Compute the enclosing half-open bounds of dated ranges.
 * @param ranges - dated ranges; undated entries are ignored.
 * @returns bounds, or undefined when no range is dated.
 */
export function timelineDatedBounds(ranges: readonly (TimelineRange | undefined)[]): TimelineBounds | undefined {
  let first: number | undefined
  let last: number | undefined
  for (const range of ranges) {
    if (range === undefined) continue
    first = first === undefined ? range.startDay : Math.min(first, range.startDay)
    last = last === undefined ? range.endDay : Math.max(last, range.endDay)
  }
  if (first === undefined || last === undefined) return undefined
  return { startDay: first, endDay: last + 1 }
}

/**
 * Pixel canvas projection: which civil day sits at the left edge, how many
 * pixels one civil day occupies and how wide the visible time pane is.
 */
export interface TimelineCanvas {
  /** Continuous day at the left edge of the time pane; may be fractional. */
  readonly startDay: number
  /** Pixels per civil day. */
  readonly dayWidth: number
  /** Visible time-pane width in CSS pixels, excluding the row-head column. */
  readonly width: number
}

/**
 * Build the half-open day interval covering the viewport plus a pixel buffer.
 * @param canvas - active canvas projection.
 * @param bufferPx - pixels rendered beyond each viewport edge.
 * @returns window bounds in continuous day numbers.
 */
export function timelineWindowBounds(canvas: TimelineCanvas, bufferPx = TIMELINE_VIEW_BUFFER_PX): TimelineBounds {
  const dayWidth = clampTimelineZoom(canvas.dayWidth)
  const width = Math.max(0, canvas.width)
  return {
    startDay: canvas.startDay - bufferPx / dayWidth,
    endDay: canvas.startDay + (width + bufferPx) / dayWidth,
  }
}

/**
 * Compute a view start that puts one civil day's cell center at the viewport
 * center.
 * @param day - UTC day number whose cell should appear centered.
 * @param canvasWidth - visible time-pane width in pixels.
 * @param dayWidth - pixels per civil day.
 * @returns continuous day at the left edge.
 */
export function timelineViewStartForDayCenter(day: number, canvasWidth: number, dayWidth: number): number {
  return day + 0.5 - Math.max(0, canvasWidth) / (2 * clampTimelineZoom(dayWidth))
}

/**
 * Center a dated range inside the viewport at the current zoom.
 * @param ranges - dated ranges; undated entries are ignored.
 * @param canvasWidth - visible time-pane width in pixels.
 * @param dayWidth - pixels per civil day.
 * @returns continuous day at the left edge, or undefined without dated ranges.
 */
export function timelineViewStartForRangeCenter(
  ranges: readonly (TimelineRange | undefined)[],
  canvasWidth: number,
  dayWidth: number,
): number | undefined {
  const bounds = timelineDatedBounds(ranges)
  if (bounds === undefined) return undefined
  const center = (bounds.startDay + bounds.endDay) / 2
  return center - Math.max(0, canvasWidth) / (2 * clampTimelineZoom(dayWidth))
}

/**
 * Compute a view start for first paint: center data when present, otherwise
 * center today so the initial screen never opens on an arbitrary blank block.
 * @param ranges - dated ranges; undated entries are ignored.
 * @param today - today's UTC day number.
 * @param canvasWidth - visible time-pane width in pixels.
 * @param dayWidth - pixels per civil day.
 * @returns continuous day at the left edge.
 */
export function initialTimelineViewStart(
  ranges: readonly (TimelineRange | undefined)[],
  today: number,
  canvasWidth: number,
  dayWidth: number,
): number {
  return timelineViewStartForRangeCenter(ranges, canvasWidth, dayWidth)
    ?? timelineViewStartForDayCenter(today, canvasWidth, dayWidth)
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
  const bounds = timelineDatedBounds(ranges)
  if (bounds === undefined) return undefined
  const spanDays = Math.max(1, bounds.endDay - bounds.startDay)
  const usable = Math.max(80, availableWidth - 40)
  return clampTimelineZoom(usable / spanDays)
}

/** Fitted zoom plus view start that centers the dated range with 20px margins. */
export interface TimelineFitView {
  readonly zoom: TimelineZoom
  readonly startDay: number
}

/**
 * Fit and center the dated range inside the available time-pane width.
 * @param ranges - dated ranges; undated entries are ignored.
 * @param availableWidth - visible canvas width in pixels.
 * @returns fitted zoom and view start, or undefined when no range is dated.
 */
export function fitTimelineView(
  ranges: readonly (TimelineRange | undefined)[],
  availableWidth: number,
): TimelineFitView | undefined {
  const bounds = timelineDatedBounds(ranges)
  const zoom = fitTimelineZoom(ranges, availableWidth)
  if (bounds === undefined || zoom === undefined) return undefined
  const spanDays = Math.max(1, bounds.endDay - bounds.startDay)
  const width = Math.max(80, availableWidth)
  return {
    zoom,
    startDay: bounds.startDay - (width / zoom - spanDays) / 2,
  }
}

/**
 * Pan the view start by a pixel delta; positive deltas reveal later dates.
 * @param startDay - current continuous left-edge day.
 * @param deltaPx - horizontal content delta in pixels.
 * @param dayWidth - pixels per civil day.
 * @returns next continuous left-edge day.
 */
export function panTimelineViewStart(startDay: number, deltaPx: number, dayWidth: number): number {
  return startDay + deltaPx / clampTimelineZoom(dayWidth)
}

/**
 * Compute the next view start that keeps the anchor day under the same pixel
 * while zoom changes. Omitting `anchorX` anchors the viewport center.
 * @param startDay - current continuous left-edge day.
 * @param currentDayWidth - current pixels per civil day.
 * @param nextDayWidth - target pixels per civil day.
 * @param canvasWidth - visible time-pane width in pixels.
 * @param anchorX - optional anchor pixel measured from the pane's left edge.
 * @returns next continuous left-edge day.
 */
export function anchorTimelineZoom(
  startDay: number,
  currentDayWidth: number,
  nextDayWidth: number,
  canvasWidth: number,
  anchorX?: number,
): number {
  const current = clampTimelineZoom(currentDayWidth)
  const next = clampTimelineZoom(nextDayWidth)
  const x = anchorX ?? Math.max(0, canvasWidth) / 2
  const anchorDay = startDay + x / current
  return anchorDay - x / next
}

/**
 * Format the visible civil-day span as an ISO range label.
 * @param startDay - continuous left-edge day.
 * @param canvasWidth - visible time-pane width in pixels.
 * @param dayWidth - pixels per civil day.
 * @returns `YYYY-MM-DD – YYYY-MM-DD` spanning the visible days.
 */
export function timelineRangeLabel(startDay: number, canvasWidth: number, dayWidth: number): string {
  const visibleDays = Math.max(1, canvasWidth) / clampTimelineZoom(dayWidth)
  const first = Math.floor(startDay)
  const last = Math.max(first, Math.ceil(startDay + visibleDays - 1e-9) - 1)
  return `${isoDay(first)} – ${isoDay(last)}`
}

/** One labeled header segment with pixel placement relative to the canvas. */
export interface TimelineTick {
  readonly startDay: number
  readonly endDay: number
  readonly left: number
  readonly width: number
  readonly label: string
}

/** Calendar unit used by one tick band. */
export type TimelineTickUnit = TimelineLevel

/** Pixel geometry of the timeline header ticks for one canvas window. */
export interface TimelineWindowScale {
  readonly dayWidth: number
  readonly width: number
  readonly window: TimelineBounds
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

/** Smallest tick-cell width that keeps a full label readable without overlap. */
const UNIT_MIN_LABEL_PX: Readonly<Record<TimelineTickUnit, number>> = {
  day: 18,
  week: 32,
  month: 36,
  quarter: 28,
  half_year: 42,
  year: 36,
}

/** Smallest comfortable width for the coarser (major) tick band. */
const MIN_MAJOR_PX = 90

/** Horizontal padding inside a tick cell before its label text. */
export const TIMELINE_TICK_LABEL_PADDING = 4

/**
 * Estimate the rendered width of a tick label conservatively (CJK glyphs are
 * wider than digits, slash and spaces).
 * @param label - tick label text.
 * @returns estimated width in CSS pixels at the 10.5px header font.
 */
export function estimateTimelineLabelWidth(label: string): number {
  let width = 0
  for (const char of label) {
    const code = char.codePointAt(0) ?? 0
    width += code > 127 ? 10 : 6
  }
  return width
}

/**
 * Whether a tick label fits fully inside the visible canvas without clipping
 * or overlapping the next tick cell.
 * @param tick - tick placement.
 * @param unit - tick band unit.
 * @param withYear - whether the tick includes a year prefix.
 * @param locale - label language.
 * @param canvasWidth - visible time-pane width in pixels.
 * @returns true when the renderer should show the label.
 */
export function timelineTickLabelFits(
  tick: TimelineTick,
  unit: TimelineTickUnit,
  withYear: boolean,
  locale: "zh" | "en",
  canvasWidth: number,
): boolean {
  const width = estimateTimelineLabelWidth(tickLabel(unit, tick.startDay, locale, withYear)) + TIMELINE_TICK_LABEL_PADDING
  if (width > tick.width + 0.5) return false
  if (tick.left < 0) return false
  return tick.left + width <= canvasWidth + 0.5
}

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

/**
 * Resolve the density level label for a continuous zoom.
 * @param zoom - pixels per civil day.
 * @returns level matching the minor tick unit.
 */
export function timelineZoomLevel(zoom: number): TimelineLevel {
  return timelineTickUnits(zoom).minor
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

function ticksBetween(
  window: TimelineBounds,
  unit: TimelineTickUnit,
  originDay: number,
  dayWidth: number,
  locale: "zh" | "en",
  withYear: boolean,
): TimelineTick[] {
  const ticks: TimelineTick[] = []
  let anchor = unitStart(Math.floor(window.startDay), unit)
  while (anchor < window.endDay) {
    const next = nextUnitStart(anchor, unit)
    if (next > window.startDay) {
      ticks.push({
        startDay: anchor,
        endDay: next,
        left: (anchor - originDay) * dayWidth,
        width: (next - anchor) * dayWidth,
        label: tickLabel(unit, anchor, locale, withYear),
      })
    }
    anchor = next
    if (ticks.length > 2000) break
  }
  return ticks
}

/**
 * Build only the tick bands intersecting the visible viewport plus buffer; no
 * ticks are generated for dates outside the window.
 * @param canvas - active canvas projection.
 * @param locale - label language, `"zh"` or `"en"`.
 * @param bufferPx - pixels rendered beyond each viewport edge.
 * @returns density-selected major/minor ticks relative to the canvas origin.
 */
export function buildTimelineWindowScale(
  canvas: TimelineCanvas,
  locale: "zh" | "en" = "zh",
  bufferPx = TIMELINE_VIEW_BUFFER_PX,
): TimelineWindowScale {
  const dayWidth = clampTimelineZoom(canvas.dayWidth)
  const width = Math.max(0, canvas.width)
  const window = timelineWindowBounds({ ...canvas, dayWidth, width }, bufferPx)
  const units = timelineTickUnits(dayWidth)
  return {
    dayWidth,
    width,
    window,
    majorUnit: units.major,
    minorUnit: units.minor,
    major: ticksBetween(window, units.major, canvas.startDay, dayWidth, locale, true),
    minor: ticksBetween(window, units.minor, canvas.startDay, dayWidth, locale, false),
  }
}

/** Pixel rectangle of one bar inside the unbounded canvas. */
export interface TimelineBarGeometry {
  readonly left: number
  readonly width: number
  /** True when the entry starts and ends on the same civil day. */
  readonly singleDay: boolean
}

/**
 * Position an inclusive range as a pixel bar relative to the canvas start.
 * Narrow bars widen to `minWidth` around their center so same-day entries read
 * as a dot/pill instead of a 6px sliver; coordinates are not clamped to the
 * viewport because the canvas pans infinitely.
 * @param range - inclusive day range.
 * @param canvas - active canvas projection.
 * @param minWidth - smallest readable bar width in pixels.
 * @returns bar geometry relative to the canvas left edge.
 */
export function timelineBar(
  range: TimelineRange,
  canvas: TimelineCanvas,
  minWidth = TIMELINE_BAR_MIN_WIDTH,
): TimelineBarGeometry {
  const dayWidth = clampTimelineZoom(canvas.dayWidth)
  const rawLeft = (range.startDay - canvas.startDay) * dayWidth
  const rawWidth = (range.endDay - range.startDay + 1) * dayWidth
  const singleDay = range.startDay === range.endDay
  const floor = Math.max(1, minWidth)
  if (rawWidth >= floor) return { left: rawLeft, width: rawWidth, singleDay }
  const center = rawLeft + rawWidth / 2
  return { left: center - floor / 2, width: floor, singleDay }
}

/** Pixel placement of one day-centered marker. */
export interface TimelineMarkerGeometry {
  readonly left: number
}

/**
 * Center a milestone or today marker in its civil day cell. The canvas is
 * unbounded, so coordinates may fall outside the viewport.
 * @param day - UTC day number.
 * @param canvas - active canvas projection.
 * @returns marker geometry relative to the canvas left edge.
 */
export function timelineMarker(day: number, canvas: TimelineCanvas): TimelineMarkerGeometry {
  const dayWidth = clampTimelineZoom(canvas.dayWidth)
  return { left: (day - canvas.startDay + 0.5) * dayWidth }
}

/** Optional property column rendered in the fixed timeline row-head list. */
export type TimelineColumnKey =
  | "id" | "type" | "status" | "priority" | "assignee"
  | "start" | "due" | "progress" | "health" | "labels" | "milestone"
  | "created" | "updated"

/** Column keys in display order. */
export const TIMELINE_COLUMN_KEYS: readonly TimelineColumnKey[] = [
  "id", "type", "status", "priority", "assignee",
  "start", "due", "progress", "health", "labels", "milestone",
  "created", "updated",
]

/** Left-column visibility settings for one timeline view. */
export type TimelineColumnSettings = Readonly<Record<TimelineColumnKey, boolean>>

/** Default work-item row-head columns: compact identifiers, type/priority and both dates. */
export const DEFAULT_TIMELINE_COLUMNS: TimelineColumnSettings = {
  id: true,
  type: true,
  status: false,
  priority: true,
  assignee: false,
  start: true,
  due: true,
  progress: false,
  health: false,
  labels: false,
  milestone: false,
  created: false,
  updated: false,
}

/**
 * Validate a persisted column-settings block, falling back per key.
 * @param raw - stored columns object.
 * @param fallback - defaults used for missing or malformed keys.
 * @returns normalized column settings.
 */
export function parseTimelineColumnSettings(
  raw: unknown,
  fallback: TimelineColumnSettings = DEFAULT_TIMELINE_COLUMNS,
): TimelineColumnSettings {
  const record = raw !== null && typeof raw === "object" ? raw as Record<string, unknown> : {}
  const columns = {} as Record<TimelineColumnKey, boolean>
  for (const key of TIMELINE_COLUMN_KEYS) {
    const value = record[key]
    columns[key] = typeof value === "boolean" ? value : fallback[key]
  }
  return columns
}

/**
 * Whether two column-settings blocks agree on every key.
 * @param left - first block.
 * @param right - second block.
 * @returns true when every column flag matches.
 */
export function sameTimelineColumnSettings(left: TimelineColumnSettings, right: TimelineColumnSettings): boolean {
  return TIMELINE_COLUMN_KEYS.every(key => left[key] === right[key])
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
  /** Visible property columns in the fixed row-head list. */
  readonly columns: TimelineColumnSettings
}

/** Default timeline settings, applied to views saved before timeline options existed. */
export const DEFAULT_TIMELINE_VIEW_SETTINGS: TimelineViewSettings = {
  zoom: DEFAULT_TIMELINE_ZOOM,
  showHead: true,
  showToday: true,
  showMilestones: true,
  showUnscheduled: true,
  columns: DEFAULT_TIMELINE_COLUMNS,
}

/**
 * Validate a persisted timeline settings block; older preset names map to
 * their nearest pixels-per-day value and malformed fields fall back to defaults.
 * @param raw - stored settings object.
 * @param fallbackColumns - column defaults for the owning view kind.
 * @returns normalized settings.
 */
export function parseTimelineViewSettings(
  raw: unknown,
  fallbackColumns: TimelineColumnSettings = DEFAULT_TIMELINE_COLUMNS,
): TimelineViewSettings {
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
    columns: parseTimelineColumnSettings(record["columns"], fallbackColumns),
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
    && sameTimelineColumnSettings(left.columns, right.columns)
}
