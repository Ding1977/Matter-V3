/**
 * Full-page document detail top bar: composes the shared DetailTopBar with the
 * document breadcrumb root and document link helper.
 *
 * @module @matter/ui-matter/client/views/DocumentDetailTopBar
 */

import type { ReactNode } from "react"
import type { DocumentDto } from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import { DetailTopBar } from "./DetailTopBar.tsx"
import { issueLink } from "./issue-actions.ts"

/** Props of the document detail top bar. */
export interface DocumentDetailTopBarProps {
  /** Currently selected document summary. */
  readonly document: DocumentDto
  /** Dictionary lookup. */
  readonly t: Translate
  /** Return to the hidden document list. */
  readonly onBack: () => void
  /** Re-read the detail from the source. */
  readonly onRefresh: () => void
  /** Ask the owner to confirm moving this document to Trash. */
  readonly onDelete?: () => void
}

/** Build the shareable document link with `?doc=<id>`. */
export function documentLink(documentId: string): string {
  return issueLink(documentId).replace("?issue=", "?doc=").replace("&issue=", "&doc=")
}

/**
 * Render the full-page document detail top bar.
 * @param props - document summary, dictionary and navigation callbacks.
 * @returns the top bar element.
 */
export function DocumentDetailTopBar(props: DocumentDetailTopBarProps): ReactNode {
  const { document: doc, t, onBack, onRefresh, onDelete } = props
  return (
    <DetailTopBar
      rootLabel={t("tab_docs")}
      recordId={doc.id}
      recordTitle={doc.title}
      untitledLabel={t("untitledIssue")}
      link={documentLink(doc.id)}
      t={t}
      onBack={onBack}
      onRefresh={onRefresh}
      {...(onDelete === undefined ? {} : { onDelete })}
      deleteLabel={t("docDeleteAction")}
    />
  )
}
