/** Activity detail, question card, and answer flow jsdom tests (S7b). */
import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { useState } from 'react'
import { act } from './client-dom.ts'
import { mountWorkspace, type WorkspaceMount } from './workspace-dom.tsx'
import { ActivityDetailDialog } from '../src/client/workspace/ActivityDetail.tsx'
import { createTranslator, en, zh } from '../src/client/locales.ts'
import type { RemoteOutcome } from '../src/client/bots-store.ts'
import type {
  ActivityDetailDto, ActivityLinkDto, AnswerBlockerRequestDto, BotBlockerAnswerDto, WorkerRunDto,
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
const NOW = 1_700_000_000_000

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => { resolve = res })
  return { promise, resolve }
}

function link(id: string, kind: string, value: string, patch: Partial<ActivityLinkDto> = {}): ActivityLinkDto {
  return { linkId: id, activityId: 'a1', kind, value, createdAt: NOW - 60_000, createdBy: 'bot', ...patch }
}

function workerRun(id: string, patch: Partial<WorkerRunDto> = {}): WorkerRunDto {
  return {
    workerRunId: id, activityId: 'a1', botId: 'b1', adapter: 'dsh-session', status: 'succeeded', attempt: 1,
    finishedAt: NOW - 5 * 60_000, summary: '所有测试通过', ...patch,
  }
}

function humanBlocker(question = '请选择方案', options: readonly string[] | null = ['方案 A', '方案 B']): ActivityDetailDto['blocker'] {
  return {
    kind: 'human',
    question,
    ...(options === null ? {} : { options }),
    askEventId: 'evt-1',
    since: NOW - 4 * 60_000,
  }
}

function detail(patch: Partial<ActivityDetailDto> = {}): ActivityDetailDto {
  return {
    activityId: 'a1',
    displayId: 'ISS-12',
    number: 12,
    issueId: undefined,
    botId: 'b1',
    hostId: 'local',
    title: '准备发布说明',
    status: 'in_progress',
    blocker: null,
    execution: null,
    rev: 3,
    updatedAt: NOW - 30_000,
    ...patch,
  }
}

interface MountedDetail {
  readonly mount: WorkspaceMount
  readonly calls: {
    readonly load: string[]
    readonly runs: string[]
    readonly answers: AnswerBlockerRequestDto[]
    readonly closed: number
    readonly changed: number
    readonly toasts: Array<[string, string | undefined]>
  }
}

async function mountDetail(options: {
  readonly patch?: Partial<ActivityDetailDto>
  readonly loadActivity?: (activityId: string) => Promise<RemoteOutcome<ActivityDetailDto>>
  readonly loadWorkerRuns?: (activityId: string) => Promise<RemoteOutcome<readonly WorkerRunDto[]>>
  readonly answerBlocker?: (request: AnswerBlockerRequestDto) => Promise<RemoteOutcome<ActivityDetailDto>>
  readonly locale?: 'zh' | 'en'
  readonly botNameOf?: (botId: string) => string | undefined
  readonly onClose?: () => void
  readonly onChanged?: () => void
  readonly onToast?: (text: string, tone?: 'success' | 'warning' | 'error') => void
} = {}, mounted?: WorkspaceMount): Promise<MountedDetail> {
  const calls = {
    load: [] as string[], runs: [] as string[], answers: [] as AnswerBlockerRequestDto[],
    closed: 0, changed: 0, toasts: [] as Array<[string, string | undefined]>,
  }
  const t = createTranslator(options.locale === 'en' ? en : zh)
  const loadActivity = options.loadActivity ?? (async (activityId: string) => {
    calls.load.push(activityId)
    return ok(detail(options.patch))
  })
  const element = (
    <ActivityDetailDialog
      activityId="a1"
      t={t}
      now={() => NOW}
      loadActivity={(id) => {
        if (options.loadActivity === undefined) calls.load.push(id)
        return loadActivity(id)
      }}
      loadWorkerRuns={options.loadWorkerRuns === undefined ? undefined : (id) => {
        calls.runs.push(id)
        return options.loadWorkerRuns!(id)
      }}
      answerBlocker={options.answerBlocker === undefined ? undefined : (request) => {
        calls.answers.push(request)
        return options.answerBlocker!(request)
      }}
      botNameOf={options.botNameOf ?? (() => 'alpha')}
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
  const mount = mounted ?? await track(await mountWorkspace(element))
  return { mount, calls }
}

test('unbound human blocker renders detail sections, accepts a choice answer, and disables while submitting', async () => {
  const answer = deferred<RemoteOutcome<ActivityDetailDto>>()
  const { mount: h, calls } = await mountDetail({
    patch: {
      blocker: humanBlocker(),
      description: '检查所有交付物\n补充发布说明',
      execution: { kind: 'plan', sessionId: 's1', treeId: 't1', rootTaskId: 'r1', rollup: 'active', progress: 0.5 },
      links: [link('l1', 'pr', 'https://example.test/pr/42', { label: 'PR #42' })],
      recentEvents: [
        { eventId: 'e1', at: NOW - 2 * 60_000, kind: 'activity/ask', summary: 'bot asked for a decision' },
        { eventId: 'e2', at: NOW - 60_000, kind: 'activity/linked', summary: 'linked PR' },
      ],
    },
    loadWorkerRuns: async () => ok([workerRun('w1')]),
    answerBlocker: () => answer.promise,
  })
  await act(async () => { await new Promise(resolve => { setTimeout(resolve, 0) }) })

  const dialog = h.q('[role="dialog"][aria-modal="true"].dsh-bots-activity-dialog')!
  assert.ok(dialog !== null)
  assert.equal(dialog.getAttribute('tabindex'), '-1')
  assert.ok(dialog.getAttribute('aria-labelledby') !== null)
  assert.equal(h.q('[data-detail-display-id]')?.textContent, 'ISS-12')
  assert.equal(h.q('[data-detail-title]')?.textContent, '准备发布说明')
  assert.equal(h.q('[data-detail-bot="b1"]')?.textContent, 'alpha')
  assert.match(h.q('.dsh-bots-detail-badges')?.textContent ?? '', /进行中/)
  assert.match(h.q('[data-detail-rev="3"]')?.textContent ?? '', /修订 3/)
  assert.equal(h.q('[data-detail-section="description"] .dsh-bots-detail-text')?.textContent, '检查所有交付物\n补充发布说明')
  assert.match(h.q('[data-detail-section="execution"]')?.textContent ?? '', /执行中/)
  const progress = h.q('[data-detail-section="execution"] [role="progressbar"]')!
  assert.equal(progress.getAttribute('aria-valuenow'), '50')
  assert.equal(progress.querySelector('.dsh-bots-progress-label')?.textContent, '50%')
  assert.equal(h.q('[data-link-kind="pr"] .dsh-bots-link-value')?.textContent, 'https://example.test/pr/42')
  assert.deepEqual(h.qa('[data-event-kind]').map(el => el.getAttribute('data-event-kind')), ['activity/ask', 'activity/linked'])
  assert.match(h.q('[data-event-kind="activity/ask"]')?.textContent ?? '', /bot asked for a decision/)
  assert.equal(calls.runs.at(-1), 'a1')
  assert.equal(h.q('[data-worker-run="w1"] [data-worker-run-status="succeeded"]')?.textContent, '成功')
  assert.match(h.q('[data-worker-run="w1"]')?.textContent ?? '', /所有测试通过/)

  // Question card, relative since, options as radio controls, initial focus on the first option.
  assert.equal(h.q('[data-blocker-card="human"] [data-blocker-question]')?.textContent, '请选择方案')
  assert.deepEqual(h.qa('[data-blocker-options] li').map(el => el.textContent), ['方案 A', '方案 B'])
  assert.match(h.q('[data-blocker-since]')?.textContent ?? '', /已等待 4分钟/)
  const radios = h.qa<HTMLInputElement>('[data-blocker-answer-form] input[type="radio"]')
  assert.equal(radios.length, 2)
  assert.equal(document.activeElement, radios[0])
  const submit = h.q<HTMLButtonElement>('[data-blocker-submit]')!
  assert.equal(submit.disabled, true)
  assert.equal(h.q('[data-detail-matter-prompt]'), null)

  await h.click(radios[0]!)
  assert.equal(submit.disabled, false)
  assert.equal(submit.textContent, '提交回答')
  await h.click(submit)
  assert.equal(calls.answers.length, 1)
  const request = calls.answers[0]!
  assert.match(request.requestId, /^req_/)
  assert.equal(request.activityId, 'a1')
  assert.equal(request.expectedRev, 3)
  assert.equal(request.askEventId, 'evt-1')
  assert.deepEqual(request.answer, { kind: 'choice', value: '方案 A' })
  assert.equal(submit.disabled, true)
  assert.equal(submit.textContent, '正在提交…')

  answer.resolve(ok(detail({ rev: 4, blocker: null })))
  await act(async () => { await new Promise(resolve => { setTimeout(resolve, 0) }) })
  assert.equal(h.q('[data-blocker-none]')?.textContent, '无')
  assert.equal(h.q('[data-blocker-answer-form]'), null)
  assert.match(h.q('[data-answer-success]')?.textContent ?? '', /回答已提交/)
  assert.equal(calls.changed, 1)
  assert.deepEqual(calls.toasts.at(-1), ['回答已提交', 'success'])

  await h.click(h.q('[data-detail-close]')!)
  assert.equal(calls.closed, 1)
})

test('text answers keep one idempotent request id across retries and preserve the draft on failure', async () => {
  const results: Array<RemoteOutcome<ActivityDetailDto>> = [fail('bots/not-ready'), ok(detail({ rev: 4, blocker: null }))]
  const { mount: h, calls } = await mountDetail({
    patch: { blocker: humanBlocker('你怎么看？', null) },
    answerBlocker: async () => results.shift()!,
  })
  await act(async () => { await new Promise(resolve => { setTimeout(resolve, 0) }) })
  assert.equal(h.q('[data-blocker-answer-form] fieldset'), null)
  const input = h.q<HTMLInputElement>('[data-blocker-answer-input]')!
  assert.equal(document.activeElement, input)
  const submit = h.q<HTMLButtonElement>('[data-blocker-submit]')!
  assert.equal(submit.disabled, true)

  await h.typeInto(input, '先用方案 B 验证')
  assert.equal(submit.disabled, false)
  await h.click(submit)
  await act(async () => { await new Promise(resolve => { setTimeout(resolve, 0) }) })
  assert.equal(calls.answers.length, 1)
  assert.deepEqual(calls.answers[0]?.answer, { kind: 'text', value: '先用方案 B 验证' })
  assert.equal(h.q('.dsh-bots-dialog-error')?.getAttribute('role'), 'alert')
  assert.equal(h.q('.dsh-bots-dialog-error')?.getAttribute('data-answer-error'), 'bots/not-ready')
  assert.match(h.q('.dsh-bots-dialog-error')?.textContent ?? '', /Bots 服务尚未就绪/)
  assert.equal(input.value, '先用方案 B 验证')
  assert.equal(submit.disabled, false)
  assert.equal(calls.changed, 0)

  await h.click(submit)
  await act(async () => { await new Promise(resolve => { setTimeout(resolve, 0) }) })
  assert.equal(calls.answers.length, 2)
  assert.equal(calls.answers[1]?.requestId, calls.answers[0]?.requestId, 'same payload retry reuses requestId')
  assert.equal(h.q('[data-blocker-none]')?.textContent, '无')
  assert.equal(calls.changed, 1)
})

test('bots/conflict re-reads the Activity, keeps the draft, and next submit uses the new revision', async () => {
  let loadCount = 0
  const loadActivity = async (): Promise<RemoteOutcome<ActivityDetailDto>> => {
    loadCount += 1
    return ok(loadCount === 1
      ? detail({ rev: 3, blocker: humanBlocker('选哪个？', ['A', 'B']) })
      : detail({ rev: 4, blocker: { kind: 'human', question: '选哪个？（已更新）', options: ['A', 'B'], askEventId: 'evt-1', since: NOW - 60_000 } }))
  }
  const results: Array<RemoteOutcome<ActivityDetailDto>> = [
    fail('bots/conflict'),
    ok(detail({ rev: 5, blocker: null })),
  ]
  const { mount: h, calls } = await mountDetail({
    loadActivity,
    answerBlocker: async () => results.shift()!,
  })
  await act(async () => { await new Promise(resolve => { setTimeout(resolve, 0) }) })
  assert.equal(loadCount, 1)
  assert.equal(h.q('[data-detail-rev="3"]')?.textContent, '修订 3')

  await h.typeInto(h.q<HTMLInputElement>('[data-blocker-answer-input]')!, '保留的草稿')
  await h.click(h.q('[data-blocker-submit]')!)
  await act(async () => { await new Promise(resolve => { setTimeout(resolve, 0) }) })
  assert.equal(loadCount, 2)
  assert.equal(calls.answers.length, 1)
  assert.equal(calls.answers[0]?.expectedRev, 3)
  assert.equal(h.q('[data-detail-rev="4"]')?.textContent, '修订 4')
  assert.equal(h.q('[data-blocker-question]')?.textContent, '选哪个？（已更新）')
  assert.equal(h.q<HTMLInputElement>('[data-blocker-answer-input]')!.value, '保留的草稿')
  assert.equal(h.q('[data-answer-error="bots/conflict"]')?.getAttribute('role'), 'alert')
  assert.match(h.q('[data-answer-error="bots/conflict"]')?.textContent ?? '', /版本冲突/)
  assert.equal(calls.changed, 0)

  await h.click(h.q('[data-blocker-submit]')!)
  await act(async () => { await new Promise(resolve => { setTimeout(resolve, 0) }) })
  assert.equal(calls.answers.length, 2)
  assert.equal(calls.answers[1]?.expectedRev, 4)
  assert.notEqual(calls.answers[1]?.requestId, calls.answers[0]?.requestId)
  assert.equal(h.q('[data-blocker-none]')?.textContent, '无')
  assert.equal(calls.changed, 1)
})

test('bound human blockers show the Matter reply prompt without any input and blocker-in-matter hides the form', async () => {
  const bound = detail({
    issueId: 'ISS-7',
    displayId: 'ISS-7',
    blocker: humanBlocker(),
    matter: { issueId: 'ISS-7', stale: true, bindingState: 'trashed' },
  })
  const copied: string[] = []
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: async (value: string) => { copied.push(value) } },
  })
  const first = await mountDetail({ patch: bound })
  await act(async () => { await new Promise(resolve => { setTimeout(resolve, 0) }) })
  assert.equal(first.mount.q('[data-blocker-answer-form]'), null)
  assert.equal(first.mount.q('[data-blocker-answer-input]'), null)
  assert.equal(first.mount.q('[data-blocker-submit]'), null)
  assert.equal(first.mount.qa('input, textarea').length, 0)
  assert.equal(first.mount.q('[data-detail-matter-prompt]')?.getAttribute('data-detail-matter-prompt'), '')
  assert.match(first.mount.q('.dsh-bots-matter-prompt-head')?.textContent ?? '', /去 Matter 回复/)
  assert.match(first.mount.q('.dsh-bots-matter-prompt')?.textContent ?? '', /问题已作为评论投影到 Matter/)
  assert.equal(first.mount.q('[data-detail-matter-issue="ISS-7"]')?.textContent, 'Matter 工单 ISS-7')
  assert.equal(first.mount.q('[data-matter-binding="bound"]')?.textContent, '已绑定 Matter 工单 ISS-7')
  assert.equal(first.mount.q('[data-matter-stale]')?.getAttribute('role'), 'status')
  assert.equal(first.mount.q('[data-matter-trashed]')?.getAttribute('role'), 'status')
  await first.mount.click(first.mount.q('.dsh-bots-copy-button')!)
  await act(async () => { await new Promise(resolve => { setTimeout(resolve, 0) }) })
  assert.deepEqual(copied, ['ISS-7'])
  assert.deepEqual(first.calls.toasts.at(-1), ['已复制工单号 ISS-7', 'success'])
  assert.equal(first.calls.answers.length, 0)
  await first.mount.unmount()
  handles.splice(handles.indexOf(first.mount), 1)

  // Initially unbound, but answerBlocker reports the race with Matter: refresh to the bound detail, then show Matter prompt.
  let loadCount = 0
  const second = await mountDetail({
    loadActivity: async () => {
      loadCount += 1
      return ok(loadCount === 1
        ? detail({ rev: 2, blocker: humanBlocker() })
        : detail({ rev: 3, blocker: humanBlocker(), issueId: 'ISS-9', displayId: 'ISS-9', matter: { issueId: 'ISS-9', stale: false, bindingState: 'active' } }))
    },
    answerBlocker: async () => fail('bots/blocker-in-matter'),
  })
  await act(async () => { await new Promise(resolve => { setTimeout(resolve, 0) }) })
  assert.ok(second.mount.q('[data-blocker-answer-form]') !== null)
  await second.mount.typeInto(second.mount.q<HTMLInputElement>('[data-blocker-answer-input]')!, '回答')
  await second.mount.click(second.mount.q('[data-blocker-submit]')!)
  await act(async () => { await new Promise(resolve => { setTimeout(resolve, 0) }) })
  assert.equal(loadCount, 2)
  assert.equal(second.mount.q('[data-blocker-answer-form]'), null)
  assert.equal(second.mount.qa('[data-blocker-answer-form] input, [data-blocker-submit]').length, 0)
  assert.equal(second.mount.q('[data-detail-matter-issue="ISS-9"]')?.textContent, 'Matter 工单 ISS-9')
  const alert = second.mount.q('[data-answer-error="bots/blocker-in-matter"]')!
  assert.equal(alert.getAttribute('role'), 'alert')
  assert.match(alert.textContent ?? '', /ISS-9/)
  assert.equal(second.calls.changed, 0)
})

test('external blockers, missing fields, missing askEventId, and missing Matter binding stay explicit', async () => {
  const external = await mountDetail({
    patch: {
      blocker: { kind: 'external', reason: '等待 CI 完成', wakeRef: 'ci:run-9', since: NOW - 60_000 },
    },
    loadWorkerRuns: async () => ok([]),
  })
  await act(async () => { await new Promise(resolve => { setTimeout(resolve, 0) }) })
  assert.equal(external.mount.q('[data-blocker-reason]')?.textContent, '等待 CI 完成')
  assert.equal(external.mount.qa('[data-blocker-answer-form]').length, 0)
  assert.equal(external.mount.q('[data-detail-section="description"]'), null)
  assert.equal(external.mount.q('[data-detail-section="links"]'), null)
  assert.equal(external.mount.q('[data-detail-section="events"]'), null)
  assert.equal(external.mount.q('[data-detail-section="workers"]'), null)
  assert.equal(external.mount.q('[data-matter-binding="unbound"]')?.textContent, '未绑定 Matter')
  await external.mount.unmount()
  handles.splice(handles.indexOf(external.mount), 1)

  // A human blocker without askEventId cannot be submitted here.
  const noAsk = await mountDetail({
    patch: { blocker: { kind: 'human', question: '问题', since: NOW - 60_000 } },
    answerBlocker: async () => fail('bots/not-ready'),
  })
  await act(async () => { await new Promise(resolve => { setTimeout(resolve, 0) }) })
  assert.equal(noAsk.mount.q('[data-blocker-answer-form]'), null)
  assert.equal(noAsk.mount.qa('.dsh-bots-dialog-error[role="alert"]').some(el => /缺少回答标识/.test(el.textContent ?? '')), true)

  // No blocker renders None.
  const none = await mountDetail({ patch: { blocker: null } })
  await act(async () => { await new Promise(resolve => { setTimeout(resolve, 0) }) })
  assert.equal(none.mount.q('[data-blocker-none]')?.textContent, '无')
})

test('Activity detail load errors offer retry, and Escape closes the modal restoring focus to the opener', async () => {
  let attempts = 0
  const h = await track(await mountWorkspace(<ActivityDetailDialog
    activityId="a1"
    t={createTranslator(zh)}
    now={() => NOW}
    loadActivity={async () => {
      attempts += 1
      if (attempts === 1) return fail('bots/not-found')
      return ok(detail({ blocker: null }))
    }}
    onClose={() => {}}
  />))
  await act(async () => { await new Promise(resolve => { setTimeout(resolve, 0) }) })
  const errorBox = h.q('[data-activity-state="error"]')!
  assert.equal(errorBox.getAttribute('role'), 'alert')
  assert.match(errorBox.textContent ?? '', /活动不存在或已被删除/)
  assert.match(errorBox.textContent ?? '', /bots\/not-found/)
  await h.click(errorBox.querySelector('.dsh-bots-retry')!)
  await act(async () => { await new Promise(resolve => { setTimeout(resolve, 0) }) })
  assert.equal(attempts, 2)
  assert.ok(h.q('[data-activity-state="ready"]') !== null)

  // Focus trap / Escape / focus restore through a small host toggling the dialog.
  let closedCount = 0
  function Host() {
    const [open, setOpen] = useState(false)
    return (
      <div>
        <button type="button" data-opener="" onClick={() => { setOpen(true) }}>Open detail</button>
        {open && (
          <ActivityDetailDialog
            activityId="a1"
            t={createTranslator(zh)}
            now={() => NOW}
            loadActivity={async () => ok(detail({ blocker: humanBlocker('Q', ['A', 'B']) }))}
            onClose={() => { closedCount += 1; setOpen(false) }}
          />
        )}
      </div>
    )
  }
  await h.unmount()
  handles.splice(handles.indexOf(h), 1)
  const host = await mountWorkspace(<Host />)
  handles.push(host)
  const opener = host.q('[data-opener]')!
  opener.focus()
  await host.click(opener)
  await act(async () => { await new Promise(resolve => { setTimeout(resolve, 0) }) })
  assert.ok(host.q('[data-activity-dialog="a1"]') !== null)
  assert.ok(host.q('[data-activity-dialog]')?.contains(document.activeElement))
  const first = host.qa<HTMLElement>('[data-activity-dialog] button:not(:disabled), [data-activity-dialog] input:not(:disabled), [data-activity-dialog] [tabindex="0"]')[0]!
  const last = host.qa<HTMLElement>('[data-activity-dialog] button:not(:disabled), [data-activity-dialog] input:not(:disabled), [data-activity-dialog] [tabindex="0"]').at(-1)!
  last.focus()
  await host.key(last, 'Tab')
  assert.equal(document.activeElement, first)
  await host.key(document, 'Escape')
  assert.equal(closedCount, 1)
  assert.equal(host.q('[data-activity-dialog="a1"]'), null)
  assert.equal(document.activeElement, opener)
})

test('Activity detail English copy renders without CJK text', async () => {
  const h = await track(await mountWorkspace(<ActivityDetailDialog
    activityId="a1"
    t={createTranslator(en)}
    now={() => NOW}
    loadActivity={async () => ok(detail({
      title: 'Release notes',
      displayId: 'ISS-12',
      blocker: { kind: 'human', question: 'Pick one', options: ['A', 'B'], askEventId: 'evt-en', since: NOW - 60_000 },
      description: 'Check deliverables',
      links: [link('l1', 'pr', 'https://example.test/pr/1')],
      recentEvents: [{ eventId: 'e1', at: NOW - 60_000, kind: 'activity/ask', summary: 'asked' }],
    }))}
    loadWorkerRuns={async () => ok([workerRun('w1', { summary: 'tests green' })])}
    answerBlocker={async () => fail('bots/not-ready')}
    botNameOf={() => 'alpha'}
    onClose={() => {}}
  />))
  await act(async () => { await new Promise(resolve => { setTimeout(resolve, 0) }) })
  const text = h.container.textContent ?? ''
  assert.equal(/[\u3400-\u9fff]/.test(text), false)
  const attrs = h.qa('[aria-label],[title],[placeholder]').flatMap(el => [
    el.getAttribute('aria-label') ?? '', el.getAttribute('title') ?? '', el.getAttribute('placeholder') ?? '',
  ]).join(' ')
  assert.equal(/[\u3400-\u9fff]/.test(attrs), false)
  assert.match(h.q('.dsh-bots-dialog-title')?.textContent ?? '', /Activity details/)
  assert.match(h.q('[data-blocker-since]')?.textContent ?? '', /Waiting 1m/)
})

// Keep the BotBlockerAnswerDto import exercised for type compatibility with the request contract.
const _answerShape: BotBlockerAnswerDto = { kind: 'text', value: 'ok' }
void _answerShape
