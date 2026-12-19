/**
 * Project view filter and display panels. They are the business slots rendered
 * inside the shared ListToolbar popovers and reuse FilterPanel/DisplayPanel
 * classes and switches so project and issue controls stay one visual system.
 *
 * @module @matter/ui-matter/client/views/ProjectViewPanels
 */

import type { ReactNode } from "react"
import { ISSUE_PRIORITIES, PROJECT_STATUSES } from "@matter/vocab"
import type { Translate } from "../locale.ts"
import {
  PROJECT_GROUP_BYS,
  PROJECT_SORTS,
  PROJECT_VIEW_TYPES,
  defaultProjectSortDir,
  type ProjectFilters,
  type ProjectViewConfig,
} from "../project-views.ts"
import { ArrowDownIcon, ArrowUpIcon, BoardIcon, CloseIcon, ListIcon, TimelineIcon } from "./icons.tsx"
import { Switch } from "./DisplayPanel.tsx"
import css from "./panels.module.css"

/** Props of the project filter popover content. */
export interface ProjectFilterPanelProps {
  readonly filters: ProjectFilters
  readonly activeCount: number
  readonly onChange: (patch: Partial<ProjectFilters>) => void
  readonly onClear: () => void
  readonly t: Translate
}

/**
 * Render the project filter fields inside the shared toolbar popover.
 * @param props - filter record, change/clear callbacks and dictionary.
 * @returns the panel content.
 */
export function ProjectFilterPanel(props: ProjectFilterPanelProps): ReactNode {
  const { filters, activeCount, onChange, onClear, t } = props
  return (
    <div className={css.panel} data-project-filters>
      <div className={css.section}>
        <label className={css.row}>
          <span className={css.rowLabel}>{t("field_status")}</span>
          <select className={css.select} name="project-filter-status" value={filters.status} onChange={(event) => { onChange({ status: event.target.value }) }}>
            <option value="all">{t("projectView_all")}</option>
            {[...PROJECT_STATUSES, "archived"].map(status => <option key={status} value={status}>{t(`projectStatus_${status}`)}</option>)}
          </select>
        </label>
        <label className={css.row}>
          <span className={css.rowLabel}>{t("field_priority")}</span>
          <select className={css.select} name="project-filter-priority" value={filters.priority} onChange={(event) => { onChange({ priority: event.target.value }) }}>
            <option value="all">{t("projectView_all")}</option>
            {ISSUE_PRIORITIES.map(priority => <option key={priority} value={priority}>{t(`priority_${priority}`)}</option>)}
          </select>
        </label>
        <label className={css.row}>
          <span className={css.rowLabel}>{t("projectHealth")}</span>
          <select className={css.select} name="project-filter-health" value={filters.health} onChange={(event) => { onChange({ health: event.target.value }) }}>
            <option value="all">{t("projectView_all")}</option>
            <option value="on-track">{t("health_on-track")}</option>
            <option value="at-risk">{t("health_at-risk")}</option>
            <option value="off-track">{t("health_off-track")}</option>
            <option value="unreported">{t("projectView_unreported")}</option>
          </select>
        </label>
        <label className={css.row}>
          <span className={css.rowLabel}>{t("projectLead")}</span>
          <input className={css.rowInput} name="project-filter-lead" value={filters.lead} onChange={(event) => { onChange({ lead: event.target.value }) }} />
        </label>
        <label className={css.row}>
          <span className={css.rowLabel}>{t("field_labels")}</span>
          <input className={css.rowInput} name="project-filter-label" value={filters.label} onChange={(event) => { onChange({ label: event.target.value }) }} />
        </label>
      </div>
      {activeCount === 0
        ? null
        : (
          <div className={css.panelFooter}>
            <button type="button" className={css.clearBtn} onClick={onClear}>
              <CloseIcon />
              {t("projectView_clear")}
            </button>
          </div>
        )}
    </div>
  )
}

/** Props of the project display popover content. */
export interface ProjectDisplayPanelProps {
  readonly view: ProjectViewConfig
  readonly onPatch: (patch: Partial<Omit<ProjectViewConfig, "id" | "name" | "builtin">>) => void
  readonly onReset: () => void
  readonly t: Translate
}

/** Localized option label for a project grouping field. */
function groupOptionLabel(groupBy: ProjectViewConfig["groupBy"], t: Translate): string {
  switch (groupBy) {
    case "status": return t("field_status")
    case "priority": return t("field_priority")
    case "health": return t("projectHealth")
    case "lead": return t("projectLead")
    case "label": return t("field_labels")
    case "none": return t("projectView_group_none")
  }
}

/** Localized icon and label for a project view type. */
function ViewTypeGlyph({ type }: { readonly type: ProjectViewConfig["type"] }): ReactNode {
  if (type === "board") return <BoardIcon />
  if (type === "timeline") return <TimelineIcon />
  return <ListIcon />
}

/**
 * Render project display settings inside the shared toolbar popover.
 * @param props - active view, patch/reset callbacks and dictionary.
 * @returns the panel content.
 */
export function ProjectDisplayPanel(props: ProjectDisplayPanelProps): ReactNode {
  const { view, onPatch, onReset, t } = props
  return (
    <div className={css.panel} data-project-display>
      <div className={css.section}>
        <div className={`${css.viewTypeGrid} ${css.viewTypeGridThree}`} role="group" aria-label={t("projectView_display")}>
          {PROJECT_VIEW_TYPES.map(type => (
            <button
              key={type}
              type="button"
              className={css.viewTypeBtn}
              aria-pressed={view.type === type}
              onClick={() => { onPatch({ type }) }}
            >
              <ViewTypeGlyph type={type} />
              {t(`projectView_type_${type}`)}
            </button>
          ))}
        </div>
      </div>
      <div className={css.section}>
        <div className={css.row}>
          <span className={css.rowLabel}>{t("projectView_groupBy")}</span>
          <select
            className={`${css.select} ${css.rowSelect}`}
            name="project-view-group"
            aria-label={t("projectView_groupBy")}
            value={view.groupBy}
            disabled={view.type === "timeline"}
            onChange={(event) => { onPatch({ groupBy: event.target.value as ProjectViewConfig["groupBy"] }) }}
          >
            {PROJECT_GROUP_BYS.map(group => <option key={group} value={group}>{groupOptionLabel(group, t)}</option>)}
          </select>
        </div>
        <div className={css.row}>
          <span className={css.rowLabel}>{t("projectView_sortBy")}</span>
          <div className={css.range}>
            <select
              className={`${css.select} ${css.sortSelect}`}
              name="project-view-sort"
              aria-label={t("projectView_sortBy")}
              value={view.sort}
              onChange={(event) => {
                const sort = event.target.value as ProjectViewConfig["sort"]
                onPatch({ sort, sortDir: defaultProjectSortDir(sort) })
              }}
            >
              {PROJECT_SORTS.map(sort => <option key={sort} value={sort}>{t(`projectView_sort_${sort}`)}</option>)}
            </select>
            <button
              type="button"
              className={css.dirBtn}
              aria-label={view.sortDir === "desc" ? t("sortDescending") : t("sortAscending")}
              title={view.sortDir === "desc" ? t("sortDescending") : t("sortAscending")}
              disabled={view.sort === "manual"}
              onClick={() => { onPatch({ sortDir: view.sortDir === "asc" ? "desc" : "asc" }) }}
            >
              {view.sortDir === "desc" ? <ArrowDownIcon /> : <ArrowUpIcon />}
            </button>
          </div>
        </div>
      </div>
      <div className={css.section}>
        <div className={css.row}>
          <span className={css.rowLabel}>{t("projectView_showArchived")}</span>
          <Switch checked={view.showArchived} label={t("projectView_showArchived")} onChange={(next) => { onPatch({ showArchived: next }) }} />
        </div>
        {view.type === "timeline"
          ? null
          : (
            <div className={css.row}>
              <span className={css.rowLabel}>{t("displayShowEmptyGroups")}</span>
              <Switch checked={view.showEmptyGroups} label={t("displayShowEmptyGroups")} onChange={(next) => { onPatch({ showEmptyGroups: next }) }} />
            </div>
          )}
        {view.type === "list"
          ? (
            <div className={css.row}>
              <span className={css.rowLabel}>{t("displayCompact")}</span>
              <Switch checked={view.compact} label={t("displayCompact")} onChange={(next) => { onPatch({ compact: next }) }} />
            </div>
          )
          : null}
      </div>
      <div className={css.panelFooter}>
        <button type="button" className={css.resetBtn} onClick={onReset}>{t("displayReset")}</button>
      </div>
    </div>
  )
}
