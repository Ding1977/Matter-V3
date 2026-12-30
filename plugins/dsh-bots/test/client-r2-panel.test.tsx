/** R2 Bots workspace tests: BotsPanel, BotsList, CreateBotDialog, NotificationsTrailing, ui-store, and Home actions. */
import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { useState } from 'react'
import { act } from './client-dom.ts'
import { mountWorkspace, type WorkspaceMount } from './workspace-dom.tsx'
import { CreateBotDialog } from '../src/client/workspace/CreateBotDialog.tsx'
import { NotificationsTrailing, trailingCountOf } from '../src/client/workspace/NotificationsTrailing.tsx'
import {
  BotsUiStore, BOTS_UI_INITIAL, deriveIssueStateCounts, deriveNeedsYouItems, deriveRunningItems,
  deriveSelectedBot, deriveVisibleBots,
} from '../src/client/ui-store.ts'
import { BotDetailDialog } from '../src/client/workspace/BotDetail.tsx'
import { createTranslator, zh } from '../src/client/locales.ts'
import { observable } from './client-dom.ts'
import type { BotsStoreState, RemoteOutcome } from '../src/client/bots-store.ts'
import type { BotDetailDto, BotSummaryDto, IssueSecondaryStateDto } from '../src/shared/remote-types.ts'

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

function botsFixture(): readonly BotSummaryDto[] {
  return [
    {
      id: 'b1', name: 'alpha', homeSessionId: 'home-1', homeSessionState: 'ready',
      lastMessagePreview: 'building parser', lastMessageAt: Date.now() - 30_000,
      counts: { needsYou: 2, waiting: 0, inProgress: 1, total: 3, runningWorkers: 0 },
    },
    { id: 'b2', name: 'vela', paused: true, lastMessagePreview: 'done report', lastMessageAt: Date.now() - 3_600_000 },
    { id: 'b3', name: '小助手', purpose: 'research helper' },
  ]
}

test('ui-store holds raw inputs, remembers selection, and derives visible bots + issue-state counts', () => {
  const store = new BotsUiStore()
  assert.deepEqual(store.getSnapshot(), BOTS_UI_INITIAL)
  const seen: string[] = []
  const off = store.subscribe(() => { seen.push(JSON.stringify(store.getSnapshot())) })
  store.selectBot('b1')
  store.setQuery('vel')
  store.setCreateOpen(true)
  store.setView('needsYou')
  store.openSettings('b1')
  store.setChannelLinksOpen(true)
  assert.equal(store.getSnapshot().selectedBotId, 'b1')
  assert.equal(store.getSnapshot().query, 'vel')
  assert.equal(store.getSnapshot().createOpen, true)
  assert.equal(store.getSnapshot().view, 'needsYou')
  assert.equal(store.getSnapshot().settingsBotId, 'b1')
  assert.equal(store.getSnapshot().channelLinksOpen, true)
  assert.equal(seen.length, 6)
  off()
  store.reset()
  assert.deepEqual(store.getSnapshot(), BOTS_UI_INITIAL)

  const data = new Map<string, string>()
  const storage = { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => { data.set(key, value) } }
  const remembered = new BotsUiStore(storage)
  remembered.selectBot('b2')
  assert.equal(data.get('matter.bots.lastSelected.v1'), 'b2')
  assert.equal(new BotsUiStore(storage).getSnapshot().selectedBotId, 'b2')

  const bots = botsFixture()
  assert.equal(deriveVisibleBots(bots, '').length, 3)
  assert.deepEqual(deriveVisibleBots(bots, 'vel').map(bot => bot.id), ['b2'])
  assert.deepEqual(deriveVisibleBots(bots, 'RESEARCH').map(bot => bot.id), ['b3'])
  assert.equal(deriveVisibleBots(bots, 'nothing').length, 0)
  assert.equal(deriveSelectedBot(bots, 'gone')?.id, 'b1')
  assert.equal(deriveSelectedBot(bots, undefined)?.id, 'b1')
  assert.equal(deriveSelectedBot([], 'b1'), undefined)
})

test('ui-store derives needs-you / running counts and panel rows from issue states', () => {
  const now = Date.now()
  const items: IssueSecondaryStateDto[] = [
    { issueId: 'ISS-1', issueTitle: 'A', botId: 'b1', botName: 'alpha', state: 'needs_you', since: now - 1000, ask: { askId: 'a-1', question: 'Q', options: [], askedAt: now - 1000 } },
    { issueId: 'ISS-2', issueTitle: 'B', botId: 'b1', botName: 'alpha', state: 'needs_you', since: now - 2000 },
    { issueId: 'ISS-3', issueTitle: 'C', botId: 'b1', botName: 'alpha', state: 'working', since: now - 3000 },
    { issueId: 'ISS-4', issueTitle: 'D', botId: 'b2', botName: 'vela', state: 'waiting', since: now - 4000, worker: { workerRunId: 'wr', status: 'waiting', startedAt: now - 4000 } },
    { issueId: 'ISS-5', issueTitle: 'E', botId: 'b2', botName: 'vela', state: 'reviewing', since: now - 5000 },
    { issueId: 'ISS-6', issueTitle: 'F', botId: 'b2', botName: 'vela', state: 'working', since: now - 6000, worker: { workerRunId: 'wr2', status: 'succeeded' } },
  ]
  assert.deepEqual(deriveIssueStateCounts(items), { needsYou: 1, running: 3 })
  assert.deepEqual(deriveNeedsYouItems(items).map(item => item.issueId), ['ISS-1', 'ISS-2'])
  assert.deepEqual(deriveRunningItems(items).map(item => item.issueId), ['ISS-3', 'ISS-4', 'ISS-5', 'ISS-6'])
  assert.deepEqual(deriveIssueStateCounts([]), { needsYou: 0, running: 0 })
})

test('CreateBotDialog validates name/folder, disables while submitting, and closes on Escape', async () => {
  const calls: Array<[string, string | undefined]> = []
  let closeCount = 0
  let createdName: string | undefined
  const h = await track(await mountWorkspace(
    <CreateBotDialog
      t={createTranslator(zh)}
      onSubmit={async (name, folder) => { calls.push([name, folder]); return { ok: true } }}
      onClose={() => { closeCount += 1 }}
      onCreated={(name) => { createdName = name }}
    />,
  ))
  const input = h.q<HTMLInputElement>('#dsh-bots-create-name')!
  assert.equal(input.hasAttribute('data-modal-autofocus'), true)
  await h.click(h.q('[data-dsh-bots-create-confirm]')!)
  assert.match(h.q('[data-dsh-bots-create-error]')?.textContent ?? '', /请输入 Bot 名称/)
  await h.typeInto(input, 'Gamma')
  await h.typeInto(h.q<HTMLInputElement>('#dsh-bots-create-folder')!, 'Bad Folder')
  await h.click(h.q('[data-dsh-bots-create-confirm]')!)
  assert.match(h.q('[data-dsh-bots-create-error]')?.textContent ?? '', /目录名只能包含小写字母/)
  await h.typeInto(h.q<HTMLInputElement>('#dsh-bots-create-folder')!, 'gamma-bot')
  await h.click(h.q('[data-dsh-bots-create-confirm]')!)
  await h.flush(0)
  assert.deepEqual(calls, [['Gamma', 'gamma-bot']])
  assert.equal(createdName, 'Gamma')
  await h.key(document, 'Escape')
  assert.equal(closeCount, 1)
})

test('NotificationsTrailing renders needs-you count for ready snapshots, 99+ cap, and nothing otherwise', async () => {
  const translate = createTranslator(zh)
  assert.equal(trailingCountOf({ status: 'loading', workerRuns: [], refreshing: false }), 0)
  assert.equal(trailingCountOf({ status: 'unavailable', workerRuns: [], refreshing: false }), 0)
  assert.equal(trailingCountOf({ status: 'ready', workerRuns: [], refreshing: false, snapshot: { revision: 1, generatedAt: 0, bots: botsFixture() } }), 2)

  function Host({ state }: { readonly state: BotsStoreState }) {
    const obs = useState(() => observable<BotsStoreState>(state))[0]
    const useBots = <Selected,>(selector: (s: BotsStoreState) => Selected): Selected => selector(obs.getSnapshot())
    return <NotificationsTrailing useBots={useBots as never} t={translate} wide />
  }
  const zero = await track(await mountWorkspace(<Host state={{ status: 'ready', workerRuns: [], refreshing: false, snapshot: { revision: 1, generatedAt: 0, bots: [] } }} />))
  assert.equal(zero.q('[data-needs-you-trailing]'), null)
  await zero.unmount(); handles.splice(handles.indexOf(zero), 1)

  const loading = await track(await mountWorkspace(<Host state={{ status: 'loading', workerRuns: [], refreshing: false }} />))
  assert.equal(loading.q('[data-needs-you-trailing]'), null)
  await loading.unmount(); handles.splice(handles.indexOf(loading), 1)

  const shown = await track(await mountWorkspace(<Host state={{ status: 'ready', workerRuns: [], refreshing: false, snapshot: { revision: 1, generatedAt: 0, bots: botsFixture() } }} />))
  assert.equal(shown.q('[data-needs-you-trailing="2"]')?.textContent?.includes('2'), true)
  assert.match(shown.q('[data-needs-you-trailing="2"]')?.textContent ?? '', /2 个等你拍板/)
  assert.equal(shown.q('[data-needs-you-trailing="2"] [data-visually-hidden]') !== null, true)
  assert.equal(shown.q('[data-needs-you-trailing="2"]')?.getAttribute('data-wide'), '')
  await shown.unmount(); handles.splice(handles.indexOf(shown), 1)

  const big = await track(await mountWorkspace(<Host state={{ status: 'ready', workerRuns: [], refreshing: false, snapshot: { revision: 1, generatedAt: 0, bots: [{ id: 'b1', name: 'x', counts: { needsYou: 120, waiting: 0, inProgress: 0, total: 120, runningWorkers: 0 } }] } }} />))
  assert.equal(big.q('[data-needs-you-trailing="120"]')?.textContent?.includes('99+'), true)
})

test('BotDetail inline computer subpage runs Home actions and reports errors with code mapping', async () => {
  let ensureCalls = 0
  let archiveCalls = 0
  const base: BotDetailDto = { id: 'b1', name: 'alpha', rev: 3, homeSessionId: 'home-1', homeSessionState: 'ready', agentPreset: 'matter-bot' }
  const h = await track(await mountWorkspace(
    <BotDetailDialog
      botId="b1"
      mode="inline"
      t={createTranslator(zh)}
      loadBotDetail={async () => ok(base)}
      saveBot={async () => ok({ ...base, rev: 4 })}
      onClose={() => {}}
      onEnsureHome={async () => { ensureCalls += 1; return fail('bots/not-ready') }}
      onArchive={async () => { archiveCalls += 1; return fail('bots/conflict') }}
    />,
  ))
  await act(async () => { await new Promise(resolve => { setTimeout(resolve, 0) }) })
  // Home actions live on the computer subpage.
  await h.click(h.q('[data-settings-page="computer"]')!)
  await h.click(h.q('[data-bot-ensure-home]')!)
  await act(async () => { await new Promise(resolve => { setTimeout(resolve, 0) }) })
  assert.equal(ensureCalls, 1)
  assert.match(h.q('[data-bot-home-error="bots/not-ready"]')?.textContent ?? '', /尚未就绪/)
  // Inline mode has no modal layer; Escape from inside a subpage returns to the root instead of closing.
  await h.key(h.q('[data-settings-screen]')!, 'Escape')
  assert.equal(h.q('[data-settings-screen]')?.getAttribute('data-settings-screen'), 'root')
  assert.ok(h.q('[data-bot-detail="b1"]') !== null)
  // Archive still asks for confirmation before calling onArchive and reports its error.
  await h.click(h.q('[data-bot-archive]')!)
  await h.click(h.q('[data-bot-archive-confirm]')!)
  await act(async () => { await new Promise(resolve => { setTimeout(resolve, 0) }) })
  assert.equal(archiveCalls, 1)
  assert.match(h.q('[data-bot-home-error="bots/conflict"]')?.textContent ?? '', /保存失败：bots\/conflict/)
})
