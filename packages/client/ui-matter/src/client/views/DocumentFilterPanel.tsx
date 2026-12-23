/**
 * Document filter panel: adapts the shared condition builder with the unified
 * document fields (tags = user labels + repository system tags, status, title).
 *
 * @module @matter/ui-matter/client/views/DocumentFilterPanel
 */

import type { ReactNode } from "react"
import { DOCUMENT_STATUSES } from "@matter/vocab"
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
import { documentStatusLabel } from "../domain/document-labels.ts"
import { FilterBuilder, type FilterFieldSpec } from "./FilterBuilder.tsx"

/** Props of the document filter panel. */
export interface DocumentFilterPanelProps {
  /** Current document filter. */
  readonly filter: DocumentFilter
  /** Replace the filter. */
  readonly onChange: (next: DocumentFilter) => void
  /** Workspace custom label catalog, including archived rows. */
  readonly customLabels: readonly LabelDto[]
  /** Dictionary lookup. */
  readonly t: Translate
}

/** Build document field specs from catalogs and translator. */
function documentSpecs(customLabels: readonly LabelDto[], t: Translate): readonly FilterFieldSpec[] {
  return DOCUMENT_FILTER_FIELDS.map((field: DocumentFilterField) => ({
    field,
    label: t(documentFilterFieldLabelKey(field)),
    kind: documentFilterFieldKind(field),
    ops: documentFilterOpsFor(field),
    defaultOp: defaultDocumentFilterOp(field),
    options: field === "status"
      ? DOCUMENT_STATUSES.map(value => ({ value, label: documentStatusLabel(value, t) }))
      : field === "tags"
        ? [
          ...customLabels.filter((label) => label.archived !== true).map((label) => ({ value: label.name, label: label.name })),
          { value: "repo", label: t("docSystemTagFromRepo") },
        ]
        : undefined,
  }))
}

/**
 * Render the document filter panel content.
 * @param props - filter, catalogs, change callback and dictionary.
 * @returns the panel content.
 */
export function DocumentFilterPanel({ filter, onChange, customLabels, t }: DocumentFilterPanelProps): ReactNode {
  return (
    <FilterBuilder
      filter={filter}
      fields={documentSpecs(customLabels, t)}
      onChange={(next) => { onChange(next as DocumentFilter) }}
      t={t}
    />
  )
}
