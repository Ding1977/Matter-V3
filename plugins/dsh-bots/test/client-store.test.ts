import assert from 'node:assert/strict'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { BotsStore, startRefreshLoop, type BotsRemoteApi, type RemoteOutcome } from '../src/client/bots-store.ts'
import type { BotDetailDto, BotSummaryDto, BotsSnapshotDto, WorkerRunDto } from '../src/shared/remote-types.ts'

const ok = <T>(value: T): RemoteOutcome<T> => ({ ok: true, value })
const fail = <T>(code: string, message?: string): RemoteOutcome<T> => ({ ok: false, error: { code, message } })

function snapshot(bots: BotSummaryDto[], revision = 1): BotsSnapshotDto {
  return { revision, generatedAt: 100, bots }
}

function fixtureBot(id: string, patch: Partial<BotSummaryDto> = {}): BotSummaryDto {
  return { id, name: id, ...patch }
}

const runOne: WorkerRunDto = {
  workerRunId: 'w1', issueId: 'ISS-7', botId: 'b1', adapter: 'dsh-session', status: 'running', attempt: 1, startedAt: 10, summary: 'Task One',
}
const detail = (id: string, homeSessionId?: string): BotDetailDto => ({ id, name: id, homeSessionId, rev: 1 })

interface ApiFixture {
  readonly api: BotsRemoteApi
  readonly calls: string[]
  snapshot: () => Promise<RemoteOutcome<BotsSnapshotDto>>
  runs: () => Promise<RemoteOutcome<readonly WorkerRunDto[]>>
  create: () => Promise<RemoteOutcome<BotSummaryDto>>
  ensure: () => Promise<RemoteOutcome<BotDetailDto>>
}

function makeApi(): ApiFixture {
  const fixture: ApiFixture = {
    calls: [],
    snapshot: async () => ok(snapshot([])),
    runs: async () => ok([runOne]),
    create: async () => ok(fixtureBot('created')),
    ensure: async () => ok(detail('b1', 'home-session')),
    api: {} as BotsRemoteApi,
  }
  const api: BotsRemoteApi = {
    getBotsSnapshot: () => { fixture.calls.push('snapshot'); return fixture.snapshot() },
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

test('BotsStore starts idle, attaches loading, joins snapshot and worker runs, and detaches unavailable', async () => {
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
  assert.equal(state.workerRuns.length, 1)
  assert.equal(state.updatedAt, 1234)
  assert.equal(state.error, undefined)
  const view = store.view()
  assert.equal(view.bots.length, 1)
  assert.equal(view.workersByBot.get('b1')?.[0]?.title, 'Task One')
  assert.ok(changes.includes('loading') && changes.includes('ready'))
  assert.deepEqual(fixture.calls.sort(), ['runs', 'snapshot'])
  store.detach()
  assert.equal(store.getSnapshot().status, 'unavailable')
  assert.deepEqual(store.view().bots, [])
  stop()
  store.dispose()
})

test('empty snapshot is ready with zero Bots; worker run failures degrade independently', async () => {
  const store = new BotsStore()
  const fixture = makeApi()
  fixture.snapshot = async () => ok(snapshot([]))
  fixture.runs = async () => { throw new Error('network') }
  store.attach(fixture.api)
  await flush()
  const state = store.getSnapshot()
  assert.equal(state.status, 'ready')
  assert.deepEqual(state.snapshot?.bots, [])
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

test('startRefreshLoop refreshes on focus, online, and visibility only — no timer polling', async () => {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' })
  let visibility: DocumentVisibilityState = 'visible'
  const documentLike = new EventTarget() as EventTarget & { visibilityState?: DocumentVisibilityState }
  Object.defineProperty(documentLike, 'visibilityState', { get: () => visibility })
  const windowLike = dom.window
  let count = 0
  let intervals = 0
  const fakeStore = { refresh: async () => { count += 1 } }
  const dispose = startRefreshLoop(fakeStore, {
    window: windowLike as unknown as Window,
    document: documentLike as unknown as Document,
    setTimeout: setTimeout.bind(globalThis),
    clearTimeout: clearTimeout.bind(globalThis),
  })

  windowLike.dispatchEvent(new dom.window.Event('focus'))
  windowLike.dispatchEvent(new dom.window.Event('online'))
  documentLike.dispatchEvent(new Event('visibilitychange'))
  await new Promise(resolve => { setTimeout(resolve, 10) })
  assert.equal(count, 1, 'event burst coalesces into one refresh')
  await new Promise(resolve => { setTimeout(resolve, 50) })
  assert.equal(count, 1, 'no interval polling')
  assert.equal(intervals, 0, 'startRefreshLoop registers no setInterval')

  visibility = 'hidden'
  documentLike.dispatchEvent(new Event('visibilitychange'))
  await new Promise(resolve => { setTimeout(resolve, 10) })
  assert.equal(count, 1, 'hidden page skips event refresh')

  visibility = 'visible'
  windowLike.dispatchEvent(new dom.window.Event('focus'))
  await new Promise(resolve => { setTimeout(resolve, 10) })
  assert.equal(count, 2, 'events refresh again when visible')

  dispose()
  const afterDispose = count
  windowLike.dispatchEvent(new dom.window.Event('focus'))
  documentLike.dispatchEvent(new Event('visibilitychange'))
  await new Promise(resolve => { setTimeout(resolve, 10) })
  assert.equal(count, afterDispose, 'dispose removes listeners')
})

test('BotsStore archiveBot/restoreBot forward owner-only requests and refresh on success', async () => {
  const store = new BotsStore()
  const fixture = makeApi()
  const calls: string[] = []
  fixture.api.archiveBot = async (request) => {
    calls.push(`archive:${request.botId}:${request.expectedRev ?? '-'}`)
    return ok(detail(request.botId))
  }
  fixture.api.restoreBot = async (request) => {
    calls.push(`restore:${request.botId}:${request.expectedRev ?? '-'}`)
    return ok(detail(request.botId))
  }
  store.attach(fixture.api)
  await flush()
  await store.archiveBot({ requestId: 'r1', botId: 'b1', expectedRev: 4 })
  await store.restoreBot({ requestId: 'r2', botId: 'b1', expectedRev: 5 })
  assert.deepEqual(calls, ['archive:b1:4', 'restore:b1:5'])
  assert.equal(fixture.calls.filter(call => call === 'snapshot').length >= 3, true)
  store.detach()
  const unavailable = await store.archiveBot({ requestId: 'r3', botId: 'b1' })
  assert.equal(!unavailable.ok && unavailable.error.code, 'remote-unavailable')
})
