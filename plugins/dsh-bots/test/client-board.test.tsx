/** Bots Board model, BoardStore, and BoardPanel jsdom tests (S7b). */
import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { observable, flush as domFlush } from './client-dom.ts'
import { makeHook, mountWorkspace, type WorkspaceMount } from './workspace-dom.tsx'
import { BoardStore } from '../src/client/workspace-store.ts'
import { BotsBoardPanel } from '../src/client/workspace/BoardPanel.tsx'
import {
  appendBoardColumns, BOARD_COLUMN_KEYS, boardColumnOf, needsYouCountOf, normalizeBoardColumns,
  progressPercent,
} from '../src/client/model.ts'
import { createTranslator, en, zh } from '../src/client/locales.ts'
import type { BotsRemoteApi, BotsStoreState, RemoteOutcome } from '../src/client/bots-store.ts'
import type { BoardState } from '../src/client/workspace-store.ts'
import type {
  ActivityBoardDto, ActivitySummaryDto, BotSummaryDto, WorkerRunDto,
} from '../src/shared/remote-types.ts'

const handles: WorkspaceMount[] = []
async function track(mount: WorkspaceMount): Promise<WorkspaceMount> {
  handles.push(mount)
  return mount
}
afterEach(async () => {
  for (const mount of handles.splice(0).reverse()) await mount.unmount()
})

const ok = <T,>(value: T): RemoteOutcome<T> => ({ ok: true, value })
const fail = <T,>(code: string): RemoteOutcome<T> => ({ ok: false, error: { code } })

function activity(id: string, patch: Partial<ActivitySummaryDto> = {}): ActivitySummaryDto {
  return {
    activityId: id,
    displayId: `#${id}`,
    botId: 'b1',
    title: `Task ${id}`,
    status: 'in_progress',
    blocker: null,
    execution: null,
    rev: 1,
    updatedAt: 1_000,
    ...patch,
  }
}

function boardOf(columns: ActivityBoardDto['columns'], patch: Partial<ActivityBoardDto> = {}): ActivityBoardDto {
  return { revision: 4, generatedAt: 2_000, columns, total: 1, ...patch }
}

test('board column derivation follows §8.4, normalizes order, and merges pages without duplicates', () => {
  assert.deepEqual(BOARD_COLUMN_KEYS, ['planned', 'in_progress', 'waiting', 'needs_you', 'in_review', 'done', 'archived'])
  assert.equal(boardColumnOf('backlog', null), 'planned')
  assert.equal(boardColumnOf('todo', null), 'planned')
  assert.equal(boardColumnOf('in_progress', null), 'in_progress')
  assert.equal(boardColumnOf('in_progress', { kind: 'external', since: 1 }), 'waiting')
  assert.equal(boardColumnOf('in_review', { kind: 'human', since: 1 }), 'needs_you')
  assert.equal(boardColumnOf('in_review', null), 'in_review')
  assert.equal(boardColumnOf('done', null), 'done')
  assert.equal(boardColumnOf('canceled', null), 'archived')
  assert.equal(boardColumnOf('duplicate', null), 'archived')
  assert.equal(progressPercent(0.426), 43)
  assert.equal(progressPercent(2), 100)
  assert.equal(progressPercent(undefined), undefined)

  // Incoming columns are intentionally out of order and mis-keyed; activities follow status + blocker.
  const normalized = normalizeBoardColumns([
    {
      key: 'archived', status: 'canceled', activities: [
        activity('a-archive', { status: 'duplicate' }),
        activity('a-human', { status: 'in_review', blocker: { kind: 'human', question: 'Q', since: 2 } }),
      ],
    },
    {
      key: 'planned', status: 'todo', activities: [
        activity('a-planned', { status: 'todo' }),
        activity('a-planned', { status: 'todo' }),
        activity('a-wait', { status: 'in_progress', blocker: { kind: 'external', reason: 'r', since: 3 } }),
      ],
    },
    { key: 'done', status: 'done', activities: [activity('a-done', { status: 'done' })] },
  ])
  assert.deepEqual(normalized.map(column => column.key), [...BOARD_COLUMN_KEYS])
  assert.deepEqual(normalized.map(column => column.activities.map(item => item.activityId)), [
    ['a-planned'],
    [],
    ['a-wait'],
    ['a-human'],
    [],
    ['a-done'],
    ['a-archive'],
  ])
  assert.deepEqual(normalized.map(column => column.labelKey), [
    'board.column.planned', 'board.column.in_progress', 'board.column.waiting', 'board.column.needs_you',
    'board.column.in_review', 'board.column.done', 'board.column.archived',
  ])

  const merged = appendBoardColumns(normalized, normalizeBoardColumns([
    { key: 'planned', status: 'todo', activities: [activity('a-planned', { status: 'todo' }), activity('a-planned-2', { status: 'todo' })] },
  ]))
  assert.deepEqual(merged[0]?.activities.map(item => item.activityId), ['a-planned', 'a-planned-2'])
  assert.equal(needsYouCountOf({ revision: 1, generatedAt: 1, bots: [
    { id: 'b1', name: 'a', counts: { needsYou: 2, waiting: 1, inProgress: 1, total: 4, runningWorkers: 0 } },
    { id: 'b2', name: 'b', counts: { needsYou: 1, waiting: 0, inProgress: 1, total: 2, runningWorkers: 1 } },
    { id: 'b3', name: 'c' },
  ] }), 3)
})

test('BoardStore loads canonical columns, filters, paginates up to 200, and exposes error/stale/unavailable states', async () => {
  const calls: Array<Record<string, unknown>> = []
  let firstPage = true
  const page = (offset: number, count: number, total: number, next?: string): ActivityBoardDto => ({
    revision: 7,
    generatedAt: 50,
    columns: [{
      key: 'planned', status: 'todo',
      activities: Array.from({ length: count }, (_, index) => activity(`a${offset + index}`, {
        displayId: `#${offset + index}`, status: 'todo',
      })),
    }],
    total,
    ...(next === undefined ? {} : { nextCursor: next }),
  })
  let failNext: RemoteOutcome<ActivityBoardDto> | undefined
  const api: BotsRemoteApi = {
    getBotsSnapshot: async () => ok({ revision: 7, generatedAt: 50, bots: [] }),
    getBoard: async (options) => {
      calls.push({ ...options })
      if (failNext !== undefined) {
        const outcome = failNext
        failNext = undefined
        return outcome
      }
      if (options?.botId === 'b9') return ok(page(0, 2, 2))
      if (options?.cursor === undefined) return ok(page(0, 50, 300, 'c1'))
      if (options.cursor === 'c1') return ok(page(50, 50, 300, 'c2'))
      if (options.cursor === 'c2') return ok(page(100, 50, 300, 'c3'))
      if (options.cursor === 'c3') return ok(page(150, 50, 300, 'c4'))
      return ok(page(200, 50, 300, 'c5'))
    },
    listWorkerRuns: async () => ok([]),
    createBot: async () => ok({ id: 'b', name: 'b' }),
    ensureHomeSession: async () => ok({ id: 'b', name: 'b', rev: 1 }),
  }
  const store = new BoardStore()
  assert.equal(store.getSnapshot().status, 'idle')
  store.attach(api)
  assert.equal(store.getSnapshot().status, 'idle')

  failNext = fail('bots/forbidden')
  await store.refresh()
  assert.equal(store.getSnapshot().status, 'error')
  assert.equal(store.getSnapshot().error, 'bots/forbidden')
  assert.equal(store.getSnapshot().columns, undefined)
  assert.deepEqual(calls.at(-1), { limit: 50 })

  failNext = undefined
  await store.refresh()
  assert.equal(store.getSnapshot().status, 'ready')
  assert.equal(store.getSnapshot().loaded, 50)
  assert.equal(store.getSnapshot().total, 300)
  assert.equal(store.getSnapshot().nextCursor, 'c1')
  assert.equal(store.getSnapshot().revision, 7)
  firstPage = false

  // Refresh failure keeps existing columns with a stale error.
  failNext = fail('bots/not-ready')
  await store.refresh()
  assert.equal(store.getSnapshot().status, 'ready')
  assert.equal(store.getSnapshot().staleError, 'bots/not-ready')
  assert.equal(store.getSnapshot().columns?.length, 7)
  assert.equal(store.getSnapshot().loaded, 50)

  // Load-more failure keeps data and reports moreError.
  failNext = fail('bots/upstream-unavailable')
  await store.loadMore()
  assert.equal(store.getSnapshot().moreError, 'bots/upstream-unavailable')
  assert.equal(store.getSnapshot().loaded, 50)

  await store.loadMore()
  assert.equal(store.getSnapshot().loaded, 100)
  await store.loadMore()
  assert.equal(store.getSnapshot().loaded, 150)
  await store.loadMore()
  assert.equal(store.getSnapshot().loaded, 200)
  assert.deepEqual(calls.at(-1), { cursor: 'c3', limit: 50 })
  const beforeCap = calls.length
  await store.loadMore()
  assert.equal(calls.length, beforeCap, 'load more stops at the 200-item window')

  // Bot filter clears previous columns and forwards botId.
  await store.setBotFilter('b9')
  assert.equal(store.getSnapshot().botId, 'b9')
  assert.equal(store.getSnapshot().loaded, 2)
  assert.deepEqual(calls.at(-1), { botId: 'b9', limit: 50 })
  await store.setBotFilter(undefined)
  assert.equal(store.getSnapshot().botId, undefined)

  store.markUnavailable()
  assert.equal(store.getSnapshot().status, 'unavailable')
  assert.equal(store.getSnapshot().columns, undefined)
  store.attach(api)
  assert.equal(store.getSnapshot().status, 'idle')
  store.detach()
  assert.equal(store.getSnapshot().status, 'unavailable')
  void firstPage
})

const LONG_ACTIVITY_TITLE = '完成 Matter 看板与问题卡片交互设计并检查全部边界情况与键盘无障碍行为' + '细节'.repeat(90)

function boardPanelState(overrides: Partial<BoardState> = {}): BoardState {
  const raw = boardOf([
    {
      key: 'needs_you', status: 'in_progress', blocker: 'human',
      activities: [{
        activityId: 'a1', displayId: 'ISS-1', botId: 'b1',
        title: LONG_ACTIVITY_TITLE,
        status: 'in_progress',
        blocker: { kind: 'human', question: '选哪个？', options: ['A', 'B'], askEventId: 'evt1', since: 100 },
        execution: { kind: 'plan', sessionId: 's', treeId: 't', rootTaskId: 'r', rollup: 'active', progress: 0.426 },
        rev: 3, updatedAt: Date.now() - 10_000, linkKinds: ['pr', 'file'],
      }],
    },
    {
      key: 'waiting', status: 'in_progress', blocker: 'external',
      activities: [activity('a2', {
        displayId: '#2', status: 'in_progress', blocker: { kind: 'external', reason: '等待 CI', since: 100 },
        updatedAt: 50_000,
      })],
    },
  ], { total: 2, ...overrides, revision: 9, generatedAt: 99_000 })
  const columns = normalizeBoardColumns(raw.columns)
  return {
    status: 'ready',
    columns,
    total: raw.total,
    loaded: 2,
    revision: raw.revision,
    generatedAt: raw.generatedAt,
    refreshing: false,
    loadingMore: false,
    ...overrides,
  }
}

function botsState(overrides: Partial<BotsStoreState> = {}): BotsStoreState {
  const bots: BotSummaryDto[] = [
    { id: 'b1', name: 'alpha', counts: { needsYou: 2, waiting: 1, inProgress: 1, total: 4, runningWorkers: 1 } },
    { id: 'b2', name: 'vela', counts: { needsYou: 0, waiting: 0, inProgress: 0, total: 0, runningWorkers: 0 } },
  ]
  return {
    status: 'ready',
    snapshot: { revision: 9, generatedAt: 99_000, bots },
    workerRuns: [
      { workerRunId: 'w1', activityId: 'a1', botId: 'b1', adapter: 'dsh-session', status: 'running', attempt: 1, updatedAt: 95_000 },
      { workerRunId: 'w2', activityId: 'a1', botId: 'b1', adapter: 'dsh-session', status: 'failed', attempt: 1, updatedAt: 90_000 },
    ],
    refreshing: false,
    updatedAt: 1,
    ...overrides,
  }
}

function panelProps(options: {
  readonly bots?: BotsStoreState
  readonly board?: BoardState
  readonly t?: ReturnType<typeof createTranslator>
  readonly callbacks?: Partial<Record<string, unknown>>
} = {}) {
  const bots = options.bots ?? botsState()
  const board = options.board ?? boardPanelState()
  const t = options.t ?? createTranslator(zh)
  const calls = {
    loadBoard: 0,
    refreshBoard: 0,
    setBoardFilter: [] as Array<string | undefined>,
    loadMoreBoard: 0,
    readActivity: [] as string[],
    loadWorkerRuns: [] as string[],
    answerBlocker: 0,
    readBotDetail: [] as string[],
    saveBot: 0,
    createBot: [] as Array<[string, string | undefined]>,
    refreshBots: 0,
  }
  const botsObs = observable(bots)
  const boardObs = observable(board)
  const callbacks = {
    loadBoard: async () => { calls.loadBoard += 1 },
    refreshBoard: async () => { calls.refreshBoard += 1 },
    setBoardFilter: async (botId?: string) => { calls.setBoardFilter.push(botId) },
    loadMoreBoard: async () => { calls.loadMoreBoard += 1 },
    readActivity: async (activityId: string) => {
      calls.readActivity.push(activityId)
      return ok({
        ...(board.columns ?? []).flatMap(column => column.activities).find(item => item.activityId === activityId)!,
        links: [],
        recentEvents: [],
      })
    },
    loadWorkerRuns: async (activityId: string) => {
      calls.loadWorkerRuns.push(activityId)
      return ok([] as readonly WorkerRunDto[])
    },
    answerBlocker: async () => {
      calls.answerBlocker += 1
      return fail<import('../src/shared/remote-types.ts').ActivityDetailDto>('bots/not-ready')
    },
    readBotDetail: async (botId: string) => {
      calls.readBotDetail.push(botId)
      return ok({ id: botId, name: botId, rev: 1 })
    },
    saveBot: async () => {
      calls.saveBot += 1
      return fail<import('../src/shared/remote-types.ts').BotDetailDto>('bots/not-ready')
    },
    createBot: async (name: string, folder?: string) => {
      calls.createBot.push([name, folder])
      return { ok: true as const }
    },
    refreshBots: () => { calls.refreshBots += 1 },
    ...options.callbacks,
  }
  const props = {
    ...callbacks,
    hooks: { bots: botsObs, board: boardObs },
    useBots: makeHook(botsObs),
    useBoard: makeHook(boardObs),
    t,
  }
  return { props, calls, botsObs, boardObs }
}

test('BoardPanel renders seven derived columns, rich cards, filter, refresh, and badges', async () => {
  const { props, calls } = panelProps()
  const h = await track(await mountWorkspace(<BotsBoardPanel {...props} />))
  await domFlush()
  assert.equal(calls.loadBoard, 1)
  assert.equal(h.q('[data-dsh-bots-board]')?.getAttribute('data-panel-id'), 'dsh-bots')
  assert.equal(h.q('.dsh-bots-board-title')?.textContent, 'Bots 看板')
  assert.equal(h.q('[data-board-needs-you="2"]')?.textContent, '2 个问题等待回答')
  assert.deepEqual(h.qa('[data-board-column]').map(el => el.getAttribute('data-board-column')), [...BOARD_COLUMN_KEYS])
  assert.deepEqual(h.qa('.dsh-bots-board-col-title').map(el => el.textContent), [
    '计划', '进行中', '等待中', '需要你', '评审中', '已完成', '已归档',
  ])
  assert.equal(h.q('[data-board-column="needs_you"] [data-column-count="1"]')?.textContent, '1')
  assert.equal(h.q('[data-board-column="waiting"] [data-column-count="1"]')?.textContent, '1')
  const columnAria = h.q('[data-board-column="needs_you"]')?.getAttribute('aria-label')
  assert.match(columnAria ?? '', /需要你（1）/)

  const card = h.q('[data-board-card="a1"]')!
  assert.ok(card !== null)
  assert.equal(card.getAttribute('data-column'), 'needs_you')
  assert.equal(card.querySelector('[data-card-display-id]')?.textContent, 'ISS-1')
  assert.equal(card.querySelector('[data-card-blocker="human"]')?.textContent, '需要你')
  assert.equal(card.querySelector('[data-card-bot]')?.textContent, 'alpha')
  assert.equal(card.querySelector('[data-card-rollup]')?.getAttribute('data-card-rollup'), 'active')
  assert.equal(card.querySelector('.dsh-bots-board-card-rollup')?.textContent, '执行中')
  const progress = card.querySelector<HTMLElement>('[role="progressbar"]')!
  assert.equal(progress.getAttribute('aria-valuenow'), '43')
  assert.equal(progress.querySelector('.dsh-bots-progress-label')?.textContent, '43%')
  assert.deepEqual(h.qa('[data-board-card="a1"] [data-card-link-kind]').map(el => el.getAttribute('data-card-link-kind')), ['pr', 'file'])
  assert.equal(card.querySelector('[data-card-worker-status]')?.getAttribute('data-card-worker-status'), 'running')
  assert.match(card.querySelector('[data-card-worker-status]')?.textContent ?? '', /运行中 · 2/)
  const title = card.querySelector('[data-card-title]')!
  assert.equal(Array.from(title.textContent ?? '').length, 160)
  assert.equal(title.textContent?.endsWith('…'), true)
  assert.equal(title.getAttribute('title'), LONG_ACTIVITY_TITLE)
  assert.equal(card.querySelector('.dsh-bots-board-card-foot .dsh-bots-time')?.textContent, '现在')
  assert.match(card.getAttribute('aria-label') ?? '', /查看活动 ISS-1/)

  // External blocker badge and muted column placeholder.
  assert.equal(h.q('[data-board-card="a2"] [data-card-blocker="external"]')?.textContent, '等待外部')
  assert.equal(h.q('[data-board-column="done"] .dsh-bots-board-col-empty')?.textContent, '暂无')
  assert.equal(h.q('[data-board-total="2"]')?.textContent, '共 2 条活动')

  // Filter options, selection, refresh, and board entry callbacks.
  const select = h.q<HTMLSelectElement>('[data-board-filter]')!
  assert.deepEqual([...select.options].map(option => option.textContent), ['全部 Bot', 'alpha', 'vela'])
  await h.select(select, 'b2')
  assert.deepEqual(calls.setBoardFilter, ['b2'])
  await h.click(h.q('[data-board-refresh]')!)
  assert.equal(calls.refreshBoard, 1)
  await h.click(h.q('[data-board-card="a1"]')!)
  await domFlush()
  assert.deepEqual(calls.readActivity, ['a1'])
  assert.ok(h.q('[data-activity-dialog="a1"]') !== null)
  // Esc closes the nested activity dialog.
  await h.key(document, 'Escape')
  assert.equal(h.q('[data-activity-dialog="a1"]'), null)
  await h.click(h.q('[data-board-card-settings="b1"]')!)
  await domFlush()
  assert.deepEqual(calls.readBotDetail, ['b1'])
  assert.ok(h.q('[data-bot-detail="b1"]') !== null)
})

test('BoardPanel shows load more, cap note, stale, error, empty, unavailable, and create dialog states', async () => {
  const loading = panelProps({ board: { status: 'loading', total: 0, loaded: 0, refreshing: true, loadingMore: false } })
  const loadingMount = await mountWorkspace(<BotsBoardPanel {...loading.props} />)
  assert.equal(loadingMount.q('[data-board-state="loading"]')?.getAttribute('role'), 'status')
  assert.ok(loadingMount.q('[data-board-state="loading"] .dsh-bots-spinner') !== null)
  await loadingMount.unmount()

  const errored = panelProps({ board: { status: 'error', error: 'bots/not-ready', total: 0, loaded: 0, refreshing: false, loadingMore: false } })
  const errorMount = await mountWorkspace(<BotsBoardPanel {...errored.props} />)
  assert.equal(errorMount.q('[data-board-state="error"]')?.getAttribute('role'), 'alert')
  assert.match(errorMount.q('[data-board-state="error"]')?.textContent ?? '', /无法加载看板/)
  assert.match(errorMount.q('[data-board-state="error"]')?.textContent ?? '', /bots\/not-ready/)
  await errorMount.click(errorMount.q('[data-board-state="error"] .dsh-bots-retry')!)
  assert.equal(errored.calls.refreshBoard, 1)
  assert.equal(errorMount.q('[data-board-grid]'), null)
  await errorMount.unmount()

  const stale = panelProps({ board: boardPanelState({ staleError: 'bots/forbidden' }) })
  const staleMount = await mountWorkspace(<BotsBoardPanel {...stale.props} />)
  const staleRow = staleMount.q('[data-board-state="stale"]')!
  assert.equal(staleRow.getAttribute('role'), 'status')
  assert.match(staleRow.textContent ?? '', /刷新看板失败，显示的是上次数据/)
  await staleMount.click(staleRow.querySelector('.dsh-bots-retry')!)
  assert.equal(stale.calls.refreshBoard, 1)
  assert.equal(staleMount.q('[data-board-card="a1"]') !== null, true)
  await staleMount.unmount()

  const more = panelProps({ board: boardPanelState({ nextCursor: 'next-1', total: 300, loaded: 50 }) })
  const moreMount = await mountWorkspace(<BotsBoardPanel {...more.props} />)
  await moreMount.click(moreMount.q('[data-board-load-more]')!)
  assert.equal(more.calls.loadMoreBoard, 1)
  await moreMount.unmount()
  const moreError = panelProps({ board: boardPanelState({ nextCursor: 'next-1', moreError: 'bots/upstream-unavailable' }) })
  const moreErrorMount = await mountWorkspace(<BotsBoardPanel {...moreError.props} />)
  assert.equal(moreErrorMount.q('[data-board-more-error="bots/upstream-unavailable"]')?.getAttribute('role'), 'alert')
  await moreErrorMount.unmount()
  const cap = panelProps({ board: boardPanelState({ nextCursor: 'next-1', loaded: 200, total: 300 }) })
  const capMount = await mountWorkspace(<BotsBoardPanel {...cap.props} />)
  assert.equal(capMount.q('[data-board-load-more]'), null)
  assert.match(capMount.q('[data-board-cap="200"]')?.textContent ?? '', /上限 200 条/)
  await capMount.unmount()

  // Empty + Create Bot dialog with folder validation.
  const empty = panelProps({ board: { status: 'ready', columns: [], total: 0, loaded: 0, refreshing: false, loadingMore: false } })
  const emptyMount = await mountWorkspace(<BotsBoardPanel {...empty.props} />)
  assert.equal(emptyMount.q('[data-board-state="empty"]')?.getAttribute('role'), 'status')
  assert.match(emptyMount.q('[data-board-state="empty"]')?.textContent ?? '', /暂无活动/)
  await emptyMount.click(emptyMount.q('[data-board-empty-create]')!)
  const dialog = emptyMount.q('[role="dialog"].dsh-bots-dialog')!
  assert.ok(dialog !== null)
  const nameInput = emptyMount.q<HTMLInputElement>('#dsh-bots-create-name')!
  const folderInput = emptyMount.q<HTMLInputElement>('#dsh-bots-create-folder')!
  assert.equal(document.activeElement, nameInput)
  await emptyMount.typeInto(nameInput, '研究员')
  await emptyMount.typeInto(folderInput, 'Bad_Folder')
  await emptyMount.click(dialog.querySelector('button[type="submit"]')!)
  assert.match(dialog.querySelector('.dsh-bots-dialog-error')?.textContent ?? '', /目录名只能包含小写字母/)
  assert.deepEqual(empty.calls.createBot, [])
  await emptyMount.typeInto(folderInput, 'my-bot')
  await emptyMount.click(dialog.querySelector('button[type="submit"]')!)
  await domFlush()
  assert.deepEqual(empty.calls.createBot, [['研究员', 'my-bot']])
  assert.equal(emptyMount.q('[role="dialog"].dsh-bots-dialog'), null)
  await emptyMount.unmount()

  // Filtered empty has clear-filter action instead of create.
  const filtered = panelProps({ board: { status: 'ready', botId: 'b1', columns: [], total: 0, loaded: 0, refreshing: false, loadingMore: false } })
  const filteredMount = await mountWorkspace(<BotsBoardPanel {...filtered.props} />)
  assert.match(filteredMount.q('[data-board-state="empty"]')?.textContent ?? '', /该 Bot 暂无活动/)
  await filteredMount.click(filteredMount.q('[data-board-clear-filter]')!)
  assert.deepEqual(filtered.calls.setBoardFilter, [undefined])
  await filteredMount.unmount()

  // Remote unavailable neither shows fake columns nor allows creation.
  const unavailable = panelProps({ bots: botsState({ status: 'unavailable', snapshot: undefined }), board: { status: 'unavailable', total: 0, loaded: 0, refreshing: false, loadingMore: false } })
  const unavailableMount = await track(await mountWorkspace(<BotsBoardPanel {...unavailable.props} />))
  assert.equal(unavailableMount.q('[data-board-state="unavailable"]')?.getAttribute('role'), 'alert')
  assert.match(unavailableMount.q('[data-board-state="unavailable"]')?.textContent ?? '', /Bots 服务不可用/)
  assert.equal(unavailableMount.qa('[data-board-card]').length, 0)
  assert.equal((unavailableMount.q('[data-board-create]') as HTMLButtonElement).disabled, true)
})

test('BoardPanel English copy renders without CJK text and keeps the same states', async () => {
  const asciiBoard = boardPanelState()
  const asciiColumns = (asciiBoard.columns ?? []).map(column => ({
    ...column,
    activities: column.activities.map(item => ({
      ...item,
      title: `Activity ${item.activityId}`,
      ...(item.blocker === null ? {} : { blocker: { ...item.blocker, reason: 'CI wait' } }),
    })),
  }))
  const props = panelProps({ t: createTranslator(en), board: { ...asciiBoard, columns: asciiColumns } })
  const h = await track(await mountWorkspace(<BotsBoardPanel {...props.props} />))
  await domFlush()
  const text = h.container.textContent ?? ''
  assert.equal(/[\u3400-\u9fff]/.test(text), false)
  const attrs = h.qa('[aria-label],[title],[placeholder]').flatMap(el => [
    el.getAttribute('aria-label') ?? '', el.getAttribute('title') ?? '', el.getAttribute('placeholder') ?? '',
  ]).join(' ')
  assert.equal(/[\u3400-\u9fff]/.test(attrs), false)
  assert.equal(h.q('.dsh-bots-board-title')?.textContent, 'Bots Board')
  assert.equal(h.q('[data-board-column="needs_you"]')?.getAttribute('aria-label'), 'Needs you (1)')
})
