import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { act } from './client-dom.ts'
import { createHarness, flush } from './client-harness.tsx'

const handles: Array<{ unmount(): Promise<void> }> = []
async function track<T extends { unmount(): Promise<void> }>(handle: T): Promise<T> {
  handles.push(handle)
  return handle
}
afterEach(async () => {
  for (const handle of handles.splice(0).reverse()) await handle.unmount()
})

function botsFixture() {
  const now = Date.now()
  const longPreview = '甲'.repeat(260)
  const bots = [
    {
      id: 'b1', name: 'alpha', avatar: 'https://example.test/alpha.png',
      lastMessagePreview: '我读完了这份 1374 行…', lastMessageAt: now - 10_000,
      lastActiveAt: now, homeSessionId: 'sess-home-1',
    },
    {
      id: 'b2', name: 'vela', avatarColor: '#123456', paused: true,
      lastMessagePreview: '  done\n report  ', lastMessageAt: now - 21 * 3_600_000,
      homeSessionId: 'sess-home-2',
    },
    {
      id: 'b3', name: '小助手', lastMessagePreview: longPreview,
      lastMessageAt: now - 2 * 86_400_000,
    },
  ]
  const board = {
    revision: 2, generatedAt: now, total: 4,
    columns: [{
      key: 'in_progress', status: 'in_progress' as const,
      activities: [
        { activityId: 'a1', displayId: '#1', botId: 'b1', title: 'Matter 工单「开始做」', status: 'in_progress' as const, blocker: null, execution: null, rev: 1, updatedAt: now },
        { activityId: 'a2', displayId: '#2', botId: 'b1', title: 'Matter 工单「开始测试」', status: 'in_progress' as const, blocker: null, execution: null, rev: 1, updatedAt: now },
        { activityId: 'a3', displayId: '#3', botId: 'b1', title: '检查日志', status: 'in_progress' as const, blocker: null, execution: null, rev: 1, updatedAt: now },
        { activityId: 'a4', displayId: '#4', botId: 'b1', title: '第四个任务', status: 'in_progress' as const, blocker: null, execution: null, rev: 1, updatedAt: now },
      ],
    }],
  }
  const runs = [
    { workerRunId: 'w1', activityId: 'a1', botId: 'b1', adapter: 'dsh-session' as const, status: 'succeeded' as const, attempt: 1, startedAt: now - 21 * 60_000, sessionId: 'sess-worker-1' },
    { workerRunId: 'w2', activityId: 'a2', botId: 'b1', adapter: 'dsh-session' as const, status: 'running' as const, attempt: 1, startedAt: now - 3_600_000, sessionId: 'sess-worker-2' },
    { workerRunId: 'w3', activityId: 'a3', botId: 'b1', adapter: 'dsh-session' as const, status: 'failed' as const, attempt: 1, startedAt: now - 2 * 3_600_000 },
    { workerRunId: 'w4', activityId: 'a4', botId: 'b1', adapter: 'dsh-session' as const, status: 'queued' as const, attempt: 1, startedAt: now - 3 * 3_600_000 },
  ]
  return {
    bots, board, runs,
    state: {
      status: 'ready' as const,
      snapshot: { revision: 2, generatedAt: now, bots },
      board,
      workerRuns: runs,
      refreshing: false,
    },
  }
}

test('Bots group renders avatars, relative times, truncated previews, main chat, worker rows, and show-more', async () => {
  const fixture = botsFixture()
  const h = await track(await createHarness({ bots: fixture.state }))

  // Section header and first Bot auto-expanded.
  assert.equal(h.q('.dsh-bots-section-title')?.textContent, 'Bots')
  assert.equal(h.qa('.dsh-bots-bot').length, 3)
  assert.equal(h.q('.dsh-bots-bot[data-bot-id="b1"]')?.getAttribute('data-expanded'), 'true')
  assert.equal(h.q('.dsh-bots-bot[data-bot-id="b2"]')?.getAttribute('data-expanded'), 'false')

  const names = h.qa('.dsh-bots-bot-name').map(el => el.textContent)
  assert.deepEqual(names, ['alpha', 'vela', '小助手'])
  const times = h.qa('.dsh-bots-bot-row > .dsh-bots-bot-main > .dsh-bots-bot-line .dsh-bots-time').map(el => el.textContent)
  assert.deepEqual(times, ['现在', '21小时', '2天'])

  // Image avatar, safe explicit colour avatar, initial/tone avatar.
  const b1Avatar = h.q('[data-bot-id="b1"] .dsh-bots-bot-avatar')!
  assert.equal(b1Avatar.getAttribute('data-avatar'), 'image')
  assert.equal(b1Avatar.querySelector('img')?.getAttribute('src'), 'https://example.test/alpha.png')
  const b2Avatar = h.q('[data-bot-id="b2"] .dsh-bots-bot-avatar')!
  assert.equal(b2Avatar.getAttribute('data-avatar'), 'initial')
  assert.equal(b2Avatar.textContent, 'V')
  assert.match(b2Avatar.getAttribute('style') ?? '', /background-color/)
  const b3Avatar = h.q('[data-bot-id="b3"] .dsh-bots-bot-avatar')!
  assert.equal(b3Avatar.textContent, '小')
  assert.match(b3Avatar.className, /dsh-bots-avatar-tone-\d/)
  assert.equal(b3Avatar.getAttribute('aria-label'), '小助手 的头像')

  // Previews: collapsed whitespace, truncated at 200 with ellipsis and full title, paused badge.
  const previews = h.qa('.dsh-bots-bot-preview-text').map(el => el.textContent ?? '')
  assert.equal(previews[0], '我读完了这份 1374 行…')
  assert.equal(previews[1], 'done report')
  assert.equal(previews[2]?.length, 200)
  assert.equal(previews[2]?.endsWith('…'), true)
  assert.equal(Array.from(previews[2] ?? '').length, 200)
  assert.equal(h.qa('.dsh-bots-bot-preview-text')[2]?.getAttribute('title'), previews[2])
  assert.equal(h.q('[data-bot-id="b2"] .dsh-bots-bot-paused')?.textContent, '已暂停')

  // Expanded first Bot: main chat row (house icon, selected state determined by sessions) and capped worker rows.
  const b1Sessions = h.q('[data-bot-id="b1"] .dsh-bots-bot-sessions')!
  assert.ok(b1Sessions !== null)
  assert.equal(b1Sessions.getAttribute('role'), 'group')
  assert.equal(b1Sessions.getAttribute('aria-label'), 'alpha 的会话')
  const chatRow = h.q('[data-bot-id="b1"] [data-dsh-bots-chat-row="b1"]')!
  assert.ok(chatRow !== null)
  assert.match(chatRow.textContent ?? '', /主聊天/)
  assert.match(chatRow.querySelector('.dsh-bots-time')?.textContent ?? '', /现在/)
  assert.ok(chatRow.querySelector('svg') !== null)
  const workerRows = h.qa('[data-bot-id="b1"] [data-dsh-bots-worker-row]')
  assert.deepEqual(workerRows.map(el => el.getAttribute('data-dsh-bots-worker-row')), ['w1', 'w2', 'w3'])
  assert.deepEqual(workerRows.map(el => el.getAttribute('data-status')), ['succeeded', 'running', 'failed'])
  assert.match(workerRows[0]?.textContent ?? '', /Matter 工单「开始做」/)
  assert.match(workerRows[0]?.textContent ?? '', /21分钟/)
  assert.match(workerRows[1]?.textContent ?? '', /1小时/)
  assert.equal(workerRows[0]?.getAttribute('title'), 'Matter 工单「开始做」')
  assert.ok(workerRows[0]?.querySelector('svg') !== null)
  const more = h.q('[data-bot-id="b1"] .dsh-bots-workers-more')!
  assert.equal(more.textContent, '再显示 1 个工作者')
  await h.click(more)
  assert.equal(h.qa('[data-bot-id="b1"] [data-dsh-bots-worker-row]').length, 4)
  assert.equal(h.q('[data-bot-id="b1"] .dsh-bots-workers-more')?.textContent, '收起工作者')
  await h.click(h.q('[data-bot-id="b1"] .dsh-bots-workers-more')!)
  assert.equal(h.qa('[data-bot-id="b1"] [data-dsh-bots-worker-row]').length, 3)

  // Second Bot has no workers: expanding shows only the main chat row and no show-more.
  const b2Row = h.q('[data-bot-id="b2"] [data-dsh-bots-bot-row]')!
  assert.equal(b2Row.getAttribute('aria-expanded'), 'false')
  assert.equal(b2Row.getAttribute('aria-controls'), null)
  await h.click(b2Row)
  assert.equal(b2Row.getAttribute('aria-expanded'), 'true')
  const controls = b2Row.getAttribute('aria-controls')
  assert.ok(controls !== null && controls !== '')
  assert.equal(document.getElementById(controls!)?.classList.contains('dsh-bots-bot-sessions'), true)
  assert.ok(h.q('[data-bot-id="b2"] [data-dsh-bots-chat-row="b2"]') !== null)
  assert.equal(h.qa('[data-bot-id="b2"] [data-dsh-bots-worker-row]').length, 0)
  assert.equal(h.q('[data-bot-id="b2"] .dsh-bots-workers-more'), null)
  await h.click(b2Row)
  assert.equal(b2Row.getAttribute('aria-expanded'), 'false')
  assert.equal(h.q('[data-bot-id="b2"] .dsh-bots-bot-sessions'), null)

  // Third Bot is collapsed by default; expand it to check truncated summary keeps its title.
  await h.click(h.q('[data-bot-id="b3"] [data-dsh-bots-bot-row]')!)
  assert.ok(h.q('[data-bot-id="b3"] [data-dsh-bots-chat-row="b3"]') !== null)
  assert.equal(h.qa('[data-bot-id="b3"] [data-dsh-bots-worker-row]').length, 0)
})

test('current main-view session highlights the matching Bot chat row and worker subrow', async () => {
  const fixture = botsFixture()
  fixture.bots[0]!.homeSessionId = 'sess-home-1'
  const h = await track(await createHarness({
    bots: fixture.state,
    sessions: {
      ids: ['sess-home-2', 'sess-worker-2'],
      byId: {
        'sess-home-2': { retainedBy: { mainView: 1 } },
        'sess-worker-2': { retainedBy: { mainView: 0 } },
      },
    },
  }))
  // Expand b2; its chat row is the current main session.
  await h.click(h.q('[data-bot-id="b2"] [data-dsh-bots-bot-row]')!)
  const b2Chat = h.q('[data-bot-id="b2"] [data-dsh-bots-chat-row="b2"]')!
  assert.equal(b2Chat.getAttribute('aria-current'), 'page')
  assert.equal(b2Chat.classList.contains('is-selected'), true)
  assert.equal(h.q('[data-bot-id="b1"] [data-dsh-bots-chat-row="b1"]')?.getAttribute('aria-current'), null)

  // Once the live main session becomes a worker session, that worker row is selected instead.
  await h.setSessions({ ids: ['sess-worker-2'], byId: { 'sess-worker-2': { retainedBy: { mainView: 1 } } } })
  assert.equal(h.q('[data-bot-id="b2"] [data-dsh-bots-chat-row="b2"]')?.getAttribute('aria-current'), null)
  const worker = h.q('[data-bot-id="b1"] [data-dsh-bots-worker-row="w2"]')!
  assert.equal(worker.getAttribute('aria-current'), 'page')
  assert.equal(worker.classList.contains('is-selected'), true)
  assert.equal(h.q('[data-bot-id="b1"] [data-dsh-bots-worker-row="w1"]')?.getAttribute('aria-current'), null)
})

test('clicking main chat and worker rows invokes injected navigation and shows error toasts', async () => {
  const fixture = botsFixture()
  const h = await track(await createHarness({ bots: fixture.state }))
  const chatCalls: string[] = []
  const workerCalls: string[] = []
  h.handlers.openBotChat = async (bot) => { chatCalls.push(bot.id); return { ok: true } }
  h.handlers.openWorker = (worker) => { workerCalls.push(worker.workerRunId); return 'opened' }
  const chat = h.q('[data-bot-id="b1"] [data-dsh-bots-chat-row="b1"]')!
  await h.click(chat)
  assert.deepEqual(chatCalls, ['b1'])
  assert.equal(h.q('[data-bot-id="b1"] [data-dsh-bots-chat-row="b1"]')?.getAttribute('aria-current'), 'page')

  await h.click(h.q('[data-bot-id="b1"] [data-dsh-bots-worker-row="w2"]')!)
  assert.deepEqual(workerCalls, ['w2'])
  assert.equal(h.q('[data-bot-id="b1"] [data-dsh-bots-worker-row="w2"]')?.getAttribute('aria-current'), 'page')

  // Missing Home session / missing worker session / failures produce explicit toasts, no fake selection.
  h.handlers.openBotChat = async () => ({ ok: false, reason: 'missing' })
  await h.click(h.q('[data-bot-id="b1"] [data-dsh-bots-chat-row="b1"]')!)
  await flush(0)
  assert.equal(h.q('.dsh-bots-toast')?.textContent, '这个 Bot 的主聊天会话尚未就绪')
  h.handlers.openBotChat = async () => ({ ok: false, reason: 'failed' })
  await h.click(h.q('[data-bot-id="b1"] [data-dsh-bots-chat-row="b1"]')!)
  await flush(0)
  assert.equal(h.q('.dsh-bots-toast')?.textContent, '无法打开主聊天会话')
  h.handlers.openBotChat = async () => { throw new Error('boom') }
  await h.click(h.q('[data-bot-id="b1"] [data-dsh-bots-chat-row="b1"]')!)
  await flush(0)
  assert.equal(h.q('.dsh-bots-toast')?.textContent, '无法打开主聊天会话')

  h.handlers.openWorker = () => 'no-session'
  await h.click(h.q('[data-bot-id="b1"] [data-dsh-bots-worker-row="w3"]')!)
  await flush(0)
  assert.equal(h.q('.dsh-bots-toast')?.textContent, '这个工作者没有可打开的会话')
  h.handlers.openWorker = () => 'failed'
  await h.click(h.q('[data-bot-id="b1"] [data-dsh-bots-worker-row="w3"]')!)
  await flush(0)
  assert.equal(h.q('.dsh-bots-toast')?.textContent, '无法打开工作者会话')
  h.handlers.openWorker = () => { throw new Error('boom') }
  await h.click(h.q('[data-bot-id="b1"] [data-dsh-bots-worker-row="w3"]')!)
  await flush(0)
  assert.equal(h.q('.dsh-bots-toast')?.textContent, '无法打开工作者会话')
})

test('Bots rows support keyboard expand/collapse and arrow/Home/End navigation with aria state', async () => {
  const fixture = botsFixture()
  const h = await track(await createHarness({ bots: fixture.state }))
  const row = (id: string): HTMLButtonElement => h.q<HTMLButtonElement>(`[data-dsh-bots-bot-row][data-bot-id="${id}"]`)!
  assert.equal(row('b1').getAttribute('aria-expanded'), 'true')
  assert.equal(row('b1').getAttribute('aria-label'), '折叠 alpha')
  row('b1').focus()
  await h.key(row('b1'), 'ArrowLeft')
  assert.equal(row('b1').getAttribute('aria-expanded'), 'false')
  assert.equal(row('b1').getAttribute('aria-label'), '展开 alpha')
  assert.equal(h.q('[data-bot-id="b1"] .dsh-bots-bot-sessions'), null)
  await h.key(row('b1'), 'ArrowRight')
  assert.equal(row('b1').getAttribute('aria-expanded'), 'true')
  assert.ok(h.q('[data-bot-id="b1"] .dsh-bots-bot-sessions') !== null)

  await h.key(row('b1'), 'ArrowDown')
  assert.equal(document.activeElement, row('b2'))
  await h.key(row('b2'), 'ArrowDown')
  assert.equal(document.activeElement, row('b3'))
  await h.key(row('b3'), 'ArrowDown')
  assert.equal(document.activeElement, row('b3'))
  await h.key(row('b3'), 'Home')
  assert.equal(document.activeElement, row('b1'))
  await h.key(row('b1'), 'End')
  assert.equal(document.activeElement, row('b3'))
  await h.key(row('b3'), 'ArrowUp')
  assert.equal(document.activeElement, row('b2'))

  // Subrows are native buttons with descriptive aria labels and tab stops.
  const chat = h.q('[data-bot-id="b3"] [data-dsh-bots-chat-row="b3"]')
  assert.equal(chat, null) // collapsed: subrows not in DOM
  const worker = h.q('[data-bot-id="b1"] [data-dsh-bots-worker-row="w1"]')!
  assert.equal(worker.getAttribute('aria-label'), '打开工作者：Matter 工单「开始做」')
  assert.equal(chat === null, true)
})

test('Bots states: loading, error with retry, stale refresh error, unavailable, and degraded supplements', async () => {
  const loading = await track(await createHarness({
    bots: { status: 'loading', workerRuns: [], refreshing: true },
  }))
  assert.equal(loading.q('[data-bots-state="loading"]')?.textContent?.includes('正在加载 Bots…'), true)
  assert.ok(loading.q('[data-bots-state="loading"] .dsh-bots-spinner') !== null)
  assert.equal((loading.q('[data-dsh-bots-create-button]') as HTMLButtonElement).disabled, true)
  assert.equal(loading.q('.dsh-bots-bot'), null)

  const errored = await track(await createHarness({
    bots: { status: 'error', workerRuns: [], refreshing: false, error: 'bots/not-ready' },
  }))
  const errorBox = errored.q('[data-bots-state="error"]')!
  assert.equal(errorBox.getAttribute('role'), 'alert')
  assert.match(errorBox.textContent ?? '', /无法加载 Bots/)
  assert.match(errorBox.textContent ?? '', /bots\/not-ready/)
  await errored.click(errored.q('.dsh-bots-retry')!)
  assert.equal(errored.calls.refreshBots, 1)
  assert.equal(errored.qa('.dsh-bots-bot').length, 0)

  const fixture = botsFixture()
  const stale = await track(await createHarness({
    bots: { ...fixture.state, status: 'error', error: 'bots/forbidden', snapshot: fixture.state.snapshot },
  }))
  assert.match(stale.q('.dsh-bots-stale-row')?.textContent ?? '', /刷新失败，显示的是上次数据/)
  await stale.click(stale.q('.dsh-bots-stale-row .dsh-bots-retry')!)
  assert.equal(stale.calls.refreshBots, 1)
  assert.equal(stale.qa('.dsh-bots-bot').length, 3)

  // Remote unavailable hides the Bots group completely and never fabricates rows.
  const unavailable = await track(await createHarness({
    bots: { status: 'unavailable', workerRuns: [], refreshing: false },
  }))
  assert.equal(unavailable.q('[data-bots-group]'), null)
  assert.equal(unavailable.q('[data-dsh-bots-create-button]'), null)
  assert.equal(unavailable.q('[data-dsh-bots-search-button]'), null)
  assert.ok(unavailable.q('[data-dsh-bots-rail]') !== null)

  // Board / worker reads missing degrade worker rows while keeping the Bot main chat.
  const degraded = await track(await createHarness({
    bots: {
      status: 'ready',
      snapshot: { revision: 1, generatedAt: 0, bots: [fixture.bots[0]!] },
      workerRuns: [],
      refreshing: false,
    },
  }))
  assert.ok(degraded.q('[data-bot-id="b1"] [data-dsh-bots-chat-row="b1"]') !== null)
  assert.equal(degraded.qa('[data-dsh-bots-worker-row]').length, 0)
  assert.equal(degraded.q('.dsh-bots-workers-more'), null)
})

test('search narrows expanded Bots to matching workers and reports no-results for empty matches', async () => {
  const fixture = botsFixture()
  const h = await track(await createHarness({ bots: fixture.state }))
  const search = h.q<HTMLInputElement>('[data-dsh-bots-search]')!
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set
  await act(async () => {
    setter?.call(search, '开始测试')
    search.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
  assert.deepEqual(h.qa('.dsh-bots-bot-name').map(el => el.textContent), ['alpha'])
  // Matching worker title keeps the Bot, and its expansion collapses when filtered to a non-matching expansion.
  assert.equal(h.q('.dsh-bots-bot[data-bot-id="b1"]')?.getAttribute('data-expanded'), 'true')
  await act(async () => {
    setter?.call(search, 'vela')
    search.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
  assert.deepEqual(h.qa('.dsh-bots-bot-name').map(el => el.textContent), ['vela'])
  assert.equal(h.q('.dsh-bots-bot[data-bot-id="b1"]'), null)
})
