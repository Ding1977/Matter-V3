import clsx from 'clsx'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { FilePlus2, RefreshCw, Send, Trash2 } from 'lucide-react'
import type { MailApi } from '../contract/api.ts'
import { addresses, bytes, errorText, fileToBase64, isConflict, rid, splitAddressList, who } from '../domain/format.ts'
import { useMailTranslator } from '../domain/i18n.tsx'
import {
  Button, ConfirmDialog, Empty, Field, InlineNote, Input, Notify, Panel, Select, Spinner, State, Submit, TextArea,
  useBusyReport, type ConfirmState,
} from './ui.tsx'
import ui from './ui.module.css'
import styles from './Drafts.module.css'

type DraftAttachment = { id: string; filename: string; contentType: string; size: number }
type Draft = {
  id: string; accountId: string; kind: string; revision: number; state: string; from?: unknown
  to?: unknown; cc?: unknown; bcc?: unknown; subject?: string; body?: string
  attachments?: DraftAttachment[]; createdBy?: string; createdAt?: string; updatedAt?: string
}
type AccountChoice = { id: string; email: string; displayName?: string; maxAttachmentBytes?: unknown; maxRequestBytes?: unknown }
type Edit = { to: string; cc: string; bcc: string; subject: string; body: string }
const BLANK: Edit = { to: '', cc: '', bcc: '', subject: '', body: '' }

function adopt(value: Draft): Edit {
  return { to: addresses(value.to), cc: addresses(value.cc), bcc: addresses(value.bcc), subject: value.subject || '', body: value.body || '' }
}

export function Drafts({ api, accounts, onMutate, onBusy }: { api: MailApi; accounts: AccountChoice[]; onMutate: (next?: string, requestId?: string) => void; onBusy?: (busy: boolean) => void }) {
  const tr = useMailTranslator()
  const [drafts, setDrafts] = useState<Draft[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusyState] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [draft, setDraftState] = useState<Draft | null>(null)
  const [edit, setEditState] = useState<Edit>(BLANK)
  const [fresh, setFresh] = useState({ accountId: '', to: '', subject: '', body: '' })
  const [expanded, setExpanded] = useState(false)
  const [dirty, setDirty] = useState(false)
  const dirtyRef = useRef(false)
  const changeEdit = (next: Edit) => { dirtyRef.current = true; setDirty(true); setEditState(next) }
  const [confirm, setConfirm] = useState<ConfirmState>(null)
  const [confirmBusy, setConfirmBusyState] = useState(false)
  const beginConfirm = () => { if (alive.current) setConfirmBusyState(true); return () => { if (alive.current) { setConfirmBusyState(false); setConfirm(null) } } }
  const fileRef = useRef<HTMLInputElement>(null)
  const alive = useRef(true)
  const busyRef = useRef('')
  const epoch = useRef(0)
  const draftRef = useRef<Draft | null>(null)
  const trRef = useRef(tr)
  trRef.current = tr
  const accountRef = useRef(accounts)
  accountRef.current = accounts
  useEffect(() => { alive.current = true; return () => { alive.current = false; epoch.current++ } }, [])
  useEffect(() => { if (!fresh.accountId && accounts[0]?.id) setFresh(old => ({ ...old, accountId: accounts[0]?.id || '' })) }, [accounts, fresh.accountId])
  // Writes block closing; reads and explicit discard-and-reload are interruptible.
  useBusyReport(onBusy, !!busy && busy !== 'reload')

  const setBusy = (label: string) => { busyRef.current = label; if (alive.current) setBusyState(label) }
  const adoptValue = (value: Draft) => { draftRef.current = value; setDraftState(value); setEditState(adopt(value)); dirtyRef.current = false; setDirty(false) }

  const refreshList = async (): Promise<void> => {
    if (alive.current) setLoading(true)
    try { const page = await api('drafts/list', { limit: 50 }); if (alive.current) setDrafts(Array.isArray(page?.items) ? page.items : []) }
    catch (e) { if (alive.current) setError(errorText(e, trRef.current)) }
    finally { if (alive.current) setLoading(false) }
  }
  useEffect(() => {
    // This loader owns only the list, never the editor or a typed draft.
    api('drafts/list', { limit: 50 }).then(page => { if (alive.current) setDrafts(Array.isArray(page?.items) ? page.items : []) })
      .catch(e => { if (alive.current) setError(errorText(e, trRef.current)) }).finally(() => { if (alive.current) setLoading(false) })
  }, [api])

  const task = async (label: string, fn: () => Promise<void>, success?: string) => {
    if (busyRef.current) return
    const token = ++epoch.current
    setBusy(label)
    setError('')
    setNotice('')
    try {
      await fn()
      if (!alive.current || token !== epoch.current) return
      if (success) setNotice(success)
      onMutate()
    } catch (e) {
      if (!alive.current || token !== epoch.current) return
      setError(isConflict(e) ? tr('drafts.error.conflict', undefined, { message: errorText(e, tr) }) : errorText(e, tr))
    } finally { if (alive.current && token === epoch.current) setBusy('') }
  }
  // A list refresh is separate from typed text. Dropping old-response ownership must not erase input either.
  const reloadOwned = async (token: number) => {
    try { const page = await api('drafts/list', { limit: 50 }); if (alive.current && token === epoch.current) setDrafts(Array.isArray(page?.items) ? page.items : []) }
    catch (e) { if (alive.current && token === epoch.current) setError(errorText(e, trRef.current)) }
    finally { if (alive.current && token === epoch.current) setLoading(false) }
  }

  const create = async (event: FormEvent) => {
    event.preventDefault()
    if (busyRef.current) return
    if (!fresh.accountId) { setError(tr('drafts.error.noAccount')); return }
    const chosenAccount = fresh.accountId
    await task('create', async () => {
      const created: Draft = await api('drafts/create', { accountId: chosenAccount, kind: 'new', to: splitAddressList(fresh.to), subject: fresh.subject, body: fresh.body, requestId: rid() })
      if (!alive.current) return
      draftRef.current = created; setDraftState(created); setEditState(adopt(created)); dirtyRef.current = false; setDirty(false); setFresh({ accountId: chosenAccount, to: '', subject: '', body: '' })
      await reloadOwned(epoch.current)
    }, tr('drafts.notice.created'))
  }

  const save = async () => {
    const value = draftRef.current
    if (!value || busyRef.current) return
    if (!splitAddressList(edit.to).length) { setError(tr('drafts.error.noRecipient')); return }
    await task('save', async () => {
      const updated: Draft = await api('drafts/update', { draftId: value.id, expectedRevision: value.revision, to: splitAddressList(edit.to), cc: splitAddressList(edit.cc), bcc: splitAddressList(edit.bcc), subject: edit.subject, body: edit.body, requestId: rid() })
      if (!alive.current) return
      adoptValue(updated)
      await reloadOwned(epoch.current)
    }, tr('drafts.notice.saved'))
  }

  const reloadDraft = async () => {
    const value = draftRef.current
    if (!value || busyRef.current) return
    const reload = async () => {
      const current: Draft = await api('drafts/get', { draftId: value.id })
      if (!alive.current) return
      adoptValue(current)
      await reloadOwned(epoch.current)
    }
    if (dirtyRef.current) {
      setConfirm({ title: tr('drafts.confirm.reloadTitle'), body: tr('drafts.confirm.reloadBody'), label: tr('drafts.confirm.reloadLabel'), danger: true, run: async () => { await task('reload', reload) } })
    } else { await task('reload', reload) }
  }

  const select = async (id: string) => {
    const token = ++epoch.current
    busyRef.current = 'open'; setError(''); setNotice('')
    try {
      const current: Draft = await api('drafts/get', { draftId: id })
      if (alive.current && token === epoch.current && current?.id === id) { adoptValue(current); setExpanded(true) }
    } catch (e) { if (alive.current && token === epoch.current) setError(errorText(e, trRef.current)) }
    finally { if (alive.current && token === epoch.current) { busyRef.current = ''; setBusy('') } }
  }
  const pick = (id: string) => {
    if (busyRef.current || id === draftRef.current?.id) return
    if (dirtyRef.current) {
      setConfirm({ title: tr('drafts.confirm.discardTitle'), body: tr('drafts.confirm.discardBody'), label: tr('drafts.confirm.discardLabel'), danger: true, run: () => select(id) })
      return
    }
    void select(id)
  }

  const askReview = async (value: Draft | null) => {
    if (!value || busyRef.current) return
    await task('requestReview', async () => {
      const request = await api('send/request', { draftId: value.id, expectedRevision: value.revision, requestId: rid() })
      if (alive.current && request) { setNotice(tr('drafts.notice.requested', undefined, { id: request.id })); onMutate('review', request.id) }
    })
  }

  const afterMutation = async (updated: Draft | null) => {
    if (updated && typeof updated === 'object') adoptValue(updated)
    await reloadOwned(epoch.current)
  }
  const removeAttachment = (attachmentId: string) => {
    const value = draftRef.current
    if (!value || busyRef.current) return
    setConfirm({ title: tr('drafts.confirm.removeAttachmentTitle'), body: tr('drafts.confirm.removeAttachmentBody'), label: tr('drafts.confirm.removeAttachmentLabel'), danger: true, run: async () => {
      try {
        await task('removeAttachment', async () => {
          const updated: Draft = await api('drafts/attachment-remove', { draftId: value.id, attachmentId, expectedRevision: value.revision })
          if (!alive.current) return
          await afterMutation(updated)
        }, tr('drafts.notice.attachmentRemoved'))
      } finally { if (alive.current) { setConfirmBusyState(false); setConfirm(null) } }
    } })
  }

  const upload = async (file: File | undefined) => {
    const value = draftRef.current
    if (!file || !value || busyRef.current) return
    const clear = () => { if (fileRef.current) fileRef.current.value = '' }
    try {
      if (file.size === 0) { setError(tr('drafts.error.emptyFile')); setNotice(''); return }
      const rawLimit = accountRef.current.find(a => a.id === value.accountId)?.maxAttachmentBytes
      const rawRequest = accountRef.current.find(a => a.id === value.accountId)?.maxRequestBytes
      const sizeLimit = typeof rawLimit === 'number' && Number.isFinite(rawLimit) && rawLimit > 0 ? rawLimit : 33554432
      const requestLimit = typeof rawRequest === 'number' && Number.isFinite(rawRequest) && rawRequest > 0 ? rawRequest : 1048576
      const canUpload = file.size + Math.ceil(file.size / 3) * 4 + 1024 <= Math.min(requestLimit, sizeLimit)
      if (!canUpload) {
        setNotice(''); setError(tr('drafts.error.uploadLimit', undefined, { name: file.name, size: bytes(file.size), limit: bytes(Math.min(requestLimit, sizeLimit)) })); return
      }
      await task('upload', async () => {
        // Read the exact owned revision only after the encoding boundary; no bytes leave on read failure.
        const dataBase64 = await fileToBase64(file)
        const updated: Draft = await api('drafts/attachment-add', { draftId: value.id, expectedRevision: value.revision, filename: file.name, contentType: file.type || 'application/octet-stream', dataBase64 })
        if (!alive.current) return
        await afterMutation(updated)
      }, tr('drafts.notice.attachmentAdded'))
    } catch (e) { if (alive.current) setError(errorText(e, trRef.current)) }
    finally { clear() }
  }

  const readOnly = !!busy || draft?.state !== 'open'
  const list = loading && !drafts.length
    ? <Spinner label={tr('drafts.loading')} />
    : drafts.length === 0
      ? <Empty>{tr('drafts.empty')}</Empty>
      : <ul className={styles.rows} aria-label={tr('drafts.listAria')}>{drafts.map(item => <li key={item.id}>
        <button type="button" className={styles.rowItem} aria-current={draft?.id === item.id || undefined} disabled={!!busy} onClick={() => { void pick(item.id) }}>
          <span className={styles.rowTitle}>{item.subject || tr('common.noSubject')}</span>
          <span className={styles.rowSub}>{addresses(item.to) || tr('common.noRecipients')}</span>
          <span className={styles.rowMeta}><State status={item.state} /><small>{tr('drafts.rowMeta', undefined, { revision: item.revision, creator: item.createdBy === 'agent' ? tr('common.assistant') : tr('common.you') })}</small></span>
        </button>
      </li>)}</ul>

  return <div className={styles.root}>
    <Notify error={error} notice={notice} onClose={() => { setError(''); setNotice('') }} />
    <div className={styles.toolbar}>
      <p className={styles.intro}>{tr('drafts.intro')}</p>
      <Button variant="secondary" size="sm" icon={<RefreshCw size={15} aria-hidden />} busy={loading} disabled={!!busy} onClick={() => { setError(''); setNotice(''); void refreshList() }}>{tr('common.refresh')}</Button>
    </div>
    <details className={clsx(ui.card, styles.newDraft)} open={expanded} onToggle={e => { if (alive.current) setExpanded(e.currentTarget.open) }}>
      <summary className={styles.newDraftSummary}><FilePlus2 size={16} aria-hidden /><span>{tr('drafts.new.title')}</span></summary>
      <div className={styles.newDraftBody}>
        {accounts.length === 0 ? <Empty>{tr('drafts.new.noAccount')}</Empty>
          : <form onSubmit={create} className={ui.form}>
            <div className={ui.formGrid}>
              <Field label={tr('drafts.new.account')}><Select value={fresh.accountId} onChange={e => { const accountId = e.currentTarget.value; setFresh(old => ({ ...old, accountId })) }}>
                {accounts.map(a => <option key={a.id} value={a.id}>{`${a.email}${a.displayName ? ' · ' + a.displayName : ''}`}</option>)}
              </Select></Field>
              <Field label={tr('drafts.new.to')} hint={tr('drafts.new.toHint')}><Input value={fresh.to} onChange={e => { const to = e.currentTarget.value; setFresh(old => ({ ...old, to })) }} autoComplete="off" spellCheck={false} /></Field>
            </div>
            <Field label={tr('drafts.new.subject')}><Input value={fresh.subject} onChange={e => { const subject = e.currentTarget.value; setFresh(old => ({ ...old, subject })) }} maxLength={998} autoComplete="off" /></Field>
            <Field label={tr('drafts.new.body')}><TextArea rows={7} value={fresh.body} onChange={e => { const body = e.currentTarget.value; setFresh(old => ({ ...old, body })) }} maxLength={500000} /></Field>
            <div className={ui.actions}><Submit busy={busy === 'create'} disabled={!!busy} icon={<FilePlus2 size={15} aria-hidden />}>{tr('drafts.new.submit')}</Submit></div>
          </form>}
      </div>
    </details>
    <div className={styles.masterDetail}>
      <Panel title={tr('drafts.list.title')} id="mail-drafts-list-title">{list}</Panel>
      <div className={styles.detail}>
        {!draft ? <Empty>{tr('drafts.selectPrompt')}</Empty> : <>
          <div className={styles.editorHead}>
            <div className={ui.min0}>
              <h2 className={styles.editorTitle}>{edit.subject || tr('drafts.editor.titleFallback')}</h2>
              <p className={styles.editorMeta}>{tr('drafts.editor.meta', undefined, { revision: draft.revision, creator: draft.createdBy === 'agent' ? tr('drafts.editor.creatorAgent') : tr('drafts.editor.creatorUser'), from: who(draft.from) || '—' })}</p>
            </div>
            <State status={draft.state} />
          </div>
          <fieldset disabled={!!busy || draft.state !== 'open'} className={styles.fieldset}>
            <legend className={ui.srOnly}>{tr('drafts.editor.body')}</legend>
            <div className={ui.form}>
              <div className={ui.formGridThree}>
                <Field label={tr('drafts.editor.to')}><Input value={edit.to} onChange={e => { const to = e.currentTarget.value; changeEdit({ ...edit, to }) }} autoComplete="off" spellCheck={false} /></Field>
                <Field label={tr('drafts.editor.cc')}><Input value={edit.cc} onChange={e => { const cc = e.currentTarget.value; changeEdit({ ...edit, cc }) }} autoComplete="off" spellCheck={false} /></Field>
                <Field label={tr('drafts.editor.bcc')}><Input value={edit.bcc} onChange={e => { const bcc = e.currentTarget.value; changeEdit({ ...edit, bcc }) }} autoComplete="off" spellCheck={false} /></Field>
              </div>
              <Field label={tr('drafts.editor.subject')}><Input value={edit.subject} onChange={e => { const subject = e.currentTarget.value; changeEdit({ ...edit, subject }) }} maxLength={998} autoComplete="off" readOnly={readOnly} /></Field>
              <Field label={tr('drafts.editor.body')}><TextArea rows={10} value={edit.body} onChange={e => { const body = e.currentTarget.value; changeEdit({ ...edit, body }) }} maxLength={500000} readOnly={readOnly} /></Field>
            </div>
          </fieldset>
          {draft.state !== 'open' ? <InlineNote tone="warning">{tr('drafts.editor.locked')}</InlineNote> : null}
          <div className={ui.actions}>
            <Button variant="primary" busy={busy === 'save'} disabled={readOnly || !dirty} icon={<FilePlus2 size={15} aria-hidden />} onClick={() => { void save() }}>{tr('drafts.editor.save')}</Button>
            <Button variant="secondary" icon={<RefreshCw size={15} aria-hidden />} busy={busy === 'reload'} disabled={!!busy} onClick={() => { void reloadDraft() }}>{tr('drafts.editor.reload')}</Button>
            <Button variant="secondary" icon={<Send size={15} aria-hidden />} busy={busy === 'requestReview'} disabled={readOnly} title={tr('drafts.editor.requestReviewHint')} onClick={() => { void askReview(draft) }}>{tr('drafts.editor.requestReview')}</Button>
          </div>
          <p className={styles.attachmentMeta}>{tr('drafts.editor.saveHint')}</p>
          <section className={styles.attachmentPanel} aria-labelledby="mail-draft-attachments">
            <div className={styles.attachmentHead}>
              <h3 id="mail-draft-attachments" className={styles.attachmentTitle}>{tr('drafts.attachments.title')}</h3>
              <p className={styles.attachmentMeta}>{tr('drafts.attachments.hint')}</p>
            </div>
            {draft.attachments?.length
              ? <ul className={styles.attachmentList}>{draft.attachments.map(a => <li key={a.id} className={styles.attachmentRow}>
                <div className={ui.min0}>
                  <strong className={ui.wrap}>{a.filename}</strong>
                  <div className={styles.attachmentMeta}>{`${a.contentType} · ${bytes(a.size)}`}</div>
                </div>
                <Button variant="dangerGhost" size="sm" icon={<Trash2 size={14} aria-hidden />} disabled={readOnly} busy={busy === 'removeAttachment'} onClick={() => removeAttachment(a.id)}>{tr('drafts.attachments.remove')}</Button>
              </li>)}</ul>
              : <p className={styles.attachmentMeta}>{tr('drafts.attachments.empty')}</p>}
            <input ref={fileRef} className={ui.fileInput} type="file" aria-label={tr('drafts.attachments.fileAria')} disabled={readOnly} onChange={e => { void upload(e.target.files?.[0]) }} />
            <p className={styles.attachmentHelp}>{tr('drafts.attachments.help')}</p>
          </section>
        </>}
      </div>
    </div>
    <ConfirmDialog state={confirm} busy={confirmBusy} onConfirm={beginConfirm} onCancel={() => { if (!confirmBusy) setConfirm(null) }} />
    {busy && !confirm ? <span className={ui.srOnly} role="status">{tr(`drafts.busy.${busy}`)}</span> : null}
  </div>
}

export default Drafts
