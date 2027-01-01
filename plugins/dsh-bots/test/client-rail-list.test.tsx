/** Bots right-column list (`sidebar.rail.list` key `dsh-bots`) tests (item 164 ②). */
import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { act } from './client-dom.ts'
import { mountWorkspace, type WorkspaceMount } from './workspace-dom.tsx'
import { BotsRailList } from '../src/client/workspace/BotsRailList.tsx'
import { BotsUiStore } from '../src/client/ui-store.ts'
import { clearArchivedBots } from '../src/client/archive-state.ts'
import { createTranslator, en, zh } from '../src/client/locales.ts'
import type { BotsStoreState } from '../src/client/bots-store.ts'
import type { BotSummaryDto, IssueSecondaryStateDto } from '../src/shared/remote-types.ts'
import type { BotsRailListProps } from '../src/client/client-types.ts'

const handles: WorkspaceMount[] = []
async function track(mount: WorkspaceMount): Promise<WorkspaceMount> {
  handles.push(mount)
  return mount
}
afterEach(async () => {
  for (const mount of handles.splice(0).reverse()) await mount.unmount()
  clearArchivedBots()
})

const bots: readonly BotSummaryDto[] = [
  { id: 'b1', name: 'alpha', homeSessionId: 'home-1', lastMessagePreview: 'building parser', lastMessageAt: Date.now() - 30_000, counts: { needsYou: 1, waiting: 0, inProgress: 1, total: 3, runningWorkers: 0 } },
  { id: 'b2', name: 'vela', paused: true },
]

function states(): readonly IssueSecondaryStateDto[] {
  const now = Date.now()
  return [
    {
      issueId: 'ISS-201', issueTitle: '整理发版清单', botId: 'b1', botName: 'alpha', state: 'needs_you', since: now - 3_600_000,
      ask: { askId: 'a-1', question: '周四还是周五？', options: [{ key: 'thu', label: '周四' }], askedAt: now - 3_600_000 },
    },
    { issueId: 'ISS-202', issueTitle: '修复登录超时', botId: 'b2', botName: 'vela', state: 'working', since: now - 600_000, worker: { workerRunId: 'wr-1', status: 'running', startedAt: now - 600_000 } },
    { issueId: 'ISS-203', issueTitle: '等 CI', botId: 'b2', botName: 'vela', state: 'waiting', since: now - 300_000, worker: { workerRunId: 'wr-2', status: 'waiting' } },
  ]
}

function readyState(patch: Partial<BotsStoreState> = {}): BotsStoreState {
  return {
    status: 'ready',
    snapshot: { revision: 1, generatedAt: 1, bots },
    workerRuns: [],
    refreshing: false,
    updatedAt: Date.now(),
    issueStates: states(),
    issueStatesStatus: 'ready',
    ...patch,
  }
}

function railProps(state: BotsStoreState, overrides: Partial<BotsRailListProps> = {}) {
  const calls = {
    chats: [] as Array<{ id: string; hasHome: boolean }>, creates: [] as Array<[string, string | undefined]>,
    refreshes: 0, settings: [] as string[], channels: 0, panels: [] as string[], archived: [] as string[],
    archiveFail: false,
  }
  const obs = { getSnapshot: () => state, subscribe: () => () => {} }
  const ui = new BotsUiStore()
  const props: BotsRailListProps = {
    useBots: ((selector: (s: BotsStoreState) => unknown) => selector(obs.getSnapshot())) as unknown as BotsRailListProps['useBots'],
    t: overrides.t ?? createTranslator(zh),
    openBotChat: async (bot) => { calls.chats.push({ id: bot.id, hasHome: bot.homeSessionId !== undefined }); return { ok: true as const } },
    openWorker: () => 'opened',
    createBot: async (name, folder) => { calls.creates.push([name, folder]); return { ok: true as const } },
    refreshBots: () => { calls.refreshes += 1 },
    openBotSettings: (botId) => { calls.settings.push(botId) },
    archiveBot: async (botId) => {
      calls.archived.push(botId)
      return calls.archiveFail ? { ok: false as const, code: 'bots/conflict' } : { ok: true as const }
    },
    openPanel: (view) => { calls.panels.push(view) },
    onOpenChannelLinks: () => { calls.channels += 1 },
    openAgentChannels: () => { calls.channels += 1 },
    ui,
    hooks: { bots: obs },
    ...overrides,
  }
  return { props, calls, ui }
}

test('BotsRailList rows: whole-row click opens the Bot chat (no → button), only ⋯ remains, search and create work', async () => {
  const { props, calls } = railProps(readyState())
  const h = await track(await mountWorkspace(<BotsRailList {...props} />))
  assert.ok(h.q('[data-dsh-bots-rail-list]') !== null)
  assert.equal(h.qa('[data-dsh-bots-list-row]').length, 2)
  assert.equal(h.q('[data-bot-id="b1"] [data-bot-name]')?.textContent, 'alpha')
  assert.equal(h.q('[data-bot-id="b2"] [data-bot-paused]')?.textContent, '已暂停')
  assert.equal(h.q('[data-bot-needs-you="1"]')?.textContent, '1 个等你拍板')
  // No → button and no settings gear; each row has exactly one icon button (⋯).
  assert.equal(h.q('[data-dsh-bots-open-chat]'), null)
  assert.equal(h.q('[data-dsh-bots-bot-settings]'), null)
  assert.equal(h.qa('[data-dsh-bots-row-menu]').length, 2)
  assert.match(h.q('[data-dsh-bots-row-menu="b1"]')?.getAttribute('aria-label') ?? '', /alpha/)
  // Whole-row click opens the chat.
  await h.click(h.q('[data-dsh-bots-list-row="b1"]')!)
  assert.deepEqual(calls.chats, [{ id: 'b1', hasHome: true }])
  // Selecting the row marks it current.
  const row = h.q('[data-dsh-bots-list-row="b1"]')!
  assert.equal(row.getAttribute('aria-current'), 'true')
  // Search filters locally; no-result copy is dedicated.
  const input = h.q<HTMLInputElement>('[data-dsh-bots-rail-search]')!
  await h.typeInto(input, 'zzz')
  await h.flush(0)
  assert.equal(h.q('[data-rail-state="no-results"]')?.textContent, '没有匹配的 Bot')
  assert.equal(h.q('[data-rail-state="empty"]'), null)
  // Create button opens the dialog.
  await h.click(h.q('[data-dsh-bots-rail-create]')!)
  assert.ok(h.q('#dsh-bots-create-name') !== null)
})

test('BotsRailList summary bar shows running / needs-you counts only when > 0 and opens the matching panel', async () => {
  const { props, calls } = railProps(readyState())
  const h = await track(await mountWorkspace(<BotsRailList {...props} />))
  assert.ok(h.q('[data-bots-summary]') !== null)
  // running = ISS-202 (working + running worker) + ISS-203 (waiting worker) = 2; needs-you = 1
  assert.equal(h.q('[data-summary-running="2"]')?.textContent, '在跑 2')
  assert.equal(h.q('[data-summary-needs-you="1"]')?.textContent, '等我拍板 1')
  await h.click(h.q('[data-summary-running="2"]')!)
  await h.click(h.q('[data-summary-needs-you="1"]')!)
  assert.deepEqual(calls.panels, ['running', 'needsYou'])

  // Zero counts hide the summary bar entirely.
  const none = await track(await mountWorkspace(<BotsRailList {...railProps(readyState({ issueStates: [] })).props} />))
  assert.equal(none.q('[data-bots-summary]'), null)
  assert.equal(none.q('[data-summary-running]'), null)
  assert.equal(none.q('[data-summary-needs-you]'), null)
})

test('BotsRailList never renders a sample-data badge after fixture removal', async () => {
  const h = await track(await mountWorkspace(<BotsRailList {...railProps(readyState()).props} />))
  assert.equal(h.q('[data-bots-fixture-badge]'), null)
  assert.equal(h.container.textContent?.includes('样例数据'), false)
})

test('BotsRailList ⋯ menu: settings opens the drawer, channel links opens the overlay, archive confirms then archives', async () => {
  const { props, calls, ui } = railProps(readyState())
  const h = await track(await mountWorkspace(<BotsRailList {...props} />))
  await h.click(h.q('[data-dsh-bots-row-menu="b1"]')!)
  assert.ok(h.q('[data-bots-row-menu]') !== null)
  assert.deepEqual(h.qa('[data-bots-menu-item]').map(el => el.getAttribute('data-bots-menu-item')), ['settings', 'channelLinks', 'archive'])
  // Focus starts on the first item.
  assert.equal(document.activeElement, h.q('[data-bots-menu-item="settings"]'))
  // ArrowDown walks to the next item; Escape closes and returns focus to the trigger.
  await h.key(document.activeElement!, 'ArrowDown')
  assert.equal(document.activeElement, h.q('[data-bots-menu-item="channelLinks"]'))
  await h.key(document.activeElement!, 'Escape')
  assert.equal(h.q('[data-bots-row-menu]'), null)
  assert.equal(document.activeElement, h.q('[data-dsh-bots-row-menu="b1"]'))

  // Settings action.
  await h.click(h.q('[data-dsh-bots-row-menu="b1"]')!)
  await h.click(h.q('[data-bots-menu-item="settings"]')!)
  assert.deepEqual(calls.settings, ['b1'])
  assert.equal(h.q('[data-bots-row-menu]'), null)

  // Channel links action.
  await h.click(h.q('[data-dsh-bots-row-menu="b1"]')!)
  await h.click(h.q('[data-bots-menu-item="channelLinks"]')!)
  assert.equal(calls.channels, 1)

  // Archive requires a second confirmation inside the menu.
  await h.click(h.q('[data-dsh-bots-row-menu="b2"]')!)
  await h.click(h.q('[data-bots-menu-item="archive"]')!)
  assert.equal(calls.archived.length, 0)
  assert.ok(h.q('[data-bots-menu-confirm]') !== null)
  assert.equal(document.activeElement, h.q('[data-bots-menu-confirm]'))
  await h.click(h.q('[data-bots-menu-confirm]')!)
  await act(async () => { await new Promise(resolve => { setTimeout(resolve, 0) }) })
  assert.deepEqual(calls.archived, ['b2'])
  // Toast and the row disappears after archive.
  assert.equal(h.q('[data-dsh-bots-rail-toast]')?.textContent, '已归档「vela」')
  assert.equal(h.q('[data-dsh-bots-list-row="b2"]'), null)
  void ui
})

test('BotsRailList archive failures keep the row and show an error toast', async () => {
  const { props, calls } = railProps(readyState())
  calls.archiveFail = true
  const h = await track(await mountWorkspace(<BotsRailList {...props} />))
  await h.click(h.q('[data-dsh-bots-row-menu="b1"]')!)
  await h.click(h.q('[data-bots-menu-item="archive"]')!)
  await h.click(h.q('[data-bots-menu-confirm]')!)
  await act(async () => { await new Promise(resolve => { setTimeout(resolve, 0) }) })
  assert.equal(h.q('[data-dsh-bots-rail-toast]')?.getAttribute('role'), 'alert')
  assert.match(h.q('[data-dsh-bots-rail-toast]')?.textContent ?? '', /归档失败/)
  assert.ok(h.q('[data-dsh-bots-list-row="b1"]') !== null)
})

test('BotsRailList shows explicit loading/error/unavailable/empty states and channel summary', async () => {
  const loading = await track(await mountWorkspace(<BotsRailList {...railProps({ status: 'loading', workerRuns: [], refreshing: false }).props} />))
  assert.equal(loading.q('[data-rail-state="loading"]')?.getAttribute('role'), 'status')
  await loading.unmount(); handles.splice(handles.indexOf(loading), 1)

  const unavailable = await track(await mountWorkspace(<BotsRailList {...railProps({ status: 'unavailable', workerRuns: [], refreshing: false }).props} />))
  assert.equal(unavailable.q('[data-rail-state="unavailable"]')?.getAttribute('role'), 'alert')
  await unavailable.unmount(); handles.splice(handles.indexOf(unavailable), 1)

  const error = await track(await mountWorkspace(<BotsRailList {...railProps({ status: 'error', workerRuns: [], refreshing: false, error: 'bots/forbidden' }).props} />))
  assert.equal(error.q('[data-rail-state="error"]')?.getAttribute('role'), 'alert')
  await error.unmount(); handles.splice(handles.indexOf(error), 1)

  const empty = await track(await mountWorkspace(<BotsRailList {...railProps(readyState({ snapshot: { revision: 1, generatedAt: 1, bots: [] } })).props} />))
  assert.match(empty.q('[data-rail-state="empty"]')?.textContent ?? '', /暂无 Bot/)
  await empty.unmount(); handles.splice(handles.indexOf(empty), 1)

  const channelLinks = [{ roomId: 'room_1', name: 'Team', channelId: 'CHN-1', memberBotIds: ['b1'], replyMode: 'mentions' as const, maxRequestDepth: 4 }]
  const h = await track(await mountWorkspace(<BotsRailList {...railProps(readyState({ channelLinks, channelLinksStatus: 'ready' })).props} />))
  assert.ok(h.q('[data-rail-channel-summary]') !== null)
  assert.match(h.q('[data-rail-channel-summary]')?.textContent ?? '', /1 个频道映射/)
  await h.click(h.q('[data-rail-channel-summary-open]')!)
})

test('BotsRailList English copy renders without CJK text', async () => {
  const enView = await track(await mountWorkspace(<BotsRailList {...railProps(readyState(), { t: createTranslator(en) }).props} />))
  const text = enView.container.textContent ?? ''
  assert.equal(/[\u3400-\u9fff]/.test(text), false)
  const attrs = enView.qa('[aria-label],[title],[placeholder]').flatMap(el => [
    el.getAttribute('aria-label') ?? '', el.getAttribute('title') ?? '', el.getAttribute('placeholder') ?? '',
  ]).join(' ')
  assert.equal(/[\u3400-\u9fff]/.test(attrs), false)
  await enView.click(enView.q('[data-dsh-bots-row-menu="b1"]')!)
  assert.equal(/[\u3400-\u9fff]/.test(enView.q('[data-bots-row-menu]')?.textContent ?? ''), false)
})

test('BotsRailList create dialog submits the validated folder, toasts, refreshes and opens the created Bot chat', async () => {
  const calls = { creates: [] as Array<[string, string | undefined]>, refreshes: 0, chats: [] as string[] }
  const obs = { getSnapshot: () => readyState(), subscribe: () => () => {} }
  const createdBot = { id: 'g1', name: 'Gamma' }
  const h = await track(await mountWorkspace(
    <BotsRailList
      useBots={((selector: (s: BotsStoreState) => unknown) => selector(obs.getSnapshot())) as unknown as BotsRailListProps['useBots']}
      t={createTranslator(zh)}
      openBotChat={async (bot) => { calls.chats.push(bot.id); return { ok: true } }}
      openWorker={() => 'opened'}
      createBot={async (name, folder) => { calls.creates.push([name, folder]); return { ok: true, bot: createdBot } }}
      refreshBots={() => { calls.refreshes += 1 }}
      openBotSettings={() => {}}
      hooks={{ bots: obs as never }}
    />,
  ))
  await h.click(h.q('[data-dsh-bots-rail-create]')!)
  await act(async () => { await new Promise(resolve => { setTimeout(resolve, 0) }) })
  const input = h.q<HTMLInputElement>('#dsh-bots-create-name')!
  assert.ok(input !== null)
  await h.typeInto(input, 'Gamma')
  await h.typeInto(h.q<HTMLInputElement>('#dsh-bots-create-folder')!, 'gamma-bot')
  await h.click(h.q('[data-dsh-bots-create-confirm]')!)
  await act(async () => { await new Promise(resolve => { setTimeout(resolve, 0) }) })
  assert.deepEqual(calls.creates, [['Gamma', 'gamma-bot']])
  assert.equal(calls.refreshes, 1)
  assert.deepEqual(calls.chats, ['g1'])
  assert.equal(h.q('[data-dsh-bots-rail-toast]')?.textContent, '已创建 Bot「Gamma」')
  // The rail toast is the only toast container for a rail-created Bot (no second fixed panel toast).
  assert.equal(h.qa('[data-dsh-bots-rail-toast]').length, 1)
  assert.equal(h.q('[data-dsh-bots-toast]'), null)
})

test('BotsRailList toasts auto-dismiss after 3200ms and archive toasts clear too', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  t.after(() => { t.mock.timers.reset() })
  const { props, calls } = railProps(readyState())
  const h = await track(await mountWorkspace(<BotsRailList {...props} />))

  // Create toast auto-dismisses at 3200ms.
  await h.click(h.q('[data-dsh-bots-rail-create]')!)
  await h.typeInto(h.q<HTMLInputElement>('#dsh-bots-create-name')!, 'Gamma')
  await h.click(h.q('[data-dsh-bots-create-confirm]')!)
  await act(async () => { t.mock.timers.tick(0) })
  assert.equal(h.q('[data-dsh-bots-rail-toast]')?.textContent, '已创建 Bot「Gamma」')
  assert.equal(h.qa('[data-dsh-bots-rail-toast]').length, 1)
  assert.equal(h.q('[data-dsh-bots-toast]'), null)
  await act(async () => { t.mock.timers.tick(3199) })
  assert.ok(h.q('[data-dsh-bots-rail-toast]') !== null)
  await act(async () => { t.mock.timers.tick(1) })
  assert.equal(h.q('[data-dsh-bots-rail-toast]'), null)

  // Archive toast uses the same auto-dismiss timer.
  await h.click(h.q('[data-dsh-bots-row-menu="b2"]')!)
  await h.click(h.q('[data-bots-menu-item="archive"]')!)
  await h.click(h.q('[data-bots-menu-confirm]')!)
  await act(async () => { t.mock.timers.tick(0) })
  assert.deepEqual(calls.archived, ['b2'])
  assert.equal(h.q('[data-dsh-bots-rail-toast]')?.textContent, '已归档「vela」')
  await act(async () => { t.mock.timers.tick(3200) })
  assert.equal(h.q('[data-dsh-bots-rail-toast]'), null)
})
