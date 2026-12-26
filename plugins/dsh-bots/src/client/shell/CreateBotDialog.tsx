/**
 * Minimal Bots creation dialog launched from the Bots section's plus button.
 * It calls the existing `dshBots/createBot` Remote (through the injected
 * callback) with a generated idempotency request id; Bot settings remain S7b.
 */
import { useCallback, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { IconClose } from '../primitives/icons.tsx'
import { useModalLayer } from '../primitives/modal-layer.ts'
import type { Translate } from '../model.ts'
import type { CreateBotResult } from './types.ts'

export interface CreateBotDialogProps {
  readonly t: Translate
  readonly onSubmit: (name: string, folder?: string) => Promise<CreateBotResult>
  readonly onClose: () => void
  readonly onCreated: (name: string) => void
}

const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/
const FOLDER_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

/** Render the inline Bot creation dialog as a modal layer inside the slot tree. */
export function CreateBotDialog({ t, onSubmit, onClose, onCreated }: CreateBotDialogProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const folderRef = useRef<HTMLInputElement | null>(null)
  const [name, setName] = useState('')
  const [folder, setFolder] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const submittingRef = useRef(false)
  submittingRef.current = submitting

  const close = useCallback(() => {
    if (!submittingRef.current) onClose()
  }, [onClose])
  useModalLayer(dialogRef, true, close)

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (submittingRef.current) return
    const trimmed = name.trim()
    if (trimmed === '') {
      setError(t('bots.create.nameRequired'))
      inputRef.current?.focus()
      return
    }
    if (Array.from(trimmed).length > 64) {
      setError(t('bots.create.nameTooLong'))
      inputRef.current?.focus()
      return
    }
    if (CONTROL_CHARS.test(trimmed)) {
      setError(t('bots.create.nameControl'))
      inputRef.current?.focus()
      return
    }
    const trimmedFolder = folder.trim()
    if (trimmedFolder !== '' && !FOLDER_PATTERN.test(trimmedFolder)) {
      setError(t('bots.create.folderInvalid'))
      folderRef.current?.focus()
      return
    }
    setError(null)
    setSubmitting(true)
    try {
      const result = await onSubmit(trimmed, trimmedFolder === '' ? undefined : trimmedFolder)
      if (result.ok) {
        setSubmitting(false)
        onCreated(trimmed)
        return
      }
      setError(result.code === 'remote-unavailable'
        ? t('bots.create.unavailable')
        : result.code === 'bots/invalid'
          ? t('bots.create.invalid')
          : t('bots.create.failed', { code: result.code }))
    } catch (failure: unknown) {
      const code = failure instanceof Error && failure.message !== '' ? failure.message : 'internal'
      setError(t('bots.create.failed', { code }))
    }
    setSubmitting(false)
    inputRef.current?.focus()
  }

  const title = t('bots.create.title')
  return (
    <div className="dsh-bots-dialog-layer" role="presentation">
      <div className="dsh-bots-dialog-mask" aria-hidden="true" onClick={close} />
      <div
        ref={dialogRef}
        className="dsh-bots-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="dsh-bots-create-title"
        tabIndex={-1}
      >
        <form className="dsh-bots-create-form" onSubmit={(event) => { void submit(event) }}>
          <div className="dsh-bots-dialog-head">
            <h2 id="dsh-bots-create-title" className="dsh-bots-dialog-title">{title}</h2>
            <button type="button" className="dsh-bots-icon-btn" aria-label={t('bots.create.cancel')} onClick={close}>
              <IconClose size={14} />
            </button>
          </div>
          <label className="dsh-bots-field-label" htmlFor="dsh-bots-create-name">
            {t('bots.create.name')}
          </label>
          <input
            ref={inputRef}
            id="dsh-bots-create-name"
            data-modal-autofocus
            className="dsh-bots-input"
            type="text"
            value={name}
            placeholder={t('bots.create.placeholder')}
            disabled={submitting}
            autoComplete="off"
            onChange={(event) => { setName(event.target.value); if (error !== null) setError(null) }}
          />
          <label className="dsh-bots-field-label" htmlFor="dsh-bots-create-folder">
            {t('bots.create.folder')}
          </label>
          <input
            ref={folderRef}
            id="dsh-bots-create-folder"
            data-dsh-bots-create-folder=""
            className="dsh-bots-input"
            type="text"
            value={folder}
            placeholder={t('bots.create.folderPlaceholder')}
            disabled={submitting}
            autoComplete="off"
            onChange={(event) => { setFolder(event.target.value); if (error !== null) setError(null) }}
          />
          {error !== null && <p className="dsh-bots-dialog-error" role="alert">{error}</p>}
          <div className="dsh-bots-dialog-actions">
            <button type="button" className="dsh-bots-button" onClick={close} disabled={submitting}>
              {t('bots.create.cancel')}
            </button>
            <button type="submit" className="dsh-bots-button dsh-bots-button-primary" disabled={submitting}>
              {submitting ? t('bots.create.creating') : t('bots.create.confirm')}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
