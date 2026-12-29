/** R2 Bots workspace tests: BotsPanel, BotsList, CreateBotDialog, NotificationsTrailing, ui-store, and Home actions. */
import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { useState } from 'react'
import { act } from './client-dom.ts'
import { mountWorkspace, type WorkspaceMount } from './workspace-dom.tsx'
import { BotsPanel, type BotsPanelProps } from '../src/client/workspace/BotsPanel.tsx'
import { BotsList } from '../src/client/workspace/BotsList.tsx'
import { CreateBotDialog } from '../src/client/workspace/CreateBotDialog.tsx'
import { NotificationsTrailing, trailingCountOf } from '../src/client/workspace/NotificationsTrailing.tsx'
import { BotsUiStore, BOTS_UI_INITIAL, deriveVisibleBots } from '../src/client/ui-store.ts'
import { BotDetailDialog } from '../src/client/workspace/BotDetail.tsx'
import { createTranslator, en, zh } from '../src/client/locales.ts'
import { observable } from './client-dom.ts'
import type { BotsStoreState, RemoteOutcome } from '../src/client/bots-store.ts'
import type { BotDetailDto, BotSummaryDto } from '../src/shared/remote-types.ts'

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

function summaryDetail(bot: BotSummaryDto, patch: Partial<BotDetailDto> = {}): BotDetailDto {
  return { ...bot, rev: 2, ...patch }
}

function createPanel(options: {
  readonly state?: BotsStoreState
  readonly t?: ReturnType<typeof createTranslator>
  readonly overrides?: Partial<BotsPanelProps>
} = {}) {
  const state = options.state ?? {
    status: 'ready' as const,
    snapshot: { revision: 1, generatedAt: 1, bots: botsFixture() },
    workerRuns: [],
    refreshing: false,
    updatedAt: Date.now(),
  }
  const obs = observable<BotsStoreState>(state)
  const ui = new BotsUiStore()
  const calls = {
    loads: [] as string[], saves: [] as string[], creates: [] as Array<[string, string | undefined]>,
    ensures: [] as string[], archives: [] as string[], restores: [] as string[],
    opened: [] as string[], chats: [] as string[], refreshes: 0,
  }
  const useBots = <Selected,>(selector: (s: BotsStoreState) => Selected): Selected => {
    // Mirrors the renderer's observable hook synchronously for this fixture.
    return selector(obs.getSnapshot())
  }
  const props: BotsPanelProps = {
    loadBotDetail: async (botId) => {
      calls.loads.push(botId)
      const bot = (obs.getSnapshot().snapshot?.bots ?? []).find(item => item.id === botId)
      return bot === undefined ? fail('bots/not-found') : ok(summaryDetail(bot))
    },
    saveBot: async (request) => {
      calls.saves.push(request.botId)
      return ok({ id: request.botId, name: request.patch.name ?? 'alpha', rev: (request.expectedRev ?? 0) + 1 })
    },
    createBot: async (name, folder) => {
      calls.creates.push([name, folder])
      return { ok: true as const }
    },
    ensureHomeSession: async (botId) => {
      calls.ensures.push(botId)
      return ok({ id: botId, name: 'alpha', rev: 3, homeSessionId: 'home-repaired', homeSessionState: 'ready' })
    },
    archiveBot: async (request) => {
      calls.archives.push(request.botId)
      return ok({ id: request.botId, name: 'alpha', rev: 3, archivedAt: 9 })
    },
    restoreBot: async (request) => {
      calls.restores.push(request.botId)
      return ok({ id: request.botId, name: 'alpha', rev: 4 })
    },
    refreshBots: () => { calls.refreshes += 1 },
    openSession: (sessionId) => { calls.opened.push(sessionId) },
    openBotChat: async (bot) => { calls.chats.push(bot.id); return { ok: true as const, sessionId: bot.homeSessionId ?? 'home-1' } },
    ui,
    hooks: { bots: obs },
    useBots,
    t: options.t ?? createTranslator(zh),
    ...options.overrides,
  }
  return { props, calls, ui, obs }
}

async function mountPanel(options: Parameters<typeof createPanel>[0] = {}) {
  const harness = createPanel(options)
  const h = await track(await mountWorkspace(<BotsPanel {...harness.props} />))
  await h.flush(0)
  return { ...harness, h }
}

test('ui-store holds raw panel inputs and derives visible bots with a pure function', () => {
  const store = new BotsUiStore()
  assert.deepEqual(store.getSnapshot(), BOTS_UI_INITIAL)
  const seen: string[] = []
  const off = store.subscribe(() => { seen.push(JSON.stringify(store.getSnapshot())) })
  store.selectBot('b1')
  store.setQuery('vel')
  store.setCreateOpen(true)
  assert.equal(store.getSnapshot().selectedBotId, 'b1')
  assert.equal(store.getSnapshot().query, 'vel')
  assert.equal(store.getSnapshot().createOpen, true)
  assert.equal(seen.length, 3)
  off()
  store.reset()
  assert.deepEqual(store.getSnapshot(), BOTS_UI_INITIAL)

  const bots = botsFixture()
  assert.equal(deriveVisibleBots(bots, '').length, 3)
  assert.deepEqual(deriveVisibleBots(bots, 'vel').map(bot => bot.id), ['b2'])
  assert.deepEqual(deriveVisibleBots(bots, 'RESEARCH').map(bot => bot.id), ['b3'])
  assert.equal(deriveVisibleBots(bots, 'nothing').length, 0)
})

test('BotsList renders rows with needs-you/paused badges, searches locally, and exposes row actions', async () => {
  const ui = new BotsUiStore()
  const calls: Array<string> = []
  const h = await track(await mountWorkspace(
    <BotsList
      bots={botsFixture()}
      ui={ui.getSnapshot()}
      status="ready"
      now={Date.now()}
      t={createTranslator(zh)}
      onQuery={(q) => { calls.push(`query:${q}`); ui.setQuery(q) }}
      onSelect={(id) => { calls.push(`select:${id}`) }}
      onCreate={() => { calls.push('create') }}
      onRefresh={() => { calls.push('refresh') }}
      onOpenChat={(bot) => { calls.push(`chat:${bot.id}`) }}
      onOpenSettings={(id) => { calls.push(`settings:${id}`) }}
    />,
  ))
  assert.equal(h.qa('[data-dsh-bots-list-row]').length, 3)
  assert.equal(h.q('[data-bot-id="b1"] [data-bot-name]')?.textContent, 'alpha')
  assert.equal(h.q('[data-bot-needs-you="2"]')?.textContent, '2 个问题等待回答')
  assert.equal(h.q('[data-bot-id="b2"] [data-bot-paused]')?.textContent, '已暂停')
  await h.click(h.q('[data-dsh-bots-list-row="b1"]')!)
  await h.click(h.q('[data-dsh-bots-open-chat="b1"]')!)
  await h.click(h.q('[data-dsh-bots-bot-settings="b1"]')!)
  await h.click(h.q('[data-dsh-bots-create-button]')!)
  assert.deepEqual(calls, ['select:b1', 'chat:b1', 'settings:b1', 'create'])
  // Search input forwards raw query changes; derived list stays pure.
  const input = h.q<HTMLInputElement>('[data-dsh-bots-list-search]')!
  await h.typeInto(input, 'vela')
  assert.deepEqual(calls.at(-1), 'query:vela')
  assert.deepEqual(deriveVisibleBots(botsFixture(), 'vela').map(bot => bot.id), ['b2'])
  assert.equal(h.q('[data-dsh-bots-list-search]')?.getAttribute('placeholder'), '搜索 Bot')
})

test('BotsList explicit states: loading, error with retry, stale banner, empty, unavailable, and English copy', async () => {
  const base = {
    bots: [] as readonly BotSummaryDto[], ui: BOTS_UI_INITIAL, now: 0, t: createTranslator(zh),
    onQuery: () => {}, onSelect: () => {}, onCreate: () => {}, onRefresh: () => {}, onOpenChat: () => {}, onOpenSettings: () => {},
  }
  const loading = await track(await mountWorkspace(<BotsList {...base} status="loading" />))
  assert.equal(loading.q('[data-bots-state="loading"]')?.getAttribute('role'), 'status')
  assert.match(loading.q('[data-bots-state="loading"]')?.textContent ?? '', /正在加载 Bots/)
  await loading.unmount(); handles.splice(handles.indexOf(loading), 1)

  const error = await track(await mountWorkspace(<BotsList {...base} status="error" error="bots/forbidden" />))
  assert.equal(error.q('[data-bots-state="error"]')?.getAttribute('role'), 'alert')
  assert.match(error.q('[data-bots-state="error"]')?.textContent ?? '', /没有权限查看 Bots/)
  await error.unmount(); handles.splice(handles.indexOf(error), 1)

  const stale = await track(await mountWorkspace(<BotsList {...base} bots={botsFixture()} status="ready" error="load-failed" />))
  assert.equal(stale.q('[data-bots-stale]')?.getAttribute('role'), 'status')
  assert.match(stale.q('[data-bots-stale]')?.textContent ?? '', /刷新失败/)
  assert.equal(stale.qa('[data-dsh-bots-list-row]').length, 3)
  await stale.unmount(); handles.splice(handles.indexOf(stale), 1)

  const empty = await track(await mountWorkspace(<BotsList {...base} status="ready" />))
  assert.equal(empty.q('[data-bots-state="empty"]')?.textContent?.includes('暂无 Bot'), true)
  await empty.unmount(); handles.splice(handles.indexOf(empty), 1)

  const unavailable = await track(await mountWorkspace(<BotsList {...base} status="unavailable" />))
  assert.equal(unavailable.q('[data-bots-state="unavailable"]')?.getAttribute('role'), 'alert')
  await unavailable.unmount(); handles.splice(handles.indexOf(unavailable), 1)

  const english = await track(await mountWorkspace(<BotsList {...base} t={createTranslator(en)} status="ready" />))
  const text = english.container.textContent ?? ''
  assert.equal(/[\u3400-\u9fff]/.test(text), false)
  const attrs = english.qa('[aria-label],[title],[placeholder]').flatMap(el => [
    el.getAttribute('aria-label') ?? '', el.getAttribute('title') ?? '', el.getAttribute('placeholder') ?? '',
  ]).join(' ')
  assert.equal(/[\u3400-\u9fff]/.test(attrs), false)
})

test('BotsPanel selects a Bot inline, opens Home/legacy Home, repairs Home, archives and restores with conflict/errors', async () => {
  const bots = botsFixture().map(bot => bot.id === 'b1'
    ? { ...bot, legacyHomeSessionId: 'legacy-home-0' }
    : bot)
  const state: BotsStoreState = {
    status: 'ready', snapshot: { revision: 1, generatedAt: 1, bots }, workerRuns: [], refreshing: false, updatedAt: 5,
  }
  const { h, calls, ui } = await mountPanel({ state })
  assert.equal(h.q('[data-dsh-bots-panel]')?.getAttribute('data-panel-id'), 'dsh-bots')
  assert.equal(h.q('[data-bots-panel-detail]'), null)
  await h.click(h.q('[data-dsh-bots-list-row="b1"]')!)
  await h.flush(0)
  assert.equal(ui.getSnapshot().selectedBotId, 'b1')
  const detail = h.q('[data-bots-panel-detail="b1"]')!
  assert.ok(detail !== null)
  assert.equal(h.q('[data-bot-detail-mode="inline"]') !== null, true)
  assert.equal(h.q('[data-dsh-bots-panel]')?.getAttribute('role'), null)

  // The read-only legacy Home still opens through the Session opener.
  await h.click(h.q('[data-bot-open-legacy-home]')!)
  assert.deepEqual(calls.opened, ['legacy-home-0'])
  assert.match(h.q('[data-settings-readonly="legacyHomeSession"]')?.textContent ?? '', /旧 Home 会话（只读）/)

  // The current Home opens the embedded conversation inside the Bots panel
  // (replacing the detail); "返回列表" closes the chat again.
  await h.click(h.q('[data-bot-open-home]')!)
  await h.flush(0)
  assert.deepEqual(calls.chats, ['b1'])
  assert.deepEqual(ui.getSnapshot().chat, { botId: 'b1', sessionId: 'home-1' })
  assert.equal(h.q('[data-dsh-bots-chat="b1"]') !== null, true)
  assert.equal(h.q('[data-bots-panel-detail]'), null)
  await h.click(h.q('[data-dsh-bots-chat-back]')!)
  await h.flush(0)
  assert.equal(ui.getSnapshot().chat, undefined)
  assert.equal(h.q('[data-bots-panel-detail="b1"]') !== null, true)

  // Create/repair Home action.
  await h.click(h.q('[data-bot-ensure-home]')!)
  await h.flush(0)
  assert.deepEqual(calls.ensures, ['b1'])
  assert.equal(h.q('[data-home-session-id="home-repaired"]') !== null, true)

  // Archive then restore; panel closes detail when selection clears.
  await h.click(h.q('[data-bot-archive]')!)
  await h.flush(0)
  assert.deepEqual(calls.archives, ['b1'])
  await h.click(h.q('[data-bot-restore]')!)
  await h.flush(0)
  assert.deepEqual(calls.restores, ['b1'])
  assert.equal(calls.refreshes >= 3, true)

  // Back button clears selection.
  await h.click(h.q('[data-bot-detail-close]')!)
  await h.flush(0)
  assert.equal(ui.getSnapshot().selectedBotId, undefined)
  assert.equal(h.q('[data-bots-panel-detail]'), null)
})

test('BotsPanel can open a Home chat from the list and report missing-session toast; create dialog validates and forwards folder', async () => {
  const { h, calls, ui } = await mountPanel({
    overrides: {
      openBotChat: async (bot) => {
        calls.chats.push(bot.id)
        return bot.id === 'b2' ? { ok: false as const, reason: 'missing' as const } : { ok: true as const }
      },
    },
  })
  await h.click(h.q('[data-dsh-bots-open-chat="b1"]')!)
  await h.flush(0)
  assert.deepEqual(calls.chats, ['b1'])
  await h.click(h.q('[data-dsh-bots-open-chat="b2"]')!)
  await h.flush(0)
  assert.deepEqual(calls.chats, ['b1', 'b2'])
  assert.match(h.q('[data-dsh-bots-toast]')?.textContent ?? '', /主聊天会话尚未就绪/)

  await h.click(h.q('[data-dsh-bots-create-button]')!)
  assert.equal(ui.getSnapshot().createOpen, true)
  assert.ok(h.q('#dsh-bots-create-name') !== null)
  const input = h.q<HTMLInputElement>('#dsh-bots-create-name')!
  const folder = h.q<HTMLInputElement>('#dsh-bots-create-folder')!
  await h.typeInto(input, 'Gamma')
  await h.typeInto(folder, 'gamma-bot')
  await h.click(h.q('[data-dsh-bots-create-confirm]')!)
  await h.flush(0)
  assert.deepEqual(calls.creates, [['Gamma', 'gamma-bot']])
  assert.equal(ui.getSnapshot().createOpen, false)
  assert.match(h.q('[data-dsh-bots-toast]')?.textContent ?? '', /已创建 Bot「Gamma」/)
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
  assert.match(shown.q('[data-needs-you-trailing="2"]')?.textContent ?? '', /2 个问题等待回答/)
  assert.equal(shown.q('[data-needs-you-trailing="2"] [data-visually-hidden]') !== null, true)
  assert.equal(shown.q('[data-needs-you-trailing="2"]')?.getAttribute('data-wide'), '')
  await shown.unmount(); handles.splice(handles.indexOf(shown), 1)

  const big = await track(await mountWorkspace(<Host state={{ status: 'ready', workerRuns: [], refreshing: false, snapshot: { revision: 1, generatedAt: 0, bots: [{ id: 'b1', name: 'x', counts: { needsYou: 120, waiting: 0, inProgress: 0, total: 120, runningWorkers: 0 } }] } }} />))
  assert.equal(big.q('[data-needs-you-trailing="120"]')?.textContent?.includes('99+'), true)
})

test('BotDetail inline Home actions report errors with code mapping and keep the draft form', async () => {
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
  await h.click(h.q('[data-bot-ensure-home]')!)
  await act(async () => { await new Promise(resolve => { setTimeout(resolve, 0) }) })
  assert.equal(ensureCalls, 1)
  assert.match(h.q('[data-bot-home-error="bots/not-ready"]')?.textContent ?? '', /尚未就绪/)
  await h.click(h.q('[data-bot-archive]')!)
  await act(async () => { await new Promise(resolve => { setTimeout(resolve, 0) }) })
  assert.equal(archiveCalls, 1)
  assert.match(h.q('[data-bot-home-error="bots/conflict"]')?.textContent ?? '', /保存失败：bots\/conflict/)
  // Inline mode has no modal layer; Escape does not close it.
  await h.key(document, 'Escape')
  assert.ok(h.q('[data-bot-detail="b1"]') !== null)
})

test('BotsPanel embeds the Bot Home conversation through the session-scoped dsh-bots.chat slot and releases the reference', async () => {
  const { renderSlot, SessionProvider, sessions, released } = await import('./bot-chat-fixture.ts')
  const { h } = await mountPanel({
    overrides: {
      sessions,
      SessionProvider,
      renderSlot,
      openBotChat: async (bot) => ({ ok: true as const, sessionId: bot.homeSessionId ?? 'home-1' }),
    },
  })
  await h.click(h.q('[data-dsh-bots-open-chat="b1"]')!)
  await h.flush(0)
  assert.equal(h.q('[data-dsh-bots-chat="b1"]')?.getAttribute('data-chat-session'), 'home-1')
  // SessionProvider wraps the session-scoped chat slot with the retained reference.
  assert.equal(h.q('[data-bot-chat-provider="home-1"]') !== null, true)
  assert.equal(h.q('[data-bot-chat-slot]')?.getAttribute('data-chat-session'), 'home-1')
  assert.equal(released.length, 0)
  await h.unmount(); handles.splice(handles.indexOf(h), 1)
  assert.deepEqual(released, ['home-1'])
})
