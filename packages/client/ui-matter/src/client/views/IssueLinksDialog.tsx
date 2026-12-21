/**
 * Linked-documents modal opened from the issue body slash menu. Reuses the
 * IssueLinks block for the list, expandable document bodies, link and unlink
 * controls; the issue detail block itself is no longer rendered on the page.
 *
 * @module @matter/ui-matter/client/views/IssueLinksDialog
 */

import { useEffect, useRef, type ReactNode } from "react"
import { createPortal } from "react-dom"
import type { IssueDetailDto, MatterIssueSource } from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import { CloseIcon } from "./icons.tsx"
import { IssueLinks } from "./IssueLinks.tsx"
import css from "./issue-links-dialog.module.css"

/** Props of the linked-documents modal. */
export interface IssueLinksDialogProps {
  /** Links currently on the issue. */
  readonly links: IssueDetailDto["links"]
  /** Dictionary lookup. */
  readonly t: Translate
  /** Source used to read documents and write links. */
  readonly source: MatterIssueSource
  /** Owning issue id. */
  readonly issueId: string
  /** Receives the refreshed detail after link or unlink. */
  readonly onDetailUpdated?: (detail: IssueDetailDto) => void
  /** Close the modal. */
  readonly onClose: () => void
}

/**
 * Render the linked-documents modal in a body portal.
 * @param props - links, dictionary, source, issue id and callbacks.
 * @returns the modal element.
 */
export function IssueLinksDialog(props: IssueLinksDialogProps): ReactNode {
  const { links, t, source, issueId, onDetailUpdated, onClose } = props
  const dialogRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    dialogRef.current?.focus({ preventScroll: true })
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return
      event.stopPropagation()
      onClose()
    }
    document.addEventListener("keydown", onKeyDown)
    return () => { document.removeEventListener("keydown", onKeyDown) }
  }, [onClose])

  return createPortal(
    <div className={css.root} data-matter-links-dialog="">
      <div className={css.mask} aria-hidden="true" onClick={onClose} />
      <div
        ref={dialogRef}
        className={css.dialog}
        role="dialog"
        aria-modal="true"
        aria-label={t("linkDocumentAdd")}
        tabIndex={-1}
      >
        <div className={css.head}>
          <h2 className={css.title}>{t("linkDocumentAdd")}</h2>
          <button
            type="button"
            className={css.close}
            aria-label={t("close")}
            title={t("close")}
            onClick={onClose}
          >
            <CloseIcon />
          </button>
        </div>
        <div className={css.body}>
          <IssueLinks
            links={links}
            t={t}
            source={source}
            issueId={issueId}
            {...(onDetailUpdated === undefined ? {} : { onDetailUpdated })}
          />
        </div>
      </div>
    </div>,
    document.body,
  )
}
