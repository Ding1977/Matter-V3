import clsx from 'clsx'
import { useEffect, useRef, useState } from 'react'
import { FileClock, ListChecks, MailCheck, RefreshCw, ShieldAlert } from 'lucide-react'
import type { MailApi } from '../contract/api.ts'
import { draftPreview, type DraftPreview } from '../../domain/preview.ts'
import { addresses, bytes, copy, errorText, isConflict, stamp, who } from '../domain/format.ts'
import {
  Button, ConfirmDialog, Empty, Field, InlineNote, Input, Notify, Panel, Spinner, State, useBusyReport, type ConfirmState,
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
const recipientLabel: Record<string, string> = { accepted: 'SMTP 已接收（DATA 2xx）', rejected: 'SMTP 已拒绝', not_sent: '尚未发送', uncertain: '不确定' }

/** Render the same HTML that the send composer will produce, inside a script-less sandbox. */
function EmailPreview({ preview, title }: { preview: DraftPreview; title: string }) {
  if (preview.empty) return <p className={ui.muted}>（空正文）</p>
  return <iframe className={styles.bodyPreview} sandbox="" srcDoc={preview.html} title={title} />
}

export function Review({ api, initialRequest, onBusy }: { api: MailApi; initialRequest?: string; onBusy?: (busy: boolean) => void }) {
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
  useEffect(() => { alive.current = true; return () => { alive.current = false; epoch.current++ } }, [])
  useBusyReport(onBusy, !!busy && busy !== '刷新状态' && busy !== '读取原草稿')
  const setBusy = (label: string) => { busyRef.current = label; if (alive.current) setBusyState(label) }
  const setSelectedId = (id: string) => { selectedRef.current = id; if (alive.current) setSelectedIdState(id) }
  const selected = requests.find(r => r.id === selectedId) || null
  const job = selected?.jobId ? jobs[selected.jobId] : undefined

  const fetchJob = async (jobId: string, token: number): Promise<void> => {
    try {
      const fetched: Job = await api('delivery/get', { jobId })
      if (!alive.current || token !== epoch.current || !fetched?.id) return
      jobsRef.current = { ...jobsRef.current, [fetched.id]: fetched }
      setJobs(jobsRef.current)
    } catch (e) { if (alive.current && token === epoch.current) setError(errorText(e)) }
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
    } catch (e) { if (alive.current && token === epoch.current) setError(errorText(e)); return '' }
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
        const conflict = `${errorText(e)} 已重新从宿主读取状态；请重新核对冻结内容和版本。`
        setError(conflict)
        await load(selectedRef.current, token)
        if (alive.current && token === epoch.current) setError(conflict)
      } else setError(errorText(e))
    } finally { if (alive.current && token === epoch.current) setBusy('') }
  }

  const readDraft = async (value: Request, token: number): Promise<void> => {
    try { const result = await api('drafts/get', { draftId: value.draftId }); if (alive.current && token === epoch.current) setDraft(result) }
    catch (e) { if (alive.current && token === epoch.current) setError(errorText(e)) }
  }
  const openDraft = async () => {
    const value = selected; if (!value || busyRef.current) return
    const token = epoch.current
    setBusy('读取原草稿')
    setError('')
    try { await readDraft(value, token) }
    finally { if (alive.current && token === epoch.current) setBusy('') }
  }

  const confirmSelected = async () => {
    const value = selected
    if (!value || busyRef.current || value.status !== 'pending' || !value.snapshot || value.requestedBy !== 'user') return
    await task('确认入队', async token => {
      const result: Request = await api('send/confirm', { requestId: value.id, expectedRevision: value.revision, expectedDigest: value.digest })
      if (!alive.current || token !== epoch.current) return
      requestsRef.current = requestsRef.current.map(r => r.id === result.id ? result : r)
      setRequests(requestsRef.current)
      setDraft(null)
      if (result.jobId) await fetchJob(result.jobId, token)
      if (alive.current && token === epoch.current) await load(result.id, token)
    }, '已确认并建立投递任务；此时尚未发送。只有明确点击「立即投递排队邮件」才会连接 SMTP。')
  }
  const refreshJob = async () => {
    const value = selected; if (!value?.jobId || busyRef.current) return
    const token = ++epoch.current
    setBusy('刷新状态'); setError(''); setNotice('')
    try { await fetchJob(value.jobId, token); if (alive.current && token === epoch.current) await load(value.id, token) }
    finally { if (alive.current && token === epoch.current) setBusy('') }
  }
  const decline = () => {
    const value = selected; if (!value || busyRef.current) return
    setConfirm({ title: '拒绝请求', body: '拒绝这份发送请求？此操作不会发送邮件。', label: '拒绝请求', danger: true, run: async () => {
      await task('拒绝请求', async token => { await api('send/decline', { requestId: value.id }); if (alive.current && token === epoch.current) await load(value.id, token) }, '发送请求已拒绝，不会进入投递队列。')
    } })
  }
  const queue = () => {
    if (busyRef.current) return
    const count = Number(queueLimit)
    if (!queueLimit.trim() || !Number.isInteger(count) || count < 1 || count > 20) { setError('每次投递数量必须是 1–20 的整数。'); return }
    setConfirm({ title: '真实连接并投递', body: '这会立即连接真实 SMTP 服务器，投递已确认的排队邮件；宿主也可能按既有规则重试部分失败任务。未确认的草稿不会发送。继续吗？', label: '投递排队邮件', danger: true, run: async () => {
      await task('投递排队邮件', async token => {
        const results = await api('queue/run', { limit: count })
        if (!alive.current) return
        setRanJobs(Array.isArray(results) ? results : [])
        if (token === epoch.current) await load('', token)
      }, '本次投递尝试已结束。请逐封核对下面的投递证据；「结果不明」需由你人工确认，界面不会自动重试。')
    } })
  }
  const reconcile = (outcome: 'sent' | 'failed') => {
    const value = selected; if (!value?.jobId || busyRef.current) return
    const jobId = value.jobId
    const label = outcome === 'sent' ? '已在邮箱发件箱或服务商核对，确认这封邮件实际已送达（或已被服务端接收）' : '已在邮箱发件箱或服务商核对，确认这封邮件没有送出'
    setConfirm({ title: '记录人工核对', body: `仅记录人工核对的结果，不会发送或重发邮件。\n\n${label}。\n\n此结果来自你的确认，不是服务器回执。继续记录吗？`, label: '记录人工核对', danger: outcome === 'failed', run: async () => {
      await task('记录人工核对', async token => {
        await api('send/resolve-unknown', { jobId, outcome })
        if (!alive.current || token !== epoch.current) return
        await fetchJob(jobId, token)
        if (alive.current && token === epoch.current) await load(value.id, token)
      }, outcome === 'sent' ? '已由你人工记录为送达；这不是服务器验证的送达回执。' : '已由你人工记录为未送达；界面不会自动重发，请自行核实后再决定是否创建新的草稿。')
    } })
  }

  const snap = selected?.snapshot
  const snapPreview = snap ? draftPreview(snap.blocks, snap.body, snap.subject) : null
  const evidence = selected?.jobId ? <Panel title="投递证据" id="mail-delivery-title" aside={<Button variant="secondary" size="sm" icon={<RefreshCw size={14} aria-hidden />} busy={busy === '刷新状态'} disabled={!!busy} onClick={() => { void refreshJob() }}>刷新此任务</Button>}>
    {!job ? <Spinner label="正在读取投递任务…" /> : <div className={styles.evidence}>
      <div className={styles.evidenceHead}>
        <span className={styles.evidenceTitle}>{`任务 ${job.id}`}</span>
        <State status={job.status} />
        <span className={styles.evidenceMeta}>{`尝试 ${job.attempts ?? 0} 次 · 更新 ${stamp(job.updatedAt)}`}</span>
      </div>
      {job.rfcMessageId ? <p className={clsx(ui.mono, ui.wrap)}>{`邮件标识：${job.rfcMessageId}`}</p> : null}
      {job.errorCode || job.lastError ? <InlineNote tone="error">{`失败原因${job.errorCode ? `（${job.errorCode}）` : ''}：${copy(job.lastError) || '未提供说明'}`}</InlineNote> : null}
      {job.recipientResults?.length
        ? <ul className={styles.plainList}>{job.recipientResults.map((r, i) => <li key={`${r.address}-${i}`}>
          <div className={styles.recipientAddress}>{r.address}</div>
          <div className={styles.recipientLabel}>{recipientLabel[r.status] || r.status}</div>
        </li>)}</ul>
        : <p className={ui.muted}>尚无逐收件人证据。</p>}
      {job.outcomeSource === 'owner' ? <InlineNote tone="warning">此最终结果为人工记录，不是服务器回执。</InlineNote> : null}
      {job.outcomeSource === 'smtp' ? <p className={ui.muted}>此结果由宿主记录的 SMTP 证据给出。</p> : null}
      {job.status === 'unknown' ? <div className={styles.dangerPanel}>
        <p className={styles.dangerTitle}><ShieldAlert size={16} aria-hidden />需要人工核对：服务器可能已接收，也可能没有送出</p>
        <p className={styles.dangerText}>先到真实邮箱的发件箱、已发送或服务商后台查证。界面不会自动重发，也不会替你猜测。只在核对后记录实际结果。</p>
        <div className={ui.actions}>
          <Button variant="secondary" size="sm" busy={busy === '记录人工核对'} disabled={!!busy} onClick={() => reconcile('sent')}>我已核对送达：仅记录为已送达</Button>
          <Button variant="danger" size="sm" busy={busy === '记录人工核对'} disabled={!!busy} onClick={() => reconcile('failed')}>我已核对未送达：仅记录未送达</Button>
        </div>
      </div> : null}
      {job.status === 'sent' ? <p className={ui.muted}>当前任务已记录送达证据；仍建议在真实邮箱确认。</p> : null}
    </div>}
  </Panel> : null

  const detail = selected ? <div className={styles.detail}>
    <div className={styles.detailHead}>
      <div className={ui.min0}>
        <h3 className={styles.detailTitle}>{snap?.subject || '（无主题）'}</h3>
        <p className={styles.detailMeta}>{`请求 ${selected.id} · 修订 ${selected.revision} · 草稿 ${selected.draftId}`}</p>
      </div>
      <State status={selected.status} />
    </div>
    {selected.digest ? <p className={styles.detailMeta}>{`宿主摘要标识：${selected.digest} · 请求时间 ${stamp(selected.createdAt)}`}</p> : null}
    {selected.status === 'pending' ? <InlineNote tone="warning">请逐项核对以下冻结内容。助手不能确认发送；你确认后只会建立投递任务。</InlineNote> : null}
    {snap ? <div>
      <dl className={styles.facts}>
        <div><dt>发件人</dt><dd>{who(snap.from)}</dd></div>
        <div><dt>收件人</dt><dd>{addresses(snap.to) || '（无）'}</dd></div>
        <div><dt>抄送</dt><dd>{addresses(snap.cc) || '（无）'}</dd></div>
        <div><dt>密送</dt><dd>{addresses(snap.bcc) || '（无）'}</dd></div>
      </dl>
      <h4 className={styles.sectionLabel}>主题</h4>
      <p className={styles.frozenSubject}>{snap.subject || '（无主题）'}</p>
      <h4 className={styles.sectionLabel}>正文（HTML 预览）</h4>
      {snapPreview ? <EmailPreview preview={snapPreview} title="冻结正文渲染预览" /> : null}
      <h4 className={styles.sectionLabel}>{`附件（${snap.attachments?.length || 0}）`}</h4>
      {snap.attachments?.length
        ? <ul className={styles.plainList}>{snap.attachments.map(a => <li key={a.id}>
          <div className={ui.wrap}>{`${a.filename} · ${a.contentType} · ${bytes(a.size)}`}</div>
          <div className={clsx(ui.mono, ui.wrap, ui.muted)}>{`SHA-256 ${a.sha256}`}</div>
        </li>)}</ul>
        : <p className={ui.muted}>没有附件。</p>}
    </div> : <InlineNote tone="warning">宿主没有返回冻结快照；请不要确认或据此判断邮件内容。</InlineNote>}
    <div className={ui.actions}>
      {selected.status === 'pending' ? <Button variant="primary" size="sm" icon={<MailCheck size={15} aria-hidden />} busy={busy === '确认入队'} disabled={!!busy || !snap || selected.requestedBy !== 'user'} onClick={() => { void confirmSelected() }} title="校验当前显示的请求编号、修订和摘要，不发送邮件">核对无误，确认入队（尚未发送）</Button> : null}
      {selected.status === 'pending' ? <Button variant="dangerGhost" size="sm" icon={<ShieldAlert size={15} aria-hidden />} busy={busy === '拒绝请求'} disabled={!!busy} onClick={decline}>拒绝此请求</Button> : null}
      <Button variant="secondary" size="sm" icon={<FileClock size={15} aria-hidden />} busy={busy === '读取原草稿'} disabled={!!busy} onClick={() => { void openDraft() }}>查看当前草稿</Button>
    </div>
    {draft ? <section className={styles.subPanel} aria-labelledby="mail-original-draft-title">
      <div className={styles.subPanelHead}>
        <h4 id="mail-original-draft-title" className={styles.subPanelTitle}>当前草稿（可能与冻结快照不同）</h4>
        <Button variant="ghost" size="sm" onClick={() => setDraft(null)}>收起</Button>
      </div>
      <p className={ui.muted}>{`当前版本 ${draft.revision} · 状态 ${draft.state}。此区域不是审核对象。`}</p>
      <p className={styles.frozenSubject}>{draft.subject || '（无主题）'}</p>
      <h4 className={styles.sectionLabel}>当前草稿正文（HTML 预览）</h4>
      <EmailPreview preview={draftPreview(draft.blocks, draft.body, draft.subject)} title="当前草稿正文渲染预览" />
    </section> : null}
    {evidence}
    {selected.failure ? <InlineNote tone="warning">{`宿主记录：${copy(selected.failure)}`}</InlineNote> : null}
  </div> : <Empty>从左侧选择一个请求。</Empty>

  return <div className={styles.root}>
    <Notify error={error} notice={notice} onClose={() => { setError(''); setNotice('') }} />
    <div className={styles.toolbar}>
      <p className={styles.intro}>审核只针对宿主返回的冻结快照。确认不等于发送；真实投递必须由你另行启动。</p>
      <Button variant="secondary" size="sm" icon={<RefreshCw size={15} aria-hidden />} busy={loading} disabled={!!busy} onClick={() => { setError(''); setNotice(''); void load() }}>刷新状态</Button>
    </div>
    <section className={clsx(ui.card)} aria-labelledby="mail-queue-title">
      <div className={ui.cardHead}>
        <div className={styles.queueTitleBlock}>
          <h2 id="mail-queue-title" className={ui.cardTitle}>排队投递</h2>
          <p className={styles.queueSub}>真实网络 · 可能连接真实 SMTP 服务器</p>
        </div>
        <ListChecks size={20} aria-hidden className={styles.queueIcon} />
      </div>
      <p className={styles.queueHelp}>只把已明确确认的请求送入队列。这里不会自动运行；队列可能处理既有重试任务。</p>
      <div className={styles.queueControls}>
        <Field className={styles.queueField} label="本次最多处理几封"><Input type="number" min={1} max={20} value={queueLimit} onChange={e => setQueueLimit(e.currentTarget.value)} autoComplete="off" /></Field>
        <Button variant="primary" size="md" icon={<MailCheck size={15} aria-hidden />} busy={busy === '投递排队邮件'} disabled={!!busy} onClick={queue}>立即投递排队邮件</Button>
      </div>
      {ranJobs.length ? <div className={styles.ranJobs}>
        <p className={styles.ranTitle}>本次返回的投递任务</p>
        <ul className={styles.ranList}>{ranJobs.map(j => <li key={j.id} className={styles.ranItem}>
          <div className={styles.rowMeta}><State status={j.status} /></div>
          <span className={ui.wrap}>{`${j.recipients?.join(', ') || j.id} · 尝试 ${j.attempts ?? 0} 次`}</span>
          {j.lastError ? <p className={styles.errorText}>{copy(j.lastError)}</p> : null}
        </li>)}</ul>
      </div> : null}
    </section>
    {loading && !requests.length ? <Spinner label="正在读取发送请求…" /> : null}
    {!loading && !requests.length ? <Empty>还没有发送请求。请先到「草稿」按已保存版本请求审核。</Empty> : null}
    <div className={styles.masterDetail}>
      <Panel title="发送请求" id="mail-review-list-title">
        <ul className={styles.rows} aria-label="发送请求列表">{requests.map(item => <li key={item.id}>
          <button type="button" className={styles.rowItem} aria-current={selectedId === item.id || undefined} disabled={!!busy} onClick={() => select(item.id)}>
            <span className={styles.rowTitle}>{item.snapshot?.subject || '（无主题）'}</span>
            <span className={styles.rowSub}>{addresses(item.snapshot?.to) || '（无收件人）'}</span>
            <span className={styles.rowMeta}><State status={item.status} /><small>{`${item.requestedBy === 'agent' ? '助手请求' : '你的请求'} · v${item.revision} · ${stamp(item.createdAt)}`}</small></span>
          </button>
        </li>)}</ul>
      </Panel>
      <div>{detail}</div>
    </div>
    <ConfirmDialog state={confirm} busy={confirmBusy} onConfirm={beginConfirm} onCancel={() => { if (!confirmBusy) setConfirm(null) }} />
    {busy && !confirm ? <span className={ui.srOnly} role="status">{busy}</span> : null}
  </div>
}
export default Review
