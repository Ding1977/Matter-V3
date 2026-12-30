/** Bot settings view (root + subpages, immediate saves, gap rows) jsdom tests. */
import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { useState } from 'react'
import { act } from './client-dom.ts'
import { mountWorkspace, type WorkspaceMount } from './workspace-dom.tsx'
import { BotDetailDialog } from '../src/client/workspace/BotDetail.tsx'
import { createTranslator, en, zh } from '../src/client/locales.ts'
import type { RemoteOutcome } from '../src/client/bots-store.ts'
import type { ArchiveBotRequestDto, BotDetailDto, RestoreBotRequestDto, UpdateBotRequestDto } from '../src/shared/remote-types.ts'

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

const flush = async (): Promise<void> => {
  await act(async () => { await new Promise(resolve => { setTimeout(resolve, 0) }) })
}

function detail(patch: Partial<BotDetailDto> = {}): BotDetailDto {
  return {
    id: 'b1',
    name: 'alpha',
    rev: 3,
    homeSessionId: 'home-1',
    homeSessionState: 'ready',
    agentPreset: 'matter',
    agent: 'Matter 模式',
    model: 'deepseek/chat',
    launch: { model: 'deepseek/chat', options: { reasoningEffort: 'high', temperature: 0.2 } },
    permissionMode: 'read-only',
    soulPreview: `你是助理。\n${'长文本'.repeat(250)}`,
    memoryTopicCount: 3,
    skills: [{ name: 'git-workflow', source: 'builtin' }, { name: 'review-notes', source: 'home' }],
    whoCanAsk: [{ kind: 'member', name: 'Alice', source: 'matter' }, { kind: 'channel-member', name: 'Bob' }],
    hostId: 'local',
    homeDir: '/tmp/bots/alpha',
    channelName: 'alpha-channel',
    channelId: 'ch_1',
    ...patch,
  }
}

interface MountedBot {
  readonly mount: WorkspaceMount
  readonly calls: {
    readonly load: string[]
    readonly saves: UpdateBotRequestDto[]
    readonly closed: number
    readonly changed: number
    readonly toasts: Array<[string, string | undefined]>
    readonly archived: ArchiveBotRequestDto[]
    readonly restored: RestoreBotRequestDto[]
  }
}

async function mountBot(options: {
  readonly patch?: Partial<BotDetailDto>
  readonly loadBotDetail?: (botId: string) => Promise<RemoteOutcome<BotDetailDto>>
  readonly saveBot?: (request: UpdateBotRequestDto) => Promise<RemoteOutcome<BotDetailDto>>
  readonly onArchive?: (request: ArchiveBotRequestDto) => Promise<RemoteOutcome<BotDetailDto>>
  readonly onRestore?: (request: RestoreBotRequestDto) => Promise<RemoteOutcome<BotDetailDto>>
  readonly locale?: 'zh' | 'en'
  readonly onClose?: () => void
  readonly onChanged?: () => void
  readonly onToast?: (text: string, tone?: 'success' | 'warning' | 'error') => void
} = {}): Promise<MountedBot> {
  const calls = {
    load: [] as string[], saves: [] as UpdateBotRequestDto[],
    closed: 0, changed: 0, toasts: [] as Array<[string, string | undefined]>,
    archived: [] as ArchiveBotRequestDto[], restored: [] as RestoreBotRequestDto[],
  }
  const t = createTranslator(options.locale === 'en' ? en : zh)
  const loadBotDetail = options.loadBotDetail ?? (async (botId: string) => {
    calls.load.push(botId)
    return ok(detail(options.patch))
  })
  const element = (
    <BotDetailDialog
      botId="b1"
      t={t}
      loadBotDetail={(botId) => {
        if (options.loadBotDetail === undefined) calls.load.push(botId)
        return loadBotDetail(botId)
      }}
      saveBot={(request) => {
        calls.saves.push(request)
        return options.saveBot === undefined
          ? Promise.resolve(fail<BotDetailDto>('remote-unavailable'))
          : options.saveBot(request)
      }}
      onArchive={(request) => {
        calls.archived.push(request)
        return options.onArchive === undefined
          ? Promise.resolve(ok(detail({ rev: 4, archivedAt: 1 })))
          : options.onArchive(request)
      }}
      onRestore={(request) => {
        calls.restored.push(request)
        return options.onRestore === undefined
          ? Promise.resolve(ok(detail({ rev: 5 })))
          : options.onRestore(request)
      }}
      onClose={() => {
        calls.closed += 1
        options.onClose?.()
      }}
      onChanged={() => {
        calls.changed += 1
        options.onChanged?.()
      }}
      onToast={(text, tone) => {
        calls.toasts.push([text, tone])
        options.onToast?.(text, tone)
      }}
    />
  )
  const mount = await track(await mountWorkspace(element))
  await flush()
  return { mount, calls }
}

// ---------------------------------------------------------------- root screen

test('root screen renders the Orca groups, row values, gap rows, and focused name control', async () => {
  const { mount: h } = await mountBot()
  const dialog = h.q('[role="dialog"][aria-modal="true"]')!
  assert.ok(dialog !== null)
  assert.equal(dialog.getAttribute('aria-label'), 'Bot 设置')
  assert.equal(h.q('[data-settings-screen]')?.getAttribute('data-settings-screen'), 'root')

  // Top card: avatar, inline-editable name, disabled share gap.
  assert.ok(h.q('[data-bot-settings-top] [data-bot-avatar]') !== null)
  const nameBtn = h.q<HTMLButtonElement>('[data-bot-name-btn]')!
  assert.equal(nameBtn.textContent, 'alpha')
  assert.equal(document.activeElement, nameBtn)
  const share = h.q<HTMLButtonElement>('[data-settings-gap="share"]')!
  assert.equal(share.disabled, true)
  assert.equal(share.getAttribute('aria-label'), '分享')
  assert.equal(share.getAttribute('title'), '分享尚未接入')

  // Group order matches Orca.
  assert.deepEqual(
    h.qa('[data-settings-group]').map(el => el.getAttribute('data-settings-group')),
    ['智能体', '项目', '计划', '灵魂与记忆', '访问权限', '分享', '通知', '危险区'],
  )
  // Agent group rows.
  const agentRow = h.q('[data-settings-page="agent"]')!
  assert.match(agentRow.textContent ?? '', /智能体和模型/)
  assert.match(agentRow.textContent ?? '', /Matter 模式 · deepseek\/chat/)
  assert.equal(h.q('[data-settings-page="agent"] svg') !== null, true)
  const permRow = h.q('[data-settings-page="permissions"]')!
  assert.match(permRow.textContent ?? '', /权限/)
  assert.match(permRow.textContent ?? '', /只读/)
  const computerRow = h.q('[data-settings-page="computer"]')!
  assert.match(computerRow.textContent ?? '', /本机 Mac/)
  // Active switch reflects !paused.
  const activeSwitch = h.q<HTMLButtonElement>('[data-bot-paused-switch] [role="switch"]')!
  assert.equal(activeSwitch.getAttribute('aria-checked'), 'true')
  assert.equal(activeSwitch.getAttribute('aria-label'), '已启用')

  // Disabled gap rows with their data-settings-gap keys.
  assert.deepEqual(
    h.qa('[data-settings-gap]').map(el => el.getAttribute('data-settings-gap')),
    ['share', 'project', 'tidyUp', 'itemsStale', 'connectors', 'tools', 'sharing', 'notifications', 'notifications', 'notifications', 'notifications', 'delete'],
  )
  const projectRow = h.q('[data-settings-gap="project"]')!
  assert.equal(projectRow.getAttribute('aria-disabled'), 'true')
  assert.match(projectRow.textContent ?? '', /项目绑定尚未接入后端/)
  assert.equal(h.q<HTMLSelectElement>('[data-settings-gap="project"] select')?.disabled, true)
  assert.match(h.q('[data-settings-gap="tidyUp"]')?.textContent ?? '', /记忆维护/)
  assert.match(h.q('[data-settings-gap="tidyUp"]')?.textContent ?? '', /每天/)
  assert.match(h.q('[data-settings-gap="tidyUp"]')?.textContent ?? '', /有新聊天时整理记忆（尚未接入后端）/)
  assert.equal(h.q<HTMLButtonElement>('[data-settings-gap="tidyUp"] [role="switch"]')?.disabled, true)
  assert.match(h.q('[data-settings-gap="itemsStale"]')?.textContent ?? '', /多久后将事项标记为长期无活动/)
  assert.equal(h.q<HTMLSelectElement>('[data-settings-gap="itemsStale"] select')?.disabled, true)
  assert.match(h.q('[data-settings-gap="connectors"]')?.textContent ?? '', /未接入/)
  assert.match(h.q('[data-settings-gap="connectors"]')?.textContent ?? '', /连接器尚未接入/)
  assert.match(h.q('[data-settings-gap="tools"]')?.textContent ?? '', /未接入/)
  assert.match(h.q('[data-settings-gap="sharing"]')?.textContent ?? '', /未开启/)
  assert.match(h.q('[data-settings-gap="sharing"]')?.textContent ?? '', /分享尚未接入/)
  const notifSwitches = h.qa<HTMLButtonElement>('[data-settings-gap="notifications"] [role="switch"]')
  assert.equal(notifSwitches.length, 4)
  assert.equal(notifSwitches.every(el => el.disabled), true)
  assert.match(h.q('[data-settings-gap="notifications"]')?.textContent ?? '', /静音通知/)
  assert.match(h.q('[data-settings-gap="delete"]')?.textContent ?? '', /永久删除尚未接入后端/)

  // Values from the DTO.
  assert.match(h.q('[data-settings-page="memory"]')?.textContent ?? '', /3 个文件/)
  assert.match(h.q('[data-settings-page="who-can-ask"]')?.textContent ?? '', /2 人/)
  assert.match(h.q('[data-settings-page="skills"]')?.textContent ?? '', /2 项/)
})

test('empty bot shows owner-only, no memory, no shares, and paused state', async () => {
  const { mount: h } = await mountBot({
    patch: {
      name: 'bare', paused: true, agentPreset: undefined, agent: undefined, model: undefined, launch: undefined,
      permissionMode: undefined, soulPreview: undefined, memoryTopicCount: 0, skills: undefined, skillsCount: undefined,
      whoCanAsk: undefined, whoCanAskCount: undefined, hostId: undefined, homeDir: undefined, folder: undefined,
      homeSessionId: undefined, homeSessionState: undefined, channelName: undefined, channelId: undefined, sharesCount: 0,
    },
  })
  assert.equal(h.q<HTMLButtonElement>('[data-bot-paused-switch] [role="switch"]')?.getAttribute('aria-checked'), 'false')
  assert.match(h.q('[data-settings-page="agent"]')?.textContent ?? '', /默认/)
  assert.match(h.q('[data-settings-page="permissions"]')?.textContent ?? '', /默认/)
  assert.match(h.q('[data-settings-page="computer"]')?.textContent ?? '', /本机 Mac/)
  assert.match(h.q('[data-settings-page="memory"]')?.textContent ?? '', /还没有记忆/)
  assert.match(h.q('[data-settings-page="who-can-ask"]')?.textContent ?? '', /仅所有者/)
  assert.match(h.q('[data-settings-page="skills"]')?.textContent ?? '', /0 项/)
  assert.match(h.q('[data-settings-gap="sharing"]')?.textContent ?? '', /未开启/)
})

// ---------------------------------------------------------------- navigation

test('subpage navigation, Back focus return, root scroll restore, and Esc steps back before closing', async () => {
  let scrolled = 0
  const { mount: h, calls } = await mountBot()
  const screen = h.q<HTMLElement>('[data-settings-screen]')!
  Object.defineProperty(screen, 'scrollTop', { configurable: true, get: () => scrolled, set: (value: number) => { scrolled = value } })

  const agentRow = h.q<HTMLButtonElement>('[data-settings-page="agent"]')!
  scrolled = 180
  agentRow.focus()
  await h.click(agentRow)
  assert.equal(h.q('[data-settings-page-title]')?.textContent, '智能体和模型')
  assert.equal(h.q('[data-settings-screen]')?.getAttribute('data-settings-screen'), 'agent')
  assert.equal(h.q('[data-settings-back]')?.getAttribute('aria-label'), '返回设置')
  assert.equal(document.activeElement, screen)
  assert.equal(scrolled, 0)

  // Esc on a subpage returns to root (does not close the drawer) and restores the row's focus.
  await h.key(document, 'Escape')
  assert.equal(calls.closed, 0)
  assert.equal(h.q('[data-settings-screen]')?.getAttribute('data-settings-screen'), 'root')
  assert.equal(scrolled, 180)
  assert.equal(document.activeElement, h.q('[data-settings-page="agent"]'))

  // Esc on root closes the drawer.
  await h.key(document, 'Escape')
  assert.equal(calls.closed, 1)

  // Back button also returns to root and restores focus.
  await h.click(h.q('[data-settings-page="computer"]')!)
  assert.equal(h.q('[data-settings-screen]')?.getAttribute('data-settings-screen'), 'computer')
  await h.click(h.q('[data-settings-back]')!)
  assert.equal(h.q('[data-settings-screen]')?.getAttribute('data-settings-screen'), 'root')
  assert.equal(document.activeElement, h.q('[data-settings-page="computer"]'))
})

test('root scroll position is restored after returning from a subpage', async () => {
  const { mount: h } = await mountBot()
  const screen = h.q<HTMLElement>('[data-settings-screen]')!
  let scrollTop = 240
  Object.defineProperty(screen, 'scrollTop', { configurable: true, get: () => scrollTop, set: (value: number) => { scrollTop = value } })
  await h.click(h.q('[data-settings-page="skills"]')!)
  assert.equal(scrollTop, 0)
  await h.click(h.q('[data-settings-back]')!)
  assert.equal(scrollTop, 240)
})

// ---------------------------------------------------------------- immediate saves

test('Active switch saves paused immediately with expectedRev/requestId and updates from the returned DTO', async () => {
  const { mount: h, calls } = await mountBot({
    saveBot: async (request) => ok(detail({ paused: request.patch.paused, rev: 4 })),
  })
  await h.click(h.q('[data-bot-paused-switch] [role="switch"]')!)
  await flush()
  assert.equal(calls.saves.length, 1)
  const request = calls.saves[0]!
  assert.match(request.requestId, /^req_/)
  assert.equal(request.botId, 'b1')
  assert.equal(request.expectedRev, 3)
  assert.deepEqual(request.patch, { paused: true })
  assert.equal(h.q<HTMLButtonElement>('[data-bot-paused-switch] [role="switch"]')?.getAttribute('aria-checked'), 'false')
  assert.equal(h.q<HTMLButtonElement>('[data-bot-paused-switch] [role="switch"]')?.disabled, false)
  assert.equal(calls.changed, 1)
  assert.deepEqual(calls.toasts.at(-1), ['已保存 Bot 设置', 'success'])

  // Toggling again uses the new revision.
  await h.click(h.q('[data-bot-paused-switch] [role="switch"]')!)
  await flush()
  assert.equal(calls.saves[1]?.expectedRev, 4)
  assert.deepEqual(calls.saves[1]?.patch, { paused: false })
})

test('failed switch save keeps the authoritative state and reports an inline error plus toast', async () => {
  const { mount: h, calls } = await mountBot({
    saveBot: async () => fail('bots/forbidden'),
  })
  await h.click(h.q('[data-bot-paused-switch] [role="switch"]')!)
  await flush()
  assert.equal(h.q<HTMLButtonElement>('[data-bot-paused-switch] [role="switch"]')?.getAttribute('aria-checked'), 'true')
  assert.match(h.q('[data-bot-action-error="bots/forbidden"]')?.textContent ?? '', /没有权限修改 Bot 设置/)
  assert.deepEqual(calls.toasts.at(-1), ['没有权限修改 Bot 设置。', 'error'])
  assert.equal(calls.changed, 0)
})

test('conflict re-reads the latest DTO, shows 版本冲突，已重新读取, and uses the new rev on retry', async () => {
  let loads = 0
  const loadBotDetail = async (): Promise<RemoteOutcome<BotDetailDto>> => {
    loads += 1
    return ok(loads === 1 ? detail() : detail({ rev: 5, paused: true }))
  }
  let failFirst = true
  const { mount: h, calls } = await mountBot({
    loadBotDetail,
    saveBot: async (request) => {
      if (failFirst) {
        failFirst = false
        return fail('bots/conflict')
      }
      return ok(detail({ rev: 6, paused: request.patch.paused }))
    },
  })
  await h.click(h.q('[data-bot-paused-switch] [role="switch"]')!)
  await flush()
  assert.equal(loads, 2)
  assert.match(h.q('[data-bot-action-error="bots/conflict"]')?.textContent ?? '', /版本冲突，已重新读取/)
  assert.deepEqual(calls.toasts.at(-1), ['版本冲突，已重新读取', 'warning'])
  // The refreshed DTO drives the control state.
  assert.equal(h.q<HTMLButtonElement>('[data-bot-paused-switch] [role="switch"]')?.getAttribute('aria-checked'), 'false')

  await h.click(h.q('[data-bot-paused-switch] [role="switch"]')!)
  await flush()
  assert.equal(calls.saves[1]?.expectedRev, 5)
  assert.deepEqual(calls.saves[1]?.patch, { paused: false })
  assert.equal(calls.changed, 1)
})

test('inline name edit saves on Enter, cancels on Esc, and validates empty/too-long/control names', async () => {
  const { mount: h, calls } = await mountBot({
    saveBot: async (request) => ok(detail({ name: request.patch.name ?? 'alpha', rev: 4 })),
  })
  await h.click(h.q('[data-bot-name-btn]')!)
  const input = h.q<HTMLInputElement>('[data-bot-name-input]')!
  assert.equal(input.value, 'alpha')

  // Empty -> validation error, no updateBot.
  await h.typeInto(input, '   ')
  await h.key(input, 'Enter')
  await flush()
  assert.match(h.q('[data-bot-name-error="name-empty"]')?.textContent ?? '', /请输入 Bot 名称/)
  assert.equal(calls.saves.length, 0)

  await h.typeInto(input, 'x'.repeat(65))
  await h.key(input, 'Enter')
  await flush()
  assert.match(h.q('[data-bot-name-error="name-too-long"]')?.textContent ?? '', /超过 64/)
  assert.equal(calls.saves.length, 0)

  await h.typeInto(input, 'bad\u0007name')
  await h.key(input, 'Enter')
  await flush()
  assert.match(h.q('[data-bot-name-error="name-control"]')?.textContent ?? '', /控制字符/)
  assert.equal(calls.saves.length, 0)

  // Esc cancels without saving and returns to the button.
  await h.typeInto(input, 'draft')
  await h.key(input, 'Escape')
  await flush()
  assert.equal(calls.saves.length, 0)
  assert.equal(h.q<HTMLButtonElement>('[data-bot-name-btn]')?.textContent, 'alpha')
  assert.equal(document.activeElement, h.q('[data-bot-name-btn]'))

  // Enter saves with expectedRev and updates the displayed name.
  await h.click(h.q('[data-bot-name-btn]')!)
  const again = h.q<HTMLInputElement>('[data-bot-name-input]')!
  await h.typeInto(again, 'beta')
  await h.key(again, 'Enter')
  await flush()
  assert.equal(calls.saves.length, 1)
  assert.deepEqual(calls.saves[0]?.patch, { name: 'beta' })
  assert.equal(calls.saves[0]?.expectedRev, 3)
  assert.equal(h.q<HTMLButtonElement>('[data-bot-name-btn]')?.textContent, 'beta')
  assert.equal(h.q('[data-bot-detail-title]')?.textContent, 'beta')
  assert.equal(calls.changed, 1)
})

test('name save failure rolls back and reports the error', async () => {
  const { mount: h, calls } = await mountBot({ saveBot: async () => fail('bots/locked') })
  await h.click(h.q('[data-bot-name-btn]')!)
  const input = h.q<HTMLInputElement>('[data-bot-name-input]')!
  await h.typeInto(input, 'beta')
  await h.key(input, 'Enter')
  await flush()
  assert.equal(h.q<HTMLButtonElement>('[data-bot-name-btn]')?.textContent, 'alpha')
  assert.match(h.q('[data-bot-action-error="bots/locked"]')?.textContent ?? '', /已锁定/)
  assert.deepEqual(calls.toasts.at(-1), ['该设置已锁定，无法修改。', 'error'])
})

// ---------------------------------------------------------------- subpages

test('agent subpage shows the locked preset, saves the model immediately, preserves launch options, and validates', async () => {
  const { mount: h, calls } = await mountBot({
    saveBot: async (request) => ok(detail({
      rev: 4,
      launch: request.patch.launch,
      ...(request.patch.launch?.model === undefined ? { model: undefined } : { model: request.patch.launch.model }),
    })),
  })
  await h.click(h.q('[data-settings-page="agent"]')!)
  assert.equal(h.q('[data-settings-page-title]')?.textContent, '智能体和模型')
  assert.equal(h.q('[data-settings-readonly="agentPreset"] [data-settings-value]')?.textContent, 'matter')
  assert.match(h.q('[data-agent-preset-hint]')?.textContent ?? '', /只对之后新建的会话生效/)
  assert.equal(h.q('[data-settings-readonly="agentPreset"] input'), null)
  assert.match(h.q('[data-settings-readonly="launchOptions"]')?.textContent ?? '', /reasoningEffort/)
  assert.match(h.q('[data-settings-readonly="launchOptions"]')?.textContent ?? '', /high/)
  assert.match(h.q('[data-settings-readonly="launchOptions"]')?.textContent ?? '', /temperature/)

  const model = h.q<HTMLInputElement>('[data-bot-model-input]')!
  assert.equal(model.value, 'deepseek/chat')
  assert.equal(model.placeholder, '留空使用默认模型')

  // Invalid model: no updateBot.
  await h.typeInto(model, 'm'.repeat(257))
  await h.click(h.q('[data-bot-model-save]')!)
  await flush()
  assert.match(h.q('[data-bot-save-error="model-invalid"]')?.textContent ?? '', /模型标识无效/)
  assert.equal(calls.saves.length, 0)
  await h.typeInto(model, 'bad\u0001model')
  await h.key(model, 'Enter')
  await flush()
  assert.equal(calls.saves.length, 0)

  // Valid model saves immediately with launch options preserved.
  await h.typeInto(model, ' provider/new-model ')
  await h.click(h.q('[data-bot-model-save]')!)
  await flush()
  assert.equal(calls.saves.length, 1)
  assert.equal(calls.saves[0]?.expectedRev, 3)
  assert.deepEqual(calls.saves[0]?.patch, {
    launch: { model: 'provider/new-model', options: { reasoningEffort: 'high', temperature: 0.2 } },
  })
  assert.equal(h.q('[data-bot-model-status]')?.textContent, '已保存 Bot 设置')
  assert.equal(h.q<HTMLInputElement>('[data-bot-model-input]')?.value, 'provider/new-model')

  // Clearing the model keeps existing launch options.
  await h.typeInto(h.q<HTMLInputElement>('[data-bot-model-input]')!, '   ')
  await h.click(h.q('[data-bot-model-save]')!)
  await flush()
  assert.equal(calls.saves.length, 2)
  assert.equal(calls.saves[1]?.expectedRev, 4)
  assert.deepEqual(calls.saves[1]?.patch, { launch: { options: { reasoningEffort: 'high', temperature: 0.2 } } })
})

test('agent subpage shows the default hint when nothing is configured', async () => {
  const { mount: h } = await mountBot({
    patch: { agentPreset: undefined, agent: undefined, model: undefined, launch: undefined },
  })
  assert.match(h.q('[data-settings-page="agent"]')?.textContent ?? '', /默认/)
  await h.click(h.q('[data-settings-page="agent"]')!)
  assert.match(h.q('[data-settings-empty="agent"]')?.textContent ?? '', /还没有配置智能体和模型/)
  assert.equal(h.q('[data-bot-model-input]'), null)
  assert.match(h.q('[data-settings-screen]')?.textContent ?? '', /还没有配置智能体和模型/)
})

test('model conflict keeps the draft and reports the conflict', async () => {
  let loads = 0
  const { mount: h, calls } = await mountBot({
    loadBotDetail: async () => {
      loads += 1
      return ok(loads === 1 ? detail() : detail({ rev: 5, launch: { model: 'server/model' }, model: 'server/model' }))
    },
    saveBot: async () => fail('bots/conflict'),
  })
  await h.click(h.q('[data-settings-page="agent"]')!)
  await h.typeInto(h.q<HTMLInputElement>('[data-bot-model-input]')!, 'draft/model')
  await h.key(h.q<HTMLInputElement>('[data-bot-model-input]')!, 'Enter')
  await flush()
  assert.equal(loads, 2)
  assert.match(h.q('[data-bot-save-error="bots/conflict"]')?.textContent ?? '', /版本冲突/)
  assert.equal(h.q<HTMLInputElement>('[data-bot-model-input]')?.value, 'draft/model')
  assert.deepEqual(calls.toasts.at(-1), ['版本冲突，已重新读取', 'warning'])
  assert.equal(calls.changed, 0)
})

test('permissions subpage shows the mapped mode, hint, and the backend value-set gap', async () => {
  const { mount: h } = await mountBot({ patch: { permissionMode: 'some-unknown-mode' } })
  await h.click(h.q('[data-settings-page="permissions"]')!)
  assert.equal(h.q('[data-settings-page-title]')?.textContent, '权限')
  assert.equal(h.q('[data-settings-readonly="permissionMode"] [data-settings-value]')?.textContent, 'some-unknown-mode')
  assert.equal(h.q('[data-settings-readonly="permissionMode"] input, [data-settings-readonly="permissionMode"] select'), null)
  assert.equal(h.q('[data-settings-readonly="permissionMode"]')?.getAttribute('data-settings-gap'), 'permissionMode')
  assert.match(h.q('[data-settings-gap-note="permissionMode"]')?.textContent ?? '', /修改权限需要后端值域/)
  assert.match(h.q('[data-settings-screen]')?.textContent ?? '', /只对之后新建的会话生效/)
})

test('computer subpage shows host/homeDir/folder, copies the path, and keeps Home + Matter projections', async () => {
  const copied: string[] = []
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: async (text: string) => { copied.push(text) } },
  })
  let opened: string[] = []
  const { mount: h, calls } = await mountBot()
  // Re-mount with onOpenSession wired.
  await h.unmount()
  handles.splice(handles.indexOf(h), 1)
  let ensures = 0
  const mount = await track(await mountWorkspace(
    <BotDetailDialog
      botId="b1"
      t={createTranslator(zh)}
      loadBotDetail={async () => ok(detail({ legacyHomeSessionId: 'home-old' }))}
      saveBot={async () => fail('remote-unavailable')}
      onOpenSession={(sessionId) => { opened.push(sessionId) }}
      onEnsureHome={async () => { ensures += 1; return fail('bots/not-ready') }}
      onClose={() => {}}
    />,
  ))
  await flush()
  assert.match(mount.q('[data-bot-settings-top]')?.textContent ?? '', /alpha/)
  await mount.click(mount.q('[data-settings-page="computer"]')!)
  const text = mount.q('[data-settings-screen]')?.textContent ?? ''
  assert.match(text, /执行主机/)
  assert.match(text, /本机 Mac/)
  assert.match(text, /\/tmp\/bots\/alpha/)
  assert.match(text, /alpha-channel · ch_1/)
  assert.match(text, /它的连接器、工具和文件位于此电脑上/)

  await mount.click(mount.q('[data-bot-copy-home-dir]')!)
  await flush()
  assert.deepEqual(copied, ['/tmp/bots/alpha'])
  assert.equal(mount.q('[data-bot-copy-status]')?.textContent, '已复制路径')
  assert.deepEqual(calls.toasts, [])

  assert.equal(mount.q('[data-home-session-id]')?.getAttribute('data-home-session-id'), 'home-1')
  assert.equal(mount.q('[data-home-session-state]')?.getAttribute('data-home-session-state'), 'ready')
  assert.equal(mount.q('[data-legacy-home-session-id]')?.getAttribute('data-legacy-home-session-id'), 'home-old')
  await mount.click(mount.q('[data-bot-open-home]')!)
  await mount.click(mount.q('[data-bot-open-legacy-home]')!)
  assert.deepEqual(opened, ['home-1', 'home-old'])
  await mount.click(mount.q('[data-bot-ensure-home]')!)
  await flush()
  assert.equal(ensures, 1)
  assert.match(mount.q('[data-bot-home-error="bots/not-ready"]')?.textContent ?? '', /尚未就绪/)
})

test('computer subpage shows the local label for absent hostId and remote host ids verbatim', async () => {
  const { mount: h } = await mountBot({ patch: { hostId: 'ssh:dev-box' } })
  assert.match(h.q('[data-settings-page="computer"]')?.textContent ?? '', /ssh:dev-box/)
})

test('soul, memory, who-can-ask, and skills subpages keep their projections and show empty states', async () => {
  const { mount: h } = await mountBot()
  await h.click(h.q('[data-settings-page="soul"]')!)
  const soul = h.q('[data-bot-soul-preview]')!
  assert.equal(Array.from(soul.textContent ?? '').length, 600)
  assert.equal(soul.textContent?.endsWith('…'), true)
  assert.match(soul.getAttribute('title') ?? '', /^你是助理。/)
  assert.equal(h.q('[data-settings-gap="soulEdit"]')?.getAttribute('data-settings-gap'), 'soulEdit')
  assert.match(h.q('[data-settings-gap-note="soulEdit"]')?.textContent ?? '', /编辑灵魂需后端文件接口/)
  await h.click(h.q('[data-settings-back]')!)

  await h.click(h.q('[data-settings-page="memory"]')!)
  assert.equal(h.q('[data-settings-memory-count]')?.textContent, '3 个文件')
  assert.equal(h.q('[data-settings-gap-note="memoryFiles"]')?.getAttribute('data-settings-gap'), 'memoryFiles')
  await h.click(h.q('[data-settings-back]')!)

  await h.click(h.q('[data-settings-page="who-can-ask"]')!)
  assert.equal(h.qa('[data-who-can-ask]').length, 2)
  assert.match(h.q('[data-who-can-ask="member"]')?.textContent ?? '', /member/)
  assert.match(h.q('[data-who-can-ask="member"]')?.textContent ?? '', /Alice/)
  assert.match(h.q('[data-who-can-ask="channel-member"]')?.textContent ?? '', /Bob/)
  assert.equal(h.q('[data-settings-gap-note="whoCanAskEdit"]')?.getAttribute('data-settings-gap'), 'whoCanAskEdit')
  await h.click(h.q('[data-settings-back]')!)

  await h.click(h.q('[data-settings-page="skills"]')!)
  assert.deepEqual(h.qa('[data-skill]').map(el => el.getAttribute('data-skill')), ['git-workflow', 'review-notes'])
  assert.match(h.q('[data-skill="git-workflow"]')?.textContent ?? '', /builtin/)
  assert.equal(h.q('[data-settings-gap-note="skillsEdit"]')?.getAttribute('data-settings-gap'), 'skillsEdit')
})

test('subpage empty states render for soul, memory, who-can-ask, and skills', async () => {
  const { mount: h } = await mountBot({
    patch: { soulPreview: undefined, memoryTopicCount: 0, whoCanAsk: [], skills: [] },
  })
  await h.click(h.q('[data-settings-page="soul"]')!)
  assert.match(h.q('[data-settings-empty="soul"]')?.textContent ?? '', /还没有灵魂/)
  assert.equal(h.q('[data-bot-soul-preview]'), null)
  await h.click(h.q('[data-settings-back]')!)

  await h.click(h.q('[data-settings-page="memory"]')!)
  assert.match(h.q('[data-settings-empty="memory"]')?.textContent ?? '', /还没有记忆/)
  await h.click(h.q('[data-settings-back]')!)

  await h.click(h.q('[data-settings-page="who-can-ask"]')!)
  assert.match(h.q('[data-settings-empty="who-can-ask"]')?.textContent ?? '', /仅所有者可以提问/)
  await h.click(h.q('[data-settings-back]')!)

  await h.click(h.q('[data-settings-page="skills"]')!)
  assert.match(h.q('[data-settings-empty="skills"]')?.textContent ?? '', /还没有技能/)
})

// ---------------------------------------------------------------- archive / restore

test('archive asks for confirmation, explains what is kept, restores focus on cancel, and archives on confirm', async () => {
  const { mount: h, calls } = await mountBot()
  const archive = h.q<HTMLButtonElement>('[data-bot-archive]')!
  archive.focus()
  await h.click(archive)
  const dialog = h.q('[role="dialog"][aria-modal="true"]')!
  assert.ok(document.body.textContent?.includes('归档后从 Bots 列表隐藏，文件与历史保留'))
  assert.equal(h.q('[data-bot-archive-confirm]') !== null, true)
  await h.click(h.q('[data-bot-archive-cancel]')!)
  await flush()
  assert.equal(calls.archived.length, 0)
  assert.equal(h.q('[data-bot-archive-confirm]'), null)
  assert.equal(document.activeElement, archive)

  await h.click(archive)
  await flush()
  await h.click(h.q('[data-bot-archive-confirm]')!)
  await flush()
  assert.equal(calls.archived.length, 1)
  assert.equal(calls.archived[0]?.expectedRev, 3)
  assert.match(calls.archived[0]?.requestId ?? '', /^req_/)
  assert.equal(h.q('[data-bot-archive-confirm]'), null)
  assert.equal(h.q('[data-bot-restore]') !== null, true)
  assert.ok(dialog !== null)
})

test('restore action calls onRestore and archive errors show in the danger group', async () => {
  const { mount: h, calls } = await mountBot({
    patch: { archivedAt: 10 },
    onRestore: async () => fail('bots/forbidden'),
  })
  assert.match(h.q('[data-settings-group="危险区"]')?.textContent ?? '', /已归档/)
  await h.click(h.q('[data-bot-restore]')!)
  await flush()
  assert.equal(calls.restored.length, 1)
  assert.match(h.q('[data-settings-group="危险区"]')?.textContent ?? '', /没有权限修改 Bot 设置/)
})

// ---------------------------------------------------------------- load / locale

test('load errors retry; Escape closes the drawer and restores focus to the opener', async () => {
  let attempts = 0
  const h = await track(await mountWorkspace(<BotDetailDialog
    botId="b1"
    t={createTranslator(zh)}
    loadBotDetail={async () => {
      attempts += 1
      return attempts === 1 ? fail('bots/not-found') : ok(detail())
    }}
    saveBot={async () => fail('remote-unavailable')}
    onClose={() => {}}
  />))
  await flush()
  const errorBox = h.q('[data-bot-state="error"]')!
  assert.equal(errorBox.getAttribute('role'), 'alert')
  assert.match(errorBox.textContent ?? '', /Bot 不存在/)
  assert.match(errorBox.textContent ?? '', /bots\/not-found/)
  await h.click(errorBox.querySelector('[data-bot-retry]')!)
  await flush()
  assert.equal(attempts, 2)
  assert.ok(h.q('[data-bot-state="ready"]') !== null)
  await h.unmount()
  handles.splice(handles.indexOf(h), 1)

  let closed = 0
  function Host() {
    const [open, setOpen] = useState(false)
    return (
      <div>
        <button type="button" data-opener="" onClick={() => { setOpen(true) }}>Open settings</button>
        {open && (
          <BotDetailDialog
            botId="b1"
            t={createTranslator(zh)}
            loadBotDetail={async () => ok(detail())}
            saveBot={async () => fail('remote-unavailable')}
            onClose={() => { closed += 1; setOpen(false) }}
          />
        )}
      </div>
    )
  }
  const host = await mountWorkspace(<Host />)
  handles.push(host)
  const opener = host.q('[data-opener]')!
  opener.focus()
  await host.click(opener)
  await flush()
  assert.ok(host.q('[data-bot-detail="b1"]') !== null)
  assert.ok(host.q('[data-bot-detail]')?.contains(document.activeElement))
  await host.key(document, 'Escape')
  assert.equal(closed, 1)
  assert.equal(host.q('[data-bot-detail="b1"]'), null)
  assert.equal(document.activeElement, opener)
})

test('English copy renders without CJK text across root and subpages', async () => {
  const { mount: h } = await mountBot({
    locale: 'en',
    patch: {
      name: 'alpha', agent: 'Matter mode', model: 'deepseek/chat',
      launch: { model: 'deepseek/chat', options: { reasoningEffort: 'high' } },
      permissionMode: 'read-only', soulPreview: 'You are a helpful assistant.', memoryTopicCount: 2,
      hostId: 'local', homeDir: '/tmp/bots/alpha', channelName: 'alpha-channel', channelId: 'ch_1',
    },
  })
  const rootText = h.container.textContent ?? ''
  assert.equal(/[\u3400-\u9fff]/.test(rootText), false)
  const attrs = h.qa('[aria-label],[title],[placeholder]').flatMap(el => [
    el.getAttribute('aria-label') ?? '', el.getAttribute('title') ?? '', el.getAttribute('placeholder') ?? '',
  ]).join(' ')
  assert.equal(/[\u3400-\u9fff]/.test(attrs), false)
  assert.equal(h.q('[role="dialog"]')?.getAttribute('aria-label'), 'Bot settings')
  assert.match(h.q('[data-settings-page="agent"]')?.textContent ?? '', /Agent and model/)
  assert.match(h.q('[data-settings-group]')?.textContent ?? '', /Agent and model/)

  for (const page of ['agent', 'permissions', 'computer', 'soul', 'memory', 'who-can-ask', 'skills']) {
    await h.click(h.q(`[data-settings-page="${page}"]`)!)
    const text = h.q('[data-settings-screen]')?.textContent ?? ''
    assert.equal(/[\u3400-\u9fff]/.test(text), false, `CJK in ${page}: ${text}`)
    await h.click(h.q('[data-settings-back]')!)
  }
})

// ---------------------------------------------------------------- screenshot fix round

test('avatar color picks a readable foreground, and every settings row reserves the icon slot', async () => {
  const { mount: h } = await mountBot({ patch: { avatarColor: '#e0e7ff' } })
  const avatar = h.q('[data-bot-avatar]')!
  assert.match(avatar.getAttribute('style') ?? '', /--dsw-static-neutral-bluish-1000/)
  assert.match(avatar.getAttribute('style') ?? '', /rgb\(224, 231, 255\)/)

  const rows = h.qa('[data-settings-row]')
  assert.ok(rows.length >= 14)
  assert.equal(rows.every(row => row.querySelector('.settingsRowIcon') !== null), true)
  // The Active row and notification rows now carry real icons instead of a missing slot.
  assert.ok(h.q('[data-bot-paused-switch]')?.closest('[data-settings-row]')?.querySelector('.settingsRowIcon svg') !== null)
  const notificationRows = h.qa('[data-settings-gap="notifications"]')
  assert.equal(notificationRows.every(row => row.querySelector('.settingsRowIcon svg') !== null), true)
})

test('archive row is a danger drill-in with chevron and the confirm button uses the error fill', async () => {
  const { mount: h } = await mountBot()
  const archive = h.q<HTMLButtonElement>('[data-bot-archive]')!
  assert.equal(archive.tagName, 'BUTTON')
  assert.equal(archive.classList.contains('settingsRowDanger'), true)
  assert.equal(h.q('[data-settings-group="危险区"]')?.getAttribute('data-settings-tone'), 'danger')
  assert.ok(archive.querySelector('.settingsRowChevron') !== null)
  assert.match(archive.textContent ?? '', /归档 Bot…/)
  assert.match(h.q('[data-settings-gap="delete"]')?.textContent ?? '', /删除 Bot…/)

  await h.click(archive)
  const confirm = h.q<HTMLButtonElement>('[data-bot-archive-confirm]')!
  assert.equal(confirm.classList.contains('buttonDangerFilled'), true)
  assert.equal(confirm.classList.contains('buttonPrimary'), false)
  const cancel = h.q<HTMLButtonElement>('[data-bot-archive-cancel]')!
  assert.equal(cancel.classList.contains('button'), true)
  assert.equal(cancel.classList.contains('buttonDangerFilled'), false)
})

test('conflict notice renders at the top of the settings screen, not below the fold', async () => {
  let loads = 0
  const { mount: h } = await mountBot({
    loadBotDetail: async () => {
      loads += 1
      return ok(loads === 1 ? detail() : detail({ rev: 5, paused: true }))
    },
    saveBot: async () => fail('bots/conflict'),
  })
  await h.click(h.q('[data-bot-paused-switch] [role="switch"]')!)
  await flush()
  const screen = h.q('[data-settings-screen]')!
  assert.equal(screen.firstElementChild?.getAttribute('data-bot-action-error'), 'bots/conflict')
  assert.equal(screen.firstElementChild?.getAttribute('role'), 'status')
  assert.match(screen.firstElementChild?.textContent ?? '', /版本冲突，已重新读取/)
  assert.equal(h.q<HTMLButtonElement>('[data-bot-paused-switch] [role="switch"]')?.getAttribute('aria-checked'), 'false')
})

test('soul renders headings, paragraphs, and lists, and template placeholders show the empty state', async () => {
  const rich = [
    '# 灵魂',
    '',
    '你是 Aurora，负责整理发版清单。',
    '',
    '## 做事方式',
    '- 先给结论，再给依据。',
    '- 拿不准就提问。',
  ].join('\n')
  const first = await mountBot({ patch: { soulPreview: rich } })
  await first.mount.click(first.mount.q('[data-settings-page="soul"]')!)
  const preview = first.mount.q('[data-bot-soul-preview]')!
  assert.equal(preview.querySelectorAll('h3').length, 2)
  assert.equal(preview.querySelector('h3')?.textContent, '灵魂')
  assert.equal(preview.querySelectorAll('ul li').length, 2)
  assert.equal((preview.textContent ?? '').includes('#'), false)
  assert.equal(first.mount.q('[data-settings-empty="soul"]'), null)

})

test('soul template placeholder # Soul shows the empty state', async () => {
  const { mount: h } = await mountBot({ patch: { soulPreview: '# Soul\n\n—' } })
  await h.click(h.q('[data-settings-page="soul"]')!)
  assert.equal(h.q('[data-bot-soul-preview]'), null)
  assert.match(h.q('[data-settings-empty="soul"]')?.textContent ?? '', /还没有灵魂/)
})

test('who-can-ask and skills share the same aligned list row structure', async () => {
  const { mount: h } = await mountBot()
  await h.click(h.q('[data-settings-page="who-can-ask"]')!)
  const entries = h.qa('[data-who-can-ask]')
  assert.equal(entries.length, 2)
  assert.equal(entries[0]?.querySelector('.detailListName')?.textContent, 'Alice')
  assert.equal(entries[0]?.querySelector('.detailListMeta')?.textContent, 'member · matter')
  assert.equal(entries[1]?.querySelector('.detailListMeta')?.textContent, 'channel-member')
  await h.click(h.q('[data-settings-back]')!)
  await h.click(h.q('[data-settings-page="skills"]')!)
  for (const item of h.qa('[data-skill]')) {
    assert.ok(item.querySelector('.detailListName') !== null)
    assert.ok(item.querySelector('.detailListMeta') !== null)
  }
})

test('computer page uses distinct icons for homeDir vs folder, a larger copy icon, and primary/outline actions', async () => {
  const { mount: h } = await mountBot({ patch: { folder: 'alpha-bot' } })
  await h.click(h.q('[data-settings-page="computer"]')!)
  const rows = h.qa('[data-settings-row]')
  const homeRow = rows.find(row => row.textContent?.includes('家目录'))!
  const folderRow = rows.find(row => row.textContent?.includes('目录名'))!
  assert.notEqual(
    homeRow.querySelector('.settingsRowIcon')?.innerHTML,
    folderRow.querySelector('.settingsRowIcon')?.innerHTML,
  )
  assert.match(h.q('[data-bot-copy-home-dir]')?.innerHTML ?? '', /width="16"|width="16"/)
  assert.equal(h.q('[data-bot-open-home]')?.classList.contains('buttonPrimary'), true)
  assert.equal(h.q('[data-bot-ensure-home]')?.classList.contains('buttonPrimary'), false)
  assert.equal(h.q('[data-bot-ensure-home]')?.classList.contains('button'), true)
})

test('settings stylesheet uses readable contrast tokens and unclipped values', () => {
  const cssSource = readFileSync(new URL('../src/client/workspace/BotsWorkspace.module.css', import.meta.url), 'utf8')
  const block = (selector: string): string => {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const match = new RegExp(`^${escaped}[^{}]*\\{[^{}]*\\}`, 'm').exec(cssSource)
    assert.ok(match !== null, `missing ${selector}`)
    return match[0]
  }
  assert.equal(/\bopacity\s*:/.test(block('.settingsRowGap')), false)
  assert.match(block('.settingsRowGap .settingsRowTitle'), /--dsw-alias-label-secondary/)
  assert.match(block('.settingsGroupTitle'), /--dsw-alias-label-secondary/)
  assert.match(block(".settingsGroup[data-settings-tone='danger'] .settingsGroupTitle"), /--dsw-alias-state-error-primary/)
  assert.match(block('.settingsRowValue'), /min-width/)
  assert.equal(/text-overflow:\s*ellipsis/.test(block('.settingsRowValue')), false)
  assert.match(block('.button'), /border:\s*1px solid var\(--dsw-alias-label-tertiary\)/)
  assert.match(block('.buttonDangerFilled'), /--dsw-alias-state-error-primary/)
  assert.match(block('.settingsRowDanger .settingsRowTitle'), /--dsw-alias-state-error-primary/)
  assert.match(block('.settingsRowGap [role=\'switch\'][aria-checked=\'false\']:disabled'), /box-shadow:\s*inset 0 0 0 1px var\(--dsw-alias-label-tertiary\)/)
  assert.match(block('.settingsMemoryCount'), /font-size:\s*14px/)
  assert.match(block('.settingsPadding .settingsNotice'), /padding:\s*0/)
  assert.match(block('.iconBtn:disabled'), /--dsw-alias-label-tertiary/)
  assert.equal(/opacity:\s*0\.38/.test(block('.iconBtn:disabled')), false)
})
