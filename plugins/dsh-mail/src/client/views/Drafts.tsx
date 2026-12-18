import clsx from 'clsx'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { FilePlus2, RefreshCw, Send, Trash2 } from 'lucide-react'
import type { MailApi } from '../contract/api.ts'
import { addresses, bytes, errorText, fileToBase64, isConflict, rid, splitAddressList, who } from '../domain/format.ts'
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
  const accountRef = useRef(accounts)
  accountRef.current = accounts
  useEffect(() => { alive.current = true; return () => { alive.current = false; epoch.current++ } }, [])
  useEffect(() => { if (!fresh.accountId && accounts[0]?.id) setFresh(old => ({ ...old, accountId: accounts[0]?.id || '' })) }, [accounts, fresh.accountId])
  // Saving, creating, requesting review, and attachment changes block closing. Reads and the explicit discard-and-reload are interruptible.
  useBusyReport(onBusy, !!busy && busy !== '重新载入草稿')

  const setBusy = (label: string) => { busyRef.current = label; if (alive.current) setBusyState(label) }
  const adoptValue = (value: Draft) => { draftRef.current = value; setDraftState(value); setEditState(adopt(value)); dirtyRef.current = false; setDirty(false) }

  const refreshList = async (): Promise<void> => {
    if (alive.current) setLoading(true)
    try { const page = await api('drafts/list', { limit: 50 }); if (alive.current) setDrafts(Array.isArray(page?.items) ? page.items : []) }
    catch (e) { if (alive.current) setError(errorText(e)) }
    finally { if (alive.current) setLoading(false) }
  }
  useEffect(() => {
    // This loader owns only the list, never the editor or a typed draft.
    api('drafts/list', { limit: 50 }).then(page => { if (alive.current) setDrafts(Array.isArray(page?.items) ? page.items : []) })
      .catch(e => { if (alive.current) setError(errorText(e)) }).finally(() => { if (alive.current) setLoading(false) })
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
      setError(isConflict(e) ? `${errorText(e)} 草稿版本已变化；请点击「重新载入草稿」后再编辑或审核。` : errorText(e))
    } finally { if (alive.current && token === epoch.current) setBusy('') }
  }
  // A list refresh is separate from typed text. Dropping old-response ownership must not erase input either.
  const reloadOwned = async (token: number) => {
    try { const page = await api('drafts/list', { limit: 50 }); if (alive.current && token === epoch.current) setDrafts(Array.isArray(page?.items) ? page.items : []) }
    catch (e) { if (alive.current && token === epoch.current) setError(errorText(e)) }
    finally { if (alive.current && token === epoch.current) setLoading(false) }
  }

  const create = async (event: FormEvent) => {
    event.preventDefault()
    if (busyRef.current) return
    if (!fresh.accountId) { setError('请先添加一个邮箱账户。'); return }
    const chosenAccount = fresh.accountId
    await task('创建草稿', async () => {
      const created: Draft = await api('drafts/create', { accountId: chosenAccount, kind: 'new', to: splitAddressList(fresh.to), subject: fresh.subject, body: fresh.body, requestId: rid() })
      if (!alive.current) return
      draftRef.current = created; setDraftState(created); setEditState(adopt(created)); dirtyRef.current = false; setDirty(false); setFresh({ accountId: chosenAccount, to: '', subject: '', body: '' })
      await reloadOwned(epoch.current)
    }, '草稿已保存到宿主。')
  }

  const save = async () => {
    const value = draftRef.current
    if (!value || busyRef.current) return
    if (!splitAddressList(edit.to).length) { setError('至少需要一位收件人。'); return }
    await task('保存草稿', async () => {
      const updated: Draft = await api('drafts/update', { draftId: value.id, expectedRevision: value.revision, to: splitAddressList(edit.to), cc: splitAddressList(edit.cc), bcc: splitAddressList(edit.bcc), subject: edit.subject, body: edit.body, requestId: rid() })
      if (!alive.current) return
      adoptValue(updated)
      await reloadOwned(epoch.current)
    }, '草稿已保存；版本已更新。')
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
      setConfirm({ title: '重新载入草稿？', body: '未保存的修改将被宿主当前版本替换。此操作不会保存或发送邮件。', label: '放弃修改并重新载入', danger: true, run: async () => { await task('重新载入草稿', reload) } })
    } else { await task('重新载入草稿', reload) }
  }

  const select = async (id: string) => {
    const token = ++epoch.current
    busyRef.current = '打开草稿'; setError(''); setNotice('')
    try {
      const current: Draft = await api('drafts/get', { draftId: id })
      if (alive.current && token === epoch.current && current?.id === id) { adoptValue(current); setExpanded(true) }
    } catch (e) { if (alive.current && token === epoch.current) setError(errorText(e)) }
    finally { if (alive.current && token === epoch.current) { busyRef.current = ''; setBusy('') } }
  }
  const pick = (id: string) => {
    if (busyRef.current || id === draftRef.current?.id) return
    if (dirtyRef.current) {
      setConfirm({ title: '放弃未保存的修改？', body: '当前草稿还有未保存的修改。打开另一份草稿会放弃这些修改；原草稿不会被覆盖。', label: '放弃修改并打开', danger: true, run: () => select(id) })
      return
    }
    void select(id)
  }

  const askReview = async (value: Draft | null) => {
    if (!value || busyRef.current) return
    await task('请求审核', async () => {
      const request = await api('send/request', { draftId: value.id, expectedRevision: value.revision, requestId: rid() })
      if (alive.current && request) { setNotice(`已创建审核请求 ${request.id}。切到「发送审核」查看冻结内容并明确确认；现在尚未入队或发送。`); onMutate('review', request.id) }
    })
  }

  const afterMutation = async (updated: Draft | null) => {
    if (updated && typeof updated === 'object') adoptValue(updated)
    await reloadOwned(epoch.current)
  }
  const removeAttachment = (attachmentId: string) => {
    const value = draftRef.current
    if (!value || busyRef.current) return
    setConfirm({ title: '移除附件', body: '从此草稿移除这个附件？', label: '移除附件', danger: true, run: async () => {
      try {
        await task('移除附件', async () => {
          const updated: Draft = await api('drafts/attachment-remove', { draftId: value.id, attachmentId, expectedRevision: value.revision })
          if (!alive.current) return
          await afterMutation(updated)
        }, '附件已移除。')
      } finally { if (alive.current) { setConfirmBusyState(false); setConfirm(null) } }
    } })
  }

  const upload = async (file: File | undefined) => {
    const value = draftRef.current
    if (!file || !value || busyRef.current) return
    const clear = () => { if (fileRef.current) fileRef.current.value = '' }
    try {
      if (file.size === 0) { setError('不能添加空文件。'); setNotice(''); return }
      const rawLimit = accountRef.current.find(a => a.id === value.accountId)?.maxAttachmentBytes
      const rawRequest = accountRef.current.find(a => a.id === value.accountId)?.maxRequestBytes
      const sizeLimit = typeof rawLimit === 'number' && Number.isFinite(rawLimit) && rawLimit > 0 ? rawLimit : 33554432
      const requestLimit = typeof rawRequest === 'number' && Number.isFinite(rawRequest) && rawRequest > 0 ? rawRequest : 1048576
      const canUpload = file.size + Math.ceil(file.size / 3) * 4 + 1024 <= Math.min(requestLimit, sizeLimit)
      if (!canUpload) {
        setNotice(''); setError(`文件 ${bytes(file.size)} 超过本次可上传范围（${bytes(Math.min(requestLimit, sizeLimit))}，并需预留编码与请求开销）。未提交任何字节；请先缩小文件或在宿主部署配置允许时调高上限。`); return
      }
      await task('添加附件', async () => {
        // Read the exact owned revision only after the encoding boundary; no bytes leave on read failure.
        const dataBase64 = await fileToBase64(file)
        const updated: Draft = await api('drafts/attachment-add', { draftId: value.id, expectedRevision: value.revision, filename: file.name, contentType: file.type || 'application/octet-stream', dataBase64 })
        if (!alive.current) return
        await afterMutation(updated)
      }, '附件已保存到草稿。')
    } catch (e) { if (alive.current) setError(errorText(e)) }
    finally { clear() }
  }

  const readOnly = !!busy || draft?.state !== 'open'
  const list = loading && !drafts.length
    ? <Spinner label="正在读取草稿…" />
    : drafts.length === 0
      ? <Empty>还没有草稿。</Empty>
      : <ul className={styles.rows} aria-label="草稿列表">{drafts.map(item => <li key={item.id}>
        <button type="button" className={styles.rowItem} aria-current={draft?.id === item.id || undefined} disabled={!!busy} onClick={() => { void pick(item.id) }}>
          <span className={styles.rowTitle}>{item.subject || '（无标题）'}</span>
          <span className={styles.rowSub}>{addresses(item.to) || '（无收件人）'}</span>
          <span className={styles.rowMeta}><State status={item.state} /><small>{`v${item.revision} · ${item.createdBy === 'agent' ? '助手' : '你'}`}</small></span>
        </button>
      </li>)}</ul>

  return <div className={styles.root}>
    <Notify error={error} notice={notice} onClose={() => { setError(''); setNotice('') }} />
    <div className={styles.toolbar}>
      <p className={styles.intro}>先保存草稿，再请求审核。保存不会发送邮件。</p>
      <Button variant="secondary" size="sm" icon={<RefreshCw size={15} aria-hidden />} busy={loading} disabled={!!busy} onClick={() => { setError(''); setNotice(''); void refreshList() }}>刷新草稿</Button>
    </div>
    <details className={clsx(ui.card, styles.newDraft)} open={expanded} onToggle={e => { if (alive.current) setExpanded(e.currentTarget.open) }}>
      <summary className={styles.newDraftSummary}><FilePlus2 size={16} aria-hidden /><span>新建草稿</span></summary>
      <div className={styles.newDraftBody}>
        {accounts.length === 0 ? <Empty>请先在「账户」添加邮箱账户。</Empty>
          : <form onSubmit={create} className={ui.form}>
            <div className={ui.formGrid}>
              <Field label="发件账户"><Select value={fresh.accountId} onChange={e => { const accountId = e.currentTarget.value; setFresh(old => ({ ...old, accountId })) }}>
                {accounts.map(a => <option key={a.id} value={a.id}>{`${a.email}${a.displayName ? ' · ' + a.displayName : ''}`}</option>)}
              </Select></Field>
              <Field label="收件人" hint="多个地址用逗号分隔。"><Input value={fresh.to} onChange={e => { const to = e.currentTarget.value; setFresh(old => ({ ...old, to })) }} autoComplete="off" spellCheck={false} /></Field>
            </div>
            <Field label="主题"><Input value={fresh.subject} onChange={e => { const subject = e.currentTarget.value; setFresh(old => ({ ...old, subject })) }} maxLength={998} autoComplete="off" /></Field>
            <Field label="正文（纯文本）"><TextArea rows={7} value={fresh.body} onChange={e => { const body = e.currentTarget.value; setFresh(old => ({ ...old, body })) }} maxLength={500000} /></Field>
            <div className={ui.actions}><Submit busy={busy === '创建草稿'} disabled={!!busy} icon={<FilePlus2 size={15} aria-hidden />}>保存为新草稿</Submit></div>
          </form>}
      </div>
    </details>
    <div className={styles.masterDetail}>
      <Panel title="草稿列表" id="mail-drafts-list-title">{list}</Panel>
      <div className={styles.detail}>
        {!draft ? <Empty>从左侧选择草稿，或新建一封。</Empty> : <>
          <div className={styles.editorHead}>
            <div className={ui.min0}>
              <h2 className={styles.editorTitle}>{edit.subject || '编辑草稿'}</h2>
              <p className={styles.editorMeta}>{`版本 ${draft.revision} · ${draft.createdBy === 'agent' ? '助手创建' : '你创建'} · 发件 ${who(draft.from) || '—'}`}</p>
            </div>
            <State status={draft.state} />
          </div>
          <fieldset disabled={!!busy || draft.state !== 'open'} className={styles.fieldset}>
            <legend className={ui.srOnly}>草稿正文</legend>
            <div className={ui.form}>
              <div className={ui.formGridThree}>
                <Field label="收件人"><Input value={edit.to} onChange={e => { const to = e.currentTarget.value; changeEdit({ ...edit, to }) }} autoComplete="off" spellCheck={false} /></Field>
                <Field label="抄送"><Input value={edit.cc} onChange={e => { const cc = e.currentTarget.value; changeEdit({ ...edit, cc }) }} autoComplete="off" spellCheck={false} /></Field>
                <Field label="密送"><Input value={edit.bcc} onChange={e => { const bcc = e.currentTarget.value; changeEdit({ ...edit, bcc }) }} autoComplete="off" spellCheck={false} /></Field>
              </div>
              <Field label="主题"><Input value={edit.subject} onChange={e => { const subject = e.currentTarget.value; changeEdit({ ...edit, subject }) }} maxLength={998} autoComplete="off" readOnly={readOnly} /></Field>
              <Field label="正文（纯文本）"><TextArea rows={10} value={edit.body} onChange={e => { const body = e.currentTarget.value; changeEdit({ ...edit, body }) }} maxLength={500000} readOnly={readOnly} /></Field>
            </div>
          </fieldset>
          {draft.state !== 'open' ? <InlineNote tone="warning">此草稿已有发送记录，不能再编辑。你仍可查看内容或到「发送审核」核对投递状态。</InlineNote> : null}
          <div className={ui.actions}>
            <Button variant="primary" busy={busy === '保存草稿'} disabled={readOnly || !dirty} icon={<FilePlus2 size={15} aria-hidden />} onClick={() => { void save() }}>保存修改</Button>
            <Button variant="secondary" icon={<RefreshCw size={15} aria-hidden />} busy={busy === '重新载入草稿'} disabled={!!busy} onClick={() => { void reloadDraft() }}>重新载入草稿</Button>
            <Button variant="secondary" icon={<Send size={15} aria-hidden />} busy={busy === '请求审核'} disabled={readOnly} title="提交当前已保存的草稿版本供你核对" onClick={() => { void askReview(draft) }}>按已保存版本请求审核</Button>
          </div>
          <p className={styles.attachmentMeta}>先保存草稿，再请求审核。保存不会发送邮件。</p>
          <section className={styles.attachmentPanel} aria-labelledby="mail-draft-attachments">
            <div className={styles.attachmentHead}>
              <h3 id="mail-draft-attachments" className={styles.attachmentTitle}>附件</h3>
              <p className={styles.attachmentMeta}>仅加入草稿，不会自动发送</p>
            </div>
            {draft.attachments?.length
              ? <ul className={styles.attachmentList}>{draft.attachments.map(a => <li key={a.id} className={styles.attachmentRow}>
                <div className={ui.min0}>
                  <strong className={ui.wrap}>{a.filename}</strong>
                  <div className={styles.attachmentMeta}>{`${a.contentType} · ${bytes(a.size)}`}</div>
                </div>
                <Button variant="dangerGhost" size="sm" icon={<Trash2 size={14} aria-hidden />} disabled={readOnly} busy={busy === '移除附件'} onClick={() => removeAttachment(a.id)}>移除</Button>
              </li>)}</ul>
              : <p className={styles.attachmentMeta}>没有附件。</p>}
            <input ref={fileRef} className={ui.fileInput} type="file" aria-label="选择草稿附件" disabled={readOnly} onChange={e => { void upload(e.target.files?.[0]) }} />
            <p className={styles.attachmentHelp}>附件从浏览器读取并上传，大小受宿主请求上限与邮件设置限制；失败不会截断文件。</p>
          </section>
        </>}
      </div>
    </div>
    <ConfirmDialog state={confirm} busy={confirmBusy} onConfirm={beginConfirm} onCancel={() => { if (!confirmBusy) setConfirm(null) }} />
    {busy && !confirm ? <span className={ui.srOnly} role="status">{busy}</span> : null}
  </div>
}

export default Drafts
