import clsx from 'clsx'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { CircleCheck, KeyRound, RefreshCw, ShieldCheck, Trash2, Wifi } from 'lucide-react'
import type { MailApi } from '../contract/api.ts'
import { errorText, isConflict } from '../domain/format.ts'
import { useMailTranslator } from '../domain/i18n.tsx'
import {
  Button, Checkbox, ConfirmDialog, Empty, Field, Input, Notify, Spinner, Submit, Switch, useBusyReport, type ConfirmState,
} from './ui.tsx'
import ui from './ui.module.css'
import styles from './Accounts.module.css'

type AccountForm = {
  email: string; displayName: string; imapHost: string; imapPort: string; imapSecure: boolean
  smtpHost: string; smtpPort: string; smtpSecure: boolean; imapUsername: string; imapPassword: string
  smtpUsername: string; smtpPassword: string
}

const PROVIDER_PRESETS: { id: string; label: string; imapHost: string; imapPort: string; smtpHost: string; smtpPort: string; noteKey: string }[] = [
  { id: '163', label: '163 Mail', imapHost: 'imap.163.com', imapPort: '993', smtpHost: 'smtp.163.com', smtpPort: '465', noteKey: 'accounts.preset.163.note' },
  { id: '126', label: '126 Mail', imapHost: 'imap.126.com', imapPort: '993', smtpHost: 'smtp.126.com', smtpPort: '465', noteKey: 'accounts.preset.126.note' },
  { id: 'qq', label: 'QQ Mail', imapHost: 'imap.qq.com', imapPort: '993', smtpHost: 'smtp.qq.com', smtpPort: '465', noteKey: 'accounts.preset.qq.note' },
  { id: 'gmail', label: 'Gmail', imapHost: 'imap.gmail.com', imapPort: '993', smtpHost: 'smtp.gmail.com', smtpPort: '465', noteKey: 'accounts.preset.gmail.note' },
  { id: 'icloud', label: 'iCloud', imapHost: 'imap.mail.me.com', imapPort: '993', smtpHost: 'smtp.mail.me.com', smtpPort: '587', noteKey: 'accounts.preset.icloud.note' },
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
const GRANT_KEYS: [keyof Grant, string][] = [
  ['read', 'accounts.grant.read'], ['draft', 'accounts.grant.draft'], ['organize', 'accounts.grant.organize'], ['trash', 'accounts.grant.trash'],
]

/** Account credentials only live in this component's memory until a successful submit starts. */
export function Accounts({ api, onMutate, active = true, onBusy }: { api: MailApi; onMutate?: () => void; active?: boolean; onBusy?: (busy: boolean) => void }) {
  const tr = useMailTranslator()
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
  const providerNote = provider === null ? '' : tr(PROVIDER_PRESETS.find(p => p.id === provider.id)?.noteKey ?? '')
  const [addOpen, setAddOpen] = useState(false)
  const [confirm, setConfirm] = useState<ConfirmState>(null)
  const [confirmBusy, setConfirmBusyState] = useState(false)
  const setConfirmBusy = (busyState: boolean) => { if (alive.current) setConfirmBusyState(busyState) }
  const beginConfirm = () => { setConfirmBusy(true); return () => { setConfirmBusy(false); setConfirm(null) } }
  const alive = useRef(true)
  const busyRef = useRef('')
  const trRef = useRef(tr)
  trRef.current = tr
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  const setBusy = (label: string) => { busyRef.current = label; if (alive.current) setBusyState(label) }
  const input = (key: keyof AccountForm) => (value: string | boolean) => setForm(old => ({ ...old, [key]: value }))
  const [reload, setReload] = useState(0)
  // A plain grant read displays progress without preventing the owner from leaving.
  useBusyReport(onBusy, !!busy && !busy.startsWith('grants:'))

  const load = async () => {
    if (alive.current) setLoading(true)
    try { const list = await api('accounts/list'); if (alive.current) setAccounts(Array.isArray(list) ? list : []) }
    catch (e) { if (alive.current) setError(errorText(e, trRef.current)) }
    finally { if (alive.current) setLoading(false) }
  }
  useEffect(() => {
    if (!active) return
    let live = true
    setLoading(true)
    setError('')
    api('accounts/list').then(list => { if (live) setAccounts(Array.isArray(list) ? list : []) })
      .catch(e => { if (live) setError(errorText(e, trRef.current)) }).finally(() => { if (live) setLoading(false) })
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
      if (alive.current) { setError(errorText(e, trRef.current)); if (isConflict(e)) await load() }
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
      setError(tr('accounts.error.fillAll'))
      return
    }
    const imapPort = Number(form.imapPort)
    const smtpPort = Number(form.smtpPort)
    const validPort = (port: number) => Number.isInteger(port) && port >= 1 && port <= 65535
    if (!validPort(imapPort) || !validPort(smtpPort)) { setError(tr('accounts.error.port')); return }
    setBusy('add')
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
        ? tr('accounts.notice.added', undefined, { email: added?.email || email.trim() })
        : tr('accounts.notice.updated', undefined, { email: added?.email || email.trim() }))
      const list = await api('accounts/list')
      if (alive.current) setAccounts(Array.isArray(list) ? list : [])
      onMutate?.()
    } catch (e) { if (alive.current) setError(errorText(e, trRef.current)) }
    finally { if (alive.current) setForm(old => ({ ...old, imapPassword: '', smtpPassword: '' })); setBusy('') }
  }

  const showGrant = async (account: AccountView) => {
    if (busyRef.current) return
    setBusy('grants:' + account.id)
    setError('')
    setNotice('')
    try { const value = await api('grants/get', { accountId: account.id }); if (alive.current) setGrants(old => ({ ...old, [account.id]: value })) }
    catch (e) { if (alive.current) setError(errorText(e, trRef.current)) }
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
    if ((g.organize || g.trash) && !g.read) { setError(tr('accounts.error.grantRead')); return }
    await act('grantSave', async () => {
      const saved = await api('grants/set', { accountId: account.id, read: g.read, draft: g.draft, organize: g.organize, trash: g.trash })
      if (alive.current) { if (saved && typeof saved === 'object') setGrants(old => ({ ...old, [account.id]: saved as Grant })); setNotice(tr('accounts.notice.grantSaved')) }
    })
  }

  return <div className={styles.root}>
    <Notify error={error} notice={notice} onClose={() => { setError(''); setNotice('') }} />
    <div className={styles.toolbar}>
      <p className={styles.intro}>{tr('accounts.intro')}</p>
      <div className={ui.actions}>
        <Button variant="secondary" size="sm" icon={<RefreshCw size={15} aria-hidden />} busy={loading} onClick={() => { setError(''); setNotice(''); setReload(n => n + 1) }}>{tr('common.refresh')}</Button>
        <Button variant={addOpen ? 'ghost' : 'primary'} size="sm" icon={<KeyRound size={15} aria-hidden />} aria-expanded={addOpen} aria-pressed={addOpen} onClick={() => { setError(''); setNotice(''); if (addOpen) { setForm(EMPTY_ACCOUNT); setAddOpen(false) } else setAddOpen(true) }}>
          {addOpen ? tr('accounts.collapseForm') : tr('accounts.addButton')}
        </Button>
      </div>
    </div>
    {addOpen ? <section className={clsx(ui.card, styles.formCard)} aria-labelledby="mail-add-account-title">
      <h2 id="mail-add-account-title" className={styles.formTitle}>{editingId === null ? tr('accounts.form.titleAdd') : tr('accounts.form.titleEdit')}</h2>
      <p className={styles.formNote}>{editingId === null ? tr('accounts.form.noteAdd') : tr('accounts.form.noteEdit')}</p>
      <div className={styles.presetRow} role="group" aria-label={tr('accounts.preset.group')}>
        <span className={styles.presetLabel}>{tr('accounts.preset.label')}</span>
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
          <Field label={tr('accounts.field.email')}><Input value={form.email} onChange={e => input('email')(e.currentTarget.value)} autoComplete="off" spellCheck={false} required placeholder={tr('accounts.placeholder.email')} /></Field>
          <Field label={tr('accounts.field.displayName')}><Input value={form.displayName} onChange={e => input('displayName')(e.currentTarget.value)} autoComplete="off" required placeholder={tr('accounts.placeholder.displayName')} /></Field>
          <Field label={tr('accounts.field.password')} hint={providerNote || tr('accounts.hint.password')}>
            <Input type="password" value={form.imapPassword} onChange={e => { input('imapPassword')(e.currentTarget.value); input('smtpPassword')(e.currentTarget.value) }} autoComplete="off" required />
          </Field>
        </div>
        <p className={styles.presetHint}>{provider ? tr('accounts.preset.selected', undefined, { label: provider.label }) : tr('accounts.preset.hint')}</p>
        <details className={clsx(ui.disclosure, styles.advanced)} open={advanced} onToggle={e => setAdvanced(e.currentTarget.open)}>
          <summary><span>{tr('accounts.advanced')}</span></summary>
          <div className={ui.disclosureBody}>
            <div className={ui.formGrid}>
              <Field label={tr('accounts.field.imapHost')}><Input value={form.imapHost} onChange={e => input('imapHost')(e.currentTarget.value)} autoComplete="off" spellCheck={false} required /></Field>
              <Field label={tr('accounts.field.imapPort')}><Input value={form.imapPort} onChange={e => input('imapPort')(e.currentTarget.value)} inputMode="numeric" autoComplete="off" required /></Field>
              <Field label={tr('accounts.field.smtpHost')}><Input value={form.smtpHost} onChange={e => input('smtpHost')(e.currentTarget.value)} autoComplete="off" spellCheck={false} required /></Field>
              <Field label={tr('accounts.field.smtpPort')}><Input value={form.smtpPort} onChange={e => input('smtpPort')(e.currentTarget.value)} inputMode="numeric" autoComplete="off" required /></Field>
              <Field label={tr('accounts.field.imapUsername')} hint={tr('accounts.hint.username')}><Input value={form.imapUsername} onChange={e => input('imapUsername')(e.currentTarget.value)} autoComplete="off" spellCheck={false} placeholder={tr('accounts.placeholder.username')} /></Field>
              <Field label={tr('accounts.field.smtpUsername')} hint={tr('accounts.hint.username')}><Input value={form.smtpUsername} onChange={e => input('smtpUsername')(e.currentTarget.value)} autoComplete="off" spellCheck={false} placeholder={tr('accounts.placeholder.username')} /></Field>
              <Field label={tr('accounts.field.imapPassword')} hint={tr('accounts.hint.separatePassword')}><Input type="password" value={form.imapPassword} onChange={e => input('imapPassword')(e.currentTarget.value)} autoComplete="off" /></Field>
              <Field label={tr('accounts.field.smtpPassword')} hint={tr('accounts.hint.separatePassword')}><Input type="password" value={form.smtpPassword} onChange={e => input('smtpPassword')(e.currentTarget.value)} autoComplete="off" /></Field>
            </div>
            <div className={styles.checkRow}>
              <Checkbox checked={form.imapSecure} onChange={e => input('imapSecure')(e.currentTarget.checked)} label={tr('accounts.field.imapSecure')} />
              <Checkbox checked={form.smtpSecure} onChange={e => input('smtpSecure')(e.currentTarget.checked)} label={tr('accounts.field.smtpSecure')} />
            </div>
          </div>
        </details>
        <div className={clsx(ui.actions, styles.advanced)}>
          <Submit busy={busy === 'add'} disabled={!!busy}>{editingId === null ? tr('accounts.saveAccount') : tr('accounts.saveChanges')}</Submit>
          <Button variant="secondary" disabled={!!busy} onClick={() => { setForm(EMPTY_ACCOUNT); setProvider(null); setEditingId(null); setAddOpen(false); setError('') }}>{tr('common.cancel')}</Button>
        </div>
      </form>
    </section> : null}
    {loading && !accounts.length ? <Spinner label={tr('accounts.loading')} /> : null}
    {!loading && !accounts.length ? <Empty>{tr('accounts.empty')}</Empty> : null}
    <div className={styles.list}>
      {accounts.map(account => {
        const grant = grants[account.id] || account.grant
        const email = account.email
        return <article className={clsx(ui.card, styles.accountCard)} key={account.id}>
          <div className={styles.accountHead}>
            <div className={styles.accountTitleWrap}>
              <div className={styles.accountTitleLine}>
                <h2 className={styles.accountTitle}>{account.displayName || account.email}</h2>
                <span className={ui.state}>{tr('accounts.accountTag', undefined, { id: String(account.id).slice(0, 8) })}</span>
              </div>
              <span className={styles.accountEmail}>{account.fromAddress || account.email}</span>
            </div>
            <Button variant="ghost" size="sm" icon={<ShieldCheck size={15} aria-hidden />} busy={busy === 'grants:' + account.id} disabled={!!busy} onClick={() => { void showGrant(account) }}>{tr('accounts.readFromHost')}</Button>
          </div>
          <dl className={styles.facts}>
            <div><dt>{tr('accounts.field.receive')}</dt><dd>{`${account.imapHost}:${account.imapPort}${account.imapSecure ? ` · ${tr('accounts.encrypted')}` : ''}`}</dd></div>
            <div><dt>{tr('accounts.field.send')}</dt><dd>{`${account.smtpHost}:${account.smtpPort}${account.smtpSecure ? ` · ${tr('accounts.encrypted')}` : ''}`}</dd></div>
          </dl>
          <details className={ui.disclosure}>
            <summary><ShieldCheck size={15} aria-hidden /><span>{tr('accounts.grants.title')}</span></summary>
            <div className={ui.disclosureBody}>
              <p className={styles.grantHint}>{tr('accounts.grants.hint')}</p>
              <div className={styles.checkRow}>
                {GRANT_KEYS.map(([key, labelKey]) => <Switch key={key} checked={!!grant?.[key]} onChange={value => editGrant(account, { [key]: value })} disabled={!account.grant || !!busy} label={tr(labelKey)} />)}
              </div>
              <div>
                <Button variant="secondary" size="sm" icon={<CircleCheck size={15} aria-hidden />} busy={busy === 'grantSave'} disabled={!grants[account.id] || !!busy} onClick={() => { void saveGrant(account) }}>{tr('accounts.grants.save')}</Button>
              </div>
            </div>
          </details>
          <div className={styles.actions}>
            <Button variant="secondary" size="sm" icon={<KeyRound size={15} aria-hidden />} disabled={!!busy} onClick={() => startEdit(account)}>{tr('accounts.modify')}</Button>
            <Button variant="secondary" size="sm" icon={<Wifi size={15} aria-hidden />} busy={busy === 'test:' + account.id} disabled={!!busy} onClick={() => ask(tr('accounts.test.title'), tr('accounts.test.body'), tr('accounts.test.label'), false, async () => {
              await act('test:' + account.id, async () => {
                const result = await api('accounts/test', { accountId: account.id })
                if (alive.current) setNotice(tr('accounts.test.notice', undefined, { imap: result?.imap ? tr('common.success') : tr('common.failed'), smtp: result?.smtp ? tr('common.success') : tr('common.failed') }))
              })
            })}>{tr('accounts.test.label')}</Button>
            <Button variant="secondary" size="sm" icon={<Trash2 size={15} aria-hidden />} busy={busy === 'clear:' + account.id} disabled={!!busy} onClick={() => ask(tr('accounts.clear.title'), tr('accounts.clear.body'), tr('accounts.clear.label'), false, async () => {
              await act('clear:' + account.id, async () => { await api('accounts/clear-cache', { accountId: account.id }); if (alive.current) setNotice(tr('accounts.clear.notice')) })
            })}>{tr('accounts.clear.title')}</Button>
            <Button variant="dangerGhost" size="sm" icon={<Trash2 size={15} aria-hidden />} busy={busy === 'remove:' + account.id} disabled={!!busy} onClick={() => ask(tr('accounts.remove.title'), tr('accounts.remove.body', undefined, { email }), tr('accounts.remove.label'), true, async () => {
              await act('remove:' + account.id, async () => {
                await api('accounts/remove', { accountId: account.id, confirmed: true })
                if (alive.current) { setGrants(old => { const next = { ...old }; delete next[account.id]; return next }); setNotice(tr('accounts.remove.notice')) }
              })
            })}>{tr('accounts.remove.title')}</Button>
          </div>
        </article>
      })}
    </div>
    <ConfirmDialog state={confirm} busy={confirmBusy} onConfirm={beginConfirm} onCancel={() => { if (!confirmBusy) setConfirm(null) }} />
    {busy && !confirm ? <span className={ui.srOnly} role="status">{tr(`accounts.busy.${busy.split(':')[0]}`)}</span> : null}
  </div>
}

export default Accounts
