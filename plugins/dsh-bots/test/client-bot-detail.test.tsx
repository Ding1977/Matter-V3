/** Bot detail/settings dialog jsdom tests (S7b). */
import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { useState } from 'react'
import { act } from './client-dom.ts'
import { mountWorkspace, type WorkspaceMount } from './workspace-dom.tsx'
import { BotDetailDialog } from '../src/client/workspace/BotDetail.tsx'
import { createTranslator, en, zh } from '../src/client/locales.ts'
import type { RemoteOutcome } from '../src/client/bots-store.ts'
import type { BotDetailDto, UpdateBotRequestDto } from '../src/shared/remote-types.ts'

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

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => { resolve = res })
  return { promise, resolve }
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
  }
}

async function mountBot(options: {
  readonly patch?: Partial<BotDetailDto>
  readonly loadBotDetail?: (botId: string) => Promise<RemoteOutcome<BotDetailDto>>
  readonly saveBot?: (request: UpdateBotRequestDto) => Promise<RemoteOutcome<BotDetailDto>>
  readonly locale?: 'zh' | 'en'
  readonly onClose?: () => void
  readonly onChanged?: () => void
  readonly onToast?: (text: string, tone?: 'success' | 'warning' | 'error') => void
} = {}): Promise<MountedBot> {
  const calls = {
    load: [] as string[], saves: [] as UpdateBotRequestDto[],
    closed: 0, changed: 0, toasts: [] as Array<[string, string | undefined]>,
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
  await act(async () => { await new Promise(resolve => { setTimeout(resolve, 0) }) })
  return { mount, calls }
}

test('Bot detail renders Agent, Soul/Memory, Access sections read-only projections and locks agentPreset hint', async () => {
  const { mount: h } = await mountBot()
  const dialog = h.q('[role="dialog"][aria-modal="true"]')!
  assert.ok(dialog !== null)
  assert.equal(dialog.getAttribute('aria-label'), 'Bot 详情与设置')

  assert.equal(h.q<HTMLInputElement>('[data-bot-name-input]')?.value, 'alpha')
  assert.equal(document.activeElement, h.q('[data-bot-name-input]'))
  const toggle = h.q<HTMLButtonElement>('[data-bot-paused-switch] [role="switch"]')!
  assert.equal(toggle.getAttribute('role'), 'switch')
  assert.equal(toggle.getAttribute('aria-checked'), 'false')
  assert.match(h.q('[data-bot-paused-switch]')?.textContent ?? '', /运行中/)

  assert.ok(h.q('[data-settings-section="agent"]') !== null)
  assert.equal(h.q('[data-settings-readonly="agentPreset"]  [data-settings-value]')?.textContent, 'matter')
  assert.match(h.q('[data-agent-preset-hint]')?.textContent ?? '', /只对之后新建的会话生效/)
  assert.equal(h.q('[data-settings-readonly="agentPreset"] input'), null)
  const model = h.q<HTMLInputElement>('[data-bot-model-input]')!
  assert.equal(model.value, 'deepseek/chat')
  assert.equal(model.placeholder, '留空使用默认模型')
  assert.match(h.q('[data-settings-readonly="launchOptions"]')?.textContent ?? '', /reasoningEffort/)
  assert.match(h.q('[data-settings-readonly="launchOptions"]')?.textContent ?? '', /high/)
  assert.match(h.q('[data-settings-readonly="launchOptions"]')?.textContent ?? '', /temperature/)
  assert.equal(h.q('[data-settings-readonly="permissionMode"]  [data-settings-value]')?.textContent, 'read-only')
  assert.match(h.q('[data-settings-section="agent"]')?.textContent ?? '', /只可收窄/)
  assert.equal(h.q('[data-settings-readonly="permissionMode"] input, [data-settings-readonly="permissionMode"] select'), null)

  assert.ok(h.q('[data-settings-section="soul"]') !== null)
  const soul = h.q('[data-bot-soul-preview]')!
  assert.equal(Array.from(soul.textContent ?? '').length, 600)
  assert.equal(soul.textContent?.endsWith('…'), true)
  assert.match(soul.getAttribute('title') ?? '', /^你是助理。/)
  assert.equal(h.q('[data-settings-readonly="memoryTopicCount"]  [data-settings-value]')?.textContent, '3 个主题')

  assert.ok(h.q('[data-settings-section="access"]') !== null)
  assert.equal(h.qa('[data-who-can-ask]').length, 2)
  assert.match(h.q('[data-who-can-ask="member"]')?.textContent ?? '', /member/)
  assert.match(h.q('[data-who-can-ask="member"]')?.textContent ?? '', /Alice/)
  assert.match(h.q('[data-who-can-ask="channel-member"]')?.textContent ?? '', /Bob/)
  assert.deepEqual(h.qa('[data-skill]').map(el => el.getAttribute('data-skill')), ['git-workflow', 'review-notes'])
  assert.match(h.q('[data-skill="git-workflow"]')?.textContent ?? '', /builtin/)

  assert.equal(h.q('[data-settings-meta="hostId"] dd')?.textContent, 'local')
  assert.equal(h.q('[data-settings-meta="homeDir"] dd')?.textContent, '/tmp/bots/alpha')
  assert.equal(h.q('[data-settings-meta="homeSession"] dd')?.textContent, 'home-1')
  assert.match(h.q('[data-settings-meta="channel"] dd')?.textContent ?? '', /alpha-channel · ch_1/)
  assert.match(h.q('[data-settings-section="general"]')?.textContent ?? '', /Matter 成员页与频道绑定为只读投影/)
})

test('Bot detail hides absent sections and reports unchanged forms without calling updateBot', async () => {
  const { mount: h, calls } = await mountBot({ patch: { name: 'bare', agentPreset: undefined, agent: undefined, model: undefined, launch: undefined, permissionMode: undefined, soulPreview: undefined, memoryTopicCount: undefined, skills: undefined, skillsCount: undefined, whoCanAsk: undefined, whoCanAskCount: undefined, hostId: undefined, homeDir: undefined, homeSessionId: undefined, homeSessionState: undefined, channelName: undefined, channelId: undefined } })
  assert.ok(h.q('[data-settings-section="general"]') !== null)
  assert.equal(h.q('[data-settings-section="agent"]'), null)
  assert.equal(h.q('[data-settings-section="soul"]'), null)
  assert.equal(h.q('[data-settings-section="access"]'), null)
  assert.equal(h.q('[data-bot-model-input]'), null)
  assert.equal(h.qa('[data-settings-meta]').length, 0)
  await h.click(h.q('[data-bot-save]')!)
  await act(async () => { await new Promise(resolve => { setTimeout(resolve, 0) }) })
  assert.equal(calls.saves.length, 0)
  assert.equal(h.q('[data-bot-save-status]')?.getAttribute('role'), 'status')
  assert.equal(h.q('[data-bot-save-status]')?.textContent, '没有需要保存的更改')
})

test('Bot settings save sends updateBot with expectedRev, preserves launch options, disables while saving, and refreshes', async () => {
  const saved = deferred<RemoteOutcome<BotDetailDto>>()
  const { mount: h, calls } = await mountBot({
    saveBot: () => saved.promise,
  })
  await h.typeInto(h.q<HTMLInputElement>('[data-bot-name-input]')!, 'beta')
  await h.click(h.q('[data-bot-paused-switch] [role="switch"]')!)
  assert.equal(h.q('[data-bot-paused-switch] [role="switch"]')?.getAttribute('aria-checked'), 'true')
  assert.match(h.q('[data-bot-paused-switch]')?.textContent ?? '', /已暂停/)
  await h.typeInto(h.q<HTMLInputElement>('[data-bot-model-input]')!, 'provider/new-model')
  const save = h.q<HTMLButtonElement>('[data-bot-save]')!
  await h.click(save)
  assert.equal(calls.saves.length, 1)
  const request = calls.saves[0]!
  assert.match(request.requestId, /^req_/)
  assert.equal(request.botId, 'b1')
  assert.equal(request.expectedRev, 3)
  assert.deepEqual(request.patch, {
    name: 'beta',
    paused: true,
    launch: { model: 'provider/new-model', options: { reasoningEffort: 'high', temperature: 0.2 } },
  })
  assert.equal(save.disabled, true)
  assert.equal(save.textContent, '正在保存…')
  // The official Modal owns the close button; the dialog's onClose guard refuses to close while saving.
  const modalClose = h.q<HTMLButtonElement>('[role="dialog"] .modal-close, [role="dialog"] button[aria-label="关闭 Bot 设置"]')
  if (modalClose !== null) {
    await h.click(modalClose)
    assert.equal(calls.closed, 0)
  }
  assert.equal(h.q<HTMLInputElement>('[data-bot-name-input]')?.disabled, true)
  assert.equal(calls.changed, 0)

  saved.resolve(ok(detail({
    name: 'beta', paused: true, rev: 4,
    launch: { model: 'provider/new-model', options: { reasoningEffort: 'high', temperature: 0.2 } },
  })))
  await act(async () => { await new Promise(resolve => { setTimeout(resolve, 0) }) })
  assert.equal(h.q('[data-bot-save-status]')?.getAttribute('role'), 'status')
  assert.equal(h.q('[data-bot-save-status]')?.textContent, '已保存 Bot 设置')
  assert.equal(h.q<HTMLButtonElement>('[data-bot-save]')?.disabled, false)
  assert.equal(calls.changed, 1)
  assert.deepEqual(calls.toasts.at(-1), ['已保存 Bot 设置', 'success'])

  // Clearing the model keeps existing launch options.
  await h.typeInto(h.q<HTMLInputElement>('[data-bot-model-input]')!, '   ')
  await h.click(h.q('[data-bot-save]')!)
  await act(async () => { await new Promise(resolve => { setTimeout(resolve, 0) }) })
  // saveBot in this test resolves the same promise again; request shape is still asserted.
  assert.equal(calls.saves.length, 2)
  assert.deepEqual(calls.saves[1]?.patch, { launch: { options: { reasoningEffort: 'high', temperature: 0.2 } } })
  assert.equal(calls.saves[1]?.expectedRev, 4)
})

test('Bot conflict re-reads latest detail, keeps draft, and retries on the new revision', async () => {
  let loads = 0
  const loadBotDetail = async (): Promise<RemoteOutcome<BotDetailDto>> => {
    loads += 1
    return ok(loads === 1 ? detail() : detail({ rev: 5, name: 'server-name' }))
  }
  let failFirst = true
  const { mount: h, calls } = await mountBot({
    loadBotDetail,
    saveBot: async () => {
      if (failFirst) {
        failFirst = false
        return fail('bots/conflict')
      }
      return ok(detail({ rev: 6, name: 'draft-name' }))
    },
  })
  await h.typeInto(h.q<HTMLInputElement>('[data-bot-name-input]')!, 'draft-name')
  await h.click(h.q('[data-bot-save]')!)
  await act(async () => { await new Promise(resolve => { setTimeout(resolve, 0) }) })
  assert.equal(loads, 2)
  assert.equal(h.q('[data-bot-save-error="bots/conflict"]')?.getAttribute('role'), 'alert')
  assert.match(h.q('[data-bot-save-error="bots/conflict"]')?.textContent ?? '', /版本冲突/)
  assert.equal(h.q<HTMLInputElement>('[data-bot-name-input]')?.value, 'draft-name')
  assert.equal(h.q('[data-bot-save-status]'), null)
  assert.equal(calls.changed, 0)
  assert.equal(calls.saves.length, 1)
  assert.equal(calls.saves[0]?.expectedRev, 3)

  await h.click(h.q('[data-bot-save]')!)
  await act(async () => { await new Promise(resolve => { setTimeout(resolve, 0) }) })
  assert.equal(calls.saves.length, 2)
  assert.equal(calls.saves[1]?.expectedRev, 5)
  assert.notEqual(calls.saves[1]?.requestId, calls.saves[0]?.requestId)
  assert.equal(calls.saves[1]?.patch.name, 'draft-name')
  assert.equal(calls.changed, 1)
  assert.equal(h.q('[data-bot-save-status]')?.textContent, '已保存 Bot 设置')
})

test('Bot save failures map stable codes, keep the draft, and reuse requestId on same-payload retry', async () => {
  const results: Array<RemoteOutcome<BotDetailDto>> = [fail('bots/forbidden'), fail('bots/locked'), ok(detail({ rev: 4, name: 'draft' }))]
  const { mount: h, calls } = await mountBot({
    saveBot: async () => results.shift()!,
  })
  await h.typeInto(h.q<HTMLInputElement>('[data-bot-name-input]')!, 'draft')
  await h.click(h.q('[data-bot-save]')!)
  await act(async () => { await new Promise(resolve => { setTimeout(resolve, 0) }) })
  assert.match(h.q('[data-bot-save-error="bots/forbidden"]')?.textContent ?? '', /没有权限修改 Bot 设置/)
  assert.equal(h.q<HTMLInputElement>('[data-bot-name-input]')?.value, 'draft')
  await h.click(h.q('[data-bot-save]')!)
  await act(async () => { await new Promise(resolve => { setTimeout(resolve, 0) }) })
  assert.match(h.q('[data-bot-save-error="bots/locked"]')?.textContent ?? '', /已锁定/)
  assert.equal(calls.saves[1]?.requestId, calls.saves[0]?.requestId)
  assert.equal(h.q<HTMLInputElement>('[data-bot-name-input]')?.value, 'draft')
  await h.click(h.q('[data-bot-save]')!)
  await act(async () => { await new Promise(resolve => { setTimeout(resolve, 0) }) })
  assert.equal(calls.saves[2]?.requestId, calls.saves[0]?.requestId)
  assert.equal(h.q('[data-bot-save-status]')?.textContent, '已保存 Bot 设置')
  assert.equal(calls.changed, 1)
})

test('Bot settings validate name and model locally without calling updateBot', async () => {
  const { mount: h, calls } = await mountBot()
  const name = h.q<HTMLInputElement>('[data-bot-name-input]')!
  const model = h.q<HTMLInputElement>('[data-bot-model-input]')!
  await h.typeInto(name, '   ')
  await h.click(h.q('[data-bot-save]')!)
  assert.match(h.q('[data-bot-save-error="name-empty"]')?.textContent ?? '', /请输入 Bot 名称/)
  assert.equal(document.activeElement, name)
  await h.typeInto(name, 'x'.repeat(65))
  await h.click(h.q('[data-bot-save]')!)
  assert.match(h.q('[data-bot-save-error="name-too-long"]')?.textContent ?? '', /超过 64/)
  await h.typeInto(name, 'bad\u0007name')
  await h.click(h.q('[data-bot-save]')!)
  assert.match(h.q('[data-bot-save-error="name-control"]')?.textContent ?? '', /控制字符/)
  await h.typeInto(name, 'alpha')
  await h.typeInto(model, 'm'.repeat(257))
  await h.click(h.q('[data-bot-save]')!)
  assert.match(h.q('[data-bot-save-error="model-invalid"]')?.textContent ?? '', /模型标识无效/)
  await h.typeInto(model, 'bad\u0001model')
  await h.click(h.q('[data-bot-save]')!)
  assert.match(h.q('[data-bot-save-error="model-invalid"]')?.textContent ?? '', /模型标识无效/)
  assert.equal(calls.saves.length, 0)
})

test('Bot detail load errors retry; Escape closes and restores focus to opener', async () => {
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
  await act(async () => { await new Promise(resolve => { setTimeout(resolve, 0) }) })
  const errorBox = h.q('[data-bot-state="error"]')!
  assert.equal(errorBox.getAttribute('role'), 'alert')
  assert.match(errorBox.textContent ?? '', /Bot 不存在/)
  assert.match(errorBox.textContent ?? '', /bots\/not-found/)
  await h.click(errorBox.querySelector('[data-bot-retry]')!)
  await act(async () => { await new Promise(resolve => { setTimeout(resolve, 0) }) })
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
  await act(async () => { await new Promise(resolve => { setTimeout(resolve, 0) }) })
  assert.ok(host.q('[data-bot-detail="b1"]') !== null)
  assert.ok(host.q('[data-bot-detail]')?.contains(document.activeElement))
  await host.key(document, 'Escape')
  assert.equal(closed, 1)
  assert.equal(host.q('[data-bot-detail="b1"]'), null)
  assert.equal(document.activeElement, opener)
})

test('Bot detail English copy renders without CJK text', async () => {
  const { mount: h } = await mountBot({
    locale: 'en',
    patch: {
      name: 'alpha', agentPreset: 'matter', agent: 'Matter mode', model: 'deepseek/chat',
      launch: { model: 'deepseek/chat', options: { reasoningEffort: 'high' } },
      permissionMode: 'read-only', soulPreview: 'You are a helpful assistant.', memoryTopicCount: 2,
      skills: [{ name: 'git-workflow', source: 'builtin' }],
      whoCanAsk: [{ kind: 'member', name: 'Alice', source: 'matter' }],
      homeDir: '/tmp/bots/alpha', channelName: 'alpha-channel', channelId: 'ch_1',
    },
  })
  const text = h.container.textContent ?? ''
  assert.equal(/[\u3400-\u9fff]/.test(text), false)
  const attrs = h.qa('[aria-label],[title],[placeholder]').flatMap(el => [
    el.getAttribute('aria-label') ?? '', el.getAttribute('title') ?? '', el.getAttribute('placeholder') ?? '',
  ]).join(' ')
  assert.equal(/[\u3400-\u9fff]/.test(attrs), false)
  assert.equal(h.q('[role="dialog"]')?.getAttribute('aria-label'), 'Bot details & settings')
  assert.equal(h.q('[role="dialog"] h2')?.textContent, 'alpha')
  assert.match(h.q('[data-agent-preset-hint]')?.textContent ?? '', /sessions created later/)
})
