/**
 * Filter builder panel: a logic mode (all/any) and a list of conditions with
 * field / operator / value controls plus add and clear actions.
 *
 * @module @matter/ui-matter/client/views/FilterPanel
 */

import type { ReactNode } from "react"
import { ISSUE_PRIORITIES, ISSUE_STATUSES, ISSUE_TYPES } from "@matter/vocab"
import type { Translate } from "../locale.ts"
import { priorityLabelKey, statusLabelKey, typeLabelKey } from "../domain/index.ts"
import {
  defaultFilterOp,
  fieldLabelKey,
  FILTER_FIELDS,
  filterFieldKind,
  filterOpLabelKey,
  filterOpsFor,
  type FilterCondition,
  type FilterField,
  type FilterLogic,
  type FilterOp,
  type IssueFilter,
} from "../views.ts"
import { CloseIcon, PlusIcon, TrashIcon } from "./icons.tsx"
import css from "./panels.module.css"

/** Props the filter panel receives. */
export interface FilterPanelProps {
  /** Current filter conditions and logic. */
  readonly filter: IssueFilter
  /** Replace the filter. */
  readonly onChange: (next: IssueFilter) => void
  /** Dictionary lookup. */
  readonly t: Translate
}

/** Selectable values for a select-type filter field. */
function optionsFor(field: FilterField, t: Translate): readonly { readonly value: string; readonly label: string }[] {
  if (field === "status") return ISSUE_STATUSES.map((value) => ({ value, label: t(statusLabelKey(value)) }))
  if (field === "priority") return ISSUE_PRIORITIES.map((value) => ({ value, label: t(priorityLabelKey(value)) }))
  if (field === "type") return ISSUE_TYPES.map((value) => ({ value, label: t(typeLabelKey(value)) }))
  return []
}

/** Whether an operator takes no value. */
function isValueless(op: FilterOp): boolean {
  return op === "is_empty" || op === "is_not_empty"
}

/**
 * Render the filter panel content.
 * @param props - filter value, change callback and dictionary.
 * @returns the panel content.
 */
export function FilterPanel({ filter, onChange, t }: FilterPanelProps): ReactNode {
  const patchCondition = (index: number, patch: Partial<FilterCondition>): void => {
    onChange({
      ...filter,
      conditions: filter.conditions.map((condition, current) => (current === index ? { ...condition, ...patch } : condition)),
    })
  }
  const addCondition = (): void => {
    const field = FILTER_FIELDS[0] ?? "status"
    onChange({
      ...filter,
      conditions: [...filter.conditions, { field, op: defaultFilterOp(field), value: "" }],
    })
  }
  const clear = (): void => { onChange({ ...filter, conditions: [] }) }

  return (
    <div className={css.panel}>
      <div className={css.section}>
        <label className={css.logicRow}>
          <span className={css.logicLabel}>{t("filterLogicLabel")}</span>
          <select
            className={`${css.select} ${css.logicSelect}`}
            value={filter.logic}
            onChange={(event) => { onChange({ ...filter, logic: event.target.value as FilterLogic }) }}
          >
            <option value="and">{t("filterLogicAnd")}</option>
            <option value="or">{t("filterLogicOr")}</option>
          </select>
        </label>
        {filter.conditions.length === 0
          ? <p className={css.hint}>{t("filterNoConditions")}</p>
          : (
            <div className={css.conditions}>
              {filter.conditions.map((condition, index) => {
                const kind = filterFieldKind(condition.field)
                const options = optionsFor(condition.field, t)
                const valueless = isValueless(condition.op)
                return (
                  <div className={css.filterRow} key={index}>
                    <select
                      className={`${css.filterSelect}`}
                      aria-label={t("filterField")}
                      value={condition.field}
                      onChange={(event) => {
                        const field = event.target.value as FilterField
                        patchCondition(index, { field, op: defaultFilterOp(field), value: "" })
                      }}
                    >
                      {FILTER_FIELDS.map((field) => (
                        <option key={field} value={field}>{t(fieldLabelKey(field))}</option>
                      ))}
                    </select>
                    <select
                      className={`${css.filterSelect}`}
                      aria-label={t("filterOp")}
                      value={condition.op}
                      onChange={(event) => {
                        const op = event.target.value as FilterOp
                        patchCondition(index, isValueless(op) ? { op, value: "" } : { op })
                      }}
                    >
                      {filterOpsFor(condition.field).map((op) => (
                        <option key={op} value={op}>{t(filterOpLabelKey(op))}</option>
                      ))}
                    </select>
                    {valueless
                      ? <span />
                      : kind === "select"
                        ? (
                          <select
                            className={`${css.filterSelect}`}
                            aria-label={t("filterValue")}
                            value={condition.value ?? ""}
                            onChange={(event) => { patchCondition(index, { value: event.target.value }) }}
                          >
                            <option value="">{t("chooseOption")}</option>
                            {options.map((option) => (
                              <option key={option.value} value={option.value}>{option.label}</option>
                            ))}
                          </select>
                        )
                        : (
                          <input
                            type="text"
                            className={`${css.filterInput}`}
                            aria-label={t("filterValue")}
                            value={condition.value ?? ""}
                            placeholder={kind === "labels" ? t("field_labels") : t("filterValuePlaceholder")}
                            onChange={(event) => { patchCondition(index, { value: event.target.value }) }}
                          />
                        )}
                    <button
                      type="button"
                      className={css.removeBtn}
                      aria-label={t("filterRemoveCondition")}
                      title={t("filterRemoveCondition")}
                      onClick={() => {
                        onChange({ ...filter, conditions: filter.conditions.filter((_, current) => current !== index) })
                      }}
                    >
                      <TrashIcon />
                    </button>
                  </div>
                )
              })}
            </div>
          )}
      </div>
      <div className={css.panelFooter}>
        <button type="button" className={css.addBtn} onClick={addCondition}>
          <PlusIcon />
          {t("filterAddCondition")}
        </button>
        {filter.conditions.length > 0
          ? (
            <button type="button" className={css.clearBtn} onClick={clear}>
              <CloseIcon />
              {t("filterClear")}
            </button>
          )
          : null}
      </div>
    </div>
  )
}
