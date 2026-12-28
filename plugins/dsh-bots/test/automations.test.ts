/**
 * R5 Automations tests: `automations` stores rules and references only;
 * `ctx.schedule` owns task timing/delivery history (one ledger); the
 * experimental `ctx.webhookRuntime` rule and Matter Agent Channel SSE frames
 * are the two thin event entries; repeated events never trigger twice; the
 * legacy `POST /api/dsh-bots/automations/events` route is removed.
 */
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import type { RemoteInvocation } from '@deepseek-ai/dsh-typert-protocol'
import { BotAutomations, type ScheduleServiceLike, type WebhookRuntimeLike } from '../src/host/automations.ts'
import { AUTOMATION_CHANNEL_CURSOR_PREFIX, AUTOMATION_WEBHOOK_KIND } from '../src/shared/constants.ts'
import { BotAdminService } from '../src/host/remote.ts'
import { createWakeEnv, type WakeEnv } from './wake-support.ts'
import { provide } from './support.ts'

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

async function createAutomationEnv(options: { readonly schedule?: boolean } = {}): Promise<AutomationEnv> {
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
    store: env.store,
    wake: env.wake,
    scheduler: env.scheduler,
    enableCleanupTimer: false,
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

test('Automations schedule rules: ctx.schedule is the one ledger; idempotency, rev lock, read-through prompt, run receipt and delete', async () => {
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
    // `prompt` is read through from ctx.schedule, not stored on the automation row.
    assert.equal(created.prompt, 'Review open issues and summarize blockers')
    const row = env.domain.table('automations').get(created.automationId) as unknown as Record<string, unknown>
    assert.equal('prompt' in row, false)
    assert.equal('recentRuns' in row, false)
    assert.equal('webhookSecretHash' in row, false)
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
    // Title/active edits never resend the prompt when the patch omits it.
    assert.equal('prompt' in (pauseEdit?.request.patch as Record<string, unknown>), false)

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

    // Delivery history is read from ctx.schedule.history (manual run + scheduled delivery), not mirrored into the automation row.
    schedule.deliver(created.scheduleId as string)
    const history = await schedule.history!({ id: created.scheduleId })
    assert.equal((history as { records: unknown[] }).records.length, 2)
    const detail = await automations.getAutomation(created.automationId)
    assert.equal('recentRuns' in detail, false)
    assert.equal('lastRunAt' in detail, false)
    assert.equal(JSON.stringify(detail).includes('Review open issues and summarize blockers'), true, 'owner DTO carries the schedule prompt read-through')
    const listed = await automations.listAutomations({ botId: 'bot_1' })
    assert.equal(listed.length, 1)
    assert.equal(listed[0]?.scheduleId, 'schedule-1')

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

test('Automations schedule rules are read-only without ctx.schedule; existing rows still list with a clear reason', async () => {
  const { env, automations, dispose } = await createAutomationEnv({ schedule: false })
  try {
    const sessionId = await env.seedBot('bot_1')
    // Without ctx.schedule new schedule rules refuse creation with an explicit reason.
    await assert.rejects(automations.createAutomation({
      requestId: 'degraded-create',
      botId: 'bot_1',
      title: 'Degraded schedule',
      prompt: 'Run later',
      trigger: { kind: 'schedule', timing: { kind: 'at', at: '2026-12-27T09:00:00.000Z' } },
    }), (error: unknown) => {
      assert.equal((error as { code?: unknown }).code, 'bots/not-ready')
      assert.equal((error as { details?: { reason?: string } }).details?.reason, 'schedule-unavailable')
      return true
    })
    // A persisted schedule rule stays readable and reports the degraded reason.
    await env.domain.table('automations').put('aut_existing', {
      automationId: 'aut_existing', botId: 'bot_1', name: 'Existing rule', enabled: true,
      trigger: { kind: 'schedule', timing: { kind: 'at', at: '2026-12-27T09:00:00.000Z' } },
      scheduleId: 'schedule-9', targetSessionId: sessionId, rev: 2, createdAt: 1, updatedAt: 1,
    } as never)
    const listed = await automations.listAutomations()
    assert.equal(listed.length, 1)
    assert.equal(listed[0]?.automationId, 'aut_existing')
    assert.equal(listed[0]?.scheduleAvailable, false)
    assert.equal(listed[0]?.degradedReason, 'schedule-unavailable')
    // Editing, running, and deleting a schedule rule require the schedule service.
    await assert.rejects(automations.updateAutomation({ requestId: 'degraded-edit', automationId: 'aut_existing', expectedRev: 2, patch: { enabled: false } }), (error: unknown) => {
      assert.equal((error as { code?: unknown }).code, 'bots/not-ready')
      assert.equal((error as { details?: { reason?: string } }).details?.reason, 'schedule-unavailable')
      return true
    })
    await assert.rejects(automations.runAutomation({ requestId: 'degraded-run', automationId: 'aut_existing' }), (error: unknown) => {
      assert.equal((error as { code?: unknown }).code, 'bots/not-ready')
      assert.equal((error as { details?: { reason?: string } }).details?.reason, 'schedule-unavailable')
      return true
    })
    await assert.rejects(automations.deleteAutomation({ requestId: 'degraded-delete', automationId: 'aut_existing' }), (error: unknown) => {
      assert.equal((error as { code?: unknown }).code, 'bots/not-ready')
      return true
    })

    // Bot without a ready Home session is refused explicitly for schedule rules.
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

test('Automations webhook rules: experimental webhookRuntime rule receives bounded deliveries and repeated events trigger once', async () => {
  const { env, automations, dispose } = await createAutomationEnv()
  const rules: Array<Parameters<WebhookRuntimeLike['register']>[0]> = []
  try {
    provide(env.ctx, 'webhookRuntime', {
      register(rule: Parameters<WebhookRuntimeLike['register']>[0]) {
        rules.push(rule)
        return async () => {}
      },
    } satisfies WebhookRuntimeLike)
    await env.seedBot('bot_1')
    const created = await automations.createAutomation({
      requestId: 'hook-create',
      botId: 'bot_1',
      title: 'Issue hook',
      prompt: 'Inspect the created issue summary and update the Activity',
      trigger: { kind: 'webhook', events: ['issue/created'] },
      issueId: 'ISS-1',
      channelId: 'CHN-7',
    })
    assert.equal(created.trigger.kind, 'webhook')
    assert.equal(created.channelId, 'CHN-7')
    assert.equal(created.webhookRuntimeAvailable, true)
    assert.equal(created.degradedReason, undefined)
    assert.equal(created.issueId, 'ISS-1')
    // No webhook endpoint is advertised anymore and no Bots-owned subscription id is minted.
    assert.equal('webhookEndpoint' in created, false)
    assert.equal(created.webhookSubscriptionId, undefined)

    automations.start()
    await new Promise(resolve => setTimeout(resolve, 0))
    assert.equal(rules.length, 1)
    assert.equal(rules[0]?.id, 'dsh-bots-automations')
    assert.equal(rules[0]?.kind, AUTOMATION_WEBHOOK_KIND)

    const delivery = {
      kind: AUTOMATION_WEBHOOK_KIND,
      source: 'matter',
      deliveryId: 'evt-7',
      event: { eventType: 'issue/created', channelId: 'CHN-7', summary: 'Issue ISS-12 created' },
      receivedAt: 1,
    }
    assert.equal(await rules[0]?.run(delivery, new AbortController().signal), null)
    const outboxAfterFirst = env.outbox()
    assert.equal(outboxAfterFirst.length, 1)
    assert.equal(outboxAfterFirst[0]?.idempotencyKey, `automation:${created.automationId}:event:matter:evt-7`)
    assert.equal(outboxAfterFirst[0]?.channelId, 'CHN-7')
    assert.equal(outboxAfterFirst[0]?.digestItem.fact.includes('issue/created'), true)
    assert.equal(outboxAfterFirst[0]?.digestItem.fact.includes('Inspect the created issue summary'), false, 'digest fact never copies the stored prompt')

    // Repeated delivery of the same source event never triggers a second wake.
    assert.equal(await rules[0]?.run(delivery, new AbortController().signal), null)
    assert.equal(env.outbox().length, 1, 'duplicate source event is idempotent in the wake outbox')

    // Unsubscribed event type matches no rule and enqueues no wake.
    const filtered = await automations.handleWebhookDelivery({ ...delivery, deliveryId: 'evt-8', event: { eventType: 'comment/created', channelId: 'CHN-7' } })
    assert.deepEqual(filtered, { matched: 0, triggered: 0, skipped: 0 })
    assert.equal(env.outbox().length, 1)

    // Another channel does not match a channel-bound rule.
    const other = await automations.handleWebhookDelivery({ ...delivery, deliveryId: 'evt-9', event: { eventType: 'issue/created', channelId: 'CHN-8' } })
    assert.equal(other?.matched, 0)

    // Paused rules match but skip without a wake.
    const paused = await automations.updateAutomation({
      requestId: 'hook-pause',
      automationId: created.automationId,
      expectedRev: 1,
      patch: { enabled: false },
    })
    assert.equal(paused.enabled, false)
    const skipped = await automations.handleWebhookDelivery({ ...delivery, deliveryId: 'evt-10', event: { eventType: 'issue/created', channelId: 'CHN-7' } })
    assert.deepEqual(skipped, { matched: 1, triggered: 0, skipped: 1 })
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
  } finally {
    await dispose()
  }
})

test('Automations degrade to Matter Channel events when webhookRuntime is absent; legacy webhook route is gone', async () => {
  const { env, automations, dispose } = await createAutomationEnv()
  try {
    await env.seedBot('bot_1')
    // No webhookRuntime is mounted: the rule stays creatable for the Matter Channel source and reports the degraded reason.
    const created = await automations.createAutomation({
      requestId: 'channel-create',
      botId: 'bot_1',
      title: 'Channel event hook',
      trigger: { kind: 'webhook', events: ['channel/message'] },
      channelId: 'CHN-3',
    })
    assert.equal(created.webhookRuntimeAvailable, false)
    assert.equal(created.degradedReason, 'webhook-runtime-unavailable')
    assert.equal(created.channelId, 'CHN-3')

    // Thin entry from the Matter `channel/*` SSE frame: matched by channelId + event type; cursor persisted in event_cursors.
    const frame = {
      seq: 41, type: 'channel/message', entityKind: 'message', entityId: 'MSG-41',
      fields: { channelId: { to: 'CHN-3' }, messageId: { to: 'MSG-41' }, senderId: { to: 'USR-9' } },
    }
    const first = await automations.handleChannelFrame(frame)
    assert.deepEqual(first, { matched: 1, triggered: 1, skipped: 0 })
    assert.equal(env.outbox().length, 1)
    assert.equal(env.outbox()[0]?.idempotencyKey, `automation:${created.automationId}:event:channel:41`)
    assert.equal(env.outbox()[0]?.channelId, 'CHN-3')
    assert.equal(await automations.eventCursor(`${AUTOMATION_CHANNEL_CURSOR_PREFIX}CHN-3`), 41)

    // Replaying the same frame (duplicate SSE) never triggers a second wake.
    const replay = await automations.handleChannelFrame(frame)
    assert.deepEqual(replay, { matched: 1, triggered: 1, skipped: 0 })
    assert.equal(env.outbox().length, 1, 'repeated frame does not duplicate the wake')

    // A channel/webhook-delivery frame matches a rule bound by subscriptionId (no channelId needed).
    const bySubscription = await automations.createAutomation({
      requestId: 'sub-create',
      botId: 'bot_1',
      title: 'Subscription hook',
      trigger: { kind: 'webhook', subscriptionId: 'WHK-12', events: ['channel/webhook-delivery'] },
    })
    assert.equal(bySubscription.webhookSubscriptionId, 'WHK-12')
    const deliveryFrame = {
      seq: 42, type: 'channel/webhook-delivery', entityKind: 'channel', entityId: 'CHN-3',
      fields: { channelId: { to: 'CHN-3' }, webhookId: { to: 'WHK-12' }, status: { to: 'dead' } },
    }
    const delivered = await automations.handleChannelFrame(deliveryFrame)
    assert.deepEqual(delivered, { matched: 1, triggered: 1, skipped: 0 })
    assert.equal(env.outbox().length, 2)

    // Legacy URL removal (W1): the route installer and HTTP handler are gone and no webServer route is registered.
    const registered: unknown[] = []
    provide(env.ctx, 'webServer', {
      register(definition: unknown) {
        registered.push(definition)
        return () => {}
      },
    })
    automations.start()
    const mod = await import('../src/host/automations.ts') as Record<string, unknown>
    assert.equal('installAutomationWebhookRoute' in mod, false)
    assert.equal(typeof (automations as unknown as Record<string, unknown>)['handleWebhookHttp'], 'undefined')
    assert.equal(typeof (automations as unknown as Record<string, unknown>)['handleWebhookEvent'], 'undefined')
    assert.equal(registered.length, 0, 'no /api/dsh-bots/automations/events route is installed')
  } finally {
    await dispose()
  }
})

test('Automations active-for-issue guard reports enabled linked automations per Matter issue', async () => {
  const { env, automations, dispose } = await createAutomationEnv()
  try {
    await env.seedBot('bot_1')
    const automation = await automations.createAutomation({
      requestId: 'guard-create',
      botId: 'bot_1',
      title: 'Wait for webhook',
      prompt: 'Handle event',
      trigger: { kind: 'webhook' },
      channelId: 'CHN-1',
      issueId: 'ISS-1',
    })
    await automations.createAutomation({
      requestId: 'guard-create-2',
      botId: 'bot_1',
      title: 'Second wait',
      prompt: 'Handle event 2',
      trigger: { kind: 'webhook' },
      channelId: 'CHN-1',
      issueId: 'ISS-2',
    })
    assert.equal(await automations.hasActiveForIssue('ISS-1'), true)
    assert.equal(await automations.hasActiveForIssue('ISS-2'), true)
    assert.equal(await automations.hasActiveForIssue('ISS-3'), false)

    // Pausing/removing the linked Automation clears the guard for its issue.
    await automations.updateAutomation({ requestId: 'guard-pause', automationId: automation.automationId, expectedRev: 1, patch: { enabled: false } })
    assert.equal(await automations.hasActiveForIssue('ISS-1'), false)
    assert.equal(await automations.hasActiveForIssue('ISS-2'), true)
  } finally {
    await dispose()
  }
})

test('Automations retention cleanup prunes idempotency/outbox/worker runs and leaves frozen legacy directories untouched', async () => {
  const { env, automations, dispose } = await createAutomationEnv()
  try {
    env.clock.value = 1_800_000_000_000
    await env.seedBot('bot_1')
    const automation = await automations.createAutomation({
      requestId: 'cleanup-create',
      botId: 'bot_1',
      title: 'Old automation',
      prompt: 'Run',
      trigger: { kind: 'webhook' },
      channelId: 'CHN-1',
    })
    const day = 86_400_000
    const old = env.clock.value - 100 * day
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
      workerRunId: 'wr_old', issueId: 'ISS-1', botId: 'bot_1', adapter: 'dsh-session', state: 'succeeded',
      attempt: 1, createdAt: old, updatedAt: old, finishedAt: old, rev: 1,
    } as never)
    // Old bot_events audit row (R6 cleanup applies retention.eventsDays); a fresh row stays.
    await env.domain.table('bot_events').put('be_old', {
      eventId: 'be_old', botId: 'bot_1', kind: 'bot/updated', at: old, actor: 'owner',
    } as never)
    await env.domain.table('bot_events').put('be_new', {
      eventId: 'be_new', botId: 'bot_1', kind: 'bot/updated', at: env.clock.value, actor: 'owner',
    } as never)
    // Frozen legacy directory from an older build (#186 removed its declaration): cleanup must not touch it.
    const legacyDir = join(env.harness.dir, 'dsh_bots', 'group_messages')
    mkdirSync(legacyDir, { recursive: true })
    const legacyText = JSON.stringify({
      version: 5,
      record: {
        messageId: 'gm_old', roomId: 'rm_1', seq: 1, author: { kind: 'owner', id: 'owner' }, text: 'old group message',
        mentions: [], followUps: 'queue', deliveredTo: [], createdAt: env.clock.value - 200 * day,
      },
    }) + '\n'
    writeFileSync(join(legacyDir, 'gm_old.json'), legacyText)

    const result = await automations.runCleanup()
    assert.equal(result.idempotencyKeysDeleted, 1)
    assert.equal(result.outboxDeleted, 2)
    assert.equal(result.workerRunsDeleted, 1)
    assert.equal(result.botEventsDeleted, 1)
    assert.equal(env.domain.table('bot_events').get('be_old'), undefined)
    assert.ok(env.domain.table('bot_events').get('be_new'), 'recent bot_events row is kept')
    assert.equal(readFileSync(join(legacyDir, 'gm_old.json'), 'utf8'), legacyText, 'frozen group_messages legacy document is left untouched')
    assert.throws(() => env.domain.table('group_messages' as never), /declares no table/)
    assert.ok(env.domain.table('automations').get(automation.automationId), 'rule rows are kept')
    assert.equal(env.domain.table('idempotency_keys').get('expired_key'), undefined)
    assert.equal(env.domain.table('mail_outbox').get('outbox_old_sent'), undefined)
    assert.equal(env.domain.table('mail_outbox').get('outbox_old_dead'), undefined)
    assert.equal(env.domain.table('worker_runs').get('wr_old'), undefined)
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

test('Automations Remote methods are owner-only and removed history/ingest methods are gone', async () => {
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
      store: env.store,
      wake: env.wake,
      automations,
    })
    const calls: Array<() => Promise<unknown>> = [
      () => service.listAutomations(),
      () => service.getAutomation('aut_missing'),
      () => service.createAutomation({ requestId: 'r', botId: 'b', title: 't', prompt: 'p', trigger: { kind: 'webhook' }, channelId: 'CHN-1' }),
      () => service.updateAutomation({ requestId: 'r', automationId: 'a', patch: { enabled: false } }),
      () => service.deleteAutomation({ requestId: 'r', automationId: 'a' }),
      () => service.runAutomation({ requestId: 'r', automationId: 'a' }),
    ]
    for (const call of calls) {
      await assert.rejects(call(), (error: unknown) => {
        assert.equal((error as { code?: unknown }).code, 'bots/forbidden')
        return true
      })
    }
    const proto = BotAdminService.prototype as unknown as Record<string, unknown>
    for (const removed of ['listAutomationRuns', 'ingestAutomationEvent', 'listGroupRooms', 'getGroupRoom', 'createGroupRoom', 'updateGroupRoom', 'listGroupMessages', 'sendGroupMessage', 'listGroupRequests', 'acknowledgeGroupRequest']) {
      assert.equal(removed in proto, false, `${removed} is removed from dshBots`)
    }
    assert.equal('listChannelLinks' in proto, true)
  } finally {
    await dispose()
  }
})
