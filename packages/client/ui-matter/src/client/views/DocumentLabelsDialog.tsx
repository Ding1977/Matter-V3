/**
 * Quick label editor for one document row: reuses the shared workspace label
 * picker and writes the replacement label set under the document revision.
 *
 * @module @matter/ui-matter/client/views/DocumentLabelsDialog
 */

import { useEffect, useRef, useState, type ReactNode } from "react"
import { createPortal } from "react-dom"
import type { DocumentDto, LabelDto, MatterIssueSource } from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import { LabelsPicker } from "../components/LabelsPicker.tsx"
import { CloseIcon } from "./icons.tsx"
import dialogCss from "./issue-links-dialog.module.css"
import formCss from "./form-dialog.module.css"
import css from "./delete-issue.module.css"

/** Props of the document labels dialog. */
export interface DocumentLabelsDialogProps {
  /** Document whose labels are edited. */
  readonly document: DocumentDto
  /** Source exposing updateDocument and the label catalog. */
  readonly source: MatterIssueSource
  /** Workspace custom label catalog including archived rows. */
  readonly customLabels: readonly LabelDto[]
  /** Replace the catalog after manager writes. */
  readonly onCustomLabelsChange: (labels: readonly LabelDto[]) => void
  /** Dictionary lookup. */
  readonly t: Translate
  /** Close without saving. */
  readonly onClose: () => void
  /** Called with the updated document after a successful save. */
  readonly onSaved: (document: DocumentDto) => void
}

/**
 * Render the document labels modal.
 * @param props - document, source, catalog, callbacks and dictionary.
 * @returns the portal element.
 */
export function DocumentLabelsDialog(props: DocumentLabelsDialogProps): ReactNode {
  const { document: doc, source, customLabels, onCustomLabelsChange, t, onClose, onSaved } = props
  const [selected, setSelected] = useState<readonly string[]>(doc.labels ?? [])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  const dialogRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    dialogRef.current?.focus({ preventScroll: true })
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape" || busy) return
      if (open) return
      event.stopPropagation()
      onClose()
    }
    document.addEventListener("keydown", onKeyDown)
    return () => { document.removeEventListener("keydown", onKeyDown) }
  }, [busy, onClose, open])

  const save = (): void => {
    if (busy) return
    const update = source.updateDocument
    if (update === undefined) {
      setError(t("docLabelsSave"))
      return
    }
    setBusy(true)
    setError(null)
    update.call(source, { documentId: doc.id, baseRev: doc.rev, patch: { labels: selected } }).then((updated) => {
      setBusy(false)
      onSaved(updated)
      onClose()
    }).catch((caught: unknown) => {
      setBusy(false)
      setError(caught instanceof Error ? caught.message : String(caught))
    })
  }

  return createPortal(
    <div className={dialogCss.root} data-matter-document-labels-dialog="">
      <div className={dialogCss.mask} aria-hidden="true" onClick={() => { if (!busy) onClose() }} />
      <div
        ref={dialogRef}
        className={dialogCss.dialog}
        role="dialog"
        aria-modal="true"
        aria-label={t("docLabelsTitle")}
        tabIndex={-1}
      >
        <div className={dialogCss.head}>
          <h2 className={dialogCss.title}>{t("docLabelsTitle")}</h2>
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
          <LabelsPicker
            source={source}
            value={selected}
            onChange={(next) => { setSelected(next) }}
            customLabels={customLabels}
            onCustomLabelsChange={onCustomLabelsChange}
            t={t}
            open={open}
            onOpenChange={setOpen}
            placeholder={t("docLabelsAdd")}
            triggerLabel={t("docLabelsAdd")}
            optionsDisabled={busy}
          />
          {error === null ? null : <p className={css.error} role="alert">{error}</p>}
          <div className={css.actions}>
            <button type="button" className={css.secondary} disabled={busy} onClick={onClose}>
              {t("cancel")}
            </button>
            <button type="button" className={formCss.primaryBtn} disabled={busy} onClick={save}>
              {busy ? t("saving") : t("docLabelsSave")}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  )
}
