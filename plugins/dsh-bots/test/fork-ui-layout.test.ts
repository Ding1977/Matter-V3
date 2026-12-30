/** Rail-only layout fork (`@matter/ui-layout-two-column`, bundle id `@deepseek-ai/dsh-client-ui-layout`) tests: column geometry and `hasRailList` / registration. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import './client-dom.ts'
import {
  CENTER_MIN, SIDEBAR_COLLAPSED, SIDEBAR_DEFAULT, SIDEBAR_MAX, SIDEBAR_MIN, computeColumns,
} from '../fork/ui-layout/src/client/columns.ts'
import { createFrameHooks } from '../fork/ui-layout/src/client/hooks.ts'
import { createHasRailListSource, hasRailListFor, isRailOnly } from '../fork/ui-layout/src/client/rail-only.ts'
import { LayoutController } from '../fork/ui-layout/src/client/service.ts'

test('computeColumns keeps the two-column drag clamp for ordinary entries', () => {
  const normal = computeColumns(1440, SIDEBAR_DEFAULT, 0)
  assert.equal(normal.sidebar, SIDEBAR_DEFAULT)
  assert.equal(normal.center, 1440 - SIDEBAR_DEFAULT)
  // Stored preferences clamp into the drag range only.
  assert.equal(computeColumns(1440, 100, 0).sidebar, SIDEBAR_MIN)
  assert.equal(computeColumns(1440, 9999, 0).sidebar, SIDEBAR_MAX)
  // Right track: draws from the clamped preference while 400px of center stays protected.
  const withRight = computeColumns(1440, 300, 400)
  assert.equal(withRight.sidebar, 300)
  assert.equal(withRight.rightbar, 400)
  assert.equal(withRight.center, 1440 - 300 - 400)
  // Too little room drops the right track before the center goes under its minimum.
  const squeezed = computeColumns(800, SIDEBAR_DEFAULT, 400)
  assert.equal(squeezed.rightbar, 0)
  assert.equal(squeezed.center, 800 - SIDEBAR_DEFAULT)
})

test('computeColumns railOnly pins the sidebar column to the 56px rail without touching the right track', () => {
  for (const preference of [SIDEBAR_DEFAULT, SIDEBAR_MIN, SIDEBAR_MAX, 300]) {
    const railOnly = computeColumns(1440, preference, 0, SIDEBAR_COLLAPSED, false, true)
    assert.equal(railOnly.sidebar, SIDEBAR_COLLAPSED, `preference ${preference} renders as the fixed rail`)
    assert.equal(railOnly.center, 1440 - SIDEBAR_COLLAPSED)
  }
  // railOnly never overrides the stored preference: passing the same preference back
  // without railOnly restores the two-column width (the frame keeps the preference in layoutInfo).
  assert.equal(computeColumns(1440, 300, 0).sidebar, 300)
  assert.equal(computeColumns(1440, 300, 0, SIDEBAR_COLLAPSED, false, true).sidebar, SIDEBAR_COLLAPSED)
  // The right track still solves against the 56px rail.
  const withRight = computeColumns(1440, 300, 400, SIDEBAR_COLLAPSED, false, true)
  assert.equal(withRight.sidebar, SIDEBAR_COLLAPSED)
  assert.equal(withRight.rightbar, 400)
  assert.equal(withRight.center, 1440 - SIDEBAR_COLLAPSED - 400)
  // Collapsed (preference 0) is unchanged: collapsedWidth governs, railOnly has no extra effect.
  assert.equal(computeColumns(1440, 0, 0, SIDEBAR_COLLAPSED, false, true).sidebar, SIDEBAR_COLLAPSED)
  assert.equal(computeColumns(1440, 0, 0, 0, false, true).sidebar, 0)
  // Centered (folded landscape) stays centered without railOnly and pins to the rail with it.
  assert.equal(computeColumns(1200, 300, 0, SIDEBAR_COLLAPSED, true, false).sidebar, 600)
  assert.equal(computeColumns(1200, 300, 0, SIDEBAR_COLLAPSED, true, true).sidebar, SIDEBAR_COLLAPSED)
})

test('railOnly defaults to false so existing callers keep their two-column widths', () => {
  const legacy = computeColumns(1280, 350, 0, SIDEBAR_COLLAPSED, false)
  assert.equal(legacy.sidebar, 350)
  assert.equal(legacy.center, 1280 - 350)
  assert.equal(CENTER_MIN, 400)
})

test('LayoutController keeps official selectPanel validation and sidebar toggle semantics', () => {
  const calls: Array<string | null> = []
  let toggles = 0
  const actions = {
    selectPanel: (panelId: string | null) => { calls.push(panelId) },
    retainMainPanels: () => {},
    setSidebar: () => {},
    toggleSidebar: () => { toggles += 1 },
    setViewportWidth: () => {},
    setRightbar: () => {},
    openRightbar: () => {},
    closeRightbar: () => {},
  }
  const controller = new LayoutController(
    actions as never,
    id => id === 'dsh-bots',
    { getSnapshot: () => ({ activePanelId: null }), subscribe: () => () => {} },
  )
  controller.selectPanel(null)
  controller.selectPanel('dsh-bots' as never)
  assert.deepEqual(calls, [null, 'dsh-bots'])
  assert.throws(() => { controller.selectPanel('missing' as never) }, /main panel "missing" is not registered/)
  assert.deepEqual(calls, [null, 'dsh-bots'])
  controller.toggleSidebar()
  assert.equal(toggles, 1)
  const first = controller.beginNavigation()
  const second = controller.beginNavigation()
  assert.equal(first.aborted, true)
  assert.equal(second.aborted, false)
  controller.dispose()
  assert.equal(second.aborted, true)
})

test('hasRailListFor keys off the Conversation and live keyed sidebar.rail.list entries', () => {
  // Conversation always has a secondary list (the workspaces tree).
  assert.equal(hasRailListFor(null, []), true)
  // Registered keyed entries decide per panel — no hard-coded panel whitelist.
  const entries = [{ options: { key: 'dsh-bots' } }, { options: { key: 'matter-issues' } }]
  assert.equal(hasRailListFor('dsh-bots', entries), true)
  assert.equal(hasRailListFor('matter-issues', entries), true)
  assert.equal(hasRailListFor('agent-channels', entries), false)
  assert.equal(hasRailListFor('plugins', entries), false)
  // A malformed registration without a key never matches a panel id.
  assert.equal(hasRailListFor('dsh-bots', [{ options: {} }]), false)
  // Unregistering the entry flips the answer back immediately.
  assert.equal(hasRailListFor('matter-issues', [{ options: { key: 'matter-issues' } }].slice(1)), false)
})

test('isRailOnly applies only to the expanded, non-drawer sidebar whose entry has no list', () => {
  const base = { sidebarOccupied: true, sidebarCollapsed: false, drawer: false, hasRailList: false }
  assert.equal(isRailOnly(base), true)
  // Conversation / keyed entry present → two columns.
  assert.equal(isRailOnly({ ...base, hasRailList: true }), false)
  // Collapsed (manual or narrow auto-collapse) already renders the rail; file it under the official path.
  assert.equal(isRailOnly({ ...base, sidebarCollapsed: true }), false)
  // Narrow drawer keeps the ordinary two-column drawer.
  assert.equal(isRailOnly({ ...base, drawer: true }), false)
  // Nothing occupies the slot → no sidebar column at all, not rail-only.
  assert.equal(isRailOnly({ ...base, sidebarOccupied: false }), false)
})

test('createHasRailListSource notifies on panel selection and slot registration changes', () => {
  let panelId: string | null = null
  const panelListeners = new Set<() => void>()
  const slotListeners = new Set<() => void>()
  let entries: Array<{ options: { key?: unknown } }> = []
  const source = createHasRailListSource(
    {
      getSnapshot: () => ({ activePanelId: panelId }),
      subscribe: (listener) => { panelListeners.add(listener); return () => { panelListeners.delete(listener) } },
    },
    () => entries,
    (listener) => { slotListeners.add(listener); return () => { slotListeners.delete(listener) } },
  )
  let notified = 0
  const off = source.subscribe(() => { notified += 1 })
  assert.equal(source.getSnapshot(), true, 'Conversation has the workspaces list')
  panelId = 'agent-channels'
  for (const listener of panelListeners) listener()
  assert.equal(source.getSnapshot(), false, 'no keyed list for agent-channels')
  entries = [{ options: { key: 'agent-channels' } }]
  for (const listener of slotListeners) listener()
  assert.equal(source.getSnapshot(), true, 'a late keyed registration turns the list on')
  panelId = 'plugins'
  assert.equal(source.getSnapshot(), false)
  assert.equal(notified, 2)
  off()
  panelId = 'dsh-bots'
  entries = [{ options: { key: 'dsh-bots' } }]
  for (const listener of panelListeners) listener()
  for (const listener of slotListeners) listener()
  assert.equal(notified, 2, 'unsubscribe detaches both sources')
})

test('createFrameHooks wires foldedLandscape, sidebarOccupied, and hasRailList to live slot registrations', () => {
  const entriesBySlot = new Map<string, Array<{ options: { key?: unknown } }>>()
  const subscribers = new Map<string, Set<() => void>>()
  const slots = {
    entries: (slot: string) => entriesBySlot.get(slot) ?? [],
    subscribe: (slot: string, listener: () => void) => {
      const set = subscribers.get(slot) ?? new Set<() => void>()
      set.add(listener)
      subscribers.set(slot, set)
      return () => { set.delete(listener) }
    },
  }
  const notify = (slot: string) => { for (const listener of [...(subscribers.get(slot) ?? [])]) listener() }
  let activePanelId: string | null = null
  const panelListeners = new Set<() => void>()
  const panelInfo = {
    getSnapshot: () => ({ activePanelId }),
    subscribe: (listener: () => void) => { panelListeners.add(listener); return () => { panelListeners.delete(listener) } },
  }
  let folded = false
  const foldedListeners = new Set<() => void>()
  const query = {
    get matches() { return folded },
    addEventListener: (_type: 'change', listener: () => void) => { foldedListeners.add(listener) },
    removeEventListener: (_type: 'change', listener: () => void) => { foldedListeners.delete(listener) },
  }
  const hooks = createFrameHooks(slots as never, panelInfo, query)

  assert.equal(hooks.foldedLandscape.getSnapshot(), false)
  folded = true
  for (const listener of foldedListeners) listener()
  assert.equal(hooks.foldedLandscape.getSnapshot(), true)

  // Sidebar occupancy follows the `sidebar` slot entry count.
  assert.equal(hooks.sidebarOccupied.getSnapshot(), false)
  entriesBySlot.set('sidebar', [{ options: {} }])
  notify('sidebar')
  assert.equal(hooks.sidebarOccupied.getSnapshot(), true)

  // Conversation → has list; panel without keyed entry → no list; keyed registration flips it; selection flips back.
  assert.equal(hooks.hasRailList.getSnapshot(), true)
  activePanelId = 'agent-channels'
  for (const listener of panelListeners) listener()
  assert.equal(hooks.hasRailList.getSnapshot(), false)
  entriesBySlot.set('sidebar.rail.list', [{ options: { key: 'agent-channels' } }])
  notify('sidebar.rail.list')
  assert.equal(hooks.hasRailList.getSnapshot(), true)
  activePanelId = 'dsh-bots'
  for (const listener of panelListeners) listener()
  assert.equal(hooks.hasRailList.getSnapshot(), false)
  entriesBySlot.set('sidebar.rail.list', [{ options: { key: 'agent-channels' } }, { options: { key: 'dsh-bots' } }])
  notify('sidebar.rail.list')
  assert.equal(hooks.hasRailList.getSnapshot(), true)
})

test('createFrameHooks without matchMedia reports an unfolded viewport', () => {
  const slots = { entries: () => [], subscribe: () => () => {} }
  const panelInfo = { getSnapshot: () => ({ activePanelId: null }), subscribe: () => () => {} }
  const hooks = createFrameHooks(slots, panelInfo, undefined)
  assert.equal(hooks.foldedLandscape.getSnapshot(), false)
  // and subscribe is a no-op-safe disposer
  const off = hooks.foldedLandscape.subscribe(() => {})
  off()
})
