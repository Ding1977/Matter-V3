import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { BotsStore, startRefreshLoop, type BotsRemoteApi, type RemoteOutcome } from '../src/client/bots-store.ts'
import type { ActivityBoardDto, BotDetailDto, BotSummaryDto, BotsSnapshotDto, WorkerRunDto } from '../src/shared/remote-types.ts'

const ok = <T>(value: T): RemoteOutcome<T> => ({ ok: true, value })
const fail = <T>(code: string, message?: string): RemoteOutcome<T> => ({ ok: false, error: { code, message } })

function snapshot(bots: BotSummaryDto[], revision = 1): BotsSnapshotDto {
  return { revision, generatedAt: 100, bots }
}

function fixtureBot(id: string, patch: Partial<BotSummaryDto> = {}): BotSummaryDto {
  return { id, name: id, ...patch }
}

const boardOne: ActivityBoardDto = {
  revision: 2,
  generatedAt: 100,
  total: 1,
  columns: [{
    key: 'in_progress', status: 'in_progress',
    activities: [{
      activityId: 'a1', displayId: '#1', botId: 'b1', title: 'Task One', status: 'in_progress',
      blocker: null, execution: null, rev: 1, updatedAt: 10,
    }],
  }],
}
const runOne: WorkerRunDto = {
  workerRunId: 'w1', activityId: 'a1', botId: 'b1', adapter: 'dsh-session', status: 'running', attempt: 1, startedAt: 10,
}
const detail = (id: string, homeSessionId?: string): BotDetailDto => ({ id, name: id, homeSessionId, rev: 1 })

interface ApiFixture {
  readonly api: BotsRemoteApi
  readonly calls: string[]
  snapshot: () => Promise<RemoteOutcome<BotsSnapshotDto>>
  board: () => Promise<RemoteOutcome<ActivityBoardDto>>
  runs: () => Promise<RemoteOutcome<readonly WorkerRunDto[]>>
  create: () => Promise<RemoteOutcome<BotSummaryDto>>
  ensure: () => Promise<RemoteOutcome<BotDetailDto>>
}

function makeApi(): ApiFixture {
  const fixture: ApiFixture = {
    calls: [],
    snapshot: async () => ok(snapshot([])),
    board: async () => ok(boardOne),
    runs: async () => ok([runOne]),
    create: async () => ok(fixtureBot('created')),
    ensure: async () => ok(detail('b1', 'home-session')),
    api: {} as BotsRemoteApi,
  }
  const api: BotsRemoteApi = {
    getBotsSnapshot: () => { fixture.calls.push('snapshot'); return fixture.snapshot() },
    getBoard: () => { fixture.calls.push('board'); return fixture.board() },
    listWorkerRuns: () => { fixture.calls.push('runs'); return fixture.runs() },
    createBot: () => { fixture.calls.push('create'); return fixture.create() },
    ensureHomeSession: () => { fixture.calls.push('ensure'); return fixture.ensure() },
  }
  ;(fixture as { api: BotsRemoteApi }).api = api
  return fixture
}

async function flush(): Promise<void> {
  await new Promise<void>(resolve => { setTimeout(resolve, 0) })
}

test('BotsStore starts idle, attaches loading, joins the three read models, and detaches unavailable', async () => {
  const store = new BotsStore({ now: () => 1234 })
  assert.equal(store.getSnapshot().status, 'idle')
  const changes: string[] = []
  const stop = store.subscribe(() => { changes.push(store.getSnapshot().status) })
  const fixture = makeApi()
  fixture.snapshot = async () => ok(snapshot([fixtureBot('b1', { lastMessagePreview: 'hello' })], 7))
  store.attach(fixture.api)
  assert.equal(store.getSnapshot().status, 'loading')
  assert.equal(store.getSnapshot().refreshing, true)
  await flush()
  const state = store.getSnapshot()
  assert.equal(state.status, 'ready')
  assert.equal(state.refreshing, false)
  assert.equal(state.snapshot?.revision, 7)
  assert.equal(state.board?.columns[0]?.activities[0]?.title, 'Task One')
  assert.equal(state.workerRuns.length, 1)
  assert.equal(state.updatedAt, 1234)
  assert.equal(state.error, undefined)
  const view = store.view()
  assert.equal(view.bots.length, 1)
  assert.equal(view.workersByBot.get('b1')?.[0]?.title, 'Task One')
  assert.ok(changes.includes('loading') && changes.includes('ready'))
  assert.deepEqual(fixture.calls.sort(), ['board', 'runs', 'snapshot'])
  store.detach()
  assert.equal(store.getSnapshot().status, 'unavailable')
  assert.deepEqual(store.view().bots, [])
  stop()
  store.dispose()
})

test('empty snapshot is ready with zero Bots; board and worker failures degrade independently', async () => {
  const store = new BotsStore()
  const fixture = makeApi()
  fixture.snapshot = async () => ok(snapshot([]))
  fixture.board = async () => fail('bots/not-ready')
  fixture.runs = async () => { throw new Error('network') }
  store.attach(fixture.api)
  await flush()
  const state = store.getSnapshot()
  assert.equal(state.status, 'ready')
  assert.deepEqual(state.snapshot?.bots, [])
  assert.equal(state.board, undefined)
  assert.deepEqual(state.workerRuns, [])
  store.detach()
})

test('snapshot failure reports an error code, keeps no fake data, and retry clears it', async () => {
  const store = new BotsStore()
  const fixture = makeApi()
  let failing = true
  fixture.snapshot = async () => failing ? fail('bots/not-ready') : ok(snapshot([fixtureBot('b1')]))
  store.attach(fixture.api)
  await flush()
  assert.equal(store.getSnapshot().status, 'error')
  assert.equal(store.getSnapshot().error, 'bots/not-ready')
  assert.equal(store.getSnapshot().snapshot, undefined)
  assert.equal(store.getSnapshot().refreshing, false)
  failing = false
  await store.refresh()
  assert.equal(store.getSnapshot().status, 'ready')
  assert.equal(store.getSnapshot().error, undefined)
  assert.equal(store.getSnapshot().snapshot?.bots.length, 1)
  store.detach()
})

test('thrown snapshot failures become load-failed; stale errors keep existing data', async () => {
  const store = new BotsStore()
  const fixture = makeApi()
  fixture.snapshot = async () => { throw new Error('boom') }
  store.attach(fixture.api)
  await flush()
  assert.equal(store.getSnapshot().status, 'error')
  assert.equal(store.getSnapshot().error, 'load-failed')
  assert.equal(store.getSnapshot().snapshot, undefined)

  fixture.snapshot = async () => ok(snapshot([fixtureBot('b1')]))
  await store.refresh()
  assert.equal(store.getSnapshot().status, 'ready')
  fixture.snapshot = async () => fail('bots/forbidden')
  await store.refresh()
  assert.equal(store.getSnapshot().status, 'error')
  assert.equal(store.getSnapshot().error, 'bots/forbidden')
  assert.equal(store.getSnapshot().snapshot?.bots[0]?.id, 'b1')
  store.detach()
})

test('superseded refreshes never overwrite the latest response', async () => {
  const store = new BotsStore()
  const fixture = makeApi()
  let resolveFirst: ((value: RemoteOutcome<BotsSnapshotDto>) => void) | undefined
  fixture.snapshot = () => new Promise(resolve => { resolveFirst = resolve })
  store.attach(fixture.api)
  await Promise.resolve()
  fixture.snapshot = async () => ok(snapshot([fixtureBot('fresh')], 2))
  const second = store.refresh()
  await second
  assert.equal(store.getSnapshot().snapshot?.bots[0]?.id, 'fresh')
  resolveFirst?.(fail('bots/not-ready'))
  await flush()
  assert.equal(store.getSnapshot().status, 'ready')
  assert.equal(store.getSnapshot().snapshot?.bots[0]?.id, 'fresh')
  store.detach()
})

test('createBot sends an idempotency requestId and refreshes; missing Remote reports remote-unavailable', async () => {
  const store = new BotsStore()
  const fixture = makeApi()
  let captured: unknown
  fixture.create = async () => ok(fixtureBot('created'))
  const createSpy: BotsRemoteApi['createBot'] = (request) => { captured = request; return fixture.create() }
  fixture.api.createBot = createSpy
  fixture.snapshot = async () => ok(snapshot([fixtureBot('created')]))
  store.attach(fixture.api)
  await flush()
  const outcome = await store.createBot('  New Bot  ')
  assert.deepEqual(outcome, ok(fixtureBot('created')))
  assert.deepEqual(captured && Object.keys(captured), ['requestId', 'name'])
  assert.equal((captured as { name: string }).name, '  New Bot  ')
  assert.match((captured as { requestId: string }).requestId, /^req_/)
  assert.equal(store.getSnapshot().snapshot?.bots[0]?.id, 'created')
  store.detach()
  const unavailable = await store.createBot('x')
  assert.equal(unavailable.ok, false)
  assert.equal(!unavailable.ok && unavailable.error.code, 'remote-unavailable')
})

test('ensureHomeSession forwards detail and failures without mutating snapshot', async () => {
  const store = new BotsStore()
  const fixture = makeApi()
  fixture.ensure = async () => ok(detail('b1', 'home-1'))
  store.attach(fixture.api)
  await flush()
  const good = await store.ensureHomeSession('b1')
  assert.equal(good.ok, true)
  assert.equal(good.ok && good.value.homeSessionId, 'home-1')
  fixture.ensure = async () => fail('bots/home-session-unavailable')
  const bad = await store.ensureHomeSession('b1')
  assert.equal(!bad.ok && bad.error.code, 'bots/home-session-unavailable')
  store.detach()
  const absent = await store.ensureHomeSession('b1')
  assert.equal(!absent.ok && absent.error.code, 'remote-unavailable')
})

test('startRefreshLoop refreshes on focus, online, visibility, and polls only while visible', async () => {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' })
  let visibility: DocumentVisibilityState = 'visible'
  const documentLike = new EventTarget() as EventTarget & { visibilityState?: DocumentVisibilityState }
  Object.defineProperty(documentLike, 'visibilityState', { get: () => visibility })
  const windowLike = dom.window
  let count = 0
  const fakeStore = { refresh: async () => { count += 1 } }
  const dispose = startRefreshLoop(fakeStore, {
    window: windowLike as unknown as Window,
    document: documentLike as unknown as Document,
    setTimeout: setTimeout.bind(globalThis),
    clearTimeout: clearTimeout.bind(globalThis),
    setInterval: setInterval.bind(globalThis),
    clearInterval: clearInterval.bind(globalThis),
  }, 15)

  windowLike.dispatchEvent(new dom.window.Event('focus'))
  windowLike.dispatchEvent(new dom.window.Event('online'))
  documentLike.dispatchEvent(new Event('visibilitychange'))
  await new Promise(resolve => { setTimeout(resolve, 10) })
  assert.ok(count >= 1, 'event refresh scheduled once per burst')
  const afterEvents = count
  await new Promise(resolve => { setTimeout(resolve, 25) })
  assert.ok(count > afterEvents, 'poll refreshes while visible')

  visibility = 'hidden'
  const hiddenBase = count
  documentLike.dispatchEvent(new Event('visibilitychange'))
  await new Promise(resolve => { setTimeout(resolve, 40) })
  assert.equal(count, hiddenBase, 'hidden page skips event and poll refreshes')

  visibility = 'visible'
  await new Promise(resolve => { setTimeout(resolve, 25) })
  assert.ok(count > hiddenBase, 'poll resumes when visible again')

  dispose()
  const afterDispose = count
  await new Promise(resolve => { setTimeout(resolve, 30) })
  assert.equal(count, afterDispose, 'dispose stops polling and events')
  windowLike.dispatchEvent(new dom.window.Event('focus'))
  await new Promise(resolve => { setTimeout(resolve, 10) })
  assert.equal(count, afterDispose)
})
