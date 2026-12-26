/**
 * Document status row control: a four-state capsule menu for Matter documents
 * and a read-only capsule for repository documents whose status is derived
 * from their folder during sync.
 *
 * @module @matter/ui-matter/client/detail/DocumentStatusField
 */

import type { ReactNode } from "react"
import { DOCUMENT_STATUSES } from "@matter/vocab"
import type { Translate } from "../locale.ts"
import { Capsule } from "../components/Capsule.tsx"
import { labelColorHex } from "../domain/labels.ts"
import { documentStatusLabel, documentStatusMeta } from "../domain/document-labels.ts"
import { ChoiceField } from "./IssuePropertiesBlock.tsx"

/** Props of the document status field. */
export interface DocumentStatusFieldProps {
  /** Current status value. */
  readonly status: string | undefined
  /** Whether the caller can change the status (Matter documents with write port). */
  readonly editable: boolean
  /** Dictionary lookup. */
  readonly t: Translate
  /** Save a new status under the document revision. */
  readonly onSave: (status: string) => Promise<void>
  /** Reload the document after a conflict. */
  readonly onReload: () => Promise<void>
}

/**
 * Render the document status capsule and optional picker.
 * @param props - status, editability, dictionary and save/reload callbacks.
 * @returns the status element.
 */
export function DocumentStatusField(props: DocumentStatusFieldProps): ReactNode {
  const { status, editable, t, onSave, onReload } = props
  const current = status ?? "proposed"
  const meta = documentStatusMeta(current)
  const trigger = (
    <Capsule
      label={documentStatusLabel(current, t)}
      dotColor={labelColorHex(meta?.color ?? "gray")}
      title={editable ? documentStatusLabel(current, t) : t("docStatusRepoReadonly")}
    />
  )
  if (!editable) {
    return <span data-doc-status-readonly={current} title={t("docStatusRepoReadonly")}>{trigger}</span>
  }
  return (
    <span data-doc-status={current}>
      <ChoiceField
        label={t("docStatusLabel")}
        trigger={trigger}
        current={current}
        options={DOCUMENT_STATUSES.map((value) => ({ value, label: documentStatusLabel(value, t) }))}
        t={t}
        onReload={onReload}
        onSave={onSave}
      />
    </span>
  )
}
