/**
 * `@matter/dsh-bots` Client face (S7a).
 *
 * Registers the Matter `sidebar` shell occupant and `shell.leading` control in
 * place of the official `ui-sidebar` bundle (disabled by this package's
 * bundle patch), or stays passive when `Config.ui.sidebarShell === 'official'`
 * or when the official shell already occupies the slot. It also owns the
 * optional `dshBots` Remote mount, the Bots data store, and focus/visibility +
 * low-frequency refresh for the Bots group.
 *
 * The module is a side-effect-free lazy factory: all registrations, timers,
 * listeners, and the Remote mount are owned by `ctx.effect`.
 */
import { TYPERT_REMOTE } from '../../lib/typert.remote-client.js'
import { BotsStore, startRefreshLoop, type BotsRemoteApi } from './bots-store.ts'
import { BoardStore } from './workspace-store.ts'
import { BOTS_PANEL_ID } from './panel.ts'
import { localeBanks, SIDEBAR_NS } from './locales.ts'
import { HeaderLeadingControls } from './shell/HeaderLeading.tsx'
import { PanelIcon, PanelTrailing } from './shell/PanelIcon.tsx'
import { panelMetadataOf, SidebarRoot } from './shell/SidebarRoot.tsx'
import { BotsBoardPanel, type BoardPanelInjected } from './workspace/BoardPanel.tsx'
import { IconBoard } from './primitives/icons.tsx'
import type {
  EntryClickAttributes, HostObservable, PanelMetadata, ShortcutRow, SidebarInjected,
} from './shell/types.ts'

/** Cordis plugin label / module id. */
export const name = 'dsh-bots'

/** Required client services: shell geometry, slot ledger, navigation, copy, shortcuts. */
export const inject: readonly string[] = ['slots', 'layout', 'uiWorkspace', 'locale', 'shortcuts']

/** Panel whose launcher always stays and never enters the More customization list. */
const FIXED_PANEL_ID = 'plugins'

/** Main-panel child declarations mirrored from the official `ui-sidebar` contract. */
const SIDEBAR_SECTION_INJECT = {
  hooks: { sectionScroller: (_standard: unknown, context: { useSectionScroller: unknown }) => context.useSectionScroller },
}

const SIDEBAR_CHILDREN = {
  'sidebar.brand.mark': { kind: 'single', scope: 'root' },
  'sidebar.brand.name': { kind: 'single', scope: 'root' },
  'sidebar.toggle.badge': { kind: 'single', scope: 'root' },
  'sidebar.panellist.actions': { kind: 'list', scope: 'root' },
  'sidebar.workspaces': { kind: 'single', scope: 'root', inject: SIDEBAR_SECTION_INJECT },
  'sidebar.settings': { kind: 'single', scope: 'root' },
  'sidebar.footer.action': { kind: 'list', scope: 'root' },
  'sidebar.session.action': { kind: 'hoc', scope: 'root' },
} as const

interface SlotEntryLike {
  readonly options: Record<string, unknown> & {
    readonly name?: string
    readonly id?: unknown
    readonly order?: unknown
    readonly label?: unknown
  }
}

interface SlotsLike {
  inject(key: string, callback: () => unknown): () => void
  register(options: Record<string, unknown>, component: unknown): () => void
  registerFactory(options: Record<string, unknown>, component: unknown): () => void
  entriesOfSlot(key: string): readonly SlotEntryLike[]
  entries(key: string): readonly SlotEntryLike[]
  subscribe(key: string, listener: () => void): () => void
}

interface LocaleLike {
  register(ns: string, banks: Record<string, Record<string, string>>): () => void
  subscribe?(listener: () => void): () => void
  bind?(ns: string): (key: string, params?: Readonly<Record<string, string | number>>) => string
}

interface LayoutLike {
  toggleSidebar(): void
  selectPanel(id: string | null): void
}

interface WorkspaceNavigationLike {
  startSession(workspaceId?: string): void
  openSession(sessionId: unknown): void
}

interface AnalyticsLike {
  track?(event: string, attributes: unknown): void
}

interface RemoteLike {
  $mount(contribution: unknown): Promise<(() => void | Promise<void>) | undefined> | (() => void | Promise<void>) | undefined
  $on?(event: string, listener: (...args: unknown[]) => void): () => void
  dshBots?: BotsRemoteApi
  [key: string]: unknown
}

interface EffectScope {
  effect(fn: () => (() => void) | void, label?: string): void
  get?(name: string): unknown
  remote?: RemoteLike
}

interface ClientContext {
  effect(fn: () => (() => void) | void, label?: string): void
  get?(name: string): unknown
  inject?(deps: readonly string[], callback: (scope: EffectScope) => void): unknown
  slots: SlotsLike
  locale: LocaleLike
  shortcuts?: { catalog?: HostObservable<readonly ShortcutRow[]> }
  layout?: LayoutLike
  uiWorkspace?: WorkspaceNavigationLike
}

/** Synced Host Config face received as the second `apply` argument. */
export interface ClientSyncedConfig {
  readonly ui?: { get(): { readonly sidebarShell?: unknown } | undefined }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/**
 * Resolve `Config.ui.sidebarShell` from the browser-synced Host config.
 * Absent/unknown values keep the default Matter shell.
 */
export function sidebarShellOf(config: unknown): 'dsh-bots' | 'official' {
  if (!isRecord(config)) return 'dsh-bots'
  const uiRef = config.ui
  if (!isRecord(uiRef) && typeof uiRef !== 'function') return 'dsh-bots'
  try {
    const value = isRecord(uiRef) && typeof uiRef.get === 'function' ? uiRef.get() : uiRef
    if (isRecord(value) && value.sidebarShell === 'official') return 'official'
  } catch {
    return 'dsh-bots'
  }
  return 'dsh-bots'
}

function createObservable<T>(initial: T): HostObservable<T> & { set(next: T): void } {
  let value = initial
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => value,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    set: (next) => {
      if (Object.is(next, value)) return
      value = next
      for (const listener of [...listeners]) listener()
    },
  }
}

function emptyObservable<T>(value: T): HostObservable<T> {
  return { getSnapshot: () => value, subscribe: () => () => {} }
}

function attachBotsRemote(ctx: ClientContext, store: BotsStore, boardStore: BoardStore): void {
  const mountScope = (scope: EffectScope): void => {
    const remote = (scope.remote ?? (scope.get?.('remote') as RemoteLike | undefined))
    if (remote === undefined) {
      store.markUnavailable()
      boardStore.markUnavailable()
      return
    }
    let disposed = false
    let detachLoop: (() => void) | undefined
    let detachEvents: (() => void) | undefined
    let unmount: (() => void | Promise<void>) | undefined
    scope.effect(() => {
      void (async () => {
        try {
          const disposeRemote = await remote.$mount(TYPERT_REMOTE)
          if (disposed) {
            await disposeRemote?.()
            return
          }
          unmount = disposeRemote
          const namespace = (
            scope.get?.('remote.dshBots')
            ?? scope.get?.('remote:dshBots')
            ?? remote.dshBots
          ) as BotsRemoteApi | undefined
          if (namespace === undefined) {
            store.markUnavailable()
            boardStore.markUnavailable()
            return
          }
          store.attach(namespace)
          boardStore.attach(namespace)
          if (typeof window !== 'undefined' && typeof document !== 'undefined') {
            detachLoop = startRefreshLoop(store, { window, document })
          }
          if (typeof remote.$on === 'function') {
            try {
              // Best-effort: works when the Host forwards dshBots/changed; polling is the correctness fallback.
              detachEvents = remote.$on('dshBots/changed', () => { void store.refresh() })
            } catch {
              detachEvents = undefined
            }
          }
        } catch (error: unknown) {
          store.markUnavailable()
          boardStore.markUnavailable()
          console.warn('dsh-bots: dshBots Remote unavailable', error)
        }
      })()
      return () => {
        disposed = true
        detachLoop?.()
        detachEvents?.()
        if (unmount !== undefined) void unmount()
        unmount = undefined
        store.detach()
        boardStore.detach()
      }
    }, 'dsh-bots: dshBots Remote')
  }
  if (typeof ctx.inject === 'function') {
    ctx.inject(['remote'], (scope) => { mountScope(scope) })
    if (typeof ctx.get === 'function' && ctx.get('remote') === undefined) {
      store.markUnavailable()
      boardStore.markUnavailable()
    }
    return
  }
  const existing = typeof ctx.get === 'function' ? ctx.get('remote') as RemoteLike | undefined : undefined
  if (existing === undefined) {
    store.markUnavailable()
    boardStore.markUnavailable()
    return
  }
  mountScope({
    effect: (fn, label) => ctx.effect(fn, label),
    get: typeof ctx.get === 'function' ? (key) => ctx.get!(key) : undefined,
    remote: existing,
  })
}

function createBotResult(outcome: Awaited<ReturnType<BotsStore['createBot']>>): { ok: true } | { ok: false; code: string } {
  if (outcome.ok) return { ok: true }
  return { ok: false, code: outcome.error.code ?? 'load-failed' }
}

function wireInjected(ctx: ClientContext, store: BotsStore): SidebarInjected {
  const workspace = (ctx.get?.('uiWorkspace') as WorkspaceNavigationLike | undefined) ?? ctx.uiWorkspace
  const layout = (ctx.get?.('layout') as LayoutLike | undefined) ?? ctx.layout
  const analytics = (ctx.get?.('productAnalytics') as AnalyticsLike | undefined)
  // Pin choices live in memory for the lifetime of this activation (official semantics).
  const pins = createObservable<readonly string[]>([])

  return {
    startSession: (workspaceId) => {
      workspace?.startSession(workspaceId)
    },
    toggleSidebar: () => { layout?.toggleSidebar() },
    selectPanel: (id) => { layout?.selectPanel(id) },
    setPinned: (id: string, pinned: boolean): void => {
      const current = pins.getSnapshot()
      if (id === FIXED_PANEL_ID || pinned !== current.includes(id)) return
      pins.set(pinned ? current.filter(entry => entry !== id) : [...current, id])
    },
    trackEntryClick: (attributes: EntryClickAttributes) => {
      try {
        analytics?.track?.('sidebar_menu_click', attributes)
      } catch {
        // Product analytics is optional and must never block navigation.
      }
    },
    openBotChat: async (bot) => {
      try {
        let sessionId = bot.homeSessionId
        if (sessionId === undefined || sessionId === '') {
          const detail = await store.ensureHomeSession(bot.id)
          if (!detail.ok) {
            const code = detail.error.code ?? ''
            return { ok: false, reason: code.includes('home-session-unavailable') || code.includes('not-ready') ? 'missing' : 'failed' }
          }
          sessionId = detail.value.homeSessionId
          if (sessionId === undefined || sessionId === '') return { ok: false, reason: 'missing' }
        }
        if (workspace === undefined) return { ok: false, reason: 'failed' }
        workspace.openSession(sessionId)
        return { ok: true }
      } catch {
        return { ok: false, reason: 'failed' }
      }
    },
    openWorker: (worker) => {
      if (worker.sessionId === undefined || worker.sessionId === '') return 'no-session'
      if (workspace === undefined) return 'failed'
      try {
        workspace.openSession(worker.sessionId)
        return 'opened'
      } catch {
        return 'failed'
      }
    },
    createBot: async (botName, folder) => createBotResult(await store.createBot(botName, folder)),
    refreshBots: () => { void store.refresh() },
    openBoard: () => {
      try {
        layout?.selectPanel(BOTS_PANEL_ID)
      } catch {
        // The main panel is not registered in this profile.
      }
    },
    readActivity: activityId => store.fetchActivity(activityId),
    loadWorkerRuns: options => store.listWorkerRuns(options),
    answerBlocker: request => store.answerBlocker(request),
    readBotDetail: botId => store.fetchBotDetail(botId),
    saveBot: request => store.updateBot(request),
    // DSH 0.4 exposes no public local-user profile service to sidebar plugins; the owner badge uses the Orca default initial.
    userInitial: 'D',
    hooks: {
      panels: emptyObservable<readonly PanelMetadata[]>([]),
      shortcuts: emptyObservable<readonly ShortcutRow[]>([]),
      entryPins: { getSnapshot: () => pins.getSnapshot(), subscribe: listener => pins.subscribe(listener) },
      entryActions: emptyObservable(false),
      bots: store,
    },
  }
}

/**
 * Register the Matter sidebar shell unless the official shell won or the Host
 * config selected the official fallback.
 * @param ctx - Client root context.
 * @param config - Browser-synced Host config (`ui.sidebarShell`).
 */
export function apply(ctx: ClientContext, config?: ClientSyncedConfig | unknown): void {
  const shellMode = sidebarShellOf(config)
  const store = new BotsStore()
  const boardStore = new BoardStore()
  ctx.effect(() => () => { store.dispose() }, 'dsh-bots: bots store')
  attachBotsRemote(ctx, store, boardStore)

  ctx.effect(() => ctx.locale.register(SIDEBAR_NS, localeBanks), 'dsh-bots: dictionaries')
  const translate = typeof ctx.locale.bind === 'function'
    ? ctx.locale.bind(SIDEBAR_NS)
    : (key: string): string => key

  const panels = createObservable<readonly PanelMetadata[]>([])
  const entryActions = createObservable<boolean>(ctx.slots.entriesOfSlot('sidebar.panellist.actions').length > 0)
  const syncPanels = (): void => {
    const next = panelMetadataOf(ctx.slots.entriesOfSlot('sidebar.panellist'))
    const previous = panels.getSnapshot()
    if (previous.length === next.length && previous.every((panel, index) => {
      const candidate = next[index]
      return candidate !== undefined && panel.id === candidate.id && panel.order === candidate.order && panel.label === candidate.label
    })) return
    panels.set(next)
  }
  ctx.effect(() => ctx.slots.subscribe('sidebar.panellist', syncPanels), 'dsh-bots: panel entries')
  ctx.effect(() => ctx.slots.subscribe('sidebar.panellist.actions', () => {
    entryActions.set(ctx.slots.entriesOfSlot('sidebar.panellist.actions').length > 0)
  }), 'dsh-bots: panel actions')
  if (typeof ctx.locale.subscribe === 'function') {
    ctx.effect(() => ctx.locale.subscribe!(syncPanels), 'dsh-bots: panel labels')
  }
  syncPanels()

  const injected = wireInjected(ctx, store)
  injected.hooks.panels = panels
  injected.hooks.entryActions = {
    getSnapshot: () => entryActions.getSnapshot(),
    subscribe: listener => entryActions.subscribe(listener),
  }
  injected.hooks.shortcuts = ctx.shortcuts?.catalog ?? emptyObservable<readonly ShortcutRow[]>([])
  const injectProps = (): SidebarInjected => injected

  // The Bots Board main panel and its sidebar entry register independently of the sidebar shell
  // choice, so both the Matter shell and the official fallback can open the board.
  const BotBoardIcon = ({ size = 18 }: { readonly size?: number; readonly active?: boolean }) => (
    <IconBoard size={size} />
  )
  const injectBoardProps = (): BoardPanelInjected => ({
    loadBoard: () => boardStore.refresh(),
    refreshBoard: () => boardStore.refresh(),
    setBoardFilter: botId => boardStore.setBotFilter(botId),
    loadMoreBoard: () => boardStore.loadMore(),
    readActivity: activityId => store.fetchActivity(activityId),
    loadWorkerRuns: activityId => store.listWorkerRuns({ activityId }),
    answerBlocker: request => store.answerBlocker(request),
    readBotDetail: botId => store.fetchBotDetail(botId),
    saveBot: request => store.updateBot(request),
    createBot: async (name, folder) => createBotResult(await store.createBot(name, folder)),
    refreshBots: () => { void store.refresh() },
    hooks: { bots: store, board: boardStore },
  })
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist',
    id: BOTS_PANEL_ID,
    order: 15,
    label: () => translate('board.title'),
    locale: SIDEBAR_NS,
  }, BotBoardIcon))
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main',
    key: BOTS_PANEL_ID,
    locale: SIDEBAR_NS,
    inject: injectBoardProps,
  }, BotsBoardPanel))

  if (shellMode === 'official') return

  ctx.slots.inject('sidebar', function* () {
    // The official ui-sidebar (or another occupant) already owns the sidebar declaration: stay passive.
    const occupied = ctx.slots.entries('sidebar').some(entry => entry.options?.name === 'sidebar')
    if (occupied) return
    yield ctx.slots.registerFactory({
      name: 'sidebar.panel.icon',
      scope: 'root',
      inline: true,
      children: { 'sidebar.panellist': { kind: 'list', scope: 'root' } },
    }, PanelIcon)
    yield ctx.slots.registerFactory({
      name: 'sidebar.panel.trailing',
      scope: 'root',
      inline: true,
      children: { 'sidebar.panellist.trailing': { kind: 'list', scope: 'root', inline: true } },
    }, PanelTrailing)
    yield ctx.slots.register({
      name: 'sidebar',
      locale: SIDEBAR_NS,
      children: SIDEBAR_CHILDREN,
      inject: injectProps,
    }, SidebarRoot)
    yield ctx.slots.inject('shell.leading', () => ctx.slots.register({
      name: 'shell.leading',
      locale: SIDEBAR_NS,
      inject: injectProps,
    }, HeaderLeadingControls))
  })
}
