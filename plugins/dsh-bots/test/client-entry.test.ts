/** R6 Client entry tests: public-slot registrations, shell mode resolution, Remote mount, and cleanup. */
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
  readonly withWorkspace?: boolean
  readonly workspacesList?: { getSnapshot(): { readonly items?: readonly { readonly sessionIds?: readonly string[] }[] } }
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
      entriesOfSlot: (key: string) => core.entriesOfSlot(key),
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
  const layoutCalls = { selectPanel: [] as Array<string | null> }
  const workspaceCalls = { openSession: [] as unknown[] }
  const layout = { toggleSidebar: () => {}, selectPanel: (id: string | null) => { layoutCalls.selectPanel.push(id) } }
  let throwOnOpen = false
  const workspace: Record<string, unknown> = {
    startSession: () => {},
    openSession: (id: unknown) => {
      if (throwOnOpen) throw new Error('session missing')
      workspaceCalls.openSession.push(id)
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
    ...(remote === undefined ? {} : { remote }),
  }
  if (options.withWorkspace === false) delete services.uiWorkspace
  const ctx = {
    effect(fn: () => (() => void) | void) {
      const cleanup = fn()
      if (typeof cleanup === 'function') cleanups.push(cleanup)
    },
    get(name: string) {
      if (name === 'remote') return remote
      if (name === 'remote.dshBots' || name === 'remote:dshBots') return (remote as { dshBots?: unknown } | undefined)?.dshBots
      if (name === 'workspaces') return options.workspacesList === undefined ? undefined : { list: options.workspacesList }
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
    slots: created.slots,
    locale,
    layout,
    uiWorkspace: options.withWorkspace === false ? undefined : workspace,
  }
  return {
    ctx: ctx as never,
    cleanups,
    core,
    locale,
    layoutCalls,
    workspaceCalls,
    remote,
    workspacesList: options.workspacesList,
    mountedContributions: () => mountedContributions,
    unmounted: () => unmounted,
    eventListener: () => eventListener,
    triggerLocale: () => { for (const listener of [...localeSubscribers]) listener() },
    setThrowOnOpen: (value: boolean) => { throwOnOpen = value },
    dispose() { for (const cleanup of cleanups.splice(0).reverse()) cleanup() },
  }
}

const mockBots: BotSummaryDto[] = [{
  id: 'b1', name: 'alpha', homeSessionId: 'home-1', lastMessagePreview: 'hi', lastMessageAt: 10,
}]
const mockRun: WorkerRunDto = {
  workerRunId: 'w1', issueId: 'ISS-7', botId: 'b1', adapter: 'dsh-session', status: 'running', attempt: 1, sessionId: 'worker-sess',
}

function makeNamespace(overrides: Partial<Record<string, unknown>> = {}) {
  const calls: string[] = []
  const namespace = {
    calls,
    getBotsSnapshot: async () => { calls.push('snapshot'); return { ok: true, value: { revision: 1, generatedAt: 1, bots: mockBots } } },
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

test('sidebarShellOf defaults to two-column and selects official only on explicit official', () => {
  assert.equal(sidebarShellOf(undefined), 'two-column')
  assert.equal(sidebarShellOf(null), 'two-column')
  assert.equal(sidebarShellOf({}), 'two-column')
  assert.equal(sidebarShellOf({ ui: { get: () => undefined } }), 'two-column')
  assert.equal(sidebarShellOf({ ui: { get: () => ({ sidebarShell: 'official' }) } }), 'official')
  assert.equal(sidebarShellOf({ ui: { get: () => ({ sidebarShell: 'two-column' }) } }), 'two-column')
  assert.equal(sidebarShellOf({ ui: { get: () => ({ sidebarShell: 'dsh-bots' }) } }), 'two-column')
  assert.equal(sidebarShellOf({ ui: { get: () => { throw new Error('late config') } } }), 'two-column')
})

test('apply registers only public Bots slots: panellist 12, trailing, main keyed, rail list keyed, and locale', () => {
  const core = new FakeSlots()
  core.addEntry('sidebar.panellist', { name: 'sidebar.panellist', id: 'dsh-calendar', order: 10, label: () => '日历' })
  const app = makeContext(core)
  assert.equal(name, 'dsh-bots')
  assert.deepEqual(inject, ['slots', 'layout', 'uiWorkspace', 'locale'])
  apply(app.ctx, { ui: { get: () => ({ sidebarShell: 'two-column' }) } })

  // R6 removed the self-built sidebar shell: the plugin never claims sidebar or shell.leading single slots.
  assert.equal(core.entries('sidebar').length, 0)
  assert.equal(core.entries('shell.leading').length, 0)

  const panelEntry = core.entries('sidebar.panellist').find(entry => entry.options.id === 'dsh-bots')
  assert.ok(panelEntry !== undefined)
  assert.equal(panelEntry.options.name, 'sidebar.panellist')
  assert.equal(panelEntry.options.order, 12)
  assert.equal(panelEntry.options.locale, 'dshBotsSidebar')
  assert.equal(typeof panelEntry.options.label, 'function')
  assert.equal((panelEntry.options.label as () => string)(), 'Bots')
  assert.notEqual(panelEntry.component, undefined)

  const trailing = core.entries('sidebar.panellist.trailing').find(entry => entry.options.id === 'dsh-bots')
  assert.ok(trailing !== undefined)
  assert.equal(trailing.options.name, 'sidebar.panellist.trailing')
  assert.equal(typeof trailing.options.inject, 'function')
  assert.notEqual(trailing.component, undefined)

  const main = core.entries('main').find(entry => entry.options.key === 'dsh-bots')
  assert.ok(main !== undefined)
  assert.equal(main.options.name, 'main')
  assert.equal(main.options.locale, 'dshBotsSidebar')
  assert.equal(typeof main.options.inject, 'function')
  assert.notEqual(main.component, undefined)

  // R6 two-column fork: keyed right-column list entry for the dsh-bots rail item.
  const railList = core.entries('sidebar.rail.list').find(entry => entry.options.key === 'dsh-bots')
  assert.ok(railList !== undefined)
  assert.equal(railList.options.name, 'sidebar.rail.list')
  assert.equal(railList.options.locale, 'dshBotsSidebar')
  assert.equal(typeof railList.options.inject, 'function')
  assert.notEqual(railList.component, undefined)

  assert.ok(app.locale.registered.has('dshBotsSidebar'))
  const banks = app.locale.registered.get('dshBotsSidebar')!
  assert.equal(banks.zh?.['bots.title'], 'Bots')
  assert.equal(banks.en?.['bots.title'], 'Bots')

  app.dispose()
  assert.equal(core.entries('sidebar').length, 0)
  assert.equal(core.entries('shell.leading').length, 0)
  assert.equal(core.entries('sidebar.panellist').some(entry => entry.options.id === 'dsh-bots'), false)
  assert.equal(core.entries('sidebar.panellist.trailing').some(entry => entry.options.id === 'dsh-bots'), false)
  assert.equal(core.entries('main').some(entry => entry.options.key === 'dsh-bots'), false)
  assert.equal(core.entries('sidebar.rail.list').some(entry => entry.options.key === 'dsh-bots'), false)
  assert.equal(app.locale.registered.has('dshBotsSidebar'), false)

  // Re-apply after unload (HMR) registers the same public slots again.
  const second = makeContext(core)
  apply(second.ctx, { ui: { get: () => ({ sidebarShell: 'two-column' }) } })
  assert.ok(core.entries('sidebar.panellist').some(entry => entry.options.id === 'dsh-bots'))
  assert.ok(core.entries('main').some(entry => entry.options.key === 'dsh-bots'))
  assert.equal(core.entries('sidebar').length, 0)
  second.dispose()
})

test('official shell mode keeps the same public-slot registrations (Host patch owns the shell rows)', () => {
  const core = new FakeSlots()
  const app = makeContext(core)
  apply(app.ctx, { ui: { get: () => ({ sidebarShell: 'official' }) } })
  assert.ok(core.entries('sidebar.panellist').some(entry => entry.options.id === 'dsh-bots'))
  assert.ok(core.entries('sidebar.panellist.trailing').some(entry => entry.options.id === 'dsh-bots'))
  assert.ok(core.entries('main').some(entry => entry.options.key === 'dsh-bots'))
  assert.ok(core.entries('sidebar.rail.list').some(entry => entry.options.key === 'dsh-bots'))
  assert.equal(core.entries('sidebar').length, 0)
  assert.equal(core.entries('shell.leading').length, 0)
  app.dispose()
})

test('Remote mount attaches dshBots, refreshes snapshot/workers, forwards changed events, and detaches on unload', async () => {
  const core = new FakeSlots()
  const namespace = makeNamespace()
  const app = makeContext(core, { withRemote: true, namespace })
  apply(app.ctx, { ui: { get: () => ({ sidebarShell: 'two-column' }) } })
  const main = core.entries('main').find(entry => entry.options.key === 'dsh-bots')!
  const face = (main.options.inject as () => Record<string, unknown>)() as {
    hooks: { bots: { getSnapshot(): { status: string; snapshot?: { bots: BotSummaryDto[] }; workerRuns: WorkerRunDto[] } } }
    refreshBots: () => void
  }
  assert.equal(face.hooks.bots.getSnapshot().status, 'idle')
  await flushMicrotasks()
  const state = face.hooks.bots.getSnapshot()
  assert.equal(state.status, 'ready')
  assert.equal(state.snapshot?.bots[0]?.id, 'b1')
  assert.equal(state.workerRuns[0]?.workerRunId, 'w1')
  assert.deepEqual(namespace.calls.sort(), ['runs', 'snapshot'])
  const snapshotsBefore = namespace.calls.filter(call => call === 'snapshot').length
  const listener = app.eventListener()
  assert.equal(typeof listener, 'function')
  listener?.()
  await flushMicrotasks()
  assert.equal(namespace.calls.filter(call => call === 'snapshot').length, snapshotsBefore + 1)
  face.refreshBots()
  await flushMicrotasks()
  assert.equal(namespace.calls.filter(call => call === 'snapshot').length, snapshotsBefore + 2)
  assert.equal(app.mountedContributions().length, 1)
  app.dispose()
  assert.equal(app.unmounted(), 1)
  assert.equal(face.hooks.bots.getSnapshot().status, 'unavailable')
  assert.equal(app.eventListener(), undefined)
})

test('Remote mount failures and missing forwarded events degrade to unavailable without throwing', async () => {
  const warn = console.warn
  const warnings: unknown[][] = []
  console.warn = (...args: unknown[]) => { warnings.push(args) }
  try {
    const core = new FakeSlots()
    const broken = makeContext(core, { withRemote: true, namespace: makeNamespace(), mount: async () => { throw new Error('mount failed') } })
    apply(broken.ctx, { ui: { get: () => ({ sidebarShell: 'two-column' }) } })
    const brokenMain = core.entries('main').find(entry => entry.options.key === 'dsh-bots')!
    const brokenFace = (brokenMain.options.inject as () => { hooks: { bots: { getSnapshot(): { status: string } } } })()
    await flushMicrotasks()
    assert.equal(brokenFace.hooks.bots.getSnapshot().status, 'unavailable')
    assert.ok(warnings.some(args => String(args[0]).includes('dshBots Remote unavailable')))
    broken.dispose()

    const noNamespace = makeContext(core, { withRemote: true, namespace: undefined })
    apply(noNamespace.ctx, { ui: { get: () => ({ sidebarShell: 'two-column' }) } })
    await flushMicrotasks()
    const noNsMain = core.entries('main').find(entry => entry.options.key === 'dsh-bots')!
    const noNsFace = (noNsMain.options.inject as () => { hooks: { bots: { getSnapshot(): { status: string } } } })()
    assert.equal(noNsFace.hooks.bots.getSnapshot().status, 'unavailable')
    noNamespace.dispose()

    const noEvents = makeContext(core, { withRemote: true, namespace: makeNamespace(), onThrows: true })
    apply(noEvents.ctx, { ui: { get: () => ({ sidebarShell: 'two-column' }) } })
    await flushMicrotasks()
    const noEvMain = core.entries('main').find(entry => entry.options.key === 'dsh-bots')!
    const noEvFace = (noEvMain.options.inject as () => { hooks: { bots: { getSnapshot(): { status: string } } } })()
    assert.equal(noEvFace.hooks.bots.getSnapshot().status, 'ready')
    noEvents.dispose()
  } finally {
    console.warn = warn
  }
})

test('panel and rail-list callbacks: navigation, Remote-backed reads/writes, and missing-workspace degradation', async () => {
  const core = new FakeSlots()
  const remoteCalls: string[] = []
  const base = makeNamespace()
  const namespace = {
    ...base,
    getBotsSnapshot: async () => ({
      ok: true,
      value: { revision: 1, generatedAt: 1, bots: [{ id: 'b1', name: 'alpha', counts: { needsYou: 2, waiting: 0, inProgress: 0, total: 2, runningWorkers: 0 } }] },
    }),
    getBot: async (botId: string) => {
      remoteCalls.push(`bot:${botId}`)
      return { ok: true, value: { id: botId, name: 'alpha', rev: 1, homeSessionId: 'home-1', homeSessionState: 'ready' } }
    },
    updateBot: async (request: { botId: string; requestId: string; expectedRev?: number; patch: { name?: string } }) => {
      remoteCalls.push(`update:${request.botId}:${request.patch.name ?? ''}:${request.expectedRev ?? '-'}`)
      return { ok: true, value: { id: request.botId, name: request.patch.name ?? 'alpha', rev: (request.expectedRev ?? 0) + 1 } }
    },
    archiveBot: async (request: { botId: string; requestId: string }) => {
      remoteCalls.push(`archive:${request.botId}:${request.requestId}`)
      return { ok: true, value: { id: request.botId, name: 'alpha', rev: 2, archivedAt: 5 } }
    },
    restoreBot: async (request: { botId: string; requestId: string }) => {
      remoteCalls.push(`restore:${request.botId}:${request.requestId}`)
      return { ok: true, value: { id: request.botId, name: 'alpha', rev: 3 } }
    },
    ensureHomeSession: async (botId: string) => {
      remoteCalls.push(`ensure:${botId}`)
      return { ok: true, value: { id: botId, name: 'alpha', rev: 2, homeSessionId: 'home-2', homeSessionState: 'ready' } }
    },
    listChannelLinks: async () => {
      remoteCalls.push('listChannelLinks')
      return { ok: true, value: [{ roomId: 'room_1', name: 'Team', channelId: 'CHN-1', memberBotIds: ['b1'], replyMode: 'mentions', maxRequestDepth: 4 }] }
    },
  }
  const app = makeContext(core, { withRemote: true, namespace })
  apply(app.ctx, { ui: { get: () => ({ sidebarShell: 'two-column' }) } })
  await flushMicrotasks()

  const main = core.entries('main').find(entry => entry.options.key === 'dsh-bots')!
  const face = (main.options.inject as () => Record<string, any>)()
  assert.equal(face.hooks.bots.getSnapshot().status, 'ready')
  assert.deepEqual(face.ui.getSnapshot(), { query: '', createOpen: false, tab: 'bots' })
  assert.equal((await face.loadBotDetail('b1')).ok, true)
  assert.equal((await face.saveBot({ requestId: 'req-s1', botId: 'b1', patch: { name: 'beta' }, expectedRev: 2 })).ok, true)
  assert.equal((await face.createBot('Gamma', 'gamma-bot')).ok, true)
  assert.equal((await face.ensureHomeSession('b1')).ok, true)
  assert.equal((await face.archiveBot({ requestId: 'req-a1', botId: 'b1' })).ok, true)
  assert.equal((await face.restoreBot({ requestId: 'req-r1', botId: 'b1' })).ok, true)
  face.openSession('home-1')
  assert.deepEqual(app.workspaceCalls.openSession, ['home-1'])
  // A Home session with no Workspace attribution is ensured first, so the
  // returned (repaired/attached) session id opens in a usable Workspace view.
  assert.equal((await face.openBotChat({ id: 'b1', name: 'alpha', homeSessionId: 'home-1' })).ok, true)
  assert.deepEqual(app.workspaceCalls.openSession, ['home-1', 'home-2'])
  // Already attributed to the Bots Workspace: opens directly without ensure.
  const ensureCallsBefore = remoteCalls.filter(call => call.startsWith('ensure:')).length
  assert.equal((await face.openBotChat({ id: 'b1', name: 'alpha', homeSessionId: 'home-1', workspaceId: 'ws-bots' })).ok, true)
  assert.deepEqual(app.workspaceCalls.openSession, ['home-1', 'home-2', 'home-1'])
  assert.equal(remoteCalls.filter(call => call.startsWith('ensure:')).length, ensureCallsBefore)
  face.openAgentChannels()
  assert.equal(app.layoutCalls.selectPanel.at(-1), 'agent-channels')
  face.refreshChannelLinks()
  await flushMicrotasks()
  assert.ok(remoteCalls.includes('listChannelLinks'))
  assert.equal(face.hooks.bots.getSnapshot().channelLinksStatus, 'ready')
  face.refreshBots()
  await flushMicrotasks()
  for (const expected of [
    'bot:b1', 'update:b1:beta:2', 'ensure:b1', 'archive:b1:req-a1', 'restore:b1:req-r1',
  ]) {
    assert.ok(remoteCalls.includes(expected), `missing Remote call ${expected}`)
  }
  assert.ok(namespace.calls.some(call => call.startsWith('create:req_')), 'createBot sent an idempotent request')

  // Rail-list face: same Remote-backed store plus navigation callbacks.
  const railList = core.entries('sidebar.rail.list').find(entry => entry.options.key === 'dsh-bots')!
  const railFace = (railList.options.inject as () => Record<string, any>)()
  assert.equal(railFace.hooks.bots.getSnapshot().status, 'ready')
  assert.equal((await railFace.openBotChat({ id: 'b1', name: 'alpha', homeSessionId: 'home-1' })).ok, true)
  assert.equal(app.workspaceCalls.openSession.at(-1), 'home-2')
  assert.equal(railFace.openWorker({ workerRunId: 'w1', title: 't', status: 'running', adapter: 'dsh-session', sessionId: 'worker-sess' }), 'opened')
  assert.equal(railFace.openWorker({ workerRunId: 'w1', title: 't', status: 'queued', adapter: 'dsh-session' }), 'no-session')
  assert.deepEqual(await railFace.createBot('Delta', 'delta'), { ok: true })
  railFace.openBotSettings('b1')
  assert.equal(app.layoutCalls.selectPanel.at(-1), 'dsh-bots')
  assert.equal(face.ui.getSnapshot().selectedBotId, 'b1')
  railFace.openAgentChannels()
  assert.equal(app.layoutCalls.selectPanel.at(-1), 'agent-channels')
  railFace.openSession('home-1')
  assert.equal(app.workspaceCalls.openSession.at(-1), 'home-1')
  railFace.refreshBots()
  await flushMicrotasks()

  // Missing session open degrades to a failed result rather than throwing.
  app.setThrowOnOpen(true)
  assert.deepEqual(await face.openBotChat({ id: 'b1', name: 'alpha', homeSessionId: 'home-1', workspaceId: 'ws-bots' }), { ok: false, reason: 'failed' })
  assert.equal(railFace.openWorker({ workerRunId: 'w1', title: 't', status: 'running', adapter: 'dsh-session', sessionId: 'worker-sess' }), 'failed')
  app.setThrowOnOpen(false)

  // Home repair failure reasons map to missing vs failed.
  namespace.ensureHomeSession = async () => ({ ok: false, error: { code: 'bots/home-session-unavailable' } }) as never
  assert.deepEqual(await face.openBotChat({ id: 'b1', name: 'alpha' }), { ok: false, reason: 'missing' })
  namespace.ensureHomeSession = async () => ({ ok: false, error: { code: 'bots/not-ready' } }) as never
  assert.deepEqual(await face.openBotChat({ id: 'b1', name: 'alpha' }), { ok: false, reason: 'missing' })
  namespace.ensureHomeSession = async () => ({ ok: false, error: { code: 'bots/forbidden' } }) as never
  assert.deepEqual(await face.openBotChat({ id: 'b1', name: 'alpha' }), { ok: false, reason: 'failed' })
  namespace.ensureHomeSession = async () => ({ ok: true, value: { id: 'b1', name: 'alpha', rev: 1 } }) as never
  assert.deepEqual(await face.openBotChat({ id: 'b1', name: 'alpha' }), { ok: false, reason: 'missing' })

  app.dispose()
  assert.deepEqual(await face.createBot('after'), { ok: false, code: 'remote-unavailable' })
})

test('R5 removed the dsh-bots-groups panel and R6 removed the self-built shell: no groups entry or panel is registered', async () => {
  const core = new FakeSlots()
  const app = makeContext(core, { withRemote: true, namespace: makeNamespace() })
  apply(app.ctx, { ui: { get: () => ({ sidebarShell: 'two-column' }) } })
  await flushMicrotasks()
  assert.equal(core.entries('main').find(entry => entry.options.key === 'dsh-bots-groups'), undefined)
  assert.equal(core.entries('sidebar.panellist').find(entry => entry.options.id === 'dsh-bots-groups'), undefined)
  assert.equal(core.entries('sidebar').length, 0)
  assert.equal(core.entries('shell.leading').length, 0)
  assert.ok(core.entries('main').some(entry => entry.options.key === 'dsh-bots'))
  app.dispose()
})

test('subscribeChanges stream refreshes stores on change frames and aborts on unload', async () => {
  const core = new FakeSlots()
  const streamSignals: AbortSignal[] = []
  let releaseFrame: (() => void) | undefined
  const namespace = makeNamespace({
    subscribeChanges: async function* (signal?: AbortSignal) {
      if (signal !== undefined) streamSignals.push(signal)
      await new Promise<void>((resolve) => { releaseFrame = resolve })
      yield { revision: 2, scope: 'bot', botId: 'b1' }
      await new Promise<void>((resolve) => {
        if (signal?.aborted === true) resolve()
        else signal?.addEventListener('abort', () => resolve(), { once: true })
      })
    },
  })
  const app = makeContext(core, { withRemote: true, namespace })
  apply(app.ctx, undefined)
  await flushMicrotasks()
  assert.equal(streamSignals.length, 1)
  const snapshotCalls = namespace.calls.filter(call => call.startsWith('snapshot')).length
  assert.ok(snapshotCalls >= 1)
  releaseFrame?.()
  await flushMicrotasks()
  assert.equal(namespace.calls.filter(call => call.startsWith('snapshot')).length > snapshotCalls, true)
  app.dispose()
  await flushMicrotasks()
  assert.equal(streamSignals[0]?.aborted, true)
})

test('openBotChat ensures an unattached Home session, waits for the Bots workspace, and opens it; attributed sessions open directly', async () => {
  const core = new FakeSlots()
  const calls: string[] = []
  const namespace = {
    ...makeNamespace(),
    getBotsSnapshot: async () => ({
      ok: true,
      value: { revision: 1, generatedAt: 1, bots: [{ id: 'b1', name: 'alpha', homeSessionId: 'home-1' }] },
    }),
    ensureHomeSession: async (botId: string) => {
      calls.push(`ensure:${botId}`)
      // Simulate the host attaching the Home session to the Bots workspace.
      workspaceState.items = [{ sessionIds: ['home-1'] }]
      return { ok: true, value: { id: botId, name: 'alpha', rev: 2, homeSessionId: 'home-1', homeSessionState: 'ready', workspaceId: 'ws-bots' } }
    },
  }
  const workspaceState: { items: Array<{ sessionIds: string[] }> } = { items: [] }
  const app = makeContext(core, {
    withRemote: true,
    namespace,
    workspacesList: { getSnapshot: () => workspaceState },
  })
  apply(app.ctx, { ui: { get: () => ({ sidebarShell: 'two-column' }) } })
  await flushMicrotasks()
  const main = core.entries('main').find(entry => entry.options.key === 'dsh-bots')!
  const face = (main.options.inject as () => Record<string, any>)()
  assert.equal((await face.openBotChat({ id: 'b1', name: 'alpha', homeSessionId: 'home-1' })).ok, true)
  assert.deepEqual(calls, ['ensure:b1'])
  assert.deepEqual(app.workspaceCalls.openSession, ['home-1'])
  // Once attributed to a workspace, no ensure call is made.
  assert.equal((await face.openBotChat({ id: 'b1', name: 'alpha', homeSessionId: 'home-1', workspaceId: 'ws-bots' })).ok, true)
  assert.deepEqual(calls, ['ensure:b1'])
  assert.deepEqual(app.workspaceCalls.openSession, ['home-1', 'home-1'])
  app.dispose()
})

test('missing uiWorkspace degrades navigation callbacks without throwing', async () => {
  const core = new FakeSlots()
  const app = makeContext(core, { withRemote: true, namespace: makeNamespace(), withWorkspace: false })
  apply(app.ctx, { ui: { get: () => ({ sidebarShell: 'two-column' }) } })
  await flushMicrotasks()
  const main = core.entries('main').find(entry => entry.options.key === 'dsh-bots')!
  const face = (main.options.inject as () => Record<string, any>)()
  assert.deepEqual(await face.openBotChat({ id: 'b1', name: 'alpha', homeSessionId: 'home-1' }), { ok: false, reason: 'failed' })
  assert.equal(face.openSession('s1'), undefined)
  app.dispose()
})
