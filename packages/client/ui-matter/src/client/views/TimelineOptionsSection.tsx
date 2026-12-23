/**
 * Shared timeline display settings block for project and work-item display
 * panels: the density zoom control plus the visibility switches for the row
 * list, today line, milestones and unscheduled rail.
 *
 * @module @matter/ui-matter/client/views/TimelineOptionsSection
 */

import type { ReactNode } from "react"
import { Switch } from "@deepseek-ai/dsh-client-ui-primitives/client"
import type { Translate } from "../locale.ts"
import {
  TIMELINE_COLUMN_KEYS,
  type TimelineColumnSettings,
  type TimelineViewSettings,
} from "../timeline-model.ts"
import { TimelineZoomControl } from "./TimelineZoomControl.tsx"
import css from "./panels.module.css"

/** Props of the shared timeline options block. */
export interface TimelineOptionsSectionProps {
  /** Active timeline settings. */
  readonly settings: TimelineViewSettings
  /** Replace the settings block with the next value. */
  readonly onChange: (settings: TimelineViewSettings) => void
  /** Visible row-head columns; omitted hides the timeline column chips. */
  readonly columns?: TimelineColumnSettings
  /** Called with updated row-head column visibility. */
  readonly onColumnsChange?: (columns: TimelineColumnSettings) => void
  /** Dictionary lookup. */
  readonly t: Translate
}

/**
 * Render the timeline zoom control and visibility switches.
 * @param props - settings, change callback and dictionary.
 * @returns the panel section element.
 */
export function TimelineOptionsSection(props: TimelineOptionsSectionProps): ReactNode {
  const { settings, onChange, columns, onColumnsChange, t } = props
  return (
    <>
    <div className={css.section} data-timeline-options="">
      <span className={css.sectionTitle}>{t("timelineOptions")}</span>
      <div className={css.row}>
        <span className={css.rowLabel}>{t("timelineZoom")}</span>
        <div className={css.zoomControl}>
          <TimelineZoomControl
            zoom={settings.zoom}
            onZoomChange={(zoom) => { onChange({ ...settings, zoom }) }}
            t={t}
            prefix="timeline-options"
          />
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
    {columns === undefined || onColumnsChange === undefined
      ? null
      : (
        <div className={css.section} data-timeline-columns="">
          <span className={css.sectionTitle}>{t("timelineColumns")}</span>
          <div className={css.chips} role="group" aria-label={t("timelineColumns")}>
            {TIMELINE_COLUMN_KEYS.map((key) => {
              const label = t(`timelineCol_${key}`)
              const shown = columns[key]
              return (
                <button
                  key={key}
                  type="button"
                  className={css.propChip}
                  aria-pressed={shown}
                  aria-label={label}
                  data-timeline-column-toggle={key}
                  onClick={() => { onColumnsChange({ ...columns, [key]: !shown }) }}
                >
                  {label}
                </button>
              )
            })}
          </div>
        </div>
      )}
    </>
  )
}
