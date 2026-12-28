/**
 * Two-column sidebar fork (`@matter/ui-sidebar-two-column`, forked from
 * `@deepseek-ai/dsh-client-ui-sidebar` 0.4.0-rc.1).
 *
 * Registers the sidebar shell occupant (56px rail + list column) under the same
 * official `sidebar` slot and child declarations as the official package, adds
 * the fork-only keyed child `sidebar.rail.list` so a feature plugin can fill the
 * list column for its rail entry, and registers `shell.leading`. When the
 * official package is loaded alongside (e.g. `DSH_BOTS_SIDEBAR_SHELL=official`
 * flips both bundle rows), the occupied `sidebar` declaration makes this fork a
 * no-op so the official single-column shell stays untouched.
 */
import { PanelIcon, PanelTrailing } from './PanelIcon.tsx'
import { HeaderLeadingControls } from './HeaderLeadingControls.tsx'
import { SidebarRoot } from './SidebarRoot.tsx'
import { de, en, es, fr, ja, pt, ru, zh } from './locales.ts'
import { createPanelPins } from './panel-pins.ts'
import type { PanelMetadata, ShortcutRow } from './types.ts'

export { SidebarRoot, CONVERSATION_ENTRY_ID, RAIL_ENTRY_IDS } from './SidebarRoot.tsx'
export type { SidebarRootProps } from './types.ts'
export type { SidebarKey } from './locales.ts'

/** The section occupant receives the scroller hook from each render's hookContext. */
const SIDEBAR_SECTION_INJECT = {
  hooks: { sectionScroller: (_standard: unknown, { useSectionScroller }: { useSectionScroller: unknown }) => useSectionScroller },
}

/** Dictionary namespace owned by the fork's shell. */
const NS = 'sidebar'

interface Observable<T> {
  getSnapshot(): T
  subscribe(listener: () => void): () => void
}

interface SlotEntryLike {
  readonly options: Record<string, unknown>
}

interface SlotsLike {
  inject(key: string, callback: () => unknown): () => void
  register(options: Record<string, unknown>, component: unknown): () => void
  registerFactory(options: Record<string, unknown>, component: unknown): () => void
  entries(slot: string): readonly SlotEntryLike[]
  entriesOfSlot(slot: string): readonly SlotEntryLike[]
  subscribe(slot: string, listener: () => void): () => void
}

interface LocaleLike {
  register(ns: string, banks: Record<string, Record<string, string>>): () => void
  bind(ns: string): (key: string, params?: Readonly<Record<string, string | number>>) => string
  subscribe(listener: () => void): () => void
}

interface LayoutLike {
  toggleSidebar(): void
  selectPanel(id: string | null): void
}

interface WorkspaceNavigationLike {
  startSession(workspaceId?: string): void
}

interface ClientContext {
  slots: SlotsLike
  locale: LocaleLike
  layout: LayoutLike
  uiWorkspace?: WorkspaceNavigationLike
  shortcuts?: { catalog?: Observable<readonly ShortcutRow[]> }
  effect(fn: () => (() => void) | void, label?: string): void
}

/** Resolve the browser storage backing the fork pin list; unavailable storage yields undefined. */
function panelPinStorage(): Pick<Storage, 'getItem' | 'setItem'> | undefined {
  try {
    return typeof globalThis.localStorage === 'undefined' ? undefined : globalThis.localStorage
  } catch {
    return undefined
  }
}

function createObservable<T>(initial: T): Observable<T> & { set(next: T): void } {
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

function resolveLabel(raw: unknown, id: string): string {
  const resolved = typeof raw === 'function' ? (raw as () => unknown)() : raw
  return typeof resolved === 'string' && resolved !== '' ? resolved : id
}

/** Services required by the sidebar fork (same list as the official shell). */
export const inject = ['slots', 'layout', 'uiWorkspace', 'locale', 'shortcuts']

/**
 * Register the two-column sidebar shell.
 * @param ctx - Client root context.
 */
export function apply(ctx: ClientContext): void {
  const effectOwner = ctx
  ctx.effect(() => effectOwner.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'ui-sidebar-two-column: dictionaries')
  const panels = createObservable<readonly PanelMetadata[]>([])
  const syncPanels = (): void => {
    const next = ctx.slots.entriesOfSlot('sidebar.panellist').map(({ options }) => {
      const id = typeof options.id === 'string' ? options.id : String(options.id ?? '')
      return { id, order: typeof options.order === 'number' ? options.order : 0, label: resolveLabel(options.label, id) }
    }).sort((left, right) => left.order - right.order)
    const previous = panels.getSnapshot()
    if (previous.length === next.length && previous.every((panel, index) => {
      const candidate = next[index]
      return candidate !== undefined && panel.id === candidate.id && panel.order === candidate.order && panel.label === candidate.label
    })) return
    panels.set(next)
  }
  ctx.effect(() => ctx.slots.subscribe('sidebar.panellist', syncPanels), 'ui-sidebar-two-column: panel entries')
  ctx.effect(() => ctx.locale.subscribe(syncPanels), 'ui-sidebar-two-column: panel labels')
  const panelPins = createPanelPins(panelPinStorage())
  const entryActions: Observable<boolean> = {
    getSnapshot: () => ctx.slots.entriesOfSlot('sidebar.panellist.actions').length > 0,
    subscribe: (listener) => ctx.slots.subscribe('sidebar.panellist.actions', listener),
  }
  const workspace = ctx.uiWorkspace ?? (ctx as unknown as { get?: (name: string) => unknown }).get?.('uiWorkspace') as WorkspaceNavigationLike | undefined
  const shortcuts = ctx.shortcuts?.catalog ?? { getSnapshot: () => [], subscribe: () => () => {} }

  const injectProps = (): Record<string, unknown> => ({
    startSession: (workspaceId?: string) => { workspace?.startSession(workspaceId) },
    toggleSidebar: () => { ctx.layout.toggleSidebar() },
    selectPanel: (id: string | null) => { ctx.layout.selectPanel(id) },
    setPinned: panelPins.setPinned,
    // Optional service: read through `ctx.get` like the official shell (not declared in `inject`).
    trackEntryClick: (attributes: unknown) => { (ctx as unknown as { get?: (name: string) => { track?(event: string, attributes: unknown): void } | undefined }).get?.('productAnalytics')?.track?.('sidebar_menu_click', attributes) },
    hooks: { panels, shortcuts, entryPins: panelPins.pinned, entryActions },
  })
  ctx.slots.inject('sidebar', function* () {
    // A live occupant (the official ui-sidebar or another fork) already owns the
    // sidebar declaration: stay passive so the `official` fallback stays untouched.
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
      locale: NS,
      children: {
        'sidebar.brand.mark': { kind: 'single', scope: 'root' },
        'sidebar.brand.name': { kind: 'single', scope: 'root' },
        'sidebar.toggle.badge': { kind: 'single', scope: 'root' },
        'sidebar.panellist.actions': { kind: 'list', scope: 'root' },
        'sidebar.workspaces': { kind: 'single', scope: 'root', inject: SIDEBAR_SECTION_INJECT },
        'sidebar.settings': { kind: 'single', scope: 'root' },
        'sidebar.footer.action': { kind: 'list', scope: 'root' },
        'sidebar.session.action': { kind: 'hoc', scope: 'root' },
        'sidebar.rail.list': { kind: 'keyed', scope: 'root' },
      },
      inject: injectProps,
    }, SidebarRoot)
  })
  ctx.slots.inject('shell.leading', () => ctx.slots.register({
    name: 'shell.leading',
    locale: NS,
    inject: injectProps,
  }, HeaderLeadingControls))
  syncPanels()
}
