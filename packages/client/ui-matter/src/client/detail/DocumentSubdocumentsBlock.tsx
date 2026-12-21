/**
 * Document subdocuments block: direct children linked from this document.
 * Parent/child is a nested link/reference relationship, so the block lists
 * direct children only and never draws a tree.
 *
 * @module @matter/ui-matter/client/detail/DocumentSubdocumentsBlock
 */

import type { ReactNode } from "react"
import type { DocumentDto } from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import { childDocuments } from "../doc-views.ts"
import { DocIcon, PlusIcon } from "../views/icons.tsx"
import css from "./document-detail.module.css"

/** Props of the subdocuments block. */
export interface DocumentSubdocumentsBlockProps {
  /** Current document. */
  readonly document: DocumentDto
  /** Workspace document list. */
  readonly documents: readonly DocumentDto[]
  /** Dictionary lookup. */
  readonly t: Translate
  /** Open a child document. */
  readonly onOpenDocument?: (document: DocumentDto) => void
  /** Start creating a child document under the current document. */
  readonly onAddSubdocument?: (document: DocumentDto) => void
}

/**
 * Render direct subdocument links.
 * @param props - document, workspace documents, dictionary and callbacks.
 * @returns the subdocuments list.
 */
export function DocumentSubdocumentsBlock(props: DocumentSubdocumentsBlockProps): ReactNode {
  const { document: doc, documents, t, onOpenDocument, onAddSubdocument } = props
  const children = childDocuments(documents, doc.id)
  return (
    <div className={css.subdocs} data-doc-subdocs-block="">
      {children.length === 0
        ? <p className={css.subdocsEmpty}>{t("docSubdocsEmpty")}</p>
        : (
          <ul className={css.subdocList}>
            {children.map((child) => (
              <li key={child.id}>
                <button
                  type="button"
                  className={css.subdocLink}
                  data-doc-subdoc={child.id}
                  disabled={onOpenDocument === undefined}
                  onClick={() => { onOpenDocument?.(child) }}
                >
                  <DocIcon />
                  <span className={css.subdocTitle}>{child.title}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      {onAddSubdocument === undefined
        ? null
        : (
          <button type="button" className={css.addSubdoc} data-matter-action="create-subdocument" onClick={() => { onAddSubdocument(doc) }}>
            <PlusIcon />
            <span>{t("docSubdocsAdd")}</span>
          </button>
        )}
    </div>
  )
}
