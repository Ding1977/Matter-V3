/**
 * Full-page document detail top bar: composes the shared DetailTopBar with the
 * document breadcrumb root, document link helper and document favorites key.
 *
 * @module @matter/ui-matter/client/views/DocumentDetailTopBar
 */

import type { ReactNode } from "react"
import type { DocumentDto } from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import { DetailTopBar, type DetailTopBarExtraItem } from "./DetailTopBar.tsx"
import { issueLink } from "./issue-actions.ts"

/** LocalStorage key for favorited document ids, separate from issue and project favorites. */
export const DOCUMENT_FAVORITES_KEY = "matter.ui-matter.doc-favorites.v1"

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
  /** Extra More-menu actions (access settings, repository info). */
  readonly extraItems?: readonly DetailTopBarExtraItem[]
  /** Handle one extra More-menu action. */
  readonly onExtraSelect?: (id: string) => void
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
  const { document: doc, t, onBack, onRefresh, onDelete, extraItems, onExtraSelect } = props
  return (
    <DetailTopBar
      t={t}
      rootLabel={t("tab_docs")}
      itemId={doc.id}
      title={doc.title}
      onBack={onBack}
      onRefresh={onRefresh}
      linkValue={documentLink(doc.id)}
      favoritesKey={DOCUMENT_FAVORITES_KEY}
      deleteLabel={t("docDeleteAction")}
      {...(onDelete === undefined ? {} : { onDelete })}
      {...(extraItems === undefined ? {} : { extraItems })}
      {...(onExtraSelect === undefined ? {} : { onExtraSelect })}
    />
  )
}
