/**
 * Matter sidebar shell (S7a, scheme C).
 *
 * Re-implements the official DSH 0.4 `sidebar` shell contract inside this
 * plugin (no Harness client imports): width/collapse/rail/drawer geometry,
 * 150ms collapse settle, brand row and version badge, New Session access and
 * shortcut affordances, `sidebar.panellist` entries and More menu, workspace
 * and settings child seats, macOS hiddenInset chrome, Windows caption
 * behaviour, narrow drawer focus trap, and the scroll hand-off hook.
 *
 * On top of that it adds the Orca-style information architecture approved in
 * spec §4.7: a narrow icon rail, a top strip with traffic lights, brand,
 * toggle and history placeholders, a search row, and the Bots group backed by
 * the Host `dshBots` Remote read model.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import { BotsGroup } from './BotsGroup.tsx'
import { CreateBotDialog } from './CreateBotDialog.tsx'
import type {
  PanelActionEntry, PanelMetadata, SidebarRootProps,
} from './types.ts'
import { buildBotsView } from '../model.ts'
import { BOTS_PANEL_ID } from '../panel.ts'
import { ActivityDetailDialog } from '../workspace/ActivityDetail.tsx'
import { BotDetailDialog } from '../workspace/BotDetail.tsx'
import {
  FishLogo, IconChevronLeft, IconChevronRight, IconClose, IconEllipsis, IconLayers, IconNewChat, IconPanelLeft, IconPinFill, IconSearch,
} from '../primitives/icons.tsx'
import { Menu } from '../primitives/Menu.tsx'
import { useModalLayer, isBehindModal } from '../primitives/modal-layer.ts'
import { focusWithoutRing, isDarwinDesktop, isWindowsTitlebar, writeClipboard } from '../primitives/platform.ts'
import { createScrollHandoff } from '../primitives/scroll-handoff.ts'
import { Toast } from '../primitives/Toast.tsx'
import { Tooltip } from '../primitives/Tooltip.tsx'

/** Wide-content unmount delay; matches the official 150ms wide-content fade-out. */
const COLLAPSE_SETTLE_MS = 150

/** Panel that always stays pinned and never enters the More customization list. */
const FIXED_PANEL_ID = 'plugins'

type ToastTone = 'success' | 'warning' | 'error'

interface ToastState {
  readonly seq: number
  readonly text: string
  readonly tone: ToastTone
}

function defaultEnv(key: string): string | undefined {
  try {
    return typeof process !== 'undefined' && process.env !== undefined ? process.env[key] : undefined
  } catch {
    return undefined
  }
}

/**
 * Compose the local-build version badge text: `version[-commit][-dirty]`.
 * Reads build-time/desktop env first and falls back to the Host boot release
 * carried in `window.__DSH_BOOT__`, so an independently built plugin still
 * shows the running DSH version when one is published.
 */
export function localBuildVersion(readEnv: (key: string) => string | undefined = defaultEnv): string | undefined {
  let version = readEnv('DSH_CLIENT_VERSION')
  let commit = readEnv('DSH_CLIENT_COMMIT_HASH')
  const dirty = readEnv('DSH_CLIENT_GIT_DIRTY') === 'true'
  if (version === undefined || version === '') {
    const boot = typeof window === 'undefined'
      ? undefined
      : (window as unknown as { __DSH_BOOT__?: { release?: { version?: unknown; commit?: unknown } } }).__DSH_BOOT__
    const release = boot?.release
    if (release !== undefined && typeof release.version === 'string' && release.version !== '') {
      version = release.version
      if (commit === undefined && typeof release.commit === 'string') commit = release.commit
    } else {
      return undefined
    }
  }
  return version
    + (commit === undefined || commit === '' ? '' : `-${commit.slice(0, 7)}`)
    + (dirty ? '-dirty' : '')
}

function officialEntry(id: string): 'plugin' | 'cron' | undefined {
  if (id === FIXED_PANEL_ID) return 'plugin'
  if (id === 'schedules') return 'cron'
  return undefined
}

/** Build the ordered metadata source for one `sidebar.panellist` registration set. */
export function panelMetadataOf(entries: readonly { options: Record<string, unknown> }[]): readonly PanelMetadata[] {
  return entries.map(({ options }) => {
    const rawId = options.id
    const id = typeof rawId === 'string' ? rawId : String(rawId ?? '')
    const rawLabel = options.label
    const resolved = typeof rawLabel === 'function' ? (rawLabel as () => unknown)() : rawLabel
    const label = typeof resolved === 'string' && resolved !== '' ? resolved : id
    return { id, order: typeof options.order === 'number' ? options.order : 0, label }
  }).sort((left, right) => left.order - right.order)
}

/**
 * Render the Orca-style Matter sidebar shell for `sidebar` slot ownership.
 * @param props - layout owner share, standard hooks, injected callbacks, and child slot renderers.
 */
export function SidebarRoot({
  collapsed,
  width,
  drawer,
  animating,
  startSession,
  toggleSidebar,
  selectPanel,
  setPinned,
  trackEntryClick,
  openBotChat,
  openWorker,
  createBot,
  refreshBots,
  openBoard,
  readActivity,
  loadWorkerRuns,
  answerBlocker,
  readBotDetail,
  saveBot,
  userInitial,
  useBots,
  usePanels,
  useEntryPins,
  useEntryActions,
  useShortcuts,
  usePanelInfo,
  useRemoteAccess,
  useSessions,
  t,
  renderSlot,
  renderFactorySlot,
}: SidebarRootProps) {
  const panels = usePanels(snapshot => snapshot)
  const unpinned = useEntryPins(ids => ids)
  const activePanelId = usePanelInfo(info => info.activePanelId)
  const hasEntryActions = useEntryActions(registered => registered)
  const botsState = useBots(snapshot => snapshot)
  const botsView = useMemo(
    () => buildBotsView(botsState.snapshot, botsState.board, botsState.workerRuns),
    [botsState.snapshot, botsState.board, botsState.workerRuns],
  )
  const shortcut = useShortcuts(rows => rows.find(row => row.id === 'sidebar.left.toggle'))
  const newShortcut = useShortcuts(rows => rows.find(row => row.id === 'session.new'))
  const canStartSession = useRemoteAccess('session/create')
  const toggleLabel = collapsed ? t('toggle.open') : t('toggle.collapse')

  // Wide content stays mounted while the collapse animates, unmounts at settle, and remounts right away on expand.
  const [settled, setSettled] = useState(collapsed)
  useEffect(() => {
    if (drawer || !collapsed) {
      setSettled(collapsed)
      return
    }
    const timer = window.setTimeout(() => { setSettled(true) }, COLLAPSE_SETTLE_MS)
    return () => { window.clearTimeout(timer) }
  }, [collapsed, drawer])

  const windowsTitlebar = isWindowsTitlebar()
  const darwinDesktop = isDarwinDesktop()
  const wide = drawer || (windowsTitlebar ? !collapsed : !collapsed || !settled)
  const captionOnly = windowsTitlebar && !wide
  const [scrollHandoff] = useState(createScrollHandoff)
  const sectionHookContext = useMemo(
    () => ({ useSectionScroller: scrollHandoff.useSectionScroller }),
    [scrollHandoff],
  )

  // Freeze wide content at its expanded width while the fade plays.
  const lastWideWidth = useRef(width)
  if (drawer || !collapsed) lastWideWidth.current = width
  const animateRail = useRef(!collapsed)
  if (drawer || !collapsed) animateRail.current = !collapsed

  // Column geometry, modal focus ownership, and focus transfer on collapse/drawer close.
  const column = useRef<HTMLDivElement | null>(null)
  const sidebarFocus = useRef<Element | null>(null)
  useModalLayer(column, drawer && !collapsed, toggleSidebar)
  useLayoutEffect(() => {
    if (!collapsed) return
    const controlled = sidebarFocus.current?.getAttribute('aria-controls')?.split(/\s+/) ?? []
    const ownsMenuFocus = controlled.some(id => document.getElementById(id)?.contains(document.activeElement))
    if (sidebarFocus.current !== document.activeElement && !ownsMenuFocus) return
    const opener = drawer
      ? column.current?.ownerDocument.querySelector<HTMLElement>('[data-sidebar-opener]')
      : column.current?.querySelector<HTMLElement>('[data-sidebar-toggle]')
    if (opener !== null && opener !== undefined && !isBehindModal(opener)) {
      focusWithoutRing(opener, { preventScroll: true })
    }
  }, [drawer, collapsed])

  const [pointerInside, setPointerInside] = useState(false)
  const trackPointer = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const rect = event.currentTarget.getBoundingClientRect()
    setPointerInside(
      event.clientX >= rect.left && event.clientX < rect.right
      && event.clientY >= rect.top && event.clientY < rect.bottom,
    )
  }

  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => { setNow(Date.now()) }, 60_000)
    return () => { clearInterval(timer) }
  }, [])

  const [toast, setToast] = useState<ToastState | null>(null)
  const toastSeq = useRef(0)
  const showToast = useCallback((text: string, tone: ToastTone = 'success'): void => {
    toastSeq.current += 1
    setToast({ seq: toastSeq.current, text, tone })
  }, [])

  const [query, setQuery] = useState('')
  const searchInputRef = useRef<HTMLInputElement | null>(null)
  const pendingSearchFocus = useRef(false)
  const focusSearch = useCallback((): void => {
    if (searchInputRef.current !== null) {
      searchInputRef.current.focus()
      searchInputRef.current.select()
      return
    }
    if (collapsed) {
      pendingSearchFocus.current = true
      toggleSidebar()
    }
  }, [collapsed, toggleSidebar])
  useEffect(() => {
    if (!wide || !pendingSearchFocus.current) return
    if (searchInputRef.current !== null) {
      pendingSearchFocus.current = false
      searchInputRef.current.focus()
      searchInputRef.current.select()
    }
  }, [wide])

  const [moreOpen, setMoreOpen] = useState(false)
  const moreButtonRef = useRef<HTMLButtonElement | null>(null)
  const [createOpen, setCreateOpen] = useState(false)
  const [detailBotId, setDetailBotId] = useState<string | undefined>(undefined)
  const [activityDetailId, setActivityDetailId] = useState<string | undefined>(undefined)
  const lastNoticeSeq = useRef<number | undefined>(undefined)
  const noticeSeq = botsState.notice?.seq
  const noticeCount = botsState.notice?.count ?? 0

  useEffect(() => {
    if (noticeSeq === undefined || noticeSeq === lastNoticeSeq.current) return
    lastNoticeSeq.current = noticeSeq
    if (noticeCount > 0) showToast(t(noticeCount === 1 ? 'notify.needsYouOne' : 'notify.needsYou', { count: noticeCount }), 'warning')
  }, [noticeSeq, noticeCount, showToast, t])

  const buildVersion = localBuildVersion()
  const copyVersion = (version: string) => (): void => {
    void writeClipboard(version).then((ok) => {
      if (ok) showToast(t('version.copied'), 'success')
    })
  }

  const openNewSession = (): void => {
    trackEntryClick({ menu_name: 'new_session', position: windowsTitlebar && collapsed ? 'titlebar' : 'sidebar' })
    startSession()
  }

  const openPanel = (id: string): void => {
    const entry = officialEntry(id)
    if (entry !== undefined) trackEntryClick({ menu_name: entry, position: 'sidebar' })
    selectPanel(id)
  }

  const openPanelFromMore = (id: string): void => {
    const entry = officialEntry(id)
    if (entry !== undefined) trackEntryClick({ menu_name: entry, position: 'sidebar_more' })
    setMoreOpen(false)
    const panel = panels.find(candidate => candidate.id === id)
    if (panel !== undefined) selectPanel(panel.id)
  }

  // Orca-style search narrows the Bots group and the rail's panel entries.
  const needle = query.trim().toLowerCase()
  const matchingPanels = needle === ''
    ? panels
    : panels.filter(panel => panel.label.toLowerCase().includes(needle))
  const pinnedPanels = matchingPanels.filter(({ id }) =>
    id === FIXED_PANEL_ID || !hasEntryActions || !unpinned.includes(id))
  const moreEntries: readonly PanelActionEntry[] = matchingPanels
    .filter(({ id }) => id !== FIXED_PANEL_ID)
    .map(({ id, label }) => ({ id, label, pinned: !unpinned.includes(id), active: id === activePanelId }))

  const toggleLabelSide = windowsTitlebar ? 'bottom' as const : 'right' as const

  const brandIdentity = (
    <span className="dsh-bots-brand-identity">
      <span className="dsh-bots-brand-mark">
        {renderSlot('sidebar.brand.mark', { size: 20 }, {
          fallback: buildVersion === undefined
            ? <FishLogo size={20} />
            : (
              <span className="dsh-bots-copy-version" data-copy-version="" onClick={copyVersion(buildVersion)}>
                <FishLogo size={20} />
              </span>
            ),
        })}
      </span>
      <span className="dsh-bots-brand-name">
        {renderSlot('sidebar.brand.name', {}, {
          fallback: buildVersion === undefined
            ? <span className="dsh-bots-fallback-brand">{t('brand.localBuild')}</span>
            : (
              <span className="dsh-bots-local-build dsh-bots-copy-version" data-copy-version="" onClick={copyVersion(buildVersion)}>
                <span className="dsh-bots-local-title">{t('brand.localBuild')}</span>
                <span className="dsh-bots-build-badge" data-build-version={buildVersion}>{buildVersion}</span>
              </span>
            ),
        })}
      </span>
    </span>
  )
  const brand = darwinDesktop || !canStartSession
    ? <span className="dsh-bots-brand">{brandIdentity}</span>
    : (
      <button
        type="button"
        className="dsh-bots-brand"
        aria-label={t('session.new.label')}
        aria-keyshortcuts={newShortcut?.aria}
        onClick={(event) => {
          if ((event.target as Element | null)?.closest?.('[data-copy-version]') != null) return
          openNewSession()
        }}
      >
        {brandIdentity}
      </button>
    )

  const toggleButton = (
    <Tooltip
      label={toggleLabel}
      shortcutKeys={shortcut?.keys}
      delayMs={500}
      side={windowsTitlebar ? 'bottom' : 'right'}
      portal={drawer}
    >
      <button
        data-sidebar-toggle
        data-modal-autofocus={drawer || undefined}
        type="button"
        className="dsh-bots-icon-btn dsh-bots-toggle"
        aria-label={toggleLabel}
        aria-keyshortcuts={shortcut?.aria}
        onClick={() => { toggleSidebar() }}
      >
        <IconPanelLeft size={16} />
      </button>
    </Tooltip>
  )

  const railToggle = (
    <Tooltip label={toggleLabel} shortcutKeys={shortcut?.keys} delayMs={500} side={toggleLabelSide} portal={drawer}>
      <button
        data-sidebar-toggle
        data-modal-autofocus={drawer || undefined}
        type="button"
        className="dsh-bots-icon-btn dsh-bots-toggle dsh-bots-rail-toggle"
        aria-label={toggleLabel}
        aria-keyshortcuts={shortcut?.aria}
        onClick={() => { toggleSidebar() }}
      >
        {!wide && !windowsTitlebar && (
          <span className="dsh-bots-rail-mark" aria-hidden="true">
            {renderSlot('sidebar.brand.mark', { size: 24 }, { fallback: <FishLogo size={24} /> })}
          </span>
        )}
        <IconPanelLeft size={wide || windowsTitlebar ? 16 : 18} className="dsh-bots-toggle-glyph" />
        {!wide && renderSlot('sidebar.toggle.badge', {})}
      </button>
    </Tooltip>
  )

  const newSessionButton = (buttonWide: boolean) => (
    <Tooltip
      label={t('session.new.label')}
      shortcutKeys={newShortcut?.keys}
      delayMs={500}
      side={buttonWide ? 'bottom' : 'right'}
      portal={drawer}
    >
      <button
        type="button"
        className={`dsh-bots-new-session${buttonWide ? ' is-wide' : ''}`}
        aria-label={t('session.new.label')}
        aria-keyshortcuts={newShortcut?.aria}
        onClick={openNewSession}
      >
        <IconNewChat size={buttonWide ? 15 : 18} />
        {buttonWide && <span className="dsh-bots-new-session-label">{t('session.new')}</span>}
      </button>
    </Tooltip>
  )

  const canUnpin = (id: string): boolean => hasEntryActions && id !== FIXED_PANEL_ID

  const railEntries = (
    <nav className="dsh-bots-panel-list" aria-label={t('panels.label')}>
      <Tooltip label={t('rail.home')} side="right" delayMs={500}>
        <button
          type="button"
          className={`dsh-bots-rail-item${activePanelId === null ? ' is-selected' : ''}`}
          data-dsh-bots-rail-home=""
          aria-label={t('rail.home')}
          aria-current={activePanelId === null ? 'page' : undefined}
          onClick={() => { selectPanel(null) }}
        >
          <IconLayers size={18} />
        </button>
      </Tooltip>
      {pinnedPanels.map(({ id, label }) => {
        const active = activePanelId === id
        const unpinName = t('panels.unpin', { name: label })
        const unpinTooltip = t('panels.unpinTooltip')
        return (
          <div key={id} className={`dsh-bots-rail-entry${active ? ' is-selected' : ''}`} data-rail-panel={id}>
            <Tooltip label={label} side="right" delayMs={500}>
              <button
                type="button"
                className="dsh-bots-rail-item"
                data-rail-panel-button={id}
                aria-label={label}
                aria-current={active ? 'page' : undefined}
                onClick={() => { openPanel(id) }}
              >
                <span className="dsh-bots-panel-glyph" aria-hidden="true">
                  {renderFactorySlot('sidebar.panel.icon', { id, size: 18, active })}
                </span>
                <span className="dsh-bots-panel-trailing">
                  {renderFactorySlot('sidebar.panel.trailing', { id, wide: false, active })}
                </span>
              </button>
            </Tooltip>
            {canUnpin(id) && (
              <Tooltip label={unpinTooltip} side="bottom" delayMs={500} portal>
                <button
                  type="button"
                  className="dsh-bots-unpin"
                  aria-label={unpinName}
                  onClick={() => {
                    focusWithoutRing(moreButtonRef.current ?? document.body)
                    setPinned(id, false)
                  }}
                >
                  <IconPinFill size={12} />
                </button>
              </Tooltip>
            )}
          </div>
        )
      })}
      {hasEntryActions && (
        <Menu
          open={moreOpen}
          onClose={() => { setMoreOpen(false) }}
          className="dsh-bots-more-anchor"
          listClassName="dsh-bots-more-menu"
          portal
          anchor={(
            <Tooltip label={t('rail.more')} side="right" delayMs={500}>
              <button
                ref={moreButtonRef}
                type="button"
                className={`dsh-bots-rail-item${moreOpen ? ' is-selected' : ''}`}
                data-dsh-bots-more=""
                aria-label={t('rail.moreAria')}
                aria-haspopup="menu"
                aria-expanded={moreOpen}
                onClick={() => {
                  trackEntryClick({ menu_name: 'more', position: 'sidebar' })
                  setMoreOpen(value => !value)
                }}
              >
                <IconEllipsis size={18} />
              </button>
            </Tooltip>
          )}
        >
          {renderSlot('sidebar.panellist.actions', {
            entries: moreEntries,
            onOpen: openPanelFromMore,
            onPinnedChange: setPinned,
            onDismiss: () => { setMoreOpen(false) },
          })}
        </Menu>
      )}
    </nav>
  )

  const userBadge = (
    <div className="dsh-bots-rail-user" title={t('rail.user')}>
      <span className="dsh-bots-rail-circle" aria-hidden="true"><span /></span>
      <span className="dsh-bots-rail-avatar" role="img" aria-label={t('rail.user')} data-user-initial={userInitial}>
        {userInitial}
      </span>
    </div>
  )

  const workspaceOwnerProps = {
    // DSH 0.4.0-rc.1 `SidebarSectionOwnerProps` added `collapsed`; alpha.1 ignores the extra prop.
    collapsed: collapsed,
    wide: wide,
    expandSidebar: () => { if (collapsed) toggleSidebar() },
  }
  const workspaceSlot = (slotWide: boolean) => renderSlot(
    'sidebar.workspaces',
    { ...workspaceOwnerProps, wide: slotWide },
    { hookContext: sectionHookContext },
  )

  return (
    <div
      ref={column}
      onFocusCapture={(event) => { sidebarFocus.current = event.target }}
      role={drawer ? 'dialog' : undefined}
      data-shortcut-modal={drawer ? 'sidebar' : undefined}
      aria-modal={drawer && !collapsed ? true : undefined}
      aria-label={drawer ? t('navigation.label') : undefined}
      tabIndex={drawer ? -1 : undefined}
      className={[
        'dsh-bots-root',
        !wide ? 'is-collapsed' : '',
        !wide && animateRail.current ? 'rail-in' : '',
        !drawer && collapsed && wide ? 'is-fading' : '',
        !pointerInside ? 'quiet-bars' : '',
      ].filter(Boolean).join(' ')}
      style={wide ? { width: !drawer && collapsed ? lastWideWidth.current : width } : undefined}
      data-dsh-bots-shell="matter"
      data-wide={wide ? 'true' : 'false'}
      data-drawer={drawer ? 'true' : undefined}
      data-sidebar-animating={animating || undefined}
      onPointerEnter={trackPointer}
      onPointerMove={trackPointer}
      onPointerLeave={() => { setPointerInside(false) }}
    >
      <div className="dsh-bots-body">
        <aside className={`dsh-bots-rail${wide ? ' is-wide-rail' : ' is-collapsed-rail'}`} data-dsh-bots-rail="">
          {!wide && (
            <div className="dsh-bots-rail-head">
              {railToggle}
              {canStartSession && renderSlot('sidebar.session.action', { wide: false }, {
                children: newSessionButton(false),
              })}
            </div>
          )}
          {!captionOnly && (
            <div className="dsh-bots-rail-scroll">
              {railEntries}
              {!wide && (
                <div className="dsh-bots-rail-workspace" data-dsh-bots-rail-workspace="">
                  {workspaceSlot(false)}
                </div>
              )}
            </div>
          )}
          {!captionOnly && (
            <div className="dsh-bots-rail-foot">
              {userBadge}
            </div>
          )}
        </aside>

        {wide && (
          <div className="dsh-bots-main" data-dsh-bots-main="">
            <div className="dsh-bots-top" data-window-drag={darwinDesktop || undefined}>
              {!darwinDesktop && (
                <span className="dsh-bots-traffic" aria-hidden="true">
                  <span className="dsh-bots-traffic-dot dsh-bots-traffic-red" />
                  <span className="dsh-bots-traffic-dot dsh-bots-traffic-yellow" />
                  <span className="dsh-bots-traffic-dot dsh-bots-traffic-green" />
                </span>
              )}
              {brand}
              <span className="dsh-bots-top-spacer" />
              {!darwinDesktop && toggleButton}
              {darwinDesktop && toggleButton}
              <button
                type="button"
                className="dsh-bots-icon-btn dsh-bots-history-btn"
                disabled
                aria-label={t('back.unavailable')}
                title={t('back.unavailable')}
              >
                <IconChevronLeft size={16} />
              </button>
              <button
                type="button"
                className="dsh-bots-icon-btn dsh-bots-history-btn"
                disabled
                aria-label={t('forward.unavailable')}
                title={t('forward.unavailable')}
              >
                <IconChevronRight size={16} />
              </button>
            </div>

            <div className="dsh-bots-search-row">
              <div className="dsh-bots-search-box" role="search">
                <span className="dsh-bots-search-icon" aria-hidden="true"><IconSearch size={13} /></span>
                <input
                  ref={searchInputRef}
                  className="dsh-bots-search-input"
                  data-dsh-bots-search=""
                  type="text"
                  value={query}
                  placeholder={t('search.placeholder')}
                  aria-label={t('search.aria')}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(event) => { setQuery(event.target.value) }}
                  onKeyDown={(event) => {
                    if (event.key !== 'Escape') return
                    if (query !== '') {
                      event.preventDefault()
                      setQuery('')
                    } else {
                      event.currentTarget.blur()
                    }
                  }}
                />
                {query !== '' && (
                  <button
                    type="button"
                    className="dsh-bots-search-clear"
                    aria-label={t('search.clear')}
                    onClick={() => {
                      setQuery('')
                      searchInputRef.current?.focus()
                    }}
                  >
                    <IconClose size={11} />
                  </button>
                )}
              </div>
              {canStartSession && (
                <div className="dsh-bots-new-session-slot">
                  {renderSlot('sidebar.session.action', { wide: true }, {
                    children: newSessionButton(true),
                  })}
                </div>
              )}
            </div>

            <div className="dsh-bots-scroll-region">
              <div
                ref={scrollHandoff.bindViewportRef}
                className="dsh-bots-scroll-area"
                data-sidebar-scrollport={wide ? '' : undefined}
              >
                <BotsGroup
                  state={botsState}
                  view={botsView}
                  query={query}
                  now={now}
                  t={t}
                  useSessions={useSessions}
                  onSearch={focusSearch}
                  onCreate={() => { setCreateOpen(true) }}
                  onRetry={refreshBots}
                  onOpenBoard={openBoard ?? (() => {
                    try {
                      selectPanel(BOTS_PANEL_ID)
                    } catch {
                      // The Bots Board main panel is not registered in this profile.
                    }
                  })}
                  onOpenBotDetail={readBotDetail !== undefined && saveBot !== undefined
                    ? (botId) => { setDetailBotId(botId) }
                    : undefined}
                  onOpenActivity={readActivity !== undefined
                    ? (activityId) => { setActivityDetailId(activityId) }
                    : undefined}
                  onChat={openBotChat}
                  onWorker={openWorker}
                  onToast={showToast}
                />
                <div className="dsh-bots-region-area" data-dsh-bots-workspaces="">
                  {workspaceSlot(true)}
                </div>
              </div>
              <span className="dsh-bots-scroll-fade" aria-hidden="true" />
            </div>
          </div>
        )}
      </div>

      <div className="dsh-bots-foot-area">
        <div className="dsh-bots-footer-actions">
          {renderSlot('sidebar.footer.action', { wide })}
        </div>
        <div className="dsh-bots-settings-area">
          {renderSlot('sidebar.settings', { wide })}
        </div>
      </div>

      {toast !== null && (
        <Toast
          key={toast.seq}
          seq={toast.seq}
          tone={toast.tone}
          text={toast.text}
          onDone={() => { setToast(null) }}
        />
      )}

      {createOpen && (
        <CreateBotDialog
          t={t}
          onSubmit={createBot}
          onClose={() => { setCreateOpen(false) }}
          onCreated={(name) => {
            setCreateOpen(false)
            showToast(t('bots.created', { name }), 'success')
          }}
        />
      )}

      {detailBotId !== undefined && readBotDetail !== undefined && saveBot !== undefined && (
        <BotDetailDialog
          botId={detailBotId}
          t={t}
          loadBotDetail={readBotDetail}
          saveBot={saveBot}
          onClose={() => { setDetailBotId(undefined) }}
          onChanged={() => { refreshBots() }}
          onToast={showToast}
        />
      )}

      {activityDetailId !== undefined && readActivity !== undefined && (
        <ActivityDetailDialog
          activityId={activityDetailId}
          t={t}
          loadActivity={readActivity}
          loadWorkerRuns={loadWorkerRuns === undefined ? undefined : activityId => loadWorkerRuns({ activityId })}
          answerBlocker={answerBlocker}
          botNameOf={id => botsView.bots.find(bot => bot.id === id)?.name}
          onClose={() => { setActivityDetailId(undefined) }}
          onChanged={() => { refreshBots() }}
          onToast={showToast}
        />
      )}
    </div>
  )
}
