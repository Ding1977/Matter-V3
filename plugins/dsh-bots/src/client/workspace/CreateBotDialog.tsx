/**
 * Minimal Bots creation dialog launched from the Bots list's plus button (R6).
 * Uses the official DSH `Modal` primitive (focus trap, Escape, focus return)
 * and calls the `dshBots/createBot` Remote through the injected callback.
 */
import { useCallback, useId, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { Translate } from '../model.ts'
import type { CreateBotResult } from '../client-types.ts'
import css from './BotsWorkspace.module.css'

export interface CreateBotDialogProps {
  readonly t: Translate
  readonly onSubmit: (name: string, folder?: string) => Promise<CreateBotResult>
  readonly onClose: () => void
  readonly onCreated: (name: string, result: Extract<CreateBotResult, { readonly ok: true }>) => void
}

const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/
const FOLDER_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

/** Render the Bot creation dialog built on the official `Modal` primitive. */
export function CreateBotDialog({ t, onSubmit, onClose, onCreated }: CreateBotDialogProps) {
  const formId = useId().replace(/[^a-zA-Z0-9_-]/g, '')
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
        onCreated(trimmed, result)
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
    <Modal
      open
      onClose={close}
      title={title}
      closeLabel={t('bots.create.cancel')}
      className={css.detailDialog}
      footer={(
        <>
          <button type="button" className={css.button} onClick={close} disabled={submitting}>
            {t('bots.create.cancel')}
          </button>
          <button type="submit" form={formId} className={`${css.button} ${css.buttonPrimary}`} disabled={submitting} data-dsh-bots-create-confirm="">
            {submitting ? t('bots.create.creating') : t('bots.create.confirm')}
          </button>
        </>
      )}
    >
      <form id={formId} className={css.settingsForm} onSubmit={(event) => { void submit(event) }} noValidate>
        <label className={css.fieldLabel} htmlFor="dsh-bots-create-name">
          {t('bots.create.name')}
        </label>
        <input
          ref={inputRef}
          id="dsh-bots-create-name"
          data-modal-autofocus
          className={css.input}
          type="text"
          value={name}
          placeholder={t('bots.create.placeholder')}
          disabled={submitting}
          autoComplete="off"
          onChange={(event) => { setName(event.target.value); if (error !== null) setError(null) }}
        />
        <label className={css.fieldLabel} htmlFor="dsh-bots-create-folder">
          {t('bots.create.folder')}
        </label>
        <input
          ref={folderRef}
          id="dsh-bots-create-folder"
          data-dsh-bots-create-folder=""
          className={css.input}
          type="text"
          value={folder}
          placeholder={t('bots.create.folderPlaceholder')}
          disabled={submitting}
          autoComplete="off"
          onChange={(event) => { setFolder(event.target.value); if (error !== null) setError(null) }}
        />
        {error !== null && <p className={css.dialogError} role="alert" data-dsh-bots-create-error="">{error}</p>}
      </form>
    </Modal>
  )
}
