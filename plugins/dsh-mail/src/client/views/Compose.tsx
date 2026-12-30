/**
 * Compose window for a new message, a reply, or a forward.
 *
 * It floats over the mailbox instead of replacing the three columns, so the
 * mailbox stays visible while writing. It is a non-modal dialog (`aria-modal="false"`):
 * the mailbox remains usable behind it, while focus, Tab cycling and Escape are
 * owned by the compose layer through `useModalLayer` so keyboard users cannot
 * lose focus into the background.
 *
 * Body content is a Matter block tree edited with the built-in lightweight block
 * editor; edits save to the local draft on a short debounce. Sending always goes
 * through the confirmation request, never straight to the queue.
 */
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import { Paperclip, Sparkles, Trash2, X } from 'lucide-react'
import { BlockEditor } from './BlockEditor.tsx'
import { useModalLayer } from './overlay/useModalLayer.ts'
import { isEditableHostBlocks } from '../domain/editor-blocks.ts'
import { renderEmailHtml } from '../../vendor/blocks/render-html.ts'
import type { Block } from '../../vendor/blocks/index.ts'
import type { MailApi } from '../contract/api.ts'
import type { AiActionResponse, AiReviewResult } from '../contract/ai.ts'
import type { MailLocale } from '../domain/locale.ts'
import { useMailTranslator } from '../domain/i18n.tsx'
import { plainTextToBlocks } from '../../domain/plain-blocks.ts'
import { DraftSaver, flushDraft, type DraftFields as Fields } from '../domain/draft-save.ts'
import { bytes, errorText, fieldErrorDetail, fileToBase64, splitAddressList } from '../domain/format.ts'
import { addressProblem, firstAddressProblem, hasValidRecipient, recipientTokens } from '../domain/recipients.ts'
import { Button, IconButton, Input } from './ui.tsx'
import styles from './Compose.module.css'

/** What the window should be pre-filled with. */
export interface ComposeSeed {
  readonly kind: 'new' | 'reply' | 'reply_all' | 'forward'
  readonly accountId: string
  readonly sourceMessageId?: string
  readonly to?: string
  readonly cc?: string
  readonly subject?: string
  readonly body?: string
  /** Stored draft already exists (for example a reply opened from drafts); quote blocks stay read-only. */
  readonly draftId?: string
  readonly revision?: number
  readonly blocks?: readonly Block[]
  readonly attachments?: readonly ComposeAttachment[]
}

/** Attachment row shown in the compose window. */
export interface ComposeAttachment {
  readonly id: string
  readonly filename: string
  readonly contentType?: string
  readonly size?: number
}

/** Minimal account shape needed to show the read-only From line. */
export interface ComposeAccount {
  readonly id: string
  readonly email: string
  readonly displayName?: string
}

export interface ComposeProps {
  readonly api: MailApi
  readonly seed: ComposeSeed
  readonly locale?: MailLocale
  readonly accounts?: readonly ComposeAccount[]
  readonly onClose: () => void
  readonly onBusy?: (busy: boolean) => void
  readonly onSentRequest?: (requestId: string) => void
}

type Status = 'idle' | 'saving' | 'saved' | 'error'
type RecipientName = 'to' | 'cc' | 'bcc'
type FieldName = RecipientName | 'subject'
type FieldErrors = Partial<Record<FieldName, string>>
interface RecipientValue {
  readonly chips: readonly string[]
  readonly input: string
}

/** Seed blocks for a new/reply/forward window; an empty body still gets one editable paragraph row. */
function initialBlocks(seed: ComposeSeed): Block[] {
  if (seed.blocks !== undefined && seed.blocks.length > 0) {
    return [...seed.blocks, { id: 'draft-new-1', rev: 1, type: 'paragraph', inline: [] }]
  }
  const parsed = plainTextToBlocks(seed.body ?? '', { idPrefix: 'draft' })
  if (parsed.length > 0) return parsed
  return [{ id: 'draft-1', rev: 1, type: 'paragraph', inline: [] }]
}

/**
 * Render the compose window.
 * @param props - api, pre-filled seed, accounts and close callback.
 * @returns the floating editor.
 */
export function Compose({ api, seed, accounts, onClose, onBusy, onSentRequest }: ComposeProps): ReactNode {
  const tr = useMailTranslator()
  const trRef = useRef(tr)
  trRef.current = tr
  const dialogRef = useRef<HTMLElement | null>(null)
  const [recipients, setRecipients] = useState<Record<RecipientName, RecipientValue>>(() => ({
    to: { chips: splitAddressList(seed.to ?? ''), input: '' },
    cc: { chips: splitAddressList(seed.cc ?? ''), input: '' },
    bcc: { chips: [], input: '' },
  }))
  const recipientsRef = useRef(recipients)
  recipientsRef.current = recipients
  const [showCc, setShowCc] = useState((seed.cc ?? '') !== '')
  const [showBcc, setShowBcc] = useState(false)
  const [subject, setSubject] = useState(seed.subject ?? '')
  const subjectRef = useRef(subject)
  subjectRef.current = subject
  const [subjectTouched, setSubjectTouched] = useState(false)
  const [recipientTouched, setRecipientTouched] = useState<Record<RecipientName, boolean>>({ to: false, cc: false, bcc: false })
  const [submitAttempted, setSubmitAttempted] = useState(false)
  const [serverFieldErrors, setServerFieldErrors] = useState<FieldErrors>({})
  const [blocks, setBlocks] = useState<Block[]>(() => initialBlocks(seed))
  const blocksRef = useRef(blocks)
  blocksRef.current = blocks
  const [touched, setTouched] = useState(false)
  const touchedRef = useRef(touched)
  touchedRef.current = touched
  const [status, setStatus] = useState<Status>('idle')
  const [error, setError] = useState('')
  const [sending, setSending] = useState(false)
  const [attachments, setAttachments] = useState<ComposeAttachment[]>([...(seed.attachments ?? [])])
  const [closeFailed, setCloseFailed] = useState(false)
  const [attachmentBusy, setAttachmentBusy] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  const subjectInputRef = useRef<HTMLInputElement>(null)
  const fieldInputRefs = useRef<Partial<Record<RecipientName, HTMLInputElement | null>>>({})
  const [checking, setChecking] = useState(false)
  const [checkResult, setCheckResult] = useState<AiReviewResult | null>(null)
  const [checkError, setCheckError] = useState('')
  const checkGen = useRef(0)
  const checkingRef = useRef(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const sendingRef = useRef(false)
  const closingRef = useRef(false)
  const checkAbort = useRef<AbortController | null>(null)
  const alive = useRef(true)
  const apiRef = useRef(api)
  apiRef.current = api

  /** Route a failure to the affected field when the host reports one, otherwise to the footer notice. */
  const routeFailure = (cause: unknown): void => {
    const text = errorText(cause, trRef.current)
    const detail = fieldErrorDetail(cause)
    if (detail !== null && (detail.field === 'to' || detail.field === 'cc' || detail.field === 'bcc' || detail.field === 'subject')) {
      const field = detail.field
      if (!alive.current) return
      setError('')
      setServerFieldErrors(prev => ({ ...prev, [field]: text }))
      if (field === 'subject') setSubjectTouched(true)
      else {
        setRecipientTouched(prev => prev[field] ? prev : { ...prev, [field]: true })
        if (field === 'cc') setShowCc(true)
        if (field === 'bcc') setShowBcc(true)
      }
      return
    }
    if (alive.current) setError(text)
  }

  const saverRef = useRef<DraftSaver | null>(null)
  if (saverRef.current === null) {
    saverRef.current = new DraftSaver({
      api: (method, input, options) => apiRef.current(method, input, options),
      seed,
      getBlocks: () => blocksRef.current,
      setBlocks: (next) => {
        blocksRef.current = next
        if (alive.current) setBlocks(next)
      },
      onStatus: (next) => {
        if (!alive.current) return
        setStatus(next)
        if (next === 'saving') setError('')
      },
      onError: (cause) => {
        if (!alive.current) return
        routeFailure(cause)
      },
    })
  }
  const saver = saverRef.current

  useEffect(() => { alive.current = true; return () => { alive.current = false; checkAbort.current?.abort(); if (timer.current) clearTimeout(timer.current); timer.current = null } }, [])

  // Reply/forward drafts get the server-owned quote only after the host creates the draft.
  // Create it as soon as the window opens so the read-only quote is visible below the user row from the start.
  useEffect(() => {
    if (seed.kind === 'new' || seed.draftId !== undefined) return
    const initial = setTimeout(() => {
      if (alive.current && !sendingRef.current && !closingRef.current) void saver.save(payload())
    }, 150)
    return () => clearTimeout(initial)
    // Mount-only: the seed kind/draftId do not change for one window instance.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const tokensFor = (name: RecipientName, source = recipientsRef.current): string[] => recipientTokens(source[name].chips, source[name].input)

  const payload = (): Fields => ({
    to: tokensFor('to'),
    cc: tokensFor('cc'),
    bcc: tokensFor('bcc'),
    subject: subjectRef.current,
    blocks: blocksRef.current,
  })

  const cancelTimer = () => {
    if (!timer.current) return
    clearTimeout(timer.current)
    timer.current = null
  }

  // One-second debounced autosave, skipped on first mount. A full save or
  // server quote restore that leaves fields unchanged does not bump revision.
  useEffect(() => {
    if (!touched) return
    if (sendingRef.current || closingRef.current) return
    const fields = payload()
    if (saver.isCurrent(fields)) {
      cancelTimer()
      return
    }
    cancelTimer()
    timer.current = setTimeout(() => {
      timer.current = null
      if (sendingRef.current || closingRef.current) return
      void saver.save(payload())
    }, 1000)
    return cancelTimer
    // Fields are read through refs; the saver instance is stable for the window lifetime.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recipients, subject, blocks, touched])

  const markEdited = () => {
    touchedRef.current = true
    setTouched(true)
    checkGen.current += 1
    checkingRef.current = false
    checkAbort.current?.abort()
    checkAbort.current = null
    setChecking(false)
    setCheckResult(null)
    setCheckError('')
  }

  const clearServerFieldError = (name: FieldName): void => {
    setServerFieldErrors(prev => {
      if (prev[name] === undefined) return prev
      const next = { ...prev }
      delete next[name]
      return next
    })
  }

  const updateRecipient = (name: RecipientName, value: RecipientValue): void => {
    markEdited()
    const next = { ...recipientsRef.current, [name]: value }
    recipientsRef.current = next
    setRecipients(next)
    clearServerFieldError(name)
  }

  const commitRecipient = (name: RecipientName, markTouched = true): void => {
    const field = recipientsRef.current[name]
    const tokens = splitAddressList(field.input)
    if (tokens.length > 0) updateRecipient(name, { chips: [...field.chips, ...tokens], input: '' })
    if (markTouched) setRecipientTouched(prev => prev[name] ? prev : { ...prev, [name]: true })
  }

  const typeRecipient = (name: RecipientName, value: string): void => {
    const field = recipientsRef.current[name]
    if (/[,;\n]\s*$/.test(value)) {
      const tokens = splitAddressList(value)
      updateRecipient(name, { chips: [...field.chips, ...tokens], input: '' })
      return
    }
    updateRecipient(name, { chips: [...field.chips], input: value })
  }

  const removeRecipient = (name: RecipientName, index: number): void => {
    const field = recipientsRef.current[name]
    updateRecipient(name, { chips: field.chips.filter((_, i) => i !== index), input: field.input })
  }

  const onRecipientKeyDown = (name: RecipientName) => (event: ReactKeyboardEvent<HTMLInputElement>): void => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Enter' || event.key === ',' || event.key === ';') {
      event.preventDefault()
      commitRecipient(name, true)
      return
    }
    if (event.key === 'Backspace') {
      const field = recipientsRef.current[name]
      if (field.input === '' && field.chips.length > 0) {
        event.preventDefault()
        removeRecipient(name, field.chips.length - 1)
      }
    }
  }

  const editSubject = (value: string): void => {
    markEdited()
    subjectRef.current = value
    setSubject(value)
    clearServerFieldError('subject')
  }

  // Keep the editor's real block tree (including empty paragraph rows). Blankness only
  // decides whether a send is allowed; normalizing here swallowed the user's only row.
  const editBlocks = (next: readonly Block[]) => {
    const copy = [...next]
    blocksRef.current = copy
    markEdited()
    setBlocks(copy)
  }

  const flushClose = async (force = false): Promise<void> => {
    if (sending || sendingRef.current || closingRef.current) return
    // A new, untouched window closes without creating an empty draft.
    if (!touchedRef.current && saver.draftId === null) {
      onClose()
      return
    }
    // A failed save never traps the window: the second close (or the explicit discard button) closes it.
    if (force || closeFailed) { onClose(); return }
    closingRef.current = true
    cancelTimer()
    try {
      const saved = await flushDraft(saver, payload)
      if (!alive.current) return
      if (saved) onClose()
      else if (alive.current) setCloseFailed(true)
    } finally {
      closingRef.current = false
    }
  }

  const addAttachment = async (file: File | undefined): Promise<void> => {
    if (fileRef.current) fileRef.current.value = ''
    if (!file || sending || attachmentBusy) return
    if (file.size === 0) { setError(tr('drafts.error.emptyFile')); return }
    const id = await saver.save(payload())
    if (!id) { if (alive.current) setError(tr('compose.attachment.needSaved')); return }
    setAttachmentBusy(true)
    setError('')
    try {
      if (file.size > 32 * 1024 * 1024) throw new Error(tr('compose.attachment.tooLarge'))
      const dataBase64 = await fileToBase64(file)
      const updated = await apiRef.current('drafts/attachment-add', {
        draftId: id,
        expectedRevision: saver.revision,
        filename: file.name,
        contentType: file.type || 'application/octet-stream',
        dataBase64,
      }) as { revision?: unknown; attachments?: ComposeAttachment[] } | null
      if (!alive.current) return
      saver.adoptRevision(typeof updated?.revision === 'number' ? updated.revision : saver.revision + 1)
      if (Array.isArray(updated?.attachments)) setAttachments(updated.attachments)
    } catch (e) {
      if (alive.current) {
        const raw = e instanceof Error ? e.message : ''
        setError(raw.includes('attachment size is invalid') || raw.includes('too many attachments') ? tr('compose.attachment.tooLarge') : errorText(e, tr))
      }
    } finally {
      if (alive.current) setAttachmentBusy(false)
    }
  }

  const removeAttachment = async (attachmentId: string): Promise<void> => {
    if (!saver.draftId || sending || attachmentBusy) return
    setAttachmentBusy(true)
    setError('')
    try {
      const updated = await apiRef.current('drafts/attachment-remove', {
        draftId: saver.draftId,
        attachmentId,
        expectedRevision: saver.revision,
      }) as { revision?: unknown; attachments?: ComposeAttachment[] } | null
      if (!alive.current) return
      saver.adoptRevision(typeof updated?.revision === 'number' ? updated.revision : saver.revision + 1)
      setAttachments(Array.isArray(updated?.attachments) ? updated.attachments : attachments.filter(item => item.id !== attachmentId))
    } catch (e) {
      if (alive.current) routeFailure(e)
    } finally {
      if (alive.current) setAttachmentBusy(false)
    }
  }

  const send = async (): Promise<void> => {
    if (sending || sendingRef.current || closingRef.current) return
    setSubmitAttempted(true)
    setRecipientTouched({ to: true, cc: true, bcc: true })
    setSubjectTouched(true)
    const toTokens = tokensFor('to')
    const ccTokens = tokensFor('cc')
    const bccTokens = tokensFor('bcc')
    const firstBad: RecipientName | null = firstAddressProblem(toTokens) !== null ? 'to'
      : firstAddressProblem(ccTokens) !== null ? 'cc'
        : firstAddressProblem(bccTokens) !== null ? 'bcc'
          : null
    if (firstBad !== null) {
      if (firstBad === 'cc') setShowCc(true)
      if (firstBad === 'bcc') setShowBcc(true)
      fieldInputRefs.current[firstBad]?.focus()
      return
    }
    if (!hasValidRecipient(toTokens) && !hasValidRecipient(ccTokens) && !hasValidRecipient(bccTokens)) {
      fieldInputRefs.current.to?.focus()
      return
    }
    if (subjectRef.current.length > 998) {
      subjectInputRef.current?.focus()
      return
    }
    sendingRef.current = true
    cancelTimer()
    setSending(true)
    onBusy?.(true)
    setError('')
    try {
      const request = await saver.requestSend(payload())
      if (!request) return
      if (!alive.current) return
      onSentRequest?.(request.id ?? '')
      onClose()
    } catch (e) {
      if (alive.current) routeFailure(e)
    } finally {
      sendingRef.current = false
      if (alive.current) { setSending(false); onBusy?.(false) }
    }
  }

  const checkDraft = async (): Promise<void> => {
    if (checking || checkingRef.current || sending || sendingRef.current || closingRef.current) return
    checkingRef.current = true
    const token = ++checkGen.current
    checkAbort.current?.abort()
    const controller = new AbortController()
    checkAbort.current = controller
    setChecking(true)
    setCheckError('')
    setCheckResult(null)
    cancelTimer()
    try {
      const id = await saver.save(payload())
      if (!alive.current || checkGen.current !== token) return
      if (!id) {
        setCheckError(tr('compose.draftNotSaved'))
        return
      }
      const response = await apiRef.current('ai/action', { action: 'review_send', draftId: id }, { signal: controller.signal }) as AiActionResponse
      if (!alive.current || checkGen.current !== token) return
      if (response?.action !== 'review_send') throw new Error(tr('compose.aiInvalid'))
      setCheckResult(response.result)
    } catch (e) {
      if (alive.current && checkGen.current === token) setCheckError(errorText(e, tr))
    } finally {
      if (checkGen.current === token) {
        checkingRef.current = false
        if (alive.current) {
          if (checkAbort.current === controller) checkAbort.current = null
          setChecking(false)
        }
      }
    }
  }

  // Non-modal layer: role="dialog" carries aria-modal="false"; the background stays
  // clickable (Gmail-style floating compose), while Escape, Tab containment and focus
  // restoration are still owned by the shared modal layer.
  useModalLayer(dialogRef, true, () => { void flushClose() })

  const editable = isEditableHostBlocks(blocks)
  const readonlyPreviewHtml = editable ? '' : renderEmailHtml(blocks, { title: subject.replace(/[\r\n]/g, ' '), preview: true })
  const activeTokens: Record<RecipientName, string[]> = {
    to: recipientTokens(recipients.to.chips, recipients.to.input),
    cc: recipientTokens(recipients.cc.chips, recipients.cc.input),
    bcc: recipientTokens(recipients.bcc.chips, recipients.bcc.input),
  }
  const validRecipientCount = [activeTokens.to, activeTokens.cc, activeTokens.bcc]
    .reduce((sum, tokens) => sum + tokens.filter(token => addressProblem(token) === null).length, 0)
  const missingRecipient = validRecipientCount === 0
  const anyInvalidRecipient = firstAddressProblem(activeTokens.to) !== null
    || firstAddressProblem(activeTokens.cc) !== null
    || firstAddressProblem(activeTokens.bcc) !== null
  const subjectTooLong = subject.length > 998
  const localRecipientError = (name: RecipientName): string => {
    if (!(recipientTouched[name] || submitAttempted)) return ''
    const problem = firstAddressProblem(activeTokens[name])
    if (problem === null) return ''
    const key = `error.field.${name}.${problem}`
    const text = tr(key, '')
    return text !== '' && text !== key ? text : tr('error.field.invalid')
  }
  const fieldError = (name: FieldName): string => {
    const serverError = serverFieldErrors[name]
    if (serverError !== undefined && serverError !== '') return serverError
    if (name === 'subject') {
      return (subjectTouched || submitAttempted) && subjectTooLong ? tr('error.field.subject.too_long') : ''
    }
    return localRecipientError(name)
  }
  const showRecipientHint = missingRecipient && (recipientTouched.to || recipientTouched.cc || recipientTouched.bcc || submitAttempted) && !anyInvalidRecipient
  const statusText = attachmentBusy ? tr('compose.attachment.busy')
    : status === 'saving' ? tr('compose.saving')
      : status === 'saved' ? tr('compose.saved')
        : status === 'error' ? tr('compose.saveFailed')
          : ''
  const fromAccount = accounts?.find(account => account.id === seed.accountId)
  const fromText = fromAccount === undefined ? ''
    : fromAccount.displayName ? `${fromAccount.displayName} <${fromAccount.email}>` : fromAccount.email
  const focusSubject = seed.kind !== 'new' && splitAddressList(seed.to ?? '').length > 0
  const label = tr(`compose.title.${seed.kind}`)
  const severity = (value: string) => tr(`compose.severity.${value}`)

  const recipientRow = (name: RecipientName, id: string, text: string, autofocus: boolean) => {
    const value = recipients[name]
    const error = fieldError(name)
    const errorId = `${id}-error`
    const hintId = `${id}-hint`
    const describedBy = [error !== '' ? errorId : '', name === 'to' && showRecipientHint ? hintId : ''].filter(Boolean).join(' ')
    return <div className={styles.fieldGroup} data-field={name}>
      <div className={styles.row}>
        <label className={styles.rowLabel} htmlFor={id}>{text}</label>
        <div className={styles.recipientBox} data-recipient-field={name} data-invalid={error !== '' || undefined}>
          {value.chips.map((token, index) => <span
            key={`${token}-${index}`}
            className={addressProblem(token) !== null ? `${styles.chip} ${styles.chipInvalid}` : styles.chip}
            data-recipient-chip=""
          >
            <span className={styles.chipText}>{token}</span>
            <button
              type="button"
              className={styles.chipRemove}
              aria-label={tr('compose.recipient.remove', undefined, { address: token })}
              disabled={sending}
              onClick={() => removeRecipient(name, index)}
            ><X size={12} aria-hidden /></button>
          </span>)}
          <Input
            ref={element => { fieldInputRefs.current[name] = element }}
            id={id}
            className={styles.recipientInput}
            value={value.input}
            onChange={event => typeRecipient(name, event.currentTarget.value)}
            onKeyDown={onRecipientKeyDown(name)}
            onBlur={() => commitRecipient(name, true)}
            placeholder={name === 'to' ? tr('compose.toPlaceholder') : tr('compose.optional')}
            disabled={sending}
            autoComplete="off"
            spellCheck={false}
            aria-invalid={error !== '' || undefined}
            aria-describedby={describedBy === '' ? undefined : describedBy}
            data-modal-autofocus={autofocus ? '' : undefined}
          />
        </div>
        {name === 'to' ? <div className={styles.togglesRight}>
          {!showCc ? <button type="button" className={styles.toggle} disabled={sending} onClick={() => setShowCc(true)}>{tr('compose.cc')}</button> : null}
          {!showBcc ? <button type="button" className={styles.toggle} disabled={sending} onClick={() => setShowBcc(true)}>{tr('compose.bcc')}</button> : null}
        </div> : null}
      </div>
      {/* The message slot keeps a constant height so validation does not push neighboring controls. */}
      <div className={styles.fieldMessageSlot}>
        {error !== '' ? <p id={errorId} className={styles.fieldError} role="alert">{error}</p>
          : name === 'to' && showRecipientHint ? <p id={hintId} className={styles.recipientHint} data-compose-recipient-hint="" role="status">{tr('compose.recipientNeeded')}</p> : null}
      </div>
    </div>
  }

  return <section
    ref={dialogRef}
    className={styles.window}
    role="dialog"
    aria-modal="false"
    aria-label={label}
    data-compose-dialog=""
  >
    <header className={styles.head}>
      <h2 className={styles.title}>{label}</h2>
      <IconButton label={tr('common.close')} disabled={sending} onClick={() => { void flushClose() }}><X size={16} aria-hidden /></IconButton>
    </header>
    <div className={styles.fields}>
      {/* Product decision (v1): From is a read-only account line. Drafts are bound to the
          account captured at creation (DraftSaver.seed.accountId) and the host has no
          draft-rebind endpoint, so a multi-account picker waits for that server capability. */}
      {fromText !== '' ? <div className={styles.fromRow} data-compose-from="">
        <span className={styles.rowLabel}>{tr('compose.from')}</span>
        <span className={styles.fromValue} title={fromText}>{fromText}</span>
      </div> : null}
      {recipientRow('to', 'mail-compose-to', tr('compose.to'), !focusSubject)}
      {showCc ? recipientRow('cc', 'mail-compose-cc', tr('compose.cc'), false) : null}
      {showBcc ? recipientRow('bcc', 'mail-compose-bcc', tr('compose.bcc'), false) : null}
      <div className={styles.fieldGroup}>
        <div className={styles.row}>
          <label className={styles.rowLabel} htmlFor="mail-compose-subject">{tr('compose.subject')}</label>
          <Input
            ref={subjectInputRef}
            id="mail-compose-subject"
            className={styles.rowInput}
            value={subject}
            onChange={event => editSubject(event.currentTarget.value)}
            onBlur={() => setSubjectTouched(true)}
            disabled={sending}
            autoComplete="off"
            aria-invalid={fieldError('subject') !== '' || undefined}
            aria-describedby={fieldError('subject') !== '' ? 'mail-compose-subject-error' : undefined}
            data-modal-autofocus={focusSubject ? '' : undefined}
          />
        </div>
        <div className={styles.fieldMessageSlot}>
          {fieldError('subject') !== '' ? <p id="mail-compose-subject-error" className={styles.fieldError} role="alert">{fieldError('subject')}</p> : null}
        </div>
      </div>
    </div>
    <div className={styles.bodyRow}>
      {editable
        ? <div className={styles.bodyEditorScroll}>
          <BlockEditor
            blocks={blocks}
            onChange={editBlocks}
            editable={!sending}
            ariaLabel={tr('compose.body')}
            tr={(key, params) => tr(key, undefined, params)}
            readOnlyBlock={block => block.id.startsWith('quote-')}
          />
        </div>
        : <div className={styles.bodyReadonly}>
          <p className={styles.bodyReadonlyNote}>{tr('compose.unsupportedBlocks')}</p>
          <iframe
            className={styles.bodyPreview}
            sandbox=""
            referrerPolicy="no-referrer"
            srcDoc={readonlyPreviewHtml}
            title={tr('compose.previewTitle')}
          />
        </div>}
    </div>
    {checking || checkError || checkResult ? <section className={styles.aiCheck} aria-label={tr('compose.aiCheck')}>
      <div className={styles.aiHead}>
        <span className={styles.aiTitle}><Sparkles size={14} aria-hidden />{tr('compose.aiCheck')}</span>
        {!checking && (checkError || checkResult) ? <button type="button" className={styles.aiClear} onClick={() => { checkGen.current += 1; setChecking(false); setCheckResult(null); setCheckError('') }}>{tr('compose.clear')}</button> : null}
      </div>
      {checking
        ? <p className={styles.aiMuted}>{tr('compose.checking')}</p>
        : checkError
          ? <p className={styles.aiError} role="alert">{checkError}</p>
          : checkResult
            ? <>
              <span className={checkResult.verdict === 'ok' ? `${styles.aiBadge} ${styles.aiBadgeOk}` : `${styles.aiBadge} ${styles.aiBadgeWarn}`}>
                {checkResult.verdict === 'ok' ? tr('compose.canSend') : tr('compose.reviseFirst')}
              </span>
              {checkResult.issues.length ? <ul className={styles.aiList}>{checkResult.issues.map((issue, index) => <li key={index} className={styles.aiIssue}>
                <span className={styles.aiIssueTitle}>{`[${severity(issue.severity)}] ${issue.title}`}</span>
                <span className={styles.aiIssueDetail}>{issue.detail}</span>
              </li>)}</ul> : null}
              {checkResult.suggestions.length ? <ul className={styles.aiList}>{checkResult.suggestions.map((tip, index) => <li key={index}>{tip}</li>)}</ul> : null}
            </>
            : null}
    </section> : null}
    {attachments.length > 0 ? <ul className={styles.attachmentList} data-compose-attachments="">{attachments.map(item => <li key={item.id} className={styles.attachmentItem}>
      <span className={styles.attachmentName} title={item.filename}>{item.filename}</span>
      {typeof item.size === 'number' ? <span className={styles.attachmentSize}>{bytes(item.size)}</span> : null}
      <IconButton size="sm" variant="danger" label={tr('compose.attachment.remove')} disabled={sending || attachmentBusy} onClick={() => { void removeAttachment(item.id) }}><Trash2 size={13} aria-hidden /></IconButton>
    </li>)}</ul> : null}
    {error ? <p className={styles.error} role="alert">{error}</p> : null}
    {closeFailed ? <div className={styles.closeFailed} role="alert">
      <span>{tr('compose.closeFailed')}</span>
      <Button variant="ghost" size="sm" onClick={() => { onClose() }}>{tr('compose.discardAndClose')}</Button>
      <Button variant="secondary" size="sm" onClick={() => { setCloseFailed(false); void flushClose(true) }}>{tr('compose.retrySave')}</Button>
    </div> : null}
    <footer className={styles.foot}>
      <div className={styles.footLeft}>
        <input
          ref={fileRef}
          id="mail-compose-attachment"
          className={styles.fileInput}
          type="file"
          aria-label={tr('compose.attachment.add')}
          disabled={sending || attachmentBusy}
          onChange={event => { void addAttachment(event.currentTarget.files?.[0]) }}
        />
        <Button variant="ghost" size="sm" icon={<Paperclip size={14} aria-hidden />} disabled={sending || attachmentBusy} onClick={() => { fileRef.current?.click() }}>{tr('compose.attachment.add')}</Button>
      </div>
      <div className={styles.footRight}>
        <span className={styles.status} role="status" aria-live="polite">{statusText}</span>
        <Button variant="ghost" size="sm" icon={<Sparkles size={14} aria-hidden />} busy={checking} disabled={sending} onClick={() => { void checkDraft() }}>{tr('compose.aiCheck')}</Button>
        <Button variant="primary" size="md" busy={sending} onClick={() => { void send() }}>{tr('compose.submitReview')}</Button>
      </div>
    </footer>
  </section>
}
