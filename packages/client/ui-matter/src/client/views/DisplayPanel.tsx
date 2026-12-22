/**
 * Display settings panel: view shape (list/board/timeline), grouping, sorting,
 * completed policy, list and timeline options, visible properties and display reset.
 * Dropdowns, switches, pills and buttons use the official DSH primitives.
 *
 * @module @matter/ui-matter/client/views/DisplayPanel
 */

import type { ReactNode } from "react"
import { Button, Pill, Switch, Tooltip } from "@deepseek-ai/dsh-client-ui-primitives/client"
import type { Translate } from "../locale.ts"
import {
  defaultSortDir,
  type CompletedPolicy,
  type DisplayProperty,
  type IssueGroupBy,
  type IssueSort,
  type IssueViewConfig,
} from "../views.ts"
import { ArrowDownIcon, ArrowUpIcon, BoardIcon, ListIcon, TimelineIcon } from "./icons.tsx"
import { SelectMenu } from "../components/SelectMenu.tsx"
import { TIMELINE_ZOOMS, type TimelineZoom } from "../timeline-model.ts"
import css from "./panels.module.css"

/** Props the display panel receives. */
export interface DisplayPanelProps {
  /** Active view configuration. */
  readonly view: IssueViewConfig
  /** Patch display settings on the active view. */
  readonly onPatch: (patch: Partial<Omit<IssueViewConfig, "id" | "name" | "builtin">>) => void
  /** Reset display settings to defaults. */
  readonly onReset: () => void
  /** Dictionary lookup. */
  readonly t: Translate
}

/** Properties rendered as trailing chips. */
const PROPERTIES: readonly { readonly id: DisplayProperty; readonly labelKey: string }[] = [
  { id: "labels", labelKey: "field_labels" },
  { id: "due", labelKey: "sortFieldDue" },
  { id: "type", labelKey: "field_type" },
  { id: "created", labelKey: "field_created" },
  { id: "updated", labelKey: "field_updated" },
]

/**
 * Render the display panel content.
 * @param props - active view, patch/reset callbacks and dictionary.
 * @returns the panel content.
 */
export function DisplayPanel({ view, onPatch, onReset, t }: DisplayPanelProps): ReactNode {
  const sortDirLabel = view.sortDir === "desc" ? t("sortDescending") : t("sortAscending")
  return (
    <div className={css.panel}>
      <div className={css.section}>
        <div className={`${css.viewTypeGrid} ${css.viewTypeGridThree}`} role="group" aria-label={t("displayViewType")}>
          <button
            type="button"
            className={css.viewTypeBtn}
            aria-pressed={view.type === "list"}
            onClick={() => { onPatch({ type: "list" }) }}
          >
            <ListIcon />
            {t("viewList")}
          </button>
          <button
            type="button"
            className={css.viewTypeBtn}
            aria-pressed={view.type === "board"}
            onClick={() => { onPatch({ type: "board" }) }}
          >
            <BoardIcon />
            {t("viewBoard")}
          </button>
          <button
            type="button"
            className={css.viewTypeBtn}
            aria-pressed={view.type === "timeline"}
            onClick={() => { onPatch({ type: "timeline" }) }}
          >
            <TimelineIcon />
            {t("viewTimeline")}
          </button>
        </div>
      </div>
      <div className={css.section}>
        <div className={css.row}>
          <span className={css.rowLabel}>{t("displayGroupBy")}</span>
          <SelectMenu
            label={t("displayGroupBy")}
            name="display-group"
            value={view.groupBy}
            options={[
              { value: "none", label: t("displayNoGroup") },
              { value: "status", label: t("field_status") },
              { value: "priority", label: t("field_priority") },
              { value: "type", label: t("field_type") },
            ]}
            onChange={(value) => { onPatch({ groupBy: value as IssueGroupBy }) }}
            className={css.rowSelect}
          />
        </div>
        <div className={css.row}>
          <span className={css.rowLabel}>{t("displaySortBy")}</span>
          <div className={css.range}>
            <Tooltip side="bottom" portal label={sortDirLabel}>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className={css.dirBtn}
                disabled={view.sort === "manual"}
                aria-label={sortDirLabel}
                icon={view.sortDir === "desc" ? <ArrowDownIcon /> : <ArrowUpIcon />}
                onClick={() => { onPatch({ sortDir: view.sortDir === "asc" ? "desc" : "asc" }) }}
              />
            </Tooltip>
            <SelectMenu
              label={t("displaySortBy")}
              name="display-sort"
              value={view.sort}
              options={[
                { value: "manual", label: t("displaySortDefault") },
                { value: "priority", label: t("field_priority") },
                { value: "created", label: t("sortFieldCreated") },
                { value: "updated", label: t("sortFieldUpdated") },
                { value: "due", label: t("sortFieldDue") },
                { value: "title", label: t("field_title") },
              ]}
              onChange={(value) => {
                const sort = value as IssueSort
                onPatch({ sort, sortDir: defaultSortDir(sort) })
              }}
              className={css.sortSelect}
            />
          </div>
        </div>
        <div className={css.row}>
          <span className={css.rowLabel}>{t("displayCompleted")}</span>
          <SelectMenu
            label={t("displayCompleted")}
            name="display-completed"
            value={view.completed}
            options={[
              { value: "all", label: t("completedAll") },
              { value: "hide", label: t("completedHide") },
              { value: "only", label: t("completedOnly") },
            ]}
            onChange={(value) => { onPatch({ completed: value as CompletedPolicy }) }}
            className={css.rowSelect}
          />
        </div>
      </div>
      {view.type === "list"
        ? (
          <div className={css.section}>
            <h3 className={css.sectionTitle}>{t("displayListOptions")}</h3>
            <div className={css.row}>
              <span className={css.rowLabel}>{t("displayCompact")}</span>
              <Switch checked={view.compact} label={t("displayCompact")} onChange={(next) => { onPatch({ compact: next }) }} />
            </div>
            <div className={css.row}>
              <span className={css.rowLabel}>{t("displayGroupColor")}</span>
              <Switch checked={view.groupColor} label={t("displayGroupColor")} onChange={(next) => { onPatch({ groupColor: next }) }} />
            </div>
          </div>
        )
        : null}
      {view.type === "timeline"
        ? (
          <div className={css.section} data-issue-timeline-options="">
            <h3 className={css.sectionTitle}>{t("timelineOptions")}</h3>
            <div className={css.row}>
              <span className={css.rowLabel}>{t("timelineZoom")}</span>
              <SelectMenu
                label={t("timelineZoom")}
                name="display-timeline-zoom"
                value={view.timeline.zoom}
                options={TIMELINE_ZOOMS.map(zoom => ({ value: zoom, label: t(`timelineZoom_${zoom}`) }))}
                onChange={(value) => { onPatch({ timeline: { ...view.timeline, zoom: value as TimelineZoom } }) }}
                className={css.rowSelect}
              />
            </div>
            <div className={css.row}>
              <span className={css.rowLabel}>{t("timelineOptionHead")}</span>
              <Switch checked={view.timeline.showHead} label={t("timelineOptionHead")} onChange={(next) => { onPatch({ timeline: { ...view.timeline, showHead: next } }) }} />
            </div>
            <div className={css.row}>
              <span className={css.rowLabel}>{t("timelineOptionToday")}</span>
              <Switch checked={view.timeline.showToday} label={t("timelineOptionToday")} onChange={(next) => { onPatch({ timeline: { ...view.timeline, showToday: next } }) }} />
            </div>
            <div className={css.row}>
              <span className={css.rowLabel}>{t("timelineOptionMilestones")}</span>
              <Switch checked={view.timeline.showMilestones} label={t("timelineOptionMilestones")} onChange={(next) => { onPatch({ timeline: { ...view.timeline, showMilestones: next } }) }} />
            </div>
            <div className={css.row}>
              <span className={css.rowLabel}>{t("timelineOptionUnscheduled")}</span>
              <Switch checked={view.timeline.showUnscheduled} label={t("timelineOptionUnscheduled")} onChange={(next) => { onPatch({ timeline: { ...view.timeline, showUnscheduled: next } }) }} />
            </div>
          </div>
        )
        : null}
      <div className={css.section}>
        <div className={css.row}>
          <span className={css.rowLabel}>{t("displayShowEmptyGroups")}</span>
          <Switch
            checked={view.showEmptyGroups}
            label={t("displayShowEmptyGroups")}
            onChange={(next) => { onPatch({ showEmptyGroups: next }) }}
          />
        </div>
      </div>
      <div className={css.section}>
        <h3 className={css.sectionTitle}>{t("displayProperties")}</h3>
        <div className={css.chips}>
          {PROPERTIES.map((property) => (
            <Pill
              key={property.id}
              active={view.properties[property.id]}
              aria-pressed={view.properties[property.id]}
              onClick={() => {
                onPatch({ properties: { ...view.properties, [property.id]: !view.properties[property.id] } })
              }}
            >
              {t(property.labelKey)}
            </Pill>
          ))}
        </div>
      </div>
      <div className={css.panelFooter}>
        <Button type="button" variant="ghost" size="sm" className={css.resetBtn} onClick={onReset}>
          {t("displayReset")}
        </Button>
      </div>
    </div>
  )
}
