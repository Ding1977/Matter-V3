import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import type { RemoteInvocation } from '@deepseek-ai/dsh-typert-protocol'
import { BotAdminService } from '../src/host/remote.ts'
import { Config } from '../src/host/config.ts'
import type { Config as BotsConfig } from '../src/host/config.ts'
import { createAskTools } from '../src/host/ask-tools.ts'
import { createMatterEnv, type MatterEnv } from './matter-support.ts'

const OPTIONAL_ABSENT = { isAvailable: () => false } as const

function ownerService(env: MatterEnv): BotAdminService {
  return new BotAdminService(new Context(), {
    ready: Promise.resolve(env.domain),
    now: () => env.clock.value,
    config: env.config,
    optionalServices: OPTIONAL_ABSENT,
    store: env.store,
    matter: env.matter,
    wake: env.wake,
    mutationQueue: env.queue,
  })
}

function nonOwnerService(env: MatterEnv): BotAdminService {
  const invocation = {
    request: { namespace: 'dshBots', method: 'listIssueStates', args: {} },
    service: 'dshBots',
    peer: { id: 'peer_1', principal: { kind: 'member' }, ctx: undefined, signal: new AbortController().signal },
    signal: new AbortController().signal,
  } as unknown as RemoteInvocation
  return new BotAdminService(new Context().extend({ invocation }), {
    ready: Promise.resolve(env.domain),
    now: () => env.clock.value,
    config: env.config,
    optionalServices: OPTIONAL_ABSENT,
    store: env.store,
    matter: env.matter,
    wake: env.wake,
    mutationQueue: env.queue,
  })
}

async function bindIssue(env: MatterEnv, botId: string, issueId: string): Promise<void> {
  await env.domain.table('bot_links').put(`bl_${botId}_${issueId}`, {
    linkId: `bl_${botId}_${issueId}`, botId, issueId, kind: 'issue', value: issueId, createdAt: env.clock.value,
  } as never)
}

/** Seed one `worker_runs` row directly (live-state projection only reads the table). */
async function seedWorkerRun(
  env: MatterEnv,
  input: {
    readonly workerRunId: string
    readonly issueId: string
    readonly botId: string
    readonly status: string
    readonly updatedAt?: number
    readonly startedAt?: number
    readonly prUrl?: string
  },
): Promise<void> {
  await env.domain.table('worker_runs').put(input.workerRunId, {
    workerRunId: input.workerRunId,
    issueId: input.issueId,
    botId: input.botId,
    hostId: 'local',
    adapter: 'dsh-session',
    state: input.status,
    status: input.status,
    attempt: 1,
    maxAttempts: 6,
    spec: { goal: 'x' },
    createdAt: 1,
    updatedAt: input.updatedAt ?? env.clock.value,
    rev: 1,
    ...(input.startedAt === undefined ? {} : { startedAt: input.startedAt }),
    ...(input.prUrl === undefined ? {} : { prUrl: input.prUrl }),
  } as never)
}

async function seedState(
  env: MatterEnv,
  input: {
    readonly issueId: string
    readonly state?: 'working' | 'waiting' | 'needs_you' | 'reviewing'
    readonly since: number
    readonly actorId?: string
    readonly ask?: Record<string, unknown>
  },
): Promise<void> {
  const fake = env.fake
  assert.ok(fake !== undefined)
  if (input.state !== undefined) {
    await env.matter.appendBotTimeline({
      requestId: `state-${input.issueId}-${input.since}`,
      issueId: input.issueId,
      sourceKind: 'dsh-bot-state',
      sourceId: `${input.issueId}:${input.since}`,
      event: 'bots/state',
      ...(input.actorId === undefined ? {} : { actorId: input.actorId }),
      at: input.since,
      payload: { state: input.state, by: 'bot_1', since: input.since },
    })
  }
  if (input.ask !== undefined) {
    await env.matter.appendBotTimeline({
      requestId: `ask-${input.issueId}-${input.since}`,
      issueId: input.issueId,
      sourceKind: 'dsh-bot-ask',
      sourceId: String(input.ask.askId ?? `ask-${input.since}`),
      event: 'bots/ask',
      ...(input.actorId === undefined ? {} : { actorId: input.actorId }),
      at: input.since,
      payload: { ...input.ask, askedAt: input.since },
    })
  }
}

test('listIssueStates is owner-only and degrades to an empty list without Matter', async () => {
  const env = await createMatterEnv({ fake: false })
  try {
    await assert.rejects(nonOwnerService(env).listIssueStates(), (error: unknown) => {
      assert.equal((error as { code?: unknown }).code, 'bots/forbidden')
      return true
    })
    // Owner with no configured Matter backend: empty list, not a crash.
    assert.deepEqual(await ownerService(env).listIssueStates(), [])
  } finally {
    await env.dispose()
  }
})

test('listIssueStates composes Matter state with Bot identity fallbacks and non-terminal worker refs', async () => {
  const env = await createMatterEnv()
  try {
    await env.seedBot('bot_1', { name: 'vela' })
    await env.seedBot('bot_2', { name: 'linmo', legacyHomeSessionId: 'legacy-session-bot_2' })
    const fake = env.fake
    assert.ok(fake !== undefined)

    // 1. `actorId: dsh:<sessionId>` resolves through the Bot Home session.
    const byActor = fake.createIssueDirect('By actor', 'todo')
    await seedState(env, { issueId: byActor.id, state: 'working', since: 100, actorId: 'dsh:session-home-bot_1' })

    // 2. Legacy Home session id also matches.
    const byLegacy = fake.createIssueDirect('By legacy session', 'todo')
    await seedState(env, { issueId: byLegacy.id, state: 'waiting', since: 200, actorId: 'dsh:legacy-session-bot_2' })

    // 3. No session actor: latest worker_runs row supplies the Bot.
    const byWorkerRun = fake.createIssueDirect('By worker run', 'todo')
    await bindIssue(env, 'bot_2', byWorkerRun.id)
    await seedWorkerRun(env, { workerRunId: 'wr_old', issueId: byWorkerRun.id, botId: 'bot_1', status: 'queued', updatedAt: 10 })
    await seedWorkerRun(env, { workerRunId: 'wr_new', issueId: byWorkerRun.id, botId: 'bot_2', status: 'running', updatedAt: 20, startedAt: 15, prUrl: 'https://example.invalid/pr/1' })
    await seedState(env, { issueId: byWorkerRun.id, state: 'working', since: 300, actorId: 'owner' })

    // 4. worker_runs and session miss: `ask.askedBy` matches a Bot name.
    const byAskedBy = fake.createIssueDirect('By askedBy', 'todo')
    await seedState(env, {
      issueId: byAskedBy.id, since: 400, actorId: 'owner',
      ask: { askId: 'a-asked', question: 'Ship?', options: [], askedBy: 'vela', askFreeText: true },
    })

    // 5. Nothing matches: empty botId/botName and the ask's askedAt supplies `since`.
    const unknown = fake.createIssueDirect('Unknown bot', 'todo')
    await seedState(env, {
      issueId: unknown.id, since: 500, actorId: 'owner',
      ask: { askId: 'a-unknown', question: 'Any?', options: [{ key: 'y', label: 'Y' }], askedBy: 'nobody', askFreeText: false },
    })

    const states = await ownerService(env).listIssueStates()
    assert.equal(states.length, 5)

    // Matter order (most recent bot activity first) is preserved.
    assert.deepEqual(states.map(state => state.issueId), [unknown.id, byAskedBy.id, byWorkerRun.id, byLegacy.id, byActor.id])

    const actorState = states.find(state => state.issueId === byActor.id)
    assert.ok(actorState)
    assert.equal(actorState.botId, 'bot_1')
    assert.equal(actorState.botName, 'vela')
    assert.equal(actorState.state, 'working')
    assert.equal(actorState.since, 100)
    assert.equal(actorState.actorId, 'dsh:session-home-bot_1')
    assert.equal('worker' in actorState, false)

    const legacyState = states.find(state => state.issueId === byLegacy.id)
    assert.ok(legacyState)
    assert.equal(legacyState.botId, 'bot_2')
    assert.equal(legacyState.botName, 'linmo')

    const runState = states.find(state => state.issueId === byWorkerRun.id)
    assert.ok(runState)
    assert.equal(runState.botId, 'bot_2')
    assert.equal(runState.botName, 'linmo')
    assert.deepEqual(runState.worker, {
      workerRunId: 'wr_new',
      status: 'running',
      startedAt: 15,
      prUrl: 'https://example.invalid/pr/1',
      issueId: byWorkerRun.id,
    })

    const askedByState = states.find(state => state.issueId === byAskedBy.id)
    assert.ok(askedByState)
    assert.equal(askedByState.botId, 'bot_1')
    assert.equal(askedByState.botName, 'vela')
    assert.deepEqual(askedByState.ask, {
      askId: 'a-asked',
      question: 'Ship?',
      options: [],
      askFreeText: true,
      askedAt: 400,
      askedBy: 'vela',
    })

    const unknownState = states.find(state => state.issueId === unknown.id)
    assert.ok(unknownState)
    assert.equal(unknownState.botId, '')
    assert.equal(unknownState.botName, '')
    assert.equal(unknownState.since, 500)
  } finally {
    await env.dispose()
  }
})

test('listIssueStates omits terminal worker runs and caps at 100 rows', async () => {
  const env = await createMatterEnv()
  try {
    await env.seedBot('bot_1')
    const fake = env.fake
    assert.ok(fake !== undefined)
    const issue = fake.createIssueDirect('Terminal worker', 'todo')
    await bindIssue(env, 'bot_1', issue.id)
    await seedState(env, { issueId: issue.id, state: 'working', since: 100, actorId: 'dsh:session-home-bot_1' })
    for (const [index, status] of ['succeeded', 'failed', 'canceled', 'dead'].entries()) {
      await seedWorkerRun(env, {
        workerRunId: `wr_term_${String(index)}`, issueId: issue.id, botId: 'bot_1', status, updatedAt: 1000 + index,
      })
    }
    let states = await ownerService(env).listIssueStates()
    assert.equal(states.length, 1)
    assert.equal('worker' in states[0]!, false, 'terminal worker runs are never attached')

    // A newer non-terminal run wins over older terminal ones.
    await seedWorkerRun(env, { workerRunId: 'wr_live', issueId: issue.id, botId: 'bot_1', status: 'queued', updatedAt: 2000 })
    states = await ownerService(env).listIssueStates()
    assert.deepEqual(states[0]?.worker, { workerRunId: 'wr_live', status: 'queued', issueId: issue.id })

    // Cap: 100 rows max, newest activity first.
    for (let index = 0; index < 105; index += 1) {
      const extra = fake.createIssueDirect(`Cap ${String(index)}`, 'todo')
      await seedState(env, { issueId: extra.id, state: 'reviewing', since: 3000 + index, actorId: 'dsh:session-home-bot_1' })
    }
    const capped = await ownerService(env).listIssueStates()
    assert.equal(capped.length, 100)
  } finally {
    await env.dispose()
  }
})

test('listIssueStates surfaces Matter failures as bots/upstream-unavailable', async () => {
  const env = await createMatterEnv()
  try {
    await env.seedBot('bot_1')
    const fake = env.fake
    assert.ok(fake !== undefined)
    const issue = fake.createIssueDirect('Failing list', 'todo')
    await seedState(env, { issueId: issue.id, state: 'working', since: 100, actorId: 'dsh:session-home-bot_1' })
    fake.failNextApi.add('listBotStates')
    await assert.rejects(ownerService(env).listIssueStates(), (error: unknown) => {
      assert.equal((error as { code?: unknown }).code, 'bots/upstream-unavailable')
      return true
    })
  } finally {
    await env.dispose()
  }
})

test('answerAsk validates input, maps success, duplicate and failure codes, and wakes the owning Bot once', async () => {
  const env = await createMatterEnv()
  try {
    await env.seedBot('bot_1', { name: 'vela' })
    const fake = env.fake
    assert.ok(fake !== undefined)
    const issue = fake.createIssueDirect('Ask target', 'todo')
    await bindIssue(env, 'bot_1', issue.id)
    await seedState(env, {
      issueId: issue.id, state: 'needs_you', since: 123, actorId: 'dsh:session-home-bot_1',
      ask: { askId: 'ask-1', question: '周四还是周五发版？', options: [{ key: 'thu', label: '周四' }, { key: 'fri', label: '周五' }], recommendedKey: 'thu', askFreeText: true },
    })
    const service = ownerService(env)

    // Owner-only.
    await assert.rejects(nonOwnerService(env).answerAsk({
      requestId: 'ans-nonowner', issueId: issue.id, askId: 'ask-1', choices: ['thu'],
    }), (error: unknown) => (error as { code?: unknown }).code === 'bots/forbidden')

    // Request validation.
    const invalid = async (request: unknown, reason: string): Promise<void> => {
      await assert.rejects(service.answerAsk(request as never), (error: unknown) => {
        assert.equal((error as { code?: unknown }).code, 'bots/invalid')
        assert.equal((error as { details?: { reason?: string } }).details?.reason, reason)
        return true
      })
    }
    await invalid('not-an-object', 'must-be-object')
    await invalid({ issueId: issue.id, askId: 'ask-1' }, 'invalid')
    await invalid({ requestId: 'r1', issueId: '', askId: 'ask-1' }, 'required')
    await invalid({ requestId: 'r1', issueId: issue.id, askId: ' ' }, 'required')
    await invalid({ requestId: 'r1', issueId: issue.id, askId: 'ask-1', choices: 'thu' }, 'must-be-string-array')
    await invalid({ requestId: 'r1', issueId: issue.id, askId: 'ask-1', choices: [1] }, 'must-be-string-array')
    await invalid({ requestId: 'r1', issueId: issue.id, askId: 'ask-1', text: 5 }, 'must-be-string')
    assert.equal(fake.answerAskRequests.length, 0, 'invalid requests never reach Matter')

    // First answer succeeds and wakes the owning Bot with the fixed key.
    env.clock.value = 55_000
    const first = await service.answerAsk({
      requestId: 'ans-1', issueId: issue.id, askId: 'ask-1', choices: ['thu'], text: '尽快',
    })
    assert.equal(first.ok, true)
    assert.equal(typeof first.answeredAt, 'number')
    assert.equal(first.code, undefined)
    assert.equal(fake.answerAskRequests.length, 1)
    assert.deepEqual(fake.answerAskRequests[0], {
      requestId: 'ans-1', issueId: issue.id, askId: 'ask-1', choices: ['thu'], text: '尽快',
    })
    const wakes = env.outbox()
    assert.equal(wakes.length, 1)
    const wake = wakes[0] as Record<string, any>
    assert.equal(wake.botId, 'bot_1')
    assert.equal(wake.issueId, issue.id)
    assert.equal(wake.kind, 'question-answered')
    assert.equal(wake.idempotencyKey, `answer:${issue.id}:ask-1:${String(first.answeredAt)}`)
    assert.equal(wake.digestItem.kind, 'bots/answer')
    assert.equal(wake.digestItem.issueId, issue.id)
    assert.equal(wake.digestItem.fact, '老板已回答：选项=thu；文字=尽快')
    assert.ok(wake.digestItem.fact.length > 0)
    assert.equal(Buffer.byteLength(wake.digestItem.fact, 'utf8') <= 280, true)

    // Same requestId replay: Matter replays the cached answer; the stable key
    // dedupes the outbox row, so no second wake.
    const replay = await service.answerAsk({
      requestId: 'ans-1', issueId: issue.id, askId: 'ask-1', choices: ['thu'], text: '尽快',
    })
    assert.equal(replay.ok, true)
    assert.equal(replay.answeredAt, first.answeredAt)
    assert.equal(env.outbox().length, 1)

    // Duplicate answer: Matter reports already-answered; no second wake.
    const duplicate = await service.answerAsk({ requestId: 'ans-2', issueId: issue.id, askId: 'ask-1', choices: ['thu'] })
    assert.equal(duplicate.ok, false)
    assert.equal(duplicate.code, 'ask-already-answered')
    assert.equal(typeof duplicate.answeredAt, 'number')
    assert.equal(env.outbox().length, 1)

    // Unknown ask maps to the wire `ask-not-found` code.
    const missing = await service.answerAsk({ requestId: 'ans-3', issueId: issue.id, askId: 'ask-missing', text: 'x' })
    assert.deepEqual(missing, { ok: false, code: 'ask-not-found' })

    // Matter unavailable (503) maps to `matter-unavailable` and wakes nothing.
    fake.failNextApi.add('answerAsk')
    const unavailable = await service.answerAsk({ requestId: 'ans-4', issueId: issue.id, askId: 'ask-1', text: 'x' })
    assert.deepEqual(unavailable, { ok: false, code: 'matter-unavailable' })
    assert.equal(env.outbox().length, 1)
  } finally {
    await env.dispose()
  }
})

test('answerAsk calls Matter with the owner credential and falls back to the Bot PAT when no owner credential is mounted', async () => {
  const env = await createMatterEnv({ credentialToken: 'bot-token', ownerCredentialToken: 'owner-token', fake: { token: 'bot-token', additionalTokens: ['owner-token'] } })
  try {
    const fake = env.fake
    assert.ok(fake !== undefined)
    const issue = fake.createIssueDirect('Owner token ask', 'todo')
    await seedState(env, {
      issueId: issue.id,
      state: 'needs_you',
      since: 100,
      ask: { askId: 'ask-owner-token', question: 'go?', options: [{ key: 'y', label: 'Yes' }], askedAt: 100 },
    })
    fake.requests.length = 0
    const result = await env.matter.answerAsk({ requestId: 'ans-owner-token', issueId: issue.id, askId: 'ask-owner-token', choices: ['y'] })
    assert.equal(result.ok, true)
    const answerRequest = fake.requests.find(request => request.url.includes('/api/matterIssues/answerAsk'))
    assert.ok(answerRequest)
    assert.equal(answerRequest.authorization, 'Bearer owner-token')
    // Bot reads (listBotStates) still use the Bot PAT.
    fake.requests.length = 0
    await env.matter.listBotStates({ limit: 10 })
    const statesRequest = fake.requests.find(request => request.url.includes('/api/matterIssues/listBotStates'))
    assert.ok(statesRequest)
    assert.equal(statesRequest.authorization, 'Bearer bot-token')
  } finally {
    await env.dispose()
  }

  const fallback = await createMatterEnv({ credentialToken: 'bot-token', fake: { token: 'bot-token' } })
  try {
    const fake = fallback.fake
    assert.ok(fake !== undefined)
    const issue = fake.createIssueDirect('Fallback token ask', 'todo')
    await seedState(fallback, {
      issueId: issue.id,
      state: 'needs_you',
      since: 100,
      ask: { askId: 'ask-fallback-token', question: 'go?', options: [{ key: 'y', label: 'Yes' }], askedAt: 100 },
    })
    fake.requests.length = 0
    const result = await fallback.matter.answerAsk({ requestId: 'ans-fallback-token', issueId: issue.id, askId: 'ask-fallback-token', choices: ['y'] })
    assert.equal(result.ok, true)
    const answerRequest = fake.requests.find(request => request.url.includes('/api/matterIssues/answerAsk'))
    assert.ok(answerRequest)
    assert.equal(answerRequest.authorization, 'Bearer bot-token')
  } finally {
    await fallback.dispose()
  }
})

test('answerAsk wake key falls back to the pre-answer ask askedAt when Matter omits answeredAt', async () => {
  const env = await createMatterEnv()
  try {
    await env.seedBot('bot_1', { name: 'vela' })
    const fake = env.fake
    assert.ok(fake !== undefined)
    const issue = fake.createIssueDirect('No answeredAt', 'todo')
    await bindIssue(env, 'bot_1', issue.id)
    await seedState(env, {
      issueId: issue.id, state: 'needs_you', since: 880, actorId: 'dsh:session-home-bot_1',
      ask: { askId: 'ask-fb', question: 'Ship?', options: [], askFreeText: true },
    })
    const stubMatter = {
      isConfigured: () => true,
      listBotStates: env.matter.listBotStates.bind(env.matter),
      answerAsk: async () => ({ ok: true }),
    }
    const service = new BotAdminService(new Context(), {
      ready: Promise.resolve(env.domain),
      now: () => env.clock.value,
      config: env.config,
      optionalServices: OPTIONAL_ABSENT,
      store: env.store,
      matter: stubMatter as never,
      wake: env.wake,
      mutationQueue: env.queue,
    })
    const result = await service.answerAsk({ requestId: 'ans-fb', issueId: issue.id, askId: 'ask-fb', text: 'go' })
    assert.equal(result.ok, true)
    const wake = env.outbox()[0] as Record<string, any>
    assert.equal(wake.idempotencyKey, `answer:${issue.id}:ask-fb:880`)
  } finally {
    await env.dispose()
  }
})

test('answerAsk resolves the Bot from worker_runs when the ask state has no session actor', async () => {
  const env = await createMatterEnv()
  try {
    await env.seedBot('bot_1', { name: 'vela' })
    await env.seedBot('bot_2', { name: 'linmo' })
    const fake = env.fake
    assert.ok(fake !== undefined)
    const issue = fake.createIssueDirect('Worker-bound ask', 'todo')
    await bindIssue(env, 'bot_2', issue.id)
    await seedWorkerRun(env, { workerRunId: 'wr_1', issueId: issue.id, botId: 'bot_2', status: 'waiting', updatedAt: 5 })
    await seedState(env, {
      issueId: issue.id, state: 'needs_you', since: 500, actorId: 'owner',
      ask: { askId: 'ask-w', question: 'Continue?', options: [], askFreeText: true },
    })
    const result = await ownerService(env).answerAsk({ requestId: 'ans-w', issueId: issue.id, askId: 'ask-w', text: '继续' })
    assert.equal(result.ok, true)
    const wake = env.outbox()[0] as Record<string, any>
    assert.equal(wake.botId, 'bot_2')
    assert.equal(wake.digestItem.fact, '老板已回答：文字=继续')
  } finally {
    await env.dispose()
  }
})

test('answerAsk wakes again when a Bot re-asks the same askId and gets a second answer', async () => {
  const env = await createMatterEnv()
  try {
    await env.seedBot('bot_1', { name: 'vela' })
    const fake = env.fake
    assert.ok(fake !== undefined)
    const issue = fake.createIssueDirect('Re-asked target', 'todo')
    await bindIssue(env, 'bot_1', issue.id)
    const askTools = createAskTools({
      store: env.store,
      matter: env.matter,
      ready: Promise.resolve(env.domain),
      now: () => env.clock.value,
    })
    const byName = new Map(askTools.map(definition => [definition.name, definition]))
    const askOwner = byName.get('ask_owner')
    assert.ok(askOwner)
    const home = { agent: { id: 'session-home-bot_1', session: { id: 'session-home-bot_1' } }, signal: new AbortController().signal } as never
    const service = ownerService(env)

    // Round 1: ask, answer, wake keyed by the first answer instant.
    env.clock.value = 11_000
    await askOwner.execute({ issueId: issue.id, askId: 'ask-r', question: 'Ship v1?', options: [{ key: 'yes', label: 'Yes' }] }, home)
    const first = await service.answerAsk({ requestId: 'ans-r1', issueId: issue.id, askId: 'ask-r', choices: ['yes'], text: 'v1 go' })
    assert.equal(first.ok, true)
    assert.equal(env.outbox().length, 1)
    const firstWake = env.outbox()[0] as Record<string, any>
    assert.equal(firstWake.idempotencyKey, `answer:${issue.id}:ask-r:${String(first.answeredAt)}`)
    assert.equal(firstWake.digestItem.fact, '老板已回答：选项=yes；文字=v1 go')

    // Bot reads the answer, then asks again with the same askId.
    env.clock.value = 22_000
    await askOwner.execute({ issueId: issue.id, askId: 'ask-r', question: 'Ship v2?', options: [{ key: 'yes', label: 'Yes' }] }, home)

    // Round 2: a new answer gets a new wake key and a new outbox row.
    const second = await service.answerAsk({ requestId: 'ans-r2', issueId: issue.id, askId: 'ask-r', choices: ['yes'], text: 'v2 go' })
    assert.equal(second.ok, true)
    assert.notEqual(second.answeredAt, first.answeredAt)
    assert.equal(env.outbox().length, 2)
    const secondWake = env.outbox()[1] as Record<string, any>
    assert.equal(secondWake.kind, 'question-answered')
    assert.equal(secondWake.idempotencyKey, `answer:${issue.id}:ask-r:${String(second.answeredAt)}`)
    assert.notEqual(secondWake.idempotencyKey, firstWake.idempotencyKey)
    assert.equal(secondWake.digestItem.fact, '老板已回答：选项=yes；文字=v2 go')

    // Replaying round 2's requestId keeps the same wake; duplicate and
    // already-answered calls add none.
    const replay = await service.answerAsk({ requestId: 'ans-r2', issueId: issue.id, askId: 'ask-r', choices: ['yes'], text: 'v2 go' })
    assert.equal(replay.ok, true)
    assert.equal(replay.answeredAt, second.answeredAt)
    const duplicate = await service.answerAsk({ requestId: 'ans-r3', issueId: issue.id, askId: 'ask-r', choices: ['yes'] })
    assert.equal(duplicate.ok, false)
    assert.equal(duplicate.code, 'ask-already-answered')
    assert.equal(env.outbox().length, 2)
  } finally {
    await env.dispose()
  }
})

test('answerAsk skips the wake when no Bot resolves and still returns success', async () => {
  const env = await createMatterEnv()
  try {
    const fake = env.fake
    assert.ok(fake !== undefined)
    const issue = fake.createIssueDirect('Unbound ask', 'todo')
    await seedState(env, {
      issueId: issue.id, state: 'needs_you', since: 600, actorId: 'owner',
      ask: { askId: 'ask-u', question: 'Hello?', options: [], askFreeText: true },
    })
    const result = await ownerService(env).answerAsk({ requestId: 'ans-u', issueId: issue.id, askId: 'ask-u', text: 'hi' })
    assert.equal(result.ok, true)
    assert.equal(env.outbox().length, 0)
  } finally {
    await env.dispose()
  }
})

test('answerAsk wake enqueue failure is logged and does not fail the answer', async () => {
  const env = await createMatterEnv()
  try {
    await env.seedBot('bot_1', { name: 'vela' })
    const fake = env.fake
    assert.ok(fake !== undefined)
    const issue = fake.createIssueDirect('Wake failure', 'todo')
    await bindIssue(env, 'bot_1', issue.id)
    await seedState(env, {
      issueId: issue.id, state: 'needs_you', since: 700, actorId: 'dsh:session-home-bot_1',
      ask: { askId: 'ask-f', question: 'Ship?', options: [], askFreeText: true },
    })
    const failingWake = {
      async enqueue(): Promise<never> {
        throw new Error('outbox unavailable')
      },
    }
    const service = new BotAdminService(new Context(), {
      ready: Promise.resolve(env.domain),
      now: () => env.clock.value,
      config: env.config,
      optionalServices: OPTIONAL_ABSENT,
      store: env.store,
      matter: env.matter,
      wake: failingWake as never,
      mutationQueue: env.queue,
    })
    const result = await service.answerAsk({ requestId: 'ans-f', issueId: issue.id, askId: 'ask-f', text: 'ok' })
    assert.equal(result.ok, true)
    assert.equal(env.outbox().length, 0)
  } finally {
    await env.dispose()
  }
})

test('answerAsk without configured Matter returns matter-unavailable without crashing', async () => {
  const env = await createMatterEnv({ fake: false })
  try {
    const config = Config({ matter: { baseUrl: '' } } as BotsConfig) as BotsConfig
    const service = new BotAdminService(new Context(), {
      ready: Promise.resolve(env.domain),
      now: () => env.clock.value,
      config,
      optionalServices: OPTIONAL_ABSENT,
      store: env.store,
      matter: env.matter,
      wake: env.wake,
      mutationQueue: env.queue,
    })
    const result = await service.answerAsk({ requestId: 'ans-x', issueId: 'ISS-1', askId: 'ask-x', text: 'hi' })
    assert.deepEqual(result, { ok: false, code: 'matter-unavailable' })
  } finally {
    await env.dispose()
  }
})

test('HttpMatterClient speaks listBotStates/answerAsk/getActivity envelopes', async () => {
  const env = await createMatterEnv()
  try {
    const fake = env.fake
    assert.ok(fake !== undefined)
    const issue = fake.createIssueDirect('Client methods', 'todo')
    await seedState(env, {
      issueId: issue.id, state: 'needs_you', since: 1000, actorId: 'dsh:sess-1',
      ask: { askId: 'ask-c', question: 'Ship?', options: [{ key: 'y', label: 'Y' }], recommendedKey: 'y', multi: false, askFreeText: true, askedBy: 'vela' },
    })
    const client = await env.matter.getClient()
    const states = await client.listBotStates!({ limit: 10 })
    assert.equal(states.length, 1)
    assert.equal(states[0]?.issueId, issue.id)
    assert.equal(states[0]?.state, 'needs_you')
    assert.equal(states[0]?.ask?.askedBy, 'vela')

    const page = await client.getActivity!({ issueId: issue.id, limit: 10 })
    assert.equal(page.items.length, 2)
    assert.ok(page.items.some(item => item.eventType === 'bots/ask' && item.kind === 'ask'))

    const answered = await client.answerAsk!({ requestId: 'r-client', issueId: issue.id, askId: 'ask-c', choices: ['y'] })
    assert.equal(answered.ok, true)
    assert.notEqual(answered.duplicate, true)
    const again = await client.answerAsk!({ requestId: 'r-client-2', issueId: issue.id, askId: 'ask-c', text: 'tap' })
    assert.equal(again.ok, false)
    assert.equal(again.code, 'ask-already-answered')
    assert.equal(again.duplicate, true)

    // A missing ask comes back as Matter's real `issue/invalid` envelope with
    // `details{field:'askId', reason:'ask-not-found'}` (not a 200 value row).
    await assert.rejects(
      client.answerAsk!({ requestId: 'r-client-3', issueId: issue.id, askId: 'ask-missing', text: 'x' }),
      (error: unknown) => {
        assert.equal((error as { code?: unknown }).code, 'matter/invalid')
        assert.deepEqual((error as { details?: unknown }).details, { field: 'askId', reason: 'ask-not-found' })
        return true
      },
    )
    // BotMatter maps that envelope onto the stable `ask-not-found` result code.
    assert.deepEqual(
      await env.matter.answerAsk({ requestId: 'r-client-4', issueId: issue.id, askId: 'ask-missing', text: 'x' }),
      { ok: false, code: 'ask-not-found' },
    )
  } finally {
    await env.dispose()
  }
})
