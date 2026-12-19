/**
 * Compose window for a new message, a reply, or a forward.
 *
 * It floats over the mailbox instead of replacing the three columns, so the
 * mailbox stays visible while writing. Body content is a Matter block tree
 * edited with the shared BlockNote editor; edits save to the local draft on a
 * short debounce. Sending always goes through the confirmation request, never
 * straight to the queue.
 */
import { useEffect, useRef, useState } from 'react'
import { Sparkles, X } from 'lucide-react'
import { BlockBodyEditor, isEditableHostBlocks } from '@matter/ui-matter/editor'
import { renderEmailHtml } from '@matter/blocks/render-html'
import type { Block } from '@matter/blocks'
import type { MailApi } from '../contract/api.ts'
import type { AiActionResponse, AiReviewResult } from '../contract/ai.ts'
import type { MailLocale } from '../domain/locale.ts'
import { plainTextToBlocks } from '../../domain/plain-blocks.ts'
import { errorText, rid, splitAddressList } from '../domain/format.ts'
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
type Fields = { to: string[]; cc: string[]; bcc: string[]; subject: string; blocks: Block[] }

/** Pick the BlockNote UI dictionary from the host locale snapshot. */
function editorLocale(locale?: MailLocale): 'zh' | 'en' {
  const snapshot = locale?.getSnapshot?.()
  const active = snapshot?.active ?? snapshot?.locale
  return typeof active === 'string' && active.toLowerCase().startsWith('en') ? 'en' : 'zh'
}

/**
 * Render the compose window.
 * @param props - api, pre-filled seed, host locale and close callback.
 * @returns the floating editor.
 */
export function Compose({ api, seed, locale, onClose, onBusy, onSentRequest }: ComposeProps): React.ReactNode {
  const [to, setTo] = useState(seed.to ?? '')
  const [cc, setCc] = useState(seed.cc ?? '')
  const [bcc, setBcc] = useState('')
  const [showCc, setShowCc] = useState((seed.cc ?? '') !== '')
  const [showBcc, setShowBcc] = useState(false)
  const [subject, setSubject] = useState(seed.subject ?? '')
  const [blocks, setBlocks] = useState<Block[]>(() =>
    plainTextToBlocks(seed.body ?? '', { idPrefix: 'draft' })
  )
  const blocksRef = useRef(blocks)
  blocksRef.current = blocks
  const [touched, setTouched] = useState(false)
  const [status, setStatus] = useState<Status>('idle')
  const [error, setError] = useState('')
  const [sending, setSending] = useState(false)
  const [checking, setChecking] = useState(false)
  const [checkResult, setCheckResult] = useState<AiReviewResult | null>(null)
  const [checkError, setCheckError] = useState('')
  const checkGen = useRef(0)
  const draftId = useRef<string | null>(null)
  const revision = useRef(0)
  const requestId = useRef(rid())
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const saveQueue = useRef<Promise<string | null>>(Promise.resolve(null))
  const checkAbort = useRef<AbortController | null>(null)
  const alive = useRef(true)

  useEffect(() => { alive.current = true; return () => { alive.current = false; checkAbort.current?.abort(); if (timer.current) clearTimeout(timer.current) } }, [])

  const payload = (): Fields => ({
    to: splitAddressList(to),
    cc: splitAddressList(cc),
    bcc: splitAddressList(bcc),
    subject,
    blocks,
  })

  const saveFields = async (fields: Fields): Promise<string | null> => {
    setStatus('saving')
    setError('')
    try {
      if (draftId.current === null) {
        const created = await api('drafts/create', {
          accountId: seed.accountId, kind: seed.kind, requestId: requestId.current, ...fields,
          ...(seed.sourceMessageId === undefined ? {} : { sourceMessageId: seed.sourceMessageId }),
        })
        if (!alive.current) return null
        draftId.current = created?.id ?? null
        revision.current = created?.revision ?? 1
        // Reply/forward creation appends the server-owned quote once; reflect
        // the merged tree only when the user has not edited body meanwhile.
        if (seed.kind !== 'new' && Array.isArray(created?.blocks) && blocksRef.current === fields.blocks) {
          const returned = created.blocks as Block[]
          if (JSON.stringify(returned) !== JSON.stringify(fields.blocks)) setBlocks(returned)
        }
      } else {
        const updated = await api('drafts/update', {
          draftId: draftId.current, expectedRevision: revision.current, ...fields, requestId: `${requestId.current}-u${revision.current}`,
        })
        if (!alive.current) return null
        revision.current = updated?.revision ?? revision.current + 1
      }
      if (alive.current) setStatus('saved')
      return draftId.current
    } catch (e) {
      if (alive.current) { setStatus('error'); setError(errorText(e)) }
      return null
    }
  }

  /** Create the draft once, then keep updating the same row; every save is serialized through one queue. */
  const persist = (): Promise<string | null> => {
    const fields = payload()
    const run = saveQueue.current.catch(() => null).then(() => saveFields(fields))
    saveQueue.current = run
    return run
  }

  // Debounced autosave: one second after the last edit, not on initial mount.
  useEffect(() => {
    if (!touched) return
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => { timer.current = null; void persist() }, 1000)
    return () => { if (timer.current) { clearTimeout(timer.current); timer.current = null } }
    // The latest field values are captured by this render's persist closure.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [to, cc, bcc, subject, blocks, touched])

  const markEdited = () => {
    setTouched(true)
    checkGen.current += 1
    checkAbort.current?.abort()
    checkAbort.current = null
    setChecking(false)
    setCheckResult(null)
    setCheckError('')
  }

  const edit = (setter: (value: string) => void) => (value: string) => {
    markEdited()
    setter(value)
  }

  const editBlocks = (next: readonly Block[]) => {
    markEdited()
    setBlocks([...next])
  }

  const flushClose = async (): Promise<void> => {
    if (sending) return
    if (timer.current) {
      clearTimeout(timer.current)
      timer.current = null
      const saved = await persist()
      if (!alive.current) return
      if (!saved) return
    }
    onClose()
  }

  const send = async (): Promise<void> => {
    if (sending) return
    if (!splitAddressList(to).length) { setError('请填写收件人。'); return }
    setSending(true)
    onBusy?.(true)
    setError('')
    try {
      const id = await persist()
      if (!id) return
      const request = await api('send/request', { draftId: id, expectedRevision: revision.current, requestId: `${requestId.current}-s` })
      if (!alive.current) return
      onSentRequest?.(request?.id ?? '')
      onClose()
    } catch (e) {
      if (alive.current) setError(errorText(e))
    } finally {
      if (alive.current) { setSending(false); onBusy?.(false) }
    }
  }

  const checkDraft = async (): Promise<void> => {
    if (checking || sending) return
    const token = ++checkGen.current
    checkAbort.current?.abort()
    const controller = new AbortController()
    checkAbort.current = controller
    setChecking(true)
    setCheckError('')
    setCheckResult(null)
    try {
      const id = await persist()
      if (!alive.current || checkGen.current !== token) return
      if (!id) {
        setCheckError('草稿尚未保存成功，请先处理保存问题再检查。')
        return
      }
      const response = await api('ai/action', { action: 'review_send', draftId: id }, { signal: controller.signal }) as AiActionResponse
      if (!alive.current || checkGen.current !== token) return
      if (response?.action !== 'review_send') throw new Error('AI 返回了无法识别的检查结果。')
      setCheckResult(response.result)
    } catch (e) {
      if (alive.current && checkGen.current === token) setCheckError(errorText(e))
    } finally {
      if (alive.current && checkGen.current === token) {
        if (checkAbort.current === controller) checkAbort.current = null
        setChecking(false)
      }
    }
  }

  const editable = isEditableHostBlocks(blocks)
  const readonlyPreviewHtml = editable ? '' : renderEmailHtml(blocks, { title: subject.replace(/[\r\n]/g, ' ') })
  const label = seed.kind === 'forward' ? '转发' : seed.kind === 'new' ? '新邮件' : seed.kind === 'reply_all' ? '回复全部' : '回复'
  return <section className={styles.window} aria-label={label}>
    <header className={styles.head}>
      <h2 className={styles.title}>{label}</h2>
      <IconButton label="关闭" disabled={sending} onClick={() => { void flushClose() }}><X size={16} aria-hidden /></IconButton>
    </header>
    <div className={styles.fields}>
      <div className={styles.row}>
        <label className={styles.rowLabel} htmlFor="mail-compose-to">收件人</label>
        <input id="mail-compose-to" className={styles.rowInput} value={to} onChange={e => edit(setTo)(e.currentTarget.value)} placeholder="a@example.com, b@example.com" disabled={sending} autoComplete="off" spellCheck={false} />
        {!showCc || !showBcc ? <button type="button" className={styles.toggle} onClick={() => { if (!showCc) setShowCc(true); else setShowBcc(true) }}>抄送/密送</button> : null}
      </div>
      {showCc ? <div className={styles.row}>
        <label className={styles.rowLabel} htmlFor="mail-compose-cc">抄送</label>
        <input id="mail-compose-cc" className={styles.rowInput} value={cc} onChange={e => edit(setCc)(e.currentTarget.value)} placeholder="可选" disabled={sending} autoComplete="off" spellCheck={false} />
        {!showBcc ? <button type="button" className={styles.toggle} onClick={() => setShowBcc(true)}>添加密送</button> : null}
      </div> : null}
      {showBcc ? <div className={styles.row}>
        <label className={styles.rowLabel} htmlFor="mail-compose-bcc">密送</label>
        <input id="mail-compose-bcc" className={styles.rowInput} value={bcc} onChange={e => edit(setBcc)(e.currentTarget.value)} placeholder="可选" disabled={sending} autoComplete="off" spellCheck={false} />
      </div> : null}
      <div className={styles.row}>
        <label className={styles.rowLabel} htmlFor="mail-compose-subject">主题</label>
        <input id="mail-compose-subject" className={styles.rowInput} value={subject} onChange={e => edit(setSubject)(e.currentTarget.value)} disabled={sending} autoComplete="off" />
      </div>
      <div className={styles.bodyRow}>
        {editable
          ? <div className={styles.bodyEditorScroll}>
            <BlockBodyEditor
              blocks={blocks}
              onChange={editBlocks}
              locale={editorLocale(locale)}
              editable={!sending}
              ariaLabel="正文"
            />
          </div>
          : <div className={styles.bodyReadonly}>
            <p className={styles.bodyReadonlyNote}>此正文含当前编辑器不支持的块，正文区以只读 HTML 预览显示；收件人与主题仍可编辑。</p>
            <iframe className={styles.bodyPreview} sandbox="" srcDoc={readonlyPreviewHtml} title="正文只读 HTML 预览" />
          </div>}
      </div>
      {checking || checkError || checkResult ? <section className={styles.aiCheck} aria-label="发送前检查">
        <div className={styles.aiHead}>
          <span className={styles.aiTitle}><Sparkles size={14} aria-hidden />发送前检查</span>
          {!checking && (checkError || checkResult) ? <button type="button" className={styles.aiClear} onClick={() => { checkGen.current += 1; setChecking(false); setCheckResult(null); setCheckError('') }}>清除</button> : null}
        </div>
        {checking
          ? <p className={styles.aiMuted}>正在根据当前草稿检查收件人、正文与附件…</p>
          : checkError
            ? <p className={styles.aiError} role="alert">{checkError}</p>
            : checkResult
              ? <>
                <span className={checkResult.verdict === 'ok' ? `${styles.aiBadge} ${styles.aiBadgeOk}` : `${styles.aiBadge} ${styles.aiBadgeWarn}`}>
                  {checkResult.verdict === 'ok' ? '可以发送' : '建议先修改'}
                </span>
                {checkResult.issues.length ? <ul className={styles.aiList}>{checkResult.issues.map((issue, index) => <li key={index} className={styles.aiIssue}>
                  <span className={styles.aiIssueTitle}>{`[${issue.severity === 'high' ? '高' : issue.severity === 'medium' ? '中' : '低'}] ${issue.title}`}</span>
                  <span className={styles.aiIssueDetail}>{issue.detail}</span>
                </li>)}</ul> : null}
                {checkResult.suggestions.length ? <ul className={styles.aiList}>{checkResult.suggestions.map((tip, index) => <li key={index}>{tip}</li>)}</ul> : null}
              </>
              : null}
      </section> : null}
    </div>
    {error ? <p className={styles.error} role="alert">{error}</p> : null}
    <footer className={styles.foot}>
      <Button variant="primary" size="md" busy={sending} onClick={() => { void send() }}>提交审核</Button>
      <Button variant="secondary" size="md" icon={<Sparkles size={15} aria-hidden />} busy={checking} disabled={sending} onClick={() => { void checkDraft() }}>AI 检查</Button>
      <span className={styles.status}>{status === 'saving' ? '保存中…' : status === 'saved' ? '已保存草稿' : status === 'error' ? '保存失败' : ''}</span>
    </footer>
  </section>
}
