import clsx from 'clsx'
import { useEffect, useRef, useState } from 'react'
import { FileClock, ListChecks, MailCheck, RefreshCw, ShieldAlert } from 'lucide-react'
import type { MailApi } from '../contract/api.ts'
import { draftPreview, type DraftPreview } from '../../domain/preview.ts'
import { addresses, bytes, copy, errorText, isConflict, stamp, who } from '../domain/format.ts'
import { useMailTranslator } from '../domain/i18n.tsx'
import {
  Button, ConfirmDialog, Empty, Field, InlineNote, Input, Notify, Panel, ProgressBar, Spinner, State, useBusyReport, type ConfirmState,
} from './ui.tsx'
import ui from './ui.module.css'
import styles from './Review.module.css'

type Request = {
  id: string; draftId: string; revision: number; status: string; digest: string; requestedBy: string
  jobId?: string | null; failure?: string | null; createdAt?: string; updatedAt?: string; snapshot?: Snapshot | null
}
type Snapshot = {
  subject?: string; from?: unknown; to?: unknown; cc?: unknown; bcc?: unknown; body?: unknown; blocks?: unknown
  attachments?: { id: string; filename: string; contentType?: string; size?: number; sha256?: string }[]
}
type Job = {
  id: string; status: string; attempts?: number; updatedAt?: string; rfcMessageId?: string; errorCode?: string | null
  lastError?: string | null; outcomeSource?: string | null; recipients?: string[]
  recipientResults?: { address: string; status: string }[]
}

/** Render the same HTML that the send composer will produce, inside a script-less sandbox with CSP. */
function EmailPreview({ preview, title }: { preview: DraftPreview; title: string }) {
  if (preview.empty) return <p className={ui.muted}>{title}</p>
  return <iframe className={styles.bodyPreview} sandbox="" referrerPolicy="no-referrer" srcDoc={preview.html} title={title} />
}

export function Review({ api, initialRequest, onBusy }: { api: MailApi; initialRequest?: string; onBusy?: (busy: boolean) => void }) {
  const tr = useMailTranslator()
  const [requests, setRequests] = useState<Request[]>([])
  const [selectedId, setSelectedIdState] = useState(initialRequest || '')
  const [jobs, setJobs] = useState<Record<string, Job>>({})
  const [loading, setLoading] = useState(true)
  const [busy, setBusyState] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [draft, setDraft] = useState<{ revision: number; state: string; subject?: string; body?: string; blocks?: unknown } | null>(null)
  const [queueLimit, setQueueLimit] = useState('5')
  const [ranJobs, setRanJobs] = useState<Job[]>([])
  const [confirm, setConfirm] = useState<ConfirmState>(null)
  const [confirmBusy, setConfirmBusy] = useState(false)
  const beginConfirm = () => { if (alive.current) setConfirmBusy(true); return () => { if (alive.current) { setConfirmBusy(false); setConfirm(null) } } }
  const alive = useRef(true)
  const epoch = useRef(0)
  const busyRef = useRef('')
  const selectedRef = useRef('')
  const requestsRef = useRef<Request[]>([])
  const jobsRef = useRef<Record<string, Job>>({})
  const initialRef = useRef(initialRequest)
  initialRef.current = initialRequest
  const trRef = useRef(tr)
  trRef.current = tr
  useEffect(() => { alive.current = true; return () => { alive.current = false; epoch.current++ } }, [])
  useBusyReport(onBusy, !!busy && busy !== 'refresh' && busy !== 'readDraft')
  const setBusy = (label: string) => { busyRef.current = label; if (alive.current) setBusyState(label) }
  const setSelectedId = (id: string) => { selectedRef.current = id; if (alive.current) setSelectedIdState(id) }
  const selected = requests.find(r => r.id === selectedId) || null
  const job = selected?.jobId ? jobs[selected.jobId] : undefined
  const recipientLabel = (status: string): string => {
    switch (status) {
      case 'accepted': return tr('review.recipient.accepted')
      case 'rejected': return tr('review.recipient.rejected')
      case 'not_sent': return tr('review.recipient.notSent')
      case 'uncertain': return tr('review.recipient.uncertain')
      default: return status
    }
  }

  const fetchJob = async (jobId: string, token: number): Promise<void> => {
    try {
      const fetched: Job = await api('delivery/get', { jobId })
      if (!alive.current || token !== epoch.current || !fetched?.id) return
      jobsRef.current = { ...jobsRef.current, [fetched.id]: fetched }
      setJobs(jobsRef.current)
    } catch (e) { if (alive.current && token === epoch.current) setError(errorText(e, trRef.current)) }
  }

  // One loader owns both the list and its default selection. It never refreshes a different request into view.
  const load = async (prefer = '', token = ++epoch.current): Promise<string> => {
    if (alive.current) setLoading(true)
    try {
      const list: Request[] = await api('send/list', {})
      if (!alive.current || token !== epoch.current) return ''
      const rows = Array.isArray(list) ? list : []
      requestsRef.current = rows
      setRequests(rows)
      const wanted = prefer || initialRef.current || selectedRef.current
      const id = wanted && rows.some(r => r.id === wanted) ? wanted : rows.find(r => r.status === 'pending' || r.status === 'unknown')?.id || rows[0]?.id || ''
      setSelectedId(id)
      if (alive.current) setDraft(null)
      const chosen = rows.find(r => r.id === id)
      if (chosen?.jobId) await fetchJob(chosen.jobId, token)
      return id
    } catch (e) { if (alive.current && token === epoch.current) setError(errorText(e, trRef.current)); return '' }
    finally { if (alive.current && token === epoch.current) setLoading(false) }
  }
  useEffect(() => { void load(initialRequest || '') }, [api, initialRequest])
  useEffect(() => { if (initialRequest && requests.some(r => r.id === initialRequest) && selectedId !== initialRequest) select(initialRequest) }, [initialRequest])

  const select = (id: string) => {
    if (busyRef.current || id === selectedRef.current) return
    const token = ++epoch.current
    setSelectedId(id)
    setDraft(null)
    setError('')
    setNotice('')
    void fetchJob(requestsRef.current.find(r => r.id === id)?.jobId || '', token).catch(() => undefined)
  }

  // The task owns one token from start to its final refresh. Its own reloads must not revoke that ownership.
  const task = async (label: string, fn: (token: number) => Promise<void>, success?: string) => {
    if (busyRef.current) return
    const token = ++epoch.current
    setBusy(label)
    setError('')
    setNotice('')
    try { await fn(token); if (!alive.current || token !== epoch.current) return; if (success) setNotice(success) }
    catch (e) {
      if (!alive.current || token !== epoch.current) return
      if (isConflict(e)) {
        const conflict = tr('review.conflictReloaded', undefined, { message: errorText(e, tr) })
        setError(conflict)
        await load(selectedRef.current, token)
        if (alive.current && token === epoch.current) setError(conflict)
      } else setError(errorText(e, tr))
    } finally { if (alive.current && token === epoch.current) setBusy('') }
  }

  const readDraft = async (value: Request, token: number): Promise<void> => {
    try { const result = await api('drafts/get', { draftId: value.draftId }); if (alive.current && token === epoch.current) setDraft(result) }
    catch (e) { if (alive.current && token === epoch.current) setError(errorText(e, tr)) }
  }
  const openDraft = async () => {
    const value = selected; if (!value || busyRef.current) return
    const token = epoch.current
    setBusy('readDraft')
    setError('')
    try { await readDraft(value, token) }
    finally { if (alive.current && token === epoch.current) setBusy('') }
  }

  const confirmSelected = async () => {
    const value = selected
    // Both user and assistant requests are confirmed only by the owner (the Host
    // enforces requireUser); the UI must not hide that confirmation path.
    if (!value || busyRef.current || value.status !== 'pending' || !value.snapshot) return
    await task('confirm', async token => {
      const result: Request = await api('send/confirm', { requestId: value.id, expectedRevision: value.revision, expectedDigest: value.digest })
      if (!alive.current || token !== epoch.current) return
      requestsRef.current = requestsRef.current.map(r => r.id === result.id ? result : r)
      setRequests(requestsRef.current)
      setDraft(null)
      if (result.jobId) await fetchJob(result.jobId, token)
      if (alive.current && token === epoch.current) await load(result.id, token)
    }, tr('review.confirmSuccess'))
  }
  const refreshJob = async () => {
    const value = selected; if (!value?.jobId || busyRef.current) return
    const token = ++epoch.current
    setBusy('refresh'); setError(''); setNotice('')
    try { await fetchJob(value.jobId, token); if (alive.current && token === epoch.current) await load(value.id, token) }
    finally { if (alive.current && token === epoch.current) setBusy('') }
  }
  const decline = () => {
    const value = selected; if (!value || busyRef.current) return
    setConfirm({ title: tr('review.decline.title'), body: tr('review.decline.body'), label: tr('review.decline.label'), danger: true, run: async () => {
      await task('decline', async token => { await api('send/decline', { requestId: value.id }); if (alive.current && token === epoch.current) await load(value.id, token) }, tr('review.decline.success'))
    } })
  }
  const queue = () => {
    if (busyRef.current) return
    const count = Number(queueLimit)
    if (!queueLimit.trim() || !Number.isInteger(count) || count < 1 || count > 20) { setError(tr('review.queue.invalid')); return }
    setConfirm({ title: tr('review.queue.title'), body: tr('review.queue.body'), label: tr('review.queue.label'), danger: true, run: async () => {
      await task('queue', async token => {
        const results = await api('queue/run', { limit: count })
        if (!alive.current) return
        setRanJobs(Array.isArray(results) ? results : [])
        if (token === epoch.current) await load('', token)
      }, tr('review.queue.success'))
    } })
  }
  const reconcile = (outcome: 'sent' | 'failed') => {
    const value = selected; if (!value?.jobId || busyRef.current) return
    const jobId = value.jobId
    const label = outcome === 'sent' ? tr('review.reconcile.body.sent') : tr('review.reconcile.body.failed')
    setConfirm({ title: tr('review.reconcile.title'), body: tr('review.reconcile.confirmBody', undefined, { label }), label: tr('review.reconcile.title'), danger: outcome === 'failed', run: async () => {
      await task('reconcile', async token => {
        await api('send/resolve-unknown', { jobId, outcome })
        if (!alive.current || token !== epoch.current) return
        await fetchJob(jobId, token)
        if (alive.current && token === epoch.current) await load(value.id, token)
      }, outcome === 'sent' ? tr('review.reconcile.success.sent') : tr('review.reconcile.success.failed'))
    } })
  }

  const snap = selected?.snapshot
  const snapPreview = snap ? draftPreview(snap.blocks, snap.body, snap.subject) : null
  const evidence = selected?.jobId ? <Panel title={tr('review.evidence.title')} id="mail-delivery-title" aside={<Button variant="secondary" size="sm" icon={<RefreshCw size={14} aria-hidden />} busy={busy === 'refresh'} disabled={!!busy} onClick={() => { void refreshJob() }}>{tr('review.evidence.refresh')}</Button>}>
    {!job ? <Spinner label={tr('review.evidence.reading')} /> : <div className={styles.evidence}>
      <div className={styles.evidenceHead}>
        <span className={styles.evidenceTitle}>{tr('review.evidence.task', undefined, { id: job.id })}</span>
        <State status={job.status} />
        <span className={styles.evidenceMeta}>{tr('review.evidence.meta', undefined, { attempts: job.attempts ?? 0, updated: stamp(job.updatedAt) })}</span>
      </div>
      {job.rfcMessageId ? <p className={clsx(ui.mono, ui.wrap)}>{tr('review.evidence.messageId', undefined, { id: job.rfcMessageId })}</p> : null}
      {job.errorCode || job.lastError ? <InlineNote tone="error">{tr('review.evidence.failure', undefined, { code: job.errorCode ? ` (${job.errorCode})` : '', reason: copy(job.lastError) || tr('review.evidence.noExplanation') })}</InlineNote> : null}
      {job.recipientResults?.length
        ? <ul className={styles.plainList}>{job.recipientResults.map((r, i) => <li key={`${r.address}-${i}`}>
          <div className={styles.recipientAddress}>{r.address}</div>
          <div className={styles.recipientLabel}>{recipientLabel(r.status)}</div>
        </li>)}</ul>
        : <p className={ui.muted}>{tr('review.evidence.noRecipientEvidence')}</p>}
      {job.outcomeSource === 'owner' ? <InlineNote tone="warning">{tr('review.evidence.ownerNote')}</InlineNote> : null}
      {job.outcomeSource === 'smtp' ? <p className={ui.muted}>{tr('review.evidence.smtpNote')}</p> : null}
      {job.status === 'unknown' ? <div className={styles.dangerPanel}>
        <p className={styles.dangerTitle}><ShieldAlert size={16} aria-hidden />{tr('review.unknown.title')}</p>
        <p className={styles.dangerText}>{tr('review.unknown.text')}</p>
        <div className={ui.actions}>
          <Button variant="secondary" size="sm" busy={busy === 'reconcile'} disabled={!!busy} onClick={() => reconcile('sent')}>{tr('review.unknown.markSent')}</Button>
          <Button variant="danger" size="sm" busy={busy === 'reconcile'} disabled={!!busy} onClick={() => reconcile('failed')}>{tr('review.unknown.markFailed')}</Button>
        </div>
      </div> : null}
      {job.status === 'sent' ? <p className={ui.muted}>{tr('review.evidence.sentNote')}</p> : null}
    </div>}
  </Panel> : null

  const detail = selected ? <div className={styles.detail}>
    <div className={styles.detailHead}>
      <div className={ui.min0}>
        <h3 className={styles.detailTitle}>{snap?.subject || tr('common.noSubject')}</h3>
        <p className={styles.detailMeta}>{tr('review.requestMeta', undefined, { id: selected.id, revision: selected.revision, draftId: selected.draftId })}</p>
      </div>
      <State status={selected.status} />
    </div>
    {selected.digest ? <p className={styles.detailMeta}>{tr('review.digestMeta', undefined, { digest: selected.digest, createdAt: stamp(selected.createdAt) })}</p> : null}
    {selected.status === 'pending' ? <InlineNote tone="warning">{tr('review.pendingNote')}</InlineNote> : null}
    {snap ? <div>
      <dl className={styles.facts}>
        <div><dt>{tr('review.field.from')}</dt><dd>{who(snap.from)}</dd></div>
        <div><dt>{tr('review.field.to')}</dt><dd>{addresses(snap.to) || tr('common.none')}</dd></div>
        <div><dt>{tr('review.field.cc')}</dt><dd>{addresses(snap.cc) || tr('common.none')}</dd></div>
        <div><dt>{tr('review.field.bcc')}</dt><dd>{addresses(snap.bcc) || tr('common.none')}</dd></div>
      </dl>
      <h4 className={styles.sectionLabel}>{tr('review.field.subject')}</h4>
      <p className={styles.frozenSubject}>{snap.subject || tr('common.noSubject')}</p>
      <h4 className={styles.sectionLabel}>{tr('review.bodyPreview')}</h4>
      {snapPreview ? <EmailPreview preview={snapPreview} title={tr('review.emptyBody')} /> : null}
      <h4 className={styles.sectionLabel}>{tr('review.attachmentsCount', undefined, { count: snap.attachments?.length || 0 })}</h4>
      {snap.attachments?.length
        ? <ul className={styles.plainList}>{snap.attachments.map(a => <li key={a.id}>
          <div className={ui.wrap}>{`${a.filename} · ${a.contentType} · ${bytes(a.size)}`}</div>
          <div className={clsx(ui.mono, ui.wrap, ui.muted)}>{`SHA-256 ${a.sha256}`}</div>
        </li>)}</ul>
        : <p className={ui.muted}>{tr('review.noAttachments')}</p>}
    </div> : <InlineNote tone="warning">{tr('review.noSnapshot')}</InlineNote>}
    <div className={ui.actions}>
      {selected.status === 'pending' ? <Button variant="primary" size="sm" icon={<MailCheck size={15} aria-hidden />} busy={busy === 'confirm'} disabled={!!busy || !snap} onClick={() => { void confirmSelected() }} title={tr('review.confirmHint')}>{tr('review.confirmButton')}</Button> : null}
      {selected.status === 'pending' ? <Button variant="dangerGhost" size="sm" icon={<ShieldAlert size={15} aria-hidden />} busy={busy === 'decline'} disabled={!!busy} onClick={decline}>{tr('review.decline.label')}</Button> : null}
      <Button variant="secondary" size="sm" icon={<FileClock size={15} aria-hidden />} busy={busy === 'readDraft'} disabled={!!busy} onClick={() => { void openDraft() }}>{tr('review.openDraft')}</Button>
    </div>
    {draft ? <section className={styles.subPanel} aria-labelledby="mail-original-draft-title">
      <div className={styles.subPanelHead}>
        <h4 id="mail-original-draft-title" className={styles.subPanelTitle}>{tr('review.currentDraft.title')}</h4>
        <Button variant="ghost" size="sm" onClick={() => setDraft(null)}>{tr('common.collapse')}</Button>
      </div>
      <p className={ui.muted}>{tr('review.currentDraft.meta', undefined, { revision: draft.revision, state: draft.state })}</p>
      <p className={styles.frozenSubject}>{draft.subject || tr('common.noSubject')}</p>
      <h4 className={styles.sectionLabel}>{tr('review.currentDraft.body')}</h4>
      <EmailPreview preview={draftPreview(draft.blocks, draft.body, draft.subject)} title={tr('review.currentDraft.bodyPreviewTitle')} />
    </section> : null}
    {evidence}
    {selected.failure ? <InlineNote tone="warning">{tr('review.hostRecord', undefined, { message: copy(selected.failure) })}</InlineNote> : null}
  </div> : <Empty>{tr('review.pickOne')}</Empty>

  return <div className={styles.root}>
    <Notify error={error} notice={notice} onClose={() => { setError(''); setNotice('') }} />
    <div className={styles.toolbar}>
      <p className={styles.intro}>{tr('review.intro')}</p>
      <Button variant="secondary" size="sm" icon={<RefreshCw size={15} aria-hidden />} busy={loading} disabled={!!busy} onClick={() => { setError(''); setNotice(''); void load() }}>{tr('review.refresh')}</Button>
    </div>
    <section className={clsx(ui.card)} aria-labelledby="mail-queue-title">
      <div className={ui.cardHead}>
        <div className={styles.queueTitleBlock}>
          <h2 id="mail-queue-title" className={ui.cardTitle}>{tr('review.queue.titleLabel')}</h2>
          <p className={styles.queueSub}>{tr('review.queue.sub')}</p>
        </div>
        <ListChecks size={20} aria-hidden className={styles.queueIcon} />
      </div>
      <p className={styles.queueHelp}>{tr('review.queue.help')}</p>
      <div className={styles.queueControls}>
        <Field className={styles.queueField} label={tr('review.queue.field')}><Input type="number" min={1} max={20} value={queueLimit} onChange={e => setQueueLimit(e.currentTarget.value)} autoComplete="off" /></Field>
        <Button variant="primary" size="md" icon={<MailCheck size={15} aria-hidden />} busy={busy === 'queue'} disabled={!!busy} onClick={queue}>{tr('review.queue.label')}</Button>
      </div>
      {ranJobs.length ? <div className={styles.ranJobs}>
        <p className={styles.ranTitle}>{tr('review.ran.title')}</p>
        <ul className={styles.ranList}>{ranJobs.map(j => <li key={j.id} className={styles.ranItem}>
          <div className={styles.rowMeta}><State status={j.status} /></div>
          <span className={ui.wrap}>{tr('review.ran.meta', undefined, { target: j.recipients?.join(', ') || j.id, attempts: j.attempts ?? 0 })}</span>
          {j.lastError ? <p className={styles.errorText}>{copy(j.lastError)}</p> : null}
        </li>)}</ul>
      </div> : null}
    </section>
    {loading && !requests.length ? <Spinner label={tr('review.loading')} /> : null}
    {!loading && !requests.length ? <Empty>{tr('review.empty')}</Empty> : null}
    <div className={styles.masterDetail}>
      <Panel title={tr('review.list.title')} id="mail-review-list-title">
        <ul className={styles.rows} aria-label={tr('review.list.aria')}>{requests.map(item => <li key={item.id}>
          <button type="button" className={styles.rowItem} aria-current={selectedId === item.id || undefined} disabled={!!busy} onClick={() => select(item.id)}>
            <span className={styles.rowTitle}>{item.snapshot?.subject || tr('common.noSubject')}</span>
            <span className={styles.rowSub}>{addresses(item.snapshot?.to) || tr('common.noRecipients')}</span>
            <span className={styles.rowMeta}><State status={item.status} /><small>{tr('review.list.rowMeta', undefined, { source: item.requestedBy === 'agent' ? tr('review.list.agentRequest') : tr('review.list.yourRequest'), revision: item.revision, time: stamp(item.createdAt) })}</small></span>
          </button>
        </li>)}</ul>
      </Panel>
      <div>{detail}</div>
    </div>
    <ConfirmDialog state={confirm} busy={confirmBusy} onConfirm={beginConfirm} onCancel={() => { if (!confirmBusy) setConfirm(null) }} />
    {busy && !confirm ? busy === 'refresh' || busy === 'readDraft'
      ? <span className={ui.srOnly} role="status">{tr(`review.action.${busy}`)}</span>
      : <ProgressBar label={tr(`review.action.${busy}`)} /> : null}
  </div>
}
export default Review
