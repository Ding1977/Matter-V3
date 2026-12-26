import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { test } from 'node:test'
import type { RemoteInvocation } from '@deepseek-ai/dsh-typert-protocol'
import { BotAutomations, installAutomationWebhookRoute, type AutomationWebServerLike, type ScheduleServiceLike } from '../src/host/automations.ts'
import { BotAdminService } from '../src/host/remote.ts'
import { BotTransition } from '../src/host/transition.ts'
import type { ActivitySidecarRecord } from '../src/host/activity.ts'
import { createWakeEnv, type WakeEnv } from './wake-support.ts'
import { provide, settle } from './support.ts'

const WEBHOOK_TOKEN = 'fake-webhook-token-DO-NOT-LEAK'

interface FakeScheduleTask {
  id: string
  title: string
  prompt: string
  timing: unknown
  target?: { readonly kind: 'session'; readonly sessionId: string }
  status: 'active' | 'paused' | 'ended'
  updatedAt: string
  lastDelivery?: { readonly messageId: string; readonly scheduledAt: string; readonly deliveredAt: string; readonly targetSessionId: string }
  history: Array<{ readonly messageId: string; readonly scheduledAt: string; readonly deliveredAt: string; readonly targetSessionId: string }>
}

/** In-memory ctx.schedule fake matching the installed 0.4.0-alpha.1 service surface. */
class FakeSchedule implements ScheduleServiceLike {
  readonly tasks = new Map<string, FakeScheduleTask>()
  readonly calls: Array<{ readonly method: string; readonly request: Record<string, unknown> }> = []
  private nextId = 0
  private revision = 0
  private messageSeq = 0

  private stamp(): string {
    this.revision += 1
    return `2026-12-26T00:00:${String(this.revision).padStart(2, '0')}.000Z`
  }

  private entry(task: FakeScheduleTask): Record<string, unknown> {
    return {
      id: task.id,
      title: task.title,
      prompt: task.prompt,
      timing: task.timing,
      target: task.target,
      status: task.status,
      updatedAt: task.updatedAt,
      ...(task.lastDelivery === undefined ? {} : { lastDelivery: task.lastDelivery }),
    }
  }

  async create(request: Record<string, unknown>): Promise<unknown> {
    this.calls.push({ method: 'create', request })
    this.nextId += 1
    const id = `schedule-${String(this.nextId)}`
    const task: FakeScheduleTask = {
      id,
      title: String(request.title ?? ''),
      prompt: String(request.prompt ?? ''),
      timing: request.timing,
      ...(request.target === undefined ? {} : { target: request.target as FakeScheduleTask['target'] }),
      status: 'active',
      updatedAt: this.stamp(),
      history: [],
    }
    this.tasks.set(id, task)
    return this.entry(task)
  }

  async edit(request: Record<string, unknown>): Promise<unknown> {
    this.calls.push({ method: 'edit', request })
    const id = String(request.id ?? '')
    const task = this.tasks.get(id)
    if (task === undefined) return { id, code: 'schedule_not_found' }
    if (typeof request.expectedUpdatedAt === 'string' && request.expectedUpdatedAt !== task.updatedAt) return { id, code: 'schedule_conflict' }
    if (request.action === 'delete') {
      this.tasks.delete(id)
      return { id, deleted: true }
    }
    const patch = (request.patch ?? {}) as Record<string, unknown>
    if (typeof patch.title === 'string') task.title = patch.title
    if (typeof patch.prompt === 'string') task.prompt = patch.prompt
    if (patch.timing !== undefined) task.timing = patch.timing
    if (patch.target !== undefined) task.target = patch.target as FakeScheduleTask['target']
    if (patch.active === false) task.status = 'paused'
    if (patch.active === true) task.status = 'active'
    task.updatedAt = this.stamp()
    return this.entry(task)
  }

  async run(request: Record<string, unknown>): Promise<unknown> {
    this.calls.push({ method: 'run', request })
    const id = String(request.id ?? '')
    const task = this.tasks.get(id)
    if (task === undefined) return { id, code: 'schedule_not_found' }
    this.deliver(id)
    return this.entry(task)
  }

  /** Simulate the Host delivering one scheduled occurrence. */
  deliver(id: string): void {
    const task = this.tasks.get(id)
    if (task === undefined) throw new Error(`missing fake schedule task ${id}`)
    this.messageSeq += 1
    const record = {
      messageId: `msg-${String(this.messageSeq)}`,
      scheduledAt: `2026-12-26T01:00:${String(this.messageSeq).padStart(2, '0')}.000Z`,
      deliveredAt: `2026-12-26T01:00:${String(this.messageSeq).padStart(2, '0')}.000Z`,
      targetSessionId: task.target?.sessionId ?? 'session-missing',
    }
    task.history.push(record)
    task.lastDelivery = record
    if (task.timing !== undefined && (task.timing as { kind?: string }).kind === 'at') task.status = 'ended'
  }

  async view(request: Record<string, unknown>): Promise<unknown> {
    this.calls.push({ method: 'view', request })
    const id = String(request.id ?? '')
    const task = this.tasks.get(id)
    return task === undefined ? { id, code: 'schedule_not_found' } : this.entry(task)
  }

  async history(request: Record<string, unknown>): Promise<unknown> {
    this.calls.push({ method: 'history', request })
    const id = String(request.id ?? '')
    const task = this.tasks.get(id)
    if (task === undefined) return { id, code: 'schedule_not_found' }
    const limit = typeof request.limit === 'number' ? request.limit : 20
    return {
      id,
      records: [...task.history].reverse().slice(0, limit),
      earlierRecordsUnavailable: false,
      earlierRecordsPruned: false,
      retention: { days: 30, records: 200 },
    }
  }
}

interface AutomationEnv {
  readonly env: WakeEnv
  readonly automations: BotAutomations
  readonly schedule: FakeSchedule
  readonly logs: string[]
  dispose(): Promise<void>
}

async function createAutomationEnv(options: { readonly schedule?: boolean; readonly webhookToken?: string | undefined } = {}): Promise<AutomationEnv> {
  const env = await createWakeEnv({ withSchedule: false })
  const schedule = new FakeSchedule()
  if (options.schedule !== false) provide(env.ctx, 'schedule', schedule)
  const logs: string[] = []
  const automations = new BotAutomations({
    ctx: env.ctx,
    ready: Promise.resolve(env.domain),
    now: () => env.clock.value,
    config: env.config,
    queue: env.queue,
    activity: env.activity,
    wake: env.wake,
    scheduler: env.scheduler,
    enableCleanupTimer: false,
    resolveCredential: async (ref: string) => {
      if (ref !== env.config.automations.webhookCredentialRef) return undefined
      return 'webhookToken' in options ? options.webhookToken : WEBHOOK_TOKEN
    },
    getBot: async (botId: string) => {
      const row = env.domain.table('bots').get(botId)
      if (row === undefined) return undefined
      return {
        id: row.id,
        ...(typeof row.homeSessionId === 'string' ? { homeSessionId: row.homeSessionId } : {}),
        ...(typeof row.archivedAt === 'number' ? { archivedAt: row.archivedAt } : {}),
        ...(typeof row.agentPreset === 'string' ? { agentPreset: row.agentPreset } : {}),
      }
    },
    logger: { info(message: string) { logs.push(message) }, warn(message: string) { logs.push(message) }, debug(message: string) { logs.push(message) } },
  })
  return {
    env,
    automations,
    schedule,
    logs,
    async dispose(): Promise<void> {
      automations.dispose()
      await env.dispose()
    },
  }
}

function request(method: string, headers: Record<string, string | undefined>, body?: string): IncomingMessage {
  const stream = Readable.from(body === undefined ? [] : [Buffer.from(body, 'utf8')])
  return Object.assign(stream, { method, headers, url: '/api/dsh-bots/automations/events' }) as unknown as IncomingMessage
}

function response(): { readonly res: ServerResponse; readonly result: () => { readonly status: number; readonly body: Record<string, unknown> } } {
  let status = 0
  let bodyText = ''
  let resolveDone!: () => void
  const done = new Promise<void>((resolve) => { resolveDone = resolve })
  const res = {
    setHeader() { return res },
    writeHead(nextStatus: number) { status = nextStatus; return res },
    end(chunk?: string | Buffer) {
      bodyText += chunk === undefined ? '' : String(chunk)
      resolveDone()
      return res
    },
  } as unknown as ServerResponse
  return {
    res,
    result: () => {
      void done
      return { status, body: bodyText.length > 0 ? JSON.parse(bodyText) as Record<string, unknown> : {} }
    },
  }
}

async function postRoute(handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>, headers: Record<string, string | undefined>, body: string): Promise<{ status: number; body: Record<string, unknown> }> {
  let status = 0
  let bodyText = ''
  let resolveDone!: () => void
  const done = new Promise<void>((resolve) => { resolveDone = resolve })
  const res = {
    setHeader() { return res },
    writeHead(nextStatus: number) { status = nextStatus; return res },
    end(chunk?: string | Buffer) {
      bodyText += chunk === undefined ? '' : String(chunk)
      resolveDone()
      return res
    },
  } as unknown as ServerResponse
  await handler(request('POST', headers, body), res)
  await done
  return { status, body: bodyText.length > 0 ? JSON.parse(bodyText) as Record<string, unknown> : {} }
}

test('Automations schedule lifecycle: create registers ctx.schedule, idempotency, rev lock, runs, sync and delete', async () => {
  const { env, automations, schedule, dispose } = await createAutomationEnv()
  try {
    const sessionId = await env.seedBot('bot_1')
    const req = {
      requestId: 'auto-create-1',
      botId: 'bot_1',
      title: 'Morning triage',
      prompt: 'Review open issues and summarize blockers',
      trigger: { kind: 'schedule' as const, timing: { kind: 'cron' as const, cron: { expression: '0 9 * * *', time_zone: 'Asia/Shanghai' } } },
    }
    const created = await automations.createAutomation(req)
    assert.equal(created.botId, 'bot_1')
    assert.equal(created.title, 'Morning triage')
    assert.equal(created.trigger.kind, 'schedule')
    assert.equal(created.enabled, true)
    assert.equal(created.scheduleId, 'schedule-1')
    assert.equal(created.targetSessionId, sessionId)
    assert.equal(created.scheduleAvailable, true)
    assert.equal(created.degradedReason, undefined)
    assert.equal(created.rev, 1)
    const createCall = schedule.calls.find(call => call.method === 'create')
    assert.deepEqual(createCall?.request, {
      title: 'Morning triage',
      prompt: 'Review open issues and summarize blockers',
      timing: { kind: 'cron', cron: { expression: '0 9 * * *', time_zone: 'Asia/Shanghai' } },
      target: { kind: 'session', sessionId },
    })

    const replayed = await automations.createAutomation(req)
    assert.equal(replayed.automationId, created.automationId)
    assert.equal(schedule.calls.filter(call => call.method === 'create').length, 1, 'requestId replay does not create a second schedule')
    await assert.rejects(automations.createAutomation({ ...req, title: 'Different title' }), (error: unknown) => {
      assert.equal((error as { code?: unknown }).code, 'bots/conflict')
      return true
    })

    const paused = await automations.updateAutomation({
      requestId: 'auto-pause-1',
      automationId: created.automationId,
      expectedRev: 1,
      patch: { title: 'Morning triage v2', enabled: false },
    })
    assert.equal(paused.rev, 2)
    assert.equal(paused.enabled, false)
    assert.equal(paused.title, 'Morning triage v2')
    const pauseEdit = schedule.calls.filter(call => call.method === 'edit').at(-1)
    assert.equal(pauseEdit?.request.action, 'update')
    assert.equal((pauseEdit?.request.patch as { active?: boolean }).active, false)
    assert.equal((pauseEdit?.request.patch as { title?: string }).title, 'Morning triage v2')

    await assert.rejects(automations.updateAutomation({
      requestId: 'auto-pause-stale',
      automationId: created.automationId,
      expectedRev: 1,
      patch: { enabled: true },
    }), (error: unknown) => {
      assert.equal((error as { code?: unknown }).code, 'bots/conflict')
      assert.equal((error as { details?: { rev?: number } }).details?.rev, 2)
      return true
    })

    const resumed = await automations.updateAutomation({
      requestId: 'auto-resume-1',
      automationId: created.automationId,
      expectedRev: 2,
      patch: { enabled: true },
    })
    assert.equal(resumed.rev, 3)
    const resumeEdit = schedule.calls.filter(call => call.method === 'edit').at(-1)
    assert.equal((resumeEdit?.request.patch as { active?: boolean }).active, true)

    const manualRun = await automations.runAutomation({ requestId: 'auto-run-1', automationId: created.automationId })
    assert.equal(manualRun.trigger, 'manual')
    assert.equal(manualRun.status, 'delivered')
    assert.ok(manualRun.scheduleMessageId?.startsWith('msg-'))
    const manualReplay = await automations.runAutomation({ requestId: 'auto-run-1', automationId: created.automationId })
    assert.equal(manualReplay.runId, manualRun.runId)
    assert.equal(schedule.calls.filter(call => call.method === 'run').length, 1)

    // A Host schedule delivery is recorded once even when history is read repeatedly.
    schedule.deliver(created.scheduleId as string)
    const runs = await automations.listAutomationRuns({ automationId: created.automationId })
    assert.equal(runs.length, 2)
    assert.equal(runs[0]?.trigger, 'schedule')
    assert.equal(runs[0]?.status, 'delivered')
    assert.ok(runs[0]?.scheduleMessageId?.startsWith('msg-'))
    assert.equal(runs.some(run => run.runId === manualRun.runId), true)
    const repeated = await automations.listAutomationRuns({ automationId: created.automationId })
    assert.equal(repeated.length, 2)
    const listed = await automations.listAutomations({ botId: 'bot_1' })
    assert.equal(listed.length, 1)
    assert.equal(listed[0]?.lastRunStatus, 'delivered')

    const detail = await automations.getAutomation(created.automationId)
    assert.equal(detail.recentRuns?.length, 2)
    assert.equal(JSON.stringify(detail).includes('Review open issues and summarize blockers'), true, 'owner DTO carries the configured prompt')

    const deleted = await automations.deleteAutomation({
      requestId: 'auto-delete-1',
      automationId: created.automationId,
      expectedRev: 3,
    })
    assert.deepEqual(deleted, { automationId: created.automationId, deleted: true })
    const deleteCall = schedule.calls.filter(call => call.method === 'edit').at(-1)
    assert.equal(deleteCall?.request.action, 'delete')
    await assert.rejects(automations.getAutomation(created.automationId), (error: unknown) => {
      assert.equal((error as { code?: unknown }).code, 'bots/not-found')
      return true
    })
  } finally {
    await dispose()
  }
})

test('Automations degrade cleanly when ctx.schedule is unavailable or the Home session is missing', async () => {
  const { env, automations, dispose } = await createAutomationEnv({ schedule: false })
  try {
    await env.seedBot('bot_1')
    const created = await automations.createAutomation({
      requestId: 'degraded-create',
      botId: 'bot_1',
      title: 'Degraded schedule',
      prompt: 'Run later',
      trigger: { kind: 'schedule', timing: { kind: 'at', at: '2026-12-27T09:00:00.000Z' } },
    })
    assert.equal(created.scheduleId, undefined)
    assert.equal(created.scheduleAvailable, false)
    assert.equal(created.degradedReason, 'schedule-unavailable')
    assert.equal(created.enabled, true)
    await assert.rejects(automations.runAutomation({ requestId: 'degraded-run', automationId: created.automationId }), (error: unknown) => {
      assert.equal((error as { code?: unknown }).code, 'bots/not-ready')
      assert.equal((error as { details?: { reason?: string } }).details?.reason, 'schedule-unavailable')
      return true
    })
    const listed = await automations.listAutomations()
    assert.equal(listed[0]?.degradedReason, 'schedule-unavailable')
    const deleted = await automations.deleteAutomation({ requestId: 'degraded-delete', automationId: created.automationId })
    assert.equal(deleted.deleted, true)

    // Bot without a ready Home session is refused explicitly for scheduled automations.
    const { env: env2, automations: automations2, dispose: dispose2 } = await createAutomationEnv({ schedule: true })
    try {
      await env2.seedBot('bot_no_home', { homeSessionId: null as never })
      const dbRow = env2.domain.table('bots').get('bot_no_home')
      if (dbRow !== undefined) await env2.domain.table('bots').put('bot_no_home', { ...dbRow, homeSessionId: undefined } as never)
      await assert.rejects(automations2.createAutomation({
        requestId: 'no-home',
        botId: 'bot_no_home',
        title: 'Needs Home',
        prompt: 'Run',
        trigger: { kind: 'schedule', timing: { kind: 'at', at: '2026-12-27T09:00:00.000Z' } },
      }), (error: unknown) => {
        assert.equal((error as { code?: unknown }).code, 'bots/not-ready')
        assert.equal((error as { details?: { reason?: string } }).details?.reason, 'home-session-missing')
        return true
      })
    } finally {
      await dispose2()
    }
  } finally {
    await dispose()
  }
})

test('Automations webhook lifecycle: WHK subscription, activity link, HTTP auth/filter, idempotent ingress and run-now', async () => {
  const { env, automations, logs, dispose } = await createAutomationEnv({ webhookToken: WEBHOOK_TOKEN })
  let route: Parameters<AutomationWebServerLike['register']>[0] | undefined
  try {
    provide(env.ctx, 'webServer', {
      register(definition: Parameters<AutomationWebServerLike['register']>[0]) {
        route = definition
        return () => { route = undefined }
      },
    } satisfies AutomationWebServerLike)
    await env.seedBot('bot_1')
    const activity = await env.registerActivity({ title: 'Webhook target' }, 'bot_1')
    installAutomationWebhookRoute(env.ctx, automations)
    await settle()
    assert.equal(route?.kind, 'exact')
    assert.equal(route?.path, '/api/dsh-bots/automations/events')
    assert.equal(route?.auth, 'anonymous')

    const created = await automations.createAutomation({
      requestId: 'hook-create',
      botId: 'bot_1',
      title: 'Issue hook',
      prompt: 'Inspect the created issue summary and update the Activity',
      trigger: { kind: 'webhook', events: ['issue/created'] },
      activityId: activity.activityId,
    })
    assert.equal(created.trigger.kind, 'webhook')
    assert.equal(created.webhookSubscriptionId, 'WHK-1')
    assert.equal(created.webhookEndpoint, '/api/dsh-bots/automations/events')
    assert.equal(created.degradedReason, undefined)
    const links = await env.activity.listLinks(activity.activityId)
    assert.ok(links.some(link => link.kind === 'automation' && link.value === `automation:${created.automationId}`))

    const unauthorized = await postRoute(route!.handler, {}, JSON.stringify({ subscriptionId: 'WHK-1', eventSeq: '1' }))
    assert.equal(unauthorized.status, 401)
    const wrongToken = await postRoute(route!.handler, { authorization: 'Bearer wrong' }, JSON.stringify({ subscriptionId: 'WHK-1', eventSeq: '1' }))
    assert.equal(wrongToken.status, 401)
    const invalidJson = await postRoute(route!.handler, { authorization: `Bearer ${WEBHOOK_TOKEN}` }, 'not-json')
    assert.equal(invalidJson.status, 400)
    const badMethod = await postRoute(route!.handler, { authorization: `Bearer ${WEBHOOK_TOKEN}` }, '')
    void badMethod

    const eventBody = JSON.stringify({ subscriptionId: 'WHK-1', eventSeq: '7', eventType: 'issue/created', summary: 'Issue ISS-12 created' })
    const first = await postRoute(route!.handler, { authorization: `Bearer ${WEBHOOK_TOKEN}` }, eventBody)
    assert.equal(first.status, 200)
    assert.equal(first.body.ok, true)
    const run = first.body.run as Record<string, unknown>
    assert.equal(run.trigger, 'webhook')
    assert.equal(run.status, 'triggered')
    assert.equal(run.subscriptionId, 'WHK-1')
    assert.equal(run.eventSeq, '7')
    assert.equal(JSON.stringify(run).includes('Inspect the created issue summary'), false, 'run history never carries the prompt/body')
    const outboxAfterFirst = env.outbox()
    assert.equal(outboxAfterFirst.length, 1)
    assert.equal(outboxAfterFirst[0]?.idempotencyKey, 'WHK-1:7')
    assert.equal(outboxAfterFirst[0]?.digestItem.idempotencyKey, 'WHK-1:7')
    assert.equal(outboxAfterFirst[0]?.digestItem.fact.includes('Issue ISS-12 created'), true)
    assert.equal(outboxAfterFirst[0]?.digestItem.fact.includes(WEBHOOK_TOKEN), false)

    const replay = await postRoute(route!.handler, { authorization: `Bearer ${WEBHOOK_TOKEN}` }, eventBody)
    assert.equal(replay.status, 200)
    assert.equal((replay.body.run as Record<string, unknown>).runId, run.runId)
    assert.equal(env.outbox().length, 1, 'duplicate <subscriptionId>:<eventSeq> is idempotent')

    const filtered = await postRoute(route!.handler, {
      authorization: `Bearer ${WEBHOOK_TOKEN}`,
    }, JSON.stringify({ subscriptionId: 'WHK-1', eventSeq: '8', eventType: 'comment/created', summary: 'ignored' }))
    assert.equal(filtered.status, 200)
    assert.equal((filtered.body.run as Record<string, unknown>).status, 'skipped')
    assert.equal(env.outbox().length, 1, 'unsubscribed event type does not enqueue wake')

    const unknownSubscription = await postRoute(route!.handler, {
      authorization: `Bearer ${WEBHOOK_TOKEN}`,
    }, JSON.stringify({ subscriptionId: 'WHK-404', eventSeq: '1' }))
    assert.equal(unknownSubscription.status, 404)

    // Paused webhook records a skipped run without a wake.
    const paused = await automations.updateAutomation({
      requestId: 'hook-pause',
      automationId: created.automationId,
      expectedRev: 1,
      patch: { enabled: false },
    })
    assert.equal(paused.enabled, false)
    const skipped = await automations.handleWebhookEvent({ subscriptionId: 'WHK-1', eventSeq: '9', eventType: 'issue/created', summary: 'paused' })
    assert.equal(skipped.status, 'skipped')
    assert.equal(env.outbox().length, 1)

    // Manual run-now for a webhook automation enqueues one bounded wake idempotently.
    const manual = await automations.runAutomation({ requestId: 'hook-run-1', automationId: created.automationId })
    assert.equal(manual.trigger, 'manual')
    assert.equal(manual.status, 'triggered')
    const manualReplay = await automations.runAutomation({ requestId: 'hook-run-1', automationId: created.automationId })
    assert.equal(manualReplay.runId, manual.runId)
    assert.equal(env.outbox().length, 2)
    assert.equal(env.outbox()[1]?.idempotencyKey, `automation:${created.automationId}:run:hook-run-1`)

    const deleted = await automations.deleteAutomation({ requestId: 'hook-delete', automationId: created.automationId, expectedRev: paused.rev })
    assert.equal(deleted.deleted, true)
    assert.equal((await env.activity.listLinks(activity.activityId)).some(link => link.kind === 'automation'), false)
    assert.equal(logs.some(line => line.includes(WEBHOOK_TOKEN)), false)
  } finally {
    await dispose()
  }
})

test('Automations webhook route degrades when the webhook credential is missing', async () => {
  const { env, automations, dispose } = await createAutomationEnv({ webhookToken: undefined })
  try {
    await env.seedBot('bot_1')
    await automations.createAutomation({
      requestId: 'hook-no-cred',
      botId: 'bot_1',
      title: 'No credential hook',
      prompt: 'Handle event',
      trigger: { kind: 'webhook' },
    })
    const responseRef = response()
    await automations.handleWebhookHttp(
      request('POST', { authorization: 'Bearer anything' }, JSON.stringify({ subscriptionId: 'WHK-1', eventSeq: '1' })),
      responseRef.res,
    )
    assert.equal(responseRef.result().status, 503)
    assert.equal((responseRef.result().body.error as Record<string, unknown>)?.code, 'webhook-not-ready')
  } finally {
    await dispose()
  }
})

test('Automations settle guard blocks done while an active Automation is linked and force+reason overrides with audit', async () => {
  const { env, automations, dispose } = await createAutomationEnv()
  try {
    await env.seedBot('bot_1')
    const activity = await env.registerActivity({ title: 'Guarded activity' }, 'bot_1')
    const automation = await automations.createAutomation({
      requestId: 'guard-create',
      botId: 'bot_1',
      title: 'Wait for webhook',
      prompt: 'Handle event',
      trigger: { kind: 'webhook' },
      activityId: activity.activityId,
    })
    const activity2 = await env.registerActivity({ title: 'Guarded activity 2' }, 'bot_1')
    const automation2 = await automations.createAutomation({
      requestId: 'guard-create-2',
      botId: 'bot_1',
      title: 'Second wait',
      prompt: 'Handle event 2',
      trigger: { kind: 'webhook' },
      activityId: activity2.activityId,
    })
    assert.equal(await automations.hasActiveForActivity(activity.activityId), true)
    const transition = new BotTransition(env.activity, undefined, undefined, {
      hasActiveForActivity: activityId => automations.hasActiveForActivity(activityId),
    })
    const current = env.domain.table('activity_sidecar').get(activity.activityId) as unknown as ActivitySidecarRecord
    await assert.rejects(transition.settle({
      activityId: activity.activityId,
      expectedRev: current.rev,
      outcome: 'done',
      evidence: 'all done',
    }), (error: unknown) => {
      assert.equal((error as { code?: unknown }).code, 'bots/locked')
      assert.equal((error as { details?: { reason?: string } }).details?.reason, 'active-automation-wait')
      return true
    })
    await assert.rejects(transition.settle({
      activityId: activity.activityId,
      expectedRev: current.rev,
      outcome: 'done',
      evidence: 'all done',
      force: true,
    }), (error: unknown) => {
      assert.equal((error as { code?: unknown }).code, 'bots/invalid')
      assert.equal((error as { details?: { field?: string } }).details?.field, 'forceReason')
      return true
    })
    const forced = await transition.settle({
      activityId: activity.activityId,
      expectedRev: current.rev,
      outcome: 'done',
      evidence: 'all done',
      force: true,
      forceReason: 'owner accepted partial delivery',
    })
    assert.equal(forced.status, 'done')
    const settleEvent = [...env.domain.table('activity_events').entries()]
      .map(([, row]) => row as unknown as Record<string, unknown>)
      .find(event => event.activityId === activity.activityId && event.kind === 'activity/settled')
    assert.match(String(settleEvent?.summary), /forced: owner accepted partial delivery/)

    // Pausing/removing the linked Automation clears the guard without force.
    await automations.updateAutomation({ requestId: 'guard-pause', automationId: automation2.automationId, expectedRev: 1, patch: { enabled: false } })
    assert.equal(await automations.hasActiveForActivity(activity2.activityId), false)
    const current2 = env.domain.table('activity_sidecar').get(activity2.activityId) as unknown as ActivitySidecarRecord
    const unguarded = await transition.settle({
      activityId: activity2.activityId,
      expectedRev: current2.rev,
      outcome: 'done',
      evidence: 'finished normally',
    })
    assert.equal(unguarded.status, 'done')
    assert.equal(automation.automationId.length > 0, true)
  } finally {
    await dispose()
  }
})

test('Automations retention cleanup prunes runs/idempotency/outbox/worker runs/events and keeps active activity events', async () => {
  const { env, automations, dispose } = await createAutomationEnv()
  try {
    env.clock.value = 1_800_000_000_000
    await env.seedBot('bot_1')
    const active = await env.registerActivity({ title: 'Active activity' }, 'bot_1')
    const terminal = await env.registerActivity({ title: 'Terminal activity' }, 'bot_1')
    const terminalRow = env.domain.table('activity_sidecar').get(terminal.activityId) as unknown as ActivitySidecarRecord
    await env.domain.table('activity_sidecar').put(terminal.activityId, { ...terminalRow, status: 'done' } as never)
    const automation = await automations.createAutomation({
      requestId: 'cleanup-create',
      botId: 'bot_1',
      title: 'Old automation',
      prompt: 'Run',
      trigger: { kind: 'webhook' },
    })
    const day = 86_400_000
    const old = env.clock.value - 100 * day
    const row = env.domain.table('automations').get(automation.automationId) as unknown as Record<string, unknown>
    await env.domain.table('automations').put(automation.automationId, {
      ...row,
      recentRuns: [
        { runId: 'run_old', automationId: automation.automationId, trigger: 'webhook', status: 'delivered', at: old, subscriptionId: 'WHK-1', eventSeq: '1' },
        { runId: 'run_new', automationId: automation.automationId, trigger: 'webhook', status: 'delivered', at: env.clock.value, subscriptionId: 'WHK-1', eventSeq: '2' },
      ],
    } as never)
    await env.domain.table('idempotency_keys').put('expired_key', {
      scope: 'automation:webhook', requestId: 'old', createdAt: old, expiresAt: old + 1000,
    } as never)
    await env.domain.table('mail_outbox').put('outbox_old_sent', {
      outboxId: 'outbox_old_sent', botId: 'bot_1', kind: 'wake', idempotencyKey: 'old-sent', digestItem: {
        kind: 'wake', fact: 'old', requiredAction: 'none', idempotencyKey: 'old-sent',
      }, state: 'sent', attempts: 1, nextAttemptAt: old, sentAt: old, createdAt: old, updatedAt: old,
    } as never)
    await env.domain.table('mail_outbox').put('outbox_old_dead', {
      outboxId: 'outbox_old_dead', botId: 'bot_1', kind: 'wake', idempotencyKey: 'old-dead', digestItem: {
        kind: 'wake', fact: 'old', requiredAction: 'none', idempotencyKey: 'old-dead',
      }, state: 'dead', attempts: 1, nextAttemptAt: old, createdAt: old, updatedAt: old,
    } as never)
    await env.domain.table('worker_runs').put('wr_old', {
      workerRunId: 'wr_old', activityId: active.activityId, botId: 'bot_1', adapter: 'dsh-session', state: 'succeeded',
      attempt: 1, createdAt: old, updatedAt: old, finishedAt: old, rev: 1,
    } as never)
    await env.domain.table('activity_events').put('evt_old_active', {
      eventId: 'evt_old_active', activityId: active.activityId, botId: 'bot_1', at: old, kind: 'activity/note',
      actor: { kind: 'system' }, summary: 'old active', mail: 'none',
    } as never)
    await env.domain.table('activity_events').put('evt_old_terminal', {
      eventId: 'evt_old_terminal', activityId: terminal.activityId, botId: 'bot_1', at: old, kind: 'activity/note',
      actor: { kind: 'system' }, summary: 'old terminal', mail: 'none',
    } as never)
    await env.domain.table('group_messages').put('gm_old', {
      messageId: 'gm_old', roomId: 'rm_1', seq: 1, author: { kind: 'owner', id: 'owner' }, text: 'old group message',
      mentions: [], followUps: 'queue', deliveredTo: [], createdAt: env.clock.value - 200 * day,
    } as never)
    await env.domain.table('group_messages').put('gm_new', {
      messageId: 'gm_new', roomId: 'rm_1', seq: 2, author: { kind: 'owner', id: 'owner' }, text: 'new group message',
      mentions: [], followUps: 'queue', deliveredTo: [], createdAt: env.clock.value - 10 * day,
    } as never)

    const result = await automations.runCleanup()
    assert.equal(result.automationRowsUpdated, 1)
    assert.equal(result.runsPruned, 1)
    assert.equal(result.idempotencyKeysDeleted, 1)
    assert.equal(result.outboxDeleted, 2)
    assert.equal(result.workerRunsDeleted, 1)
    assert.equal(result.activityEventsDeleted, 1)
    assert.equal(result.groupMessagesDeleted, 1)
    assert.equal(env.domain.table('group_messages').get('gm_old'), undefined)
    assert.ok(env.domain.table('group_messages').get('gm_new'))
    const kept = env.domain.table('automations').get(automation.automationId)
    assert.ok(kept)
    const keptRuns = kept.recentRuns as Array<{ readonly runId: string }>
    assert.deepEqual(keptRuns.map(run => run.runId), ['run_new'])
    assert.equal(env.domain.table('idempotency_keys').get('expired_key'), undefined)
    assert.equal(env.domain.table('mail_outbox').get('outbox_old_sent'), undefined)
    assert.equal(env.domain.table('mail_outbox').get('outbox_old_dead'), undefined)
    assert.equal(env.domain.table('worker_runs').get('wr_old'), undefined)
    assert.equal(env.domain.table('activity_events').get('evt_old_active')?.eventId, 'evt_old_active')
    assert.equal(env.domain.table('activity_events').get('evt_old_terminal'), undefined)
    assert.equal(env.domain.global.get().lastCleanupAt, env.clock.value)

    // The scheduler cleanup handler is registered by start() and runs the same cleanup.
    env.clock.value += day
    automations.start()
    const job = await env.scheduler.submitJob({ kind: 'cleanup', botId: 'bot_1', idempotencyKey: 'automation-cleanup-job' })
    await env.scheduler.tick()
    await env.scheduler.whenIdle()
    assert.equal((await env.scheduler.getJob(job.job.jobId))?.state, 'done')
    assert.equal(env.domain.global.get().lastCleanupAt, env.clock.value)
  } finally {
    await dispose()
  }
})

test('Automations Remote methods are owner-only', async () => {
  const { env, automations, dispose } = await createAutomationEnv()
  try {
    const invocation = {
      request: { namespace: 'dshBots', method: 'listAutomations', args: {} },
      service: 'dshBots',
      peer: { id: 'peer_1', principal: { kind: 'member' }, ctx: undefined, signal: new AbortController().signal },
      signal: new AbortController().signal,
    } as unknown as RemoteInvocation
    const { Context } = await import('@deepseek-ai/cordis')
    const ctx = new Context().extend({ invocation })
    const service = new BotAdminService(ctx, {
      ready: Promise.resolve(env.domain),
      now: () => env.clock.value,
      config: env.config,
      optionalServices: { isAvailable: () => false },
      activity: env.activity,
      wake: env.wake,
      automations,
    })
    const calls: Array<() => Promise<unknown>> = [
      () => service.listAutomations(),
      () => service.getAutomation('aut_missing'),
      () => service.createAutomation({ requestId: 'r', botId: 'b', title: 't', prompt: 'p', trigger: { kind: 'webhook' } }),
      () => service.updateAutomation({ requestId: 'r', automationId: 'a', patch: { enabled: false } }),
      () => service.deleteAutomation({ requestId: 'r', automationId: 'a' }),
      () => service.runAutomation({ requestId: 'r', automationId: 'a' }),
      () => service.listAutomationRuns(),
      () => service.ingestAutomationEvent({ subscriptionId: 'WHK-1', eventSeq: '1' }),
    ]
    for (const call of calls) {
      await assert.rejects(call(), (error: unknown) => {
        assert.equal((error as { code?: unknown }).code, 'bots/forbidden')
        return true
      })
    }
  } finally {
    await dispose()
  }
})
