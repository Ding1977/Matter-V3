/**
 * Confirm moving one project to Trash. Deleting is soft (`trashProject`);
 * work items and documents are never removed with it. Errors keep the dialog
 * open with a message.
 *
 * @module @matter/ui-matter/client/views/DeleteProjectDialog
 */

import { useEffect, useRef, useState, type ReactNode } from "react"
import { createPortal } from "react-dom"
import type { ProjectDto } from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import { CloseIcon } from "./icons.tsx"
import dialogCss from "./issue-links-dialog.module.css"
import css from "./delete-issue.module.css"

/** Props of the project delete confirmation dialog. */
export interface DeleteProjectDialogProps {
  readonly project: ProjectDto
  readonly t: Translate
  readonly onClose: () => void
  readonly onConfirm: () => Promise<void>
}

/**
 * Render the delete confirmation modal.
 * @param props - project, dictionary, close and confirm callbacks.
 * @returns the modal element.
 */
export function DeleteProjectDialog(props: DeleteProjectDialogProps): ReactNode {
  const { project, t, onClose, onConfirm } = props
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

  const title = project.title.trim() === "" ? project.key : project.title
  return createPortal(
    <div className={dialogCss.root} data-matter-delete-project-dialog="">
      <div className={dialogCss.mask} aria-hidden="true" onClick={() => { if (!busy) onClose() }} />
      <div
        ref={dialogRef}
        className={dialogCss.dialog}
        role="dialog"
        aria-modal="true"
        aria-label={t("deleteProjectTitle")}
        tabIndex={-1}
      >
        <div className={dialogCss.head}>
          <h2 className={dialogCss.title}>{t("deleteProjectTitle")}</h2>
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
          <p className={css.message}>{t("deleteProjectConfirm", { title })}</p>
          <p className={css.hint}>{t("deleteProjectHint")}</p>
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
