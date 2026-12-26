/** S7b store methods, notifications, board entry, and sidebar detail test. */
import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { act } from './client-dom.ts'
import { createHarness, flush } from './client-harness.tsx'
import { BotsStore, type BotsRemoteApi, type RemoteOutcome } from '../src/client/bots-store.ts'
import { createTranslator, en, zh } from '../src/client/locales.ts'
import type {
  ActivityBoardDto, ActivityDetailDto, AnswerBlockerRequestDto, BotDetailDto, BotSummaryDto,
  BotsSnapshotDto, CreateBotRequestDto, UpdateBotRequestDto, WorkerRunDto,
} from '../src/shared/remote-types.ts'

const ok = <T,>(value: T): RemoteOutcome<T> => ({ ok: true, value })

const handles: Array<{ unmount(): Promise<void> }> = []
async function track<T extends { unmount(): Promise<void> }>(handle: T): Promise<T> {
  handles.push(handle)
  return handle
}
afterEach(async () => {
  for (const handle of handles.splice(0).reverse()) await handle.unmount()
})

function snapshot(needsYou: number): BotsSnapshotDto {
  return {
    revision: needsYou + 1,
    generatedAt: 1,
    bots: [{
      id: 'b1', name: 'alpha',
      counts: { needsYou, waiting: 0, inProgress: 0, total: needsYou, runningWorkers: 0 },
    }],
  }
}

function botDetail(id: string, patch: Partial<BotDetailDto> = {}): BotDetailDto {
  return { id, name: 'alpha', rev: 2, ...patch }
}

function activityDetail(id: string, patch: Partial<ActivityDetailDto> = {}): ActivityDetailDto {
  return {
    activityId: id, displayId: '#1', botId: 'b1', title: 'Task', status: 'in_progress',
    blocker: null, execution: null, rev: 1, updatedAt: 1, ...patch,
  }
}

function makeApi() {
  const calls: string[] = []
  let needsYou = 0
  let snapshotValue: BotsSnapshotDto = snapshot(0)
  const api: BotsRemoteApi & {
    getBot: (botId: string) => Promise<RemoteOutcome<BotDetailDto>>
    getActivity: (activityId: string) => Promise<RemoteOutcome<ActivityDetailDto>>
    updateBot: (request: UpdateBotRequestDto) => Promise<RemoteOutcome<BotDetailDto>>
    answerBlocker: (request: AnswerBlockerRequestDto) => Promise<RemoteOutcome<ActivityDetailDto>>
  } = {
    getBotsSnapshot: async () => { calls.push('snapshot'); return ok(snapshotValue) },
    getBoard: async (options) => {
      calls.push(`board:${options?.botId ?? '*'}:${options?.cursor ?? '-'}:${options?.limit ?? '-'}`)
      const board: ActivityBoardDto = {
        revision: 1, generatedAt: 1, total: 0,
        columns: [{ key: 'planned', status: 'todo', activities: [] }],
      }
      return ok(board)
    },
    listWorkerRuns: async (options) => {
      calls.push(`runs:${options === undefined ? 'NOARG' : options.activityId ?? options.botId ?? '*'}`)
      const runs: WorkerRunDto[] = []
      return ok(runs)
    },
    createBot: async (request: CreateBotRequestDto) => {
      calls.push(`create:${JSON.stringify(request)}`)
      const bot: BotSummaryDto = { id: 'created', name: request.name }
      return ok(bot)
    },
    ensureHomeSession: async (botId: string) => {
      calls.push(`ensure:${botId}`)
      return ok(botDetail(botId, { homeSessionId: 'home' }))
    },
    getBot: async (botId: string) => {
      calls.push(`getBot:${botId}`)
      return ok(botDetail(botId))
    },
    getActivity: async (activityId: string) => {
      calls.push(`getActivity:${activityId}`)
      return ok(activityDetail(activityId))
    },
    updateBot: async (request: UpdateBotRequestDto) => {
      calls.push(`updateBot:${request.botId}:${request.expectedRev ?? '-'}`)
      if (request.patch.name !== undefined) {
        needsYou = 2
        snapshotValue = snapshot(needsYou)
      }
      return ok(botDetail(request.botId, { name: request.patch.name ?? 'alpha', rev: (request.expectedRev ?? 1) + 1 }))
    },
    answerBlocker: async (request: AnswerBlockerRequestDto) => {
      calls.push(`answerBlocker:${request.activityId}:${request.expectedRev}`)
      needsYou = 3
      snapshotValue = snapshot(needsYou)
      return ok(activityDetail(request.activityId, { rev: request.expectedRev + 1, blocker: null }))
    },
  }
  return { api, calls }
}

test('BotsStore derives blocking notifications on needs-you increases and exposes idempotent Remote methods', async () => {
  const { api, calls } = makeApi()
  const store = new BotsStore({ now: () => 10 })
  store.attach(api)
  await flush()
  assert.equal(store.getSnapshot().status, 'ready')
  assert.equal(store.getSnapshot().notice, undefined)
  assert.ok(calls.includes('runs:*'))
  assert.equal(calls.includes('runs:NOARG'), false)

  // Same count does not re-notify; an increase raises a new notice sequence.
  // Update snapshot through a helper write: emulate Host counts by switching the fake snapshot indirectly.
  await store.updateBot({ requestId: 'req_u1', botId: 'b1', patch: { name: 'beta' }, expectedRev: 2 })
  assert.equal(store.getSnapshot().notice?.seq, 1)
  assert.equal(store.getSnapshot().notice?.kind, 'needs-you')
  assert.equal(store.getSnapshot().notice?.count, 2)
  // updateBot refreshes the snapshot after success.
  assert.ok(calls.includes('updateBot:b1:2'))
  assert.equal(calls.filter(call => call === 'snapshot').length, 2)

  const answer = await store.answerBlocker({
    requestId: 'req_a1', activityId: 'a1', expectedRev: 1, askEventId: 'evt', answer: { kind: 'text', value: 'yes' },
  })
  assert.equal(answer.ok, true)
  assert.equal(calls.filter(call => call === 'snapshot').length, 3)

  assert.equal((await store.fetchBotDetail('b1')).ok, true)
  assert.equal((await store.fetchActivity('a1')).ok, true)
  assert.deepEqual((await store.listWorkerRuns({ activityId: 'a1' })).ok, true)
  assert.equal((await store.fetchBoard({ botId: 'b1', limit: 50 })).ok, true)
  assert.ok(calls.includes('getBot:b1'))
  assert.ok(calls.includes('getActivity:a1'))
  assert.ok(calls.includes('runs:a1'))
  assert.ok(calls.includes('board:b1:-:50'))

  // createBot forwards folder only when provided.
  await store.createBot('Gamma', '  gamma-bot ')
  await store.createBot('Delta')
  const creates = calls.filter(call => call.startsWith('create:')).map(call => JSON.parse(call.slice('create:'.length)) as CreateBotRequestDto)
  assert.deepEqual(Object.keys(creates[0] ?? {}), ['requestId', 'name', 'folder'])
  assert.equal(creates[0]?.folder, 'gamma-bot')
  assert.deepEqual(Object.keys(creates[1] ?? {}), ['requestId', 'name'])
  assert.match(creates[0]?.requestId ?? '', /^req_/)

  // Thrown calls become load-failed; missing optional methods become remote-unavailable.
  const minimal: BotsRemoteApi = {
    getBotsSnapshot: async () => ok(snapshot(0)),
    getBoard: async () => { throw new Error('boom') },
    listWorkerRuns: async () => ok([]),
    createBot: async () => ok({ id: 'x', name: 'x' }),
    ensureHomeSession: async () => ok(botDetail('x')),
  }
  store.detach()
  store.attach(minimal)
  const missing = await store.fetchActivity('a1')
  assert.equal(missing.ok, false)
  assert.equal(!missing.ok && missing.error.code, 'remote-unavailable')
  const failing = await store.fetchBoard()
  assert.equal(failing.ok, false)
  assert.equal(!failing.ok && failing.error.code, 'load-failed')
  store.dispose()
})

test('Sidebar shows needs-you badge, toast notification, board entry, Bot settings, worker detail, and folder-aware create dialog', async () => {
  const now = Date.now()
  const bots: BotSummaryDto[] = [
    {
      id: 'b1', name: 'alpha', homeSessionId: 'home-1', lastMessageAt: now,
      counts: { needsYou: 2, waiting: 1, inProgress: 1, total: 4, runningWorkers: 1 },
    },
    { id: 'b2', name: 'vela', counts: { needsYou: 0, waiting: 0, inProgress: 0, total: 0, runningWorkers: 0 } },
  ]
  const workerRuns: WorkerRunDto[] = [
    { workerRunId: 'w1', activityId: 'a1', botId: 'b1', adapter: 'dsh-session', status: 'running', attempt: 1, startedAt: now },
  ]
  const board: ActivityBoardDto = {
    revision: 4, generatedAt: now, total: 1,
    columns: [{
      key: 'needs_you', status: 'in_progress', blocker: 'human',
      activities: [{
        activityId: 'a1', displayId: '#1', botId: 'b1', title: 'Matter 工单「开始做」', status: 'in_progress',
        blocker: { kind: 'human', question: 'Q', askEventId: 'evt', since: now }, execution: null, rev: 1, updatedAt: now,
      }],
    }],
  }
  const state = {
    status: 'ready' as const,
    snapshot: { revision: 4, generatedAt: now, bots },
    board,
    workerRuns,
    refreshing: false,
    updatedAt: now,
    notice: { seq: 1, kind: 'needs-you' as const, count: 2 },
  }
  const readBotDetailCalls: string[] = []
  const readActivityCalls: string[] = []
  const createCalls: Array<[string, string | undefined]> = []
  const h = await track(await createHarness({
    bots: state,
    props: {
      readBotDetail: async (botId) => { readBotDetailCalls.push(botId); return ok(botDetail(botId)) },
      saveBot: async (request) => ok(botDetail(request.botId, { rev: 3 })),
      readActivity: async (activityId) => { readActivityCalls.push(activityId); return ok(activityDetail(activityId)) },
      loadWorkerRuns: async () => ok([]),
      answerBlocker: async () => ok(activityDetail('a1')),
      createBot: async (name, folder) => { createCalls.push([name, folder]); return { ok: true } },
    },
  }))
  await flush(0)

  // Blocking badge and toast notice from the Host-derived counts.
  assert.equal(h.q('[data-needs-you-badge="2"]')?.textContent, '2')
  assert.equal(h.q('[data-needs-you-badge="2"]')?.getAttribute('aria-label'), '2 个问题等待回答')
  assert.equal(h.q('.dsh-bots-toast')?.textContent, '有 2 个问题等待回答')
  assert.equal(h.q('.dsh-bots-toast')?.getAttribute('role'), 'status')

  // Board entry button selects the keyed main panel.
  await h.click(h.q('[data-dsh-bots-board-button]')!)
  assert.deepEqual(h.calls.selectPanel, ['dsh-bots'])

  // Bot row menu opens Bot settings dialog through the injected Remote callback.
  const botMenu = h.q(`[data-dsh-bots-bot-menu="b1"]`)!
  assert.ok(botMenu !== null)
  await h.click(botMenu)
  await flush(0)
  assert.deepEqual(readBotDetailCalls, ['b1'])
  assert.ok(h.q('[data-bot-detail="b1"]') !== null)
  await h.key(document, 'Escape')
  assert.equal(h.q('[data-bot-detail="b1"]'), null)

  // Worker subrow detail button opens Activity detail for its activity.
  const workerDetail = h.q('[data-dsh-bots-worker-detail="w1"]')!
  assert.ok(workerDetail !== null)
  assert.equal(workerDetail.getAttribute('aria-label'), '查看活动 Matter 工单「开始做」 的详情')
  await h.click(workerDetail)
  await flush(0)
  assert.deepEqual(readActivityCalls, ['a1'])
  assert.ok(h.q('[data-activity-dialog="a1"]') !== null)
  await h.key(document, 'Escape')
  assert.equal(h.q('[data-activity-dialog="a1"]'), null)

  // Create Bot dialog from the Bots group forwards the validated folder.
  await h.click(h.q('[data-dsh-bots-create-button]')!)
  const nameInput = h.q<HTMLInputElement>('#dsh-bots-create-name')!
  const folderInput = h.q<HTMLInputElement>('#dsh-bots-create-folder')!
  const setInput = async (input: HTMLInputElement, value: string): Promise<void> => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set
    await act(async () => {
      setter?.call(input, value)
      input.dispatchEvent(new window.Event('input', { bubbles: true }))
    })
  }
  await setInput(nameInput, 'Gamma')
  await setInput(folderInput, 'gamma-bot')
  await h.click(h.q('.dsh-bots-dialog button[type="submit"]')!)
  await flush(0)
  assert.deepEqual(createCalls, [['Gamma', 'gamma-bot']])
  assert.equal(h.q('.dsh-bots-dialog'), null)
})

test('locales keep zh/en key parity and new English copy has no CJK', () => {
  assert.deepEqual(Object.keys(en).sort(), Object.keys(zh).sort())
  const english = createTranslator(en)
  const keys = Object.keys(zh)
  for (const key of keys) {
    const value = english(key)
    assert.equal(/[\u3400-\u9fff]/.test(value), false, `en copy for ${key} contains CJK: ${value}`)
    assert.notEqual(value, key, `missing en copy for ${key}`)
  }
})
