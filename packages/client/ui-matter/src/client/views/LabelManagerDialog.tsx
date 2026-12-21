/**
 * Workspace custom label manager: create labels with a system palette color,
 * recolor active labels and archive labels. Archived labels leave the picker
 * while labels already stored on work items remain untouched.
 *
 * @module @matter/ui-matter/client/views/LabelManagerDialog
 */

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react"
import { createPortal } from "react-dom"
import type { LabelColor } from "@matter/vocab"
import type { LabelDto, MatterIssueSource } from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import { activeCustomLabels, labelColorHex, labelColorKey } from "../domain/labels.ts"
import { ColorPicker } from "../components/ColorPicker.tsx"
import { CloseIcon } from "./icons.tsx"
import dialogCss from "./issue-links-dialog.module.css"
import css from "./label-manager.module.css"

/** Props of the custom-label manager dialog. */
export interface LabelManagerDialogProps {
  /** Source exposing custom label writes. */
  readonly source: MatterIssueSource
  /** Current custom label catalog (including archived rows). */
  readonly labels: readonly LabelDto[]
  /** Dictionary lookup. */
  readonly t: Translate
  /** Replace the catalog after a write. */
  readonly onChange: (labels: readonly LabelDto[]) => void
  /** Close the dialog. */
  readonly onClose: () => void
}

/**
 * Render the custom label manager modal.
 * @param props - source, labels, dictionary and callbacks.
 * @returns the modal element.
 */
export function LabelManagerDialog(props: LabelManagerDialogProps): ReactNode {
  const { source, labels, t, onChange, onClose } = props
  const dialogRef = useRef<HTMLDivElement>(null)
  const [name, setName] = useState("")
  const [color, setColor] = useState<LabelColor>("blue")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const active = activeCustomLabels(labels)
  const canWrite = source.createLabel !== undefined && source.updateLabel !== undefined && source.deleteLabel !== undefined

  useEffect(() => {
    dialogRef.current?.focus({ preventScroll: true })
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return
      if (document.querySelector('[role="dialog"]:not([aria-modal="true"])') !== null) return
      event.stopPropagation()
      onClose()
    }
    document.addEventListener("keydown", onKeyDown)
    return () => { document.removeEventListener("keydown", onKeyDown) }
  }, [onClose])

  const reportError = (caught: unknown): void => {
    setError(caught instanceof Error ? caught.message : String(caught))
  }

  const create = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    const createLabel = source.createLabel
    const trimmed = name.trim()
    if (busy || createLabel === undefined || trimmed === "") return
    setBusy(true)
    setError(null)
    createLabel.call(source, { name: trimmed, color }).then((created) => {
      setBusy(false)
      setName("")
      onChange([...labels, created])
    }).catch((caught: unknown) => {
      setBusy(false)
      reportError(caught)
    })
  }

  const recolor = (label: LabelDto, next: LabelColor): void => {
    const update = source.updateLabel
    if (busy || update === undefined) return
    setBusy(true)
    setError(null)
    update.call(source, { labelId: label.id, color: next }).then((updated) => {
      setBusy(false)
      onChange(labels.map(entry => entry.id === updated.id ? updated : entry))
    }).catch((caught: unknown) => {
      setBusy(false)
      reportError(caught)
    })
  }

  const remove = (label: LabelDto): void => {
    const removeLabel = source.deleteLabel
    if (busy || removeLabel === undefined) return
    setBusy(true)
    setError(null)
    removeLabel.call(source, { labelId: label.id }).then((archived) => {
      setBusy(false)
      onChange(labels.map(entry => entry.id === archived.id ? archived : entry))
    }).catch((caught: unknown) => {
      setBusy(false)
      reportError(caught)
    })
  }

  return createPortal(
    <div className={dialogCss.root} data-matter-label-manager="">
      <div className={dialogCss.mask} aria-hidden="true" onClick={onClose} />
      <div
        ref={dialogRef}
        className={dialogCss.dialog}
        role="dialog"
        aria-modal="true"
        aria-label={t("labelManagerTitle")}
        tabIndex={-1}
      >
        <div className={dialogCss.head}>
          <h2 className={dialogCss.title}>{t("labelManagerTitle")}</h2>
          <button type="button" className={dialogCss.close} aria-label={t("close")} title={t("close")} onClick={onClose}>
            <CloseIcon />
          </button>
        </div>
        <div className={dialogCss.body}>
          {canWrite
            ? (
              <form className={css.createForm} onSubmit={create}>
                <input
                  className={css.nameInput}
                  value={name}
                  placeholder={t("labelCreatePlaceholder")}
                  aria-label={t("labelCreatePlaceholder")}
                  disabled={busy}
                  maxLength={40}
                  onChange={(event) => { setName(event.currentTarget.value) }}
                />
                <ColorPicker label={t("labelColorLabel")} value={color} t={t} disabled={busy} onChange={setColor} />
                <button type="submit" className={css.createButton} disabled={busy || name.trim() === ""}>
                  {t("labelCreate")}
                </button>
              </form>
            )
            : null}
          {error === null ? null : <p className={css.error} role="alert">{error}</p>}
          <p className={css.hint}>{t("labelDeleteHint")}</p>
          {active.length === 0
            ? <p className={css.empty}>{t("labelEmptyCustom")}</p>
            : (
              <ul className={css.list}>
                {active.map(label => (
                  <li key={label.id} className={css.row} data-label-id={label.id}>
                    <span className={css.name}>
                      <span className={css.dot} style={{ background: labelColorHex(label.color) }} aria-hidden="true" />
                      <span className={css.nameText}>{label.name}</span>
                    </span>
                    {canWrite
                      ? (
                        <>
                          <ColorPicker
                            label={`${t("labelColorLabel")} ${label.name}`}
                            value={labelColorKey(label.color)}
                            t={t}
                            disabled={busy}
                            onChange={(next) => { recolor(label, next) }}
                          />
                          <button
                            type="button"
                            className={css.deleteButton}
                            aria-label={`${t("labelDelete")} ${label.name}`}
                            title={t("labelDelete")}
                            disabled={busy}
                            onClick={() => { remove(label) }}
                          >
                            {t("labelDelete")}
                          </button>
                        </>
                      )
                      : null}
                  </li>
                ))}
              </ul>
            )}
        </div>
      </div>
    </div>,
    document.body,
  )
}
