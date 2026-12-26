/** Slot lifecycle, config fallback, Remote mount, and injected callback tests for the Client entry. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { BotSummaryDto, WorkerRunDto } from '../src/shared/remote-types.ts'

const { apply, inject, name, sidebarShellOf } = await import('../src/client/index.tsx')

type SlotEntry = {
  readonly name: string
  readonly options: Record<string, unknown>
  readonly component: unknown
  readonly kind: 'entry' | 'factory'
}

class FakeSlots {
  readonly entriesBySlot = new Map<string, SlotEntry[]>()
  readonly factories = new Map<string, SlotEntry>()
  readonly subscribers = new Map<string, Set<() => void>>()
  readonly registerCalls: Array<{ options: Record<string, unknown>; component: unknown }> = []

  list(slot: string): readonly SlotEntry[] {
    return this.entriesBySlot.get(slot) ?? []
  }

  entries(slot: string): readonly SlotEntry[] { return this.list(slot) }
  entriesOfSlot(slot: string): readonly SlotEntry[] { return this.list(slot) }

  subscribe(slot: string, listener: () => void): () => void {
    const set = this.subscribers.get(slot) ?? new Set<() => void>()
    set.add(listener)
    this.subscribers.set(slot, set)
    return () => { set.delete(listener) }
  }

  notify(slot: string): void {
    for (const listener of [...(this.subscribers.get(slot) ?? [])]) listener()
  }

  addEntry(slot: string, options: Record<string, unknown>, component: unknown = () => null): () => void {
    const list = this.entriesBySlot.get(slot) ?? []
    const entry: SlotEntry = { name: slot, options, component, kind: 'entry' }
    list.push(entry)
    this.entriesBySlot.set(slot, list)
    this.notify(slot)
    return () => {
      const index = list.indexOf(entry)
      if (index >= 0) list.splice(index, 1)
      this.notify(slot)
    }
  }

  register(options: Record<string, unknown>, component: unknown): () => void {
    this.registerCalls.push({ options, component })
    const slot = String(options.name)
    this.notify(slot)
    return this.addEntry(slot, options, component)
  }

  registerFactory(options: Record<string, unknown>, component: unknown): () => void {
    this.registerCalls.push({ options, component })
    const factoryName = String(options.name)
    const entry: SlotEntry = { name: factoryName, options, component, kind: 'factory' }
    this.factories.set(factoryName, entry)
    return () => {
      if (this.factories.get(factoryName) === entry) this.factories.delete(factoryName)
    }
  }

  inject(_key: string, callback: () => unknown): () => void {
    const result = callback()
    if (result !== null && typeof result === 'object' && Symbol.iterator in result && typeof (result as unknown as Iterator<unknown>).next === 'function') {
      const disposers: Array<() => void> = []
      for (const item of result as Iterable<unknown>) {
        if (typeof item === 'function') disposers.push(item as () => void)
      }
      return () => { for (const dispose of disposers.reverse()) dispose() }
    }
    return typeof result === 'function' ? result as () => void : () => {}
  }
}

interface FakeContextOptions {
  readonly withRemote?: boolean
  readonly mount?: (contribution: unknown) => Promise<(() => void) | undefined>
  readonly namespace?: unknown
  readonly onThrows?: boolean
  readonly withAnalytics?: boolean
  readonly withWorkspace?: boolean
}

function makeContext(core: FakeSlots, options: FakeContextOptions = {}) {
  const cleanups: Array<() => void> = []
  const created: Record<string, unknown> = {
    slots: {
      inject: (key: string, callback: () => unknown) => {
        const dispose = core.inject(key, callback)
        cleanups.push(dispose)
        return dispose
      },
      register: (opts: Record<string, unknown>, component: unknown) => {
        const dispose = core.register(opts, component)
        cleanups.push(dispose)
        return dispose
      },
      registerFactory: (opts: Record<string, unknown>, component: unknown) => {
        const dispose = core.registerFactory(opts, component)
        cleanups.push(dispose)
        return dispose
      },
      entries: (key: string) => core.entries(key),
      entriesOfSlot: (key: string) => core.entriesOfSlot(key),
      subscribe: (key: string, listener: () => void) => {
        const dispose = core.subscribe(key, listener)
        cleanups.push(dispose)
        return dispose
      },
    },
  }
  const localeSubscribers = new Set<() => void>()
  let cachedT: ((key: string, params?: Record<string, string | number>) => string) | undefined
  const locale = {
    registered: new Map<string, Record<string, Record<string, string>>>(),
    register(ns: string, banks: Record<string, Record<string, string>>) {
      this.registered.set(ns, banks)
      cachedT = undefined
      return () => { this.registered.delete(ns); cachedT = undefined }
    },
    subscribe(listener: () => void) {
      localeSubscribers.add(listener)
      return () => { localeSubscribers.delete(listener) }
    },
    bind(ns: string) {
      return cachedT ?? ((key: string, params?: Record<string, string | number>) => {
        const template = this.registered.get(ns)?.zh?.[key] ?? key
        return params === undefined ? template : template.replace(/\{(\w+)\}/g, (m, name: string) => name in params ? String(params[name]) : m)
      })
    },
  }
  const shortcutsCatalog = { getSnapshot: () => [], subscribe: () => () => {} }
  const layoutCalls = { toggleSidebar: 0, selectPanel: [] as Array<string | null> }
  const workspaceCalls = { startSession: [] as Array<string | undefined>, openSession: [] as unknown[] }
  let throwOnOpen = false
  const layout = {
    toggleSidebar: () => { layoutCalls.toggleSidebar += 1 },
    selectPanel: (id: string | null) => { layoutCalls.selectPanel.push(id) },
  }
  const workspace = {
    startSession: (id?: string) => { workspaceCalls.startSession.push(id) },
    openSession: (id: unknown) => {
      if (throwOnOpen) throw new Error('session missing')
      workspaceCalls.openSession.push(id)
    },
  }
  const analyticsCalls: Array<{ event: string; attributes: unknown }> = []
  let analyticsThrows = false
  const analytics = {
    track: (event: string, attributes: unknown) => {
      if (analyticsThrows) throw new Error('analytics broke')
      analyticsCalls.push({ event, attributes })
    },
  }

  const namespace = options.namespace
  let mountedContributions: unknown[] = []
  let unmounted = 0
  let eventListener: ((...args: unknown[]) => void) | undefined
  const remote = options.withRemote === true
    ? {
        dshBots: undefined as unknown,
        $mount: async (contribution: unknown) => {
          mountedContributions.push(contribution)
          if (options.mount !== undefined) return options.mount(contribution)
          ;(remote as { dshBots?: unknown }).dshBots = namespace
          return () => { unmounted += 1 }
        },
        $on: (event: string, listener: (...args: unknown[]) => void) => {
          if (options.onThrows === true) throw new Error('no forwarded events')
          if (event === 'dshBots/changed') eventListener = listener
          return () => { eventListener = undefined }
        },
      }
    : undefined

  const services: Record<string, unknown> = {
    uiWorkspace: workspace,
    layout,
    ...(options.withAnalytics === false ? {} : { productAnalytics: analytics }),
    ...(remote === undefined ? {} : { remote }),
  }
  if (options.withWorkspace === false) delete services.uiWorkspace
  if (options.withAnalytics === false) delete services.productAnalytics

  const ctx = {
    effect(fn: () => (() => void) | void) {
      const cleanup = fn()
      if (typeof cleanup === 'function') cleanups.push(cleanup)
    },
    get(name: string) {
      if (name === 'remote') return remote
      if (name === 'remote.dshBots' || name === 'remote:dshBots') return (remote as { dshBots?: unknown } | undefined)?.dshBots
      return services[name]
    },
    inject(deps: readonly string[], callback: (scope: unknown) => void) {
      if (deps.includes('remote') && remote !== undefined) {
        callback({
          effect(fn: () => (() => void) | void) {
            const cleanup = fn()
            if (typeof cleanup === 'function') cleanups.push(cleanup)
          },
          get: (name: string) => {
            if (name === 'remote.dshBots' || name === 'remote:dshBots') return remote.dshBots
            return services[name]
          },
          remote,
        })
      }
    },
    slots: { ...(created.slots as Record<string, unknown>), entriesBySlot: core.entriesBySlot } as never,
    locale,
    shortcuts: { catalog: shortcutsCatalog },
  }
  // The slots object must be the same identity handed to registrations.
  ;(ctx as { slots: unknown }).slots = created.slots
  return {
    ctx: ctx as never,
    cleanups,
    core,
    locale,
    layoutCalls,
    workspaceCalls,
    analyticsCalls,
    analytics,
    remote,
    mountedContributions: () => mountedContributions,
    unmounted: () => unmounted,
    eventListener: () => eventListener,
    triggerLocale: () => { for (const listener of [...localeSubscribers]) listener() },
    setThrowOnOpen: (value: boolean) => { throwOnOpen = value },
    setAnalyticsThrows: (value: boolean) => { analyticsThrows = value },
    dispose() { for (const cleanup of cleanups.splice(0).reverse()) cleanup() },
  }
}

const mockBots: BotSummaryDto[] = [{
  id: 'b1', name: 'alpha', homeSessionId: 'home-1', lastMessagePreview: 'hi', lastMessageAt: 10,
}]
const mockRun: WorkerRunDto = {
  workerRunId: 'w1', activityId: 'a1', botId: 'b1', adapter: 'dsh-session', status: 'running', attempt: 1, sessionId: 'worker-sess',
}

function makeNamespace(overrides: Partial<Record<string, unknown>> = {}) {
  const calls: string[] = []
  const namespace = {
    calls,
    getBotsSnapshot: async () => { calls.push('snapshot'); return { ok: true, value: { revision: 1, generatedAt: 1, bots: mockBots } } },
    getBoard: async () => {
      calls.push('board')
      return {
        ok: true,
        value: {
          revision: 1, generatedAt: 1, total: 1,
          columns: [{ key: 'in_progress', status: 'in_progress', activities: [{ activityId: 'a1', displayId: '#1', botId: 'b1', title: 'Task', status: 'in_progress', blocker: null, execution: null, rev: 1, updatedAt: 1 }] }],
        },
      }
    },
    listWorkerRuns: async () => { calls.push('runs'); return { ok: true, value: [mockRun] } },
    createBot: async (request: { requestId: string; name: string }) => {
      calls.push(`create:${request.requestId}:${request.name}`)
      return { ok: true, value: { id: 'created', name: request.name } }
    },
    ensureHomeSession: async (botId: string) => {
      calls.push(`ensure:${botId}`)
      return { ok: true, value: { id: botId, name: 'alpha', homeSessionId: 'home-repaired', rev: 1 } }
    },
    ...overrides,
  }
  return namespace
}

async function flushMicrotasks(): Promise<void> {
  await new Promise<void>(resolve => { setTimeout(resolve, 0) })
  await new Promise<void>(resolve => { setTimeout(resolve, 0) })
}

function callInjected(app: ReturnType<typeof makeContext>) {
  const sidebar = app.core.entries('sidebar').find(entry => entry.options.name === 'sidebar')
  assert.ok(sidebar !== undefined, 'sidebar entry registered')
  const injectFactory = sidebar.options.inject as () => Record<string, unknown>
  return injectFactory() as {
    startSession: (id?: string) => void
    toggleSidebar: () => void
    selectPanel: (id: string | null) => void
    setPinned: (id: string, pinned: boolean) => void
    trackEntryClick: (attributes: unknown) => void
    openBotChat: (bot: BotSummaryDto) => Promise<{ ok: true } | { ok: false; reason: 'missing' | 'failed' }>
    openWorker: (worker: { workerRunId: string; activityId: string; title: string; status: string; adapter: string; sessionId?: string }) => string
    createBot: (name: string, folder?: string) => Promise<{ ok: true } | { ok: false; code: string }>
    refreshBots: () => void
    openBoard?: () => void
    readActivity?: (activityId: string) => Promise<{ ok: boolean; value?: { activityId: string } }>
    loadWorkerRuns?: (options?: unknown) => Promise<{ ok: boolean; value?: unknown }>
    answerBlocker?: (request: unknown) => Promise<{ ok: boolean; value?: { activityId: string } }>
    readBotDetail?: (botId: string) => Promise<{ ok: boolean; value?: { id: string } }>
    saveBot?: (request: { botId: string; requestId: string; expectedRev?: number; patch?: Record<string, unknown> }) => Promise<{ ok: boolean; value?: { id: string } }>
    userInitial: string
    hooks: {
      panels: { getSnapshot(): Array<{ id: string; order: number; label: string }>; subscribe(fn: () => void): () => void }
      entryPins: { getSnapshot(): readonly string[]; subscribe(fn: () => void): () => void }
      entryActions: { getSnapshot(): boolean }
      bots: { getSnapshot(): { status: string; snapshot?: { bots: BotSummaryDto[] }; workerRuns: WorkerRunDto[]; error?: string } }
      shortcuts: unknown
    }
  }
}

test('sidebarShellOf resolves the synced config default, official fallback, and malformed values', () => {
  assert.equal(sidebarShellOf(undefined), 'dsh-bots')
  assert.equal(sidebarShellOf(null), 'dsh-bots')
  assert.equal(sidebarShellOf({}), 'dsh-bots')
  assert.equal(sidebarShellOf({ ui: { get: () => undefined } }), 'dsh-bots')
  assert.equal(sidebarShellOf({ ui: { get: () => ({ sidebarShell: 'official' }) } }), 'official')
  assert.equal(sidebarShellOf({ ui: { get: () => ({ sidebarShell: 'dsh-bots' }) } }), 'dsh-bots')
  assert.equal(sidebarShellOf({ ui: { get: () => ({ sidebarShell: 'weird' }) } }), 'dsh-bots')
  assert.equal(sidebarShellOf({ ui: { get: () => { throw new Error('late config') } } }), 'dsh-bots')
})

test('apply registers the sidebar shell, factories, and shell.leading with the official slot contract and cleans up', () => {
  const core = new FakeSlots()
  core.addEntry('sidebar.panellist', { name: 'sidebar.panellist', id: 'dsh-calendar', order: 10, label: () => '日历' })
  core.addEntry('sidebar.panellist', { name: 'sidebar.panellist', id: 'plugins', order: 0, label: '插件' })
  core.addEntry('sidebar.panellist.actions', { name: 'sidebar.panellist.actions', id: 'entry-customization' })
  const app = makeContext(core)
  assert.equal(name, 'dsh-bots')
  assert.deepEqual(inject, ['slots', 'layout', 'uiWorkspace', 'locale', 'shortcuts'])
  apply(app.ctx, { ui: { get: () => ({ sidebarShell: 'dsh-bots' }) } })

  // Factories and the sidebar occupant declare the exact official child slots.
  assert.deepEqual([...core.factories.keys()].sort(), ['sidebar.panel.icon', 'sidebar.panel.trailing'])
  const iconFactory = core.factories.get('sidebar.panel.icon')!.options
  assert.deepEqual(iconFactory.children, { 'sidebar.panellist': { kind: 'list', scope: 'root' } })
  assert.equal(iconFactory.scope, 'root')
  assert.equal(iconFactory.inline, true)
  const trailingFactory = core.factories.get('sidebar.panel.trailing')!.options
  assert.deepEqual(trailingFactory.children, {
    'sidebar.panellist.trailing': { kind: 'list', scope: 'root', inline: true },
  })
  assert.equal(trailingFactory.inline, true)

  const sidebar = core.entries('sidebar')
  assert.equal(sidebar.length, 1)
  const options = sidebar[0]!.options
  assert.equal(options.name, 'sidebar')
  assert.equal(options.locale, 'dshBotsSidebar')
  assert.deepEqual(Object.keys(options.children as Record<string, unknown>).sort(), [
    'sidebar.brand.mark', 'sidebar.brand.name', 'sidebar.footer.action', 'sidebar.panellist.actions',
    'sidebar.session.action', 'sidebar.settings', 'sidebar.toggle.badge', 'sidebar.workspaces',
  ])
  const children = options.children as Record<string, Record<string, unknown>>
  assert.deepEqual(children['sidebar.brand.mark'], { kind: 'single', scope: 'root' })
  assert.deepEqual(children['sidebar.brand.name'], { kind: 'single', scope: 'root' })
  assert.deepEqual(children['sidebar.toggle.badge'], { kind: 'single', scope: 'root' })
  assert.deepEqual(children['sidebar.panellist.actions'], { kind: 'list', scope: 'root' })
  assert.deepEqual(children['sidebar.settings'], { kind: 'single', scope: 'root' })
  assert.deepEqual(children['sidebar.footer.action'], { kind: 'list', scope: 'root' })
  assert.deepEqual(children['sidebar.session.action'], { kind: 'hoc', scope: 'root' })
  assert.equal(children['sidebar.workspaces']?.kind, 'single')
  assert.equal(children['sidebar.workspaces']?.scope, 'root')
  const sectionInject = children['sidebar.workspaces']?.inject as { hooks: { sectionScroller: (standard: unknown, context: { useSectionScroller: unknown }) => unknown } }
  const scrollerHook = () => ({ bindScrollerRef: () => {} })
  assert.equal(sectionInject.hooks.sectionScroller({}, { useSectionScroller: scrollerHook }), scrollerHook)
  assert.equal(typeof options.inject, 'function')
  assert.notEqual(sidebar[0]!.component, undefined)

  // shell.leading occupant shares the injected actions and locale namespace.
  const leading = core.entries('shell.leading')
  assert.equal(leading.length, 1)
  assert.equal(leading[0]!.options.name, 'shell.leading')
  assert.equal(leading[0]!.options.locale, 'dshBotsSidebar')
  assert.equal(leading[0]!.options.inject, options.inject)
  assert.notEqual(leading[0]!.component, undefined)

  // Dictionaries and hooks are registered; metadata ordering resolves function labels.
  assert.ok(app.locale.registered.has('dshBotsSidebar'))
  const banks = app.locale.registered.get('dshBotsSidebar')!
  assert.equal(banks.zh?.['bots.title'], 'Bots')
  assert.equal(banks.en?.['bots.chat'], 'Main chat')
  assert.equal(banks.ja?.['bots.chat'], 'Main chat')

  const injected = callInjected(app)
  assert.equal(injected.userInitial, 'D')
  assert.equal(injected.hooks.shortcuts, app.ctx && (app.ctx as unknown as { shortcuts?: { catalog?: unknown } }).shortcuts?.catalog)
  assert.deepEqual(injected.hooks.panels.getSnapshot(), [
    { id: 'plugins', order: 0, label: '插件' },
    { id: 'dsh-calendar', order: 10, label: '日历' },
    { id: 'dsh-bots', order: 15, label: 'Bots 看板' },
  ])
  assert.equal(injected.hooks.entryPins.getSnapshot().length, 0)
  assert.equal(injected.hooks.entryActions.getSnapshot(), true)
  // No Remote service in this context -> unused Bots store is explicitly unavailable, not fabricated.
  assert.equal(injected.hooks.bots.getSnapshot().status, 'unavailable')

  // Panel metadata reacts to slot, locale, and actions changes.
  const removeCalendar = core.addEntry('sidebar.panellist', { name: 'sidebar.panellist', id: 'dsh-mail', order: 5, label: '邮件' })
  assert.deepEqual(injected.hooks.panels.getSnapshot().map(panel => panel.id), ['plugins', 'dsh-mail', 'dsh-calendar', 'dsh-bots'])
  assert.equal(injected.hooks.bots.getSnapshot().status, 'unavailable')
  removeCalendar()
  assert.deepEqual(injected.hooks.panels.getSnapshot().map(panel => panel.id), ['plugins', 'dsh-calendar', 'dsh-bots'])
  app.triggerLocale()
  assert.deepEqual(injected.hooks.panels.getSnapshot().map(panel => panel.id), ['plugins', 'dsh-calendar', 'dsh-bots'])

  // Disposal removes every entry, factory, locale dictionary, and subscription; re-apply (HMR) works.
  app.dispose()
  assert.equal(core.entries('sidebar').length, 0)
  assert.equal(core.entries('shell.leading').length, 0)
  assert.equal(core.factories.size, 0)
  assert.equal(app.locale.registered.has('dshBotsSidebar'), false)
  const actionsBefore = core.subscribers.get('sidebar.panellist.actions')?.size ?? 0
  assert.equal(actionsBefore, 0)

  const second = makeContext(core)
  apply(second.ctx, { ui: { get: () => ({ sidebarShell: 'dsh-bots' }) } })
  assert.equal(core.entries('sidebar').length, 1)
  assert.equal(core.entries('shell.leading').length, 1)
  assert.deepEqual([...core.factories.keys()].sort(), ['sidebar.panel.icon', 'sidebar.panel.trailing'])
  second.dispose()
  assert.equal(core.entries('sidebar').length, 0)
})

test('official fallback config and an already occupied sidebar both keep the official shell untouched', () => {
  const core = new FakeSlots()
  const app = makeContext(core)
  apply(app.ctx, { ui: { get: () => ({ sidebarShell: 'official' }) } })
  assert.equal(core.entries('sidebar').length, 0)
  assert.equal(core.entries('shell.leading').length, 0)
  assert.equal(core.factories.size, 0)
  assert.ok(app.locale.registered.has('dshBotsSidebar'))
  app.dispose()

  const occupiedCore = new FakeSlots()
  const official = occupiedCore.addEntry('sidebar', { name: 'sidebar', locale: 'sidebar' }, () => null)
  const ours = makeContext(occupiedCore)
  apply(ours.ctx, undefined)
  assert.equal(occupiedCore.entries('sidebar').length, 1)
  assert.equal(occupiedCore.entries('sidebar')[0]?.options.locale, 'sidebar')
  assert.equal(occupiedCore.entries('shell.leading').length, 0)
  assert.equal(occupiedCore.factories.size, 0)
  ours.dispose()
  // Even after our plugin unloads, the official occupant remains functional.
  assert.equal(occupiedCore.entries('sidebar').length, 1)
  official()
  assert.equal(occupiedCore.entries('sidebar').length, 0)
})

test('Remote mount attaches dshBots, refreshes snapshot/board/workers, forwards changed events, and detaches on unload', async () => {
  const core = new FakeSlots()
  const namespace = makeNamespace()
  const app = makeContext(core, { withRemote: true, namespace })
  apply(app.ctx, undefined)
  const injected = callInjected(app)
  assert.equal(injected.hooks.bots.getSnapshot().status, 'idle')
  await flushMicrotasks()
  const state = injected.hooks.bots.getSnapshot()
  assert.equal(state.status, 'ready')
  assert.equal(state.snapshot?.bots[0]?.id, 'b1')
  assert.equal(state.workerRuns[0]?.workerRunId, 'w1')
  assert.deepEqual(namespace.calls.sort(), ['board', 'runs', 'snapshot'])
  const snapshotsBefore = namespace.calls.filter(call => call === 'snapshot').length

  // Best-effort dshBots/changed listener triggers a refresh.
  const listener = app.eventListener()
  assert.equal(typeof listener, 'function')
  listener?.()
  await flushMicrotasks()
  assert.equal(namespace.calls.filter(call => call === 'snapshot').length, snapshotsBefore + 1)
  injected.refreshBots()
  await flushMicrotasks()
  assert.equal(namespace.calls.filter(call => call === 'snapshot').length, snapshotsBefore + 2)

  assert.equal(app.mountedContributions().length, 1)
  app.dispose()
  assert.equal(app.unmounted(), 1)
  assert.equal(injected.hooks.bots.getSnapshot().status, 'unavailable')
  assert.equal(app.eventListener(), undefined)
})

test('Remote mount failures and missing forwarded events degrade to unavailable without throwing', async () => {
  const warn = console.warn
  const warnings: unknown[][] = []
  console.warn = (...args: unknown[]) => { warnings.push(args) }
  try {
    const core = new FakeSlots()
    const broken = makeContext(core, { withRemote: true, namespace: makeNamespace(), mount: async () => { throw new Error('mount failed') } })
    apply(broken.ctx, undefined)
    const injectedBroken = callInjected(broken)
    await flushMicrotasks()
    assert.equal(injectedBroken.hooks.bots.getSnapshot().status, 'unavailable')
    assert.ok(warnings.some(args => String(args[0]).includes('dshBots Remote unavailable')))
    broken.dispose()

    const noNamespace = makeContext(core, { withRemote: true, namespace: undefined })
    apply(noNamespace.ctx, undefined)
    const injectedEmpty = callInjected(noNamespace)
    await flushMicrotasks()
    assert.equal(injectedEmpty.hooks.bots.getSnapshot().status, 'unavailable')
    noNamespace.dispose()

    const noEvents = makeContext(core, { withRemote: true, namespace: makeNamespace(), onThrows: true })
    apply(noEvents.ctx, undefined)
    const injectedEvents = callInjected(noEvents)
    await flushMicrotasks()
    assert.equal(injectedEvents.hooks.bots.getSnapshot().status, 'ready')
    noEvents.dispose()
  } finally {
    console.warn = warn
  }
})

test('injected navigation, creation, and pin callbacks delegate to the DSH services and Remote', async () => {
  const core = new FakeSlots()
  const namespace = makeNamespace()
  const app = makeContext(core, { withRemote: true, namespace })
  apply(app.ctx, undefined)
  await flushMicrotasks()
  const injected = callInjected(app)

  injected.startSession(undefined)
  injected.startSession('ws-1')
  assert.deepEqual(app.workspaceCalls.startSession, [undefined, 'ws-1'])
  injected.toggleSidebar()
  assert.equal(app.layoutCalls.toggleSidebar, 1)
  injected.selectPanel('plugins')
  injected.selectPanel(null)
  assert.deepEqual(app.layoutCalls.selectPanel, ['plugins', null])

  injected.trackEntryClick({ menu_name: 'new_session', position: 'sidebar' })
  assert.deepEqual(app.analyticsCalls, [{ event: 'sidebar_menu_click', attributes: { menu_name: 'new_session', position: 'sidebar' } }])
  app.setAnalyticsThrows(true)
  assert.doesNotThrow(() => { injected.trackEntryClick({ menu_name: 'more', position: 'sidebar' }) })
  app.setAnalyticsThrows(false)

  // Pin state is in-memory, ignores the fixed panel, and notifies through the entryPins source.
  const pinChanges: Array<readonly string[]> = []
  injected.hooks.entryPins.subscribe(() => { pinChanges.push(injected.hooks.entryPins.getSnapshot()) })
  injected.setPinned('plugins', false)
  injected.setPinned('dsh-calendar', false)
  injected.setPinned('dsh-calendar', false)
  injected.setPinned('dsh-mail', false)
  assert.deepEqual(injected.hooks.entryPins.getSnapshot(), ['dsh-calendar', 'dsh-mail'])
  assert.deepEqual(pinChanges, [['dsh-calendar'], ['dsh-calendar', 'dsh-mail']])
  injected.setPinned('dsh-calendar', true)
  assert.deepEqual(injected.hooks.entryPins.getSnapshot(), ['dsh-mail'])
  injected.setPinned('dsh-mail', true)
  assert.deepEqual(injected.hooks.entryPins.getSnapshot(), [])

  // Main chat opens the existing Home session directly.
  const opened = await injected.openBotChat(mockBots[0]!)
  assert.deepEqual(opened, { ok: true })
  assert.deepEqual(app.workspaceCalls.openSession, ['home-1'])

  // Missing Home session: repair via ensureHomeSession, then open the repaired id.
  const repaired = await injected.openBotChat({ id: 'b1', name: 'alpha' })
  assert.deepEqual(repaired, { ok: true })
  assert.ok(namespace.calls.includes('ensure:b1'))
  assert.deepEqual(app.workspaceCalls.openSession, ['home-1', 'home-repaired'])

  // Repair failure reasons map to missing vs failed; thrown navigation maps to failed.
  namespace.ensureHomeSession = async () => ({ ok: false, error: { code: 'bots/home-session-unavailable' } }) as never
  assert.deepEqual(await injected.openBotChat({ id: 'b1', name: 'alpha' }), { ok: false, reason: 'missing' })
  namespace.ensureHomeSession = async () => ({ ok: false, error: { code: 'bots/not-ready' } }) as never
  assert.deepEqual(await injected.openBotChat({ id: 'b1', name: 'alpha' }), { ok: false, reason: 'missing' })
  namespace.ensureHomeSession = async () => ({ ok: false, error: { code: 'bots/forbidden' } }) as never
  assert.deepEqual(await injected.openBotChat({ id: 'b1', name: 'alpha' }), { ok: false, reason: 'failed' })
  namespace.ensureHomeSession = async () => ({ ok: true, value: { id: 'b1', name: 'alpha', rev: 1 } }) as never
  assert.deepEqual(await injected.openBotChat({ id: 'b1', name: 'alpha' }), { ok: false, reason: 'missing' })
  app.setThrowOnOpen(true)
  assert.deepEqual(await injected.openBotChat(mockBots[0]!), { ok: false, reason: 'failed' })
  app.setThrowOnOpen(false)

  // Worker rows open their session id or report explicit degradation.
  assert.equal(injected.openWorker({ workerRunId: 'w1', activityId: 'a1', title: 't', status: 'running', adapter: 'dsh-session', sessionId: 'worker-sess' }), 'opened')
  assert.equal(app.workspaceCalls.openSession.at(-1), 'worker-sess')
  assert.equal(injected.openWorker({ workerRunId: 'w1', activityId: 'a1', title: 't', status: 'queued', adapter: 'dsh-session' }), 'no-session')
  app.setThrowOnOpen(true)
  assert.equal(injected.openWorker({ workerRunId: 'w1', activityId: 'a1', title: 't', status: 'running', adapter: 'dsh-session', sessionId: 'worker-sess' }), 'failed')
  app.setThrowOnOpen(false)

  // createBot uses the Remote createBot with a generated requestId and refreshes afterward.
  const beforeCreate = namespace.calls.filter(call => call.startsWith('snapshot')).length
  const created = await injected.createBot('研究员')
  assert.deepEqual(created, { ok: true })
  const createCall = namespace.calls.find(call => call.startsWith('create:'))
  assert.ok(createCall !== undefined)
  const [, requestId, botName] = createCall.split(':')
  assert.match(requestId ?? '', /^req_/)
  assert.equal(botName, '研究员')
  await flushMicrotasks()
  assert.equal(namespace.calls.filter(call => call.startsWith('snapshot')).length, beforeCreate + 1)

  namespace.createBot = async () => ({ ok: false, error: { code: 'bots/conflict' } }) as never
  assert.deepEqual(await injected.createBot('dup'), { ok: false, code: 'bots/conflict' })
  namespace.createBot = (async () => { throw new Error('boom') }) as never
  assert.deepEqual(await injected.createBot('broken'), { ok: false, code: 'load-failed' })

  app.dispose()
  assert.deepEqual(await injected.createBot('after'), { ok: false, code: 'remote-unavailable' })
})

test('Bots Board main panel and sidebar entry register with Remote-backed callbacks in both shell modes', async () => {
  const core = new FakeSlots()
  const remoteCalls: string[] = []
  const base = makeNamespace()
  const namespace = {
    ...base,
    getBotsSnapshot: async () => ({ ok: true, value: { revision: 1, generatedAt: 1, bots: [{ id: 'b1', name: 'alpha' }] } }),
    getBoard: async (options?: { botId?: string; cursor?: string; limit?: number }) => {
      remoteCalls.push(`board:${options?.botId ?? '*'}:${options?.cursor ?? '-'}:${options?.limit ?? '-'}`)
      return { ok: true, value: { revision: 1, generatedAt: 1, total: 0, columns: [] } }
    },
    createBot: async (request: { name: string; folder?: string }) => {
      remoteCalls.push(`create:${request.name}:${request.folder ?? '-'}`)
      return { ok: true, value: { id: 'created', name: request.name } }
    },
    getActivity: async (activityId: string) => {
      remoteCalls.push(`activity:${activityId}`)
      return { ok: true, value: { activityId, displayId: '#1', botId: 'b1', title: 'T', status: 'in_progress', blocker: null, execution: null, rev: 1, updatedAt: 1 } }
    },
    getBot: async (botId: string) => {
      remoteCalls.push(`bot:${botId}`)
      return { ok: true, value: { id: botId, name: 'alpha', rev: 1 } }
    },
    updateBot: async (request: { botId: string; requestId: string; expectedRev?: number; patch: { name?: string } }) => {
      remoteCalls.push(`update:${request.botId}:${request.patch.name ?? ''}:${request.expectedRev ?? '-'}`)
      return { ok: true, value: { id: request.botId, name: request.patch.name ?? 'alpha', rev: (request.expectedRev ?? 0) + 1 } }
    },
    answerBlocker: async (request: { activityId: string; expectedRev: number; askEventId: string }) => {
      remoteCalls.push(`answer:${request.activityId}:${request.expectedRev}:${request.askEventId}`)
      return { ok: true, value: { activityId: request.activityId, displayId: '#1', botId: 'b1', title: 'T', status: 'in_progress', blocker: null, execution: null, rev: request.expectedRev + 1, updatedAt: 1 } }
    },
    listWorkerRuns: async (options?: { activityId?: string }) => {
      remoteCalls.push(`runs:${options?.activityId ?? '*'}`)
      return { ok: true, value: [] }
    },
  }
  const app = makeContext(core, { withRemote: true, namespace })
  apply(app.ctx, undefined)
  await flushMicrotasks()

  const main = core.entries('main').find(entry => entry.options.key === 'dsh-bots')
  assert.ok(main !== undefined, 'main keyed panel registered')
  assert.equal(main.options.name, 'main')
  assert.equal(main.options.locale, 'dshBotsSidebar')
  assert.equal(typeof main.options.inject, 'function')
  assert.notEqual(main.component, undefined)
  const panelEntry = core.entries('sidebar.panellist').find(entry => entry.options.id === 'dsh-bots')
  assert.ok(panelEntry !== undefined, 'sidebar.panellist entry registered')
  assert.equal(panelEntry.options.name, 'sidebar.panellist')
  assert.equal(panelEntry.options.order, 15)
  assert.equal(typeof panelEntry.options.label, 'function')
  assert.equal((panelEntry.options.label as () => string)(), 'Bots 看板')
  assert.equal(panelEntry.options.locale, 'dshBotsSidebar')
  assert.notEqual(panelEntry.component, undefined)

  const injected = callInjected(app)
  injected.openBoard?.()
  assert.equal(app.layoutCalls.selectPanel.at(-1), 'dsh-bots')

  const face = (main.options.inject as () => Record<string, unknown>)() as {
    loadBoard: () => Promise<void>
    setBoardFilter: (botId?: string) => Promise<void>
    readActivity: (activityId: string) => Promise<{ ok: boolean }>
    answerBlocker: (request: unknown) => Promise<{ ok: boolean }>
    readBotDetail: (botId: string) => Promise<{ ok: boolean }>
    saveBot: (request: unknown) => Promise<{ ok: boolean }>
    loadWorkerRuns: (activityId: string) => Promise<{ ok: boolean }>
    createBot: (name: string, folder?: string) => Promise<{ ok: boolean }>
    refreshBots: () => void
    hooks: {
      bots: { getSnapshot(): { status: string } }
      board: { getSnapshot(): { status: string } }
    }
  }
  assert.equal(face.hooks.bots.getSnapshot().status, 'ready')
  assert.equal(face.hooks.board.getSnapshot().status, 'idle')

  await face.loadBoard()
  await face.setBoardFilter('b1')
  assert.equal((await face.readActivity('a1')).ok, true)
  assert.equal((await face.answerBlocker({ requestId: 'req-a1', activityId: 'a1', expectedRev: 1, askEventId: 'evt', answer: { kind: 'text', value: 'ok' } })).ok, true)
  assert.equal((await face.readBotDetail('b1')).ok, true)
  assert.equal((await face.saveBot({ requestId: 'req-s1', botId: 'b1', patch: { name: 'beta' }, expectedRev: 2 })).ok, true)
  assert.equal((await face.loadWorkerRuns('a1')).ok, true)
  assert.equal((await face.createBot('Gamma', 'gamma-bot')).ok, true)
  face.refreshBots()
  await flushMicrotasks()
  for (const expected of [
    'board:*:-:50', 'board:b1:-:50', 'activity:a1', 'answer:a1:1:evt', 'bot:b1',
    'update:b1:beta:2', 'runs:a1', 'create:Gamma:gamma-bot',
  ]) {
    assert.ok(remoteCalls.includes(expected), `missing Remote call ${expected}`)
  }

  // Sidebar-injected callbacks share the same Remote-backed store.
  assert.equal((await injected.readActivity?.('a2'))?.ok, true)
  assert.equal((await injected.readBotDetail?.('b2'))?.ok, true)
  assert.equal((await injected.saveBot?.({ requestId: 'req-s2', botId: 'b2', expectedRev: 1, patch: {} }))?.ok, true)
  assert.equal((await injected.answerBlocker?.({ requestId: 'req-a2', activityId: 'a2', expectedRev: 1, askEventId: 'evt', answer: { kind: 'text', value: 'ok' } }))?.ok, true)
  assert.equal((await injected.loadWorkerRuns?.({ activityId: 'a3' }))?.ok, true)
  assert.deepEqual(await injected.createBot('Delta', 'delta'), { ok: true })
  for (const expected of ['activity:a2', 'bot:b2', 'answer:a2:1:evt', 'runs:a3', 'create:Delta:delta']) {
    assert.ok(remoteCalls.includes(expected), `missing injected Remote call ${expected}`)
  }

  app.dispose()
  assert.equal(core.entries('main').find(entry => entry.options.key === 'dsh-bots'), undefined)
  assert.equal(core.entries('sidebar.panellist').find(entry => entry.options.id === 'dsh-bots'), undefined)
  assert.equal(core.entries('sidebar').length, 0)
  assert.equal(core.factories.size, 0)

  // Official-shell fallback keeps its shell untouched but still registers the board panel entry.
  const officialCore = new FakeSlots()
  const officialApp = makeContext(officialCore, { withRemote: true, namespace: makeNamespace() })
  apply(officialApp.ctx, { ui: { get: () => ({ sidebarShell: 'official' }) } })
  await flushMicrotasks()
  assert.ok(officialCore.entries('main').some(entry => entry.options.key === 'dsh-bots'))
  assert.ok(officialCore.entries('sidebar.panellist').some(entry => entry.options.id === 'dsh-bots'))
  assert.equal(officialCore.entries('sidebar').length, 0)
  assert.equal(officialCore.entries('shell.leading').length, 0)
  assert.equal(officialCore.factories.size, 0)
  officialApp.dispose()
  assert.equal(officialCore.entries('main').some(entry => entry.options.key === 'dsh-bots'), false)
  assert.equal(officialCore.entries('sidebar.panellist').some(entry => entry.options.id === 'dsh-bots'), false)
})
