/**
 * Display settings panel: view shape (list/board), grouping, sorting,
 * completed policy, list options, visible properties and display reset.
 *
 * @module @matter/ui-matter/client/views/DisplayPanel
 */

import type { ReactNode } from "react"
import type { Translate } from "../locale.ts"
import {
  defaultSortDir,
  type CompletedPolicy,
  type DisplayProperty,
  type IssueGroupBy,
  type IssueSort,
  type IssueViewConfig,
} from "../views.ts"
import { ArrowDownIcon, ArrowUpIcon, BoardIcon, ListIcon } from "./icons.tsx"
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
]

/** Small accessible switch for boolean display options. */
export function Switch(props: {
  readonly checked: boolean
  readonly label: string
  readonly onChange: (next: boolean) => void
}): ReactNode {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={props.checked}
      aria-label={props.label}
      className={css.switch}
      onClick={() => { props.onChange(!props.checked) }}
    >
      <span className={css.switchKnob} aria-hidden="true" />
    </button>
  )
}

/**
 * Render the display panel content.
 * @param props - active view, patch/reset callbacks and dictionary.
 * @returns the panel content.
 */
export function DisplayPanel({ view, onPatch, onReset, t }: DisplayPanelProps): ReactNode {
  return (
    <div className={css.panel}>
      <div className={css.section}>
        <div className={css.viewTypeGrid} role="group" aria-label={t("displayViewType")}>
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
        </div>
      </div>
      <div className={css.section}>
        <div className={css.row}>
          <span className={css.rowLabel}>{t("displayGroupBy")}</span>
          <select
            className={`${css.select} ${css.rowSelect}`}
            aria-label={t("displayGroupBy")}
            value={view.groupBy}
            onChange={(event) => { onPatch({ groupBy: event.target.value as IssueGroupBy }) }}
          >
            <option value="none">{t("displayNoGroup")}</option>
            <option value="status">{t("field_status")}</option>
            <option value="priority">{t("field_priority")}</option>
            <option value="type">{t("field_type")}</option>
          </select>
        </div>
        <div className={css.row}>
          <span className={css.rowLabel}>{t("displaySortBy")}</span>
          <div className={css.range}>
            <select
              className={`${css.select} ${css.sortSelect}`}
              aria-label={t("displaySortBy")}
              value={view.sort}
              onChange={(event) => {
                const sort = event.target.value as IssueSort
                onPatch({ sort, sortDir: defaultSortDir(sort) })
              }}
            >
              <option value="manual">{t("displaySortDefault")}</option>
              <option value="priority">{t("field_priority")}</option>
              <option value="updated">{t("sortFieldUpdated")}</option>
              <option value="due">{t("sortFieldDue")}</option>
              <option value="title">{t("field_title")}</option>
            </select>
            <button
              type="button"
              className={css.dirBtn}
              disabled={view.sort === "manual"}
              aria-label={view.sortDir === "desc" ? t("sortDescending") : t("sortAscending")}
              title={view.sortDir === "desc" ? t("sortDescending") : t("sortAscending")}
              onClick={() => { onPatch({ sortDir: view.sortDir === "asc" ? "desc" : "asc" }) }}
            >
              {view.sortDir === "desc" ? <ArrowDownIcon /> : <ArrowUpIcon />}
            </button>
          </div>
        </div>
        <div className={css.row}>
          <span className={css.rowLabel}>{t("displayCompleted")}</span>
          <select
            className={`${css.select} ${css.rowSelect}`}
            aria-label={t("displayCompleted")}
            value={view.completed}
            onChange={(event) => { onPatch({ completed: event.target.value as CompletedPolicy }) }}
          >
            <option value="all">{t("completedAll")}</option>
            <option value="hide">{t("completedHide")}</option>
            <option value="only">{t("completedOnly")}</option>
          </select>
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
            <button
              key={property.id}
              type="button"
              className={css.chip}
              aria-pressed={view.properties[property.id]}
              onClick={() => {
                onPatch({ properties: { ...view.properties, [property.id]: !view.properties[property.id] } })
              }}
            >
              {t(property.labelKey)}
            </button>
          ))}
        </div>
      </div>
      <div className={css.panelFooter}>
        <button type="button" className={css.resetBtn} onClick={onReset}>{t("displayReset")}</button>
      </div>
    </div>
  )
}
