import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ActivitySidecarRecord, ActivityUsageRecord } from '../src/host/activity.ts'
import { MatterChannelAdapter, workerResultFromHandoff } from '../src/host/matter-channel-adapter.ts'
import { HttpMatterChannelClient } from '../src/host/matter-channel-client.ts'
import { MatterClientError } from '../src/host/matter-client.ts'
import { WorkerFailure } from '../src/host/worker-types.ts'
import { FAKE_MATTER_CHANNEL_TOKEN, FakeMatterChannelServer } from './matter-channel-support.ts'
import { createWorkerEnv, waitUntil } from './worker-support.ts'

function sidecarLinks(env: Awaited<ReturnType<typeof createWorkerEnv>>, activityId: string): readonly Record<string, unknown>[] {
  return [...env.domain.table('activity_links').entries()]
    .map(([, row]) => row as unknown as Record<string, unknown>)
    .filter(row => row.activityId === activityId)
}

async function setIssueId(env: Awaited<ReturnType<typeof createWorkerEnv>>, activityId: string, issueId: string): Promise<void> {
  const current = env.domain.table('activity_sidecar').get(activityId) as unknown as ActivitySidecarRecord
  await env.domain.table('activity_sidecar').put(activityId, { ...current, issueId } as never)
}

test('MatterAdapter detect reports unavailable configuration or credentials without throwing', async () => {
  const base = { baseUrl: '', credentialRef: 'MATTER_BOT_PAT', pollMs: 20 }
  const noChannel = new MatterChannelAdapter({
    options: { ...base, channelId: '', assigneeId: 'USR-worker' },
    resolveCredential: () => FAKE_MATTER_CHANNEL_TOKEN,
  })
  assert.deepEqual(await noChannel.detect(), { available: false, detail: 'matter-channel-not-configured' })

  const noBaseUrl = new MatterChannelAdapter({
    options: { ...base, channelId: 'CHN-1', assigneeId: 'USR-worker' },
    resolveCredential: () => FAKE_MATTER_CHANNEL_TOKEN,
  })
  assert.deepEqual(await noBaseUrl.detect(), { available: false, detail: 'matter-not-configured' })

  const noCredential = new MatterChannelAdapter({
    options: { ...base, baseUrl: 'http://127.0.0.1:1', channelId: 'CHN-1', assigneeId: 'USR-worker' },
    resolveCredential: () => undefined,
  })
  assert.deepEqual(await noCredential.detect(), { available: false, detail: 'credential-missing' })

  const available = new MatterChannelAdapter({
    options: { ...base, baseUrl: 'http://127.0.0.1:1', channelId: 'CHN-1', assigneeId: 'USR-worker' },
    resolveCredential: () => FAKE_MATTER_CHANNEL_TOKEN,
  })
  assert.equal((await available.detect()).available, true)

  await assert.rejects(noChannel.start({
    activityId: 'act_1', goal: 'do work',
  }, { workerRunId: 'wr_x', botId: 'bot_1', signal: new AbortController().signal }), (error: unknown) => {
    assert.ok(error instanceof WorkerFailure)
    assert.equal(error.code, 'agent_unavailable')
    assert.equal(error.retryable, false)
    return true
  })
})

test('MatterAdapter start links issue + dsp, settles completed result, maps usage, and keeps approvals out of blockers', async () => {
  const server = new FakeMatterChannelServer()
  await server.start()
  const env = await createWorkerEnv()
  try {
    await env.seedBot('bot_1')
    const activity = await env.registerActivity({ title: 'Matter handoff activity' }, 'bot_1')
    await setIssueId(env, activity.activityId, 'ISS-9')
    const client = new HttpMatterChannelClient({
      baseUrl: server.baseUrl,
      token: async () => FAKE_MATTER_CHANNEL_TOKEN,
    })
    const adapter = new MatterChannelAdapter({
      ctx: env.ctx,
      options: {
        channelId: server.channelId,
        assigneeId: server.assigneeId,
        baseUrl: server.baseUrl,
        credentialRef: 'MATTER_BOT_PAT',
        pollMs: 20,
      },
      resolveCredential: () => FAKE_MATTER_CHANNEL_TOKEN,
      client,
      activity: env.activity,
      now: () => env.clock.value,
    })
    env.workers.registerAdapter(adapter)

    const run = await env.workers.startRun({
      botId: 'bot_1',
      activityId: activity.activityId,
      goal: 'Implement the Matter Handoff path',
      instructions: 'Run tests and report evidence',
      adapter: 'matter-channel',
    })
    assert.equal(run.adapter, 'matter-channel')
    assert.equal(run.state, 'queued')

    await env.scheduler.tick()
    await waitUntil(() => server.handoffList().length === 1)
    const handoff = server.latestHandoff()
    assert.ok(handoff)
    const requestCall = server.requestCalls()[0]
    assert.ok(requestCall)
    assert.equal(requestCall.args.channelId, server.channelId)
    assert.equal(requestCall.args.assigneeId, server.assigneeId)
    assert.match(String(requestCall.args.requestId), new RegExp(`^worker:${run.workerRunId}:handoff:1$`))
    const bodyMd = String(requestCall.args.bodyMd)
    assert.match(bodyMd, /Implement the Matter Handoff path/)
    assert.match(bodyMd, /Run tests and report evidence/)
    assert.ok(handoff)
    await waitUntil(() => server.handoff(handoff.id)?.linkedIssueId === 'ISS-9')
    assert.equal(server.handoff(handoff.id)?.linkedIssueId, 'ISS-9', 'linked issue is attached when the Activity has an issueId')
    await waitUntil(() => sidecarLinks(env, activity.activityId).some(link => link.kind === 'dsp' && link.value === handoff.id))

    // A runtime approval is visible in Matter only; it never becomes an Activity blocker.
    const approval = server.addApproval(handoff.id)
    assert.equal(approval.id, 'APR-1')
    server.lease(handoff.id)
    const content = `Implemented the handoff path https://github.com/acme/repo/pull/7\nEvidence: npm test green\nRefs ${handoff.id} ISS-9`
    server.complete(handoff.id, content, { tokenUnits: 120, toolCalls: 3, costMicros: 5000, source: 'dsh' })
    await waitUntil(() => env.runs()[0]?.state === 'succeeded')
    await env.scheduler.whenIdle()

    const settled = await env.workers.getRun(run.workerRunId)
    assert.ok(settled)
    assert.equal(settled.state, 'succeeded')
    assert.equal(settled.result?.status, 'succeeded')
    assert.ok(Buffer.byteLength(settled.result?.summary ?? '', 'utf8') <= 4096)
    assert.match(settled.result?.summary ?? '', /Implemented the handoff path/)
    assert.ok(settled.result?.evidence?.some(item => item.kind === 'dispatch' && item.ref.includes(handoff.id)))
    assert.ok(settled.result?.links?.some(item => item.kind === 'dsp' && item.value === handoff.id))
    assert.ok(settled.result?.links?.some(item => item.kind === 'pr' && item.value.includes('/pull/7')))
    assert.equal(settled.handle?.handoffId, handoff.id)

    const sidecar = env.domain.table('activity_sidecar').get(activity.activityId) as unknown as ActivitySidecarRecord
    assert.equal(sidecar.blocker, null, 'APR runtime approval is not an Activity blocker')
    assert.equal(sidecar.status, 'todo', 'settlement does not mutate the Activity main status')
    const links = sidecarLinks(env, activity.activityId)
    assert.ok(links.some(link => link.kind === 'dsp' && link.value === handoff.id))
    assert.equal(links.some(link => link.kind === 'apr'), false)

    const usage = [...env.domain.table('activity_usage').entries()].map(([, row]) => row as unknown as ActivityUsageRecord)
      .filter(row => row.workerRunId === run.workerRunId)
    assert.equal(usage.length, 1)
    assert.equal(usage[0]?.input, 120)
    assert.equal(usage[0]?.output, 0)
    assert.equal(usage[0]?.toolCalls, 3)
    assert.equal(usage[0]?.costMicros, 5000)
    assert.equal(usage[0]?.currency, 'USD')
    assert.equal(usage[0]?.activityId, activity.activityId)
    assert.equal(usage[0]?.botId, 'bot_1')

    const events = env.events().filter(event => event.activityId === activity.activityId && event.kind === 'worker/settled')
    assert.equal(events.length, 1)
    const outbox = env.outbox().filter(row => row.activityId === activity.activityId)
    assert.equal(outbox.length, 1)
    assert.equal(outbox[0]?.kind, 'worker-settled')

    // Duplicate result delivery and repeated same-attempt start stay idempotent.
    server.duplicateResultMessage(handoff.id, 'duplicate result must not settle twice')
    const statusAgain = await adapter.status({ externalId: handoff.id, handoffId: handoff.id, channelId: server.channelId })
    assert.equal(statusAgain.state, 'succeeded')
    assert.equal(env.events().filter(event => event.kind === 'worker/settled').length, 1)
    const repeated = await adapter.start({
      activityId: activity.activityId,
      goal: 'Implement the Matter Handoff path',
      adapter: 'matter-channel',
    }, { workerRunId: run.workerRunId, botId: 'bot_1', signal: new AbortController().signal, attempt: 1 })
    assert.equal(repeated.handoffId, handoff.id)
    assert.equal(server.handoffList().length, 1)
    assert.equal(server.approvalList().length, 1)
  } finally {
    await env.dispose()
    await server.dispose()
  }
})

test('MatterAdapter maps failed and dead handoffs to WorkerRun failed/dead states and preserves error codes', async () => {
  for (const terminal of ['failed', 'dead'] as const) {
    const server = new FakeMatterChannelServer()
    await server.start()
    const env = await createWorkerEnv()
    try {
      await env.seedBot('bot_1')
      const activity = await env.registerActivity({ title: `Matter ${terminal}` }, 'bot_1')
      const client = new HttpMatterChannelClient({ baseUrl: server.baseUrl, token: async () => FAKE_MATTER_CHANNEL_TOKEN })
      const adapter = new MatterChannelAdapter({
        options: {
          channelId: server.channelId,
          assigneeId: server.assigneeId,
          baseUrl: server.baseUrl,
          credentialRef: 'MATTER_BOT_PAT',
          pollMs: 20,
        },
        client,
        activity: env.activity,
      })
      env.workers.registerAdapter(adapter)
      const run = await env.workers.startRun({ botId: 'bot_1', activityId: activity.activityId, goal: 'fail me', adapter: 'matter-channel' })
      await env.scheduler.tick()
      await waitUntil(() => server.handoffList().length === 1)
      const handoff = server.latestHandoff()
      assert.ok(handoff)
      server.fail(handoff.id, terminal === 'failed' ? 'worker_failed' : 'dead_letter', `handoff ${terminal}`, terminal)
      await waitUntil(() => env.runs()[0]?.state === (terminal === 'failed' ? 'failed' : 'dead'))
      await env.scheduler.whenIdle()
      const settled = await env.workers.getRun(run.workerRunId)
      assert.equal(settled?.state, terminal === 'failed' ? 'failed' : 'dead')
      assert.equal(settled?.error?.code, terminal === 'failed' ? 'worker_failed' : 'dead_letter')
      assert.equal(settled?.error?.retryable, false)
      assert.ok(env.events().some(event => event.kind === (terminal === 'failed' ? 'worker/failed' : 'worker/dead')))
      assert.equal(env.outbox().length, 1)
      const sidecar = env.domain.table('activity_sidecar').get(activity.activityId) as unknown as ActivitySidecarRecord
      assert.equal(sidecar.status, 'todo')
      assert.equal(sidecar.blocker, null)
    } finally {
      await env.dispose()
      await server.dispose()
    }
  }
})

test('MatterAdapter stop cancels a queued handoff and WorkerRun settles canceled idempotently', async () => {
  const server = new FakeMatterChannelServer()
  await server.start()
  const env = await createWorkerEnv()
  try {
    await env.seedBot('bot_1')
    const activity = await env.registerActivity({ title: 'Cancel me' }, 'bot_1')
    const client = new HttpMatterChannelClient({ baseUrl: server.baseUrl, token: async () => FAKE_MATTER_CHANNEL_TOKEN })
    const adapter = new MatterChannelAdapter({
      options: {
        channelId: server.channelId,
        assigneeId: server.assigneeId,
        baseUrl: server.baseUrl,
        credentialRef: 'MATTER_BOT_PAT',
        pollMs: 20,
      },
      client,
      activity: env.activity,
    })
    env.workers.registerAdapter(adapter)
    const run = await env.workers.startRun({ botId: 'bot_1', activityId: activity.activityId, goal: 'cancel me', adapter: 'matter-channel' })
    await env.scheduler.tick()
    await waitUntil(() => server.handoffList().length === 1)
    const handoff = server.latestHandoff()
    assert.ok(handoff)
    const stopped = await env.workers.stopRun('bot_1', run.workerRunId, 'owner stopped')
    assert.equal(stopped.state, 'canceled')
    assert.equal(stopped.error?.code, 'canceled')
    await waitUntil(() => server.handoff(handoff.id)?.status === 'canceled')
    await env.scheduler.whenIdle()
    const canceled = await env.workers.getRun(run.workerRunId)
    assert.equal(canceled?.state, 'canceled')
    assert.equal(env.events().filter(event => event.kind === 'worker/failed').length, 1)
    // Stopping a terminal handoff is a no-op for cancellation conflict/not-found.
    await adapter.stop({ externalId: handoff.id, handoffId: handoff.id, channelId: server.channelId }, 'again')
  } finally {
    await env.dispose()
    await server.dispose()
  }
})

test('MatterAdapter wait reports timeout, attach resolves handoff, send is omitted, summary is bounded, and HTTP errors classify', async () => {
  const server = new FakeMatterChannelServer()
  await server.start()
  try {
    const client = new HttpMatterChannelClient({ baseUrl: server.baseUrl, token: async () => FAKE_MATTER_CHANNEL_TOKEN })
    const adapter = new MatterChannelAdapter({
      options: {
        channelId: server.channelId,
        assigneeId: server.assigneeId,
        baseUrl: server.baseUrl,
        credentialRef: 'MATTER_BOT_PAT',
        pollMs: 10,
      },
      client,
    })
    assert.equal((adapter as unknown as { send?: unknown }).send, undefined)
    const handle = await adapter.start({ activityId: 'act_wait', goal: 'wait forever' }, {
      workerRunId: 'wr_wait',
      botId: 'bot_wait',
      signal: new AbortController().signal,
      attempt: 1,
    })
    const handoff = server.latestHandoff()
    assert.ok(handoff)
    assert.equal(handle.handoffId, handoff.id)
    const timeoutStatus = await adapter.wait(handle, { signal: new AbortController().signal, timeoutMs: 60 })
    assert.equal(timeoutStatus.state, 'failed')
    assert.equal(timeoutStatus.error?.code, 'timeout')
    assert.equal(timeoutStatus.error?.retryable, true)
    assert.equal((await adapter.status(handle)).state, 'running')
    const attached = await adapter.attach({ handoffId: handoff.id })
    assert.equal(attached?.handoffId, handoff.id)
    assert.equal(await adapter.attach({ workerId: 'DSP-missing' }), undefined)
    assert.equal(await adapter.attach({ workerId: 'not-a-handoff' }), undefined)

    // No-credential and unauthorized HTTP calls produce typed failures.
    const wrongToken = new HttpMatterChannelClient({ baseUrl: server.baseUrl, token: async () => 'wrong-token' })
    await assert.rejects(wrongToken.getHandoff(handoff.id), (error: unknown) => {
      assert.ok(error instanceof MatterClientError)
      assert.equal(error.code, 'matter/unauthorized')
      assert.equal(error.retryable, false)
      return true
    })
    let missing: MatterClientError | undefined
    try {
      await client.getHandoff('DSP-404')
    } catch (error: unknown) {
      missing = error as MatterClientError
    }
    assert.equal(missing?.code, 'matter/not-found')

    // Duplicate requestId returns the same handoff.
    const requestCallsBefore = server.requestCalls().length
    const first = await client.requestHandoff({ channelId: server.channelId, assigneeId: server.assigneeId, bodyMd: 'idem', requestId: 'idem-1' })
    const second = await client.requestHandoff({ channelId: server.channelId, assigneeId: server.assigneeId, bodyMd: 'idem', requestId: 'idem-1' })
    assert.equal(second.handoff.id, first.handoff.id)
    assert.equal(server.requestCalls().length, requestCallsBefore + 2, 'each call reached the endpoint but the MCP requestId replayed')

    // Completed detail reads usage and approvals without leaking into the result.
    server.addApproval(first.handoff.id)
    server.complete(first.handoff.id, 'x'.repeat(5000), { tokenUnits: 9, toolCalls: 1 })
    const detail = await client.getChannelDetail(server.channelId)
    assert.equal(detail.usage.length, 1)
    assert.equal(detail.approvals.length, 1)
    const longResult = workerResultFromHandoff(
      server.handoff(first.handoff.id)!,
      server.messagesOf().find(message => message.id === server.handoff(first.handoff.id)!.resultMessageId),
    )
    assert.ok(Buffer.byteLength(longResult.summary, 'utf8') <= 4096)
    assert.equal(longResult.status, 'succeeded')
    const status = await adapter.status({ externalId: first.handoff.id, handoffId: first.handoff.id })
    assert.equal(status.state, 'succeeded')
    assert.ok((status.result?.summary ?? '').includes('xxx'))
  } finally {
    await server.dispose()
  }
})
