/**
 * Work-item filter panel: adapts the shared condition builder with the issue
 * field specs (status, priority, type, labels, title).
 *
 * @module @matter/ui-matter/client/views/FilterPanel
 */

import type { ReactNode } from "react"
import { ISSUE_PRIORITIES, ISSUE_STATUSES, ISSUE_TYPES } from "@matter/vocab"
import type { ProjectMilestoneDto } from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import { priorityLabelKey, statusLabelKey, typeLabelKey } from "../domain/index.ts"
import {
  FILTER_FIELDS,
  fieldLabelKey,
  filterFieldKind,
  filterOpsFor,
  defaultFilterOp,
  type FilterField,
  type IssueFilter,
} from "../views.ts"
import { FilterBuilder, type FilterFieldSpec } from "./FilterBuilder.tsx"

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

/** Selectable values for a select-type issue filter field. */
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

/** Build the issue field specs passed to the shared builder. */
function issueSpecs(t: Translate, milestones: readonly ProjectMilestoneDto[]): readonly FilterFieldSpec[] {
  return FILTER_FIELDS.map((field) => ({
    field,
    label: t(fieldLabelKey(field)),
    kind: filterFieldKind(field),
    ops: filterOpsFor(field),
    defaultOp: defaultFilterOp(field),
    options: optionsFor(field, t, milestones),
  }))
}

/**
 * Render the work-item filter panel content.
 * @param props - filter value, change callback and dictionary.
 * @returns the panel content.
 */
export function FilterPanel({ filter, onChange, t, milestones = [] }: FilterPanelProps): ReactNode {
  return (
    <FilterBuilder
      filter={filter}
      fields={issueSpecs(t, milestones)}
      onChange={(next) => { onChange(next as IssueFilter) }}
      t={t}
    />
  )
}
