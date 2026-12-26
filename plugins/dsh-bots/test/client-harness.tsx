/**
 * React harness for the Matter sidebar shell tests (jsdom + act).
 */
import {
  act, createRoot, observable, useSyncExternalStore, resetDocument, flush,
  type Observable, type Root,
} from './client-dom.ts'
import { createTranslator, zh, en } from '../src/client/locales.ts'
import type { BotsStoreState } from '../src/client/bots-store.ts'
import type {
  PanelInfo, PanelMetadata, RenderOpts, ShortcutRow, SidebarRootProps, SessionListShape,
} from '../src/client/shell/types.ts'
import type { ChatOpenResult, CreateBotResult, EntryClickAttributes, WorkerOpenResult } from '../src/client/shell/types.ts'
import type { BotSummaryDto } from '../src/shared/remote-types.ts'
import type { WorkerRow } from '../src/client/model.ts'

const { SidebarRoot } = await import('../src/client/shell/SidebarRoot.tsx')
const { HeaderLeadingControls } = await import('../src/client/shell/HeaderLeading.tsx')
export { SidebarRoot, HeaderLeadingControls }
export { resetDocument, flush }

export interface SlotCall {
  readonly key: string
  readonly owner: Record<string, unknown>
  readonly opts: RenderOpts | undefined
}

export interface HarnessOptions {
  readonly bots?: BotsStoreState
  readonly panels?: readonly PanelMetadata[]
  readonly pins?: readonly string[]
  readonly entryActions?: boolean
  readonly shortcuts?: readonly ShortcutRow[]
  readonly panelInfo?: PanelInfo
  readonly sessions?: SessionListShape
  readonly locale?: 'zh' | 'en'
  readonly canStartSession?: boolean
  readonly collapsed?: boolean
  readonly width?: number
  readonly drawer?: boolean
  readonly animating?: boolean
  readonly userInitial?: string
  readonly props?: Partial<SidebarRootProps>
  readonly platform?: {
    readonly darwin?: boolean
    readonly desktop?: boolean
    readonly windowsTitlebar?: boolean
    readonly fullscreen?: boolean
  }
}

export const DEFAULT_PANELS: readonly PanelMetadata[] = [
  { id: 'plugins', order: 0, label: '插件' },
  { id: 'dsh-calendar', order: 10, label: '日历' },
  { id: 'dsh-mail', order: 20, label: '邮件' },
  { id: 'matter', order: 30, label: 'Matter' },
]

export const DEFAULT_SHORTCUTS: readonly ShortcutRow[] = [
  { id: 'sidebar.left.toggle', keys: ['⌘', 'B'], aria: 'Meta+B' },
  { id: 'session.new', keys: ['⌘', 'N'], aria: 'Meta+N' },
]

export const EMPTY_BOTS: BotsStoreState = {
  status: 'ready',
  snapshot: { revision: 1, generatedAt: 0, bots: [] },
  workerRuns: [],
  refreshing: false,
}

function makeHook<State>(obs: Observable<State>): <Selected>(selector: (state: State) => Selected) => Selected {
  return function useHook<Selected>(selector: (state: State) => Selected): Selected {
    const snapshot = useSyncExternalStore(obs.subscribe, obs.getSnapshot, obs.getSnapshot)
    return selector(snapshot)
  }
}

export interface HarnessHandlers {
  openBotChat: (bot: BotSummaryDto) => Promise<ChatOpenResult>
  openWorker: (worker: WorkerRow) => WorkerOpenResult
  createBot: (name: string) => Promise<CreateBotResult>
}

function applyPlatform(platform: HarnessOptions['platform']): void {
  if (platform === undefined) return
  const root = document.documentElement
  if (platform.darwin === true) root.setAttribute('data-platform', 'darwin')
  else if (platform.desktop === true) root.setAttribute('data-platform', 'desktop')
  if (platform.windowsTitlebar === true) root.setAttribute('data-windows-titlebar', '')
  if (platform.fullscreen === true) root.setAttribute('data-fullscreen', '')
}

export async function createHarness(options: HarnessOptions = {}) {
  resetDocument()
  applyPlatform(options.platform)
  const container = document.createElement('div')
  container.setAttribute('data-test-shell', '')
  document.body.append(container)

  const bots = observable<BotsStoreState>(options.bots ?? EMPTY_BOTS)
  const panels = observable<readonly PanelMetadata[]>(options.panels ?? DEFAULT_PANELS)
  const pins = observable<readonly string[]>(options.pins ?? [])
  const entryActions = observable<boolean>(options.entryActions ?? true)
  const panelInfo = observable<PanelInfo>(options.panelInfo ?? { activePanelId: null })
  const sessions = observable<SessionListShape>(options.sessions ?? { ids: [], byId: {} })
  const shortcuts = observable<readonly ShortcutRow[]>(options.shortcuts ?? DEFAULT_SHORTCUTS)

  const calls = {
    startSession: [] as Array<string | undefined>,
    toggleSidebar: 0,
    selectPanel: [] as Array<string | null>,
    setPinned: [] as Array<[string, boolean]>,
    trackEntryClick: [] as EntryClickAttributes[],
    refreshBots: 0,
  }
  const handlers: HarnessHandlers = {
    openBotChat: async () => ({ ok: true }),
    openWorker: () => 'opened',
    createBot: async () => ({ ok: true }),
  }
  const slotCalls: SlotCall[] = []
  const factoryCalls: Array<{ name: string; owner: Record<string, unknown> }> = []
  let canStart = options.canStartSession ?? true
  const pages = { create: 0 }

  const t = createTranslator(options.locale === 'en' ? en : zh)

  const renderSlot: SidebarRootProps['renderSlot'] = (key, owner, opts) => {
    slotCalls.push({ key, owner, opts })
    const fallback = opts?.fallback
    switch (key) {
      case 'sidebar.brand.mark':
        return fallback ?? <span data-testid="brand-mark-occupant">mark</span>
      case 'sidebar.brand.name':
        return fallback ?? <span data-testid="brand-name-occupant">name</span>
      case 'sidebar.toggle.badge':
        return <span data-testid="toggle-badge">!</span>
      case 'sidebar.session.action':
        return <span data-slot-hoc="sidebar.session.action" data-wide={String(owner.wide)}>{opts?.children}</span>
      case 'sidebar.workspaces':
        return <div data-testid="workspaces-slot" data-wide={String(owner.wide)} data-workspaces-slot="">workspaces</div>
      case 'sidebar.settings':
        return (
          <button type="button" data-testid="settings-slot" data-wide={String(owner.wide)}>
            {owner.wide === true ? 'Settings wide' : 'Settings rail'}
          </button>
        )
      case 'sidebar.footer.action':
        return <button type="button" data-testid="footer-action" data-wide={String(owner.wide)}>Footer</button>
      case 'sidebar.panellist.actions': {
        const entries = (owner.entries as readonly { id: string; label: string; pinned: boolean; active?: boolean }[] | undefined) ?? []
        const onOpen = owner.onOpen as ((id: string) => void) | undefined
        const onDismiss = owner.onDismiss as (() => void) | undefined
        return (
          <div data-testid="more-actions">
            {entries.map(entry => (
              <span key={entry.id} data-more-entry={entry.id} data-pinned={String(entry.pinned)} data-active={String(entry.active === true)}>
                {entry.label}
              </span>
            ))}
            <button
              type="button"
              role="menuitem"
              data-testid="more-open-first"
              onClick={() => {
                const first = entries[0]
                if (first !== undefined) onOpen?.(first.id)
              }}
            >
              Open first
            </button>
            <button
              type="button"
              role="menuitem"
              data-testid="more-dismiss"
              onClick={() => { onDismiss?.() }}
            >
              Dismiss
            </button>
          </div>
        )
      }
      default:
        return null
    }
  }

  const renderFactorySlot: SidebarRootProps['renderFactorySlot'] = (name, owner) => {
    factoryCalls.push({ name, owner })
    if (name === 'sidebar.panel.icon') {
      return (
        <span data-testid={`panel-icon-${String(owner.id)}`} data-active={String(owner.active === true)}>
          {String(owner.id)}
        </span>
      )
    }
    if (name === 'sidebar.panel.trailing') {
      return owner.id === 'dsh-calendar' ? <span data-testid="panel-trailing-dsh-calendar">3</span> : null
    }
    return null
  }

  const props: SidebarRootProps = {
    collapsed: options.collapsed ?? false,
    width: options.width ?? 280,
    drawer: options.drawer ?? false,
    animating: options.animating ?? false,
    startSession: (workspaceId) => { calls.startSession.push(workspaceId) },
    toggleSidebar: () => { calls.toggleSidebar += 1 },
    selectPanel: (id) => { calls.selectPanel.push(id) },
    setPinned: (id, pinned) => { calls.setPinned.push([id, pinned]) },
    trackEntryClick: (attributes) => { calls.trackEntryClick.push(attributes) },
    openBotChat: bot => handlers.openBotChat(bot),
    openWorker: worker => handlers.openWorker(worker),
    createBot: name => handlers.createBot(name),
    refreshBots: () => { calls.refreshBots += 1 },
    userInitial: options.userInitial ?? 'D',
    hooks: {
      panels,
      shortcuts,
      entryPins: { getSnapshot: () => pins.getSnapshot(), subscribe: listener => pins.subscribe(listener) },
      entryActions: { getSnapshot: () => entryActions.getSnapshot(), subscribe: listener => entryActions.subscribe(listener) },
      bots,
    },
    useBots: makeHook(bots),
    usePanels: makeHook(panels),
    useEntryPins: makeHook(pins),
    useEntryActions: makeHook(entryActions),
    usePanelInfo: makeHook(panelInfo),
    useSessions: makeHook(sessions),
    useShortcuts: makeHook(shortcuts),
    useRemoteAccess: action => action === 'session/create' ? canStart : false,
    t,
    renderSlot,
    renderFactorySlot,
    ...options.props,
  }

  const root: Root = createRoot(container)
  const render = async (next?: Partial<SidebarRootProps>): Promise<void> => {
    if (next !== undefined) Object.assign(props, next)
    await act(async () => { root.render(<SidebarRoot {...props} />) })
  }
  await render()

  const click = async (element: Element): Promise<void> => {
    await act(async () => { (element as HTMLElement).click() })
  }
  const key = async (element: Element | Document, keyName: string, init: KeyboardEventInit = {}): Promise<void> => {
    await act(async () => {
      element.dispatchEvent(new window.KeyboardEvent('keydown', { key: keyName, bubbles: true, cancelable: true, ...init }))
    })
  }
  const pointer = async (element: Element, type: string, clientX = 20, clientY = 20): Promise<void> => {
    await act(async () => {
      element.dispatchEvent(new window.PointerEvent(type, { bubbles: true, clientX, clientY }))
    })
  }
  const q = <T extends Element = HTMLElement>(selector: string, scope: ParentNode = document): T | null =>
    scope.querySelector<T>(selector)
  const qa = <T extends Element = HTMLElement>(selector: string, scope: ParentNode = document): T[] =>
    [...scope.querySelectorAll<T>(selector)]
  const lastSlot = (keyName: string): SlotCall | undefined =>
    [...slotCalls].reverse().find(call => call.key === keyName)

  return {
    root, container, props, render, click, key, pointer, q, qa, lastSlot, flush,
    observables: { bots, panels, pins, entryActions, panelInfo, sessions, shortcuts },
    calls, handlers, slotCalls, factoryCalls, pages,
    setBots: async (next: BotsStoreState): Promise<void> => { bots.set(next); await flush() },
    setPanels: async (next: readonly PanelMetadata[]): Promise<void> => { panels.set(next); await flush() },
    setPins: async (next: readonly string[]): Promise<void> => { pins.set(next); await flush() },
    setEntryActions: async (next: boolean): Promise<void> => { entryActions.set(next); await flush() },
    setPanelInfo: async (next: PanelInfo): Promise<void> => { panelInfo.set(next); await flush() },
    setSessions: async (next: SessionListShape): Promise<void> => { sessions.set(next); await flush() },
    setShortcuts: async (next: readonly ShortcutRow[]): Promise<void> => { shortcuts.set(next); await flush() },
    setCanStart: async (next: boolean): Promise<void> => { canStart = next; await render() },
    unmount: async (): Promise<void> => { await act(async () => { root.unmount() }); container.remove() },
  }
}

export type Harness = Awaited<ReturnType<typeof createHarness>>

export async function createLeadingHarness(options: {
  readonly locale?: 'zh' | 'en'
  readonly shortcuts?: readonly ShortcutRow[]
  readonly canStartSession?: boolean
  readonly platform?: HarnessOptions['platform']
} = {}) {
  resetDocument()
  applyPlatform(options.platform)
  const container = document.createElement('div')
  document.body.append(container)
  const shortcuts = observable<readonly ShortcutRow[]>(options.shortcuts ?? DEFAULT_SHORTCUTS)
  const t = createTranslator(options.locale === 'en' ? en : zh)
  const calls = { toggle: 0, start: 0, track: [] as EntryClickAttributes[] }
  const canStart = options.canStartSession ?? true
  const props = {
    toggleSidebar: () => { calls.toggle += 1 },
    startSession: () => { calls.start += 1 },
    trackEntryClick: (attributes: EntryClickAttributes) => { calls.track.push(attributes) },
    useRemoteAccess: (action: string) => action === 'session/create' ? canStart : false,
    useShortcuts: makeHook(shortcuts),
    t,
  }
  const root = createRoot(container)
  await act(async () => { root.render(<HeaderLeadingControls {...props} />) })
  const q = <T extends Element = HTMLElement>(selector: string, scope: ParentNode = document): T | null =>
    scope.querySelector<T>(selector)
  const qa = <T extends Element = HTMLElement>(selector: string, scope: ParentNode = document): T[] =>
    [...scope.querySelectorAll<T>(selector)]
  return {
    container, root, calls, shortcuts, q, qa,
    click: async (element: Element) => { await act(async () => { (element as HTMLElement).click() }) },
    key: async (element: Element, keyName: string) => {
      await act(async () => {
        element.dispatchEvent(new window.KeyboardEvent('keydown', { key: keyName, bubbles: true, cancelable: true }))
      })
    },
    unmount: async () => { await act(async () => { root.unmount() }); container.remove() },
  }
}
