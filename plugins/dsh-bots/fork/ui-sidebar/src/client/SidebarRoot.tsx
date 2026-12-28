/**
 * Two-column sidebar shell (local fork of `@deepseek-ai/dsh-client-ui-sidebar` 0.4.0-rc.1).
 *
 * Layout: a fixed 56px rail of icon buttons on the left and a list column on the
 * right that follows the selected rail entry (total 280px default; 224px list
 * column; drag range 264–420 → list column 208–364). The Conversation rail entry
 * shows the official `sidebar.workspaces` browser in the same mounted instance;
 * a feature entry may fill the list column through the fork-only keyed slot
 * `sidebar.rail.list` (Bots registers its Bot list keyed `dsh-bots`); every other
 * entry shows a panel-row list. Collapsed, only the 56px rail remains; in the
 * narrow drawer the same two columns fit inside the drawer. `main` keyed panels,
 * `usePanelInfo`/`selectPanel`, official collapse/toggle commands, and the
 * `official` fallback are unchanged.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import {
  FishLogo, IconEllipsisOutlineRegular, IconLayersOutlineRegular, IconNewChatOutlineMedium,
  IconNewChatOutlineRegular, IconPanelLeftOutlineRegular, Menu, ShortcutKeys, Toast, Tooltip,
  focusWithoutRing, isBehindModal, isDarwinDesktop, useModalLayer, writeClipboard,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {
  PanelActionEntry, PanelMetadata, RenderFactorySlot, RenderSlot, SectionScroller, SelectorHook, ShortcutRow,
  SidebarRootProps,
} from './types.ts'
import { createScrollHandoff } from './scroll-handoff.ts'
import css from './SidebarRoot.module.css'

/** Wide-content unmount delay; matches the 150ms wide-content fade-out. */
const COLLAPSE_SETTLE_MS = 150

/** Rail entry id for the Conversation (no main panel selected). */
export const CONVERSATION_ENTRY_ID = '__conversation__'

/** Rail lead entries in fixed order; every other panel stays reachable through More. */
export const RAIL_ENTRY_IDS: readonly string[] = [
  'dsh-bots', 'matter-issues', 'matter-projects', 'agent-channels',
]

/** Format complete-build metadata for the local brand badge. */
function localBuildVersion(): string | undefined {
  const version = process.env.DSH_CLIENT_VERSION
  if (version === undefined) return undefined
  const commit = process.env.DSH_CLIENT_COMMIT_HASH
  return version
    + (commit === undefined ? '' : `-${commit}`)
    + (process.env.DSH_CLIENT_GIT_DIRTY === 'true' ? '-dirty' : '')
}

/** Analytics category of an official panel; other panels are never reported. */
function officialEntry(id: string): 'plugin' | 'cron' | undefined {
  if (id === 'plugins') return 'plugin'
  return id === 'schedules' ? 'cron' : undefined
}

function railRankOf(id: string): number {
  const index = RAIL_ENTRY_IDS.indexOf(id)
  return index === -1 ? Number.POSITIVE_INFINITY : index
}

type RailButtonProps = {
  readonly id: string
  readonly label: string
  readonly active: boolean
  readonly wide: boolean
  readonly icon: ReactNode
  readonly trailing?: ReactNode
  readonly onSelect: (id: string) => void
  readonly trackEntryClick: SidebarRootProps['trackEntryClick']
}

/** One 36×36 rail icon button with `aria-current` and optional corner trailing content. */
function RailButton({ id, label, active, wide, icon, trailing, onSelect, trackEntryClick }: RailButtonProps) {
  return (
    <div
      className={[css.railItem, active ? css.railItemActive : ''].filter(Boolean).join(' ')}
      data-rail-entry={id}
      data-active={active ? 'true' : undefined}
    >
      <Tooltip label={label} delayMs={500} disabled={wide}>
        <button
          type="button"
          className={css.railButton}
          aria-label={label}
          aria-current={active ? 'page' : undefined}
          data-rail-panel-button={id}
          onClick={() => {
            const entry = officialEntry(id)
            if (entry !== undefined) trackEntryClick({ menu_name: entry, position: 'sidebar' })
            onSelect(id)
          }}
        >
          <span className={css.railGlyph} aria-hidden="true">{icon}</span>
        </button>
      </Tooltip>
      {trailing !== undefined && <span className={css.railTrailing}>{trailing}</span>}
    </div>
  )
}

type PanelRowProps = {
  readonly id: string
  readonly label: string
  readonly active: boolean
  readonly renderFactorySlot: RenderFactorySlot
  readonly onSelect: (id: string) => void
}

/** One panel row inside the list column (icon + label + trailing). */
function PanelRow({ id, label, active, renderFactorySlot, onSelect }: PanelRowProps) {
  return (
    <div
      className={[css.panelEntry, css.panelEntryWide, active ? css.panelEntryActive : ''].filter(Boolean).join(' ')}
      data-panel-row={id}
    >
      <button
        type="button"
        className={css.panelRow}
        aria-label={label}
        aria-current={active ? 'page' : undefined}
        data-panel-id={id}
        onClick={() => { onSelect(id) }}
      >
        <span className={css.panelGlyph} aria-hidden="true">
          {renderFactorySlot('sidebar.panel.icon', { id, size: 16, active })}
        </span>
        <span className={`${css.panelTitle} ${css.wide}`}>{label}</span>
        <span className={css.panelTrailing}>{renderFactorySlot('sidebar.panel.trailing', { id, wide: true, active })}</span>
      </button>
    </div>
  )
}

type PanelMoreMenuProps = {
  readonly label: string
  readonly wide: boolean
  readonly open: boolean
  readonly entries: readonly PanelActionEntry[]
  readonly onOpenChange: (open: boolean) => void
  readonly onOpen: (id: string) => void
  readonly onPinnedChange: (id: string, pinned: boolean) => void
  readonly renderSlot: RenderSlot
}

/** The More launcher: a rail icon button whose menu rows come from `sidebar.panellist.actions`. */
function PanelMoreMenu({ label, wide, open, entries, onOpenChange, onOpen, onPinnedChange, renderSlot }: PanelMoreMenuProps) {
  const onDismiss = useCallback((): void => { onOpenChange(false) }, [onOpenChange])
  return (
    <Menu
      open={open}
      onClose={onDismiss}
      portal
      autoFocus
      className={css.moreAnchor}
      listClassName={css.moreMenu}
      anchor={(
        <Tooltip label={label} delayMs={500} disabled={wide}>
          <button
            type="button"
            className={`${css.railButton} ${css.moreButton}`}
            aria-label={label}
            aria-haspopup="menu"
            aria-expanded={open}
            data-rail-more-button=""
            onClick={() => { onOpenChange(!open) }}
          >
            <span className={css.railGlyph} aria-hidden="true"><IconEllipsisOutlineRegular size={18} /></span>
          </button>
        </Tooltip>
      )}
    >
      {renderSlot('sidebar.panellist.actions', { entries, onOpen, onPinnedChange, onDismiss })}
    </Menu>
  )
}

/**
 * Render the two-column sidebar shell.
 * @param props - composed slot props (layout owner state, injected callbacks, child renderers).
 * @returns the sidebar element tree.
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
  useRemoteAccess,
  usePanels,
  useEntryPins,
  useEntryActions,
  useShortcuts,
  usePanelInfo,
  t,
  renderSlot,
  renderFactorySlot,
}: SidebarRootProps) {
  const panels = usePanels((snapshot: readonly PanelMetadata[]) => snapshot)
  const activePanelId = usePanelInfo(info => info.activePanelId)
  const _hasEntryActions = useEntryActions((registered: boolean) => registered)
  // The More launcher shows while any `sidebar.panellist.actions` row is registered (official rule).
  const hasEntryActions = _hasEntryActions
  const shortcut = useShortcuts((rows: readonly ShortcutRow[]) => rows.find(row => row.id === 'sidebar.left.toggle'))
  const newShortcut = useShortcuts((rows: readonly ShortcutRow[]) => rows.find(row => row.id === 'session.new'))
  // A profile whose access snapshot excludes starting a Session offers no New Session affordance.
  const canStartSession = useRemoteAccess('session/create')
  const toggleLabel = collapsed ? t('toggle.open') : t('toggle.collapse')
  const [settled, setSettled] = useState(collapsed)
  useEffect(() => {
    if (drawer || !collapsed) { setSettled(collapsed); return }
    const timer = window.setTimeout(() => { setSettled(true) }, COLLAPSE_SETTLE_MS)
    return () => { window.clearTimeout(timer) }
  }, [collapsed, drawer])
  const windowsTitlebar = typeof document !== 'undefined' && document.documentElement.hasAttribute('data-windows-titlebar')
  const wide = drawer || (windowsTitlebar ? !collapsed : !collapsed || !settled)
  const [scrollHandoff] = useState(createScrollHandoff)
  const sectionHookContext = useMemo(
    () => ({ useSectionScroller: scrollHandoff.useSectionScroller }), [scrollHandoff],
  )
  const openNewSession = (): void => {
    trackEntryClick({ menu_name: 'new_session', position: windowsTitlebar && collapsed ? 'titlebar' : 'sidebar' })
    startSession()
  }
  const captionTooltipSide = windowsTitlebar ? 'bottom' : 'right'
  const lastWideWidth = useRef(width)
  if (drawer || !collapsed) lastWideWidth.current = width
  const animateRail = useRef(!collapsed)
  if (drawer || !collapsed) animateRail.current = !collapsed

  const column = useRef<HTMLDivElement>(null)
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
    if (opener != null && !isBehindModal(opener)) focusWithoutRing(opener, { preventScroll: true })
  }, [drawer, collapsed])
  const trackPointer = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const rect = event.currentTarget.getBoundingClientRect()
    scrollHandoff.setPointerInside(event.clientX >= rect.left && event.clientX < rect.right
      && event.clientY >= rect.top && event.clientY < rect.bottom)
  }

  const buildVersion = localBuildVersion()
  const [copiedToast, setCopiedToast] = useState<number | null>(null)
  const clearCopiedToast = useCallback((): void => { setCopiedToast(null) }, [])
  const [moreOpen, setMoreOpen] = useState(false)
  const openPanel = useCallback((id: string): void => {
    const entry = officialEntry(id)
    if (entry !== undefined) trackEntryClick({ menu_name: entry, position: 'sidebar_more' })
    const panel = panels.find(candidate => candidate.id === id)
    if (panel !== undefined) selectPanel(panel.id)
  }, [panels, selectPanel, trackEntryClick])
  const copyVersion = (version: string) => (): void => {
    void writeClipboard(version).then((ok) => {
      if (ok) setCopiedToast(seq => (seq ?? 0) + 1)
    })
  }
  const darwinDesktop = isDarwinDesktop()

  const sortedPanels = useMemo(
    () => [...panels].sort((left, right) => left.order - right.order || left.id.localeCompare(right.id)),
    [panels],
  )
  // Rail entries: registered lead entries in RAIL_ENTRY_IDS order, then remaining panels stay in More.
  const railEntries: readonly PanelMetadata[] = useMemo(
    () => sortedPanels.filter(({ id }) => railRankOf(id) !== Number.POSITIVE_INFINITY)
      .sort((left, right) => railRankOf(left.id) - railRankOf(right.id)),
    [sortedPanels],
  )
  // More menu rows: rail lead entries stay pinned outside the menu (`pinned: true`, so the
  // official menu rows skip them); every other registered panel — including Plugins — is listed
  // in More (`pinned: false`) so no official entry disappears from the two-column shell.
  const moreEntries: readonly PanelActionEntry[] = useMemo(
    () => sortedPanels.map(({ id, label }) => ({
      id,
      label,
      pinned: railRankOf(id) !== Number.POSITIVE_INFINITY,
      active: id === activePanelId,
    })),
    [sortedPanels, activePanelId],
  )
  const activeIsConversation = activePanelId === null
  const activePanel = activePanelId === null ? undefined : sortedPanels.find(({ id }) => id === activePanelId)
  // Every registered panel row, ordered by official order, for the generic list-column fallback.
  const allPanelRows = sortedPanels

  const toggle = (
    <Tooltip
      label={toggleLabel}
      shortcutKeys={shortcut?.keys}
      delayMs={500}
      side={wide ? 'right' : captionTooltipSide}
      portal={drawer}
      disabled={wide}
    >
      <button
        data-sidebar-toggle
        data-modal-autofocus={drawer || undefined}
        type="button"
        className={`${css.iconButton} ${css.toggle}`}
        aria-label={toggleLabel}
        aria-keyshortcuts={shortcut?.aria}
        onClick={() => { toggleSidebar() }}
      >
        {!wide && !windowsTitlebar && (
          <span className={css.railMark} aria-hidden="true">
            {renderSlot('sidebar.brand.mark', { size: 24 }, { fallback: <FishLogo size={24} /> })}
          </span>
        )}
        <IconPanelLeftOutlineRegular className={css.panelIcon} size={wide || windowsTitlebar ? 16 : 18} />
        {!wide && renderSlot('sidebar.toggle.badge', {})}
      </button>
    </Tooltip>
  )

  const brandIdentity = (
    <span className={css.brandIdentity} aria-hidden="true">
      <span className={css.brandMark}>
        {renderSlot('sidebar.brand.mark', { size: 24 }, {
          fallback: buildVersion === undefined
            ? <FishLogo size={24} />
            : <span className={css.copyVersion} data-copy-version onClick={copyVersion(buildVersion)}><FishLogo size={24} /></span>,
        })}
      </span>
      <span className={css.brandName}>
        {renderSlot('sidebar.brand.name', {}, {
          fallback: buildVersion === undefined
            ? <span className={css.fallbackBrandName}>{t('brand.localBuild')}</span>
            : (
              <span className={`${css.localBuildBrand} ${css.copyVersion}`} data-copy-version onClick={copyVersion(buildVersion)}>
                <span className={css.localBuildTitle}>{t('brand.localBuild')}</span>
                <span className={css.buildVersion}>{buildVersion}</span>
              </span>
            ),
        })}
      </span>
    </span>
  )

  const conversationIcon = <IconLayersOutlineRegular size={wide ? 18 : 18} />
  const conversationButton = (
    <RailButton
      id={CONVERSATION_ENTRY_ID}
      label={t('rail.conversation')}
      active={activeIsConversation}
      wide={wide}
      icon={conversationIcon}
      trailing={renderFactorySlot('sidebar.panel.trailing', { id: 'workspace-hub', wide: false, active: activeIsConversation })}
      onSelect={() => { selectPanel(null) }}
      trackEntryClick={trackEntryClick}
    />
  )
  const railButtons = (
    <>
      {conversationButton}
      {railEntries.map(({ id, label }) => (
        <RailButton
          key={id}
          id={id}
          label={label}
          active={activePanelId === id}
          wide={wide}
          icon={renderFactorySlot('sidebar.panel.icon', { id, size: 18, active: activePanelId === id })}
          trailing={renderFactorySlot('sidebar.panel.trailing', { id, wide: false, active: activePanelId === id })}
          onSelect={(panelId) => { selectPanel(panelId) }}
          trackEntryClick={trackEntryClick}
        />
      ))}
    </>
  )
  const moreMenu = hasEntryActions ? (
    <PanelMoreMenu
      label={t('panels.more')}
      wide={wide}
      open={moreOpen}
      entries={moreEntries}
      onOpenChange={setMoreOpen}
      onOpen={openPanel}
      onPinnedChange={(id, pinned) => { setPinned(id, pinned) }}
      renderSlot={renderSlot}
    />
  ) : null

  const newSessionButton = (buttonWide: boolean) => renderSlot('sidebar.session.action', { wide: buttonWide }, {
    children: (
      <Tooltip label={t('session.new.label')} shortcutKeys={newShortcut?.keys} delayMs={500} side={captionTooltipSide} disabled={buttonWide}>
        <button
          type="button"
          className={css.newSession}
          aria-label={t('session.new.label')}
          aria-keyshortcuts={newShortcut?.aria}
          onClick={openNewSession}
        >
          <span className={css.newSessionLabelMask}><span className={css.newSessionContent}>
            {buttonWide
              ? <IconNewChatOutlineMedium size={14} />
              : <IconNewChatOutlineRegular size={windowsTitlebar ? 16 : 18} />}
            {buttonWide && <span className={`${css.newSessionLabel} ${css.wide}`}>{t('session.new')}</span>}
          </span></span>
          {buttonWide && newShortcut !== undefined && newShortcut.keys.length > 0 && (
            <span className={css.newSessionShortcut} aria-hidden="true">
              <ShortcutKeys keys={newShortcut.keys} />
            </span>
          )}
        </button>
      </Tooltip>
    ),
  })

  const rootClass = [
    css.root,
    wide ? css.wideRoot : css.collapsed,
    !wide && animateRail.current ? css.railIn : '',
    !drawer && collapsed && wide ? css.fading : '',
  ].filter(Boolean).join(' ')

  return (
    <div
      ref={column}
      onFocusCapture={(event) => { sidebarFocus.current = event.target }}
      role={drawer ? 'dialog' : undefined}
      data-shortcut-modal={drawer ? 'sidebar' : undefined}
      aria-modal={drawer && !collapsed ? true : undefined}
      aria-label={drawer ? t('navigation.label') : undefined}
      tabIndex={drawer ? -1 : undefined}
      className={rootClass}
      style={wide ? { width: !drawer && collapsed ? lastWideWidth.current : width } : undefined}
      data-sidebar-animating={animating || undefined}
      data-two-column-root=""
      data-two-column-wide={wide ? 'true' : 'false'}
      onPointerEnter={trackPointer}
      onPointerMove={trackPointer}
      onPointerLeave={() => { scrollHandoff.setPointerInside(false) }}
    >
      {darwinDesktop && wide && (
        <div className={css.topStrip} data-window-drag={!collapsed || drawer || undefined}>{toggle}</div>
      )}

      {wide ? (
        <div className={css.body} data-two-column-body="">
          <nav className={css.rail} aria-label={t('rail.label')} data-two-column-rail="">
            {!darwinDesktop && toggle}
            {railButtons}
            <div className={css.railSpacer} />
            {moreMenu}
          </nav>
          <div className={css.listCol} data-two-column-list="">
            <div className={css.logoRow} data-window-drag>
              {darwinDesktop || !canStartSession
                ? <span className={`${css.brand} ${css.wide}`}>{brandIdentity}</span>
                : (
                  <button
                    type="button"
                    className={`${css.brand} ${css.wide}`}
                    aria-label={t('session.new.label')}
                    aria-keyshortcuts={newShortcut?.aria}
                    onClick={(event) => {
                      if ((event.target as Element).closest('[data-copy-version]') !== null) return
                      openNewSession()
                    }}
                  >
                    {brandIdentity}
                  </button>
                )}
            </div>
            {canStartSession && <div className={css.newSessionRow}>{newSessionButton(true)}</div>}
            <div className={css.scrollRegion}>
              <div
                ref={scrollHandoff.bindViewportRef}
                className={css.scrollArea}
                data-sidebar-scrollport=""
              >
                <div className={css.pane} hidden={!activeIsConversation} data-conversation-pane="">
                  {renderSlot('sidebar.workspaces', {
                    wide,
                    collapsed,
                    expandSidebar: () => { if (collapsed) toggleSidebar() },
                  }, { hookContext: sectionHookContext })}
                </div>
                {!activeIsConversation && (
                  <div className={css.pane} data-panel-pane={activePanelId ?? undefined}>
                    <div className={css.listHeading} data-list-heading="">
                      <span className={`${css.listHeadingTitle} ${css.wide}`}>{activePanel?.label ?? ''}</span>
                    </div>
                    {renderSlot('sidebar.rail.list', { wide, collapsed }, {
                      entryKey: activePanelId ?? undefined,
                      fallback: (
                        <div className={css.panelList} data-panel-list="">
                          {allPanelRows.map(({ id, label }) => (
                            <PanelRow
                              key={id}
                              id={id}
                              label={label}
                              active={activePanelId === id}
                              renderFactorySlot={renderFactorySlot}
                              onSelect={openPanel}
                            />
                          ))}
                        </div>
                      ),
                    })}
                  </div>
                )}
              </div>
              <span className={css.scrollFade} aria-hidden="true" />
            </div>
            <div className={css.footArea}>
              <div className={css.footerActions}>
                {renderSlot('sidebar.footer.action', { wide })}
              </div>
              <div className={css.settingsArea}>
                {renderSlot('sidebar.settings', { wide })}
              </div>
            </div>
          </div>
        </div>
      ) : (
        <div className={css.railOnly} data-two-column-rail="" data-two-column-rail-only="">
          {!darwinDesktop && toggle}
          {railButtons}
          {canStartSession && <div className={css.railNewSession}>{newSessionButton(false)}</div>}
          <div className={css.railSpacer} />
          {moreMenu}
          <div className={css.railFoot}>
            <div className={css.footerActions}>
              {renderSlot('sidebar.footer.action', { wide: false })}
            </div>
            <div className={css.settingsArea}>
              {renderSlot('sidebar.settings', { wide: false })}
            </div>
          </div>
        </div>
      )}

      {copiedToast !== null && (
        <Toast key={copiedToast} tone="success" text={t('version.copied')} onDone={clearCopiedToast} />
      )}
    </div>
  )
}

/** Explicit type alias for consumers that build a standalone render harness. */
export type TwoColumnSidebarRootProps = SidebarRootProps
export type { SelectorHook, SectionScroller }
