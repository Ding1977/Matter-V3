/**
 * Filter builder panel: a logic mode (all/any) and a list of conditions with
 * field / operator / value controls plus add and clear actions. Dropdowns use
 * the official DSH Menu primitive, text values use Input, and actions use the
 * official Button / Tooltip primitives.
 *
 * @module @matter/ui-matter/client/views/FilterPanel
 */

import type { ReactNode } from "react"
import { Button, Input, Tooltip } from "@deepseek-ai/dsh-client-ui-primitives/client"
import { ISSUE_PRIORITIES, ISSUE_STATUSES, ISSUE_TYPES } from "@matter/vocab"
import type { ProjectMilestoneDto } from "../contract/index.ts"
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
import { SelectMenu } from "../components/SelectMenu.tsx"
import css from "./panels.module.css"

/** Props the filter panel receives. */
export interface FilterPanelProps {
  /** Current filter conditions and logic. */
  readonly filter: IssueFilter
  /** Replace the filter. */
  readonly onChange: (next: IssueFilter) => void
  /** Dictionary lookup. */
  readonly t: Translate
  /** Project milestones offered by the milestone filter field. */
  readonly milestones?: readonly ProjectMilestoneDto[]
}

/** Selectable values for a select-type filter field. */
function optionsFor(
  field: FilterField,
  t: Translate,
  milestones: readonly ProjectMilestoneDto[],
): readonly { readonly value: string; readonly label: string }[] {
  if (field === "status") return ISSUE_STATUSES.map((value) => ({ value, label: t(statusLabelKey(value)) }))
  if (field === "priority") return ISSUE_PRIORITIES.map((value) => ({ value, label: t(priorityLabelKey(value)) }))
  if (field === "type") return ISSUE_TYPES.map((value) => ({ value, label: t(typeLabelKey(value)) }))
  if (field === "milestone") return milestones.map((entry) => ({ value: entry.id, label: entry.title }))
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
export function FilterPanel({ filter, onChange, t, milestones = [] }: FilterPanelProps): ReactNode {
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
        <div className={css.logicRow}>
          <span className={css.logicLabel}>{t("filterLogicLabel")}</span>
          <SelectMenu
            label={t("filterLogicLabel")}
            value={filter.logic}
            options={[
              { value: "and", label: t("filterLogicAnd") },
              { value: "or", label: t("filterLogicOr") },
            ]}
            onChange={(value) => { onChange({ ...filter, logic: value as FilterLogic }) }}
            className={css.logicSelect}
          />
        </div>
        {filter.conditions.length === 0
          ? <p className={css.hint}>{t("filterNoConditions")}</p>
          : (
            <div className={css.conditions}>
              {filter.conditions.map((condition, index) => {
                const kind = filterFieldKind(condition.field)
                const options = optionsFor(condition.field, t, milestones)
                const valueless = isValueless(condition.op)
                return (
                  <div className={css.filterRow} key={index}>
                    <SelectMenu
                      label={t("filterField")}
                      value={condition.field}
                      options={FILTER_FIELDS.map((field) => ({ value: field, label: t(fieldLabelKey(field)) }))}
                      onChange={(value) => {
                        const field = value as FilterField
                        patchCondition(index, { field, op: defaultFilterOp(field), value: "" })
                      }}
                      className={css.filterSelect}
                    />
                    <SelectMenu
                      label={t("filterOp")}
                      value={condition.op}
                      options={filterOpsFor(condition.field).map((op) => ({ value: op, label: t(filterOpLabelKey(op)) }))}
                      onChange={(value) => {
                        const op = value as FilterOp
                        patchCondition(index, isValueless(op) ? { op, value: "" } : { op })
                      }}
                      className={css.filterSelect}
                    />
                    {valueless
                      ? <span className={css.valueSpacer} aria-hidden="true" />
                      : kind === "select"
                        ? (
                          <SelectMenu
                            label={t("filterValue")}
                            value={condition.value ?? ""}
                            options={[{ value: "", label: t("chooseOption") }, ...options]}
                            onChange={(value) => { patchCondition(index, { value }) }}
                            className={css.filterSelect}
                          />
                        )
                        : (
                          <Input
                            type="text"
                            className={css.filterInput}
                            aria-label={t("filterValue")}
                            value={condition.value ?? ""}
                            placeholder={kind === "labels" ? t("field_labels") : t("filterValuePlaceholder")}
                            onChange={(event) => { patchCondition(index, { value: event.currentTarget.value }) }}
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
        <Button
          type="button"
          variant="outline"
          size="sm"
          icon={<PlusIcon />}
          onClick={addCondition}
        >
          {t("filterAddCondition")}
        </Button>
        {filter.conditions.length > 0
          ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              icon={<CloseIcon />}
              onClick={clear}
            >
              {t("filterClear")}
            </Button>
          )
          : null}
      </div>
    </div>
  )
}
