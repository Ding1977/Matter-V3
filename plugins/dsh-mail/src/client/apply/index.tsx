import { useCallback, useEffect, useRef, useState } from 'react'
import { Mail } from 'lucide-react'
import { createApi, type MailApi } from '../contract/api.ts'
import { MailTheme } from './theme.tsx'
import { installMailStyles } from './styles.ts'
import { attachLocale, mailTranslator, type MailLocale } from '../domain/locale.ts'
import { MailLocaleProvider } from '../domain/i18n.tsx'
import { CachedMail } from '../views/CachedMail.tsx'
import { MailRailList } from '../views/MailRailList.tsx'
import { MailSettings } from '../views/MailSettings.tsx'
import styles from './apply.module.css'
import panelIcon from './panelIcon.module.css'

type AccountChoice = { id: string; email: string; displayName?: string }
type Tab = 'review' | 'mail'
// Mail comes first: opening the plugin should show the mailbox, not a settings form.
// The mailbox keeps only mail work; accounts and limits live in the settings page.

export type LocaleService = MailLocale
export type SlotComponentProps = { api?: MailApi; children?: React.ReactNode }
export type WorkspaceProps = { api?: MailApi; locale?: LocaleService }

/** The host provides api for slot instances; direct use by tests may pass a mock api. */
export function MailWorkspace({ api: injected, locale }: WorkspaceProps) {
  // A default argument would build a new request function on every render, and every
  // child effect keyed on it would re-run forever. One stable instance per mount instead.
  const fallback = useRef<MailApi | null>(null)
  if (fallback.current === null) fallback.current = createApi()
  const api = injected ?? fallback.current
  const [accounts, setAccounts] = useState<AccountChoice[]>([])
  const [accountsReady, setAccountsReady] = useState(false)
  const [accountsRevision, setAccountsRevision] = useState(0)
  const reloadAccounts = useCallback(() => setAccountsRevision(n => n + 1), [])
  useEffect(() => {
    let live = true
    api('accounts/list')
      .then(list => { if (live) setAccounts(Array.isArray(list) ? list : []) })
      .catch(() => undefined)
      .finally(() => { if (live) setAccountsReady(true) })
    return () => { live = false }
  }, [api, accountsRevision])
  const [busy, setBusy] = useState(false)
  const busyTabs = useRef(new Set<Tab>())
  const [, setLocaleRevision] = useState(0)
  const alive = useRef(true)
  const tr = mailTranslator(locale)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  useEffect(() => {
    if (!locale?.subscribe) return
    return locale.subscribe(() => { if (alive.current) setLocaleRevision(n => n + 1) })
  }, [locale])
  // Each visible component owns one claim. A late response from one page cannot release another page's write protection.
  const reportBusy = useCallback((which: Tab, pending: boolean) => {
    if (pending) busyTabs.current.add(which); else busyTabs.current.delete(which)
    if (alive.current) setBusy(busyTabs.current.size > 0)
  }, [])
  const busyFor = (which: Tab) => (pending: boolean) => reportBusy(which, pending)

  return <MailLocaleProvider locale={locale}>
    <MailTheme>
      <div className={styles.host} data-mail-workspace aria-busy={busy || undefined}>
        <h1 className={styles.srOnly}>{tr('workspace.title')}</h1>
        {busy ? <div className={styles.busyNote} role="status">{tr('workspace.waitToClose')}</div> : null}
        <CachedMail api={api} accounts={accounts} accountsReady={accountsReady} locale={locale} onBusy={busyFor('mail')} onAccountsChanged={reloadAccounts} />
      </div>
    </MailTheme>
  </MailLocaleProvider>
}

/** Panel id shared by the navigation entry and the main surface. */
export const PANEL_ID = 'dsh-mail'

/** Navigation glyph: a 18px envelope that takes the host's active colour. */
function PanelIcon({ size = 18, active = false }: { size?: number; active?: boolean }) {
  return <span className={panelIcon.glyph} data-active={active || undefined} style={{ width: size, height: size }}>
    <Mail size={size} strokeWidth={active ? 2 : 1.7} aria-hidden />
  </span>
}

type Ctx = {
  effect(fn: () => unknown, label: string): void
  locale: MailLocale
  slots: {
    inject(slot: string, fn: () => unknown): unknown
    register(options: Record<string, unknown>, component: unknown): unknown
  }
}

/** Props the host passes to a `main` surface. */
export type MainSlotProps = { api?: MailApi; nav?: { setPanel?: (id: string) => void }; view?: string }

export const inject = ['slots', 'locale']

/**
 * Register the mail entry and its surface.
 *
 * The navigation item and the page are two slots of the same panel id: the host
 * renders the entry in the sidebar list and the surface in the main area, so the
 * mail page lives inside the application frame instead of covering it.
 */
export function apply(ctx: Ctx) {
  ctx.effect(() => installMailStyles(), 'dsh-mail: styles')
  ctx.effect(() => attachLocale(ctx.locale), 'dsh-mail: dictionaries')
  const t = (key: string, fallback?: string) => mailTranslator(ctx.locale)(key, fallback)
  ctx.effect(() => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: PANEL_ID, order: 40, label: () => t('panel.mail'), locale: 'mail',
  }, PanelIcon)), 'dsh-mail: navigation entry')
  ctx.effect(() => ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main', key: PANEL_ID, locale: 'mail',
  }, (props: MainSlotProps) => <MailWorkspace api={props.api} locale={ctx.locale} />)), 'dsh-mail: mail page')
  // Two-column sidebar fork: the 224px list column shows the mail folder tree for the
  // `dsh-mail` rail entry. The official one-column sidebar has no `sidebar.rail.list`
  // slot, so this inject stays silent there and the mailbox keeps its own folder pane.
  ctx.effect(() => ctx.slots.inject('sidebar.rail.list', () => ctx.slots.register({
    name: 'sidebar.rail.list', key: PANEL_ID, locale: 'mail',
  }, (props: MainSlotProps) => <MailLocaleProvider locale={ctx.locale}><MailRailList api={props?.api} /></MailLocaleProvider>)), 'dsh-mail: rail list')
  // Mail settings live on this bundle's page in plugin management, not in system Settings.
  ctx.effect(() => ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
    name: 'plugins.bundle.config', key: '@local/dsh-mail', locale: 'mail',
  }, (props: MainSlotProps) => props?.view === 'summary'
    ? null
    : <MailTheme layout="auto"><MailSettings api={props?.api} locale={ctx.locale} /></MailTheme>)), 'dsh-mail: bundle configuration')
}
