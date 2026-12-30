/**
 * Mail right-column list for the two-column sidebar fork (`sidebar.rail.list`
 * keyed `dsh-mail`): account picker when several accounts exist, the folder
 * tree with unread counts, the drafts entry with its count, the send-review
 * entry with its pending count, and loading / error / empty states.
 *
 * Selecting a folder publishes a `RailSelection` over `domain/rail`; the main
 * mailbox listens and switches its list. The component never renders the
 * main surface and stays usable with keyboard focus (`aria-current`, buttons).
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Archive, FilePenLine, Folder, Inbox, ListChecks, RefreshCw, Send, ShieldAlert, Trash2 } from 'lucide-react'
import { createApi, type MailApi } from '../contract/api.ts'
import { useMailTranslator } from '../domain/i18n.tsx'
import { errorText } from '../domain/format.ts'
import { CountBadge } from './ui.tsx'
import {
  bumpRailRefresh, publishRailAccount, publishRailSelection, railServerSnapshot, railSnapshot,
  requestRailReview, setRailListMounted, subscribeRail,
} from '../domain/rail.ts'
import styles from './MailRailList.module.css'

type AccountChoice = { id: string; email: string; displayName?: string }
type RailFolder = { id: string; path: string; role?: string | null; total?: number | null; unseen?: number | null }
type FolderIcon = React.ComponentType<{ size?: number; className?: string; 'aria-hidden'?: boolean }>

const SYSTEM_ROLES = new Set(['inbox', 'drafts', 'sent', 'junk', 'trash', 'archive'])
const SYSTEM_FOLDERS: Array<{ role: string; labelKey: string; Icon: FolderIcon }> = [
  { role: 'inbox', labelKey: 'mail.folder.inbox', Icon: Inbox },
  { role: 'sent', labelKey: 'mail.folder.sent', Icon: Send },
  { role: 'junk', labelKey: 'mail.folder.junk', Icon: ShieldAlert },
  { role: 'trash', labelKey: 'mail.folder.trash', Icon: Trash2 },
  { role: 'archive', labelKey: 'mail.folder.archive', Icon: Archive },
]

type Load = { readonly status: 'loading' } | { readonly status: 'error'; readonly message: string } | { readonly status: 'ready' }

export function MailRailList({ api: injected }: { api?: MailApi }) {
  const fallback = useRef<MailApi | null>(null)
  if (fallback.current === null) fallback.current = createApi()
  const api = injected ?? fallback.current
  const tr = useMailTranslator()
  const trRef = useRef(tr)
  trRef.current = tr
  const rail = useSyncExternalStore(subscribeRail, railSnapshot, railServerSnapshot)
  const [accounts, setAccounts] = useState<AccountChoice[]>([])
  const [accountsReady, setAccountsReady] = useState(false)
  const [folders, setFolders] = useState<RailFolder[]>([])
  const [draftCount, setDraftCount] = useState(0)
  const [pendingCount, setPendingCount] = useState(0)
  const [load, setLoad] = useState<Load>({ status: 'loading' })
  const [syncing, setSyncing] = useState(false)
  const alive = useRef(true)
  const epoch = useRef(0)
  const accountId = rail.accountId ?? accounts[0]?.id ?? ''

  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

  // Tell the mailbox a rail list exists while this component is mounted.
  useEffect(() => {
    setRailListMounted(true)
    return () => { setRailListMounted(false) }
  }, [])

  const accountsSeq = useRef(0)
  const accountsRef = useRef<AccountChoice[]>([])
  accountsRef.current = accounts
  const loadAccounts = useCallback(async () => {
    const seq = ++accountsSeq.current
    try {
      const list = await api('accounts/list')
      if (!alive.current || accountsSeq.current !== seq) return
      setAccounts(Array.isArray(list) ? list : [])
    } catch {
      // Account failures surface through the folder load error below.
    } finally {
      if (alive.current && accountsSeq.current === seq) setAccountsReady(true)
    }
  }, [api])

  useEffect(() => { void loadAccounts() }, [loadAccounts, rail.refresh])

  // Follow the account the mailbox actually opened; a deleted account falls back to the first remaining one.
  useEffect(() => {
    if (accounts.length === 0) return
    if (rail.accountId === null) { publishRailAccount(accounts[0]!.id); return }
    if (!accounts.some(account => account.id === rail.accountId)) publishRailAccount(accounts[0]!.id)
  }, [rail.accountId, accounts])

  const loadFolderData = useCallback(async (account: string, token: number): Promise<void> => {
    if (!account) { setFolders([]); setDraftCount(0); setPendingCount(0); setLoad({ status: 'ready' }); return }
    if (!accountsRef.current.some(item => item.id === account)) { setFolders([]); setDraftCount(0); setPendingCount(0); setLoad({ status: 'ready' }); return }
    setLoad(current => current.status === 'ready' ? current : { status: 'loading' })
    try {
      const [folderList, draftsPage, pending] = await Promise.all([
        api('folders/list', { accountId: account }),
        api('drafts/list', { accountId: account, limit: 50 }).catch(() => ({ items: [] })),
        api('send/pending-count', {}).catch(() => 0),
      ])
      if (!alive.current || epoch.current !== token) return
      setFolders(Array.isArray(folderList) ? folderList : [])
      setDraftCount(Array.isArray(draftsPage?.items) ? draftsPage.items.length : 0)
      setPendingCount(typeof pending === 'number' && Number.isFinite(pending) ? pending : 0)
      setLoad({ status: 'ready' })
    } catch (e) {
      if (!alive.current || epoch.current !== token) return
      setLoad({ status: 'error', message: errorText(e, trRef.current) })
    }
  }, [api])

  useEffect(() => {
    if (!accountsReady) return
    const token = ++epoch.current
    void loadFolderData(accountId, token)
  }, [accountsReady, accountId, rail.refresh, loadFolderData])

  const chooseAccount = (next: string): void => {
    if (!next || next === accountId) return
    publishRailAccount(next)
    publishRailSelection({ kind: 'folder', label: tr('mail.list.title') })
  }

  const selectFolder = (folder: RailFolder): void => {
    publishRailSelection({ kind: 'folder', folderId: folder.id, folderPath: folder.path, label: folderLabel(folder) })
  }

  const folderLabel = (folder: RailFolder): string => {
    const system = SYSTEM_FOLDERS.find(meta => meta.role === folder.role)
    return system?.labelKey ? tr(system.labelKey) : folder.path
  }

  const sync = async (): Promise<void> => {
    if (!accountId || syncing) return
    setSyncing(true)
    try {
      await api('accounts/sync', { accountId })
      if (alive.current) bumpRailRefresh()
    } catch (e) {
      if (alive.current) setLoad({ status: 'error', message: errorText(e, trRef.current) })
    } finally {
      if (alive.current) setSyncing(false)
    }
  }

  const selection = rail.selection
  const folderActive = (folder: RailFolder): boolean => selection?.kind === 'folder' && selection.folderId === folder.id
  const draftsActive = selection?.kind === 'drafts'
  const systemFolders = SYSTEM_FOLDERS
    .map(meta => ({ ...meta, folder: folders.find(folder => folder.role === meta.role) }))
    .filter((entry): entry is { role: string; labelKey: string; Icon: FolderIcon; folder: RailFolder } => entry.folder !== undefined)
  const otherFolders = folders.filter(folder => !SYSTEM_ROLES.has(folder.role ?? ''))

  const folderRow = (folder: RailFolder) => {
    const meta = SYSTEM_FOLDERS.find(entry => entry.role === folder.role)
    const Icon = meta?.Icon ?? Folder
    const unread = typeof folder.unseen === 'number' && folder.unseen > 0 ? folder.unseen : 0
    const active = folderActive(folder)
    return <li key={folder.id} className={styles.item}>
      <button
        type="button"
        className={styles.row}
        aria-current={active ? 'true' : undefined}
        data-rail-folder={folder.id}
        data-rail-role={folder.role ?? 'custom'}
        title={folderLabel(folder)}
        onClick={() => { selectFolder(folder) }}
      >
        <Icon size={16} aria-hidden className={styles.icon} />
        <span className={styles.label}>{folderLabel(folder)}</span>
        {unread > 0 ? <CountBadge unread count={unread} label={tr('mail.rail.unread', undefined, { count: unread })} /> : null}
      </button>
    </li>
  }

  return <div className={styles.root} data-mail-rail-list="" data-state={load.status}>
    {accounts.length > 1 ? <label className={styles.account}>
      <span className={styles.accountLabel}>{tr('mail.account.read')}</span>
      <select className={styles.accountSelect} value={accountId} onChange={event => { chooseAccount(event.currentTarget.value) }}>
        {accounts.map(account => <option key={account.id} value={account.id}>{`${account.email}${account.displayName ? ' · ' + account.displayName : ''}`}</option>)}
      </select>
    </label> : null}
    <div className={styles.actions}>
      <button type="button" className={styles.action} onClick={() => { void sync() }} disabled={!accountId || syncing} aria-busy={syncing || undefined}>
        <RefreshCw size={13} aria-hidden className={syncing ? styles.spin : undefined} />
        <span>{tr('common.refresh')}</span>
      </button>
    </div>
    {!accountsReady || (accountId && load.status === 'loading' && folders.length === 0)
      ? <div className={styles.state} role="status" aria-busy="true"><span className={styles.stateText}>{tr('mail.folders.loading')}</span></div>
      : load.status === 'error' && folders.length === 0
        ? <div className={styles.state} role="alert"><span className={styles.stateText}>{load.message}</span>
          <button type="button" className={styles.retry} onClick={() => { bumpRailRefresh() }}>{tr('common.refresh')}</button>
        </div>
        : !accounts.length
          ? <div className={styles.state} role="status"><span className={styles.stateText}>{tr('mail.rail.noAccount')}</span></div>
          : <>
            <nav className={styles.tree} aria-label={tr('mail.folders.aria')}>
              <ul className={styles.list}>
                {systemFolders.filter(entry => entry.role === 'inbox').map(entry => folderRow(entry.folder))}
                <li className={styles.item}>
                  <button
                    type="button"
                    className={styles.row}
                    aria-current={draftsActive ? 'true' : undefined}
                    data-rail-role="drafts-entry"
                    onClick={() => { publishRailSelection({ kind: 'drafts', label: tr('mail.folder.drafts') }) }}
                  >
                    <FilePenLine size={16} aria-hidden className={styles.icon} />
                    <span className={styles.label}>{tr('mail.folder.drafts')}</span>
                    {draftCount > 0 ? <CountBadge count={draftCount} label={tr('mail.rail.draftCount', undefined, { count: draftCount })} /> : null}
                  </button>
                </li>
                {systemFolders.filter(entry => entry.role !== 'inbox').map(entry => folderRow(entry.folder))}
                {otherFolders.length > 0 ? <li role="separator" className={styles.separator} /> : null}
                {otherFolders.map(folderRow)}
              </ul>
            </nav>
            <div className={styles.footer}>
              <button type="button" className={styles.reviewRow} data-rail-review="" onClick={() => { requestRailReview() }}>
                <ListChecks size={16} aria-hidden className={styles.icon} />
                <span className={styles.label}>{tr('mail.action.review')}</span>
                {pendingCount > 0 ? <CountBadge count={pendingCount} label={tr('mail.rail.pendingCount', undefined, { count: pendingCount })} /> : null}
              </button>
            </div>
            {folders.length === 0 ? <p className={styles.emptyHint}>{tr('mail.folders.empty')}</p> : null}
          </>}
  </div>
}

export default MailRailList
