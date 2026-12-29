/** Item 164 ② Bots target-shape UI tests: panel views, needs-you, running, drawer, embedded chat. */
import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { observable, act } from './client-dom.ts'
import { mountWorkspace, type WorkspaceMount } from './workspace-dom.tsx'
import { BotsPanel, type BotsPanelProps } from '../src/client/workspace/BotsPanel.tsx'
import { NeedsYouPanel, toggleChoice } from '../src/client/workspace/NeedsYouPanel.tsx'
import { RunningPanel, deriveRunningRows } from '../src/client/workspace/RunningPanel.tsx'
import { BotChatSlotPanel, FixedChatConversationView, embeddedConversationPhase } from '../src/client/workspace/BotHomeChat.tsx'
import { BotChatView } from '../src/client/workspace/BotChatView.tsx'
import { SessionProvider as FixtureSessionProvider, released as fixtureReleased, renderSlot as fixtureRenderSlot, sessions as fixtureSessions } from './bot-chat-fixture.ts'
import { BotDetailDialog } from '../src/client/workspace/BotDetail.tsx'
import { BotsUiStore } from '../src/client/ui-store.ts'
import { clearArchivedBots } from '../src/client/archive-state.ts'
import { createTranslator, en, zh } from '../src/client/locales.ts'
import type { BotsStoreState, RemoteOutcome } from '../src/client/bots-store.ts'
import type { BotChatSlotProps, SessionProviderLike } from '../src/client/bot-chat-types.ts'
import type {
  AnswerAskRequestDto, AnswerAskResultDto, BotDetailDto, BotSummaryDto, IssueSecondaryStateDto, WorkerRunDto,
} from '../src/shared/remote-types.ts'

const handles: WorkspaceMount[] = []
async function track(mount: WorkspaceMount): Promise<WorkspaceMount> {
  handles.push(mount)
  return mount
}
afterEach(async () => {
  for (const mount of handles.splice(0).reverse()) await mount.unmount()
  clearArchivedBots()
  window.localStorage.clear()
  window.sessionStorage.clear()
})

const ok = <T,>(value: T): RemoteOutcome<T> => ({ ok: true, value })
const fail = <T,>(code: string): RemoteOutcome<T> => ({ ok: false, error: { code } })

function bots(): readonly BotSummaryDto[] {
  return [
    { id: 'vela', name: 'vela', homeSessionId: 'home-vela', homeSessionState: 'ready', counts: { needsYou: 1, waiting: 0, inProgress: 1, total: 2, runningWorkers: 1 } },
    { id: 'linmo', name: 'linmo', homeSessionId: 'home-linmo', homeSessionState: 'ready' },
    { id: 'qa-bot', name: '验收 Bot', paused: true },
  ]
}

function states(now = Date.now()): readonly IssueSecondaryStateDto[] {
  return [
    {
      issueId: 'ISS-201', issueTitle: '整理发版清单', botId: 'vela', botName: 'vela', state: 'needs_you', since: now - 7_200_000,
      ask: {
        askId: 'a-1', question: '发版日期定在周四还是周五？',
        options: [{ key: 'thu', label: '周四' }, { key: 'fri', label: '周五' }],
        recommendedKey: 'thu', multi: false, askFreeText: true, askedAt: now - 7_200_000, askedBy: 'vela',
      },
    },
    {
      issueId: 'ISS-202', issueTitle: '修复登录超时', botId: 'vela', botName: 'vela', state: 'working', since: now - 600_000,
      worker: { workerRunId: 'wr-1', status: 'running', startedAt: now - 600_000, prUrl: 'https://github.com/Ding1977/Matter-V3/pull/999' },
    },
    {
      issueId: 'ISS-203', issueTitle: '等 CI', botId: 'linmo', botName: 'linmo', state: 'waiting', since: now - 3_600_000,
      worker: { workerRunId: 'wr-2', status: 'waiting', startedAt: now - 3_600_000 },
    },
    { issueId: 'ISS-204', issueTitle: '评审中', botId: 'linmo', botName: 'linmo', state: 'reviewing', since: now - 7_200_000 },
  ]
}

function readyState(patch: Partial<BotsStoreState> = {}): BotsStoreState {
  return {
    status: 'ready',
    snapshot: { revision: 1, generatedAt: 1, bots: bots() },
    workerRuns: [],
    refreshing: false,
    updatedAt: Date.now(),
    issueStates: states(),
    issueStatesStatus: 'ready',
    ...patch,
  }
}

function makePanel(state: BotsStoreState = readyState(), overrides: Partial<BotsPanelProps> = {}) {
  const obs = observable<BotsStoreState>(state)
  const ui = new BotsUiStore()
  const calls = {
    chats: [] as string[], ensures: [] as string[], answers: [] as AnswerAskRequestDto[],
    issues: [] as string[], toasts: [] as string[], refreshes: 0, issueRefreshes: 0, opened: [] as string[],
  }
  const useBots = <Selected,>(selector: (s: BotsStoreState) => Selected): Selected => selector(obs.getSnapshot())
  const props: BotsPanelProps = {
    loadBotDetail: async (botId) => ok({ id: botId, name: 'vela', rev: 1, homeSessionId: 'home-vela' } as BotDetailDto),
    saveBot: async (request) => ok({ id: request.botId, name: 'vela', rev: 2 } as BotDetailDto),
    createBot: async () => ({ ok: true as const }),
    ensureHomeSession: async (botId) => {
      calls.ensures.push(botId)
      return ok({ id: botId, name: 'vela', rev: 2, homeSessionId: 'home-new', homeSessionState: 'ready' })
    },
    archiveBot: async (request) => ok({ id: request.botId, name: 'vela', rev: 2, archivedAt: 1 } as BotDetailDto),
    restoreBot: async (request) => ok({ id: request.botId, name: 'vela', rev: 3 } as BotDetailDto),
    refreshBots: () => { calls.refreshes += 1 },
    refreshIssueStates: () => { calls.issueRefreshes += 1 },
    answerAsk: async (request) => {
      calls.answers.push(request)
      return ok({ ok: true, answeredAt: 1 })
    },
    openSession: (sessionId) => { calls.opened.push(sessionId) },
    openBotChat: async (bot) => {
      calls.chats.push(bot.id)
      return { ok: true as const, sessionId: bot.homeSessionId ?? 'home-repaired' }
    },
    openIssue: (issueId) => { calls.issues.push(issueId) },
    ui,
    hooks: { bots: obs },
    useBots,
    t: createTranslator(zh),
    ...overrides,
  }
  return { props, calls, ui, obs }
}

/** Test SessionProvider / renderSlot stand-ins for the embedded chat. */
function chatProviders() {
  const retained: string[] = []
  const released: string[] = []
  const sessions = {
    retain: (sessionId: string) => {
      retained.push(sessionId)
      return { sessionId, release: () => { released.push(sessionId) } }
    },
  }
  return { sessions, SessionProvider: FixtureSessionProvider as unknown as SessionProviderLike, renderSlot: fixtureRenderSlot, retained, released }
}

test('BotsPanel default view is the chat: header with avatar/name/status/⋯ and embedded conversation (no setup form)', async () => {
  const providers = chatProviders()
  const { props, calls } = makePanel(readyState(), providers)
  const h = await track(await mountWorkspace(<BotsPanel {...props} />))
  await h.flush(0)
  assert.equal(h.q('[data-dsh-bots-panel]')?.getAttribute('data-bots-view'), 'chat')
  // Header: bot name, paused/running/needs-you badges, ⋯ button.
  assert.equal(h.q('[data-bots-chat-bot-name="vela"]')?.textContent, 'vela')
  assert.match(h.q('[data-bots-chat-status="running"]')?.textContent ?? '', /在跑 1/)
  assert.match(h.q('[data-bots-chat-status="needsYou"]')?.textContent ?? '', /待你拍板 1/)
  assert.ok(h.q('[data-bots-chat-menu]') !== null)
  // Embedded conversation is mounted and ready inside the panel (per the injected slots).
  assert.equal(h.q('[data-dsh-bots-chat="vela"]')?.getAttribute('data-chat-state'), 'ready')
  assert.equal(h.q('[data-dsh-bots-chat="vela"]')?.getAttribute('data-chat-session'), 'home-vela')
  // No setup form in the main column.
  assert.equal(h.q('[data-bot-detail]'), null)
  assert.equal(h.q('[data-bot-state="ready"]'), null)
  // No "选择一个工作区开始" placeholder anywhere.
  assert.equal(/选择一个工作区开始/.test(h.container.textContent ?? ''), false)
  void calls
})

test('BotsPanel shows the 「还没有 Bot」 empty state with a primary create button when there are no Bots', async () => {
  const { props } = makePanel(readyState({ snapshot: { revision: 1, generatedAt: 1, bots: [] }, issueStates: [] }))
  const h = await track(await mountWorkspace(<BotsPanel {...props} />))
  assert.ok(h.q('[data-bots-empty]') !== null)
  assert.equal(h.q('[data-bots-empty]')?.textContent?.includes('还没有 Bot'), true)
  const create = h.q<HTMLButtonElement>('[data-bots-empty-create]')!
  assert.ok(create !== null)
  await h.click(create)
  assert.ok(h.q('#dsh-bots-create-name') !== null)
  assert.equal(h.q('[data-bots-chat-pane]'), null)
})

test('BotsPanel shows the create-chat empty state when the Bot has no Home session, and starts it on demand', async () => {
  const providers = chatProviders()
  const noHome = bots().map(bot => bot.id === 'vela' ? { ...bot, homeSessionId: undefined } : bot)
  const { props, calls } = makePanel(readyState({ snapshot: { revision: 1, generatedAt: 1, bots: noHome } }), providers)
  const h = await track(await mountWorkspace(<BotsPanel {...props} />))
  await h.flush(0)
  assert.ok(h.q('[data-bots-chat-nosession]') !== null)
  assert.equal(h.q('[data-bots-chat-nosession]')?.textContent?.includes('这个 Bot 还没有会话'), true)
  await h.click(h.q('[data-bots-chat-start]')!)
  await h.flush(0)
  assert.deepEqual(calls.ensures, ['vela'])
  // After ensure, the embedded chat opens with the new session id.
  assert.equal(h.q('[data-dsh-bots-chat="vela"]')?.getAttribute('data-chat-session'), 'home-new')
  assert.deepEqual(providers.retained, ['home-new'])
})

test('BotsPanel keeps the chat mounted while a panel is shown and returns on Back / Escape', async () => {
  const providers = chatProviders()
  const { props, ui } = makePanel(readyState(), providers)
  const h = await track(await mountWorkspace(<BotsPanel {...props} />))
  await h.flush(0)
  const chatBefore = h.q('[data-dsh-bots-chat="vela"]')
  assert.ok(chatBefore !== null)
  // Open the needs-you panel through the store (the rail summary calls this).
  await act(async () => { ui.setView('needsYou') })
  await h.flush(0)
  assert.ok(h.q('[data-bots-needs-you-panel]') !== null)
  // Chat stays mounted (hidden via CSS), so drafts/scroll survive.
  assert.equal(h.q('[data-dsh-bots-chat="vela"]'), chatBefore)
  assert.equal(h.q('[data-bots-chat-pane]')?.getAttribute('aria-hidden'), 'true')
  assert.equal(h.q('[data-bots-chat-pane]')?.className.includes('chatViewHidden'), true)
  await h.click(h.q('[data-bots-back]')!)
  await h.flush(0)
  assert.equal(ui.getSnapshot().view, 'chat')
  assert.equal(h.q('[data-bots-chat-pane]')?.getAttribute('aria-hidden'), 'false')
  assert.equal(h.q('[data-dsh-bots-chat="vela"]'), chatBefore)
  // Escape on a panel returns to chat too.
  await act(async () => { ui.setView('running') })
  await h.flush(0)
  assert.ok(h.q('[data-bots-running-panel]') !== null)
  await h.key(document, 'Escape')
  await h.flush(0)
  assert.equal(ui.getSnapshot().view, 'chat')
})

test('embedded chat slot renders conversation.content embedded with hero=false and the fixed chat view (item 161)', async () => {
  const calls: Array<{ name: string; input: Record<string, unknown>; slots: Record<string, unknown> | undefined }> = []
  const props: BotChatSlotProps = {
    sessionId: 'home-1',
    useSession: ((selector: (value: unknown) => unknown) => selector({ blank: true, openState: 'open' })) as BotChatSlotProps['useSession'],
    useConversation: ((selector: (value: unknown) => unknown) => selector({ activeTargets: new Set() })) as BotChatSlotProps['useConversation'],
    useSessions: ((selector: (value: unknown) => unknown) => selector({ byId: { 'home-1': { blank: true } } })) as BotChatSlotProps['useSessions'],
    renderFactorySlot: (name, input, options) => {
      calls.push({ name, input, slots: options?.slots })
      return <div data-embedded-content="">embedded</div>
    },
    openWorkspace: async () => {},
  }
  const h = await track(await mountWorkspace(<BotChatSlotPanel {...props} />))
  assert.equal(h.q('[data-embedded-content]')?.textContent, 'embedded')
  assert.equal(calls[0]?.name, 'conversation.content')
  assert.deepEqual(calls[0]?.input, { variant: 'embedded', phase: 'active', hero: false, onWorkspaceSelected: props.openWorkspace })
  assert.equal(calls[0]?.slots?.views, FixedChatConversationView)
  assert.deepEqual(embeddedConversationPhase({ blank: true, openState: 'loading' }, false), { phase: 'settling', hero: false })
  const view = await track(await mountWorkspace(<FixedChatConversationView renderSlot={(key, owner) => {
    assert.equal(key, 'conversation.session')
    assert.deepEqual(owner, { view: 'chat' })
    return <span data-fixed-chat="">chat</span>
  }} />))
  assert.equal(view.q('[data-fixed-chat]')?.textContent, 'chat')
})

test('BotChatView (item 161) retains the Home session reference and releases it on switch/unmount; header can be host-owned', async () => {
  fixtureReleased.length = 0
  const t = createTranslator(zh)
  const h = await track(await mountWorkspace(
    <BotChatView botId="vela" botName="vela" sessionId="home-vela" sessions={fixtureSessions}
      SessionProvider={FixtureSessionProvider} renderSlot={fixtureRenderSlot} onClose={() => {}} t={t} />,
  ))
  assert.equal(h.q('[data-dsh-bots-chat="vela"]')?.getAttribute('data-chat-session'), 'home-vela')
  assert.equal(h.q('[data-bot-chat-provider="home-vela"]') !== null, true)
  assert.equal(h.q('[data-dsh-bots-chat-back]') !== null, true)
  await h.rerender(
    <BotChatView botId="linmo" botName="linmo" sessionId="home-linmo" sessions={fixtureSessions}
      SessionProvider={FixtureSessionProvider} renderSlot={fixtureRenderSlot} onClose={() => {}} t={t} />,
  )
  assert.deepEqual(fixtureReleased, ['home-vela'])
  assert.equal(h.q('[data-dsh-bots-chat="linmo"]')?.getAttribute('data-chat-session'), 'home-linmo')
  await h.unmount(); handles.splice(handles.indexOf(h), 1)
  assert.deepEqual(fixtureReleased, ['home-vela', 'home-linmo'])
  // Host-owned header hides the component's own header (BotsPanel renders the 44px one).
  const host = await track(await mountWorkspace(
    <BotChatView botId="vela" sessionId="home-vela" sessions={fixtureSessions}
      SessionProvider={FixtureSessionProvider} renderSlot={fixtureRenderSlot} onClose={() => {}} t={t} header={null} />,
  ))
  assert.equal(host.q('[data-dsh-bots-chat-back]'), null)
})

test('settings drawer opens from the ⋯ menu, traps focus, closes on Escape and restores focus to ⋯', async () => {
  const providers = chatProviders()
  const { props, ui } = makePanel(readyState(), providers)
  const h = await track(await mountWorkspace(<BotsPanel {...props} />))
  await h.flush(0)
  const menuButton = h.q<HTMLButtonElement>('[data-bots-chat-menu]')!
  menuButton.focus()
  await h.click(menuButton)
  await h.click(h.q('[data-bots-menu-item="settings"]')!)
  await h.flush(0)
  assert.equal(ui.getSnapshot().settingsBotId, 'vela')
  const drawer = document.querySelector('[role="dialog"][aria-modal="true"][data-bot-detail-mode="drawer"]')
  assert.ok(drawer !== null)
  assert.equal(document.querySelector('[data-bots-drawer-mask]') !== null, true)
  // Focus moves inside the drawer (name input after load).
  await h.flush(0)
  assert.equal(drawer?.contains(document.activeElement), true)
  assert.equal(document.activeElement, document.querySelector('[data-bot-name-input]'))
  // Tab trap stays inside the drawer.
  const focusables = [...drawer!.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), a[href], [tabindex="0"]')]
  assert.ok(focusables.length > 0)
  focusables.at(-1)!.focus()
  await h.key(document, 'Tab')
  assert.equal(document.activeElement, focusables[0])
  // Escape closes and returns focus to the ⋯ button.
  await h.key(document, 'Escape')
  await h.flush(0)
  assert.equal(ui.getSnapshot().settingsBotId, undefined)
  assert.equal(document.querySelector('[data-bot-detail]'), null)
  assert.equal(document.activeElement, menuButton)
  // Mask click also closes.
  await h.click(menuButton)
  await h.click(h.q('[data-bots-menu-item="settings"]')!)
  await h.flush(0)
  await h.click(document.querySelector('[data-bots-drawer-mask]')!)
  await h.flush(0)
  assert.equal(ui.getSnapshot().settingsBotId, undefined)
})

test('BotDetail drawer opens on the Orca-style settings root with grouped rows and drill-in pages', async () => {
  let closed = 0
  const detail: BotDetailDto = {
    id: 'b1', name: 'alpha', rev: 3, homeSessionId: 'home-1', homeSessionState: 'ready',
    agentPreset: 'matter-bot', model: 'deepseek/chat', launch: { model: 'deepseek/chat', options: { reasoningEffort: 'high' } },
    permissionMode: 'read-only', soulPreview: '你是助理。', memoryTopicCount: 2,
    skills: [{ name: 'git-workflow', source: 'builtin' }], whoCanAsk: [{ kind: 'member', name: 'Alice' }],
    hostId: 'local', homeDir: '/tmp/bots/alpha',
  }
  const h = await track(await mountWorkspace(
    <BotDetailDialog
      botId="b1"
      t={createTranslator(zh)}
      loadBotDetail={async () => ok(detail)}
      saveBot={async () => ok(detail)}
      onClose={() => { closed += 1 }}
      onArchive={async () => ok({ ...detail, rev: 4, archivedAt: 1 })}
      onRestore={async () => ok(detail)}
    />,
  ))
  await h.flush(0)
  assert.equal(h.q('[data-settings-screen]')?.getAttribute('data-settings-screen'), 'root')
  assert.deepEqual(
    h.qa('[data-settings-group]').map(el => el.getAttribute('data-settings-group')),
    ['智能体', '项目', '计划', '灵魂与记忆', '访问权限', '分享', '通知', '危险区'],
  )
  assert.ok(h.q('[data-bot-name-input]') !== null)
  assert.ok(h.q('[data-settings-page="agent"]') !== null)
  assert.ok(h.q('[data-bot-archive]') !== null)
  assert.equal(h.q('[data-bot-save]'), null)
  // Drill in to the agent page; the model input lives there and no whole-form Save remains.
  await h.click(h.q('[data-settings-page="agent"]')!)
  assert.equal(h.q('[data-settings-screen]')?.getAttribute('data-settings-screen'), 'agent')
  assert.ok(h.q('[data-bot-model-input]') !== null)
  assert.equal(h.q('[data-bot-save]'), null)
  await h.click(h.q('[data-settings-back]')!)
  // Close button closes from root.
  await h.click(h.q('[data-bot-detail-close]')!)
  assert.equal(closed, 1)
})

test('NeedsYouPanel: question, options with 推荐 mark, free text, submit answer removes the row and toasts', async () => {
  const now = Date.now()
  const { props, calls, ui } = makePanel(readyState({ issueStates: states(now) }))
  // Start on the needs-you panel after a first answer succeeds: answerAsk mock flips ok.
  const h = await track(await mountWorkspace(<BotsPanel {...props} />))
  await h.flush(0)
  await act(async () => { ui.setView('needsYou') })
  await h.flush(0)
  assert.ok(h.q('[data-bots-needs-you-panel]') !== null)
  assert.equal(h.q('[data-bots-panel-title]')?.textContent, '等我拍板')
  const row = h.q('[data-needs-you-row="ISS-201"]')!
  assert.equal(row.querySelector('[data-needs-you-question]')?.textContent, '发版日期定在周四还是周五？')
  assert.equal(row.querySelector('[data-needs-you-chip]')?.textContent, '需要你拍板')
  assert.equal(row.querySelector('[data-needs-you-waited="0"]')?.textContent, '已等 2小时')
  const options = [...row.querySelectorAll<HTMLButtonElement>('[data-ask-option]')]
  assert.deepEqual(options.map(el => el.getAttribute('data-ask-option')), ['thu', 'fri'])
  assert.equal(options[0]?.getAttribute('aria-pressed'), 'false')
  assert.ok(options[0]?.querySelector('[data-ask-recommended="true"]') !== null)
  assert.equal(options[0]?.querySelector('[data-ask-recommended]')?.textContent, '推荐')
  assert.equal(options[1]?.querySelector('[data-ask-recommended]'), null)
  assert.ok(row.querySelector('[data-ask-freetext]') !== null)
  assert.equal(row.querySelector('[data-ask-submit]')?.hasAttribute('disabled'), true)
  // Pick 周四: aria-pressed flips (single select replaces), submit becomes enabled.
  await h.click(options[0]!)
  assert.equal(options[0]?.getAttribute('aria-pressed'), 'true')
  await h.click(options[1]!)
  assert.equal(options[1]?.getAttribute('aria-pressed'), 'true')
  assert.equal(options[0]?.getAttribute('aria-pressed'), 'false')
  await h.click(options[0]!)
  const submit = row.querySelector<HTMLButtonElement>('[data-ask-submit]')!
  assert.equal(submit.disabled, false)
  await h.click(submit)
  await h.flush(0)
  assert.equal(calls.answers.length, 1)
  assert.deepEqual(calls.answers[0]?.choices, ['thu'])
  assert.equal(calls.answers[0]?.askId, 'a-1')
  assert.equal(calls.answers[0]?.issueId, 'ISS-201')
  assert.match(calls.answers[0]?.requestId ?? '', /^ask_a-1_/)
  // Row is optimistically removed and a toast is shown.
  assert.equal(h.q('[data-needs-you-row="ISS-201"]'), null)
  assert.equal(h.q('[data-dsh-bots-toast]')?.textContent, '已提交回答')
  assert.equal(/data-needs-you-row="ISS-201"/.test(h.container.innerHTML), false)
})

test('NeedsYouPanel multi-select toggles, free text works, and free text hides when askFreeText=false', async () => {
  assert.deepEqual(toggleChoice([], 'a', true), ['a'])
  assert.deepEqual(toggleChoice(['a'], 'b', true), ['a', 'b'])
  assert.deepEqual(toggleChoice(['a', 'b'], 'a', true), ['b'])
  assert.deepEqual(toggleChoice(['a'], 'b', false), ['b'])
  assert.deepEqual(toggleChoice(['a'], 'a', false), [])

  const now = Date.now()
  const multiAsk: IssueSecondaryStateDto = {
    issueId: 'ISS-301', issueTitle: '多选', botId: 'vela', botName: 'vela', state: 'needs_you', since: now - 1000,
    ask: {
      askId: 'a-2', question: '选哪些？', options: [{ key: 'x', label: '甲' }, { key: 'y', label: '乙' }],
      recommendedKey: 'x', multi: true, askFreeText: true, askedAt: now - 1000,
    },
  }
  const noFree: IssueSecondaryStateDto = {
    issueId: 'ISS-302', issueTitle: '不许自由文本', botId: 'linmo', botName: 'linmo', state: 'needs_you', since: now - 2000,
    ask: { askId: 'a-3', question: '只选项？', options: [{ key: 'x', label: '甲' }], askFreeText: false, askedAt: now - 2000 },
  }
  const answers: AnswerAskRequestDto[] = []
  const h = await track(await mountWorkspace(
    <NeedsYouPanel
      items={[multiAsk, noFree]}
      now={now}
      t={createTranslator(zh)}
      onAnswer={async (request) => { answers.push(request); return ok({ ok: true, answeredAt: now }) }}
      onBack={() => {}}
      onOpenIssue={() => {}}
      onToast={() => {}}
    />,
  ))
  await h.click(h.q('[data-needs-you-row="ISS-301"] [data-ask-option="x"]')!)
  await h.click(h.q('[data-needs-you-row="ISS-301"] [data-ask-option="y"]')!)
  assert.equal(h.q('[data-needs-you-row="ISS-301"] [data-ask-option="x"]')?.getAttribute('aria-pressed'), 'true')
  assert.equal(h.q('[data-needs-you-row="ISS-301"] [data-ask-option="y"]')?.getAttribute('aria-pressed'), 'true')
  await h.click(h.q('[data-needs-you-row="ISS-301"] [data-ask-submit]')!)
  await h.flush(0)
  assert.deepEqual(answers[0]?.choices, ['x', 'y'])
  // After the multi-select submit that row is gone; the no-free-text row never shows a text field.
  assert.equal(h.q('[data-needs-you-row="ISS-301"]'), null)
  assert.equal(h.q('[data-needs-you-row="ISS-302"] [data-ask-freetext]'), null)
  assert.ok(h.q('[data-needs-you-row="ISS-302"] [data-ask-option="x"]') !== null)
  // Free text visible where askFreeText !== false, and a free-text-only answer works.
  const answers2: AnswerAskRequestDto[] = []
  const h2 = await track(await mountWorkspace(
    <NeedsYouPanel
      items={[multiAsk]}
      now={now}
      t={createTranslator(zh)}
      onAnswer={async (request) => { answers2.push(request); return ok({ ok: true, answeredAt: now }) }}
      onBack={() => {}}
      onOpenIssue={() => {}}
      onToast={() => {}}
    />,
  ))
  assert.ok(h2.q('[data-ask-freetext]') !== null)
  await h2.typeInto(h2.q<HTMLInputElement>('[data-ask-freetext]')!, '周五吧')
  await h2.click(h2.q('[data-ask-submit]')!)
  await h2.flush(0)
  assert.equal(answers2[0]?.text, '周五吧')
  assert.equal(answers2[0]?.choices, undefined)
})

test('NeedsYouPanel failure keeps the row and shows a retry notice; already-answered removes with its own toast', async () => {
  const now = Date.now()
  const items = states(now).filter(item => item.issueId === 'ISS-201')
  let mode: 'fail' | 'already' | 'ok' = 'fail'
  const toasts: Array<[string, string | undefined]> = []
  const h = await track(await mountWorkspace(
    <NeedsYouPanel
      items={items}
      now={now}
      t={createTranslator(zh)}
      onAnswer={async () => {
        if (mode === 'fail') return fail<AnswerAskResultDto>('bots/not-ready')
        if (mode === 'already') return ok<AnswerAskResultDto>({ ok: false, code: 'ask-already-answered' })
        return ok<AnswerAskResultDto>({ ok: true, answeredAt: now })
      }}
      onBack={() => {}}
      onOpenIssue={() => {}}
      onToast={(text, tone) => { toasts.push([text, tone]) }}
    />,
  ))
  await h.click(h.q('[data-ask-option="thu"]')!)
  await h.click(h.q('[data-ask-submit]')!)
  await h.flush(0)
  // Failure: row stays, error text + error toast.
  assert.ok(h.q('[data-needs-you-row="ISS-201"]') !== null)
  assert.equal(h.q('[data-ask-submit]')?.hasAttribute('disabled'), false)
  assert.match(h.q('[data-ask-submit]')?.textContent ?? '', /提交回答/)
  assert.ok(toasts.some(([text, tone]) => text === '回答没提交上，请重试' && tone === 'error'))
  // Retry after failure: already-answered removes the row with the dedicated toast.
  mode = 'already'
  await h.click(h.q('[data-ask-submit]')!)
  await h.flush(0)
  assert.equal(h.q('[data-needs-you-row="ISS-201"]'), null)
  assert.ok(toasts.some(([text, tone]) => text === '这条已经回答过了' && tone === 'warning'))
})

test('NeedsYouPanel issue-only row jumps to the issue; empty state shows the return-to-chat action; deep link works', async () => {
  const now = Date.now()
  const opened: string[] = []
  const only: IssueSecondaryStateDto = {
    issueId: 'ISS-401', issueTitle: '只有状态', botId: 'vela', botName: 'vela', state: 'needs_you', since: now - 1000,
  }
  const h = await track(await mountWorkspace(
    <NeedsYouPanel items={[only]} now={now} t={createTranslator(zh)} onAnswer={async () => ok({ ok: true, answeredAt: now })}
      onBack={() => {}} onOpenIssue={(id) => { opened.push(id) }} onToast={() => {}} />,
  ))
  assert.ok(h.q('[data-needs-you-row="ISS-401"]')?.getAttribute('data-needs-you-issue-only') !== null || h.q('[data-needs-you-issue-only]') !== null)
  assert.equal(h.q('[data-ask-option]'), null)
  assert.equal(h.q('[data-needs-you-row="ISS-401"]')?.textContent?.includes('等你在工单里回复'), true)
  await h.click(h.q('[data-needs-you-row="ISS-401"] [data-needs-you-issue="ISS-401"]')!)
  assert.deepEqual(opened, ['ISS-401'])

  // Empty state.
  let back = 0
  const empty = await track(await mountWorkspace(
    <NeedsYouPanel items={[]} now={now} t={createTranslator(zh)} onAnswer={async () => ok({ ok: true, answeredAt: now })}
      onBack={() => { back += 1 }} onOpenIssue={() => {}} onToast={() => {}} />,
  ))
  assert.equal(empty.q('[data-needs-you-empty]')?.textContent?.includes('没有等你拍板的事'), true)
  await empty.click(empty.q('[data-needs-you-empty] button')!)
  assert.equal(back, 1)
})

test('NeedsYouPanel waited reminder: 3+ days shows the aged state without downgrading', async () => {
  const now = Date.now()
  const aged: IssueSecondaryStateDto = {
    issueId: 'ISS-501', issueTitle: '等很久', botId: 'vela', botName: 'vela', state: 'needs_you', since: now - 3 * 86_400_000,
    ask: { askId: 'a-5', question: '还做吗？', options: [{ key: 'yes', label: '做' }], askedAt: now - 3 * 86_400_000 },
  }
  const h = await track(await mountWorkspace(
    <NeedsYouPanel items={[aged]} now={now} t={createTranslator(zh)} onAnswer={async () => ok({ ok: true, answeredAt: now })}
      onBack={() => {}} onOpenIssue={() => {}} onToast={() => {}} />,
  ))
  assert.equal(h.q('[data-needs-you-waited="3"]')?.textContent, '已等 3天')
  assert.equal(h.q('[data-needs-you-reminder="true"]') !== null, true)
  assert.ok(h.q('[data-needs-you-row="ISS-501"]') !== null)
})

test('BotsPanel needs-you panel shows the aged reminder (data-needs-you-reminder=true) for a 3-day-old ask', async () => {
  const now = Date.now()
  const aged: IssueSecondaryStateDto = {
    issueId: 'ISS-601', issueTitle: '等很久', botId: 'vela', botName: 'vela', state: 'needs_you', since: now - 3 * 86_400_000,
    ask: { askId: 'a-6', question: '还做吗？', options: [{ key: 'yes', label: '做' }], askedAt: now - 3 * 86_400_000 },
  }
  const { props, ui } = makePanel(readyState({ issueStates: [aged] }))
  const h = await track(await mountWorkspace(<BotsPanel {...props} />))
  await h.flush(0)
  await act(async () => { ui.setView('needsYou') })
  await h.flush(0)
  assert.equal(h.q('[data-needs-you-waited="3"]')?.textContent, '已等 3天')
  assert.equal(h.q('[data-needs-you-reminder="true"]') !== null, true)
  assert.equal(h.q('[data-needs-you-row="ISS-601"]') !== null, true)
})

test('RunningPanel lists working/waiting/reviewing rows with localized status, PR link, and issue jump', async () => {
  const now = Date.now()
  const { props, calls, ui } = makePanel(readyState({ issueStates: states(now) }))
  const h = await track(await mountWorkspace(<BotsPanel {...props} />))
  await h.flush(0)
  await act(async () => { ui.setView('running') })
  await h.flush(0)
  assert.ok(h.q('[data-bots-running-panel]') !== null)
  assert.equal(h.q('[data-bots-panel-title]')?.textContent, '在跑的任务')
  // ISS-202 working, ISS-203 waiting worker, ISS-204 reviewing (acceptance W3 shows all three); ISS-201 needs_you: not listed.
  const rows = h.qa('[data-running-row]').map(el => el.getAttribute('data-running-row'))
  assert.deepEqual(rows, ['ISS-202', 'ISS-203', 'ISS-204'])
  assert.equal(h.q('[data-running-row="ISS-204"] [data-running-state="reviewing"]')?.textContent, '评审中')
  const row202 = h.q('[data-running-row="ISS-202"]')!
  assert.match(row202.textContent ?? '', /vela/)
  assert.match(row202.textContent ?? '', /ISS-202/)
  assert.match(row202.textContent ?? '', /修复登录超时/)
  assert.equal(row202.querySelector('[data-running-state="working"]')?.textContent, '进行中')
  assert.equal(row202.querySelector('[data-running-worker="running"]')?.textContent?.includes('运行中'), true)
  // The worker status shows the localized label, never the raw key.
  assert.equal(row202.querySelector('[data-running-worker="running"]')?.textContent?.toLowerCase().includes('running'), false)
  assert.equal(row202.querySelector('[data-running-pr]')?.getAttribute('href'), 'https://github.com/Ding1977/Matter-V3/pull/999')
  assert.equal(row202.querySelector('[data-running-pr]')?.getAttribute('rel')?.includes('noreferrer'), true)
  assert.equal(row202.querySelector('[data-running-pr]')?.getAttribute('target'), '_blank')
  assert.ok(row202.querySelector('[data-running-started]') !== null)
  const row203 = h.q('[data-running-row="ISS-203"]')!
  assert.equal(row203.querySelector('[data-running-state="waiting"]')?.textContent, '等外部')
  assert.equal(row203.querySelector('[data-running-worker="waiting"]')?.textContent?.includes('等待中'), true)
  // 查看工单 opens the issue.
  await h.click(row202.querySelector('[data-running-issue="ISS-202"]')!)
  assert.deepEqual(calls.issues, ['ISS-202'])
  // Empty state.
  const empty = await track(await mountWorkspace(
    <RunningPanel items={[]} now={now} t={createTranslator(zh)} onBack={() => {}} onOpenIssue={() => {}} />,
  ))
  assert.equal(empty.q('[data-running-empty]')?.textContent?.includes('现在没有在跑的任务'), true)
})

test('deriveRunningRows merges non-terminal worker runs for states without a worker ref and skips terminal runs', () => {
  const now = Date.now()
  const run = (patch: Partial<WorkerRunDto>): WorkerRunDto => ({
    workerRunId: 'w', botId: 'vela', adapter: 'dsh-session', status: 'running', attempt: 1, ...patch,
  })
  const workerRuns: WorkerRunDto[] = [
    run({ workerRunId: 'w1', issueId: 'ISS-202', status: 'running', startedAt: now - 1000 }),
    run({ workerRunId: 'w2', issueId: 'ISS-202', status: 'waiting', startedAt: now - 500, updatedAt: now - 100 }),
    run({ workerRunId: 'w3', issueId: 'ISS-900', status: 'queued', startedAt: now - 2000, summary: 'Solo run' }),
    run({ workerRunId: 'w4', issueId: 'ISS-901', status: 'succeeded', startedAt: now - 3000 }),
  ]
  const rows = deriveRunningRows(
    [{ issueId: 'ISS-202', issueTitle: 'T', botId: 'vela', botName: 'vela', state: 'working', since: now }],
    workerRuns,
  )
  // ISS-202 takes the latest live run (w2 waiting); ISS-900 appears from the live run alone; terminal w4 is skipped.
  assert.deepEqual(rows.map(row => row.issueId), ['ISS-202', 'ISS-900'])
  assert.equal(rows[0]?.workerStatus, 'waiting')
  assert.equal(rows[1]?.workerStatus, 'queued')
  assert.equal(rows[1]?.issueTitle, 'Solo run')
})

test('BotsPanel works in English with no CJK text and persists the selected Bot across mounts', async () => {
  const providers = chatProviders()
  const storage = new Map<string, string>()
  const selectionStorage = { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => { storage.set(key, value) } }
  // ASCII data so any CJK in the English UI would be a missing translation.
  const asciiStates: IssueSecondaryStateDto[] = [
    {
      issueId: 'ISS-1', issueTitle: 'Release list', botId: 'vela', botName: 'vela', state: 'needs_you', since: Date.now() - 7_200_000,
      ask: {
        askId: 'a-1', question: 'Thursday or Friday?', options: [{ key: 'thu', label: 'Thu' }, { key: 'fri', label: 'Fri' }],
        recommendedKey: 'thu', askFreeText: true, askedAt: Date.now() - 7_200_000,
      },
    },
    { issueId: 'ISS-2', issueTitle: 'Login timeout', botId: 'linmo', botName: 'linmo', state: 'working', since: Date.now() - 600_000, worker: { workerRunId: 'wr-1', status: 'running', startedAt: Date.now() - 600_000 } },
  ]
  const asciiBots = bots().map(bot => ({ ...bot, name: bot.id === 'qa-bot' ? 'QA Bot' : bot.name }))
  const obs = observable<BotsStoreState>(readyState({ snapshot: { revision: 1, generatedAt: 1, bots: asciiBots }, issueStates: asciiStates }))
  const ui = new BotsUiStore(selectionStorage)
  const useBots = <Selected,>(selector: (s: BotsStoreState) => Selected): Selected => selector(obs.getSnapshot())
  const props: BotsPanelProps = {
    ...makePanel(readyState(), providers).props,
    ui,
    hooks: { bots: obs },
    useBots,
    t: createTranslator(en),
  }
  const h = await track(await mountWorkspace(<BotsPanel {...props} />))
  await h.flush(0)
  // Select linmo and remember it.
  await act(async () => { ui.selectBot('linmo') })
  await h.flush(0)
  assert.equal(storage.get('matter.bots.lastSelected.v1'), 'linmo')
  assert.equal(h.q('[data-bots-chat-bot-name="linmo"]')?.textContent, 'linmo')
  // English screen and panel copy contain no CJK (data names are ASCII here).
  const text = h.container.textContent ?? ''
  assert.equal(/[\u3400-\u9fff]/.test(text), false)
  const attrs = h.qa('[aria-label],[title],[placeholder]').flatMap(el => [
    el.getAttribute('aria-label') ?? '', el.getAttribute('title') ?? '', el.getAttribute('placeholder') ?? '',
  ]).join(' ')
  assert.equal(/[\u3400-\u9fff]/.test(attrs), false)
  // Switching to needs-you and running also stays CJK-free in English.
  await act(async () => { ui.setView('needsYou') })
  await h.flush(0)
  const needsText = h.q('[data-bots-needs-you-panel]')?.textContent ?? ''
  assert.equal(/[\u3400-\u9fff]/.test(needsText), false, needsText)
  await act(async () => { ui.setView('running') })
  await h.flush(0)
  const runText = h.q('[data-bots-running-panel]')?.textContent ?? ''
  assert.equal(/[\u3400-\u9fff]/.test(runText), false, runText)
  // A fresh store restores the selection from storage.
  assert.equal(new BotsUiStore(selectionStorage).getSnapshot().selectedBotId, 'linmo')
  void providers
})
