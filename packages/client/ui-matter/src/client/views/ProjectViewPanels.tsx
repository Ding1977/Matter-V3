/**
 * Project view filter and display panels. They are the business slots rendered
 * inside the shared ListToolbar popovers and use the official DSH Menu, Input,
 * Button, Pill/Switch and Tooltip primitives so project and issue controls stay
 * one visual system.
 *
 * @module @matter/ui-matter/client/views/ProjectViewPanels
 */

import type { ReactNode } from "react"
import { Button, Switch, Tooltip } from "@deepseek-ai/dsh-client-ui-primitives/client"
import { ISSUE_PRIORITIES, PROJECT_STATUSES } from "@matter/vocab"
import type { Translate } from "../locale.ts"
import {
  PROJECT_DISPLAY_PROPERTIES,
  PROJECT_FILTER_FIELDS,
  PROJECT_GROUP_BYS,
  PROJECT_SORTS,
  PROJECT_VIEW_TYPES,
  defaultProjectFilterOp,
  defaultProjectSortDir,
  projectFilterFieldLabelKey,
  projectFilterOpLabelKey,
  projectFilterOpsFor,
  type ProjectFilterCondition,
  type ProjectFilterField,
  type ProjectFilterOp,
  type ProjectFilters,
  type ProjectViewConfig,
} from "../project-views.ts"
import { ArrowDownIcon, ArrowUpIcon, BoardIcon, CloseIcon, ListIcon, PlusIcon, TimelineIcon, TrashIcon } from "./icons.tsx"
import { SelectMenu } from "../components/SelectMenu.tsx"
import { TIMELINE_ZOOMS, type TimelineZoom } from "../timeline-model.ts"
import css from "./panels.module.css"

/** Props of the project condition-row filter popover. */
export interface ProjectFilterPanelProps {
  readonly filter: ProjectFilters
  readonly activeCount: number
  readonly onChange: (next: ProjectFilters) => void
  readonly onClear: () => void
  readonly t: Translate
  /** Workspace members offered by the lead selector. */
  readonly members?: readonly { readonly userId: string; readonly name: string }[]
  /** Known project labels offered by the label selector. */
  readonly labels?: readonly string[]
}

/** Selectable values for one condition field. */
function projectFilterValueOptions(
  field: ProjectFilterField,
  current: string,
  t: Translate,
  members: readonly { readonly userId: string; readonly name: string }[],
  labels: readonly string[],
): readonly { readonly value: string; readonly label: string }[] {
  switch (field) {
    case "status": return PROJECT_STATUSES.map(status => ({ value: status, label: t(`projectStatus_${status}`) }))
    case "priority": return ISSUE_PRIORITIES.map(priority => ({ value: priority, label: t(`priority_${priority}`) }))
    case "health": return [
      ...["on-track", "at-risk", "off-track"].map(health => ({ value: health, label: t(`health_${health}`) })),
      { value: "unreported", label: t("projectView_unreported") },
    ]
    case "lead": return [
      ...members.map(member => ({ value: member.userId, label: member.name === "" ? member.userId : member.name })),
      ...(current !== "" && !members.some(member => member.userId === current) ? [{ value: current, label: current }] : []),
    ]
    case "label": return [
      ...labels.map(label => ({ value: label, label })),
      ...(current !== "" && !labels.includes(current) ? [{ value: current, label: current }] : []),
    ]
    case "archived": return [
      { value: "archived", label: t("projectView_archived") },
      { value: "active", label: t("projectView_unarchived") },
    ]
  }
}

/**
 * Render the project condition-row filter panel, aligned with the issue filter
 * builder: all/any logic plus field/operator/value rows with add and clear.
 * @param props - condition filter, change/clear callbacks and dictionary.
 * @returns the panel content.
 */
export function ProjectFilterPanel(props: ProjectFilterPanelProps): ReactNode {
  const { filter, activeCount, onChange, onClear, t, members = [], labels = [] } = props
  const patchCondition = (index: number, patch: Partial<ProjectFilterCondition>): void => {
    onChange({
      ...filter,
      conditions: filter.conditions.map((condition, current) => current === index ? { ...condition, ...patch } : condition),
    })
  }
  const addCondition = (): void => {
    const field = PROJECT_FILTER_FIELDS[0] ?? "status"
    onChange({
      ...filter,
      conditions: [...filter.conditions, { field, op: defaultProjectFilterOp(field), value: "" }],
    })
  }
  return (
    <div className={css.panel} data-project-filters>
      <div className={css.section}>
        <div className={css.logicRow}>
          <span className={css.logicLabel}>{t("filterLogicLabel")}</span>
          <SelectMenu
            label={t("filterLogicLabel")}
            value={filter.logic}
            options={[
              { value: "and", label: t("filterLogicAnd") },
              { value: "or", label: t("filterLogicOr") },
            ]}
            onChange={(value) => { onChange({ ...filter, logic: value === "or" ? "or" : "and" }) }}
            className={css.logicSelect}
          />
        </div>
        {filter.conditions.length === 0
          ? <p className={css.hint}>{t("filterNoConditions")}</p>
          : (
            <div className={css.conditions}>
              {filter.conditions.map((condition, index) => {
                const valueless = condition.op === "is_empty" || condition.op === "is_not_empty"
                return (
                  <div className={css.filterRow} key={index} data-project-filter-row={condition.field}>
                    <SelectMenu
                      label={t("filterField")}
                      value={condition.field}
                      options={PROJECT_FILTER_FIELDS.map(field => ({ value: field, label: t(projectFilterFieldLabelKey(field)) }))}
                      onChange={(value) => {
                        const field = value as ProjectFilterField
                        patchCondition(index, { field, op: defaultProjectFilterOp(field), value: "" })
                      }}
                      className={css.filterSelect}
                    />
                    <SelectMenu
                      label={t("filterOp")}
                      value={condition.op}
                      options={projectFilterOpsFor(condition.field).map(op => ({ value: op, label: t(projectFilterOpLabelKey(op)) }))}
                      onChange={(value) => {
                        const op = value as ProjectFilterOp
                        patchCondition(index, op === "is_empty" || op === "is_not_empty" ? { op, value: "" } : { op })
                      }}
                      className={css.filterSelect}
                    />
                    {valueless
                      ? <span className={css.valueSpacer} aria-hidden="true" />
                      : (
                        <SelectMenu
                          label={t("filterValue")}
                          value={condition.value ?? ""}
                          options={[
                            { value: "", label: t("chooseOption") },
                            ...projectFilterValueOptions(condition.field, condition.value ?? "", t, members, labels),
                          ]}
                          onChange={(value) => { patchCondition(index, { value }) }}
                          className={css.filterSelect}
                        />
                      )}
                    <Tooltip side="bottom" portal label={t("filterRemoveCondition")}>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className={css.removeBtn}
                        aria-label={t("filterRemoveCondition")}
                        icon={<TrashIcon />}
                        onClick={() => {
                          onChange({ ...filter, conditions: filter.conditions.filter((_, current) => current !== index) })
                        }}
                      />
                    </Tooltip>
                  </div>
                )
              })}
            </div>
          )}
      </div>
      <div className={css.panelFooter}>
        <Button type="button" variant="outline" size="sm" icon={<PlusIcon />} onClick={addCondition}>
          {t("filterAddCondition")}
        </Button>
        {activeCount === 0
          ? null
          : (
            <Button type="button" variant="ghost" size="sm" icon={<CloseIcon />} onClick={onClear}>
              {t("projectView_clear")}
            </Button>
          )}
      </div>
    </div>
  )
}

/** Props of the project display popover content. */
export interface ProjectDisplayPanelProps {
  readonly view: ProjectViewConfig
  readonly onPatch: (patch: Partial<Omit<ProjectViewConfig, "id" | "name" | "builtin">>) => void
  readonly onReset: () => void
  /** Personal default view id, when one was saved. */
  readonly defaultViewId?: string
  /** Save the active view as the personal default. */
  readonly onSetDefault?: () => void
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
  const { view, onPatch, onReset, defaultViewId, onSetDefault, t } = props
  const sortDirLabel = view.sortDir === "desc" ? t("sortDescending") : t("sortAscending")
  const closedValue = view.showDeleted ? "all" : view.showArchived ? "archived" : "hide"
  const isDefault = defaultViewId === undefined ? view.builtin === true : defaultViewId === view.id
  const groupOptions = PROJECT_GROUP_BYS.map(group => ({ value: group, label: groupOptionLabel(group, t) }))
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
            options={groupOptions}
            onChange={(value) => { onPatch({ groupBy: value as ProjectViewConfig["groupBy"] }) }}
            className={css.rowSelect}
          />
        </div>
        <div className={css.row}>
          <span className={css.rowLabel}>{t("projectView_subGroupBy")}</span>
          <SelectMenu
            label={t("projectView_subGroupBy")}
            name="project-view-subgroup"
            value={view.subGroupBy}
            options={groupOptions}
            onChange={(value) => { onPatch({ subGroupBy: value as ProjectViewConfig["subGroupBy"] }) }}
            className={css.rowSelect}
            disabled={view.type !== "list"}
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
          <span className={css.rowLabel}>{t("projectView_showClosed")}</span>
          <SelectMenu
            label={t("projectView_showClosed")}
            name="project-view-closed"
            value={closedValue}
            options={[
              { value: "hide", label: t("projectView_closed_hide") },
              { value: "archived", label: t("projectView_closed_archived") },
              { value: "all", label: t("projectView_closed_all") },
            ]}
            onChange={(value) => {
              onPatch({
                showArchived: value === "archived" || value === "all",
                showDeleted: value === "all",
              })
            }}
            className={css.rowSelect}
          />
        </div>
      </div>
      {view.type === "timeline"
        ? (
          <div className={css.section} data-project-timeline-options>
            <span className={css.sectionTitle}>{t("timelineOptions")}</span>
            <div className={css.row}>
              <span className={css.rowLabel}>{t("timelineZoom")}</span>
              <SelectMenu
                label={t("timelineZoom")}
                name="project-view-timeline-zoom"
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
        <span className={css.sectionTitle}>{t("projectView_listOptions")}</span>
        <div className={css.row}>
          <span className={css.rowLabel}>{t("displayShowEmptyGroups")}</span>
          <Switch checked={view.showEmptyGroups} label={t("displayShowEmptyGroups")} onChange={(next) => { onPatch({ showEmptyGroups: next }) }} />
        </div>
        {view.type === "list"
          ? (
            <div className={css.row}>
              <span className={css.rowLabel}>{t("displayCompact")}</span>
              <Switch checked={view.compact} label={t("displayCompact")} onChange={(next) => { onPatch({ compact: next }) }} />
            </div>
          )
          : null}
      </div>
      <div className={css.section}>
        <span className={css.sectionTitle}>{t("projectDisplayProperties")}</span>
        <div className={css.chips} role="group" aria-label={t("projectDisplayProperties")}>
          {PROJECT_DISPLAY_PROPERTIES.map(property => {
            const label = t(`projectProp_${property}`)
            const shown = view.properties[property]
            return (
              <button
                key={property}
                type="button"
                className={css.propChip}
                aria-pressed={shown}
                aria-label={label}
                onClick={() => { onPatch({ properties: { ...view.properties, [property]: !shown } }) }}
              >
                {label}
              </button>
            )
          })}
        </div>
      </div>
      <div className={css.panelFooter}>
        <Button type="button" variant="ghost" size="sm" className={css.resetBtn} onClick={onReset}>
          {t("displayReset")}
        </Button>
        {onSetDefault === undefined
          ? null
          : (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className={css.defaultBtn}
              disabled={isDefault}
              onClick={onSetDefault}
            >
              {isDefault ? t("projectDisplayIsDefault") : t("projectDisplaySetDefault")}
            </Button>
          )}
      </div>
    </div>
  )
}
