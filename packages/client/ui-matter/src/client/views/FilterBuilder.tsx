/**
 * Generic condition builder rendered inside the shared filter popover. Record
 * domains supply field specs (label, input kind, operators and options) while
 * logic switch, condition rows, add/clear actions and geometry stay here.
 *
 * @module @matter/ui-matter/client/views/FilterBuilder
 */

import type { ReactNode } from "react"
import { Button, Input, Tooltip } from "@deepseek-ai/dsh-client-ui-primitives/client"
import type { Translate } from "../locale.ts"
import { filterOpLabelKey, type FilterLogic, type FilterOp } from "../views.ts"
import { CloseIcon, PlusIcon, TrashIcon } from "./icons.tsx"
import { SelectMenu } from "../components/SelectMenu.tsx"
import css from "./panels.module.css"

/** One filter condition shape shared by every list domain. */
export interface FilterBuilderCondition {
  /** Field key owned by the domain. */
  readonly field: string
  /** Comparison operator. */
  readonly op: FilterOp
  /** Compared value; absent for valueless operators. */
  readonly value?: string
}

/** Filter conditions plus their combination logic. */
export interface FilterBuilderValue {
  readonly logic: FilterLogic
  readonly conditions: readonly FilterBuilderCondition[]
}

/** One selectable filter field supplied by the record domain. */
export interface FilterFieldSpec {
  /** Stable field key stored in conditions. */
  readonly field: string
  /** Localized field label. */
  readonly label: string
  /** Input shape for the value column. */
  readonly kind: "select" | "labels" | "text"
  /** Operators offered for this field. */
  readonly ops: readonly FilterOp[]
  /** Selectable values for select fields. */
  readonly options?: readonly { readonly value: string; readonly label: string }[]
  /** Default operator when switching to this field. */
  readonly defaultOp?: FilterOp
}

/** Props of the generic filter builder. */
export interface FilterBuilderProps {
  /** Current conditions and logic. */
  readonly filter: FilterBuilderValue
  /** Domain field specifications in display order. */
  readonly fields: readonly FilterFieldSpec[]
  /** Replace the whole filter value. */
  readonly onChange: (next: FilterBuilderValue) => void
  /** Dictionary lookup. */
  readonly t: Translate
  /** Optional placeholder for label-condition text inputs. */
  readonly labelsPlaceholder?: string
}

/** Whether an operator takes no value. */
function isValueless(op: FilterOp): boolean {
  return op === "is_empty" || op === "is_not_empty"
}

/**
 * Render the shared filter condition builder.
 * @param props - filter value, field specs, change callback and dictionary.
 * @returns the panel content.
 */
export function FilterBuilder({ filter, fields, onChange, t, labelsPlaceholder }: FilterBuilderProps): ReactNode {
  const first = fields[0]
  const patchCondition = (index: number, patch: Partial<FilterBuilderCondition>): void => {
    onChange({
      ...filter,
      conditions: filter.conditions.map((condition, current) => (current === index ? { ...condition, ...patch } : condition)),
    })
  }
  const addCondition = (): void => {
    if (first === undefined) return
    onChange({
      ...filter,
      conditions: [
        ...filter.conditions,
        { field: first.field, op: first.defaultOp ?? (first.kind === "select" ? "is" : "contains"), value: "" },
      ],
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
                const spec = fields.find((entry) => entry.field === condition.field) ?? first
                if (spec === undefined) return null
                const valueless = isValueless(condition.op)
                return (
                  <div className={css.filterRow} key={index}>
                    <SelectMenu
                      label={t("filterField")}
                      value={spec.field}
                      options={fields.map((entry) => ({ value: entry.field, label: entry.label }))}
                      onChange={(value) => {
                        const next = fields.find((entry) => entry.field === value) ?? spec
                        patchCondition(index, {
                          field: next.field,
                          op: next.defaultOp ?? (next.kind === "select" ? "is" : "contains"),
                          value: "",
                        })
                      }}
                      className={css.filterSelect}
                    />
                    <SelectMenu
                      label={t("filterOp")}
                      value={condition.op}
                      options={spec.ops.map((op) => ({ value: op, label: t(filterOpLabelKey(op)) }))}
                      onChange={(value) => {
                        const op = value as FilterOp
                        patchCondition(index, isValueless(op) ? { op, value: "" } : { op })
                      }}
                      className={css.filterSelect}
                    />
                    {valueless
                      ? <span className={css.valueSpacer} aria-hidden="true" />
                      : spec.kind === "select"
                        ? (
                          <SelectMenu
                            label={t("filterValue")}
                            value={condition.value ?? ""}
                            options={[{ value: "", label: t("chooseOption") }, ...(spec.options ?? [])]}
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
                            placeholder={spec.kind === "labels" ? labelsPlaceholder ?? t("field_labels") : t("filterValuePlaceholder")}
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
