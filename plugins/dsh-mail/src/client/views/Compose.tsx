/**
 * Compose window for a new message, a reply, or a forward.
 *
 * It floats over the mailbox instead of replacing the three columns, so the
 * mailbox stays visible while writing. Body content is a Matter block tree
 * edited with the built-in lightweight block editor; edits save to the local
 * draft on a short debounce. Sending always goes through the confirmation
 * request, never straight to the queue.
 */
import { useEffect, useRef, useState } from 'react'
import { Paperclip, Sparkles, Trash2, X } from 'lucide-react'
import { BlockEditor } from './BlockEditor.tsx'
import { isEditableHostBlocks } from '../domain/editor-blocks.ts'
import { renderEmailHtml } from '../../vendor/blocks/render-html.ts'
import type { Block } from '../../vendor/blocks/index.ts'
import type { MailApi } from '../contract/api.ts'
import type { AiActionResponse, AiReviewResult } from '../contract/ai.ts'
import type { MailLocale } from '../domain/locale.ts'
import { useMailTranslator } from '../domain/i18n.tsx'
import { plainTextToBlocks } from '../../domain/plain-blocks.ts'
import { DraftSaver, flushDraft, type DraftFields as Fields } from '../domain/draft-save.ts'
import { bytes, errorText, fileToBase64, splitAddressList } from '../domain/format.ts'
import { Button, IconButton } from './ui.tsx'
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

export interface ComposeProps {
  readonly api: MailApi
  readonly seed: ComposeSeed
  readonly locale?: MailLocale
  readonly onClose: () => void
  readonly onBusy?: (busy: boolean) => void
  readonly onSentRequest?: (requestId: string) => void
}

type Status = 'idle' | 'saving' | 'saved' | 'error'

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
 * @param props - api, pre-filled seed and close callback.
 * @returns the floating editor.
 */
export function Compose({ api, seed, onClose, onBusy, onSentRequest }: ComposeProps): React.ReactNode {
  const tr = useMailTranslator()
  const [to, setTo] = useState(seed.to ?? '')
  const [cc, setCc] = useState(seed.cc ?? '')
  const [bcc, setBcc] = useState('')
  const [showCc, setShowCc] = useState((seed.cc ?? '') !== '')
  const [showBcc, setShowBcc] = useState(false)
  const [subject, setSubject] = useState(seed.subject ?? '')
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
  const trRef = useRef(tr)
  trRef.current = tr
  // Keep field refs current so close/save barriers see the latest edit instead of a stale closure.
  const toRef = useRef(to)
  toRef.current = to
  const ccRef = useRef(cc)
  ccRef.current = cc
  const bccRef = useRef(bcc)
  bccRef.current = bcc
  const subjectRef = useRef(subject)
  subjectRef.current = subject
  const apiRef = useRef(api)
  apiRef.current = api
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
        setError(errorText(cause, trRef.current))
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

  const payload = (): Fields => ({
    to: splitAddressList(toRef.current),
    cc: splitAddressList(ccRef.current),
    bcc: splitAddressList(bccRef.current),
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
  }, [to, cc, bcc, subject, blocks, touched])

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

  const edit = (ref: { current: string }, setter: (value: string) => void) => (value: string) => {
    markEdited()
    ref.current = value
    setter(value)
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
      if (alive.current) setError(errorText(e, tr))
    } finally {
      if (alive.current) setAttachmentBusy(false)
    }
  }

  const send = async (): Promise<void> => {
    if (sending || sendingRef.current || closingRef.current) return
    if (!splitAddressList(toRef.current).length) { setError(tr('compose.requiredRecipient')); return }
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
      if (alive.current) setError(errorText(e, tr))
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

  const editable = isEditableHostBlocks(blocks)
  const readonlyPreviewHtml = editable ? '' : renderEmailHtml(blocks, { title: subject.replace(/[\r\n]/g, ' '), preview: true })
  const recipientCount = splitAddressList(to).length + splitAddressList(cc).length + splitAddressList(bcc).length
  const missingRecipient = recipientCount === 0
  const label = tr(`compose.title.${seed.kind}`)
  const severity = (value: string) => tr(`compose.severity.${value}`)
  return <section className={styles.window} aria-label={label}>
    <header className={styles.head}>
      <h2 className={styles.title}>{label}</h2>
      <IconButton label={tr('common.close')} disabled={sending} onClick={() => { void flushClose() }}><X size={16} aria-hidden /></IconButton>
    </header>
    <div className={styles.fields}>
      <div className={styles.row}>
        <label className={styles.rowLabel} htmlFor="mail-compose-to">{tr('compose.to')}</label>
        <input id="mail-compose-to" className={styles.rowInput} value={to} onChange={e => edit(toRef, setTo)(e.currentTarget.value)} placeholder={tr('compose.toPlaceholder')} disabled={sending} autoComplete="off" spellCheck={false} />
        {!showCc || !showBcc ? <button type="button" className={styles.toggle} onClick={() => { if (!showCc) setShowCc(true); else setShowBcc(true) }}>{tr('compose.toggleCcBcc')}</button> : null}
      </div>
      {showCc ? <div className={styles.row}>
        <label className={styles.rowLabel} htmlFor="mail-compose-cc">{tr('compose.cc')}</label>
        <input id="mail-compose-cc" className={styles.rowInput} value={cc} onChange={e => edit(ccRef, setCc)(e.currentTarget.value)} placeholder={tr('compose.optional')} disabled={sending} autoComplete="off" spellCheck={false} />
        {!showBcc ? <button type="button" className={styles.toggle} onClick={() => setShowBcc(true)}>{tr('compose.addBcc')}</button> : null}
      </div> : null}
      {showBcc ? <div className={styles.row}>
        <label className={styles.rowLabel} htmlFor="mail-compose-bcc">{tr('compose.bcc')}</label>
        <input id="mail-compose-bcc" className={styles.rowInput} value={bcc} onChange={e => edit(bccRef, setBcc)(e.currentTarget.value)} placeholder={tr('compose.optional')} disabled={sending} autoComplete="off" spellCheck={false} />
      </div> : null}
      <div className={styles.row}>
        <label className={styles.rowLabel} htmlFor="mail-compose-subject">{tr('compose.subject')}</label>
        <input id="mail-compose-subject" className={styles.rowInput} value={subject} onChange={e => edit(subjectRef, setSubject)(e.currentTarget.value)} disabled={sending} autoComplete="off" />
      </div>
      {missingRecipient ? <p className={styles.recipientHint} data-compose-recipient-hint="" role="status">{tr('compose.recipientNeeded')}</p> : null}
      <div className={styles.attachments} data-compose-attachments="">
        <div className={styles.attachmentTools}>
          <input
            ref={fileRef}
            id="mail-compose-attachment"
            className={styles.fileInput}
            type="file"
            aria-label={tr('compose.attachment.add')}
            disabled={sending || attachmentBusy}
            onChange={event => { void addAttachment(event.currentTarget.files?.[0]) }}
          />
          <button type="button" className={styles.attachButton} disabled={sending || attachmentBusy} onClick={() => { fileRef.current?.click() }}>
            <Paperclip size={14} aria-hidden />
            <span>{tr('compose.attachment.add')}</span>
          </button>
          <span className={styles.attachmentHint}>{tr('compose.attachment.hint')}</span>
        </div>
        {attachments.length > 0 ? <ul className={styles.attachmentList}>{attachments.map(item => <li key={item.id} className={styles.attachmentItem}>
          <span className={styles.attachmentName} title={item.filename}>{item.filename}</span>
          {typeof item.size === 'number' ? <span className={styles.attachmentSize}>{bytes(item.size)}</span> : null}
          <IconButton size="sm" variant="danger" label={tr('compose.attachment.remove')} disabled={sending || attachmentBusy} onClick={() => { void removeAttachment(item.id) }}><Trash2 size={13} aria-hidden /></IconButton>
        </li>)}</ul> : null}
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
    {error ? <p className={styles.error} role="alert">{error}</p> : null}
    {status === 'error' && missingRecipient ? <p className={styles.error} role="status">{tr('compose.recipientNeeded')}</p> : null}
    {closeFailed ? <div className={styles.closeFailed} role="alert">
      <span>{tr('compose.closeFailed')}</span>
      <Button variant="ghost" size="sm" onClick={() => { onClose() }}>{tr('compose.discardAndClose')}</Button>
      <Button variant="secondary" size="sm" onClick={() => { setCloseFailed(false); void flushClose(true) }}>{tr('compose.retrySave')}</Button>
    </div> : null}
    <footer className={styles.foot}>
      <Button variant="primary" size="md" busy={sending} onClick={() => { void send() }}>{tr('compose.submitReview')}</Button>
      <Button variant="secondary" size="md" icon={<Sparkles size={15} aria-hidden />} busy={checking} disabled={sending} onClick={() => { void checkDraft() }}>{tr('compose.aiCheck')}</Button>
      <span className={styles.status}>{attachmentBusy ? tr('compose.attachment.busy') : status === 'saving' ? tr('compose.saving') : status === 'saved' ? tr('compose.saved') : status === 'error' ? tr('compose.saveFailed') : ''}</span>
    </footer>
  </section>
}
