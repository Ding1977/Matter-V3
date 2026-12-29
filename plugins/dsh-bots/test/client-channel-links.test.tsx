/** R5 ChannelLinkTab tests: read-only mapping table, states, jump into agent-channels, zh/en, 390. */
import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { act } from './client-dom.ts'
import { mountWorkspace, type WorkspaceMount } from './workspace-dom.tsx'
import { BotsPanel, type BotsPanelProps } from '../src/client/workspace/BotsPanel.tsx'
import { ChannelLinkTab, channelLinksStateOf } from '../src/client/workspace/ChannelLinkTab.tsx'
import { BotsUiStore } from '../src/client/ui-store.ts'
import { createTranslator, en, zh } from '../src/client/locales.ts'
import { observable } from './client-dom.ts'
import type { BotsStoreState, RemoteOutcome } from '../src/client/bots-store.ts'
import type { BotDetailDto, BotSummaryDto, ChannelLinkDto } from '../src/shared/remote-types.ts'

const handles: WorkspaceMount[] = []
async function track(mount: WorkspaceMount): Promise<WorkspaceMount> {
  handles.push(mount)
  return mount
}
afterEach(async () => {
  for (const mount of handles.splice(0).reverse()) await mount.unmount()
})

const ok = <T,>(value: T): RemoteOutcome<T> => ({ ok: true, value })

function linksFixture(): readonly ChannelLinkDto[] {
  return [
    { roomId: 'room_ops', name: 'Ops room', channelId: 'CHN-1', memberBotIds: ['b1', 'b2'], replyMode: 'all', maxRequestDepth: 2 },
    { roomId: 'room_local', name: 'Local room', memberBotIds: ['b1'], replyMode: 'mentions', maxRequestDepth: 4 },
  ]
}

function botsFixture(): readonly BotSummaryDto[] {
  return [{ id: 'b1', name: 'alpha', homeSessionId: 'home-1', homeSessionState: 'ready' }]
}

function stateOf(overrides: Partial<BotsStoreState> = {}): BotsStoreState {
  return {
    status: 'ready',
    snapshot: { revision: 1, generatedAt: 1, bots: botsFixture() },
    workerRuns: [],
    refreshing: false,
    channelLinks: linksFixture(),
    channelLinksStatus: 'ready',
    updatedAt: 1,
    ...overrides,
  }
}

function panelOptions(state: BotsStoreState, t = createTranslator(zh)) {
  const obs = observable<BotsStoreState>(state)
  const ui = new BotsUiStore()
  const calls = { openedAgentChannels: 0, refreshedLinks: 0 }
  const useBots = <Selected,>(selector: (s: BotsStoreState) => Selected): Selected => selector(obs.getSnapshot())
  const props: BotsPanelProps = {
    loadBotDetail: async (botId) => ok({ id: botId, name: 'alpha', rev: 1 } as BotDetailDto),
    saveBot: async (request) => ok({ id: request.botId, name: 'alpha', rev: 2 } as BotDetailDto),
    createBot: async () => ({ ok: true as const }),
    ensureHomeSession: async (botId) => ok({ id: botId, name: 'alpha', rev: 2 } as BotDetailDto),
    archiveBot: async (request) => ok({ id: request.botId, name: 'alpha', rev: 2 } as BotDetailDto),
    restoreBot: async (request) => ok({ id: request.botId, name: 'alpha', rev: 3 } as BotDetailDto),
    refreshBots: () => {},
    openSession: () => {},
    openBotChat: async () => ({ ok: true as const }),
    openAgentChannels: () => { calls.openedAgentChannels += 1 },
    refreshChannelLinks: () => { calls.refreshedLinks += 1 },
    ui,
    hooks: { bots: obs },
    useBots,
    t,
  }
  return { props, ui, calls }
}

test('channelLinksStateOf derives explicit states from the store snapshot', () => {
  assert.equal(channelLinksStateOf(stateOf({ channelLinksStatus: undefined })), 'loading')
  assert.equal(channelLinksStateOf(stateOf({ channelLinksStatus: 'loading' })), 'loading')
  assert.equal(channelLinksStateOf(stateOf({ channelLinksStatus: 'unavailable' })), 'unavailable')
  assert.equal(channelLinksStateOf(stateOf({ channelLinksStatus: 'error' })), 'error')
  assert.equal(channelLinksStateOf(stateOf({ channelLinks: [], channelLinksStatus: 'ready' })), 'empty')
  assert.equal(channelLinksStateOf(stateOf()), 'ready')
})

test('ChannelLinkTab renders the read-only mapping table, unmapped rows, policy, and jumps to agent-channels', async () => {
  let opened = 0
  let refreshed = 0
  const h = await track(await mountWorkspace(
    <ChannelLinkTab state={stateOf()} t={createTranslator(zh)} openAgentChannels={() => { opened += 1 }} onRefresh={() => { refreshed += 1 }} />,
  ))
  const root = h.q('[data-dsh-bots-channel-links]')!
  assert.equal(root.getAttribute('data-state'), 'ready')
  // Embedded (non-overlay) rendering is not a dialog and carries no aria-modal.
  assert.equal(root.getAttribute('role'), null)
  assert.equal(root.getAttribute('aria-modal'), null)
  const rows = [...root.querySelectorAll('[data-channel-link-row]')].map(el => el.getAttribute('data-channel-link-row'))
  assert.deepEqual(rows, ['room_ops', 'room_local'])
  assert.equal(root.querySelector('[data-channel-link-channel="CHN-1"]')?.textContent, 'CHN-1')
  assert.ok(root.querySelector('[data-channel-link-unmapped]') !== null)
  const text = root.textContent ?? ''
  assert.ok(text.includes('Ops room'))
  assert.ok(text.includes('全部回复 · 深度 2'))
  assert.ok(text.includes('仅 @ 回复 · 深度 4'))
  assert.ok(text.includes('b1, b2'))
  await h.click(root.querySelector('[data-channel-links-open]')!)
  assert.equal(opened, 1)
  assert.equal(refreshed, 0)
})

test('ChannelLinkTab renders loading, empty, error/unavailable with retry, and English copy', async () => {
  const loading = await track(await mountWorkspace(
    <ChannelLinkTab state={stateOf({ channelLinksStatus: 'loading', channelLinks: [] })} t={createTranslator(zh)} />,
  ))
  assert.equal(loading.q('[data-dsh-bots-channel-links]')?.getAttribute('data-state'), 'loading')
  assert.equal(loading.q('[role="status"]')?.textContent, '正在加载频道映射…')
  await loading.unmount()
  handles.pop()

  let refreshed = 0
  const empty = await track(await mountWorkspace(
    <ChannelLinkTab state={stateOf({ channelLinks: [], channelLinksStatus: 'ready' })} t={createTranslator(zh)} openAgentChannels={() => {}} onRefresh={() => { refreshed += 1 }} />,
  ))
  assert.equal(empty.q('[data-dsh-bots-channel-links]')?.getAttribute('data-state'), 'empty')
  assert.ok((empty.q('[role="status"]')?.textContent ?? '').includes('暂无频道映射'))
  await empty.click(empty.q('[data-channel-links-open]')!)
  await empty.unmount()
  handles.pop()

  const failing = await track(await mountWorkspace(
    <ChannelLinkTab state={stateOf({ channelLinksStatus: 'error', channelLinks: [] })} t={createTranslator(en)} onRefresh={() => { refreshed += 1 }} />,
  ))
  assert.equal(failing.q('[data-dsh-bots-channel-links]')?.getAttribute('data-state'), 'error')
  assert.equal(failing.q('[role="alert"]')?.textContent, 'Could not load channel mapping')
  await failing.click(failing.q('[data-channel-links-retry]')!)
  assert.equal(refreshed, 1)
  await failing.unmount()
  handles.pop()

  const english = await track(await mountWorkspace(
    <ChannelLinkTab state={stateOf()} t={createTranslator(en)} openAgentChannels={() => {}} />,
  ))
  const enText = english.q('[data-dsh-bots-channel-links]')?.textContent ?? ''
  assert.equal(english.q('table')?.getAttribute('aria-label'), 'Room-to-channel mapping')
  assert.ok(enText.includes('Room-to-channel mapping') || enText.includes('Rooms keep only the mapping'))
  assert.ok(enText.includes('All members reply · depth 2'))
  assert.ok(enText.includes('Mentions only · depth 4'))
  assert.equal(/[\u3400-\u9fff]/.test(enText), false)
})

test('BotsPanel opens ChannelLinkTab as a menu-driven overlay and closes it', async () => {
  const { props, calls, ui } = panelOptions(stateOf())
  const h = await track(await mountWorkspace(<BotsPanel {...props} />))
  // No tab strip any more: the chat view is the default main-column content.
  assert.equal(h.q('[data-bots-tab]'), null)
  assert.equal(h.q('[data-dsh-bots-channel-links]'), null)
  assert.equal(h.q('[data-bots-view]')?.getAttribute('data-bots-view'), 'chat')

  // Channel mapping opens from the ⋯ menu.
  await h.click(h.q('[data-bots-chat-menu]')!)
  await h.click(h.q('[data-bots-menu-item="channelLinks"]')!)
  assert.equal(h.q('[data-dsh-bots-channel-links]')?.getAttribute('data-state'), 'ready')
  assert.deepEqual(h.qa('[data-channel-link-row]').map(el => el.getAttribute('data-channel-link-row')), ['room_ops', 'room_local'])

  await h.click(h.q('[data-channel-links-open]')!)
  assert.equal(calls.openedAgentChannels, 1)

  // Overlay is a true modal: role=dialog aria-modal, initial focus on the close button.
  const overlay = h.q('[data-dsh-bots-channel-links]')!
  assert.equal(overlay.getAttribute('role'), 'dialog')
  assert.equal(overlay.getAttribute('aria-modal'), 'true')
  assert.equal(document.activeElement, h.q('[data-channel-links-close]'))
  // Tab trap stays inside the overlay (last focusable wraps to the first).
  const focusables = [...overlay.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), a[href], [tabindex="0"]')]
  assert.ok(focusables.length >= 2)
  focusables.at(-1)!.focus()
  await h.key(document, 'Tab')
  assert.equal(document.activeElement, focusables[0])
  await h.key(document, 'Tab', { shiftKey: true })
  assert.equal(document.activeElement, focusables.at(-1))
  // Escape closes the overlay too.
  await h.key(document, 'Escape')
  await h.flush(0)
  assert.equal(h.q('[data-dsh-bots-channel-links]'), null)
  assert.equal(ui.getSnapshot().channelLinksOpen, false)

  // Escape restores focus to the opener captured before the modal (the ⋯ menu trigger).
  const trigger = h.q<HTMLButtonElement>('[data-bots-chat-menu]')!
  trigger.focus()
  await h.click(trigger)
  await h.click(h.q('[data-bots-menu-item="channelLinks"]')!)
  await h.flush(0)
  assert.ok(h.q('[data-dsh-bots-channel-links]') !== null)
  await h.key(document, 'Escape')
  await h.flush(0)
  assert.equal(h.q('[data-dsh-bots-channel-links]'), null)
  assert.equal(document.activeElement, trigger)
  void act
})
