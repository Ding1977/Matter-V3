/**
 * Generic timeline / progress view shell: a sticky row-head column beside a
 * horizontally scrollable pixel canvas. It owns only drawing and local UI
 * choices (zoom buttons, group collapse, today jump); the caller supplies
 * entries/groups and persists zoom/head visibility in its saved view.
 *
 * Geometry comes from `timeline-model.ts`; this component never parses dates or
 * computes bar positions itself.
 *
 * @module @matter/ui-matter/client/views/TimelineView
 */

import { useRef, useState, type ReactNode } from "react"
import type { Translate } from "../locale.ts"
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

/** One undated entry listed under the canvas. */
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
  /** Active zoom level. */
  readonly zoom: TimelineZoom
  /** Called when a zoom button is chosen. */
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
  /** Undated entries rendered in the drawer below the canvas. */
  readonly unscheduled?: readonly TimelineUnscheduledItem[]
}

function cx(...names: readonly (string | false | undefined)[]): string {
  return names.filter((name): name is string => typeof name === "string" && name !== "").join(" ")
}

function progressPercent(progress: number | null | undefined): number | null {
  if (progress === undefined || progress === null || !Number.isFinite(progress)) return null
  return Math.round(Math.max(0, Math.min(1, progress)) * 100)
}

/**
 * Render grouped timeline entries with zoom controls, sticky row heads, bars,
 * milestone markers and an optional today line.
 * @param props - groups, zoom state, display flags and open callback.
 * @returns the timeline shell element.
 */
export function TimelineView(props: TimelineViewProps): ReactNode {
  const {
    groups, t, zoom, onZoomChange, showHead = true, onShowHeadChange,
    showToday = true, showMilestones = true, selectedId, onOpen, todayDay, emptyText,
    markers, unscheduled,
  } = props
  const scrollRef = useRef<HTMLDivElement>(null)
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set())
  const today = todayDay ?? todayCivilDay()
  const tickLocale = t("editorLocale") === "en" ? "en" : "zh"
  const entries = groups.flatMap(group => group.entries)
  const bounds = timelineBounds(entries.map(entry => dateRange(entry.startDate, entry.endDate)), zoom)
  const scale = bounds === undefined ? undefined : buildTimelineScale(bounds, zoom, tickLocale)
  const todayMarker = scale === undefined ? undefined : timelineMarker(today, scale)
  const toggleGroup = (id: string): void => {
    setCollapsed((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }
  const jumpToToday = (): void => {
    const element = scrollRef.current
    if (element === null || scale === undefined || todayMarker === undefined) return
    if (typeof element.scrollTo !== "function") return
    element.scrollTo({ left: Math.max(0, todayMarker.left - element.clientWidth / 2), behavior: "smooth" })
  }
  const rangeLabel = scale === undefined
    ? undefined
    : `${isoDay(scale.bounds.startDay)} – ${isoDay(scale.bounds.endDay - 1)}`

  return (
    <div className={css.root} data-timeline-view="" data-head-hidden={showHead ? undefined : "true"}>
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
            {TIMELINE_ZOOMS.map(level => (
              <button
                key={level}
                type="button"
                className={css.zoomBtn}
                aria-pressed={zoom === level}
                data-timeline-zoom={level}
                onClick={() => { onZoomChange(level) }}
              >
                {t(`timelineZoom_${level}`)}
              </button>
            ))}
          </div>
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
                  ? <div className={cx(css.headCell, css.sticky, css.scaleHead)} data-timeline-head="" />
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
                      ? group.entries.map((entry) => {
                        const range = dateRange(entry.startDate, entry.endDate)
                        const bar = range === undefined || scale === undefined ? undefined : timelineBar(range, scale)
                        const selected = selectedId === undefined ? entry.selected === true : selectedId === entry.id
                        const percent = progressPercent(entry.progress)
                        const listLabel = entry.subtitle === undefined ? entry.title : `${entry.title} · ${entry.subtitle}`
                        return (
                          <div
                            key={entry.id}
                            className={css.row}
                            data-timeline-row={entry.id}
                            data-selected={selected ? "true" : undefined}
                          >
                            {showHead
                              ? (
                                <button
                                  type="button"
                                  className={cx(css.headCell, css.sticky, css.rowHead)}
                                  data-timeline-head=""
                                  onClick={() => { onOpen(entry.id) }}
                                  title={listLabel}
                                >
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
                                    style={{ left: bar.left, width: bar.width }}
                                    onClick={() => { onOpen(entry.id) }}
                                    aria-label={listLabel}
                                    title={entry.barTitle ?? entry.barLabel}
                                  >
                                    {percent === null
                                      ? null
                                      : <span className={css.barProgress} style={{ width: `${String(percent)}%` }} aria-hidden="true" />}
                                    {entry.barLabel === undefined || entry.barLabel === ""
                                      ? null
                                      : <span className={css.barLabel}>{entry.barLabel}</span>}
                                  </button>
                                )}
                              {showMilestones
                                ? (entry.milestones ?? []).map(milestone => {
                                  const markerDay = civilDay(milestone.date)
                                  const marker = markerDay === undefined ? undefined : timelineMarker(markerDay, scale)
                                  if (marker === undefined) return null
                                  const label = `${milestone.title} · ${milestone.date}`
                                  return (
                                    <span
                                      key={milestone.id}
                                      className={css.milestoneDiamond}
                                      data-timeline-milestone={milestone.id}
                                      data-milestone-state={milestone.state ?? ""}
                                      style={{ left: marker.left }}
                                      title={label}
                                      role="img"
                                      aria-label={label}
                                    />
                                  )
                                })
                                : null}
                            </div>
                          </div>
                        )
                      })
                      : null}
                  </div>
                )
              })}
            </div>
          </div>
        )}
      {unscheduled === undefined || unscheduled.length === 0
        ? null
        : (
          <div className={css.unscheduled} data-timeline-unscheduled-section="">
            <h3 className={css.unscheduledTitle}>{t("projectView_timelineUnscheduled")} · {unscheduled.length}</h3>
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
          </div>
        )}
    </div>
  )
}
