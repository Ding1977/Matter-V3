/**
 * `@matter/dsh-bots` Client face (R6).
 *
 * Registers only the Bots brand row into public DSH slots: `sidebar.panellist`
 * (`dsh-bots`, order 12), `sidebar.panellist.trailing` (same id, needs-you
 * badge), the `main` keyed panel `dsh-bots`, the two-column fork's
 * `sidebar.rail.list` keyed entry `dsh-bots` (the right-column Bots list), the
 * `dshBots` Remote mount with focus/visibility/online refresh, the locale
 * dictionary, and the read-only ISS detail block `dsh-bots/workers` through
 * ui-matter's `matterDetailBlocks` service.
 *
 * Navigation shell ownership belongs to the official `ui-sidebar` (single
 * column) or the bundled two-column fork `@matter/ui-sidebar-two-column`
 * (rail 56px + list column), selected by the bundle patch
 * (`DSH_BOTS_SIDEBAR_SHELL=two-column|official`). This plugin never claims the
 * `sidebar` or `shell.leading` single slots.
 *
 * The module is a side-effect-free lazy factory: all registrations, timers,
 * listeners, and the Remote mount are owned by `ctx.effect`.
 */
import { TYPERT_REMOTE } from '../../lib/typert.remote-client.js'
import { IconAgentsOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { BotsChangedEvent } from '../shared/remote-types.ts'
import { BotsStore, newRequestId, startRefreshLoop, type BotsRemoteApi } from './bots-store.ts'
import { AGENT_CHANNELS_PANEL_ID, BOTS_PANEL_ID } from './panel.ts'
import { localeBanks, SIDEBAR_NS } from './locales.ts'
import { BotsPanel, type BotsPanelInjected } from './workspace/BotsPanel.tsx'
import { BotChatSlot } from './workspace/BotHomeChat.tsx'
import type { SessionsLike } from './bot-chat-types.ts'
import { BotsRailList } from './workspace/BotsRailList.tsx'
import type { BotsPanelView } from './ui-store.ts'
import { markBotArchived } from './archive-state.ts'
import { registerBotsDetailBlocks, type BotsDetailBlockHost } from './workspace/BotsDetailBlocks.tsx'
import { NotificationsTrailing } from './workspace/NotificationsTrailing.tsx'
import { BotsUiStore, browserSelectionStorage } from './ui-store.ts'

/** Cordis plugin label / module id. */
export const name = 'dsh-bots'

/** Required client services: slots, layout (navigation), locale, sessions (embedded Bot chat). */
export const inject: readonly string[] = ['slots', 'layout', 'uiWorkspace', 'locale', 'sessions']

/** `Config.ui.sidebarShell` modes (R6): two-column fork default or official one-column fallback. */
export type SidebarShellMode = 'two-column' | 'official'

interface SlotsLike {
  inject(key: string, callback: () => unknown): () => void
  register(options: Record<string, unknown>, component: unknown): () => void
  entriesOfSlot(key: string): readonly { readonly options: Record<string, unknown> }[]
}

interface LocaleLike {
  register(ns: string, banks: Record<string, Record<string, string>>): () => void
  bind?(ns: string): (key: string, params?: Readonly<Record<string, string | number>>) => string
}

interface LayoutLike {
  selectPanel(id: string | null): void
}

interface WorkspaceNavigationLike {
  startSession(workspaceId?: string): void
  openSession(sessionId: unknown): void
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
 * `two-column` is the R6 default; only an explicit `'official'` selects the
 * one-column official fallback. The Host bundle patch (env
 * `DSH_BOTS_SIDEBAR_SHELL`) decides which sidebar row loads; a synced Client
 * config value cannot load or unload official rows, it only reports the mode.
 * @param config - browser-synced Host config.
 * @returns resolved mode (`two-column` unless the config explicitly says official).
 */
export function sidebarShellOf(config: unknown): SidebarShellMode {
  if (!isRecord(config)) return 'two-column'
  const uiRef = config.ui
  if (!isRecord(uiRef) && typeof uiRef !== 'function') return 'two-column'
  try {
    const value = isRecord(uiRef) && typeof uiRef.get === 'function' ? uiRef.get() : uiRef
    if (isRecord(value) && value.sidebarShell === 'official') return 'official'
  } catch {
    return 'two-column'
  }
  return 'two-column'
}

function createObservable<T>(initial: T): { getSnapshot(): T; subscribe(listener: () => void): () => void; set(next: T): void } {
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

function emptyObservable<T>(value: T): { getSnapshot(): T; subscribe(listener: () => void): () => void } {
  return { getSnapshot: () => value, subscribe: () => () => {} }
}

function attachBotsRemote(ctx: ClientContext, store: BotsStore): void {
  const mountScope = (scope: EffectScope): void => {
    const remote = (scope.remote ?? (scope.get?.('remote') as RemoteLike | undefined))
    if (remote === undefined) {
      store.markUnavailable()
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
            return
          }
          store.attach(namespace)
          if (typeof window !== 'undefined' && typeof document !== 'undefined') {
            detachLoop = startRefreshLoop(store, { window, document })
          }
          if (typeof remote.$on === 'function') {
            try {
              // Best-effort: works when the Host forwards dshBots/changed; polling is the correctness fallback.
              detachEvents = remote.$on('dshBots/changed', () => {
                void store.refresh()
              })
            } catch {
              detachEvents = undefined
            }
          }
          // Owner-only strict Remote stream forwarding the same Host event; works without DSH core allowlist changes.
          if (typeof namespace.subscribeChanges === 'function') {
            try {
              const controller = new AbortController()
              let stopped = false
              const handle = namespace.subscribeChanges(controller.signal) as AsyncIterable<BotsChangedEvent> & { dispose?: () => void }
              const disposeHandle = () => {
                stopped = true
                controller.abort()
                try {
                  handle.dispose?.()
                } catch {
                  // Stream handle teardown is best-effort during unmount/HMR.
                }
              }
              detachEvents = ((previous) => () => {
                previous?.()
                disposeHandle()
              })(detachEvents)
              void (async () => {
                try {
                  for await (const _event of handle) {
                    if (stopped || disposed) break
                    void store.refresh()
                  }
                } catch {
                  // A closed or unavailable stream degrades to focus/visibility/online refresh.
                }
              })()
            } catch {
              // Older Hosts without the change stream keep the best-effort $on and focus refresh fallback.
            }
          }
        } catch (error: unknown) {
          store.markUnavailable()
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
      }
    }, 'dsh-bots: dshBots Remote')
  }
  if (typeof ctx.inject === 'function') {
    ctx.inject(['remote'], (scope) => { mountScope(scope) })
    if (typeof ctx.get === 'function' && ctx.get('remote') === undefined) {
      store.markUnavailable()
    }
    return
  }
  const existing = typeof ctx.get === 'function' ? ctx.get('remote') as RemoteLike | undefined : undefined
  if (existing === undefined) {
    store.markUnavailable()
    return
  }
  mountScope({
    effect: (fn, label) => ctx.effect(fn, label),
    get: typeof ctx.get === 'function' ? (key) => ctx.get!(key) : undefined,
    remote: existing,
  })
}

function createBotResult(outcome: Awaited<ReturnType<BotsStore['createBot']>>): { ok: true; bot?: import('../shared/remote-types.ts').BotSummaryDto } | { ok: false; code: string } {
  if (outcome.ok) return { ok: true, bot: outcome.value }
  return { ok: false, code: outcome.error.code ?? 'load-failed' }
}

function layoutOf(ctx: ClientContext): LayoutLike | undefined {
  return (ctx.get?.('layout') as LayoutLike | undefined) ?? ctx.layout
}

function workspaceOf(ctx: ClientContext): WorkspaceNavigationLike | undefined {
  return (ctx.get?.('uiWorkspace') as WorkspaceNavigationLike | undefined) ?? ctx.uiWorkspace
}

/** The `ctx.sessions` service face (the embedded chat degrades without it). */
function sessionsOf(ctx: ClientContext): SessionsLike | undefined {
  try {
    const sessions = ctx.get?.('sessions') as SessionsLike | undefined
    return sessions !== undefined && typeof sessions.retain === 'function' ? sessions : undefined
  } catch {
    return undefined
  }
}

/** Deep-link to one Matter issue: `?issue=` plus the same-page event and panel select. */
function openIssuePanel(ctx: ClientContext, issueId: string): void {
  try {
    const url = new URL(window.location.href)
    url.searchParams.delete('project')
    url.searchParams.delete('doc')
    url.searchParams.set('issue', issueId)
    window.history.replaceState(null, '', url.toString())
  } catch {
    // URL sync is best-effort; panel selection and the event still open the issue.
  }
  try {
    const event = typeof CustomEvent === 'function'
      ? new CustomEvent('matter:open-issue', { detail: issueId })
      : Object.assign(new Event('matter:open-issue'), { detail: issueId })
    window.dispatchEvent(event)
  } catch {
    // Same-page notification is best-effort.
  }
  try {
    layoutOf(ctx)?.selectPanel('matter-issues')
  } catch {
    // The issues panel is not registered in this profile.
  }
}

function callbacksOf(ctx: ClientContext, store: BotsStore, uiStore: BotsUiStore) {
  return {
    openBotChat: async (bot: { readonly id: string; readonly homeSessionId?: string }) => {
      try {
        let sessionId = bot.homeSessionId
        // A Bot with no Home session yet is ensured first; the embedded
        // conversation then opens inside the Bots panel (never the Session area).
        if (sessionId === undefined || sessionId === '') {
          const detail = await store.ensureHomeSession(bot.id)
          if (!detail.ok) {
            const code = detail.error.code ?? ''
            return { ok: false as const, reason: code.includes('home-session-unavailable') || code.includes('not-ready') ? 'missing' as const : 'failed' as const }
          }
          sessionId = detail.value.homeSessionId
          if (sessionId === undefined || sessionId === '') return { ok: false as const, reason: 'missing' as const }
        }
        // Bot main chat opens inside the Bots panel (embedded Conversation),
        // never in the Session area: the Home session is hidden from the user
        // Session list by its `origin: 'side'` header (item 161).
        uiStore.setView('chat')
        uiStore.selectBot(bot.id)
        uiStore.openChat(bot.id, sessionId)
        try {
          layoutOf(ctx)?.selectPanel(BOTS_PANEL_ID)
        } catch {
          // The Bots panel is not registered in this profile.
        }
        return { ok: true as const, sessionId }
      } catch {
        return { ok: false as const, reason: 'failed' as const }
      }
    },
    openPanel: (view: BotsPanelView) => {
      uiStore.setView(view)
      try {
        layoutOf(ctx)?.selectPanel(BOTS_PANEL_ID)
      } catch {
        // The Bots panel is not registered in this profile.
      }
    },
    openIssue: (issueId: string) => { openIssuePanel(ctx, issueId) },
    archiveBotByMenu: async (botId: string) => {
      const outcome = await store.archiveBot({ requestId: newRequestId(), botId })
      if (outcome.ok) {
        markBotArchived(botId)
        return { ok: true as const }
      }
      return { ok: false as const, code: outcome.error.code ?? 'load-failed' }
    },
    openWorker: (worker: { readonly sessionId?: string }) => {
      if (worker.sessionId === undefined || worker.sessionId === '') return 'no-session'
      const workspace = workspaceOf(ctx)
      if (workspace === undefined) return 'failed'
      try {
        workspace.openSession(worker.sessionId)
        return 'opened'
      } catch {
        return 'failed'
      }
    },
    createBot: async (botName: string, folder?: string) => createBotResult(await store.createBot(botName, folder)),
    refreshBots: () => { void store.refresh() },
    openBotSettings: (botId: string) => {
      // Select the Bot and open its settings drawer inside the Bots panel.
      uiStore.closeChat()
      uiStore.selectBot(botId)
      uiStore.openSettings(botId)
      try {
        layoutOf(ctx)?.selectPanel(BOTS_PANEL_ID)
      } catch {
        // The Bots panel is not registered in this profile.
      }
    },
    openAgentChannels: () => {
      try {
        // R5: group chat is the official Agent Channel panel; Bots owns no room panel.
        layoutOf(ctx)?.selectPanel(AGENT_CHANNELS_PANEL_ID)
      } catch {
        // The Agent Channel panel is not installed in this profile.
      }
    },
  }
}

/**
 * Register the Bots client face.
 * @param ctx - Client root context.
 * @param config - Browser-synced Host config (`ui.sidebarShell`).
 */
export function apply(ctx: ClientContext, config?: ClientSyncedConfig | unknown): void {
  // Resolved for diagnostics only; the Host bundle patch owns which sidebar row loads.
  void sidebarShellOf(config)
  const store = new BotsStore()
  ctx.effect(() => () => { store.dispose() }, 'dsh-bots: bots store')
  attachBotsRemote(ctx, store)

  ctx.effect(() => ctx.locale.register(SIDEBAR_NS, localeBanks), 'dsh-bots: dictionaries')
  const translate = typeof ctx.locale.bind === 'function'
    ? ctx.locale.bind(SIDEBAR_NS)
    : (key: string): string => key

  const uiStore = new BotsUiStore(browserSelectionStorage())
  ctx.effect(() => () => { uiStore.reset() }, 'dsh-bots: ui store')
  const callbacks = callbacksOf(ctx, store, uiStore)

  // `sidebar.panellist` (order 12): rail icon + list; official shell and the two-column fork both read it.
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist',
    id: BOTS_PANEL_ID,
    order: 12,
    label: () => translate('bots.title'),
    locale: SIDEBAR_NS,
  }, ({ size = 18, active }: { readonly size?: number; readonly active?: boolean }) => (
    <IconAgentsOutlineRegular size={size} />
  )))
  // `sidebar.panellist.trailing`: needs-you count on the same id (hidden at zero).
  const injectTrailingProps = () => ({ hooks: { bots: store } })
  ctx.slots.inject('sidebar.panellist.trailing', () => ctx.slots.register({
    name: 'sidebar.panellist.trailing',
    id: BOTS_PANEL_ID,
    locale: SIDEBAR_NS,
    inject: injectTrailingProps,
  }, NotificationsTrailing))
  // `main[key=dsh-bots]`: the Bots workspace (embedded Home chat + needs-you/running panels + drawer).
  const injectPanelProps = (): BotsPanelInjected => ({
    loadBotDetail: botId => store.fetchBotDetail(botId),
    saveBot: request => store.updateBot(request),
    createBot: async (name, folder) => createBotResult(await store.createBot(name, folder)),
    ensureHomeSession: botId => store.ensureHomeSession(botId),
    archiveBot: request => store.archiveBot(request),
    restoreBot: request => store.restoreBot(request),
    refreshBots: callbacks.refreshBots,
    refreshIssueStates: () => { void store.refreshIssueStates() },
    answerAsk: request => store.answerAsk(request),
    openSession: (sessionId) => {
      const workspace = workspaceOf(ctx)
      try {
        workspace?.openSession(sessionId)
      } catch {
        // Opening a missing session degrades without breaking the panel.
      }
    },
    openBotChat: bot => callbacks.openBotChat(bot),
    openAgentChannels: callbacks.openAgentChannels,
    openIssue: callbacks.openIssue,
    refreshChannelLinks: callbacks.refreshBots,
    ...(sessionsOf(ctx) === undefined ? {} : { sessions: sessionsOf(ctx) }),
    ui: uiStore,
    hooks: { bots: store },
  })
  // `main[key=dsh-bots]` declares the session-scoped chat child slot it renders
  // through the renderer's `SessionProvider` (embedded Bot Home conversation).
  const chatInjected = {
    openWorkspace: (workspaceId: unknown, adopt: unknown) => {
      const workspace = workspaceOf(ctx) as { openWorkspace?(id: unknown, adopt: unknown): Promise<void> | void } | undefined
      return Promise.resolve(workspace?.openWorkspace?.(workspaceId, adopt))
    },
  }
  // Session-scoped chat slot component gets its workspace navigation through
  // the slot inject face; the renderer merges it as owner props.
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main',
    key: BOTS_PANEL_ID,
    locale: SIDEBAR_NS,
    inject: injectPanelProps,
    children: {
      'dsh-bots.chat': { kind: 'single', scope: 'session', inject: chatInjected },
    },
  }, BotsPanel))
  ctx.slots.inject('dsh-bots.chat', () => ctx.slots.register({
    name: 'dsh-bots.chat',
  }, BotChatSlot))

  // R6 two-column fork: the keyed `sidebar.rail.list` entry fills the right column for the Bots rail item.
  const injectRailListProps = () => ({
    openBotChat: callbacks.openBotChat,
    openWorker: callbacks.openWorker,
    createBot: callbacks.createBot,
    refreshBots: callbacks.refreshBots,
    openBotSettings: callbacks.openBotSettings,
    archiveBot: callbacks.archiveBotByMenu,
    openPanel: callbacks.openPanel,
    onOpenChannelLinks: () => {
      uiStore.setChannelLinksOpen(true)
      try {
        layoutOf(ctx)?.selectPanel(BOTS_PANEL_ID)
      } catch {
        // The Bots panel is not registered in this profile.
      }
    },
    onAnswerAsk: (request: import('../shared/remote-types.ts').AnswerAskRequestDto) => store.answerAsk(request),
    onOpenIssue: callbacks.openIssue,
    openAgentChannels: callbacks.openAgentChannels,
    openSession: (sessionId: string) => {
      try {
        workspaceOf(ctx)?.openSession(sessionId)
      } catch {
        // Degrade without breaking the list.
      }
    },
    ui: uiStore,
    hooks: { bots: store },
  })
  ctx.slots.inject('sidebar.rail.list', () => ctx.slots.register({
    name: 'sidebar.rail.list',
    key: BOTS_PANEL_ID,
    locale: SIDEBAR_NS,
    inject: injectRailListProps,
  }, BotsRailList as never))

  // R3/R6 ISS detail read-only block: mounted into ui-matter's matterDetailBlocks service; degrades silently otherwise.
  registerBotsDetailBlocks(ctx as unknown as BotsDetailBlockHost, store, translate)
}

/** Unused observable helper kept for tests that assert shell hooks are not exposed. */
export { createObservable, emptyObservable }
