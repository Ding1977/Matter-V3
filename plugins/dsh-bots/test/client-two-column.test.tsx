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

/** Boolean view of a DOM query: a failed `assert.equal(node, null)` makes node:assert inspect the cyclic React fiber graph, which can exhaust memory. */
const found = (element: Element | null): boolean => element !== null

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
  readonly railOnly?: boolean
  readonly withWorkspaces?: boolean
  readonly pinned?: readonly string[]
  readonly withEntryActions?: boolean
  readonly darwin?: boolean
  readonly fullscreen?: boolean
} = {}) {
  resetDocument()
  if (options.darwin === true) document.documentElement.dataset.platform = 'darwin'
  if (options.fullscreen === true) document.documentElement.setAttribute('data-fullscreen', '')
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
    if (key === 'sidebar.footer.action') return <button type="button" data-testid="footer-action-slot" data-wide={String(owner.wide)}>footer</button>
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
    railOnly: options.railOnly ?? false,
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
  const render = async (next?: { railOnly?: boolean }) => {
    if (next !== undefined) Object.assign(props as unknown as Record<string, unknown>, next)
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
  assert.equal(found(h.q('[data-rail-entry="plugins"]')), false)
  assert.equal(h.qa('[data-two-column-rail] [data-rail-panel-button]').length, 1 + RAIL_ENTRY_IDS.length)
  assert.equal(found(h.q('[data-rail-panel-unpin]')), false)

  // Conversation active by default: workspaces seat in list column; brand and new session present.
  assert.equal(h.q('[data-testid="workspaces-slot"]')?.getAttribute('data-wide'), 'true')
  assert.equal(h.q('[data-testid="workspaces-slot"]')?.getAttribute('data-collapsed'), 'false')
  assert.equal(found(h.q('[data-testid="brand-mark"]')), true)
  assert.equal(found(h.q('[data-testid="brand-name"]')), true)
  // Account/settings launcher lives in the rail footer (collapsed 36×36 avatar form), never in the list column.
  const rail = h.q('[data-two-column-rail]')!
  const list = h.q('[data-two-column-list]')!
  assert.equal(h.qa('[data-testid="settings-slot"]').length, 1)
  assert.equal(h.q('[data-testid="settings-slot"]')?.getAttribute('data-wide'), 'false')
  assert.equal(rail.querySelector('[data-testid="settings-slot"]') !== null, true)
  assert.equal(list.querySelector('[data-testid="settings-slot"]'), null)
  const settingsArea = h.q('[data-testid="settings-slot"]')!.parentElement!
  assert.equal(settingsArea.closest('[data-rail-foot]') !== null, true)
  assert.equal(settingsArea.closest('[data-two-column-list]'), null)
  // Footer actions share the rail footer above settings (wide:false).
  assert.equal(h.qa('[data-testid="footer-action-slot"]').length, 1)
  assert.equal(h.q('[data-testid="footer-action-slot"]')?.getAttribute('data-wide'), 'false')
  assert.equal(rail.querySelector('[data-testid="footer-action-slot"]') !== null, true)
  assert.equal(list.querySelector('[data-testid="footer-action-slot"]'), null)
  const footerAction = h.q('[data-testid="footer-action-slot"]')!
  assert.equal(footerAction.closest('[data-rail-foot]') !== null, true)
  assert.equal(footerAction.compareDocumentPosition(settingsArea) & Node.DOCUMENT_POSITION_FOLLOWING, Node.DOCUMENT_POSITION_FOLLOWING)
  // The list column no longer renders a footer area at all.
  assert.equal(found(list.querySelector('[data-rail-foot]')), false)
  assert.equal(h.q('[data-conversation-pane]')?.hasAttribute('hidden'), false)

  // Clicking the Bots rail entry selects the main panel and shows the keyed rail list.
  await h.click(h.q('[data-rail-panel-button="dsh-bots"]'))
  assert.deepEqual(h.calls.select, ['dsh-bots'])
  assert.equal(h.q('[data-testid="rail-list-bots"]')?.getAttribute('data-wide'), 'true')
  assert.equal(h.q('[data-list-heading]')?.textContent, 'Bots')
  // Non-conversation destinations do not show the brand block or New Session row in the list column.
  assert.equal(found(h.q('[data-sidebar-brand-row]')), false)
  assert.equal(found(h.q('[data-testid="brand-mark"]')), false)
  assert.equal(found(h.q('[data-testid="brand-name"]')), false)
  assert.equal(found(h.q('[data-sidebar-new-session-row]')), false)
  assert.equal(found(h.q('[data-testid="session-action"]')), false)
  // Workspaces seat stays mounted (hidden) so the same instance never unmounts on rail switch.
  assert.equal(found(h.q('[data-testid="workspaces-slot"]')), true)
  assert.equal(h.q('[data-conversation-pane]')?.hasAttribute('hidden'), true)
  assert.equal(h.q('[data-rail-entry="dsh-bots"]')?.getAttribute('data-active'), 'true')

  // The trailing badge rides the rail item.
  assert.equal(found(h.q('[data-rail-entry="dsh-bots"] [data-testid="trailing-bots"]')), true)

  // An entry without a keyed rail list has no secondary list: the frame sizes the column to the 56px
  // rail and passes `railOnly`; the shell then renders the rail only (no list column, no empty state).
  await h.click(h.q('[data-rail-panel-button="matter-issues"]'))
  assert.deepEqual(h.calls.select, ['dsh-bots', 'matter-issues'])
  await h.render({ railOnly: true })
  assert.equal(h.q('[data-two-column-root]')?.getAttribute('data-two-column-rail-only'), 'true')
  assert.equal(h.q('[data-two-column-root]')?.getAttribute('data-two-column-wide'), 'false')
  assert.ok(h.q('[data-two-column-rail]') !== null)
  assert.equal(found(h.q('[data-two-column-list]')), false)
  assert.equal(found(h.q('[data-panel-list-empty]')), false)
  assert.equal(found(h.q('[data-sidebar-brand-row]')), false)
  assert.equal(found(h.q('[data-sidebar-new-session-row]')), false)
  assert.equal(found(h.q('[data-testid="workspaces-slot"]')), false)
  // The rail stays fully interactive: the selected entry is marked active, New Session and settings remain.
  assert.equal(h.q('[data-rail-entry="matter-issues"]')?.getAttribute('data-active'), 'true')
  assert.equal(h.q('[data-testid="settings-slot"]')?.getAttribute('data-wide'), 'false')
  assert.equal(found(h.q('[data-testid="session-action"]')), true)
  assert.equal(h.q('[data-testid="session-action"]')?.getAttribute('data-wide'), 'false')
  const railText = h.q('[data-two-column-rail]')?.textContent ?? ''
  for (const label of ['插件', '模型网关', '主页', '文档', '成员', '团队', '自动化任务']) {
    assert.equal(railText.includes(label), false, `rail-only layout must not list panel ${label}`)
  }
  // Back to a two-column entry restores the list column.
  await h.render({ railOnly: false })
  assert.equal(h.q('[data-two-column-root]')?.getAttribute('data-two-column-rail-only'), null)
  assert.ok(h.q('[data-two-column-list]') !== null)
  await h.click(h.q('[data-rail-panel-button="dsh-bots"]'))

  // Conversation rail entry returns to workspaces (selectPanel(null)) and marks no panel.
  await h.click(h.q('[data-rail-panel-button="__conversation__"]'))
  assert.equal(h.calls.select.at(-1), null)
  assert.equal(h.q('[data-conversation-pane]')?.hasAttribute('hidden'), false)
  // Back on Conversation, the brand row and New Session row return to the list column.
  assert.equal(found(h.q('[data-sidebar-brand-row]')), true)
  assert.equal(found(h.q('[data-testid="brand-mark"]')), true)
  assert.equal(found(h.q('[data-testid="brand-name"]')), true)
  assert.equal(found(h.q('[data-sidebar-new-session-row]')), true)
  assert.equal(found(h.q('[data-testid="session-action"]')), true)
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
  assert.equal(found(h.dq('[data-more-row="matter-docs"]')), false)
  assert.equal(found(h.dq('[data-more-row="schedules"]')), false)
  assert.equal(found(h.dq('[data-more-row="plugins"]')), true)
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
  assert.equal(found(h.q('[data-rail-entry="matter-docs"]')), false)
  await h.openMore()
  assert.equal(found(h.dq('[data-more-row="matter-docs"]')), true)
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
  assert.equal(found(h.dq('[data-more-row="matter-docs"]')), false)
  const after = h.qa('[data-two-column-rail] [data-rail-entry]').map(el => el.getAttribute('data-rail-entry'))
  assert.deepEqual(after, [CONVERSATION_ENTRY_ID, ...RAIL_ENTRY_IDS, 'matter-docs'])
  assert.ok(h.q('[data-rail-panel-button="matter-docs"]') !== null)
  assert.equal(h.q('[data-rail-entry="matter-docs"] [data-rail-panel-unpin]')?.getAttribute('aria-label'), '从侧边栏取消固定文档')
  await h.openMore()
  assert.equal(found(h.dq('[data-more-row="matter-docs"]')), false)

  // Pinning another panel appends after it; the fixed Plugins launcher ignores pinning and stays in More.
  await h.click(h.dq('[data-more-row="schedules"]'))
  await h.openMore()
  await h.click(h.dq('[data-more-row="plugins"]'))
  assert.deepEqual(h.calls.pin.at(-1), ['plugins', true])
  const rail2 = h.qa('[data-two-column-rail] [data-rail-entry]').map(el => el.getAttribute('data-rail-entry'))
  assert.deepEqual(rail2, [CONVERSATION_ENTRY_ID, ...RAIL_ENTRY_IDS, 'matter-docs', 'schedules'])
  assert.equal(rail2.filter(id => id === 'matter-docs').length, 1)
  await h.openMore()
  assert.equal(found(h.dq('[data-more-row="plugins"]')), true)
})

test('a pinned id whose panel is no longer registered stays stored but leaves the rail', async () => {
  const h = track(await mountFork({ withEntryActions: true, pinned: ['matter-docs', 'ghost-panel'] }))
  const railIds = h.qa('[data-two-column-rail] [data-rail-entry]').map(el => el.getAttribute('data-rail-entry'))
  assert.deepEqual(railIds, [CONVERSATION_ENTRY_ID, ...RAIL_ENTRY_IDS, 'matter-docs'])
  assert.equal(found(h.q('[data-rail-panel-button="ghost-panel"]')), false)
})

test('rail places More directly after the last rail icon and the account footer at the bottom', async () => {
  const h = track(await mountFork({ withEntryActions: true }))
  const entries = h.qa('[data-two-column-rail] [data-rail-entry]')
  const lastEntry = entries.at(-1)!
  const more = h.q('[data-two-column-rail] [data-rail-more]')!
  const moreButton = h.q('[data-two-column-rail] [data-rail-more-button]')!
  const foot = h.q('[data-two-column-rail] [data-rail-foot]')!
  const spacer = more.nextElementSibling!
  assert.ok(more !== null && foot !== null)
  // More follows the last icon in DOM order (and precedes the flex spacer and footer).
  const follows = (first: Element, second: Element): boolean =>
    (first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
  assert.equal(follows(lastEntry, more), true)
  assert.equal(follows(more, foot), true)
  assert.equal(follows(spacer, foot), true)
  assert.equal(more.querySelector('[data-rail-more-button]') !== null, true)
  assert.equal(spacer.contains(moreButton), false)
  // Nothing sits between the last rail entry and More.
  assert.equal(lastEntry.nextElementSibling, more)
  // Footer holds footer actions then the account launcher, both above no list-column copy.
  const footChildren = [...foot.children]
  assert.equal(footChildren[0]?.querySelector('[data-testid="footer-action-slot"]') !== null, true)
  assert.equal(footChildren[1]?.querySelector('[data-testid="settings-slot"]') !== null, true)
  assert.equal(h.qa('[data-testid="settings-slot"]').length, 1)
  assert.equal(h.qa('[data-testid="footer-action-slot"]').length, 1)
  await h.openMore()
  assert.equal(h.q('[data-rail-more-button]')?.getAttribute('aria-expanded'), 'true')
})

test('two-column shell collapse keeps only the 56px rail and footer seats; drawer keeps two columns', async () => {
  const collapsed = track(await mountFork({ collapsed: true, pinned: ['matter-docs'], withEntryActions: true }))
  assert.ok(collapsed.q('[data-two-column-rail-only]') !== null)
  assert.equal(found(collapsed.q('[data-two-column-list]')), false)
  assert.equal(found(collapsed.q('[data-testid="workspaces-slot"]')), false)
  const railIds = collapsed.qa('[data-two-column-rail] [data-rail-entry]').map(el => el.getAttribute('data-rail-entry'))
  assert.deepEqual(railIds, [CONVERSATION_ENTRY_ID, ...RAIL_ENTRY_IDS, 'matter-docs'])
  assert.equal(collapsed.qa('[data-testid="settings-slot"]').length, 1)
  assert.equal(collapsed.q('[data-testid="settings-slot"]')?.getAttribute('data-wide'), 'false')
  assert.equal(collapsed.q('[data-two-column-rail] [data-rail-foot] [data-testid="settings-slot"]') !== null, true)
  // Collapsed rail keeps More glued to the last entry (New Session must not sit between them).
  const collapsedLast = collapsed.qa('[data-two-column-rail] [data-rail-entry]').at(-1)!
  const collapsedMore = collapsed.q('[data-two-column-rail] [data-rail-more]')!
  assert.equal(collapsedLast.nextElementSibling, collapsedMore)
  assert.ok(collapsedMore.nextElementSibling?.querySelector('[data-testid="session-action"]') !== null)
  await collapsed.click(collapsed.q('[data-sidebar-toggle]'))
  assert.equal(collapsed.calls.toggle, 1)

  const drawer = track(await mountFork({ drawer: true, activePanelId: 'dsh-bots' }))
  assert.ok(drawer.q('[data-two-column-rail]') !== null)
  assert.ok(drawer.q('[data-two-column-list]') !== null)
  assert.equal(drawer.q('[data-two-column-root]')?.getAttribute('role'), 'dialog')
  assert.equal(drawer.q('[data-two-column-root]')?.getAttribute('aria-modal'), 'true')
  assert.equal(found(drawer.q('[data-testid="rail-list-bots"]')), true)

  // No registered keyed list for the active entry: the frame supplies railOnly and the shell renders the
  // rail only (no list column, no A00 placeholder); with railOnly absent the list column has no fallback content.
  const railOnly = track(await mountFork({ activePanelId: 'matter-issues', railOnly: true }))
  assert.equal(railOnly.q('[data-two-column-root]')?.getAttribute('data-two-column-rail-only'), 'true')
  assert.equal(found(railOnly.q('[data-two-column-list]')), false)
  assert.equal(found(railOnly.q('[data-panel-list-empty]')), false)
  assert.equal(found(railOnly.q('[data-panel-pane]')), false)
  const fallback = track(await mountFork({ activePanelId: 'dsh-bots', withRailListEntry: false }))
  assert.equal(found(fallback.q('[data-testid="rail-list-bots"]')), false)
  assert.equal(found(fallback.q('[data-panel-list]')), false)
  assert.equal(found(fallback.q('[data-panel-list-empty]')), false)

  // Collapsed rail keeps the New Session seat on Conversation and drops it on other destinations.
  const collapsedBots = track(await mountFork({ collapsed: true, activePanelId: 'dsh-bots' }))
  assert.equal(found(collapsedBots.q('[data-two-column-rail-only] [data-sidebar-toggle]')), true)
  assert.equal(found(collapsedBots.q('[data-testid="session-action"]')), false)
  const collapsedConversation = track(await mountFork({ collapsed: true }))
  assert.equal(collapsedConversation.q('[data-testid="session-action"]')?.getAttribute('data-wide'), 'false')
})

test('darwin top strip hosts the toggle and clears the rail', async () => {
  const h = track(await mountFork({ darwin: true }))
  const strip = h.q('[data-sidebar-top-strip]')
  assert.ok(strip !== null)
  assert.equal(strip.hasAttribute('data-window-drag'), true)
  assert.equal(found(h.q('[data-two-column-rail] [data-sidebar-toggle]')), false)
  assert.equal(strip.querySelector('[data-sidebar-toggle]')?.getAttribute('aria-label'), '收起侧边栏')
})

test('darwin fullscreen keeps the top strip with the toggle', async () => {
  const h = track(await mountFork({ darwin: true, fullscreen: true }))
  assert.equal(found(h.q('[data-sidebar-top-strip] [data-sidebar-toggle]')), true)
})

test('darwin collapsed rail hosts the expand toggle and drops New Session off Conversation', async () => {
  const h = track(await mountFork({ darwin: true, collapsed: true }))
  assert.equal(found(h.q('[data-sidebar-top-strip]')), false)
  assert.equal(h.q('[data-two-column-rail-only] [data-sidebar-toggle]')?.getAttribute('aria-label'), '打开侧边栏')
  // Collapsed on a non-Conversation destination: the New Session rail seat is omitted.
  const off = track(await mountFork({ darwin: true, collapsed: true, activePanelId: 'dsh-bots' }))
  assert.equal(found(off.q('[data-testid="session-action"]')), false)
})

test('non-darwin wide has no top strip and keeps the toggle in the rail', async () => {
  const h = track(await mountFork())
  assert.equal(found(h.q('[data-sidebar-top-strip]')), false)
  assert.equal(found(h.q('[data-two-column-rail] [data-sidebar-toggle]')), true)
})

test('two-column shell English copy and rail More menu appear only when actions are registered', async () => {
  const enView = track(await mountFork({ locale: 'en', activePanelId: 'matter-issues' }))
  const railLabel = enView.q('[data-two-column-rail]')?.getAttribute('aria-label')
  assert.equal(railLabel, 'Global navigation')
  assert.equal(enView.q('[data-rail-panel-button="__conversation__"]')?.getAttribute('aria-label'), 'Conversation')
  assert.equal(found(enView.q('[data-rail-more-button]')), false)
  const enRoot = enView.q('[data-two-column-root]')!
  assert.equal(enRoot.getAttribute('data-two-column-rail-only'), null)

  const zhView = track(await mountFork())
  assert.equal(zhView.q('[data-two-column-rail]')?.getAttribute('aria-label'), '全局导航')
  assert.equal(zhView.q('[data-rail-panel-button="__conversation__"]')?.getAttribute('aria-label'), '对话')

  const enPinned = track(await mountFork({ locale: 'en', pinned: ['matter-docs'] }))
  assert.equal(enPinned.q('[data-rail-panel-button="matter-docs"]')?.getAttribute('aria-label'), '文档')
  assert.equal(enPinned.q('[data-rail-entry="matter-docs"] [data-rail-panel-unpin]')?.getAttribute('aria-label'), 'Unpin 文档 from sidebar')
})

test('railOnly renders only the 56px rail: root marker, no list column, no empty state, interactive rail controls', async () => {
  const h = track(await mountFork({ railOnly: true, activePanelId: 'matter-issues', withEntryActions: true }))
  const root = h.q('[data-two-column-root]')!
  assert.equal(root.getAttribute('data-two-column-rail-only'), 'true')
  assert.equal(root.getAttribute('data-two-column-wide'), 'false')
  assert.ok(h.q('[data-two-column-rail]') !== null)
  assert.equal(found(h.q('[data-two-column-list]')), false)
  assert.equal(found(h.q('[data-panel-list-empty]')), false)
  assert.equal(found(h.q('[data-sidebar-brand-row]')), false)
  assert.equal(found(h.q('[data-testid="workspaces-slot"]')), false)
  // The rail keeps every fixed lead entry, the active marker, More, settings, and the New Session rail button.
  const railIds = h.qa('[data-two-column-rail] [data-rail-entry]').map(el => el.getAttribute('data-rail-entry'))
  assert.deepEqual(railIds, [CONVERSATION_ENTRY_ID, ...RAIL_ENTRY_IDS])
  assert.equal(h.q('[data-rail-entry="matter-issues"]')?.getAttribute('data-active'), 'true')
  assert.equal(found(h.q('[data-rail-more-button]')), true)
  assert.equal(h.q('[data-testid="settings-slot"]')?.getAttribute('data-wide'), 'false')
  assert.equal(h.q('[data-testid="session-action"]')?.getAttribute('data-wide'), 'false')
  // Rail-only: More stays glued to the last rail icon; New Session follows More, then the spacer and footer.
  const lastRailEntry = h.qa('[data-two-column-rail] [data-rail-entry]').at(-1)!
  const railOnlyMore = h.q('[data-two-column-rail] [data-rail-more]')!
  const railOnlyFoot = h.q('[data-two-column-rail] [data-rail-foot]')!
  assert.equal(lastRailEntry.nextElementSibling, railOnlyMore)
  assert.equal(railOnlyMore.nextElementSibling?.querySelector('[data-testid="session-action"]') !== null, true)
  assert.equal(h.qa('[data-testid="settings-slot"]').length, 1)
  assert.equal(railOnlyFoot.querySelector('[data-testid="settings-slot"]') !== null, true)
  assert.equal(railOnlyFoot.querySelector('[data-testid="footer-action-slot"]') !== null, true)
  assert.equal(railOnlyFoot.nextElementSibling, null)
  assert.equal(railOnlyMore.compareDocumentPosition(railOnlyFoot) & Node.DOCUMENT_POSITION_FOLLOWING, Node.DOCUMENT_POSITION_FOLLOWING)
  // The toggle switches to the open-sidebar affordance because rail-only is expanded (not collapsed).
  assert.equal(h.q('[data-two-column-rail-only] [data-sidebar-toggle]')?.getAttribute('aria-label'), '收起侧边栏')
  // More works in rail-only: the menu opens with unpinned panel rows and its action still runs.
  await h.openMore()
  assert.equal(found(h.dq('[data-more-row="matter-docs"]')), true)
  await h.click(h.dq('[data-more-row="matter-docs"]'))
  assert.deepEqual(h.calls.pin.at(-1), ['matter-docs', true])
  // Rail entries remain clickable in rail-only (selectPanel is still wired).
  await h.click(h.q('[data-rail-panel-button="dsh-bots"]'))
  assert.deepEqual(h.calls.select.at(-1), 'dsh-bots')
  // The collapse toggle still delegates to layout.toggleSidebar.
  await h.click(h.q('[data-sidebar-toggle]'))
  assert.equal(h.calls.toggle, 1)
})

test('railOnly keeps the collapsed-rail visual structure (brand mark swap, 36x36 new session) and hides list-only chrome', async () => {
  const h = track(await mountFork({ railOnly: true }))
  // The toggle shows the whale mark (collapsed rail affordance) with the panel icon hidden until hover (CSS).
  assert.equal(found(h.q('[data-two-column-rail-only] [data-sidebar-toggle] [data-testid="brand-mark"]')), true)
  // New Session is the 36x36 rail button (owner wide=false) even on the Conversation.
  assert.equal(h.q('[data-testid="session-action"]')?.getAttribute('data-wide'), 'false')
  // No list heading/list heading chrome or scroll region renders.
  assert.equal(found(h.q('[data-list-heading]')), false)
  assert.equal(found(h.q('[data-sidebar-scrollport]')), false)
  assert.equal(found(h.q('[data-sidebar-new-session-row]')), false)
})
