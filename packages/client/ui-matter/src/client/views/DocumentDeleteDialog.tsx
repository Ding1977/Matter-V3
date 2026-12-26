/**
 * Confirm soft-deleting one document. Mirrors the issue delete confirmation.
 *
 * @module @matter/ui-matter/client/views/DocumentDeleteDialog
 */

import { useEffect, useRef, useState, type ReactNode } from "react"
import { createPortal } from "react-dom"
import type { DocumentDto } from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import { CloseIcon } from "./icons.tsx"
import dialogCss from "./issue-links-dialog.module.css"
import css from "./delete-issue.module.css"

/** Props of the document delete dialog. */
export interface DocumentDeleteDialogProps {
  /** Document being soft-deleted. */
  readonly document: DocumentDto
  /** Dictionary lookup. */
  readonly t: Translate
  /** Close without deleting. */
  readonly onClose: () => void
  /** Delete the document; rejects keep the dialog open with the error. */
  readonly onConfirm: () => Promise<void>
}

/**
 * Render the document delete confirmation modal.
 * @param props - document, dictionary, close and confirm callbacks.
 * @returns the portal element.
 */
export function DocumentDeleteDialog(props: DocumentDeleteDialogProps): ReactNode {
  const { document: doc, t, onClose, onConfirm } = props
  const dialogRef = useRef<HTMLDivElement>(null)
  const busyRef = useRef(false)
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
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setError(null)
    onConfirm().then(() => {
      busyRef.current = false
      setBusy(false)
      onClose()
    }).catch((caught: unknown) => {
      busyRef.current = false
      setBusy(false)
      setError(caught instanceof Error ? caught.message : String(caught))
    })
  }

  return createPortal(
    <div className={dialogCss.root} data-matter-document-delete-dialog="">
      <div className={dialogCss.mask} aria-hidden="true" onClick={() => { if (!busy) onClose() }} />
      <div
        ref={dialogRef}
        className={dialogCss.dialog}
        role="dialog"
        aria-modal="true"
        aria-label={t("docDeleteConfirmTitle")}
        tabIndex={-1}
      >
        <div className={dialogCss.head}>
          <h2 className={dialogCss.title}>{t("docDeleteConfirmTitle")}</h2>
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
          <p className={css.message}>{doc.id} · {doc.title}</p>
          <p className={css.hint}>{t("docDeleteConfirmBody")}</p>
          {error === null ? null : <p className={css.error} role="alert">{t("deleteIssueFailed")}: {error}</p>}
          <div className={css.actions}>
            <button type="button" className={css.secondary} disabled={busy} onClick={onClose}>
              {t("cancel")}
            </button>
            <button type="button" className={css.danger} disabled={busy} onClick={confirm}>
              {busy ? t("saving") : t("docDeleteAction")}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  )
}
