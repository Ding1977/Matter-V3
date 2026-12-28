/** R6 bundled fork `@matter/ui-sidebar-two-column` client registration tests. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { apply, inject } from '../fork/ui-sidebar/src/client/index.ts'

type Entry = { readonly name: string; readonly options: Record<string, unknown>; readonly component: unknown }

class FakeSlots {
  readonly entriesBySlot = new Map<string, Entry[]>()
  readonly factories = new Map<string, Entry>()
  readonly subscribers = new Map<string, Set<() => void>>()
  entries(slot: string): readonly Entry[] { return this.entriesBySlot.get(slot) ?? [] }
  entriesOfSlot(slot: string): readonly Entry[] { return this.entries(slot) }
  subscribe(slot: string, listener: () => void): () => void {
    const set = this.subscribers.get(slot) ?? new Set<() => void>()
    set.add(listener)
    this.subscribers.set(slot, set)
    return () => { set.delete(listener) }
  }
  notify(slot: string): void { for (const listener of [...(this.subscribers.get(slot) ?? [])]) listener() }
  register(options: Record<string, unknown>, component: unknown): () => void {
    const slot = String(options.name)
    const entry: Entry = { name: slot, options, component }
    const list = this.entriesBySlot.get(slot) ?? []
    list.push(entry)
    this.entriesBySlot.set(slot, list)
    this.notify(slot)
    return () => {
      const index = list.indexOf(entry)
      if (index >= 0) list.splice(index, 1)
      this.notify(slot)
    }
  }
  registerFactory(options: Record<string, unknown>, component: unknown): () => void {
    const name = String(options.name)
    const entry: Entry = { name, options, component }
    this.factories.set(name, entry)
    return () => { if (this.factories.get(name) === entry) this.factories.delete(name) }
  }
  inject(_key: string, callback: () => unknown): () => void {
    const result = callback()
    if (result !== null && typeof result === 'object' && Symbol.iterator in result && typeof (result as unknown as Iterator<unknown>).next === 'function') {
      const disposers: Array<() => void> = []
      for (const item of result as Iterable<unknown>) if (typeof item === 'function') disposers.push(item as () => void)
      return () => { for (const dispose of disposers.reverse()) dispose() }
    }
    return typeof result === 'function' ? result as () => void : () => {}
  }
}

function makeContext(core: FakeSlots) {
  const cleanups: Array<() => void> = []
  const localeBanks = new Map<string, Record<string, Record<string, string>>>()
  const layoutCalls = { toggle: 0, select: [] as Array<string | null> }
  const workspaceCalls = { start: [] as Array<string | undefined> }
  const ctx = {
    effect(fn: () => (() => void) | void) {
      const cleanup = fn()
      if (typeof cleanup === 'function') cleanups.push(cleanup)
    },
    slots: {
      inject: (key: string, callback: () => unknown) => { const d = core.inject(key, callback); cleanups.push(d); return d },
      register: (opts: Record<string, unknown>, comp: unknown) => { const d = core.register(opts, comp); cleanups.push(d); return d },
      registerFactory: (opts: Record<string, unknown>, comp: unknown) => { const d = core.registerFactory(opts, comp); cleanups.push(d); return d },
      entries: (slot: string) => core.entries(slot),
      entriesOfSlot: (slot: string) => core.entriesOfSlot(slot),
      subscribe: (slot: string, listener: () => void) => { const d = core.subscribe(slot, listener); cleanups.push(d); return d },
    },
    locale: {
      register(ns: string, banks: Record<string, Record<string, string>>) { localeBanks.set(ns, banks); return () => { localeBanks.delete(ns) } },
      bind: (_ns: string) => (key: string) => localeBanks.get('sidebar')?.zh?.[key] ?? key,
      subscribe: () => () => {},
    },
    layout: {
      toggleSidebar: () => { layoutCalls.toggle += 1 },
      selectPanel: (id: string | null) => { layoutCalls.select.push(id) },
    },
    uiWorkspace: { startSession: (id?: string) => { workspaceCalls.start.push(id) } },
    shortcuts: { catalog: { getSnapshot: () => [], subscribe: () => () => {} } },
    productAnalytics: { track: () => {} },
  }
  return { ctx: ctx as never, cleanups, localeBanks, layoutCalls, workspaceCalls, dispose() { for (const c of cleanups.splice(0).reverse()) c() } }
}

test('fork registers the sidebar shell with official children plus sidebar.rail.list, factories, and shell.leading', () => {
  const core = new FakeSlots()
  const app = makeContext(core)
  assert.deepEqual(inject, ['slots', 'layout', 'uiWorkspace', 'locale', 'shortcuts'])
  apply(app.ctx)

  const sidebar = core.entries('sidebar')
  assert.equal(sidebar.length, 1)
  const options = sidebar[0]!.options
  assert.equal(options.name, 'sidebar')
  assert.equal(options.locale, 'sidebar')
  const children = options.children as Record<string, Record<string, unknown>>
  assert.deepEqual(Object.keys(children).sort(), [
    'sidebar.brand.mark', 'sidebar.brand.name', 'sidebar.footer.action', 'sidebar.panellist.actions',
    'sidebar.rail.list', 'sidebar.session.action', 'sidebar.settings', 'sidebar.toggle.badge', 'sidebar.workspaces',
  ])
  assert.deepEqual(children['sidebar.rail.list'], { kind: 'keyed', scope: 'root' })
  const sectionInject = children['sidebar.workspaces']?.inject as { hooks: { sectionScroller: (s: unknown, c: { useSectionScroller: unknown }) => unknown } }
  const hook = () => ({ bindScrollerRef: () => {} })
  assert.equal(sectionInject.hooks.sectionScroller({}, { useSectionScroller: hook }), hook)
  assert.deepEqual([...core.factories.keys()].sort(), ['sidebar.panel.icon', 'sidebar.panel.trailing'])
  assert.equal(core.entries('shell.leading').length, 1)
  assert.equal(app.localeBanks.get('sidebar')?.zh?.['rail.conversation'], '对话')
  assert.equal(app.localeBanks.get('sidebar')?.en?.['rail.conversation'], 'Conversation')

  // Injected sidebar actions delegate to the layout/workspace services; panel metadata resolves function labels.
  core.register({ name: 'sidebar.panellist', id: 'dsh-bots', order: 12, label: () => 'Bots' }, () => null)
  const injected = (options.inject as () => Record<string, any>)()
  injected.startSession('ws-1')
  injected.toggleSidebar()
  injected.selectPanel('dsh-bots')
  injected.selectPanel(null)
  assert.deepEqual(app.workspaceCalls.start, ['ws-1'])
  assert.equal(app.layoutCalls.toggle, 1)
  assert.deepEqual(app.layoutCalls.select, ['dsh-bots', null])
  assert.deepEqual(injected.hooks.panels.getSnapshot(), [{ id: 'dsh-bots', order: 12, label: 'Bots' }])
  assert.equal(injected.hooks.entryActions.getSnapshot(), false)
  // entryPins holds user-pinned ids in pin order; FIXED_PANEL_ID is ignored.
  injected.setPinned('dsh-bots', false)
  assert.deepEqual(injected.hooks.entryPins.getSnapshot(), [])
  injected.setPinned('dsh-bots', true)
  injected.setPinned('dsh-bots', true)
  assert.deepEqual(injected.hooks.entryPins.getSnapshot(), ['dsh-bots'])
  injected.setPinned('plugins', true)
  injected.setPinned('plugins', false)
  assert.deepEqual(injected.hooks.entryPins.getSnapshot(), ['dsh-bots'])
  injected.setPinned('matter-docs', true)
  injected.setPinned('dsh-bots', false)
  assert.deepEqual(injected.hooks.entryPins.getSnapshot(), ['matter-docs'])

  app.dispose()
  assert.equal(core.entries('sidebar').length, 0)
  assert.equal(core.entries('shell.leading').length, 0)
  assert.equal(core.factories.size, 0)
  assert.equal(app.localeBanks.has('sidebar'), false)
})

test('fork stays passive when progressive official sidebar already occupies the slot (official fallback)', () => {
  const core = new FakeSlots()
  const official = core.register({ name: 'sidebar', locale: 'sidebar' }, () => null)
  const app = makeContext(core)
  apply(app.ctx)
  assert.equal(core.entries('sidebar').length, 1)
  assert.equal(core.entries('sidebar')[0]?.options.locale, 'sidebar')
  assert.equal(core.factories.size, 0)
  // shell.leading still registers (it is a separate slot; the official row also registers it — last wins per single cell rules).
  assert.equal(core.entries('shell.leading').length, 1)
  app.dispose()
  assert.equal(core.entries('sidebar').length, 1)
  official()
  assert.equal(core.entries('sidebar').length, 0)
})
