/**
 * Project view filter and display panels. They are the business slots rendered
 * inside the shared ListToolbar popovers and use the official DSH Menu, Input,
 * Button, Pill/Switch and Tooltip primitives so project and issue controls stay
 * one visual system.
 *
 * @module @matter/ui-matter/client/views/ProjectViewPanels
 */

import type { ReactNode } from "react"
import { Button, Input, Switch, Tooltip } from "@deepseek-ai/dsh-client-ui-primitives/client"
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
import { SelectMenu } from "../components/SelectMenu.tsx"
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
        <div className={css.row}>
          <span className={css.rowLabel}>{t("field_status")}</span>
          <SelectMenu
            label={t("field_status")}
            name="project-filter-status"
            value={filters.status}
            options={[
              { value: "all", label: t("projectView_all") },
              ...[...PROJECT_STATUSES, "archived"].map((status) => ({ value: status, label: t(`projectStatus_${status}`) })),
            ]}
            onChange={(value) => { onChange({ status: value }) }}
            className={css.rowSelect}
          />
        </div>
        <div className={css.row}>
          <span className={css.rowLabel}>{t("field_priority")}</span>
          <SelectMenu
            label={t("field_priority")}
            name="project-filter-priority"
            value={filters.priority}
            options={[
              { value: "all", label: t("projectView_all") },
              ...ISSUE_PRIORITIES.map((priority) => ({ value: priority, label: t(`priority_${priority}`) })),
            ]}
            onChange={(value) => { onChange({ priority: value }) }}
            className={css.rowSelect}
          />
        </div>
        <div className={css.row}>
          <span className={css.rowLabel}>{t("projectHealth")}</span>
          <SelectMenu
            label={t("projectHealth")}
            name="project-filter-health"
            value={filters.health}
            options={[
              { value: "all", label: t("projectView_all") },
              { value: "on-track", label: t("health_on-track") },
              { value: "at-risk", label: t("health_at-risk") },
              { value: "off-track", label: t("health_off-track") },
              { value: "unreported", label: t("projectView_unreported") },
            ]}
            onChange={(value) => { onChange({ health: value }) }}
            className={css.rowSelect}
          />
        </div>
        <div className={css.row}>
          <span className={css.rowLabel}>{t("projectLead")}</span>
          <Input
            className={css.rowInput}
            name="project-filter-lead"
            aria-label={t("projectLead")}
            value={filters.lead}
            onChange={(event) => { onChange({ lead: event.currentTarget.value }) }}
          />
        </div>
        <div className={css.row}>
          <span className={css.rowLabel}>{t("field_labels")}</span>
          <Input
            className={css.rowInput}
            name="project-filter-label"
            aria-label={t("field_labels")}
            value={filters.label}
            onChange={(event) => { onChange({ label: event.currentTarget.value }) }}
          />
        </div>
      </div>
      {activeCount === 0
        ? null
        : (
          <div className={css.panelFooter}>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              icon={<CloseIcon />}
              onClick={onClear}
            >
              {t("projectView_clear")}
            </Button>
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
  const sortDirLabel = view.sortDir === "desc" ? t("sortDescending") : t("sortAscending")
  return (
    <div className={css.panel} data-project-display>
      <div className={css.section}>
        <div className={`${css.viewTypeGrid} ${css.viewTypeGridThree}`} role="group" aria-label={t("projectView_display")}>
          {PROJECT_VIEW_TYPES.map((type) => (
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
          <SelectMenu
            label={t("projectView_groupBy")}
            name="project-view-group"
            value={view.groupBy}
            options={PROJECT_GROUP_BYS.map((group) => ({ value: group, label: groupOptionLabel(group, t) }))}
            onChange={(value) => { onPatch({ groupBy: value as ProjectViewConfig["groupBy"] }) }}
            className={css.rowSelect}
            disabled={view.type === "timeline"}
          />
        </div>
        <div className={css.row}>
          <span className={css.rowLabel}>{t("projectView_sortBy")}</span>
          <div className={css.range}>
            <Tooltip side="bottom" portal label={sortDirLabel}>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className={css.dirBtn}
                aria-label={sortDirLabel}
                disabled={view.sort === "manual"}
                icon={view.sortDir === "desc" ? <ArrowDownIcon /> : <ArrowUpIcon />}
                onClick={() => { onPatch({ sortDir: view.sortDir === "asc" ? "desc" : "asc" }) }}
              />
            </Tooltip>
            <SelectMenu
              label={t("projectView_sortBy")}
              name="project-view-sort"
              value={view.sort}
              options={PROJECT_SORTS.map((sort) => ({ value: sort, label: t(`projectView_sort_${sort}`) }))}
              onChange={(value) => {
                const sort = value as ProjectViewConfig["sort"]
                onPatch({ sort, sortDir: defaultProjectSortDir(sort) })
              }}
              className={css.sortSelect}
            />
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
        <Button type="button" variant="ghost" size="sm" className={css.resetBtn} onClick={onReset}>
          {t("displayReset")}
        </Button>
      </div>
    </div>
  )
}
