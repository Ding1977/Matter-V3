/**
 * Generic timeline / progress view shell: a fixed row-head column beside an
 * infinitely pannable, viewport-virtualized time canvas, with an optional
 * collapsible unscheduled rail on the right. It owns drawing and local UI
 * choices (pan position, zoom anchor, group collapse, today jump); callers
 * supply entries/groups and persist zoom/display flags in their saved view.
 *
 * Geometry comes from `timeline-model.ts`; the canvas has no fixed start or
 * end. Mouse drag, horizontal wheel / Shift+wheel and arrow keys pan the view
 * start, while drag handles on bars and milestones still reschedule them.
 * Zoom is continuous pixels-per-day (density control, step buttons, wheel or
 * pinch) and keeps the viewport center or pointer day anchored.
 *
 * @module @matter/ui-matter/client/views/TimelineView
 */

import {
  Fragment, useEffect, useLayoutEffect, useRef, useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react"
import type { Translate } from "../locale.ts"
import {
  DEFAULT_TIMELINE_ZOOM,
  TIMELINE_BAR_MIN_WIDTH,
  TIMELINE_VIEW_BUFFER_PX,
  anchorTimelineZoom,
  estimateTimelineLabelWidth,
  buildTimelineWindowScale,
  civilDay,
  clampTimelineZoom,
  dateRange,
  fitTimelineView,
  initialTimelineViewStart,
  isoDay,
  panTimelineViewStart,
  timelineBar,
  timelineMarker,
  timelineRangeLabel,
  timelineTickLabelFits,
  timelineViewStartForDayCenter,
  todayCivilDay,
  type TimelineCanvas,
  type TimelineRange,
  type TimelineTick,
  type TimelineZoom,
} from "../timeline-model.ts"
import { TimelineZoomControl } from "./TimelineZoomControl.tsx"
import css from "./timeline-view.module.css"

/** One milestone marker drawn on an entry's row. */
export interface TimelineMilestoneMarker {
  /** Stable milestone id. */
  readonly id: string
  /** Display title shown in the marker label and tooltip. */
  readonly title: string
  /** Civil target date `YYYY-MM-DD`. */
  readonly date: string
  /** Derived milestone state (`done` / `overdue` / `next` / `open`). */
  readonly state?: string
  /** Drag-to-reschedule disabled when false; defaults to enabled when the callback exists. */
  readonly reschedulable?: boolean
}

/** One dated row in the timeline. */
export interface TimelineEntry {
  /** Stable row id passed to `onOpen`. */
  readonly id: string
  /** Visible row title. */
  readonly title: string
  /** Secondary line under the title (key, status, etc.). */
  readonly subtitle?: string
  /** Leading icon or color dot. */
  readonly icon?: ReactNode
  /** Inline badges rendered on the meta line. */
  readonly badges?: ReactNode
  /** Civil start date; a missing start uses the end date. */
  readonly startDate?: string
  /** Civil end date; a missing end uses the start date. */
  readonly endDate?: string
  /** Completion ratio in 0..1, or null/undefined when not measurable. */
  readonly progress?: number | null
  /** Bar tone: active / completed / paused / planned / canceled / off. */
  readonly tone?: string
  /** Short label shown inside the bar (for example the target date). */
  readonly barLabel?: string
  /** Tooltip for the bar; defaults to `barLabel`. */
  readonly barTitle?: string
  /** Milestone markers drawn when `showMilestones` is true. */
  readonly milestones?: readonly TimelineMilestoneMarker[]
  /** Pre-selected state when `selectedId` is not supplied by the caller. */
  readonly selected?: boolean
  /** Interactive drag-to-reschedule disabled when false; defaults to enabled when `onReschedule` exists. */
  readonly reschedulable?: boolean
  /** Nested child rows rendered under this row with indentation and a collapse control. */
  readonly children?: readonly TimelineEntry[]
}

/** One collapsible group of timeline entries. An empty title renders no group row. */
export interface TimelineGroup {
  /** Stable group id; collapse state is local to this id. */
  readonly id: string
  /** Group heading; empty means the entries are ungrouped. */
  readonly title: string
  /** Optional count shown beside the heading. */
  readonly count?: number
  /** Grouped rows. */
  readonly entries: readonly TimelineEntry[]
}

/** One vertical reference marker drawn across every dated row (project milestones). */
export interface TimelineReferenceMarker {
  /** Stable marker id. */
  readonly id: string
  /** Display title shown in the marker tooltip. */
  readonly title: string
  /** Civil date `YYYY-MM-DD`. */
  readonly date: string
  /** Derived milestone state (`done` / `overdue` / `next` / `open`). */
  readonly state?: string
}

/** One undated entry listed in the right unscheduled rail. */
export interface TimelineUnscheduledItem {
  /** Stable entry id passed to `onOpen`. */
  readonly id: string
  /** Visible entry title. */
  readonly title: string
  /** Optional trailing key or status label. */
  readonly label?: string
  /** Leading icon. */
  readonly icon?: ReactNode
  /** Extra DOM attributes, for example a caller's row identifier. */
  readonly attrs?: Readonly<Record<string, string>>
}

/** Props for {@link TimelineView}. */
export interface TimelineViewProps {
  /** Grouped entries; undated entries appear as head-only rows. */
  readonly groups: readonly TimelineGroup[]
  /** Dictionary lookup. */
  readonly t: Translate
  /** Active continuous zoom in pixels per civil day. */
  readonly zoom: TimelineZoom
  /** Called when the zoom control, step buttons or wheel zoom changes. */
  readonly onZoomChange: (zoom: TimelineZoom) => void
  /** Whether the left row-head column is visible. Defaults to true. */
  readonly showHead?: boolean
  /** Called when the show/hide list button is pressed; omit to hide that control. */
  readonly onShowHeadChange?: (show: boolean) => void
  /** Draw the today vertical line. Defaults to true. */
  readonly showToday?: boolean
  /** Draw milestone markers. Defaults to true. */
  readonly showMilestones?: boolean
  /** Selected row id for visual highlight. */
  readonly selectedId?: string
  /** Called when a row head or bar is activated. */
  readonly onOpen: (id: string) => void
  /** Override today's civil day (tests and deterministic previews). */
  readonly todayDay?: number
  /** Shown in place of the canvas when no entry has a drawable date. */
  readonly emptyText?: string
  /** Reference markers drawn vertically on every row when `showMilestones` is true. */
  readonly markers?: readonly TimelineReferenceMarker[]
  /** Undated entries rendered in the collapsible right rail. */
  readonly unscheduled?: readonly TimelineUnscheduledItem[]
  /**
   * Called when a bar is dragged or resized to a new inclusive date range.
   * The caller persists the change (optimistically updating entries, reverting
   * and reporting on rejection); omit to keep task bars read-only.
   */
  readonly onReschedule?: (id: string, next: { readonly startDate: string; readonly endDate: string }) => void
  /** Called when a milestone marker is dragged to a new civil date; omit to keep markers read-only. */
  readonly onMilestoneReschedule?: (milestoneId: string, date: string) => void
}

const FALLBACK_HEAD_WIDTH = 190
const FALLBACK_VIEWPORT_WIDTH = 800
const MIN_CANVAS_WIDTH = 120
const PAN_THRESHOLD_PX = 3
const MAX_REFERENCE_TAG_LANES = 2
const REFERENCE_BAND_TOP = 44
const REFERENCE_TAG_LANE_HEIGHT = 14
const EN_MONTHS: readonly string[] = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
]

function cx(...names: readonly (string | false | undefined)[]): string {
  return names.filter((name): name is string => typeof name === "string" && name !== "").join(" ")
}

function progressPercent(progress: number | null | undefined): number | null {
  if (progress === undefined || progress === null || !Number.isFinite(progress)) return null
  return Math.round(Math.max(0, Math.min(1, progress)) * 100)
}

function snapDaysFor(dayWidth: number): number {
  return Math.max(1, Math.round(8 / dayWidth))
}

function collectEntries(groups: readonly TimelineGroup[]): TimelineEntry[] {
  const entries: TimelineEntry[] = []
  const visit = (entry: TimelineEntry): void => {
    entries.push(entry)
    for (const child of entry.children ?? []) visit(child)
  }
  for (const group of groups) {
    for (const entry of group.entries) visit(entry)
  }
  return entries
}

function todayPillLabel(day: number, locale: "zh" | "en"): string {
  const parts = isoDay(day).split("-")
  const month = Number(parts[1])
  const date = Number(parts[2])
  if (locale === "zh") return `${String(month)}月${String(date)}日`
  return `${EN_MONTHS[month - 1] ?? String(month)} ${String(date)}`
}

function referenceTagWidth(title: string): number {
  let width = 18
  for (const char of title) {
    const code = char.codePointAt(0) ?? 0
    width += code > 127 ? 9.5 : 5.8
  }
  return Math.min(96, Math.max(28, width))
}

type ZoomAnchor =
  | { readonly kind: "center" }
  | { readonly kind: "pointer"; readonly day: number; readonly x: number }
  | { readonly kind: "exact"; readonly zoom: number; readonly startDay: number }

type DragPreview =
  | { readonly kind: "bar"; readonly id: string; readonly startDay: number; readonly endDay: number }
  | { readonly kind: "milestone"; readonly id: string; readonly day: number }

interface ReferenceTagPlacement {
  readonly id: string
  readonly title: string
  readonly state?: string
  readonly date: string
  readonly left: number
  readonly lane: number
}

/**
 * Render grouped timeline entries with infinite pan, continuous zoom controls,
 * row heads, bars, milestone markers, a single today line with a date pill and
 * a collapsible unscheduled rail.
 * @param props - groups, zoom state, display flags and open callback.
 * @returns the timeline shell element.
 */
export function TimelineView(props: TimelineViewProps): ReactNode {
  const {
    groups, t, zoom, onZoomChange, showHead = true, onShowHeadChange,
    showToday = true, showMilestones = true, selectedId, onOpen, todayDay, emptyText,
    markers, unscheduled, onReschedule, onMilestoneReschedule,
  } = props
  const scrollRef = useRef<HTMLDivElement>(null)
  const headRef = useRef<HTMLDivElement>(null)
  const showHeadRef = useRef(showHead)
  showHeadRef.current = showHead
  const zoomValue = clampTimelineZoom(zoom)
  const zoomRef = useRef(zoomValue)
  zoomRef.current = zoomValue
  const onZoomChangeRef = useRef(onZoomChange)
  onZoomChangeRef.current = onZoomChange
  const [canvasWidth, setCanvasWidth] = useState(FALLBACK_VIEWPORT_WIDTH - FALLBACK_HEAD_WIDTH)
  const canvasWidthRef = useRef(canvasWidth)
  canvasWidthRef.current = canvasWidth
  const [headWidth, setHeadWidth] = useState(FALLBACK_HEAD_WIDTH)
  const headWidthRef = useRef(headWidth)
  headWidthRef.current = headWidth
  const [viewStartDay, setViewStartDay] = useState<number | null>(null)
  const [panning, setPanning] = useState(false)
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set())
  const [collapsedEntries, setCollapsedEntries] = useState<ReadonlySet<string>>(() => new Set())
  const [unscheduledCollapsed, setUnscheduledCollapsed] = useState(false)
  const [dragPreview, setDragPreview] = useState<DragPreview | null>(null)
  const dragMovedRef = useRef(false)
  const initializedRef = useRef(false)
  const zoomAnchorRef = useRef<ZoomAnchor | null>(null)
  const prevZoomRef = useRef(zoomValue)

  const today = todayDay ?? todayCivilDay()
  const tickLocale = t("editorLocale") === "en" ? "en" : "zh"
  const allEntries = collectEntries(groups)
  const entryRanges = allEntries.map(entry => dateRange(entry.startDate, entry.endDate))
  const datedRanges = entryRanges.filter((range): range is TimelineRange => range !== undefined)
  const resolvedStartDay = viewStartDay
    ?? initialTimelineViewStart(entryRanges, today, canvasWidth, zoomValue)
  const viewStartRef = useRef(resolvedStartDay)
  viewStartRef.current = resolvedStartDay

  const projection: TimelineCanvas = {
    startDay: resolvedStartDay,
    dayWidth: zoomValue,
    width: canvasWidth,
  }
  const windowScale = buildTimelineWindowScale(projection, tickLocale, TIMELINE_VIEW_BUFFER_PX)
  const majorTicks = windowScale.major
  const minorTicks = windowScale.minor
  const visibleMajorTicks = majorTicks.filter(tick => tick.left > 0.5 && tick.left < canvasWidth - 0.5)

  const todayLeft = timelineMarker(today, projection).left
  const todayVisible = todayLeft >= -0.5 && todayLeft <= canvasWidth + 0.5
  const todayOffLeft = todayLeft < -0.5
  const todayOffRight = todayLeft > canvasWidth + 0.5
  const todayPillLeft = Math.max(
    Math.min(38, canvasWidth / 2),
    Math.min(canvasWidth - Math.min(38, canvasWidth / 2), todayLeft),
  )

  const hasReferenceMarkers = showMilestones && (markers?.length ?? 0) > 0
  const visibleReferenceMarkers = showMilestones
    ? (markers ?? []).flatMap((marker) => {
      const day = civilDay(marker.date)
      if (day === undefined) return []
      const left = timelineMarker(day, projection).left
      return left < -0.5 || left > canvasWidth + 0.5 ? [] : [{ marker, left }]
    })
    : []

  const referenceTags: ReferenceTagPlacement[] = []
  if (visibleReferenceMarkers.length > 0) {
    const laneEnds: number[] = []
    const ordered = [...visibleReferenceMarkers].sort((left, right) => left.left - right.left)
    for (const { marker, left: lineLeft } of ordered) {
      const tagWidth = referenceTagWidth(marker.title)
      const half = tagWidth / 2
      const left = Math.max(half + 2, Math.min(canvasWidth - half - 2, lineLeft))
      const tagStart = left - half
      let lane = -1
      for (let index = 0; index < laneEnds.length; index += 1) {
        if ((laneEnds[index] ?? Number.NEGATIVE_INFINITY) + 4 <= tagStart) {
          lane = index
          break
        }
      }
      if (lane === -1) {
        if (laneEnds.length >= MAX_REFERENCE_TAG_LANES) continue
        lane = laneEnds.length
        laneEnds.push(Number.NEGATIVE_INFINITY)
      }
      laneEnds[lane] = tagStart + tagWidth
      referenceTags.push({
        id: marker.id,
        title: marker.title,
        ...(marker.state === undefined ? {} : { state: marker.state }),
        date: marker.date,
        left,
        lane,
      })
    }
  }

  const measureLive = (): { readonly canvasWidth: number; readonly headWidth: number } => {
    const element = scrollRef.current
    const headElement = headRef.current
    const measuredViewport = element?.clientWidth ?? 0
    const viewportWidth = measuredViewport > 0 ? measuredViewport : FALLBACK_VIEWPORT_WIDTH
    const measuredHead = showHeadRef.current && headElement !== null
      ? headElement.getBoundingClientRect().width
      : 0
    const head = showHeadRef.current ? (measuredHead > 0 ? measuredHead : FALLBACK_HEAD_WIDTH) : 0
    return {
      canvasWidth: Math.max(MIN_CANVAS_WIDTH, viewportWidth - head),
      headWidth: head,
    }
  }

  useLayoutEffect(() => {
    const measured = measureLive()
    canvasWidthRef.current = measured.canvasWidth
    headWidthRef.current = measured.headWidth
    setCanvasWidth(measured.canvasWidth)
    setHeadWidth(measured.headWidth)
    if (initializedRef.current) return
    initializedRef.current = true
    const startZoom = clampTimelineZoom(zoomRef.current)
    if (datedRanges.length === 0) {
      const start = timelineViewStartForDayCenter(today, measured.canvasWidth, startZoom)
      viewStartRef.current = start
      setViewStartDay(start)
      return
    }
    if (Math.abs(startZoom - DEFAULT_TIMELINE_ZOOM) < 1e-9) {
      const fit = fitTimelineView(entryRanges, measured.canvasWidth)
      if (fit !== undefined) {
        viewStartRef.current = fit.startDay
        setViewStartDay(fit.startDay)
        if (Math.abs(fit.zoom - startZoom) > 1e-6) {
          zoomAnchorRef.current = { kind: "exact", zoom: fit.zoom, startDay: fit.startDay }
          onZoomChangeRef.current(fit.zoom)
        }
        return
      }
    }
    const start = initialTimelineViewStart(entryRanges, today, measured.canvasWidth, startZoom)
    viewStartRef.current = start
    setViewStartDay(start)
    // Initial view runs once per mount; later data or layout updates keep the user's pan position.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const element = scrollRef.current
    if (element === null) return
    const update = (): void => {
      const measured = measureLive()
      if (measured.canvasWidth !== canvasWidthRef.current) {
        canvasWidthRef.current = measured.canvasWidth
        setCanvasWidth(measured.canvasWidth)
      }
      if (measured.headWidth !== headWidthRef.current) {
        headWidthRef.current = measured.headWidth
        setHeadWidth(measured.headWidth)
      }
    }
    update()
    let observer: ResizeObserver | undefined
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(update)
      observer.observe(element)
      if (headRef.current !== null) observer.observe(headRef.current)
    }
    window.addEventListener("resize", update)
    return () => {
      observer?.disconnect()
      window.removeEventListener("resize", update)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showHead])

  useLayoutEffect(() => {
    const previous = prevZoomRef.current
    prevZoomRef.current = zoomValue
    if (previous === zoomValue) return
    const anchor = zoomAnchorRef.current
    zoomAnchorRef.current = null
    const currentStart = viewStartRef.current
    const width = canvasWidthRef.current
    let next: number
    if (anchor?.kind === "exact" && Math.abs(anchor.zoom - zoomValue) < 1e-6) {
      next = anchor.startDay
    } else if (anchor?.kind === "pointer") {
      next = anchor.day - anchor.x / zoomValue
    } else {
      next = anchorTimelineZoom(currentStart, previous, zoomValue, width)
    }
    viewStartRef.current = next
    setViewStartDay(next)
  }, [zoomValue])

  const wheelHandlerRef = useRef<(event: WheelEvent) => void>(() => undefined)
  wheelHandlerRef.current = (event: WheelEvent): void => {
    const element = scrollRef.current
    if (element === null) return
    const currentZoom = clampTimelineZoom(zoomRef.current)
    const currentStart = viewStartRef.current
    if (event.ctrlKey || event.metaKey) {
      event.preventDefault()
      const rect = element.getBoundingClientRect()
      const head = showHeadRef.current && headRef.current !== null
        ? (headRef.current.getBoundingClientRect().width || FALLBACK_HEAD_WIDTH)
        : 0
      const rawX = event.clientX - rect.left - head
      const x = Math.max(0, Math.min(canvasWidthRef.current, rawX))
      const pointerDay = currentStart + x / currentZoom
      const nextZoom = clampTimelineZoom(currentZoom * Math.exp(-event.deltaY * 0.0025))
      if (Math.abs(nextZoom - currentZoom) < 1e-9) return
      zoomAnchorRef.current = { kind: "pointer", day: pointerDay, x }
      onZoomChangeRef.current(nextZoom)
      return
    }
    const shiftHorizontal = event.shiftKey
    if (!shiftHorizontal && Math.abs(event.deltaX) < Math.abs(event.deltaY)) return
    const rawDelta = shiftHorizontal
      ? (Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY)
      : event.deltaX
    if (Math.abs(rawDelta) < 0.01) return
    event.preventDefault()
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? canvasWidthRef.current : 1
    const nextStart = panTimelineViewStart(currentStart, rawDelta * unit, currentZoom)
    viewStartRef.current = nextStart
    setViewStartDay(nextStart)
  }

  useEffect(() => {
    const element = scrollRef.current
    if (element === null) return
    const handleWheel = (event: WheelEvent): void => { wheelHandlerRef.current(event) }
    element.addEventListener("wheel", handleWheel, { passive: false })
    return () => { element.removeEventListener("wheel", handleWheel) }
  }, [])

  const changeZoomAtCenter = (nextZoom: TimelineZoom): void => {
    const clamped = clampTimelineZoom(nextZoom)
    if (Math.abs(clamped - zoomValue) < 1e-9) return
    zoomAnchorRef.current = { kind: "center" }
    onZoomChange(clamped)
  }

  const fitToWidth = (): void => {
    const measured = measureLive()
    canvasWidthRef.current = measured.canvasWidth
    headWidthRef.current = measured.headWidth
    if (measured.canvasWidth !== canvasWidth) setCanvasWidth(measured.canvasWidth)
    if (measured.headWidth !== headWidth) setHeadWidth(measured.headWidth)
    if (datedRanges.length === 0) {
      const nextZoom = DEFAULT_TIMELINE_ZOOM
      const start = timelineViewStartForDayCenter(today, measured.canvasWidth, nextZoom)
      viewStartRef.current = start
      setViewStartDay(start)
      if (Math.abs(nextZoom - zoomValue) > 1e-9) {
        zoomAnchorRef.current = { kind: "exact", zoom: nextZoom, startDay: start }
        onZoomChange(nextZoom)
      }
      return
    }
    const fit = fitTimelineView(entryRanges, measured.canvasWidth)
    if (fit === undefined) return
    viewStartRef.current = fit.startDay
    setViewStartDay(fit.startDay)
    if (Math.abs(fit.zoom - zoomValue) > 1e-9) {
      zoomAnchorRef.current = { kind: "exact", zoom: fit.zoom, startDay: fit.startDay }
      onZoomChange(fit.zoom)
    }
  }

  const jumpToToday = (): void => {
    const measured = measureLive()
    const start = timelineViewStartForDayCenter(today, measured.canvasWidth, zoomValue)
    viewStartRef.current = start
    setViewStartDay(start)
  }

  const centerRange = (range: TimelineRange): void => {
    const center = (range.startDay + range.endDay + 1) / 2
    const start = center - canvasWidth / (2 * zoomValue)
    viewStartRef.current = start
    setViewStartDay(start)
  }

  const beginPan = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return
    const target = event.target as Element | null
    if (target?.closest("button, a, input, select, textarea, [data-timeline-bar], [data-timeline-milestone]") !== null) return
    event.preventDefault()
    const startX = event.clientX
    const startView = viewStartRef.current
    const dayWidthNow = clampTimelineZoom(zoomRef.current)
    const pointerId = event.pointerId
    scrollRef.current?.focus({ preventScroll: true })
    setPanning(true)
    let moved = false
    const onMove = (moveEvent: PointerEvent): void => {
      if (moveEvent.pointerId !== pointerId) return
      const dx = moveEvent.clientX - startX
      if (!moved) {
        if (Math.abs(dx) < PAN_THRESHOLD_PX) return
        moved = true
      }
      const next = startView - dx / dayWidthNow
      viewStartRef.current = next
      setViewStartDay(next)
    }
    const cleanup = (): void => {
      window.removeEventListener("pointermove", onMove, true)
      window.removeEventListener("pointerup", onUp, true)
      window.removeEventListener("pointercancel", onCancel, true)
      setPanning(false)
    }
    const onUp = (upEvent: PointerEvent): void => {
      if (upEvent.pointerId !== pointerId) return
      cleanup()
    }
    const onCancel = (cancelEvent: PointerEvent): void => {
      if (cancelEvent.pointerId !== pointerId) return
      cleanup()
    }
    window.addEventListener("pointermove", onMove, true)
    window.addEventListener("pointerup", onUp, true)
    window.addEventListener("pointercancel", onCancel, true)
  }

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (event.altKey || event.ctrlKey || event.metaKey) return
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return
    const target = event.target as HTMLElement | null
    if (target?.closest("button, input, select, textarea") !== null) return
    const stepPx = Math.max(24, canvasWidth / (event.shiftKey ? 2 : 8))
    const delta = event.key === "ArrowRight" ? stepPx : -stepPx
    const next = panTimelineViewStart(viewStartRef.current, delta, zoomRef.current)
    event.preventDefault()
    viewStartRef.current = next
    setViewStartDay(next)
  }

  const toggleGroup = (id: string): void => {
    setCollapsed((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const toggleEntry = (id: string): void => {
    setCollapsedEntries((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const beginBarDrag = (
    event: ReactPointerEvent<HTMLButtonElement>,
    entry: TimelineEntry,
    range: TimelineRange,
  ): void => {
    if (event.button !== 0 || onReschedule === undefined || entry.reschedulable === false) return
    event.stopPropagation()
    const edge = (event.target as HTMLElement).dataset.resizeEdge
    const mode: "move" | "start" | "end" = edge === "start" || edge === "end" ? edge : "move"
    const startX = event.clientX
    const pointerId = event.pointerId
    const snap = snapDaysFor(zoomValue)
    let moved = false
    let latest: { readonly startDay: number; readonly endDay: number } | null = null
    const onMove = (moveEvent: PointerEvent): void => {
      if (moveEvent.pointerId !== pointerId) return
      const dx = moveEvent.clientX - startX
      if (!moved && Math.abs(dx) < 4) return
      moved = true
      moveEvent.preventDefault()
      const steps = Math.round((dx / zoomValue) / snap)
      const delta = steps * snap
      let nextStart = range.startDay
      let nextEnd = range.endDay
      if (mode === "move") {
        nextStart += delta
        nextEnd += delta
      } else if (mode === "start") {
        nextStart = Math.min(range.endDay, range.startDay + delta)
      } else {
        nextEnd = Math.max(range.startDay, range.endDay + delta)
      }
      latest = { startDay: nextStart, endDay: nextEnd }
      setDragPreview({ kind: "bar", id: entry.id, startDay: nextStart, endDay: nextEnd })
    }
    const cleanup = (): void => {
      window.removeEventListener("pointermove", onMove, true)
      window.removeEventListener("pointerup", onUp, true)
      window.removeEventListener("pointercancel", onCancel, true)
    }
    const onUp = (upEvent: PointerEvent): void => {
      if (upEvent.pointerId !== pointerId) return
      cleanup()
      setDragPreview(null)
      if (latest === null || (latest.startDay === range.startDay && latest.endDay === range.endDay)) return
      dragMovedRef.current = true
      window.setTimeout(() => { dragMovedRef.current = false }, 0)
      onReschedule(entry.id, { startDate: isoDay(latest.startDay), endDate: isoDay(latest.endDay) })
    }
    const onCancel = (cancelEvent: PointerEvent): void => {
      if (cancelEvent.pointerId !== pointerId) return
      cleanup()
      setDragPreview(null)
    }
    window.addEventListener("pointermove", onMove, true)
    window.addEventListener("pointerup", onUp, true)
    window.addEventListener("pointercancel", onCancel, true)
  }

  const beginMilestoneDrag = (
    event: ReactPointerEvent<HTMLSpanElement>,
    milestone: TimelineMilestoneMarker,
    markerDay: number,
  ): void => {
    if (event.button !== 0 || onMilestoneReschedule === undefined || milestone.reschedulable === false) return
    event.stopPropagation()
    const startX = event.clientX
    const pointerId = event.pointerId
    const snap = snapDaysFor(zoomValue)
    let moved = false
    let latest = markerDay
    const onMove = (moveEvent: PointerEvent): void => {
      if (moveEvent.pointerId !== pointerId) return
      const dx = moveEvent.clientX - startX
      if (!moved && Math.abs(dx) < 4) return
      moved = true
      moveEvent.preventDefault()
      const steps = Math.round((dx / zoomValue) / snap)
      latest = markerDay + steps * snap
      setDragPreview({ kind: "milestone", id: milestone.id, day: latest })
    }
    const cleanup = (): void => {
      window.removeEventListener("pointermove", onMove, true)
      window.removeEventListener("pointerup", onUp, true)
      window.removeEventListener("pointercancel", onCancel, true)
    }
    const onUp = (upEvent: PointerEvent): void => {
      if (upEvent.pointerId !== pointerId) return
      cleanup()
      setDragPreview(null)
      if (moved && latest !== markerDay) onMilestoneReschedule(milestone.id, isoDay(latest))
    }
    const onCancel = (cancelEvent: PointerEvent): void => {
      if (cancelEvent.pointerId !== pointerId) return
      cleanup()
      setDragPreview(null)
    }
    window.addEventListener("pointermove", onMove, true)
    window.addEventListener("pointerup", onUp, true)
    window.addEventListener("pointercancel", onCancel, true)
  }

  const renderTickBand = (
    ticks: readonly TimelineTick[],
    band: "major" | "minor",
  ): ReactNode => ticks.map((tick) => {
    if (tick.left > canvasWidth + TIMELINE_VIEW_BUFFER_PX || tick.left + tick.width < -TIMELINE_VIEW_BUFFER_PX) return null
    const withYear = band === "major"
    const showLabel = timelineTickLabelFits(
      tick,
      withYear ? windowScale.majorUnit : windowScale.minorUnit,
      withYear,
      tickLocale,
      canvasWidth,
    )
    return (
      <span
        key={`${band}-${String(tick.startDay)}`}
        className={band === "major" ? css.majorTick : css.minorTick}
        style={{ left: tick.left, width: Math.max(0, tick.width) }}
        data-timeline-tick={band}
        aria-hidden="true"
        title={tick.label}
      >
        {showLabel ? tick.label : null}
      </span>
    )
  })

  const renderEntry = (entry: TimelineEntry, depth: number): ReactNode => {
    const children = entry.children ?? []
    const rowCollapsed = collapsedEntries.has(entry.id)
    const range = dateRange(entry.startDate, entry.endDate)
    const preview = dragPreview !== null && dragPreview.kind === "bar" && dragPreview.id === entry.id
      ? { startDay: dragPreview.startDay, endDay: dragPreview.endDay }
      : undefined
    const effectiveRange = preview ?? range
    const bar = effectiveRange === undefined
      ? undefined
      : timelineBar(effectiveRange, projection, TIMELINE_BAR_MIN_WIDTH)
    const barInView = bar !== undefined && bar.left <= canvasWidth && bar.left + bar.width >= 0
    const showOffscreenLeft = bar !== undefined && !barInView && bar.left + bar.width < 0
    const showOffscreenRight = bar !== undefined && !barInView && bar.left > canvasWidth
    const selected = selectedId === undefined ? entry.selected === true : selectedId === entry.id
    const percent = progressPercent(entry.progress)
    const listLabel = entry.subtitle === undefined ? entry.title : `${entry.title} · ${entry.subtitle}`
    const draggable = onReschedule !== undefined && entry.reschedulable !== false && range !== undefined
    const indentStyle = depth > 0 ? { paddingLeft: `${String(10 + depth * 14)}px` } : undefined
    const showBarLabel = entry.barLabel !== undefined
      && entry.barLabel !== ""
      && bar !== undefined
      && bar.width >= estimateTimelineLabelWidth(entry.barLabel) + 14
    const headContent = (
      <>
        {entry.icon === undefined ? null : <span className={css.entryIcon}>{entry.icon}</span>}
        <span className={css.entryText}>
          <span className={css.entryTitle}>{entry.title}</span>
          {(entry.subtitle === undefined && entry.badges === undefined)
            ? null
            : (
              <span className={css.entryMeta}>
                {entry.subtitle === undefined ? null : <span className={css.entrySubtitle}>{entry.subtitle}</span>}
                {entry.badges === undefined ? null : <span className={css.entryBadges}>{entry.badges}</span>}
              </span>
            )}
        </span>
      </>
    )
    return (
      <Fragment key={entry.id}>
        <div
          className={css.row}
          data-timeline-row={entry.id}
          data-selected={selected ? "true" : undefined}
        >
          {showHead
            ? children.length > 0
              ? (
                <div className={cx(css.headCell, css.sticky, css.rowHead)} style={indentStyle}>
                  <button
                    type="button"
                    className={css.disclosure}
                    data-timeline-entry-toggle={entry.id}
                    aria-expanded={!rowCollapsed}
                    aria-label={entry.title}
                    onClick={() => { toggleEntry(entry.id) }}
                  >
                    <span aria-hidden="true">{rowCollapsed ? "▸" : "▾"}</span>
                  </button>
                  <button type="button" className={css.entryOpen} data-timeline-head="" onClick={() => { onOpen(entry.id) }} title={listLabel}>
                    {headContent}
                  </button>
                </div>
              )
              : (
                <button
                  type="button"
                  className={cx(css.headCell, css.sticky, css.rowHead)}
                  style={indentStyle}
                  data-timeline-head=""
                  onClick={() => { onOpen(entry.id) }}
                  title={listLabel}
                >
                  {headContent}
                </button>
              )
            : null}
          <div className={css.track} data-timeline-track={entry.id}>
            {visibleMajorTicks.map(tick => (
              <span key={`g-${String(tick.startDay)}`} className={css.gridLine} data-timeline-grid="" style={{ left: tick.left }} aria-hidden="true" />
            ))}
            {showToday && todayVisible
              ? <span className={css.todayLine} style={{ left: todayLeft }} data-timeline-today-line="" title={t("timelineToday")} aria-hidden="true" />
              : null}
            {showMilestones
              ? visibleReferenceMarkers.map(({ marker, left: lineLeft }) => (
                <span
                  key={`ref-${marker.id}`}
                  className={css.referenceLine}
                  data-timeline-reference={marker.id}
                  data-marker-state={marker.state ?? ""}
                  style={{ left: lineLeft }}
                  title={`${marker.title} · ${marker.date}`}
                  aria-hidden="true"
                />
              ))
              : null}
            {barInView && bar !== undefined
              ? (
                <button
                  type="button"
                  className={css.bar}
                  data-timeline-bar={entry.id}
                  data-tone={entry.tone ?? "planned"}
                  data-same-day={bar.singleDay ? "true" : undefined}
                  data-draggable={draggable ? "true" : undefined}
                  style={{ left: bar.left, width: bar.width }}
                  onPointerDown={draggable
                    ? (pointerEvent) => { beginBarDrag(pointerEvent, entry, range!) }
                    : undefined}
                  onClick={(clickEvent) => {
                    if (dragMovedRef.current || (clickEvent.target as HTMLElement).dataset.resizeEdge !== undefined) {
                      dragMovedRef.current = false
                      return
                    }
                    onOpen(entry.id)
                  }}
                  aria-label={listLabel}
                  title={entry.barTitle ?? entry.barLabel}
                >
                  {percent === null
                    ? null
                    : <span className={css.barProgress} style={{ width: `${String(percent)}%` }} aria-hidden="true" />}
                  {showBarLabel
                    ? <span className={css.barLabel}>{entry.barLabel}</span>
                    : null}
                  {draggable
                    ? (
                      <>
                        <span className={css.resizeHandle} data-resize-edge="start" aria-hidden="true" />
                        <span className={css.resizeHandle} data-resize-edge="end" aria-hidden="true" />
                      </>
                    )
                    : null}
                </button>
              )
              : null}
            {showOffscreenLeft || showOffscreenRight
              ? (
                <button
                  type="button"
                  className={css.offscreenArrow}
                  data-timeline-offscreen={showOffscreenLeft ? "left" : "right"}
                  aria-label={`${listLabel} · ${showOffscreenLeft ? "←" : "→"}`}
                  title={listLabel}
                  onClick={() => {
                    if (effectiveRange !== undefined) centerRange(effectiveRange)
                  }}
                >
                  {showOffscreenLeft ? "‹" : "›"}
                </button>
              )
              : null}
            {showMilestones
              ? (entry.milestones ?? []).map((milestone) => {
                const originalDay = civilDay(milestone.date)
                const previewDay = dragPreview !== null && dragPreview.kind === "milestone" && dragPreview.id === milestone.id
                  ? dragPreview.day
                  : undefined
                const markerDay = previewDay ?? originalDay
                if (markerDay === undefined) return null
                const marker = timelineMarker(markerDay, projection)
                if (marker.left < -TIMELINE_VIEW_BUFFER_PX || marker.left > canvasWidth + TIMELINE_VIEW_BUFFER_PX) return null
                const label = `${milestone.title} · ${milestone.date}`
                const milestoneDraggable = onMilestoneReschedule !== undefined && milestone.reschedulable !== false
                return (
                  <span
                    key={milestone.id}
                    className={css.milestoneDiamond}
                    data-timeline-milestone={milestone.id}
                    data-milestone-state={milestone.state ?? ""}
                    data-draggable={milestoneDraggable ? "true" : undefined}
                    style={{ left: marker.left }}
                    onPointerDown={milestoneDraggable
                      ? (pointerEvent) => { beginMilestoneDrag(pointerEvent, milestone, originalDay!) }
                      : undefined}
                    title={label}
                    role="img"
                    aria-label={label}
                  />
                )
              })
              : null}
          </div>
        </div>
        {children.length > 0 && !rowCollapsed ? children.map(child => renderEntry(child, depth + 1)) : null}
      </Fragment>
    )
  }

  const rangeLabel = timelineRangeLabel(resolvedStartDay, canvasWidth, zoomValue)

  return (
    <div
      className={css.root}
      data-timeline-view=""
      data-head-hidden={showHead ? undefined : "true"}
      data-panning={panning ? "true" : undefined}
      data-timeline-day-width={String(zoomValue)}
      data-timeline-view-start={String(resolvedStartDay)}
      data-timeline-canvas-width={String(canvasWidth)}
    >
      <div className={css.workspace}>
        <div className={css.main}>
          <div className={css.toolbar}>
            <span className={css.range} data-timeline-range="">{rangeLabel}</span>
            <div className={css.controls}>
              {onShowHeadChange === undefined
                ? null
                : (
                  <button
                    type="button"
                    className={css.controlBtn}
                    aria-pressed={!showHead}
                    data-timeline-toggle-head=""
                    onClick={() => { onShowHeadChange(!showHead) }}
                  >
                    {t(showHead ? "timelineHideList" : "timelineShowList")}
                  </button>
                )}
              <TimelineZoomControl
                zoom={zoomValue}
                onZoomChange={changeZoomAtCenter}
                t={t}
                prefix="timeline"
              />
              <button
                type="button"
                className={css.controlBtn}
                data-timeline-fit-width=""
                onClick={fitToWidth}
              >
                {t("timelineFitWidth")}
              </button>
              <button
                type="button"
                className={css.controlBtn}
                data-timeline-today=""
                onClick={jumpToToday}
              >
                {t("timelineToday")}
              </button>
            </div>
          </div>
          <div
            className={css.scroll}
            ref={scrollRef}
            data-timeline-scroll=""
            tabIndex={0}
            role="region"
            aria-label={t("timelinePanHint")}
            onPointerDown={beginPan}
            onKeyDown={handleKeyDown}
          >
            <div className={css.inner}>
              <div
                className={css.scaleRow}
                data-timeline-scale-row=""
                data-reference-band={hasReferenceMarkers ? "true" : undefined}
              >
                {showHead
                  ? (
                    <div
                      ref={headRef}
                      className={cx(css.headCell, css.sticky, css.scaleHead)}
                      data-timeline-head=""
                      style={{ width: headWidth }}
                    />
                  )
                  : null}
                <div
                  className={css.scale}
                  data-timeline-scale=""
                  data-reference-band={hasReferenceMarkers ? "true" : undefined}
                >
                  <div className={css.scaleBand} data-band="major">
                    {renderTickBand(majorTicks, "major")}
                  </div>
                  <div className={css.scaleBand} data-band="minor">
                    {renderTickBand(minorTicks, "minor")}
                  </div>
                  {referenceTags.map(tag => (
                    <span
                      key={`tag-${tag.id}`}
                      className={css.referenceTag}
                      data-timeline-reference-tag={tag.id}
                      data-marker-state={tag.state ?? ""}
                      style={{ left: tag.left, top: REFERENCE_BAND_TOP + tag.lane * REFERENCE_TAG_LANE_HEIGHT }}
                      title={`${tag.title} · ${tag.date}`}
                    >
                      <span className={css.referenceTagDot} aria-hidden="true" />
                      {tag.title}
                    </span>
                  ))}
                  {showToday && todayVisible
                    ? (
                      <span
                        className={css.todayPill}
                        data-timeline-today-pill=""
                        style={{ left: todayPillLeft }}
                        title={`${t("timelineToday")} · ${isoDay(today)}`}
                      >
                        {todayPillLabel(today, tickLocale)}
                      </span>
                    )
                    : null}
                  {showToday && (todayOffLeft || todayOffRight)
                    ? (
                      <button
                        type="button"
                        className={css.todayEdge}
                        data-timeline-today-edge={todayOffLeft ? "left" : "right"}
                        aria-label={t("timelineToday")}
                        title={`${t("timelineToday")} · ${isoDay(today)}`}
                        onClick={jumpToToday}
                      >
                        {todayOffLeft ? "‹" : null}
                        <span>{t("timelineToday")}</span>
                        {todayOffRight ? "›" : null}
                      </button>
                    )
                    : null}
                </div>
              </div>
              <div data-timeline-body="">
                {groups.map(group => {
                  const open = !collapsed.has(group.id)
                  return (
                    <div key={group.id} data-timeline-group={group.id}>
                      {group.title === "" ? null : (
                        <div className={css.groupRow}>
                          {showHead
                            ? (
                              <button
                                type="button"
                                className={cx(css.headCell, css.sticky, css.groupHead)}
                                aria-expanded={open}
                                data-timeline-head=""
                                data-timeline-group-toggle={group.id}
                                onClick={() => { toggleGroup(group.id) }}
                              >
                                <span className={css.groupCaret} data-expanded={open ? "true" : "false"} aria-hidden="true">{open ? "▾" : "▸"}</span>
                                <span className={css.groupTitle}>{group.title}</span>
                                {group.count === undefined ? null : <span className={css.groupCount}>{group.count}</span>}
                              </button>
                            )
                            : (
                              <button
                                type="button"
                                className={css.groupFull}
                                aria-expanded={open}
                                data-timeline-group-toggle={group.id}
                                onClick={() => { toggleGroup(group.id) }}
                              >
                                <span className={css.groupCaret} data-expanded={open ? "true" : "false"} aria-hidden="true">{open ? "▾" : "▸"}</span>
                                <span className={css.groupTitle}>{group.title}</span>
                                {group.count === undefined ? null : <span className={css.groupCount}>{group.count}</span>}
                              </button>
                            )}
                          {showHead ? <div className={css.groupTrack} /> : null}
                        </div>
                      )}
                      {open
                        ? group.entries.map(entry => renderEntry(entry, 0))
                        : null}
                    </div>
                  )
                })}
              </div>
            </div>
            {datedRanges.length === 0
              ? (
                <p
                  className={css.empty}
                  data-timeline-empty=""
                  style={{ top: hasReferenceMarkers ? 82 : 54 }}
                >
                  {emptyText ?? t("projectView_timelineEmpty")}
                </p>
              )
              : null}
          </div>
        </div>
        {unscheduled === undefined || unscheduled.length === 0
          ? null
          : (
            <aside
              className={css.unscheduledRail}
              data-timeline-unscheduled-section=""
              data-collapsed={unscheduledCollapsed ? "true" : undefined}
            >
              <div className={css.unscheduledHeader}>
                {unscheduledCollapsed
                  ? <span className={css.unscheduledCount} data-timeline-unscheduled-count="">{unscheduled.length}</span>
                  : <h3 className={css.unscheduledTitle}>{t("projectView_timelineUnscheduled")} · {unscheduled.length}</h3>}
                <button
                  type="button"
                  className={css.unscheduledToggle}
                  aria-expanded={!unscheduledCollapsed}
                  aria-label={unscheduledCollapsed ? t("timelineExpand") : t("timelineCollapse")}
                  data-timeline-toggle-unscheduled=""
                  onClick={() => { setUnscheduledCollapsed(value => !value) }}
                >
                  <span aria-hidden="true">{unscheduledCollapsed ? "‹" : "›"}</span>
                </button>
              </div>
              {unscheduledCollapsed
                ? null
                : (
                  <div className={css.unscheduledList}>
                    {unscheduled.map(item => (
                      <button
                        key={item.id}
                        type="button"
                        className={css.unscheduledItem}
                        {...item.attrs}
                        data-timeline-unscheduled={item.id}
                        onClick={() => { onOpen(item.id) }}
                      >
                        {item.icon === undefined ? null : <span className={css.unscheduledIcon}>{item.icon}</span>}
                        <span className={css.unscheduledName}>{item.title}</span>
                        {item.label === undefined ? null : <span className={css.unscheduledKey}>{item.label}</span>}
                      </button>
                    ))}
                  </div>
                )}
            </aside>
          )}
      </div>
    </div>
  )
}
