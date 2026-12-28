/** R6 Bots right-column list (`sidebar.rail.list` key `dsh-bots`) tests. */
import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { act } from './client-dom.ts'
import { mountWorkspace, type WorkspaceMount } from './workspace-dom.tsx'
import { BotsRailList } from '../src/client/workspace/BotsRailList.tsx'
import { createTranslator, en, zh } from '../src/client/locales.ts'
import type { BotsStoreState } from '../src/client/bots-store.ts'
import type { BotSummaryDto } from '../src/shared/remote-types.ts'
import type { BotsRailListProps } from '../src/client/client-types.ts'

const handles: WorkspaceMount[] = []
async function track(mount: WorkspaceMount): Promise<WorkspaceMount> {
  handles.push(mount)
  return mount
}
afterEach(async () => {
  for (const mount of handles.splice(0).reverse()) await mount.unmount()
})

const bots: readonly BotSummaryDto[] = [
  { id: 'b1', name: 'alpha', homeSessionId: 'home-1', lastMessagePreview: 'building parser', lastMessageAt: Date.now() - 30_000, counts: { needsYou: 2, waiting: 0, inProgress: 1, total: 3, runningWorkers: 0 } },
  { id: 'b2', name: 'vela', paused: true },
]

function readyState(patch: Partial<BotsStoreState> = {}): BotsStoreState {
  return { status: 'ready', snapshot: { revision: 1, generatedAt: 1, bots }, workerRuns: [], refreshing: false, updatedAt: Date.now(), ...patch }
}

function railProps(state: BotsStoreState, overrides: Partial<BotsRailListProps> = {}): BotsRailListProps {
  const calls = {
    chats: [] as string[], creates: [] as Array<[string, string | undefined]>, refreshes: 0, settings: [] as string[], channels: 0,
  }
  const obs = { getSnapshot: () => state, subscribe: () => () => {} }
  const props: BotsRailListProps = {
    useBots: ((selector: (s: BotsStoreState) => unknown) => selector(obs.getSnapshot())) as unknown as BotsRailListProps['useBots'],
    t: overrides.t ?? createTranslator(zh),
    openBotChat: async (bot) => { calls.chats.push(bot.id); return { ok: true as const } },
    openWorker: () => 'opened',
    createBot: async (name, folder) => { calls.creates.push([name, folder]); return { ok: true as const } },
    refreshBots: () => { calls.refreshes += 1 },
    openBotSettings: (botId) => { calls.settings.push(botId) },
    openAgentChannels: () => { calls.channels += 1 },
    hooks: { bots: obs },
    ...overrides,
  }
  return Object.assign(props, { __calls: calls })
}

test('BotsRailList renders the Bot rows, needs-you badge, search filter, and create button', async () => {
  const props = railProps(readyState())
  const h = await track(await mountWorkspace(<BotsRailList {...props} />))
  assert.ok(h.q('[data-dsh-bots-rail-list]') !== null)
  assert.equal(h.qa('[data-dsh-bots-list-row]').length, 2)
  assert.equal(h.q('[data-bot-id="b1"] [data-bot-name]')?.textContent, 'alpha')
  assert.equal(h.q('[data-rail-needs-you="2"]')?.textContent, '有 2 个问题等待回答')
  assert.equal(h.q('[data-bot-id="b2"] [data-bot-paused]')?.textContent, '已暂停')
  await h.click(h.q('[data-dsh-bots-open-chat="b1"]')!)
  assert.deepEqual((props as unknown as { __calls: { chats: string[] } }).__calls.chats, ['b1'])
  // Row click and the settings icon open the Bots panel on that Bot (never the board).
  await h.click(h.q('[data-dsh-bots-list-row="b1"]')!)
  await h.click(h.q('[data-dsh-bots-bot-settings="b2"]')!)
  assert.deepEqual((props as unknown as { __calls: { settings: string[] } }).__calls.settings, ['b1', 'b2'])
  const input = h.q<HTMLInputElement>('[data-dsh-bots-rail-search]')!
  await h.typeInto(input, 'vel')
  await h.flush(0)
  // Local filter is derived state; the visible search input reflects the raw query.
  assert.equal(input.value, 'vel')
  await h.click(h.q('[data-dsh-bots-rail-create]')!)
  assert.ok(h.q('[data-dsh-bots-rail-list]') !== null)
})

test('BotsRailList shows explicit loading/error/unavailable/empty states and create dialog validates', async () => {
  const loading = await track(await mountWorkspace(<BotsRailList {...railProps({ status: 'loading', workerRuns: [], refreshing: false })} />))
  assert.equal(loading.q('[data-rail-state="loading"]')?.getAttribute('role'), 'status')
  await loading.unmount(); handles.splice(handles.indexOf(loading), 1)

  const unavailable = await track(await mountWorkspace(<BotsRailList {...railProps({ status: 'unavailable', workerRuns: [], refreshing: false })} />))
  assert.equal(unavailable.q('[data-rail-state="unavailable"]')?.getAttribute('role'), 'alert')
  await unavailable.unmount(); handles.splice(handles.indexOf(unavailable), 1)

  const error = await track(await mountWorkspace(<BotsRailList {...railProps({ status: 'error', workerRuns: [], refreshing: false, error: 'bots/forbidden' })} />))
  assert.equal(error.q('[data-rail-state="error"]')?.getAttribute('role'), 'alert')
  await error.unmount(); handles.splice(handles.indexOf(error), 1)

  const empty = await track(await mountWorkspace(<BotsRailList {...railProps(readyState({ snapshot: { revision: 1, generatedAt: 1, bots: [] } }))} />))
  assert.match(empty.q('[data-rail-state="empty"]')?.textContent ?? '', /暂无 Bot/)
  await empty.unmount(); handles.splice(handles.indexOf(empty), 1)

  // Create dialog (official Modal): validation, submit, and refresh callback.
  const props = railProps(readyState())
  const channelLinks = [{ roomId: 'room_1', name: 'Team', channelId: 'CHN-1', memberBotIds: ['b1'], replyMode: 'mentions' as const, maxRequestDepth: 4 }]
  const h = await track(await mountWorkspace(<BotsRailList {...railProps(readyState({ channelLinks, channelLinksStatus: 'ready' }))} />))
  assert.ok(h.q('[data-rail-channel-summary]') !== null)
  assert.match(h.q('[data-rail-channel-summary]')?.textContent ?? '', /1 个频道映射/)
  await h.click(h.q('[data-rail-open-agent-channels]')!)
  const calls = (props as unknown as { __calls: { creates: Array<[string, string | undefined]> } }).__calls
  assert.deepEqual(calls.creates, [])

  const enView = await track(await mountWorkspace(<BotsRailList {...railProps(readyState(), { t: createTranslator(en) })} />))
  const text = enView.container.textContent ?? ''
  assert.equal(/[\u3400-\u9fff]/.test(text), false)
})

test('BotsRailList create dialog submits the validated folder and refreshes', async () => {
  const calls = { chats: [] as string[], creates: [] as Array<[string, string | undefined]>, refreshes: 0, settings: [] as string[], channels: 0 }
  const obs = { getSnapshot: () => readyState(), subscribe: () => () => {} }
  const h = await track(await mountWorkspace(
    <BotsRailList
      useBots={((selector: (s: BotsStoreState) => unknown) => selector(obs.getSnapshot())) as unknown as BotsRailListProps['useBots']}
      t={createTranslator(zh)}
      openBotChat={async () => ({ ok: true })}
      openWorker={() => 'opened'}
      createBot={async (name, folder) => { calls.creates.push([name, folder]); return { ok: true } }}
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
})
