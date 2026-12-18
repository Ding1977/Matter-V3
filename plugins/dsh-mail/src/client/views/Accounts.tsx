import clsx from 'clsx'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { CircleCheck, KeyRound, RefreshCw, ShieldCheck, Trash2, Wifi } from 'lucide-react'
import type { MailApi } from '../contract/api.ts'
import { errorText, isConflict } from '../domain/format.ts'
import {
  Button, Checkbox, ConfirmDialog, Empty, Field, Input, Notify, Spinner, Submit, useBusyReport, type ConfirmState,
} from './ui.tsx'
import ui from './ui.module.css'
import styles from './Accounts.module.css'

type AccountForm = {
  email: string; displayName: string; imapHost: string; imapPort: string; imapSecure: boolean
  smtpHost: string; smtpPort: string; smtpSecure: boolean; imapUsername: string; imapPassword: string
  smtpUsername: string; smtpPassword: string
}

const PROVIDER_PRESETS: { id: string; label: string; imapHost: string; imapPort: string; smtpHost: string; smtpPort: string; note: string }[] = [
  { id: '163', label: '网易 163', imapHost: 'imap.163.com', imapPort: '993', smtpHost: 'smtp.163.com', smtpPort: '465', note: '密码处填客户端授权码，不是登录密码' },
  { id: '126', label: '网易 126', imapHost: 'imap.126.com', imapPort: '993', smtpHost: 'smtp.126.com', smtpPort: '465', note: '密码处填客户端授权码，不是登录密码' },
  { id: 'qq', label: 'QQ 邮箱', imapHost: 'imap.qq.com', imapPort: '993', smtpHost: 'smtp.qq.com', smtpPort: '465', note: '密码处填授权码，不是 QQ 密码' },
  { id: 'gmail', label: 'Gmail', imapHost: 'imap.gmail.com', imapPort: '993', smtpHost: 'smtp.gmail.com', smtpPort: '465', note: '需要应用专用密码，且账号已开启 IMAP' },
  { id: 'icloud', label: 'iCloud', imapHost: 'imap.mail.me.com', imapPort: '993', smtpHost: 'smtp.mail.me.com', smtpPort: '587', note: '需要 App 专用密码' },
]

const EMPTY_ACCOUNT: AccountForm = {
  email: '', displayName: '', imapHost: '', imapPort: '993', imapSecure: true, smtpHost: '', smtpPort: '465', smtpSecure: true,
  imapUsername: '', imapPassword: '', smtpUsername: '', smtpPassword: '',
}
type Grant = { read: boolean; draft: boolean; organize: boolean; trash: boolean }
type AccountView = {
  id: string; email: string; displayName: string; imapHost: string; imapPort: number; imapSecure: boolean
  smtpHost: string; smtpPort: number; smtpSecure: boolean; fromAddress?: string; grant?: Grant
}
const grantFields: [keyof Grant, string][] = [
  ['read', '读取缓存邮件与附件'], ['draft', '创建和编辑草稿'], ['organize', '整理：标记、移动'], ['trash', '移入垃圾箱'],
]

/** Account credentials only live in this component's memory until a successful submit starts. */
export function Accounts({ api, onMutate, active = true, onBusy }: { api: MailApi; onMutate?: () => void; active?: boolean; onBusy?: (busy: boolean) => void }) {
  const [accounts, setAccounts] = useState<AccountView[]>([])
  const [grants, setGrants] = useState<Record<string, Grant>>({})
  const [loading, setLoading] = useState(true)
  const [busy, setBusyState] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [form, setForm] = useState<AccountForm>(EMPTY_ACCOUNT)
  const [provider, setProvider] = useState<{ id: string; label: string } | null>(null)
  const [advanced, setAdvanced] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const providerNote = provider === null ? '' : (PROVIDER_PRESETS.find(p => p.id === provider.id)?.note ?? '')
  const [addOpen, setAddOpen] = useState(false)
  const [confirm, setConfirm] = useState<ConfirmState>(null)
  const [confirmBusy, setConfirmBusyState] = useState(false)
  const setConfirmBusy = (busyState: boolean) => { if (alive.current) setConfirmBusyState(busyState) }
  const beginConfirm = () => { setConfirmBusy(true); return () => { setConfirmBusy(false); setConfirm(null) } }
  const alive = useRef(true)
  const busyRef = useRef('')
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  const setBusy = (label: string) => { busyRef.current = label; if (alive.current) setBusyState(label) }
  const input = (key: keyof AccountForm) => (value: string | boolean) => setForm(old => ({ ...old, [key]: value }))
  const [reload, setReload] = useState(0)
  // A plain grant read displays progress without preventing the owner from leaving.
  useBusyReport(onBusy, !!busy && !busy.startsWith('读取权限 '))

  const load = async () => {
    if (alive.current) setLoading(true)
    try { const list = await api('accounts/list'); if (alive.current) setAccounts(Array.isArray(list) ? list : []) }
    catch (e) { if (alive.current) setError(errorText(e)) }
    finally { if (alive.current) setLoading(false) }
  }
  useEffect(() => {
    if (!active) return
    let live = true
    setLoading(true)
    setError('')
    api('accounts/list').then(list => { if (live) setAccounts(Array.isArray(list) ? list : []) })
      .catch(e => { if (live) setError(errorText(e)) }).finally(() => { if (live) setLoading(false) })
    return () => { live = false }
  }, [api, reload, active])

  const act = async (label: string, fn: () => Promise<void>) => {
    if (busyRef.current) return
    setBusy(label)
    setError('')
    setNotice('')
    try {
      await fn()
      const list = await api('accounts/list')
      if (alive.current) setAccounts(Array.isArray(list) ? list : [])
      onMutate?.()
    } catch (e) {
      if (alive.current) { setError(errorText(e)); if (isConflict(e)) await load() }
    } finally { setBusy('') }
  }
  const ask = (title: string, body: string, label: string, danger: boolean, job: () => Promise<void>) => {
    setConfirm({ title, body, label, danger, run: async () => {
      try { await job() } finally { if (alive.current) { setConfirmBusy(false); setConfirm(null) } }
    } })
  }
  /** Load one account into the form so a wrong authorisation code can be replaced. */
  const startEdit = (account: AccountView) => {
    setEditingId(account.id)
    setAddOpen(true)
    setProvider(null)
    setError('')
    setNotice('')
    setForm({
      email: account.email, displayName: account.displayName,
      imapHost: account.imapHost, imapPort: String(account.imapPort), imapSecure: account.imapSecure,
      smtpHost: account.smtpHost, smtpPort: String(account.smtpPort), smtpSecure: account.smtpSecure,
      imapUsername: '', imapPassword: '', smtpUsername: '', smtpPassword: '',
    })
    setAdvanced(true)
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (busyRef.current) return
    const { email, displayName, imapHost, smtpHost, imapPassword, smtpPassword } = form
    const imapUsername = form.imapUsername.trim() || email.trim()
    const smtpUsername = form.smtpUsername.trim() || email.trim()
    if (!email.trim() || !displayName.trim() || !imapHost.trim() || !smtpHost.trim() || !imapPassword || !smtpPassword) {
      setError('请填写全部账户字段，包括两个密码。')
      return
    }
    const imapPort = Number(form.imapPort)
    const smtpPort = Number(form.smtpPort)
    const validPort = (port: number) => Number.isInteger(port) && port >= 1 && port <= 65535
    if (!validPort(imapPort) || !validPort(smtpPort)) { setError('端口必须是 1–65535 的整数。'); return }
    setBusy('添加账户')
    setError('')
    setNotice('')
    try {
      const payload = {
        email: email.trim(), displayName: displayName.trim(), imapHost: imapHost.trim(), imapPort, imapSecure: form.imapSecure,
        smtpHost: smtpHost.trim(), smtpPort, smtpSecure: form.smtpSecure, imapUsername, imapPassword,
        smtpUsername, smtpPassword,
      }
      const added = await api(editingId === null ? 'accounts/add' : 'accounts/update', editingId === null ? payload : { accountId: editingId, ...payload })
      if (!alive.current) return
      setForm(old => ({ ...old, imapPassword: '', smtpPassword: '' }))
      setAddOpen(false)
      setEditingId(null)
      setNotice(editingId === null
        ? `已添加 ${added?.email || email.trim()}。登录凭据保存在宿主凭据提供方；添加不会连接真实邮箱。`
        : `已更新 ${added?.email || email.trim()}。请点「测试真实连接」确认新凭据可用。`)
      const list = await api('accounts/list')
      if (alive.current) setAccounts(Array.isArray(list) ? list : [])
      onMutate?.()
    } catch (e) { if (alive.current) setError(errorText(e)) }
    finally { if (alive.current) setForm(old => ({ ...old, imapPassword: '', smtpPassword: '' })); setBusy('') }
  }

  const showGrant = async (account: AccountView) => {
    if (busyRef.current) return
    setBusy('读取权限 ' + account.id)
    setError('')
    setNotice('')
    try { const value = await api('grants/get', { accountId: account.id }); if (alive.current) setGrants(old => ({ ...old, [account.id]: value })) }
    catch (e) { if (alive.current) setError(errorText(e)) }
    finally { setBusy('') }
  }
  const editGrant = (account: AccountView, patch: Partial<Grant>) => setGrants(old => {
    const current = old[account.id] || account.grant
    return current ? { ...old, [account.id]: { ...current, ...patch } } : old
  })
  const saveGrant = async (account: AccountView) => {
    if (busyRef.current) return
    const g = grants[account.id]
    if (!g) return
    if ((g.organize || g.trash) && !g.read) { setError('整理或删除权限需要同时允许读取邮件。'); return }
    await act('保存权限', async () => {
      const saved = await api('grants/set', { accountId: account.id, read: g.read, draft: g.draft, organize: g.organize, trash: g.trash })
      if (alive.current) { if (saved && typeof saved === 'object') setGrants(old => ({ ...old, [account.id]: saved as Grant })); setNotice('助手权限已保存。') }
    })
  }

  return <div className={styles.root}>
    <Notify error={error} notice={notice} onClose={() => { setError(''); setNotice('') }} />
    <div className={styles.toolbar}>
      <p className={styles.intro}>账户和授权由你管理。助手只能按已授予的权限访问缓存与草稿。</p>
      <div className={ui.actions}>
        <Button variant="secondary" size="sm" icon={<RefreshCw size={15} aria-hidden />} busy={loading} onClick={() => { setError(''); setNotice(''); setReload(n => n + 1) }}>刷新</Button>
        <Button variant={addOpen ? 'ghost' : 'primary'} size="sm" icon={<KeyRound size={15} aria-hidden />} aria-expanded={addOpen} aria-pressed={addOpen} onClick={() => { setError(''); setNotice(''); if (addOpen) { setForm(EMPTY_ACCOUNT); setAddOpen(false) } else setAddOpen(true) }}>
          {addOpen ? '收起添加表单' : '添加邮箱账户'}
        </Button>
      </div>
    </div>
    {addOpen ? <section className={clsx(ui.card, styles.formCard)} aria-labelledby="mail-add-account-title">
      <h2 id="mail-add-account-title" className={styles.formTitle}>{editingId === null ? '添加邮箱账户' : '修改邮箱账户'}</h2>
      <p className={styles.formNote}>{editingId === null
        ? '添加时不会连接服务器。真实连接只在点击「测试真实连接」后发生。密码只保存在本次表单的内存中，提交结束后立即清空。'
        : '改完请重新填一次密码或授权码，然后保存并测试连接。已缓存的邮件和助手权限会保留。'}</p>
      <div className={styles.presetRow} role="group" aria-label="服务商预设">
        <span className={styles.presetLabel}>快速填入服务器：</span>
        {PROVIDER_PRESETS.map(preset => <Button key={preset.id} variant="secondary" size="sm" disabled={!!busy}
          onClick={() => {
            setProvider({ id: preset.id, label: preset.label })
            setForm(old => ({
              ...old, imapHost: preset.imapHost, imapPort: preset.imapPort, imapSecure: true,
              smtpHost: preset.smtpHost, smtpPort: preset.smtpPort, smtpSecure: true,
            }))
          }}>{preset.label}</Button>)}
      </div>
      <form onSubmit={submit} autoComplete="off" noValidate>
        <div className={ui.formGrid}>
          <Field label="邮箱地址"><Input value={form.email} onChange={e => input('email')(e.currentTarget.value)} autoComplete="off" spellCheck={false} required placeholder="you@163.com" /></Field>
          <Field label="显示名称"><Input value={form.displayName} onChange={e => input('displayName')(e.currentTarget.value)} autoComplete="off" required placeholder="随便填，比如你的名字" /></Field>
          <Field label="密码或授权码" hint={providerNote || '多数邮箱要的是客户端授权码，不是登录密码。'}>
            <Input type="password" value={form.imapPassword} onChange={e => { input('imapPassword')(e.currentTarget.value); input('smtpPassword')(e.currentTarget.value) }} autoComplete="off" required />
          </Field>
        </div>
        <p className={styles.presetHint}>{provider ? `已选 ${provider.label}，服务器已自动填好。` : '先点上面的服务商，服务器会自动填好。'}</p>
        <details className={clsx(ui.disclosure, styles.advanced)} open={advanced} onToggle={e => setAdvanced(e.currentTarget.open)}>
          <summary><span>高级设置（一般不用改）</span></summary>
          <div className={ui.disclosureBody}>
            <div className={ui.formGrid}>
              <Field label="IMAP 服务器"><Input value={form.imapHost} onChange={e => input('imapHost')(e.currentTarget.value)} autoComplete="off" spellCheck={false} required /></Field>
              <Field label="IMAP 端口"><Input value={form.imapPort} onChange={e => input('imapPort')(e.currentTarget.value)} inputMode="numeric" autoComplete="off" required /></Field>
              <Field label="SMTP 服务器"><Input value={form.smtpHost} onChange={e => input('smtpHost')(e.currentTarget.value)} autoComplete="off" spellCheck={false} required /></Field>
              <Field label="SMTP 端口"><Input value={form.smtpPort} onChange={e => input('smtpPort')(e.currentTarget.value)} inputMode="numeric" autoComplete="off" required /></Field>
              <Field label="IMAP 用户名" hint="留空则使用上面的邮箱地址。"><Input value={form.imapUsername} onChange={e => input('imapUsername')(e.currentTarget.value)} autoComplete="off" spellCheck={false} placeholder="留空即用邮箱地址" /></Field>
              <Field label="SMTP 用户名" hint="留空则使用上面的邮箱地址。"><Input value={form.smtpUsername} onChange={e => input('smtpUsername')(e.currentTarget.value)} autoComplete="off" spellCheck={false} placeholder="留空即用邮箱地址" /></Field>
            </div>
            <div className={styles.checkRow}>
              <Checkbox checked={form.imapSecure} onChange={e => input('imapSecure')(e.currentTarget.checked)} label="IMAP 加密连接" />
              <Checkbox checked={form.smtpSecure} onChange={e => input('smtpSecure')(e.currentTarget.checked)} label="SMTP 加密连接" />
            </div>
          </div>
        </details>
        <div className={clsx(ui.actions, styles.advanced)}>
          <Submit busy={busy === '添加账户'} disabled={!!busy}>{editingId === null ? '保存账户' : '保存修改'}</Submit>
          <Button variant="secondary" disabled={!!busy} onClick={() => { setForm(EMPTY_ACCOUNT); setProvider(null); setEditingId(null); setAddOpen(false); setError('') }}>取消</Button>
        </div>
      </form>
    </section> : null}
    {loading && !accounts.length ? <Spinner label="正在读取账户…" /> : null}
    {!loading && !accounts.length ? <Empty>还没有邮箱账户。添加账户后，你可以创建草稿并审核寄出。</Empty> : null}
    <div className={styles.list}>
      {accounts.map(account => {
        const grant = grants[account.id] || account.grant
        const email = account.email
        return <article className={clsx(ui.card, styles.accountCard)} key={account.id}>
          <div className={styles.accountHead}>
            <div className={styles.accountTitleWrap}>
              <div className={styles.accountTitleLine}>
                <h2 className={styles.accountTitle}>{account.displayName || account.email}</h2>
                <span className={ui.state}>账户 {String(account.id).slice(0, 8)}</span>
              </div>
              <span className={styles.accountEmail}>{account.fromAddress || account.email}</span>
            </div>
            <Button variant="ghost" size="sm" icon={<ShieldCheck size={15} aria-hidden />} busy={busy === '读取权限 ' + account.id} disabled={!!busy} onClick={() => { void showGrant(account) }}>从宿主重新读取</Button>
          </div>
          <dl className={styles.facts}>
            <div><dt>接收</dt><dd>{`${account.imapHost}:${account.imapPort}${account.imapSecure ? ' · 加密' : ''}`}</dd></div>
            <div><dt>发送</dt><dd>{`${account.smtpHost}:${account.smtpPort}${account.smtpSecure ? ' · 加密' : ''}`}</dd></div>
          </dl>
          <details className={ui.disclosure}>
            <summary><ShieldCheck size={15} aria-hidden /><span>助手权限</span></summary>
            <div className={ui.disclosureBody}>
              <p className={styles.grantHint}>关闭的权限会阻止助手执行对应操作；需要你在这里显式开放。</p>
              <div className={styles.checkRow}>
                {grantFields.map(([key, label]) => <Checkbox key={key} checked={!!grant?.[key]} onChange={e => editGrant(account, { [key]: e.currentTarget.checked })} disabled={!account.grant || !!busy} label={label} />)}
              </div>
              <div>
                <Button variant="secondary" size="sm" icon={<CircleCheck size={15} aria-hidden />} busy={busy === '保存权限'} disabled={!grants[account.id] || !!busy} onClick={() => { void saveGrant(account) }}>保存权限</Button>
              </div>
            </div>
          </details>
          <div className={styles.actions}>
            <Button variant="secondary" size="sm" icon={<KeyRound size={15} aria-hidden />} disabled={!!busy} onClick={() => startEdit(account)}>修改设置</Button>
            <Button variant="secondary" size="sm" icon={<Wifi size={15} aria-hidden />} busy={busy === '测试 ' + account.id} disabled={!!busy} onClick={() => ask('测试真实连接', '将使用真实凭据连接此账户的 IMAP 与 SMTP 服务器。继续吗？', '测试真实连接', false, async () => {
              await act('测试 ' + account.id, async () => { const result = await api('accounts/test', { accountId: account.id }); if (alive.current) setNotice(`真实连接检查：IMAP ${result?.imap ? '成功' : '未通过'}；SMTP ${result?.smtp ? '成功' : '未通过'}。`) })
            })}>测试真实连接</Button>
            <Button variant="secondary" size="sm" icon={<Trash2 size={15} aria-hidden />} busy={busy === '清理 ' + account.id} disabled={!!busy} onClick={() => ask('清理本地缓存', '清理此账户的本地缓存正文与已下载附件？账户和草稿不会被删除。', '清理本地缓存', false, async () => {
              await act('清理 ' + account.id, async () => { await api('accounts/clear-cache', { accountId: account.id }); if (alive.current) setNotice('本地缓存已清理。') })
            })}>清理本地缓存</Button>
            <Button variant="dangerGhost" size="sm" icon={<Trash2 size={15} aria-hidden />} busy={busy === '移除 ' + account.id} disabled={!!busy} onClick={() => ask('移除账户', `移除账户 ${email}？其已保存的登录凭据也会由宿主删除。此操作不可撤回。`, '移除账户', true, async () => {
              await act('移除 ' + account.id, async () => { await api('accounts/remove', { accountId: account.id, confirmed: true }); if (alive.current) { setGrants(old => { const next = { ...old }; delete next[account.id]; return next }); setNotice('账户已移除。') } })
            })}>移除账户</Button>
          </div>
        </article>
      })}
    </div>
    <ConfirmDialog state={confirm} busy={confirmBusy} onConfirm={beginConfirm} onCancel={() => { if (!confirmBusy) setConfirm(null) }} />
    {busy && !confirm ? <span className={ui.srOnly} role="status">{busy}</span> : null}
  </div>
}

export default Accounts
