/**
 * Confirm moving one work item to Trash. Deleting is soft (backend `trash`);
 * the dialog stays open with an error when the write fails.
 *
 * @module @matter/ui-matter/client/views/DeleteIssueDialog
 */

import { useEffect, useRef, useState, type ReactNode } from "react"
import { createPortal } from "react-dom"
import type { IssueDto } from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import { CloseIcon } from "./icons.tsx"
import dialogCss from "./issue-links-dialog.module.css"
import css from "./delete-issue.module.css"

/** Props of the delete confirmation dialog. */
export interface DeleteIssueDialogProps {
  /** Issue being moved to Trash. */
  readonly issue: IssueDto
  /** Dictionary lookup. */
  readonly t: Translate
  /** Close without deleting. */
  readonly onClose: () => void
  /** Move the issue to Trash; rejects leave the dialog open with the error. */
  readonly onConfirm: () => Promise<void>
}

/**
 * Render the delete confirmation modal.
 * @param props - issue, dictionary, close and confirm callbacks.
 * @returns the modal element.
 */
export function DeleteIssueDialog(props: DeleteIssueDialogProps): ReactNode {
  const { issue, t, onClose, onConfirm } = props
  const dialogRef = useRef<HTMLDivElement>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    dialogRef.current?.focus({ preventScroll: true })
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape" || busy) return
      event.stopPropagation()
      onClose()
    }
    document.addEventListener("keydown", onKeyDown)
    return () => { document.removeEventListener("keydown", onKeyDown) }
  }, [busy, onClose])

  const confirm = (): void => {
    if (busy) return
    setBusy(true)
    setError(null)
    onConfirm().then(() => {
      setBusy(false)
      onClose()
    }).catch((caught: unknown) => {
      setBusy(false)
      setError(caught instanceof Error ? caught.message : String(caught))
    })
  }

  const title = issue.title.trim() === "" ? t("untitledIssue") : issue.title
  return createPortal(
    <div className={dialogCss.root} data-matter-delete-dialog="">
      <div className={dialogCss.mask} aria-hidden="true" onClick={() => { if (!busy) onClose() }} />
      <div
        ref={dialogRef}
        className={dialogCss.dialog}
        role="dialog"
        aria-modal="true"
        aria-label={t("deleteIssueTitle")}
        tabIndex={-1}
      >
        <div className={dialogCss.head}>
          <h2 className={dialogCss.title}>{t("deleteIssueTitle")}</h2>
          <button
            type="button"
            className={dialogCss.close}
            aria-label={t("close")}
            title={t("close")}
            disabled={busy}
            onClick={onClose}
          >
            <CloseIcon />
          </button>
        </div>
        <div className={dialogCss.body}>
          <p className={css.message}>{t("deleteIssueConfirm", { id: issue.id, title })}</p>
          <p className={css.hint}>{t("deleteIssueHint")}</p>
          {error === null ? null : <p className={css.error} role="alert">{t("deleteIssueFailed")}: {error}</p>}
          <div className={css.actions}>
            <button type="button" className={css.secondary} disabled={busy} onClick={onClose}>
              {t("cancel")}
            </button>
            <button type="button" className={css.danger} disabled={busy} onClick={confirm}>
              {busy ? t("saving") : t("deleteIssueConfirmAction")}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  )
}
