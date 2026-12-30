import clsx from 'clsx'
import { useEffect, useRef, useState, useSyncExternalStore, type ComponentType, type FormEvent, type ReactNode } from 'react'
import {
  Archive, ChevronLeft, Download, FilePenLine, FileText, Folder, Forward, Inbox, Mail, MailOpen, Menu,
  ListChecks, Paperclip, RefreshCw, Reply, ReplyAll, Search, Send, Settings, ShieldAlert, Sparkles, SquarePen, Star, Trash2, X,
} from 'lucide-react'
import { AiPanel } from './AiPanel.tsx'
import { Compose, type ComposeSeed } from './Compose.tsx'
import { MailSettings } from './MailSettings.tsx'
import { Review } from './Review.tsx'
import { Overlay } from './overlay/Overlay.tsx'
import { OverlayScrollBody } from './overlay/Overlay.tsx'
import type { MailApi } from '../contract/api.ts'
import type { Block } from '../../vendor/blocks/index.ts'
import { EDITABLE_BLOCK_TYPES } from '../domain/editor-blocks.ts'
import { bumpRailRefresh, claimRailGeneration, publishRailAccount, publishRailSelection, railServerSnapshot, railSnapshot, subscribeRail } from '../domain/rail.ts'
import { draftPreview } from '../../domain/preview.ts'
import type { MailLocale } from '../domain/locale.ts'
import { useMailTranslator } from '../domain/i18n.tsx'
import { addresses, base64ToBlob, bytes, copy, decodePreview, errorText, prefixedSubject, rid, safeFileName, shortStamp, stamp } from '../domain/format.ts'
import { Button, CountBadge, EmptyState, Field, InlineNote, Input, Notify, ProgressBar, Select, Submit, TextArea, IconButton, useBusyReport } from './ui.tsx'
import ui from './ui.module.css'
import styles from './CachedMail.module.css'

type AccountChoice = { id: string; email: string; displayName?: string }
type Folder = { id: string; path: string; role?: string | null; total?: number | null; unseen?: number | null }
type Summary = { id: string; subject?: string; from?: unknown; to?: unknown; preview?: string; date?: string | null; internalDate?: string | null; hasAttachments?: boolean; seen?: boolean; flagged?: boolean }
type Attachment = { id: string; filename: string; contentType?: string; size?: number; downloaded?: boolean; readable?: boolean; disposition?: string; contentId?: string | null }
type Message = Summary & { bodyText?: string | null; bodyHtml?: string | null; cc?: unknown; replyTo?: unknown; folderPath?: string; attachments?: Attachment[]; remoteImagesBlocked?: number }
type Annotation = { id: string; kind: string; status: string; body?: unknown; createdAt?: string }
type Preview = { filename?: string; contentType?: string; truncated?: boolean; dataBase64?: string }
type Draft = { id: string; kind?: string; sourceMessageId?: string | null; subject?: string; updatedAt?: string; to?: unknown; body?: string; blocks?: unknown; cc?: unknown; bcc?: unknown; revision?: number; state?: string; attachments?: Attachment[] }
type DraftSummary = Omit<Draft, 'body' | 'blocks' | 'attachments'> & { preview?: string }
type FolderIcon = ComponentType<{ size?: number; className?: string; 'aria-hidden'?: boolean }>

const KIND_KEYS: Record<string, string> = { summary: 'mail.kind.summary', todo: 'mail.kind.todo', question: 'mail.kind.question', note: 'mail.kind.note' }
const SYSTEM_ROLES = new Set(['inbox', 'drafts', 'sent', 'junk', 'trash', 'archive'])
const SYSTEM_FOLDERS: Array<{ role: string; labelKey: string; Icon: FolderIcon }> = [
  { role: 'inbox', labelKey: 'mail.folder.inbox', Icon: Inbox },
  { role: 'sent', labelKey: 'mail.folder.sent', Icon: Send },
  { role: 'junk', labelKey: 'mail.folder.junk', Icon: ShieldAlert },
  { role: 'trash', labelKey: 'mail.folder.trash', Icon: Trash2 },
  { role: 'archive', labelKey: 'mail.folder.archive', Icon: Archive },
]

function ListSkeleton({ rows = 6 }: { rows?: number }) {
  const tr = useMailTranslator()
  return <div role="status" aria-busy="true">
    <span className={ui.srOnly}>{tr('mail.loadingMessages')}</span>
    <div className={styles.skeletonList} aria-hidden>
      {Array.from({ length: rows }, (_, i) => <div key={i} className={styles.skeletonRow}>
        <span className={styles.skeletonDot} />
        <span className={styles.skeletonLines}>
          <span className={clsx(styles.bone, styles.boneFrom)} />
          <span className={clsx(styles.bone, styles.boneSubject)} />
          <span className={clsx(styles.bone, styles.bonePreview)} />
        </span>
        <span className={clsx(styles.bone, styles.boneTime)} />
      </div>)}
    </div>
  </div>
}

function FolderSkeleton({ rows = 7 }: { rows?: number }) {
  return <div aria-hidden>
    {Array.from({ length: rows }, (_, i) => <div key={i} className={styles.skeletonFolder}>
      <span className={styles.skeletonFolderIcon} />
      <span className={clsx(styles.skeletonFolderLabel, i % 3 === 1 && styles.skeletonFolderShort)} />
      {i % 3 === 0 ? <span className={styles.skeletonFolderCount} /> : null}
    </div>)}
  </div>
}

function ReadingSkeleton() {
  const tr = useMailTranslator()
  return <div role="status" aria-busy="true">
    <span className={ui.srOnly}>{tr('mail.loadingMessages')}</span>
    <div className={styles.readingSkeleton} aria-hidden>
      <span className={styles.skeletonSubject} />
      <div className={styles.skeletonSender}>
        <span className={styles.skeletonAvatar} />
        <span className={styles.skeletonSenderLines}>
          <span className={styles.skeletonSenderName} />
          <span className={styles.skeletonSenderMeta} />
        </span>
      </div>
      <div className={styles.skeletonParagraph}>
        <span className={styles.skeletonLine} />
        <span className={styles.skeletonLine} />
        <span className={clsx(styles.skeletonLine, styles.skeletonLineMedium)} />
        <span className={styles.skeletonLine} />
        <span className={clsx(styles.skeletonLine, styles.skeletonLineShort)} />
      </div>
    </div>
  </div>
}

/** Draft bodies are block trees; render them through the same email HTML as sending. */
function DraftBodyPreview({ draft }: { draft: Draft }) {
  const tr = useMailTranslator()
  const preview = draftPreview(draft.blocks, draft.body, draft.subject)
  if (preview.empty) return <EmptyState icon={<FileText size={20} aria-hidden />} title={tr('common.emptyDraft')} />
  return <iframe className={styles.draftPreview} sandbox="" referrerPolicy="no-referrer" srcDoc={preview.html} title={tr('mail.draftPreviewTitle')} />
}

/** Read cached content as text or host-sanitised HTML. Nothing else writes markup into the DOM. */
export function CachedMail({ api, accounts, accountsReady = true, locale, onBusy, onAccountsChanged }: { api: MailApi; accounts: AccountChoice[]; accountsReady?: boolean; locale?: MailLocale; onBusy?: (busy: boolean) => void; onAccountsChanged?: () => void }) {
  const tr = useMailTranslator()
  const trRef = useRef(tr)
  trRef.current = tr
  const [accountId, setAccountId] = useState('')
  const [folders, setFolders] = useState<Folder[]>([])
  const [folderId, setFolderId] = useState('')
  const [messages, setMessages] = useState<Summary[]>([])
  const [showDrafts, setShowDrafts] = useState(false)
  const [drafts, setDrafts] = useState<DraftSummary[]>([])
  const [compose, setCompose] = useState<ComposeSeed | null>(null)
  const [composeKey, setComposeKey] = useState(0)
  const [reviewRequest, setReviewRequest] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const [openDraft, setOpenDraft] = useState<Draft | null>(null)
  const [opened, setOpened] = useState<{ message: Message } | null>(null)
  const [inlineImages, setInlineImages] = useState<Record<string, string>>({})
  const [remoteImages, setRemoteImages] = useState<Record<string, string>>({})
  const [remotePolicy, setRemotePolicy] = useState<'block' | 'allow'>('block')
  const [remoteLoading, setRemoteLoading] = useState(false)
  const [blockedImages, setBlockedImages] = useState(0)
  const [annotations, setAnnotations] = useState<Annotation[]>([])
  const [note, setNote] = useState('')
  const [noteKind, setNoteKind] = useState('note')
  const [preview, setPreview] = useState<Preview | null>(null)
  const [download, setDownload] = useState<{ url: string; name: string } | null>(null)
  const downloadLinkRef = useRef<HTMLAnchorElement>(null)
  const [loading, setLoading] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const [syncingFolderId, setSyncingFolderId] = useState('')
  const [busy, setBusyState] = useState('')
  const [writeBusy, setWriteBusyState] = useState('')
  const [openingMessageId, setOpeningMessageId] = useState('')
  const [openingDraftId, setOpeningDraftId] = useState('')
  const [error, setError] = useState('')
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [aiOpen, setAiOpen] = useState(false)
  const [mobilePane, setMobilePane] = useState<'folders' | 'list' | 'reading'>('list')
  const rail = useSyncExternalStore(subscribeRail, railSnapshot, railServerSnapshot)
  const railActive = rail.active
  const railSelection = rail.selection
  const railAccount = rail.accountId
  const railRefresh = rail.refresh
  const railReview = rail.review
  const railGeneration = rail.generation
  const railRef = useRef({ active: railActive, selection: railSelection, account: railAccount, generation: railGeneration, refresh: railRefresh, review: railReview })
  railRef.current = { active: railActive, selection: railSelection, account: railAccount, generation: railGeneration, refresh: railRefresh, review: railReview }
  const alive = useRef(true)
  const epoch = useRef(0)
  const busyRef = useRef('')
  const writeRef = useRef('')
  const openedRef = useRef<{ message: Message } | null>(null)
  openedRef.current = opened
  const htmlBodyRef = useRef<HTMLDivElement>(null)
  const accountRef = useRef('')
  const folderRef = useRef('')
  const syncSeq = useRef(0)
  const syncingRef = useRef(false)
  const pendingSync = useRef<{ account: string; folderId?: string; folderPath?: string } | null>(null)
  const folderSyncedAt = useRef<Record<string, number>>({})
  const showDraftsRef = useRef(false)
  showDraftsRef.current = showDrafts
  const remoteLoadingRef = useRef(false)
  useEffect(() => {
    alive.current = true
    claimRailGeneration()
    return () => { alive.current = false; epoch.current++ }
  }, [])
  useBusyReport(onBusy, writeBusy === 'note')
  useEffect(() => {
    if (railAccount && accounts.some(a => a.id === railAccount) && railAccount !== accountId) { setShowDrafts(false); setAccountId(railAccount); return }
    if (!accountId && accounts[0]?.id) setAccountId(accounts[0].id)
    // The account list changed (added/removed in settings): tell the rail list to reload folders and counts.
    bumpRailRefresh()
  }, [accounts, accountId, railAccount])
  useEffect(() => {
    let live = true
    api('settings/get', {}).then((value: { remoteImagePolicy?: string } | undefined) => {
      if (!live) return
      setRemotePolicy(value?.remoteImagePolicy === 'allow' ? 'allow' : 'block')
    }).catch(() => undefined)
    return () => { live = false }
  }, [api])

  // Each snapshot of the reading surface is owned by a generation. Older replies cannot populate or clear it.
  const fresh = (): number => ++epoch.current
  const owned = (token: number): boolean => alive.current && epoch.current === token
  const setBusy = (label: string, token = epoch.current) => { busyRef.current = label; if (alive.current && epoch.current === token) setBusyState(label) }
  const beginWrite = (label: string): void => { writeRef.current = label; if (alive.current) setWriteBusyState(label) }
  const endWrite = (): void => { writeRef.current = ''; if (alive.current) setWriteBusyState('') }
  const clearReading = () => {
    openedRef.current = null
    setOpened(null)
    setOpeningMessageId('')
    setOpeningDraftId('')
    setAiOpen(false)
    setInlineImages({})
    setRemoteImages(old => Object.keys(old).length > 0 ? {} : old)
    setRemoteLoading(false)
    remoteLoadingRef.current = false
    setBlockedImages(0)
    setAnnotations([])
    setPreview(null)
    setNote('')
  }

  const loadDrafts = (account: string) => {
    api('drafts/list', { accountId: account, limit: 50 })
      .then(page => { if (alive.current && accountRef.current === account) setDrafts(Array.isArray(page?.items) ? page.items : []) })
      .catch(() => undefined)
  }

  /** Refresh the current folder's cached list without touching the reading pane or clearing rows. */
  const reloadFolderQuietly = async (folder: Folder, seq: number): Promise<void> => {
    const account = accountRef.current
    try {
      const page = await api('messages/list', { accountId: account, folderId: folder.id, limit: 30 })
      if (!alive.current || syncSeq.current !== seq || accountRef.current !== account || folderRef.current !== folder.id) return
      setMessages(Array.isArray(page?.items) ? page.items : [])
    } catch (e) {
      if (alive.current && syncSeq.current === seq && accountRef.current === account) setError(errorText(e, trRef.current))
    }
  }

  /**
   * Network sync runs after the local cache is already on screen. A folder target
   * syncs that folder's newest page; an omitted target refreshes folders and the
   * account's default inbox. Only one IMAP sync runs at a time; a newer click
   * queues behind it.
   */
  const runSync = async (account: string, target?: { folderId?: string; folderPath?: string }): Promise<void> => {
    if (!account || !alive.current) return
    if (syncingRef.current) {
      pendingSync.current = { account, ...target }
      return
    }
    syncingRef.current = true
    const seq = ++syncSeq.current
    setSyncing(true)
    setSyncingFolderId(target?.folderId ?? '')
    try {
      await api('accounts/sync', { accountId: account, ...(target?.folderPath ? { folderPath: target.folderPath } : {}) })
      if (!alive.current || syncSeq.current !== seq || accountRef.current !== account) return
      if (target?.folderPath) folderSyncedAt.current[target.folderPath] = Date.now()
      const list: Folder[] = await api('folders/list', { accountId: account })
      if (!alive.current || syncSeq.current !== seq || accountRef.current !== account) return
      const nextFolders = Array.isArray(list) ? list : []
      setFolders(nextFolders)
      loadDrafts(account)
      if (!showDraftsRef.current && folderRef.current) {
        const folder = nextFolders.find(f => f.id === folderRef.current)
        if (folder) await reloadFolderQuietly(folder, seq)
      } else if (!showDraftsRef.current && !folderRef.current) {
        // The first sync populated folders from an initially empty cache: open
        // the inbox (or first selectable folder) instead of leaving a blank pane.
        const first = nextFolders.find(f => f.role === 'inbox') ?? nextFolders[0]
        if (first) {
          folderSyncedAt.current[first.path] = Date.now()
          await listFolder(first, true, true, false)
        }
      }
    } catch (e) {
      if (alive.current && syncSeq.current === seq && accountRef.current === account) setError(errorText(e, trRef.current))
    } finally {
      if (syncSeq.current === seq) {
        syncingRef.current = false
        if (alive.current) { setSyncing(false); setSyncingFolderId('') }
        const pending = pendingSync.current
        pendingSync.current = null
        if (pending && alive.current && accountRef.current === pending.account) void runSync(pending.account, pending)
      }
    }
  }

  const syncFolderNow = (folder: Folder) => {
    const account = accountRef.current
    if (!account) return
    // Stamp at queue time so repeated clicks while one sync is in flight do not queue duplicates.
    folderSyncedAt.current[folder.path] = Date.now()
    void runSync(account, { folderId: folder.id, folderPath: folder.path })
  }

  const maybeSyncFolder = (folder: Folder) => {
    const stale = Date.now() - (folderSyncedAt.current[folder.path] ?? 0) > 60_000
    if (stale) syncFolderNow(folder)
  }

  const loadAccount = async (next: string, token: number): Promise<void> => {
    if (!alive.current || epoch.current !== token) return
    const sameAccount = accountRef.current === next
    accountRef.current = next
    setAccountId(next)
    if (!sameAccount) {
      syncSeq.current += 1
      syncingRef.current = false
      pendingSync.current = null
      folderSyncedAt.current = {}
      setSyncing(false)
      setSyncingFolderId('')
      setFolders([])
      folderRef.current = ''
      setFolderId('')
      setShowDrafts(false)
      setOpenDraft(null)
      setMessages([])
      clearReading()
    }
    setError('')
    if (!next) { setFolders([]); return }
    setLoading(true)
    setBusy('folders', token)
    try {
      // Local folders and cached messages render first; the network sync follows in the background.
      const list: Folder[] = await api('folders/list', { accountId: next })
      if (!owned(token)) return
      const nextFolders = Array.isArray(list) ? list : []
      setFolders(nextFolders)
      loadDrafts(next)
      const current = folderRef.current ? nextFolders.find(f => f.id === folderRef.current) : undefined
      const first = current ?? nextFolders.find(f => f.role === 'inbox') ?? nextFolders[0]
      if (first) await listFolder(first, true, false, false)
      if (alive.current && accountRef.current === next) {
        if (first) {
          folderSyncedAt.current[first.path] = Date.now()
          void runSync(next, { folderId: first.id, folderPath: first.path })
        } else void runSync(next)
      }
    } catch (e) { if (owned(token)) setError(errorText(e, trRef.current)) }
    finally { if (owned(token)) { setLoading(false); setBusy('', token) } }
  }

  const listFolder = async (folder: Folder, force = false, keepError = false, preserveReading = false): Promise<void> => {
    if (writeRef.current && !force) return
    const token = fresh()
    const account = accountRef.current
    const sameFolder = folderRef.current === folder.id
    setBusy('messages', token)
    if (!keepError) setError('')
    if (!(preserveReading && sameFolder)) clearReading()
    setShowDrafts(false)
    folderRef.current = folder.id
    setFolderId(folder.id)
    publishRailSelection({ kind: 'folder', folderId: folder.id, folderPath: folder.path, label: folderLabel(folder) })
    if (!preserveReading || !sameFolder) setMessages([])
    setLoading(true)
    try {
      const page = await api('messages/list', { accountId: account, folderId: folder.id, limit: 30 })
      if (owned(token)) setMessages(Array.isArray(page?.items) ? page.items : [])
    } catch (e) { if (owned(token)) setError(errorText(e, trRef.current)) }
    finally { if (owned(token)) { setLoading(false); setBusy('', token) } }
  }

  useEffect(() => {
    if (!accountId) return
    publishRailAccount(accountId)
    const token = fresh()
    void loadAccount(accountId, token)
    // loadAccount is the single owner of an account snapshot; depending on it would restart the sync.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accountId])

  // Rail list selection drives the mailbox list column: folder switch or drafts view.
  useEffect(() => {
    if (!railSelection) return
    if (railSelection.kind === 'drafts') {
      if (writeRef.current) return
      setShowDrafts(true)
      setOpenDraft(null)
      clearReading()
      setMobilePane('list')
      return
    }
    if (!railSelection.folderId) return
    const folder = folders.find(f => f.id === railSelection.folderId)
    if (!folder) return
    if (!showDraftsRef.current && folderRef.current === folder.id) return
    if (writeRef.current) return
    setMobilePane('list')
    void listFolder(folder, true, false, true)
    maybeSyncFolder(folder)
    // listFolder/maybeSyncFolder read refs; the selection token is the trigger.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [railSelection, folders])

  // Mailbox mutations (mark read, trash, sync) tell the rail list to reload counts.
  useEffect(() => {
    if (railRefresh === 0) return
    // The list itself owns its reload; the mailbox only refreshes its folder counts for the open account.
    if (!accountId || busyRef.current) return
    api('folders/list', { accountId }).then(list => {
      if (alive.current && Array.isArray(list)) setFolders(list)
    }).catch(() => undefined)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [railRefresh])

  // Rail "send review" entry opens the review overlay in the mailbox.
  useEffect(() => {
    if (railReview === 0) return
    setAiOpen(false)
    setReviewRequest('')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [railReview])

  useEffect(() => {
    if (!showDrafts || !accountId) return
    let live = true
    setLoading(true)
    api('drafts/list', { accountId, limit: 50 })
      .then(page => { if (live) setDrafts(Array.isArray(page?.items) ? page.items : []) })
      .catch(() => { if (live) setDrafts([]) })
      .finally(() => { if (live) setLoading(false) })
    return () => { live = false }
  }, [showDrafts, accountId, api])

  const readAnnotations = async (messageId: string, token: number): Promise<boolean> => {
    try {
      const list = await api('annotations/list', { messageId })
      if (owned(token)) setAnnotations(Array.isArray(list) ? list : [])
      return true
    } catch (e) {
      if (owned(token)) { setError(errorText(e, trRef.current)); if (openedRef.current?.message.id !== messageId) setAnnotations([]) }
      return false
    }
  }

  const openMessage = async (id: string) => {
    if (writeRef.current === 'trash') return
    const token = fresh()
    setBusy('message', token)
    setError('')
    clearReading()
    setOpeningMessageId(id)
    setLoading(true)
    setMobilePane('reading')
    const wasUnread = messages.some(item => item.id === id && item.seen === false)
    try {
      const result = await api('messages/get', { messageId: id })
      if (!owned(token) || !result?.message?.id) return
      openedRef.current = result
      setOpened(result)
      void loadInlineImages(result.message, token)
      await readAnnotations(id, token)
      // Opening marks the message read on the server (best effort: a cached copy still renders offline).
      if (wasUnread || result.message.seen === false) {
        setMessages(old => old.map(item => item.id === id ? { ...item, seen: true } : item))
        openedRef.current = { ...result, message: { ...result.message, seen: true } }
        setOpened(openedRef.current)
        bumpRailRefresh()
        // A fresh idempotency key per open: the same message can be marked read again
        // after the owner marks it unread, and a reused key would be replayed without
        // touching the server (the read state would silently revert on the next sync).
        api('messages/update', { messageIds: [id], seen: true, requestId: rid() })
          .then(() => {
            if (!alive.current) return
            const account = accountRef.current
            if (account) api('folders/list', { accountId: account }).then(list => { if (alive.current && Array.isArray(list)) setFolders(list) }).catch(() => undefined)
            bumpRailRefresh()
          })
          .catch(() => {
            // Marking read is best effort; keep the message visible and let the next sync correct the flag.
          })
      }
    } catch (e) { if (owned(token)) setError(errorText(e, trRef.current)) }
    finally {
      setOpeningMessageId(current => current === id ? '' : current)
      if (owned(token)) { setLoading(false); setBusy('', token) }
    }
  }

  /** Draft list rows are summaries; the reading pane fetches the full draft before rendering its body. */
  const openDraftById = async (id: string) => {
    if (writeRef.current === 'trash') return
    const token = fresh()
    setBusy('draft', token)
    setError('')
    clearReading()
    setOpeningDraftId(id)
    setOpenDraft(null)
    setMobilePane('reading')
    try {
      const result = await api('drafts/get', { draftId: id }) as Draft
      if (!owned(token)) return
      if (result?.id !== id) throw new Error(tr('mail.error.draftMismatch'))
      setOpenDraft(result)
    } catch (e) {
      if (owned(token)) { setError(errorText(e, trRef.current)); setMobilePane('list') }
    } finally {
      setOpeningDraftId(current => current === id ? '' : current)
      if (owned(token)) setBusy('', token)
    }
  }

  /** Load cached cid: images locally; remote image URLs are never requested. */
  const loadInlineImages = async (message: Message, token: number): Promise<void> => {
    const hasInline = (message.attachments ?? []).some(a => a.disposition === 'inline' && a.contentId && a.contentType?.startsWith('image/'))
    if (!message.bodyHtml || !hasInline) return
    try {
      const result = await api('messages/inline-images', { messageId: message.id }) as { images?: Array<{ contentId: string; contentType: string; dataBase64: string }> }
      if (!owned(token)) return
      const map: Record<string, string> = {}
      for (const image of result?.images ?? []) {
        if (typeof image.contentId !== 'string' || typeof image.dataBase64 !== 'string' || !image.contentType?.startsWith('image/')) continue
        map[image.contentId.trim().toLowerCase()] = `data:${image.contentType};base64,${image.dataBase64}`
      }
      setInlineImages(map)
    } catch { /* no cached inline bytes: keep the blocked placeholder */ }
  }

  /** Fetch remote images through the host memory proxy; images stay as in-memory data URLs only. */
  const loadRemoteImages = async (): Promise<void> => {
    const current = openedRef.current?.message
    if (!current?.bodyHtml || remoteLoadingRef.current || remotePolicy !== 'allow') return
    const root = htmlBodyRef.current
    if (!root) return
    const sources = [...new Set([...root.querySelectorAll<HTMLImageElement>('img[data-dsh-mail-blocked="image"]')]
      .map(img => img.getAttribute('data-blocked-src')?.trim() ?? '')
      .filter(src => /^https?:\/\//i.test(src) && !remoteImages[src]))].slice(0, 20)
    if (sources.length === 0) return
    const token = epoch.current
    remoteLoadingRef.current = true
    setRemoteLoading(true)
    setError('')
    let failures = 0
    let total = 0
    const next: Record<string, string> = {}
    try {
      for (const source of sources) {
        if (!owned(token) || openedRef.current?.message.id !== current.id) return
        try {
          const result = await api('messages/remote-image', { messageId: current.id, url: source }) as { contentType?: string; size?: number; dataBase64?: string }
          if (!owned(token) || openedRef.current?.message.id !== current.id) return
          if (typeof result?.dataBase64 !== 'string' || !result.contentType?.startsWith('image/')) { failures += 1; continue }
          const size = typeof result.size === 'number' ? result.size : Math.ceil(result.dataBase64.length * 0.75)
          if (total + size > 8 * 1024 * 1024) { failures += 1; continue }
          total += size
          next[source] = `data:${result.contentType};base64,${result.dataBase64}`
        } catch { failures += 1 }
      }
      if (owned(token) && openedRef.current?.message.id === current.id) {
        setRemoteImages(old => ({ ...old, ...next }))
        if (failures > 0) setError(tr('mail.error.remoteImages', undefined, { count: failures }))
      }
    } finally {
      if (owned(token) && openedRef.current?.message.id === current.id) {
        remoteLoadingRef.current = false
        if (alive.current) setRemoteLoading(false)
      }
    }
  }

  useEffect(() => {
    const root = htmlBodyRef.current
    if (!root) return
    const images = root.querySelectorAll<HTMLImageElement>('img[data-dsh-mail-blocked="image"]')
    for (const img of images) {
      const blockedSrc = img.getAttribute('data-blocked-src')?.trim() ?? ''
      const match = /^cid:(.+)$/i.exec(blockedSrc)
      let dataUrl: string | undefined
      let remote = false
      if (match?.[1]) {
        let cid = match[1].trim()
        try { cid = decodeURIComponent(cid) } catch { /* keep raw cid */ }
        dataUrl = inlineImages[cid.toLowerCase()]
      } else if (/^https?:\/\//i.test(blockedSrc)) {
        dataUrl = remotePolicy === 'allow' ? remoteImages[blockedSrc] : undefined
        remote = dataUrl !== undefined
      }
      if (!dataUrl) continue
      img.setAttribute('src', dataUrl)
      img.removeAttribute('data-blocked-src')
      img.removeAttribute('data-dsh-mail-blocked')
      img.setAttribute(remote ? 'data-dsh-mail-remote' : 'data-dsh-mail-inline', 'true')
    }
    setBlockedImages(root.querySelectorAll('img[data-dsh-mail-blocked="image"]').length)
  }, [opened?.message.id, opened?.message.bodyHtml, inlineImages, remoteImages, remotePolicy])

  useEffect(() => {
    if (remotePolicy !== 'allow') setRemoteImages(old => Object.keys(old).length > 0 ? {} : old)
  }, [remotePolicy])

  useEffect(() => {
    if (remotePolicy !== 'allow' || !opened?.message?.bodyHtml) return
    void loadRemoteImages()
    // Auto-load only when the message or policy changes; state updates after a load do not restart it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opened?.message.id, opened?.message.bodyHtml, remotePolicy])

  // The download anchor lives inside the plugin component tree; clicking it is
  // how a browser initiates the save without appending nodes to document.body.
  useEffect(() => {
    if (!download) return
    const link = downloadLinkRef.current
    if (link) link.click()
    const timer = setTimeout(() => {
      URL.revokeObjectURL(download.url)
      if (alive.current) setDownload(null)
    }, 1000)
    return () => clearTimeout(timer)
  }, [download])

  const addNote = async (event: FormEvent) => {
    event.preventDefault()
    const messageId = openedRef.current?.message.id
    if (writeRef.current) return
    if (!messageId || !note.trim()) { setError(tr('mail.error.noteEmpty')); return }
    const token = epoch.current
    const body = note
    beginWrite('note')
    setError('')
    try {
      await api('annotations/add', { messageId, kind: noteKind, body, anchor: { type: 'message' }, requestId: rid() })
      if (!owned(token)) return
      setNote('')
      await readAnnotations(messageId, token)
    } catch (e) { if (owned(token)) setError(errorText(e, trRef.current)) }
    finally { endWrite() }
  }

  const setNoteStatus = async (id: string, status: 'open' | 'resolved') => {
    const messageId = openedRef.current?.message.id
    if (!messageId || writeRef.current) return
    const token = epoch.current
    beginWrite('note')
    setError('')
    try { await api('annotations/status', { annotationId: id, status }); if (owned(token)) await readAnnotations(messageId, token) }
    catch (e) { if (owned(token)) setError(errorText(e, trRef.current)) }
    finally { endWrite() }
  }

  const previewAttachment = async (attachment: Attachment) => {
    if (writeRef.current) return
    const token = epoch.current
    const image = attachment.contentType?.startsWith('image/') === true
    beginWrite(`attachment-preview:${attachment.id}`)
    setError('')
    try {
      if (image) {
        if ((attachment.size ?? 0) > 8 * 1024 * 1024) {
          if (owned(token)) setPreview({ filename: attachment.filename, contentType: attachment.contentType })
          return
        }
        const result: Preview = await api('messages/attachment-file', { attachmentId: attachment.id })
        if (owned(token)) setPreview(result)
      } else {
        const result: Preview = await api('messages/attachment', { attachmentId: attachment.id })
        if (owned(token)) setPreview(result)
      }
    } catch (e) { if (owned(token)) setError(errorText(e, trRef.current)) }
    finally { endWrite() }
  }

  const downloadAttachment = async (attachment: Attachment) => {
    if (writeRef.current) return
    const token = epoch.current
    beginWrite(`attachment-download:${attachment.id}`)
    setError('')
    try {
      const file = await api('messages/attachment-file', { attachmentId: attachment.id }) as { filename?: string; contentType?: string; dataBase64?: string }
      if (!owned(token) || typeof file?.dataBase64 !== 'string') return
      const blob = base64ToBlob(file.dataBase64, file.contentType || attachment.contentType || 'application/octet-stream')
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = safeFileName(file.filename || attachment.filename)
      document.body.appendChild(link)
      link.click()
      link.remove()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch (e) { if (owned(token)) setError(errorText(e, trRef.current)) }
    finally { endWrite() }
  }

  const updateMessage = async (patch: { seen?: boolean; flagged?: boolean }) => {
    const current = openedRef.current
    if (!current || writeRef.current) return
    const token = epoch.current
    const messageId = current.message.id
    beginWrite('message-write')
    setError('')
    try {
      await api('messages/update', { messageIds: [messageId], ...patch, requestId: rid() })
      if (!alive.current) return
      setMessages(old => old.map(item => item.id === messageId ? { ...item, ...patch } : item))
      bumpRailRefresh()
      if (patch.seen === false) {
        if (owned(token)) { clearReading(); setMobilePane('list') }
      } else if (owned(token)) {
        openedRef.current = { message: { ...current.message, ...patch } }
        setOpened(openedRef.current)
      }
    } catch (e) { if (owned(token)) setError(errorText(e, trRef.current)) }
    finally { endWrite() }
  }

  const message = opened?.message
  const openingMessage = busy === 'message'
  const readingLoading = openingMessage || busy === 'draft' || (loading && folders.length === 0 && !message)

  const paneHead = (title: ReactNode, meta?: ReactNode, actions?: ReactNode, back?: () => void, backLabel = tr('mail.backToList')) => <div className={styles.paneHead}>
    {back ? <IconButton className={clsx(styles.mobileOnly, styles.headIcon)} label={backLabel} onClick={back}><ChevronLeft size={18} aria-hidden /></IconButton> : null}
    <div className={styles.paneTitleWrap}>
      <h2 className={styles.paneTitle}>{title}</h2>
      {meta ? <span className={styles.paneMeta}>{meta}</span> : null}
    </div>
    {actions ? <div className={styles.paneHeadActions}>{actions}</div> : null}
  </div>

  const accountPicker = accounts.length > 1
    ? <div className={styles.accountBox}>
      <span className={styles.accountLabel}>{tr('mail.account.read')}</span>
      <select className={styles.accountSelect} value={accountId} onChange={e => { if (!writeRef.current) { setShowDrafts(false); setAccountId(e.currentTarget.value) } }} disabled={writeBusy !== ''}>
        {accounts.map(a => <option key={a.id} value={a.id}>{`${a.email}${a.displayName ? ' · ' + a.displayName : ''}`}</option>)}
      </select>
    </div>
    : null

  const previewImage = preview?.contentType?.startsWith('image/') === true
  const attachmentPreview = preview ? <section className={styles.previewPanel} aria-label={tr('mail.attachmentPreview.aria', undefined, { filename: preview.filename ?? '' })}>
    <div className={ui.between}>
      <h3 className={ui.cardTitle}>{tr(previewImage ? 'mail.preview.image' : 'mail.preview.text', undefined, { filename: preview.filename ?? '' })}</h3>
      <Button variant="ghost" size="sm" onClick={() => setPreview(null)}>{tr('common.close')}</Button>
    </div>
    {preview.truncated ? <InlineNote tone="warning">{tr('mail.preview.truncated')}</InlineNote> : null}
    {previewImage
      ? preview.dataBase64
        ? <img className={styles.previewImage} src={`data:${preview.contentType};base64,${preview.dataBase64}`} alt={preview.filename || tr('mail.preview.imageAlt')} />
        : <p className={ui.muted}>{tr('mail.preview.imageTooLarge')}</p>
      : preview.dataBase64
        ? (() => {
          const decoded = decodePreview(preview.dataBase64)
          return decoded.ok
            ? <pre className={clsx(styles.plainBody, styles.monoBody)}>{decoded.text || tr('common.emptyBody')}</pre>
            : <InlineNote tone="error">{tr('mail.preview.decodeError')}</InlineNote>
        })()
        : <p className={ui.muted}>{preview.contentType?.startsWith('text/')
          ? tr('mail.preview.noText')
          : tr('mail.preview.noInline', undefined, { type: preview.contentType || tr('common.unknownType') })}</p>}
  </section> : null

  const attachmentList = message?.attachments?.length ? <section className={styles.attachmentPanel} aria-labelledby="mail-cached-attachments-title">
    <h3 id="mail-cached-attachments-title" className={ui.cardTitle}>{tr('mail.attachmentsCount', undefined, { count: message.attachments.length })}</h3>
    <ul className={styles.attachmentList}>{message.attachments.map(a => {
      const image = a.contentType?.startsWith('image/') === true
      const canPreview = a.readable || image
      return <li key={a.id} className={styles.attachmentRow}>
        <span className={ui.min0}>
          <strong className={ui.wrap}>{a.filename}</strong>
          <span className={styles.attachmentMeta}>{`${a.contentType || tr('common.unknownType')} · ${bytes(a.size)}`}</span>
        </span>
        <span className={styles.attachmentActions}>
          {canPreview ? <Button
            variant="secondary"
            size="sm"
            busy={writeBusy === `attachment-preview:${a.id}`}
            disabled={writeBusy !== '' || !a.downloaded}
            icon={<FileText size={14} aria-hidden />}
            title={a.downloaded ? (image ? tr('mail.attachment.viewImage') : tr('mail.attachment.readText')) : tr('mail.attachment.notCached')}
            onClick={() => { void previewAttachment(a) }}
          >{image ? tr('mail.attachment.image') : tr('mail.attachment.preview')}</Button> : null}
          {a.downloaded
            ? <Button
              variant="secondary"
              size="sm"
              busy={writeBusy === `attachment-download:${a.id}`}
              disabled={writeBusy !== ''}
              icon={<Download size={14} aria-hidden />}
              title={tr('mail.attachment.downloadHint')}
              onClick={() => { void downloadAttachment(a) }}
            >{tr('mail.attachment.download')}</Button>
            : <Button variant="secondary" size="sm" disabled icon={<Download size={14} aria-hidden />}>{tr('mail.attachment.notCachedShort')}</Button>}
        </span>
      </li>
    })}</ul>
  </section> : null

  const noteItems = annotations.map(a => <li key={a.id} className={styles.noteItem}>
    <div className={styles.noteHead}>
      <span className={ui.state}>{KIND_KEYS[a.kind] ? tr(KIND_KEYS[a.kind] ?? '') : a.kind}</span>
      <span className={ui.muted}>{a.status === 'resolved' ? tr('mail.annotation.resolved') : a.status === 'open' ? tr('mail.annotation.open') : copy(a.status)}</span>
    </div>
    <pre className={styles.noteBody}>{copy(a.body)}</pre>
    <Button variant="ghost" size="sm" disabled={writeBusy !== ''} onClick={() => { void setNoteStatus(a.id, a.status === 'resolved' ? 'open' : 'resolved') }}>
      {a.status === 'resolved' ? tr('mail.annotation.reopen') : tr('mail.annotation.resolve')}
    </Button>
  </li>)

  const annotationsPanel = <aside className={styles.annotations} aria-labelledby="mail-annotations-title">
    <h3 id="mail-annotations-title" className={styles.annotationsTitle}>{tr('mail.annotations.title')}</h3>
    <p className={styles.annotationHelp}>{tr('mail.annotations.help')}</p>
    {annotations.length === 0 ? <span className={ui.muted}>{tr('mail.annotations.empty')}</span> : <ul className={styles.noteList}>{noteItems}</ul>}
    <form onSubmit={addNote} className={styles.noteForm}>
      <Field label={tr('mail.annotations.kind')}>
        <Select value={noteKind} disabled={writeBusy === 'note'} onChange={e => setNoteKind(e.currentTarget.value)}>
          {Object.entries(KIND_KEYS).map(([value, key]) => <option key={value} value={value}>{tr(key)}</option>)}
        </Select>
      </Field>
      <Field label={tr('mail.annotations.body')}><TextArea rows={4} maxLength={8000} value={note} disabled={writeBusy === 'note'} onChange={e => setNote(e.currentTarget.value)} /></Field>
      <Submit busy={writeBusy === 'note'} disabled={writeBusy !== ''}>{tr('mail.annotations.add')}</Submit>
    </form>
  </aside>

  const systemFolders = SYSTEM_FOLDERS
    .map(meta => ({ ...meta, folder: folders.find(f => f.role === meta.role) }))
    .filter((entry): entry is { role: string; labelKey: string; Icon: FolderIcon; folder: Folder } => entry.folder !== undefined)
  const otherFolders = folders.filter(f => !SYSTEM_ROLES.has(f.role ?? ''))
  const folderLabel = (f: Folder) => {
    const system = SYSTEM_FOLDERS.find(meta => meta.role === f.role)
    return system?.labelKey ? tr(system.labelKey) : f.path
  }
  const folderRow = (f: Folder) => {
    const meta = SYSTEM_FOLDERS.find(entry => entry.role === f.role)
    const Icon = meta?.Icon ?? Folder
    const active = !showDrafts && folderId === f.id
    const hasUnread = typeof f.unseen === 'number' && f.unseen > 0
    return <button key={f.id} type="button" className={styles.folderItem} aria-current={active || undefined} title={folderLabel(f)}
      onClick={() => { setMobilePane('list'); void listFolder(f); maybeSyncFolder(f) }}>
      <Icon size={16} aria-hidden className={styles.folderIcon} />
      <span className={clsx(styles.folderName, hasUnread && styles.unreadFolder)}>{folderLabel(f)}</span>
      {hasUnread ? <CountBadge unread count={f.unseen ?? 0} label={tr('mail.rail.unread', undefined, { count: f.unseen ?? 0 })} /> : null}
    </button>
  }

  const folderMeta = accounts.length === 1 ? (accounts[0]?.email ?? '') : accounts.length > 1 ? tr('mail.multiAccount') : ''
  const folderPane = <aside className={clsx(styles.pane, styles.folderPane)} data-pane="folders">
    {paneHead(tr('mail.folders.title'), folderMeta)}
    {accountPicker}
    <div className={styles.paneScroll}>
      {loading && folders.length === 0
        ? <div role="status" aria-busy="true"><span className={ui.srOnly}>{tr('mail.folders.loading')}</span><div className={styles.folderTree}><FolderSkeleton /></div></div>
        : <nav className={styles.folderTree} aria-label={tr('mail.folders.aria')}>
          {systemFolders.filter(entry => entry.role === 'inbox').map(entry => folderRow(entry.folder))}
          <button type="button" className={styles.folderItem} aria-current={showDrafts || undefined}
            onClick={() => { setShowDrafts(true); setOpenDraft(null); clearReading(); setMobilePane('list') }}>
            <FilePenLine size={16} aria-hidden className={styles.folderIcon} />
            <span className={styles.folderName}>{tr('mail.folder.drafts')}</span>
            {drafts.length ? <CountBadge count={drafts.length} label={tr('mail.rail.draftCount', undefined, { count: drafts.length })} /> : null}
          </button>
          {systemFolders.filter(entry => entry.role !== 'inbox').map(entry => folderRow(entry.folder))}
          {otherFolders.length ? <div className={styles.folderSep} role="separator" /> : null}
          {otherFolders.map(folderRow)}
        </nav>}
      {!loading && folders.length === 0 ? <EmptyState
        icon={<Folder size={20} aria-hidden />}
        title={tr('mail.folders.empty')}
        description={tr('mail.folders.emptyGuide')}
        action={<Button variant="secondary" size="sm" icon={<RefreshCw size={14} aria-hidden />} disabled={loading || !accountId} onClick={() => { if (accountId) { const token = fresh(); void loadAccount(accountId, token) } }}>{tr('common.refresh')}</Button>}
      /> : null}
    </div>
  </aside>

  const needle = search.trim().toLowerCase()
  const visibleMessages = needle === '' ? messages : messages.filter(m => {
    const hay = [m.subject, m.preview, addresses(m.from), addresses(m.to)].filter(Boolean).join(' ').toLowerCase()
    return hay.includes(needle)
  })
  const currentFolder = folders.find(f => f.id === folderId)
  const listTitle = showDrafts ? tr('mail.folder.drafts') : currentFolder ? folderLabel(currentFolder) : tr('mail.list.title')
  const syncingCurrent = syncing && syncingFolderId !== '' && syncingFolderId === folderId
  const listMeta = showDrafts
    ? (loading && drafts.length === 0 ? '' : tr('mail.list.draftsMeta', undefined, { count: drafts.length }))
    : syncingCurrent && messages.length === 0
      ? tr('mail.list.syncingFolder')
      : folderId && messages.length > 0
        ? (needle ? tr('mail.list.matchedMeta', undefined, { matched: visibleMessages.length, total: messages.length }) : tr('mail.list.messagesMeta', undefined, { count: messages.length }))
        : ''

  const messageRowBusy = (id: string): boolean => openingMessageId === id || (writeBusy === 'trash' && opened?.message?.id === id)
  const listPane = showDrafts ? <section className={clsx(styles.pane, styles.listPane)} data-pane="list">
    {paneHead(tr('mail.folder.drafts'), listMeta, undefined, () => setMobilePane('folders'), tr('mail.backToFolders'))}
    <div className={styles.listScroll}>
      {loading && drafts.length === 0
        ? <ListSkeleton rows={4} />
        : drafts.length
          ? <ul className={styles.rows} aria-label={tr('mail.list.draftsAria')}>
            {drafts.map(d => {
              const busyRow = openingDraftId === d.id
              return <li key={d.id} className={styles.rowLi}>
                <button type="button" className={styles.rowItem} aria-current={openDraft?.id === d.id || undefined} aria-busy={busyRow || undefined}
                  onClick={() => { void openDraftById(d.id) }}>
                  <span className={styles.rowTop}>
                    {busyRow ? <span className={clsx(ui.spinner, styles.rowSpinner)} aria-hidden /> : <span className={styles.readSpacer} aria-hidden />}
                    <span className={styles.rowFrom}>{addresses(d.to) || tr('common.noRecipients')}</span>
                    <span className={styles.rowTime}>{shortStamp(d.updatedAt, tr)}</span>
                  </span>
                  <span className={styles.rowSubjectLine}><span className={styles.rowSubject}>{d.subject || tr('common.noSubject')}</span></span>
                </button>
              </li>
            })}
          </ul>
          : <EmptyState
            icon={<FilePenLine size={20} aria-hidden />}
            title={tr('mail.list.noDrafts')}
            action={<Button variant="secondary" size="sm" icon={<SquarePen size={14} aria-hidden />} disabled={!accounts.length} onClick={() => startCompose('new')}>{tr('mail.action.compose')}</Button>}
          />}
    </div>
  </section> : <section className={clsx(styles.pane, styles.listPane)} data-pane="list">
    {paneHead(listTitle, listMeta, undefined, () => setMobilePane('folders'), tr('mail.backToFolders'))}
    <div className={styles.listScroll}>
      {(loading || syncingCurrent) && messages.length === 0
        ? <ListSkeleton />
        : messages.length
          ? <ul className={styles.rows} aria-label={tr('mail.list.aria')}>
            {visibleMessages.map(m => {
              const busyRow = messageRowBusy(m.id)
              return <li key={m.id} className={styles.rowLi}>
                <button type="button"
                  className={clsx(styles.rowItem, !m.seen && styles.unread)}
                  aria-current={opened?.message?.id === m.id || undefined}
                  aria-busy={busyRow || undefined}
                  onClick={() => { void openMessage(m.id) }}>
                  <span className={styles.rowTop}>
                    {busyRow ? <span className={clsx(ui.spinner, styles.rowSpinner)} aria-hidden />
                      : m.seen ? <span className={styles.readSpacer} aria-hidden /> : <span className={styles.unreadDot} aria-hidden />}
                    <span className={styles.rowFrom}>{addresses(m.from) || tr('common.unknownSender')}</span>
                    <span className={styles.rowTime}>{shortStamp(m.date || m.internalDate, tr)}</span>
                  </span>
                  <span className={styles.rowSubjectLine}>
                    <span className={styles.rowSubject}>{m.subject || tr('common.noSubject')}</span>
                    {m.flagged ? <Star size={14} aria-hidden className={clsx(styles.rowIcon, styles.rowIconFlagged)} /> : null}
                    {m.hasAttachments ? <Paperclip size={14} aria-hidden className={styles.rowIcon} /> : null}
                  </span>
                  <span className={styles.rowPreview}>{m.preview || ''}</span>
                  {m.seen ? null : <span className={ui.srOnly}>{tr('mail.unread')}</span>}
                </button>
              </li>
            })}
          </ul>
          : null}
      {!loading && !syncingCurrent && !folderId && !showDrafts ? <EmptyState icon={<Folder size={20} aria-hidden />} title={tr('mail.list.selectFolder')} /> : null}
      {!loading && !syncingCurrent && folderId && messages.length > 0 && visibleMessages.length === 0 ? <EmptyState
        icon={<Search size={20} aria-hidden />}
        title={tr('mail.list.noMatches')}
        action={<Button variant="secondary" size="sm" onClick={() => setSearch('')}>{tr('mail.list.clearSearch')}</Button>}
      /> : null}
      {!loading && !syncingCurrent && folderId && messages.length === 0 ? <EmptyState
        icon={<Folder size={20} aria-hidden />}
        title={tr('mail.list.noCached')}
        action={<Button variant="secondary" size="sm" icon={<RefreshCw size={14} aria-hidden />} disabled={!currentFolder} onClick={() => { if (currentFolder) syncFolderNow(currentFolder) }}>{tr('common.refresh')}</Button>}
      /> : null}
    </div>
  </section>

  const draftOpen = showDrafts && openDraft !== null
  const readingTitle = draftOpen ? tr('mail.folder.drafts') : tr('mail.read.title')
  const readingMeta = draftOpen && openDraft ? (addresses(openDraft.to) || '') : message ? (addresses(message.from) || '') : ''
  const readingActions = draftOpen && openDraft
    ? <>
      {openDraft.kind && openDraft.kind !== 'new' && typeof openDraft.sourceMessageId === 'string' && accounts.length > 0
        ? <Button variant="secondary" size="sm" icon={<SquarePen size={14} aria-hidden />} disabled={writeBusy !== '' || openDraft.state !== 'open'} onClick={() => { reopenReplyDraft(openDraft) }}>{tr('mail.draft.continue')}</Button>
        : null}
      <IconButton className={styles.headIcon} label={tr('mail.read.closeDraft')} onClick={() => { setOpenDraft(null); setMobilePane('list') }}><X size={16} aria-hidden /></IconButton>
    </>
    : <>
      <Button variant="secondary" size="sm" icon={<Sparkles size={14} aria-hidden />} disabled={!message} aria-pressed={aiOpen || undefined} onClick={() => setAiOpen(open => !open)}>AI</Button>
      <IconButton className={styles.headIcon} label={tr('mail.action.reply')} disabled={!message} onClick={() => { if (message) startCompose('reply') }}><Reply size={16} aria-hidden /></IconButton>
      <IconButton className={styles.headIcon} label={tr('mail.action.replyAll')} disabled={!message} onClick={() => { if (message) startCompose('reply_all') }}><ReplyAll size={16} aria-hidden /></IconButton>
      <IconButton className={styles.headIcon} label={tr('mail.action.forward')} disabled={!message} onClick={() => { if (message) startCompose('forward') }}><Forward size={16} aria-hidden /></IconButton>
      <IconButton className={clsx(styles.headIcon, message?.flagged && styles.rowIconFlagged)} variant={message?.flagged ? 'primary' : 'ghost'} label={message?.flagged ? tr('mail.action.unflag') : tr('mail.action.flag')} disabled={!message || writeBusy !== ''} onClick={() => { void updateMessage({ flagged: !message?.flagged }) }}><Star size={16} aria-hidden /></IconButton>
      <IconButton className={styles.headIcon} label={tr('mail.action.markUnread')} disabled={!message || writeBusy !== ''} onClick={() => { void updateMessage({ seen: false }) }}><MailOpen size={16} aria-hidden /></IconButton>
      <IconButton className={styles.headIcon} variant="danger" label={tr('mail.action.delete')} disabled={!message || writeBusy !== ''} onClick={() => { if (message) void trashMessage(message.id) }}><Trash2 size={16} aria-hidden /></IconButton>
      <IconButton className={styles.headIcon} label={tr('mail.read.close')} disabled={!message} onClick={() => { clearReading(); setMobilePane('list') }}><X size={16} aria-hidden /></IconButton>
    </>

  /** Reopen a saved reply/forward draft in the compose window; the server-owned quote stays read-only there. */
  const reopenReplyDraft = (draft: Draft) => {
    const account = accountId || accounts[0]?.id
    if (!account || typeof draft.sourceMessageId !== 'string') return
    const kind = draft.kind === 'reply_all' || draft.kind === 'forward' ? draft.kind : 'reply'
    setOpenDraft(null)
    setComposeKey(key => key + 1)
    const blocks = Array.isArray(draft.blocks) ? draft.blocks as Block[] : []
    const editable = blocks.length > 0 && blocks.every(block => EDITABLE_BLOCK_TYPES.has(block.type))
    setCompose({
      kind, accountId: account, sourceMessageId: draft.sourceMessageId,
      draftId: draft.id,
      ...(typeof draft.revision === 'number' ? { revision: draft.revision } : {}),
      to: addresses(draft.to), cc: addresses(draft.cc),
      subject: draft.subject ?? '',
      // User-owned blocks only; the host re-attaches and preserves the quote blocks on save.
      ...(editable ? { blocks: blocks.filter(block => !block.id.startsWith('quote-')) } : { body: draft.body ?? '' }),
      ...(Array.isArray(draft.attachments) ? { attachments: draft.attachments } : {}),
    })
  }

  const readingPane = <section className={clsx(styles.pane, styles.readingPane)} data-pane="reading" aria-label={tr('mail.read.aria')}>
    {paneHead(readingTitle, readingMeta, readingActions, () => setMobilePane('list'), tr('mail.backToList'))}
    {draftOpen && openDraft
      ? <div className={styles.readingScroll}><div className={styles.readingInner}>
        <h2 className={styles.subject}>{openDraft.subject || tr('common.noSubject')}</h2>
        <dl className={styles.facts}>
          <div><dt>{tr('review.field.to')}</dt><dd>{addresses(openDraft.to) || tr('common.none')}</dd></div>
          <div><dt>{tr('review.field.cc')}</dt><dd>{addresses(openDraft.cc) || tr('common.none')}</dd></div>
          <div><dt>{tr('mail.updatedAt')}</dt><dd>{stamp(openDraft.updatedAt)}</dd></div>
        </dl>
        <DraftBodyPreview draft={openDraft} />
      </div></div>
      : message
        ? <div className={styles.readingScroll}><div className={styles.readingInner}>
          <h2 className={styles.subject}>{message.subject || tr('common.noSubject')}</h2>
          <div className={styles.senderRow}>
            <span className={styles.avatar} aria-hidden>{(addresses(message.from) || '?').slice(0, 1).toUpperCase()}</span>
            <div className={styles.senderText}>
              <span className={styles.senderName}>{addresses(message.from) || tr('common.unknownSender')}</span>
              <span className={styles.senderMeta}>{tr('mail.read.to', undefined, { to: addresses(message.to) || tr('common.none') })}{message.cc ? `　${tr('mail.read.cc', undefined, { cc: addresses(message.cc) })}` : ''}</span>
            </div>
            <time className={styles.senderTime}>{stamp(message.date || message.internalDate)}</time>
          </div>
          {message.bodyHtml && blockedImages > 0
            ? <div className={styles.remoteNotice} role="note">
              <span className={styles.remoteNoticeText}>{remotePolicy === 'block'
                ? tr('mail.remote.blocked', undefined, { count: blockedImages })
                : remoteLoading
                  ? tr('mail.remote.loading')
                  : tr('mail.remote.remaining', undefined, { count: blockedImages })}</span>
              {remotePolicy === 'block'
                ? <Button variant="secondary" size="sm" icon={<Settings size={14} aria-hidden />} onClick={() => setSettingsOpen(true)}>{tr('common.settings')}</Button>
                : !remoteLoading ? <span className={styles.remoteNoticeHint}>{tr('mail.remote.hint')}</span> : null}
            </div>
            : null}
          {message.bodyHtml
            // The host stores HTML after stripping scripts, frames and remote images; cached cid: images are resolved from local bytes only.
            ? <div key={`${opened?.message.id}-${remotePolicy}`} ref={htmlBodyRef} className={styles.htmlBody} dangerouslySetInnerHTML={{ __html: message.bodyHtml }} />
            : message.bodyText != null
              ? <pre className={clsx(styles.plainBody, styles.monoBody)}>{message.bodyText || tr('common.emptyBody')}</pre>
              : <EmptyState icon={<Mail size={20} aria-hidden />} description={tr('mail.read.loadingBody')} />}
          {attachmentList}
          {attachmentPreview}
          {annotationsPanel}
        </div></div>
        : readingLoading
          ? <div className={styles.readingScroll}><div className={styles.readingInner}><ReadingSkeleton /></div></div>
          : <div className={styles.readingScroll}><EmptyState
            className={styles.readingEmptyState}
            icon={<Mail size={24} aria-hidden />}
            title={tr('mail.read.emptyTitle')}
            description={tr('mail.read.emptyGuide')}
            action={<Button variant="secondary" size="sm" icon={<SquarePen size={14} aria-hidden />} disabled={!accounts.length} onClick={() => startCompose('new')}>{tr('mail.action.compose')}</Button>}
          /></div>}
  </section>

  /** Move one message to the server's trash folder, then refresh the list. */
  const trashMessage = async (id: string): Promise<void> => {
    if (!accountId || writeRef.current) return
    const token = fresh()
    beginWrite('trash')
    setError('')
    try {
      await api('messages/trash', { messageIds: [id], requestId: `trash-${id}-${Date.now()}` })
      if (!alive.current) return
      setMessages(old => old.filter(item => item.id !== id))
      if (owned(token)) { clearReading(); setMobilePane('list') }
      bumpRailRefresh()
      const folder = folders.find(f => f.id === folderId)
      if (folder && owned(token)) await listFolder(folder, true, true, false)
    } catch (e) { if (owned(token)) setError(errorText(e, trRef.current)) }
    finally { endWrite(); if (owned(token)) setLoading(false) }
  }

  const startCompose = (kind: 'new' | 'reply' | 'reply_all' | 'forward', draft?: { subject?: string; body?: string; blocks?: unknown; draftId?: string; revision?: number }) => {
    setAiOpen(false)
    const account = accountId || accounts[0]?.id
    if (!account) { setError(tr('mail.error.noAccount')); return }
    setComposeKey(key => key + 1)
    if (kind === 'new') { setCompose({ kind: 'new', accountId: account, ...(draft?.body !== undefined ? { body: draft.body } : {}), ...(draft?.subject !== undefined ? { subject: draft.subject } : {}) }); return }
    const src = opened?.message
    if (!src) return
    const replyTo = addresses(src.replyTo) || addresses(src.from)
    setCompose({
      kind, accountId: account, sourceMessageId: src.id,
      ...(kind === 'forward' ? {} : { to: replyTo }),
      ...(kind === 'reply_all' && src.cc ? { cc: addresses(src.cc) } : {}),
      subject: draft?.subject ?? prefixedSubject(kind, src.subject ?? '', tr('mail.subject.replyPrefix'), tr('mail.subject.forwardPrefix')),
      // The host appends the quoted original for reply/forward create requests.
      body: draft?.body ?? '',
    })
  }

  const refresh = () => {
    if (!accountId || loading) return
    if (showDrafts) {
      setLoading(true)
      setError('')
      api('drafts/list', { accountId, limit: 50 })
        .then(page => { if (alive.current) setDrafts(Array.isArray(page?.items) ? page.items : []) })
        .catch(e => { if (alive.current) setError(errorText(e, trRef.current)) })
        .finally(() => { if (alive.current) setLoading(false) })
      return
    }
    if (currentFolder) { syncFolderNow(currentFolder); return }
    const token = fresh()
    void loadAccount(accountId, token)
  }

  const bootSkeleton = <div className={clsx(styles.panes, railActive ? styles.twoPane : styles.threePane)} data-mobile-pane={mobilePane}>
    <aside className={clsx(styles.pane, styles.folderPane)}>
      {paneHead(tr('mail.folders.title'))}
      <div className={styles.paneScroll}><div className={styles.folderTree}><FolderSkeleton /></div></div>
    </aside>
    <section className={clsx(styles.pane, styles.listPane)}>
      {paneHead(tr('mail.list.title'))}
      <div className={styles.listScroll}><ListSkeleton /></div>
    </section>
    <section className={clsx(styles.pane, styles.readingPane)}>
      {paneHead(tr('mail.read.title'))}
      <div className={styles.readingScroll}><div className={styles.readingInner}><ReadingSkeleton /></div></div>
    </section>
  </div>

  return <div className={styles.page}>
    <div className={styles.shell} data-mail-shell={railActive ? 'two-pane' : 'three-pane'}>
    <header className={styles.toolbar}>
      <div className={styles.toolbarLeft}>
        <IconButton className={clsx(styles.mobileOnly, styles.headIcon)} label={tr('mail.folders.toggle')} onClick={() => setMobilePane('folders')}><Menu size={18} aria-hidden /></IconButton>
        <Button variant="primary" size="md" icon={<SquarePen size={16} aria-hidden />} onClick={() => startCompose('new')} disabled={!accounts.length}>{tr('mail.action.compose')}</Button>
      </div>
      <div className={styles.searchWrap}>
        <Input
          className={styles.searchField}
          type="search"
          icon={<Search size={15} aria-hidden />}
          value={search}
          onChange={e => setSearch(e.currentTarget.value)}
          placeholder={tr('mail.search.placeholder')}
          aria-label={tr('mail.search.aria')}
        />
      </div>
      <IconButton className={styles.headIcon} label={tr('mail.action.review')} onClick={() => { setAiOpen(false); setReviewRequest('') }}><ListChecks size={16} aria-hidden /></IconButton>
      <IconButton className={styles.headIcon} label={tr('common.settings')} onClick={() => { setAiOpen(false); setSettingsOpen(true) }}><Settings size={16} aria-hidden /></IconButton>
      <IconButton className={styles.headIcon} label={tr('common.refresh')} busy={syncing} disabled={!accountId || loading} onClick={refresh}><RefreshCw size={17} aria-hidden /></IconButton>
      {syncing ? <div className={styles.syncProgress}><ProgressBar label={tr('mail.syncing')} /></div> : null}
    </header>
    {error ? <div className={styles.notifyBar}><Notify error={error} notice="" onClose={() => setError('')} /></div> : null}
    {!accountsReady
      ? bootSkeleton
      : !accounts.length
        ? <EmptyState icon={<Mail size={24} aria-hidden />} title={tr('mail.empty.noAccounts')} />
        : <div className={clsx(styles.panes, railActive ? styles.twoPane : styles.threePane)} data-mail-layout={railActive ? 'two-pane' : 'three-pane'} data-mobile-pane={mobilePane}>
          {folderPane}
          {listPane}
          {readingPane}
        </div>}
    </div>

    {aiOpen && message
      ? <AiPanel
        key={message.id}
        api={api}
        messageId={message.id}
        onClose={() => setAiOpen(false)}
        onOpenSettings={() => { setAiOpen(false); setSettingsOpen(true) }}
        onOpenDraft={draft => { setAiOpen(false); startCompose(draft.reply ? 'reply' : 'new', { body: draft.body, ...(draft.subject === undefined ? {} : { subject: draft.subject }) }) }}
      />
      : null}
    {compose ? <Compose key={composeKey} api={api} accounts={accounts} seed={compose} locale={locale} onClose={() => setCompose(null)} onBusy={b => onBusy?.(b)} onSentRequest={(requestId) => { setSearch(''); refresh(); if (requestId) setReviewRequest(requestId) }} /> : null}
    {reviewRequest !== null ? <Overlay
      open
      onClose={() => { setReviewRequest(null); refresh() }}
      label={tr('review.title')}
      title={tr('review.title')}
      closeLabel={tr('common.close')}
      size="wide"
    >
      <OverlayScrollBody>
        <Review api={api} {...(reviewRequest ? { initialRequest: reviewRequest } : {})} onBusy={b => onBusy?.(b)} />
      </OverlayScrollBody>
    </Overlay> : null}
    <a ref={downloadLinkRef} className={styles.downloadAnchor} href={download?.url ?? undefined} download={download?.name} tabIndex={-1} aria-hidden="true" />
    {settingsOpen ? <Overlay
      open
      onClose={() => {
        setSettingsOpen(false)
        onAccountsChanged?.()
        api('settings/get', {}).then((value: { remoteImagePolicy?: string } | undefined) => {
          if (alive.current) setRemotePolicy(value?.remoteImagePolicy === 'allow' ? 'allow' : 'block')
        }).catch(() => undefined)
      }}
      label={tr('settings.title')}
      title={tr('settings.title')}
      closeLabel={tr('common.close')}
      size="wide"
    >
      <OverlayScrollBody>
        <MailSettings api={api} locale={locale} embedded onAccountsChanged={onAccountsChanged} />
      </OverlayScrollBody>
    </Overlay> : null}
  </div>
}

export default CachedMail
