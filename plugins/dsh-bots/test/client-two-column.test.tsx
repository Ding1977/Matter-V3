/** R6/B1 two-column sidebar fork tests: rail + list column with pinned panels, neutral list fallback, workspace seat persistence, collapse, drawer, and fork registration. */
import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { act, createRoot, resetDocument, useSyncExternalStore, observable, type Observable } from './client-dom.ts'
import {
  SidebarRoot, CONVERSATION_ENTRY_ID, RAIL_ENTRY_IDS,
} from '../fork/ui-sidebar/src/client/SidebarRoot.tsx'
import type { SidebarRootProps } from '../fork/ui-sidebar/src/client/types.ts'
import { createTranslator, zh, en } from '../fork/ui-sidebar/src/client/locales.ts'

const handles: Array<{ unmount(): Promise<void> }> = []
function track<T extends { unmount(): Promise<void> }>(h: T): T { handles.push(h); return h }
afterEach(async () => { for (const h of handles.splice(0).reverse()) await h.unmount() })

type PanelMeta = { readonly id: string; readonly order: number; readonly label: string }

const PANELS: readonly PanelMeta[] = [
  { id: 'plugins', order: 0, label: '插件' },
  { id: 'workspace-hub', order: 5, label: '主页' },
  { id: 'agent-channels', order: 6, label: 'Agent Channels' },
  { id: 'dsh-calendar', order: 40, label: '日历' },
  { id: 'dsh-bots', order: 12, label: 'Bots' },
  { id: 'matter-issues', order: 15, label: '工单' },
  { id: 'matter-projects', order: 16, label: '项目' },
  { id: 'matter-docs', order: 17, label: '文档' },
  { id: 'schedules', order: 10, label: '自动化任务' },
  { id: 'dsh-mail', order: 40, label: '邮件' },
]

const SHORTCUTS = [
  { id: 'sidebar.left.toggle', keys: ['⌘', 'B'], aria: 'Meta+B' },
  { id: 'session.new', keys: ['⌘', 'N'], aria: 'Meta+N' },
]

function hookOf<T>(obs: Observable<T>) {
  return function useHook<Selected>(selector: (state: T) => Selected): Selected {
    const snapshot = useSyncExternalStore(obs.subscribe, obs.getSnapshot, obs.getSnapshot)
    return selector(snapshot)
  }
}

async function mountFork(options: {
  readonly collapsed?: boolean
  readonly drawer?: boolean
  readonly activePanelId?: string | null
  readonly locale?: 'zh' | 'en'
  readonly withRailListEntry?: boolean
  readonly withWorkspaces?: boolean
  readonly pinned?: readonly string[]
  readonly withEntryActions?: boolean
} = {}) {
  resetDocument()
  const container = document.createElement('div')
  document.body.append(container)
  const panels = observable<readonly PanelMeta[]>(PANELS)
  const active = observable<{ activePanelId: string | null }>({ activePanelId: options.activePanelId ?? null })
  const pins = observable<readonly string[]>(options.pinned ?? [])
  const entryActions = observable<boolean>(options.withEntryActions ?? false)
  const shortcuts = observable<readonly { id: string; keys: readonly string[] }[]>(SHORTCUTS)
  const calls = { toggle: 0, select: [] as Array<string | null>, start: 0, pin: [] as Array<[string, boolean]>, track: [] as unknown[] }
  const moreEntries: Array<{ id: string; label: string; pinned: boolean; active?: boolean }> = []
  const renderSlot = (key: string, owner: Record<string, unknown>, opts?: { fallback?: unknown; entryKey?: string; hookContext?: unknown; children?: React.ReactNode }) => {
    if (key === 'sidebar.workspaces') {
      if (options.withWorkspaces === false) return opts?.fallback ?? null
      return <div data-testid="workspaces-slot" data-wide={String(owner.wide)} data-collapsed={String(owner.collapsed)}>workspaces</div>
    }
    if (key === 'sidebar.rail.list') {
      // Keyed slot dispatch: only the registered `dsh-bots` key has an entry; other keys render the owner fallback.
      if (options.withRailListEntry !== false && opts?.entryKey === 'dsh-bots') {
        return <div data-testid="rail-list-bots" data-wide={String(owner.wide)}>bots rail list</div>
      }
      return opts?.fallback ?? null
    }
    if (key === 'sidebar.settings') return <button type="button" data-testid="settings-slot" data-wide={String(owner.wide)}>settings</button>
    if (key === 'sidebar.brand.mark') return <span data-testid="brand-mark">mark</span>
    if (key === 'sidebar.brand.name') return <span data-testid="brand-name">name</span>
    if (key === 'sidebar.session.action') return <span data-testid="session-action" data-wide={String(owner.wide)}>{opts?.children}</span>
    if (key === 'sidebar.panellist.actions') {
      // Mirror the official `EntryMenuContent` row contract: the More menu lists only entries whose `pinned` is false,
      // and a row's pin button calls `onPinnedChange(id, true)` then dismisses the menu.
      const entries = (owner.entries ?? []) as readonly { id: string; label: string; pinned: boolean; active?: boolean }[]
      moreEntries.splice(0, moreEntries.length, ...entries)
      const onPinnedChange = owner.onPinnedChange as ((id: string, pinned: boolean) => void) | undefined
      const onDismiss = owner.onDismiss as (() => void) | undefined
      return (
        <div data-testid="more-actions">
          {entries.filter(entry => !entry.pinned).map(entry => (
            <button
              key={entry.id}
              type="button"
              data-more-row={entry.id}
              data-more-pinned="false"
              onClick={() => {
                onPinnedChange?.(entry.id, true)
                onDismiss?.()
              }}
            >
              {entry.label}
            </button>
          ))}
        </div>
      )
    }
    if (key === 'sidebar.footer.action') return null
    if (key === 'sidebar.toggle.badge') return null
    return null
  }
  const renderFactorySlot = (name: string, owner: Record<string, unknown>) => {
    if (name === 'sidebar.panel.icon') return <span data-testid={`icon-${String(owner.id)}`}>icon</span>
    if (name === 'sidebar.panel.trailing') return owner.id === 'dsh-bots' ? <span data-testid="trailing-bots">2</span> : null
    return null
  }
  const t = createTranslator(options.locale === 'en' ? en : zh)
  const props = {
    collapsed: options.collapsed ?? false,
    width: 280,
    drawer: options.drawer ?? false,
    animating: false,
    startSession: () => { calls.start += 1 },
    toggleSidebar: () => { calls.toggle += 1 },
    selectPanel: (id: string | null) => { calls.select.push(id); active.set({ activePanelId: id }) },
    setPinned: (id: string, p: boolean) => {
      calls.pin.push([id, p])
      // Mirrors `createPanelPins`: the fixed Plugins launcher is ignored.
      if (id === 'plugins') return
      const current = pins.getSnapshot()
      if (p && !current.includes(id)) pins.set([...current, id])
      if (!p && current.includes(id)) pins.set(current.filter(entry => entry !== id))
    },
    trackEntryClick: (a: unknown) => { calls.track.push(a) },
    usePanels: hookOf(panels),
    useEntryPins: hookOf(pins),
    useEntryActions: hookOf(entryActions),
    useShortcuts: hookOf(shortcuts),
    usePanelInfo: hookOf(active),
    useRemoteAccess: () => true,
    renderSlot,
    renderFactorySlot,
    t,
  } as never
  const root = createRoot(container)
  const render = async (next?: Partial<typeof props>) => {
    if (next !== undefined) Object.assign(props as object, next)
    await act(async () => { root.render(<SidebarRoot {...(props as SidebarRootProps)} />) })
  }
  await render()
  const q = <T extends Element = HTMLElement>(selector: string): T | null => container.querySelector<T>(selector)
  const qa = <T extends Element = HTMLElement>(selector: string): T[] => [...container.querySelectorAll<T>(selector)]
  // The More menu is portaled into document.body outside the sidebar container.
  const dq = <T extends Element = HTMLElement>(selector: string): T | null => document.body.querySelector<T>(selector)
  return {
    container, q, qa, dq, render, calls, active, pins, moreEntries,
    click: async (el: Element | null) => { assert.ok(el !== null); await act(async () => { (el as HTMLElement).click() }) },
    openMore: async () => {
      const more = q('[data-rail-more-button]')
      assert.ok(more !== null)
      await act(async () => { (more as HTMLElement).click() })
    },
    unmount: async () => { await act(async () => { root.unmount() }); container.remove() },
  }
}

test('two-column shell renders 56px rail, list column with workspaces pane, brand, new session, and settings', async () => {
  const h = track(await mountFork())
  const root = h.q('[data-two-column-root]')!
  assert.equal(root.getAttribute('data-two-column-wide'), 'true')
  assert.ok(h.q('[data-two-column-rail]') !== null)
  assert.ok(h.q('[data-two-column-list]') !== null)

  // Rail: Conversation + the six fixed lead entries in order, More when actions exist.
  const railIds = h.qa('[data-two-column-rail] [data-rail-entry]').map(el => el.getAttribute('data-rail-entry'))
  assert.deepEqual(railIds, [CONVERSATION_ENTRY_ID, ...RAIL_ENTRY_IDS])
  assert.deepEqual(railIds, [CONVERSATION_ENTRY_ID, 'dsh-bots', 'matter-issues', 'matter-projects', 'agent-channels', 'dsh-mail', 'dsh-calendar'])
  assert.equal(h.q('[data-rail-entry="plugins"]'), null)
  assert.equal(h.qa('[data-two-column-rail] [data-rail-panel-button]').length, 1 + RAIL_ENTRY_IDS.length)
  assert.equal(h.q('[data-rail-panel-unpin]'), null)

  // Conversation active by default: workspaces seat in list column; brand and new session present.
  assert.equal(h.q('[data-testid="workspaces-slot"]')?.getAttribute('data-wide'), 'true')
  assert.equal(h.q('[data-testid="workspaces-slot"]')?.getAttribute('data-collapsed'), 'false')
  assert.equal(h.q('[data-testid="brand-mark"]') !== null, true)
  assert.equal(h.q('[data-testid="brand-name"]') !== null, true)
  assert.equal(h.q('[data-testid="settings-slot"]')?.getAttribute('data-wide'), 'true')
  assert.equal(h.q('[data-conversation-pane]')?.hasAttribute('hidden'), false)

  // Clicking the Bots rail entry selects the main panel and shows the keyed rail list.
  await h.click(h.q('[data-rail-panel-button="dsh-bots"]'))
  assert.deepEqual(h.calls.select, ['dsh-bots'])
  assert.equal(h.q('[data-testid="rail-list-bots"]')?.getAttribute('data-wide'), 'true')
  assert.equal(h.q('[data-list-heading]')?.textContent, 'Bots')
  // Workspaces seat stays mounted (hidden) so the same instance never unmounts on rail switch.
  assert.equal(h.q('[data-testid="workspaces-slot"]') !== null, true)
  assert.equal(h.q('[data-conversation-pane]')?.hasAttribute('hidden'), true)
  assert.equal(h.q('[data-rail-entry="dsh-bots"]')?.getAttribute('data-active'), 'true')

  // The trailing badge rides the rail item.
  assert.equal(h.q('[data-rail-entry="dsh-bots"] [data-testid="trailing-bots"]') !== null, true)

  // An entry without a keyed rail list shows the neutral empty state, never the global panel-row list.
  await h.click(h.q('[data-rail-panel-button="matter-issues"]'))
  assert.deepEqual(h.calls.select, ['dsh-bots', 'matter-issues'])
  assert.equal(h.q('[data-panel-pane="matter-issues"]')?.getAttribute('data-panel-pane'), 'matter-issues')
  const empty = h.q('[data-panel-list-empty]')
  assert.ok(empty !== null)
  assert.equal(empty.getAttribute('role'), 'status')
  assert.match(empty.textContent ?? '', /暂无列表/)
  assert.match(empty.textContent ?? '', /没有自己的列表/)
  assert.equal(h.q('[data-panel-list]'), null)
  assert.equal(h.q('[data-panel-row]'), null)
  const paneText = h.q('[data-panel-pane="matter-issues"]')?.textContent ?? ''
  for (const label of ['插件', '模型网关', '主页', '文档', '成员', '团队', '自动化任务']) {
    assert.equal(paneText.includes(label), false, `list column must not list panel ${label}`)
  }

  // Conversation rail entry returns to workspaces (selectPanel(null)) and marks no panel.
  await h.click(h.q('[data-rail-panel-button="__conversation__"]'))
  assert.equal(h.calls.select.at(-1), null)
  assert.equal(h.q('[data-conversation-pane]')?.hasAttribute('hidden'), false)
})

test('pinned panels join the rail after the fixed entries in pin order, leave More, and provide an unpin action', async () => {
  const h = track(await mountFork({ withEntryActions: true, pinned: ['matter-docs', 'schedules'] }))

  // Fixed entries stay in RAIL_ENTRY_IDS order; user-pinned panels follow in pin order.
  const railIds = h.qa('[data-two-column-rail] [data-rail-entry]').map(el => el.getAttribute('data-rail-entry'))
  assert.deepEqual(railIds, [CONVERSATION_ENTRY_ID, ...RAIL_ENTRY_IDS, 'matter-docs', 'schedules'])
  assert.equal(h.q('[data-rail-entry="matter-docs"]')?.getAttribute('data-rail-pinned'), 'true')
  assert.equal(h.q('[data-rail-entry="dsh-bots"]')?.getAttribute('data-rail-pinned'), null)

  // Pinned panels carry `pinned: true` in the More entries (the official menu row skips them, so
  // the stub's `!pinned` rows omit them); unpinned panels stay listed in More.
  assert.equal(h.moreEntries.find(entry => entry.id === 'matter-docs')?.pinned, true)
  assert.equal(h.moreEntries.find(entry => entry.id === 'schedules')?.pinned, true)
  assert.equal(h.moreEntries.find(entry => entry.id === 'plugins')?.pinned, false)
  assert.equal(h.moreEntries.find(entry => entry.id === 'workspace-hub')?.pinned, false)
  assert.deepEqual(h.moreEntries.filter(entry => entry.pinned).map(entry => entry.id).sort(), [...RAIL_ENTRY_IDS, 'matter-docs', 'schedules'].sort())
  await h.openMore()
  assert.equal(h.dq('[data-more-row="matter-docs"]'), null)
  assert.equal(h.dq('[data-more-row="schedules"]'), null)
  assert.notEqual(h.dq('[data-more-row="plugins"]'), null)
  await h.openMore()

  // User-pinned rows carry an unpin action (fork `panels.unpin` copy); fixed rows and Conversation never do.
  for (const id of [CONVERSATION_ENTRY_ID, ...RAIL_ENTRY_IDS]) {
    assert.equal(h.q(`[data-rail-entry="${id}"] [data-rail-panel-unpin]`), null, `${id} is fixed and cannot be unpinned`)
  }
  const unpinDocs = h.q('[data-rail-entry="matter-docs"] [data-rail-panel-unpin]')
  assert.ok(unpinDocs !== null)
  assert.equal(unpinDocs.getAttribute('aria-label'), '从侧边栏取消固定文档')
  await h.click(unpinDocs)
  assert.deepEqual(h.calls.pin.at(-1), ['matter-docs', false])
  assert.equal(h.q('[data-rail-entry="matter-docs"]'), null)
  await h.openMore()
  assert.notEqual(h.dq('[data-more-row="matter-docs"]'), null)
  await h.openMore()
  const railAfterUnpin = h.qa('[data-two-column-rail] [data-rail-entry]').map(el => el.getAttribute('data-rail-entry'))
  assert.deepEqual(railAfterUnpin, [CONVERSATION_ENTRY_ID, ...RAIL_ENTRY_IDS, 'schedules'])
})

test('pinning from the More menu adds the panel to the rail; the fixed Plugins entry cannot be pinned', async () => {
  const h = track(await mountFork({ withEntryActions: true }))
  const before = h.qa('[data-two-column-rail] [data-rail-entry]').map(el => el.getAttribute('data-rail-entry'))
  assert.deepEqual(before, [CONVERSATION_ENTRY_ID, ...RAIL_ENTRY_IDS])

  // The More row for 文档 pins it: the menu closes, the rail gains the icon button, and More drops the row.
  await h.openMore()
  await h.click(h.dq('[data-more-row="matter-docs"]'))
  assert.deepEqual(h.calls.pin.at(-1), ['matter-docs', true])
  assert.equal(h.dq('[data-more-row="matter-docs"]'), null)
  const after = h.qa('[data-two-column-rail] [data-rail-entry]').map(el => el.getAttribute('data-rail-entry'))
  assert.deepEqual(after, [CONVERSATION_ENTRY_ID, ...RAIL_ENTRY_IDS, 'matter-docs'])
  assert.ok(h.q('[data-rail-panel-button="matter-docs"]') !== null)
  assert.equal(h.q('[data-rail-entry="matter-docs"] [data-rail-panel-unpin]')?.getAttribute('aria-label'), '从侧边栏取消固定文档')
  await h.openMore()
  assert.equal(h.dq('[data-more-row="matter-docs"]'), null)

  // Pinning another panel appends after it; the fixed Plugins launcher ignores pinning and stays in More.
  await h.click(h.dq('[data-more-row="schedules"]'))
  await h.openMore()
  await h.click(h.dq('[data-more-row="plugins"]'))
  assert.deepEqual(h.calls.pin.at(-1), ['plugins', true])
  const rail2 = h.qa('[data-two-column-rail] [data-rail-entry]').map(el => el.getAttribute('data-rail-entry'))
  assert.deepEqual(rail2, [CONVERSATION_ENTRY_ID, ...RAIL_ENTRY_IDS, 'matter-docs', 'schedules'])
  assert.equal(rail2.filter(id => id === 'matter-docs').length, 1)
  await h.openMore()
  assert.notEqual(h.dq('[data-more-row="plugins"]'), null)
})

test('a pinned id whose panel is no longer registered stays stored but leaves the rail', async () => {
  const h = track(await mountFork({ withEntryActions: true, pinned: ['matter-docs', 'ghost-panel'] }))
  const railIds = h.qa('[data-two-column-rail] [data-rail-entry]').map(el => el.getAttribute('data-rail-entry'))
  assert.deepEqual(railIds, [CONVERSATION_ENTRY_ID, ...RAIL_ENTRY_IDS, 'matter-docs'])
  assert.equal(h.q('[data-rail-panel-button="ghost-panel"]'), null)
})

test('two-column shell collapse keeps only the 56px rail and footer seats; drawer keeps two columns', async () => {
  const collapsed = track(await mountFork({ collapsed: true, pinned: ['matter-docs'] }))
  assert.ok(collapsed.q('[data-two-column-rail-only]') !== null)
  assert.equal(collapsed.q('[data-two-column-list]'), null)
  assert.equal(collapsed.q('[data-testid="workspaces-slot"]'), null)
  const railIds = collapsed.qa('[data-two-column-rail] [data-rail-entry]').map(el => el.getAttribute('data-rail-entry'))
  assert.deepEqual(railIds, [CONVERSATION_ENTRY_ID, ...RAIL_ENTRY_IDS, 'matter-docs'])
  assert.equal(collapsed.q('[data-testid="settings-slot"]')?.getAttribute('data-wide'), 'false')
  await collapsed.click(collapsed.q('[data-sidebar-toggle]'))
  assert.equal(collapsed.calls.toggle, 1)

  const drawer = track(await mountFork({ drawer: true, activePanelId: 'dsh-bots' }))
  assert.ok(drawer.q('[data-two-column-rail]') !== null)
  assert.ok(drawer.q('[data-two-column-list]') !== null)
  assert.equal(drawer.q('[data-two-column-root]')?.getAttribute('role'), 'dialog')
  assert.equal(drawer.q('[data-two-column-root]')?.getAttribute('aria-modal'), 'true')
  assert.equal(drawer.q('[data-testid="rail-list-bots"]') !== null, true)

  // Missing keyed rail-list entry falls back to the neutral empty state (never the panel list).
  const fallback = track(await mountFork({ activePanelId: 'dsh-bots', withRailListEntry: false }))
  assert.equal(fallback.q('[data-testid="rail-list-bots"]'), null)
  assert.equal(fallback.q('[data-panel-list]'), null)
  assert.ok(fallback.q('[data-panel-list-empty]') !== null)
  assert.equal(fallback.q('[data-panel-list-empty]')?.getAttribute('role'), 'status')
})

test('two-column shell English copy and rail More menu appear only when actions are registered', async () => {
  const enView = track(await mountFork({ locale: 'en', activePanelId: 'matter-issues' }))
  const railLabel = enView.q('[data-two-column-rail]')?.getAttribute('aria-label')
  assert.equal(railLabel, 'Global navigation')
  assert.equal(enView.q('[data-rail-panel-button="__conversation__"]')?.getAttribute('aria-label'), 'Conversation')
  assert.equal(enView.q('[data-rail-more-button]'), null)
  const emptyText = enView.q('[data-panel-list-empty]')?.textContent ?? ''
  assert.match(emptyText, /No list here/)
  assert.match(emptyText, /no list of its own/)
  assert.equal(/[\u3400-\u9fff]/.test(emptyText), false)

  const zhView = track(await mountFork())
  assert.equal(zhView.q('[data-two-column-rail]')?.getAttribute('aria-label'), '全局导航')
  assert.equal(zhView.q('[data-rail-panel-button="__conversation__"]')?.getAttribute('aria-label'), '对话')

  const enPinned = track(await mountFork({ locale: 'en', pinned: ['matter-docs'] }))
  assert.equal(enPinned.q('[data-rail-panel-button="matter-docs"]')?.getAttribute('aria-label'), '文档')
  assert.equal(enPinned.q('[data-rail-entry="matter-docs"] [data-rail-panel-unpin]')?.getAttribute('aria-label'), 'Unpin 文档 from sidebar')
})
