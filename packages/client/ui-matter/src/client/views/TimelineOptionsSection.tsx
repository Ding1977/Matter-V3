/**
 * Shared timeline display settings block for project and work-item display
 * panels: a continuous zoom slider with step buttons plus the visibility
 * switches for the row list, today line, milestones and unscheduled rail.
 *
 * @module @matter/ui-matter/client/views/TimelineOptionsSection
 */

import type { ReactNode } from "react"
import { Switch } from "@deepseek-ai/dsh-client-ui-primitives/client"
import type { Translate } from "../locale.ts"
import {
  TIMELINE_ZOOM_MAX,
  TIMELINE_ZOOM_MIN,
  TIMELINE_ZOOM_SLIDER_STEP,
  sliderToZoom,
  stepTimelineZoom,
  timelineTickUnits,
  zoomToSlider,
  type TimelineViewSettings,
} from "../timeline-model.ts"
import css from "./panels.module.css"

/** Props of the shared timeline options block. */
export interface TimelineOptionsSectionProps {
  /** Active timeline settings. */
  readonly settings: TimelineViewSettings
  /** Replace the settings block with the next value. */
  readonly onChange: (settings: TimelineViewSettings) => void
  /** Dictionary lookup. */
  readonly t: Translate
}

/**
 * Render the timeline zoom slider and visibility switches.
 * @param props - settings, change callback and dictionary.
 * @returns the panel section element.
 */
export function TimelineOptionsSection(props: TimelineOptionsSectionProps): ReactNode {
  const { settings, onChange, t } = props
  const densityLabel = t(`timelineZoom_${timelineTickUnits(settings.zoom).minor}`)
  return (
    <div className={css.section} data-timeline-options="">
      <span className={css.sectionTitle}>{t("timelineOptions")}</span>
      <div className={css.row}>
        <span className={css.rowLabel}>{t("timelineZoom")}</span>
        <div className={css.zoomControl}>
          <button
            type="button"
            className={css.zoomStep}
            data-timeline-options-zoom-out=""
            aria-label={t("timelineZoomOut")}
            onClick={() => { onChange({ ...settings, zoom: stepTimelineZoom(settings.zoom, -1) }) }}
          >
            −
          </button>
          <input
            type="range"
            className={css.zoomRange}
            aria-label={t("timelineZoom")}
            aria-valuetext={densityLabel}
            data-timeline-options-zoom=""
            min={zoomToSlider(TIMELINE_ZOOM_MIN)}
            max={zoomToSlider(TIMELINE_ZOOM_MAX)}
            step={TIMELINE_ZOOM_SLIDER_STEP}
            value={zoomToSlider(settings.zoom)}
            onChange={(event) => { onChange({ ...settings, zoom: sliderToZoom(Number(event.target.value)) }) }}
          />
          <button
            type="button"
            className={css.zoomStep}
            data-timeline-options-zoom-in=""
            aria-label={t("timelineZoomIn")}
            onClick={() => { onChange({ ...settings, zoom: stepTimelineZoom(settings.zoom, 1) }) }}
          >
            +
          </button>
        </div>
      </div>
      <div className={css.row}>
        <span className={css.rowLabel}>{t("timelineOptionHead")}</span>
        <Switch checked={settings.showHead} label={t("timelineOptionHead")} onChange={(next) => { onChange({ ...settings, showHead: next }) }} />
      </div>
      <div className={css.row}>
        <span className={css.rowLabel}>{t("timelineOptionToday")}</span>
        <Switch checked={settings.showToday} label={t("timelineOptionToday")} onChange={(next) => { onChange({ ...settings, showToday: next }) }} />
      </div>
      <div className={css.row}>
        <span className={css.rowLabel}>{t("timelineOptionMilestones")}</span>
        <Switch checked={settings.showMilestones} label={t("timelineOptionMilestones")} onChange={(next) => { onChange({ ...settings, showMilestones: next }) }} />
      </div>
      <div className={css.row}>
        <span className={css.rowLabel}>{t("timelineOptionUnscheduled")}</span>
        <Switch checked={settings.showUnscheduled} label={t("timelineOptionUnscheduled")} onChange={(next) => { onChange({ ...settings, showUnscheduled: next }) }} />
      </div>
    </div>
  )
}
