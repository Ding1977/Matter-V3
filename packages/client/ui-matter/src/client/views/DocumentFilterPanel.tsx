/**
 * Document filter panel: adapts the shared condition builder with the document
 * field specs (user labels, source, tier, lifecycle, title) and workspace
 * label/tier catalogs.
 *
 * @module @matter/ui-matter/client/views/DocumentFilterPanel
 */

import type { ReactNode } from "react"
import type { LabelDto } from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import {
  DOCUMENT_FILTER_FIELDS,
  defaultDocumentFilterOp,
  documentFilterFieldKind,
  documentFilterFieldLabelKey,
  documentFilterOpsFor,
  type DocumentFilter,
  type DocumentFilterField,
} from "../doc-views.ts"
import { DOCUMENT_LIFECYCLE_META, DOCUMENT_TIER_META, documentTierMeta } from "../domain/document-labels.ts"
import { FilterBuilder, type FilterFieldSpec } from "./FilterBuilder.tsx"

/** Props of the document filter panel. */
export interface DocumentFilterPanelProps {
  /** Current document filter. */
  readonly filter: DocumentFilter
  /** Replace the filter. */
  readonly onChange: (next: DocumentFilter) => void
  /** Workspace custom label catalog, including archived rows. */
  readonly customLabels: readonly LabelDto[]
  /** Distinct tiers present in the loaded documents. */
  readonly tiers: readonly string[]
  /** Dictionary lookup. */
  readonly t: Translate
}

/** Build document field specs from catalogs and translator. */
function documentSpecs(
  customLabels: readonly LabelDto[],
  tiers: readonly string[],
  t: Translate,
): readonly FilterFieldSpec[] {
  const tierValues = [...new Set([...Object.keys(DOCUMENT_TIER_META), ...tiers])].sort((left, right) =>
    (documentTierMeta(left)?.label ?? left).localeCompare(documentTierMeta(right)?.label ?? right, "zh"))
  return DOCUMENT_FILTER_FIELDS.map((field: DocumentFilterField) => ({
    field,
    label: t(documentFilterFieldLabelKey(field)),
    kind: documentFilterFieldKind(field),
    ops: documentFilterOpsFor(field),
    defaultOp: defaultDocumentFilterOp(field),
    options: field === "source"
      ? ["matter", "repo"].map((value) => ({ value, label: t(`docSource_${value}`) }))
      : field === "tier"
        ? tierValues.map((value) => ({ value, label: documentTierMeta(value)?.label ?? value }))
        : field === "lifecycle"
          ? Object.keys(DOCUMENT_LIFECYCLE_META).map((value) => ({ value, label: t(`docLifecycle_${value}`) }))
          : field === "labels"
            ? customLabels.filter((label) => label.archived !== true).map((label) => ({ value: label.name, label: label.name }))
            : undefined,
  }))
}

/**
 * Render the document filter panel content.
 * @param props - filter, catalogs, change callback and dictionary.
 * @returns the panel content.
 */
export function DocumentFilterPanel({ filter, onChange, customLabels, tiers, t }: DocumentFilterPanelProps): ReactNode {
  return (
    <FilterBuilder
      filter={filter}
      fields={documentSpecs(customLabels, tiers, t)}
      onChange={(next) => { onChange(next as DocumentFilter) }}
      t={t}
    />
  )
}
