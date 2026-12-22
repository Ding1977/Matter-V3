/**
 * Generic timeline / progress view shell: a sticky row-head column beside a
 * horizontally scrollable pixel canvas, with an optional collapsible
 * unscheduled rail on the right. It owns drawing and local UI choices (zoom
 * anchor, group collapse, today jump); callers supply entries/groups and
 * persist zoom/display flags in their saved view.
 *
 * Geometry comes from `timeline-model.ts`; zoom is continuous pixels-per-day
 * (slider, step buttons, wheel/pinch) and never a fixed preset, so ticks adapt
 * from rendered density and the visible day under the viewport/pointer stays
 * anchored while zooming.
 *
 * @module @matter/ui-matter/client/views/TimelineView
 */

import {
  Fragment, useEffect, useLayoutEffect, useRef, useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react"
import type { Translate } from "../locale.ts"
import {
  TIMELINE_ZOOM_MAX,
  TIMELINE_ZOOM_MIN,
  TIMELINE_ZOOM_SLIDER_STEP,
  buildTimelineScale,
  clampTimelineZoom,
  civilDay,
  dateRange,
  fitTimelineZoom,
  isoDay,
  sliderToZoom,
  stepTimelineZoom,
  timelineBar,
  timelineBounds,
  timelineMarker,
  todayCivilDay,
  zoomToSlider,
  type TimelineRange,
  type TimelineScale,
  type TimelineZoom,
} from "../timeline-model.ts"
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
  /** Called when the zoom slider, step buttons or wheel zoom changes. */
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

function cx(...names: readonly (string | false | undefined)[]): string {
  return names.filter((name): name is string => typeof name === "string" && name !== "").join(" ")
}

function progressPercent(progress: number | null | undefined): number | null {
  if (progress === undefined || progress === null || !Number.isFinite(progress)) return null
  return Math.round(Math.max(0, Math.min(1, progress)) * 100)
}

interface ZoomAnchor {
  readonly day: number
  readonly viewportX: number
}

type DragPreview =
  | { readonly kind: "bar"; readonly id: string; readonly startDay: number; readonly endDay: number }
  | { readonly kind: "milestone"; readonly id: string; readonly day: number }

function snapDaysFor(dayWidth: number): number {
  return Math.max(1, Math.round(8 / dayWidth))
}

/**
 * Render grouped timeline entries with continuous zoom controls, sticky row
 * heads, bars, milestone markers, an optional today line and a collapsible
 * unscheduled rail.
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
  const prevScaleRef = useRef<TimelineScale | undefined>(undefined)
  const scaleRef = useRef<TimelineScale | undefined>(undefined)
  const pointerAnchorRef = useRef<ZoomAnchor | null>(null)
  const showHeadRef = useRef(showHead)
  showHeadRef.current = showHead
  const zoomChangeRef = useRef(onZoomChange)
  zoomChangeRef.current = onZoomChange
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set())
  const [collapsedEntries, setCollapsedEntries] = useState<ReadonlySet<string>>(() => new Set())
  const [unscheduledCollapsed, setUnscheduledCollapsed] = useState(false)
  const [dragPreview, setDragPreview] = useState<DragPreview | null>(null)
  const dragMovedRef = useRef(false)
  const today = todayDay ?? todayCivilDay()
  const tickLocale = t("editorLocale") === "en" ? "en" : "zh"
  const entries = groups.flatMap(group => group.entries)
  const ranges = entries.map(entry => dateRange(entry.startDate, entry.endDate))
  const bounds = timelineBounds(ranges, zoom)
  const scale = bounds === undefined ? undefined : buildTimelineScale(bounds, zoom, tickLocale)
  scaleRef.current = scale
  const todayMarker = scale === undefined ? undefined : timelineMarker(today, scale)
  const toggleGroup = (id: string): void => {
    setCollapsed((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }
  const headWidthOf = (): number => {
    if (!showHeadRef.current) return 0
    const rect = headRef.current?.getBoundingClientRect()
    return rect === undefined || rect.width === 0 ? 190 : rect.width
  }
  const fitToWidth = (): void => {
    if (scale === undefined) return
    const element = scrollRef.current
    const viewportWidth = element?.clientWidth ?? 0
    const available = Math.max(80, viewportWidth - headWidthOf())
    const target = fitTimelineZoom(ranges, available)
    if (target === undefined) return
    const next = clampTimelineZoom(target)
    if (next !== scale.zoom) onZoomChange(next)
  }
  const jumpToToday = (): void => {
    const element = scrollRef.current
    if (element === null || scale === undefined || todayMarker === undefined) return
    if (typeof element.scrollTo !== "function") return
    const headWidth = headWidthOf()
    element.scrollTo({ left: Math.max(0, headWidth + todayMarker.left - (element.clientWidth + headWidth) / 2), behavior: "smooth" })
  }
  const rangeLabel = scale === undefined
    ? undefined
    : `${isoDay(scale.bounds.startDay)} – ${isoDay(scale.bounds.endDay - 1)}`

  useEffect(() => {
    const element = scrollRef.current
    if (element === null || scale === undefined) return
    const handleWheel = (event: WheelEvent): void => {
      if (!event.ctrlKey && !event.metaKey) return
      const current = scaleRef.current
      if (current === undefined) return
      event.preventDefault()
      const rect = element.getBoundingClientRect()
      const pointerX = event.clientX - rect.left
      const headWidth = showHeadRef.current ? (headRef.current?.getBoundingClientRect().width ?? 0) : 0
      const day = current.bounds.startDay + (element.scrollLeft + pointerX - headWidth) / current.dayWidth
      pointerAnchorRef.current = { day, viewportX: pointerX }
      const next = clampTimelineZoom(current.zoom * Math.exp(-event.deltaY * 0.0025))
      if (next !== current.zoom) zoomChangeRef.current(next)
    }
    element.addEventListener("wheel", handleWheel, { passive: false })
    return () => { element.removeEventListener("wheel", handleWheel) }
  }, [scale === undefined])

  useLayoutEffect(() => {
    const element = scrollRef.current
    if (element === null || scale === undefined) {
      prevScaleRef.current = scale
      return
    }
    const previous = prevScaleRef.current
    prevScaleRef.current = scale
    if (previous === undefined || previous.zoom === scale.zoom) return
    const viewportWidth = element.clientWidth
    if (viewportWidth <= 0) return
    const headWidth = headWidthOf()
    const pointer = pointerAnchorRef.current
    pointerAnchorRef.current = null
    if (pointer !== null) {
      const offset = (pointer.day - scale.bounds.startDay) * scale.dayWidth
      element.scrollLeft = Math.max(0, headWidth + offset - pointer.viewportX)
      return
    }
    const visibleCenter = (viewportWidth - headWidth) / 2
    const previousOffset = element.scrollLeft + visibleCenter
    const anchorDay = previous.bounds.startDay + previousOffset / previous.dayWidth
    const nextOffset = (anchorDay - scale.bounds.startDay) * scale.dayWidth
    element.scrollLeft = Math.max(0, nextOffset - visibleCenter)
  }, [scale, showHead])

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
    currentScale: TimelineScale,
  ): void => {
    if (event.button !== 0 || onReschedule === undefined || entry.reschedulable === false) return
    const edge = (event.target as HTMLElement).dataset.resizeEdge
    const mode: "move" | "start" | "end" = edge === "start" || edge === "end" ? edge : "move"
    const startX = event.clientX
    const pointerId = event.pointerId
    const snap = snapDaysFor(currentScale.dayWidth)
    const boundMin = currentScale.bounds.startDay
    const boundMax = currentScale.bounds.endDay - 1
    let moved = false
    let latest: { readonly startDay: number; readonly endDay: number } | null = null
    const onMove = (moveEvent: PointerEvent): void => {
      if (moveEvent.pointerId !== pointerId) return
      const dx = moveEvent.clientX - startX
      if (!moved && Math.abs(dx) < 4) return
      moved = true
      moveEvent.preventDefault()
      const steps = Math.round((dx / currentScale.dayWidth) / snap)
      const delta = steps * snap
      let nextStart = range.startDay
      let nextEnd = range.endDay
      if (mode === "move") {
        nextStart += delta
        nextEnd += delta
        const span = nextEnd - nextStart
        if (nextStart < boundMin) {
          nextStart = boundMin
          nextEnd = boundMin + span
        }
        if (nextEnd > boundMax) {
          nextEnd = boundMax
          nextStart = boundMax - span
        }
      } else if (mode === "start") {
        nextStart = Math.min(range.endDay, Math.max(boundMin, range.startDay + delta))
        nextEnd = Math.min(range.endDay, boundMax)
      } else {
        nextEnd = Math.max(range.startDay, Math.min(boundMax, range.endDay + delta))
        nextStart = Math.max(range.startDay, boundMin)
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
    currentScale: TimelineScale,
  ): void => {
    if (event.button !== 0 || onMilestoneReschedule === undefined || milestone.reschedulable === false) return
    const startX = event.clientX
    const pointerId = event.pointerId
    const snap = snapDaysFor(currentScale.dayWidth)
    const boundMin = currentScale.bounds.startDay
    const boundMax = currentScale.bounds.endDay - 1
    let moved = false
    let latest = markerDay
    const onMove = (moveEvent: PointerEvent): void => {
      if (moveEvent.pointerId !== pointerId) return
      const dx = moveEvent.clientX - startX
      if (!moved && Math.abs(dx) < 4) return
      moved = true
      moveEvent.preventDefault()
      const steps = Math.round((dx / currentScale.dayWidth) / snap)
      latest = Math.max(boundMin, Math.min(boundMax, markerDay + steps * snap))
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

  const renderEntry = (entry: TimelineEntry, depth: number): ReactNode => {
    if (scale === undefined) return null
    const children = entry.children ?? []
    const rowCollapsed = collapsedEntries.has(entry.id)
    const range = dateRange(entry.startDate, entry.endDate)
    const preview = dragPreview !== null && dragPreview.kind === "bar" && dragPreview.id === entry.id
      ? { startDay: dragPreview.startDay, endDay: dragPreview.endDay }
      : undefined
    const effectiveRange = preview ?? range
    const bar = effectiveRange === undefined ? undefined : timelineBar(effectiveRange, scale)
    const selected = selectedId === undefined ? entry.selected === true : selectedId === entry.id
    const percent = progressPercent(entry.progress)
    const listLabel = entry.subtitle === undefined ? entry.title : `${entry.title} · ${entry.subtitle}`
    const draggable = onReschedule !== undefined && entry.reschedulable !== false && range !== undefined
    const indentStyle = depth > 0 ? { paddingLeft: `${String(10 + depth * 14)}px` } : undefined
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
          <div className={css.track} style={{ width: scale.width }} data-timeline-track={entry.id}>
            {scale.major.map(tick => tick.left === 0
              ? null
              : <span key={`g-${String(tick.startDay)}`} className={css.gridLine} style={{ left: tick.left }} aria-hidden="true" />)}
            {showToday && todayMarker !== undefined
              ? <span className={css.todayLine} style={{ left: todayMarker.left }} data-timeline-today-line="" title={t("timelineToday")} aria-hidden="true" />
              : null}
            {showMilestones
              ? (markers ?? []).map(marker => {
                const markerDay = civilDay(marker.date)
                const geometry = markerDay === undefined ? undefined : timelineMarker(markerDay, scale)
                if (geometry === undefined) return null
                return (
                  <span
                    key={`ref-${marker.id}`}
                    className={css.referenceLine}
                    data-timeline-reference={marker.id}
                    data-marker-state={marker.state ?? ""}
                    style={{ left: geometry.left }}
                    title={`${marker.title} · ${marker.date}`}
                    aria-hidden="true"
                  />
                )
              })
              : null}
            {bar === undefined
              ? null
              : (
                <button
                  type="button"
                  className={css.bar}
                  data-timeline-bar={entry.id}
                  data-tone={entry.tone ?? "planned"}
                  data-draggable={draggable ? "true" : undefined}
                  style={{ left: bar.left, width: bar.width }}
                  onPointerDown={draggable
                    ? (pointerEvent) => { beginBarDrag(pointerEvent, entry, range!, scale) }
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
                  {entry.barLabel === undefined || entry.barLabel === ""
                    ? null
                    : <span className={css.barLabel}>{entry.barLabel}</span>}
                  {draggable
                    ? (
                      <>
                        <span className={css.resizeHandle} data-resize-edge="start" aria-hidden="true" />
                        <span className={css.resizeHandle} data-resize-edge="end" aria-hidden="true" />
                      </>
                    )
                    : null}
                </button>
              )}
            {showMilestones
              ? (entry.milestones ?? []).map(milestone => {
                const originalDay = civilDay(milestone.date)
                const previewDay = dragPreview !== null && dragPreview.kind === "milestone" && dragPreview.id === milestone.id
                  ? dragPreview.day
                  : undefined
                const markerDay = previewDay ?? originalDay
                const marker = markerDay === undefined ? undefined : timelineMarker(markerDay, scale)
                if (marker === undefined || originalDay === undefined) return null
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
                      ? (pointerEvent) => { beginMilestoneDrag(pointerEvent, milestone, originalDay, scale) }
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

  return (
    <div
      className={css.root}
      data-timeline-view=""
      data-head-hidden={showHead ? undefined : "true"}
      {...(scale === undefined ? {} : { "data-timeline-day-width": String(scale.dayWidth) })}
    >
      <div className={css.workspace}>
        <div className={css.main}>
          <div className={css.toolbar}>
            {rangeLabel === undefined
              ? <span className={css.range} />
              : <span className={css.range} data-timeline-range="">{rangeLabel}</span>}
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
              <div className={css.zoomGroup} role="group" aria-label={t("timelineZoom")}>
                <button
                  type="button"
                  className={css.zoomBtn}
                  aria-label={t("timelineZoomOut")}
                  data-timeline-zoom-out=""
                  disabled={zoom <= TIMELINE_ZOOM_MIN}
                  onClick={() => { onZoomChange(stepTimelineZoom(zoom, -1)) }}
                >
                  −
                </button>
                <input
                  type="range"
                  className={css.zoomRange}
                  aria-label={t("timelineZoom")}
                  data-timeline-zoom-slider=""
                  min={zoomToSlider(TIMELINE_ZOOM_MIN)}
                  max={zoomToSlider(TIMELINE_ZOOM_MAX)}
                  step={TIMELINE_ZOOM_SLIDER_STEP}
                  value={zoomToSlider(zoom)}
                  onChange={(event) => { onZoomChange(sliderToZoom(Number(event.target.value))) }}
                />
                <button
                  type="button"
                  className={css.zoomBtn}
                  aria-label={t("timelineZoomIn")}
                  data-timeline-zoom-in=""
                  disabled={zoom >= TIMELINE_ZOOM_MAX}
                  onClick={() => { onZoomChange(stepTimelineZoom(zoom, 1)) }}
                >
                  +
                </button>
              </div>
              <button
                type="button"
                className={css.controlBtn}
                data-timeline-fit-width=""
                disabled={scale === undefined}
                onClick={fitToWidth}
              >
                {t("timelineFitWidth")}
              </button>
              <button
                type="button"
                className={css.controlBtn}
                data-timeline-today=""
                disabled={scale === undefined || todayMarker === undefined}
                onClick={jumpToToday}
              >
                {t("timelineToday")}
              </button>
            </div>
          </div>
          {scale === undefined
            ? <p className={css.empty} data-timeline-empty="">{emptyText ?? t("projectView_timelineEmpty")}</p>
            : (
              <div className={css.scroll} ref={scrollRef} data-timeline-scroll="">
                <div className={css.inner}>
                  <div className={css.scaleRow} data-timeline-scale-row="">
                    {showHead
                      ? <div ref={headRef} className={cx(css.headCell, css.sticky, css.scaleHead)} data-timeline-head="" />
                      : null}
                    <div className={css.scale} style={{ width: scale.width }} data-timeline-scale="">
                      <div className={css.scaleBand} data-band="major">
                        {scale.major.map(tick => (
                          <span key={`m-${String(tick.startDay)}`} className={css.majorTick} style={{ left: tick.left, width: tick.width }}>
                            {tick.label}
                          </span>
                        ))}
                      </div>
                      <div className={css.scaleBand} data-band="minor">
                        {scale.minor.map(tick => (
                          <span key={`n-${String(tick.startDay)}`} className={css.minorTick} style={{ left: tick.left, width: tick.width }}>
                            {tick.label}
                          </span>
                        ))}
                      </div>
                    </div>
                  </div>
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
                            {showHead ? <div className={css.groupTrack} style={{ width: scale.width }} /> : null}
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
            )}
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
