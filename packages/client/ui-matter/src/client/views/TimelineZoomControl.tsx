/**
 * Shared timeline zoom control: minus/plus fine steps around a density-level
 * dropdown (`day` / `week` / `month` / `quarter` / `half_year` / `year`).
 * Both the timeline toolbar and the display settings panel render this same
 * control so zoom reads as a visible tick density instead of a raw log slider.
 *
 * @module @matter/ui-matter/client/views/TimelineZoomControl
 */

import type { ReactNode } from "react"
import { SelectMenu } from "../components/SelectMenu.tsx"
import type { Translate } from "../locale.ts"
import {
  TIMELINE_ZOOM_LEVELS,
  TIMELINE_ZOOM_MAX,
  TIMELINE_ZOOM_MIN,
  TIMELINE_ZOOM_PRESETS,
  clampTimelineZoom,
  stepTimelineZoom,
  timelineZoomLevel,
  type TimelineLevel,
  type TimelineZoom,
} from "../timeline-model.ts"
import { DswIcon } from "./icons.tsx"
import css from "./timeline-view.module.css"

/** DOM hook prefix for tests and callers. */
export type TimelineZoomControlPrefix = "timeline" | "timeline-options"

/** Props of {@link TimelineZoomControl}. */
export interface TimelineZoomControlProps {
  /** Active pixels-per-day zoom. */
  readonly zoom: TimelineZoom
  /** Called with the next clamped zoom value. */
  readonly onZoomChange: (zoom: TimelineZoom) => void
  /** Dictionary lookup. */
  readonly t: Translate
  /** Attribute prefix used for the control's DOM hooks. */
  readonly prefix?: TimelineZoomControlPrefix
}

function isTimelineLevel(value: string): value is TimelineLevel {
  return (TIMELINE_ZOOM_LEVELS as readonly string[]).includes(value)
}

/**
 * Render the minus / density dropdown / plus zoom control.
 * @param props - zoom value, change callback, dictionary and DOM hook prefix.
 * @returns the control element.
 */
export function TimelineZoomControl(props: TimelineZoomControlProps): ReactNode {
  const { zoom, onZoomChange, t, prefix = "timeline" } = props
  const current = clampTimelineZoom(zoom)
  const level = timelineZoomLevel(current)
  const levelLabel = t(`timelineZoom_${level}`)
  const outAttrs = prefix === "timeline"
    ? { "data-timeline-zoom-out": "" }
    : { "data-timeline-options-zoom-out": "" }
  const inAttrs = prefix === "timeline"
    ? { "data-timeline-zoom-in": "" }
    : { "data-timeline-options-zoom-in": "" }
  const levelAttrs = prefix === "timeline"
    ? { "data-timeline-zoom-level": "" }
    : { "data-timeline-options-zoom-level": "" }
  const options = TIMELINE_ZOOM_LEVELS.map(entry => ({
    value: entry,
    label: t(`timelineZoom_${entry}`),
  }))
  return (
    <div className={css.zoomControl} role="group" aria-label={t("timelineZoom")}>
      <button
        type="button"
        className={css.zoomStep}
        aria-label={t("timelineZoomOut")}
        disabled={current <= TIMELINE_ZOOM_MIN + 1e-9}
        onClick={() => { onZoomChange(stepTimelineZoom(current, -1)) }}
        {...outAttrs}
      >
        −
      </button>
      <SelectMenu
        className={css.zoomLevelAnchor}
        label={t("timelineZoom")}
        value={level}
        options={options}
        onChange={(value) => {
          if (isTimelineLevel(value)) onZoomChange(TIMELINE_ZOOM_PRESETS[value])
        }}
        triggerClassName={css.zoomLevelTrigger}
        trigger={(
          <span className={css.zoomLevelContent}>
            <span {...levelAttrs} data-timeline-zoom-value={String(current)}>{levelLabel}</span>
            <DswIcon name="chevron-down-outline" size={12} />
          </span>
        )}
        listClassName={css.zoomLevelList}
      />
      <button
        type="button"
        className={css.zoomStep}
        aria-label={t("timelineZoomIn")}
        disabled={current >= TIMELINE_ZOOM_MAX - 1e-9}
        onClick={() => { onZoomChange(stepTimelineZoom(current, 1)) }}
        {...inAttrs}
      >
        +
      </button>
    </div>
  )
}
