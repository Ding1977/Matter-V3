import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { Config } from '../src/host/config.ts'
import type { Config as BotsConfig } from '../src/host/config.ts'
import { DshAdapter, type DshAgentLike } from '../src/host/worker-dsh.ts'
import { WORKER_PROMPT_MAX_BYTES, type WorkerSpec } from '../src/host/worker-types.ts'
import { provide } from './support.ts'

interface FakeSession {
  readonly id: string
  readonly header: { readonly cwd?: string; readonly agentPreset?: string; readonly origin?: string }
}

interface FakeAgent extends DshAgentLike {
  status: 'idle' | 'running'
  readonly session: FakeSession
  readonly messages: { followup: unknown[]; steer: unknown[] }
  readonly modelSelections: unknown[]
  readonly cancels: unknown[]
  readonly model: {
    select(selection: { readonly provider: string; readonly model: string; readonly reasoningEffort?: string }): void
    current(): { readonly provider: string; readonly model: string; readonly reasoningEffort?: string } | undefined
  }
}

interface DshEnv {
  readonly ctx: Context
  readonly config: BotsConfig
  readonly adapter: DshAdapter
  readonly agents: Map<string, FakeAgent>
  readonly creates: Array<Record<string, unknown>>
  readonly permissionSets: Array<{ readonly sessionId: string; readonly preset: string }>
  readonly usage: Map<string, { readonly turns: number; readonly lastAssistantText?: string }>
  readonly gitStats: Map<string, string>
  readonly botPermissions: Map<string, string>
  readonly resumeCalls: string[]
  setResolveError(sessionId: string, error: unknown): void
  defaultPreset: string
  addAgent(sessionId: string, cwd?: string, preset?: string): FakeAgent
  emitTurnEnd(session: FakeSession, reason: unknown): void
  dispose(): Promise<void>
}

async function createDshEnv(options: { readonly brokenPreset?: boolean; readonly missingController?: boolean; readonly missingPresetsService?: boolean; readonly withProjection?: boolean } = {}): Promise<DshEnv> {
  const ctx = new Context()
  const config = Config({} as BotsConfig) as BotsConfig
  const agents = new Map<string, FakeAgent>()
  const creates: Array<Record<string, unknown>> = []
  const permissionSets: Array<{ readonly sessionId: string; readonly preset: string }> = []
  const usage = new Map<string, { readonly turns: number; readonly lastAssistantText?: string }>()
  const gitStats = new Map<string, string>()
  const botPermissions = new Map<string, string>()
  const resumeCalls: string[] = []
  const resolveErrors = new Map<string, unknown>()
  const currentBySession = new Map<string, string>()
  const presets: Record<string, { readonly sandbox: string; readonly approval: string }> = {
    'danger-full-access': { sandbox: 'danger-full-access', approval: 'never' },
    'workspace-write': { sandbox: 'workspace-write', approval: 'ask' },
    'read-only': { sandbox: 'read-only', approval: 'ask' },
  }
  const defaultPreset = { value: 'workspace-write' }
  const env = {
    ctx,
    config,
    creates,
    permissionSets,
    usage,
    gitStats,
    botPermissions,
    resumeCalls,
    defaultPreset: 'workspace-write',
  } as unknown as DshEnv & { defaultPreset: string }
  let counter = 0
  const addAgent = (sessionId: string, cwd?: string, preset?: string): FakeAgent => {
    const session: FakeSession = {
      id: sessionId,
      header: { ...(cwd === undefined ? {} : { cwd }), ...(preset === undefined ? {} : { agentPreset: preset }) },
    }
    const agent: FakeAgent = {
      id: sessionId,
      status: 'idle',
      session,
      messages: { followup: [], steer: [] },
      modelSelections: [],
      cancels: [],
      model: {
        select(selection) { agent.modelSelections.push(selection) },
        current() { return { provider: 'default', model: 'default-model' } },
      },
      followup(message: unknown) { agent.messages.followup.push(message) },
      steer(message: unknown) { agent.messages.steer.push(message) },
      cancel(cause: unknown) { agent.cancels.push(cause); agent.status = 'idle' },
    }
    agents.set(sessionId, agent)
    return agent
  }
  provide(ctx, 'agents', {
    get: (id: string) => agents.get(id),
    list: () => [...agents.values()],
    resume: async ({ resumeSessionId }: { readonly resumeSessionId: string }) => {
      resumeCalls.push(resumeSessionId)
      if (resumeSessionId !== 'session-cold') throw new Error('session not found')
      const agent = addAgent(resumeSessionId, '/tmp/resumed', 'matter-worker')
      return { agent }
    },
  })
  if (options.missingController !== true) {
    provide(ctx, 'sessionController', {
      create: async (request: Record<string, unknown>) => {
        creates.push(request)
        counter += 1
        const sessionId = `session-worker-${counter}`
        addAgent(sessionId, typeof request.cwd === 'string' ? request.cwd : undefined, typeof request.agentPreset === 'string' ? request.agentPreset : undefined)
        return { sessionId, ...(typeof request.agentPreset === 'string' ? { agentPreset: request.agentPreset } : {}) }
      },
      resolveAgent: async (sessionId: string) => {
        if (resolveErrors.has(sessionId)) return { error: resolveErrors.get(sessionId) }
        const agent = agents.get(sessionId)
        if (agent === undefined) return { error: { code: 'session/not-found', message: 'not found', details: { sessionId } } }
        return { agent }
      },
    })
  }
  provide(ctx, 'agentPresets', {
    resolve: async (id?: string) => {
      if (options.brokenPreset === true) return { id: id ?? 'matter-worker', broken: 'missing dependency' }
      if (id !== config.workerPreset) throw { code: 'agent-preset/not-found' }
      return { id }
    },
    list: async () => [{ id: config.workerPreset, ...(options.brokenPreset === true ? { broken: 'missing dependency' } : {}) }],
  })
  if (options.missingPresetsService !== true) {
    provide(ctx, 'permissionPresets', {
      defaultPreset: defaultPreset.value,
      resolve(name: string) {
        const spec = presets[name]
        if (spec === undefined) throw new Error(`unknown preset ${name}`)
        return spec
      },
      current(session: FakeSession) {
        return currentBySession.get(session.id) ?? 'danger-full-access'
      },
      set(session: FakeSession, name: string) {
        permissionSets.push({ sessionId: session.id, preset: name })
        currentBySession.set(session.id, name)
      },
      setPreset(request: { readonly sessionId: string; readonly preset: string }) {
        permissionSets.push({ sessionId: request.sessionId, preset: request.preset })
        currentBySession.set(request.sessionId, request.preset)
      },
    })
  }
  if (options.withProjection === true) {
    // In-memory `sessionProjections` stub: folds registered units over events emitted on the context.
    const eventLog = new Map<string, Array<Record<string, unknown>>>()
    const registered = new Map<string, { readonly init: () => unknown; readonly apply: (state: unknown, event: unknown) => unknown; readonly stateSchema: unknown; readonly key: string; readonly stateVersion: number }>()
    const emitter = ctx as unknown as { on: (name: string, cb: (...args: unknown[]) => void) => () => void }
    emitter.on('session/event', (session: unknown, event: unknown) => {
      const id = session !== null && typeof session === 'object' && typeof (session as { id?: unknown }).id === 'string'
        ? (session as { id: string }).id
        : undefined
      if (id === undefined) return
      const list = eventLog.get(id) ?? []
      list.push(event as Record<string, unknown>)
      eventLog.set(id, list)
    })
    provide(ctx, 'sessionProjections', {
      register: async (definition: Record<string, unknown>) => {
        registered.set(String(definition.key), definition as never)
        const handle: { stateOf(session: unknown): unknown; readerFor(session: unknown): () => unknown; dispose(): Promise<void> } = {
          stateOf: (session: unknown) => {
            const def = registered.get(String(definition.key))
            if (def === undefined) throw new Error('unit not registered')
            const id = session !== null && typeof session === 'object' ? (session as { id?: unknown }).id : undefined
            const events = typeof id === 'string' ? eventLog.get(id) ?? [] : []
            let state = def.init()
            for (const event of events) state = def.apply(state, event)
            return state
          },
          readerFor: (session: unknown) => () => handle.stateOf(session),
          dispose: async () => { registered.delete(String(definition.key)) },
        }
        return handle
      },
      onChanged: () => () => undefined,
    })
  }
  const todoWrites: Array<Record<string, unknown>> = []
  const adapter = new DshAdapter({
    ctx,
    config,
    botPermission: async (botId) => botPermissions.get(botId),
    readUsageState: async (sessionId) => usage.get(sessionId),
    gitDiffStat: async (worktree) => gitStats.get(worktree),
    now: () => 1000,
    projection: {
      async observeTodoWrite(input) { todoWrites.push(input as unknown as Record<string, unknown>) },
      async observeWorkerTerminal() {},
    },
  })
  const envWithHelpers = env as DshEnv
  ;(envWithHelpers as unknown as { adapter: DshAdapter; agents: Map<string, FakeAgent> }).adapter = adapter
  ;(envWithHelpers as unknown as { adapter: DshAdapter; agents: Map<string, FakeAgent> }).agents = agents
  envWithHelpers.addAgent = addAgent
  envWithHelpers.setResolveError = (sessionId, error) => { resolveErrors.set(sessionId, error) }
  envWithHelpers.emitTurnEnd = (session, reason) => {
    const emitter = ctx as unknown as { emit(name: string, ...args: unknown[]): void }
    emitter.emit('session/event', session, { type: 'turn/end', data: { turn: 1, reason } })
  }
  ;(envWithHelpers as unknown as { todoWrites: Array<Record<string, unknown>> }).todoWrites = todoWrites
  ;(envWithHelpers as unknown as { emitEvent(session: unknown, event: Record<string, unknown>): void }).emitEvent = (session, event) => {
    const emitter = ctx as unknown as { emit(name: string, ...args: unknown[]): void }
    emitter.emit('session/event', session, event)
  }
  envWithHelpers.dispose = async () => {
    adapter.dispose()
  }
  Object.defineProperty(envWithHelpers, 'defaultPreset', {
    get: () => defaultPreset.value,
    set: (value: string) => { defaultPreset.value = value },
    enumerable: true,
  })
  return envWithHelpers
}

const baseSpec: WorkerSpec = {
  issueId: 'ISS-1',
  goal: 'Fix the bug',
  instructions: 'Run the tests',
  acceptance: 'All green',
}

const startCtx = {
  workerRunId: 'wr_1',
  botId: 'bot_1',
  signal: new AbortController().signal,
  worktree: '/tmp/worktree-1',
}

test('DshAdapter detect checks Host services and workerPreset availability', async () => {
  const missing = await createDshEnv({ missingController: true })
  try {
    const detected = await missing.adapter.detect()
    assert.equal(detected.available, false)
    assert.match(detected.detail ?? '', /missing:.*sessionController/)
  } finally {
    await missing.dispose()
  }

  const broken = await createDshEnv({ brokenPreset: true })
  try {
    const detected = await broken.adapter.detect()
    assert.equal(detected.available, false)
    assert.equal(detected.detail, 'preset-broken:matter-worker')
  } finally {
    await broken.dispose()
  }

  // Without `sessionProjections` the adapter degrades explicitly instead of failing.
  const ok = await createDshEnv()
  try {
    const detected = await ok.adapter.detect()
    assert.equal(detected.available, true)
    assert.equal(detected.command, 'sessionController')
    assert.equal(detected.detail, 'preset:matter-worker projection:degraded')
  } finally {
    await ok.dispose()
  }

  const projected = await createDshEnv({ withProjection: true })
  try {
    const detected = await projected.adapter.detect()
    assert.equal(detected.available, true)
    assert.equal(detected.detail, 'preset:matter-worker')
  } finally {
    await projected.dispose()
  }
})

test('DshAdapter creates a top-level worker session with bounded task delivery and clamped permissions', async () => {
  const env = await createDshEnv()
  try {
    env.botPermissions.set('bot_1', 'workspace-write')
    const handle = await env.adapter.start({
      ...baseSpec,
      model: { provider: 'p1', model: 'm1', reasoningEffort: 'high' },
      permissionMode: 'danger-full-access',
    }, startCtx)
    assert.equal(env.creates.length, 1)
    assert.deepEqual(env.creates[0], { cwd: '/tmp/worktree-1', agentPreset: 'matter-worker' })
    assert.equal(handle.sessionId, 'session-worker-1')
    assert.equal(handle.worktree, '/tmp/worktree-1')
    // Wider requested preset is clamped to the Bot ceiling.
    assert.deepEqual(env.permissionSets, [{ sessionId: 'session-worker-1', preset: 'workspace-write' }])
    assert.deepEqual(handle.permissionSnapshot, { preset: 'workspace-write', sandbox: 'workspace-write', approval: 'ask' })
    const agent = env.agents.get('session-worker-1') as FakeAgent
    assert.deepEqual(agent.modelSelections, [{ provider: 'p1', model: 'm1', reasoningEffort: 'high' }])
    assert.equal(agent.messages.followup.length, 1)
    const message = agent.messages.followup[0] as { source: { kind: string }; content: Array<{ type: string; text: string }> }
    assert.equal(message.source.kind, 'dsh-bots-worker')
    const text = message.content[0]?.text ?? ''
    assert.match(text, /\[Matter Worker Task\]/)
    assert.match(text, /Fix the bug/)
    assert.match(text, /Run the tests/)
    assert.match(text, /All green/)
    assert.ok(Buffer.byteLength(text, 'utf8') <= WORKER_PROMPT_MAX_BYTES)

    // Narrower explicit preset is applied instead of the ceiling.
    const narrow = await env.adapter.start({ ...baseSpec, permissionMode: 'read-only' }, startCtx)
    assert.deepEqual(narrow.permissionSnapshot, { preset: 'read-only', sandbox: 'read-only', approval: 'ask' })
    assert.ok(env.permissionSets.some(entry => entry.sessionId === narrow.sessionId && entry.preset === 'read-only'))

    // Unknown preset is rejected.
    await assert.rejects(env.adapter.start({ ...baseSpec, permissionMode: 'nope' }, startCtx), (error: unknown) => {
      assert.equal((error as { code?: unknown }).code, 'permission_preset_unknown')
      return true
    })

    // Oversized instructions are truncated into the bounded prompt.
    const big = await env.adapter.start({ ...baseSpec, instructions: 'x'.repeat(20_000) }, startCtx)
    const bigAgent = env.agents.get(big.sessionId as string) as FakeAgent
    const bigMessage = bigAgent.messages.followup[0] as { content: Array<{ text: string }> }
    assert.ok(Buffer.byteLength(bigMessage.content[0]?.text ?? '', 'utf8') <= WORKER_PROMPT_MAX_BYTES)
    assert.match(bigMessage.content[0]?.text ?? '', /Fix the bug/)
  } finally {
    await env.dispose()
  }
})

test('DshAdapter settles on durable turn/end with bounded summary, evidence, links, and failure classification', async () => {
  const env = await createDshEnv()
  try {
    env.botPermissions.set('bot_1', 'workspace-write')
    const handle = await env.adapter.start(baseSpec, startCtx)
    const sessionId = handle.sessionId as string
    const agent = env.agents.get(sessionId) as FakeAgent
    assert.equal(agent.status, 'idle')
    env.usage.set(sessionId, { turns: 1, lastAssistantText: 'Fixed the bug. PR https://example.test/pr/7 ready.' })
    env.gitStats.set('/tmp/worktree-1', 'src/a.ts | 2 +-')
    const waitPromise = env.adapter.wait(handle, { signal: new AbortController().signal, timeoutMs: 5000 })
    env.emitTurnEnd(agent.session, { kind: 'completed' })
    const status = await waitPromise
    assert.equal(status.state, 'succeeded')
    assert.equal(status.result?.status, 'succeeded')
    assert.match(status.result?.summary ?? '', /Fixed the bug/)
    assert.equal(status.result?.evidence?.[0]?.ref, 'git diff --stat')
    assert.equal(status.result?.evidence?.[0]?.note, 'src/a.ts | 2 +-')
    assert.deepEqual(status.result?.links, [{ kind: 'pr', value: 'https://example.test/pr/7' }])
    // Duplicate turn/end callbacks do not change the settled record.
    env.emitTurnEnd(agent.session, { kind: 'completed' })
    const after = await env.adapter.status(handle)
    assert.equal(after.state, 'succeeded')
    assert.match(after.result?.summary ?? '', /Fixed the bug/)

    // Retryable LLM error.
    const errHandle = await env.adapter.start(baseSpec, startCtx)
    const errAgent = env.agents.get(errHandle.sessionId as string) as FakeAgent
    const errWait = env.adapter.wait(errHandle, { signal: new AbortController().signal, timeoutMs: 5000 })
    env.emitTurnEnd(errAgent.session, { kind: 'error', error: { code: 'NETWORK_ERROR', message: 'network down' } })
    const errStatus = await errWait
    assert.equal(errStatus.state, 'failed')
    assert.equal(errStatus.error?.code, 'NETWORK_ERROR')
    assert.equal(errStatus.error?.retryable, true)
    assert.match(errStatus.error?.message ?? '', /network down/)

    // Approval denial is permanent.
    const deniedHandle = await env.adapter.start(baseSpec, startCtx)
    const deniedAgent = env.agents.get(deniedHandle.sessionId as string) as FakeAgent
    const deniedWait = env.adapter.wait(deniedHandle, { signal: new AbortController().signal, timeoutMs: 5000 })
    env.emitTurnEnd(deniedAgent.session, { kind: 'error', error: { code: 'APPROVAL_DENIED', message: 'approval denied' } })
    const deniedStatus = await deniedWait
    assert.equal(deniedStatus.state, 'failed')
    assert.equal(deniedStatus.error?.retryable, false)

    // Interrupted turn is retryable.
    const interruptedHandle = await env.adapter.start(baseSpec, startCtx)
    const interruptedAgent = env.agents.get(interruptedHandle.sessionId as string) as FakeAgent
    const interruptedWait = env.adapter.wait(interruptedHandle, { signal: new AbortController().signal, timeoutMs: 5000 })
    env.emitTurnEnd(interruptedAgent.session, { kind: 'interrupted' })
    const interruptedStatus = await interruptedWait
    assert.equal(interruptedStatus.state, 'failed')
    assert.equal(interruptedStatus.error?.code, 'interrupted')
    assert.equal(interruptedStatus.error?.retryable, true)
  } finally {
    await env.dispose()
  }
})

test('DshAdapter send steers running workers, follow-ups idle ones, and stop cancels with reason mapping', async () => {
  const env = await createDshEnv()
  try {
    env.botPermissions.set('bot_1', 'workspace-write')
    const handle = await env.adapter.start(baseSpec, startCtx)
    const agent = env.agents.get(handle.sessionId as string) as FakeAgent
    agent.status = 'running'
    await env.adapter.send(handle, { kind: 'steer', text: 'Change plan' })
    assert.equal(agent.messages.steer.length, 1)
    const steerMessage = agent.messages.steer[0] as { source: { kind: string }; content: Array<{ text: string }> }
    assert.equal(steerMessage.source.kind, 'dsh-bots-worker')
    assert.equal(steerMessage.content[0]?.text, 'Change plan')
    agent.status = 'idle'
    await env.adapter.send(handle, { kind: 'steer', text: 'Next turn' })
    assert.equal(agent.messages.followup.length, 2)

    // User stop -> canceled.
    const cancelWait = env.adapter.wait(handle, { signal: new AbortController().signal, timeoutMs: 5000 })
    await env.adapter.stop(handle, 'user requested')
    const canceled = await cancelWait
    assert.equal(canceled.state, 'canceled')
    assert.deepEqual(agent.cancels[0], { kind: 'hook', reason: 'user requested' })

    // Timeout stop -> failed/timeout/retryable.
    const timeoutHandle = await env.adapter.start(baseSpec, startCtx)
    const timeoutAgent = env.agents.get(timeoutHandle.sessionId as string) as FakeAgent
    const timeoutWait = env.adapter.wait(timeoutHandle, { signal: new AbortController().signal, timeoutMs: 5000 })
    await env.adapter.stop(timeoutHandle, 'timeout')
    const timedOut = await timeoutWait
    assert.equal(timedOut.state, 'failed')
    assert.equal(timedOut.error?.code, 'timeout')
    assert.equal(timedOut.error?.retryable, true)
    assert.equal(timeoutAgent.cancels.length, 1)
  } finally {
    await env.dispose()
  }
})

test('DshAdapter attach and status reconcile restarted sessions by sessionId with agents.resume fallback', async () => {
  const env = await createDshEnv()
  try {
    env.addAgent('session-existing', '/tmp/existing-cwd', 'matter-worker')
    const attached = await env.adapter.attach({ sessionId: 'session-existing' })
    assert.equal(attached?.externalId, 'session-existing')
    assert.equal(attached?.worktree, '/tmp/existing-cwd')

    // Missing live agent resolves through the controller/resume fallback.
    env.setResolveError('session-cold', { code: 'session/not-found', message: 'not found' })
    const resumed = await env.adapter.attach({ sessionId: 'session-cold' })
    assert.equal(resumed?.sessionId, 'session-cold')
    assert.ok(env.resumeCalls.includes('session-cold'))

    const missing = await env.adapter.attach({ sessionId: 'session-absent', workerId: 'session-absent' })
    assert.equal(missing, undefined)

    // Reconciled status reads the usage projection for the persisted session.
    env.usage.set('session-existing', { turns: 2, lastAssistantText: 'Recovered result' })
    const succeeded = await env.adapter.status({ externalId: 'session-existing', sessionId: 'session-existing' })
    assert.equal(succeeded.state, 'succeeded')
    assert.equal(succeeded.detail, 'reconciled')
    assert.equal(succeeded.result?.summary, 'Recovered result')

    env.addAgent('session-no-text', '/tmp/cwd', 'matter-worker')
    env.usage.set('session-no-text', { turns: 1 })
    const failed = await env.adapter.status({ externalId: 'session-no-text', sessionId: 'session-no-text' })
    assert.equal(failed.state, 'failed')
    assert.equal(failed.error?.code, 'interrupted')
    assert.equal(failed.error?.retryable, true)

    const lost = await env.adapter.status({ externalId: 'session-gone', sessionId: 'session-gone' })
    assert.equal(lost.state, 'failed')
    assert.equal(lost.error?.code, 'worker_session_lost')
    assert.equal(lost.error?.retryable, true)
  } finally {
    await env.dispose()
  }
})


test('DshAdapter derives running/terminal status from the dsh-bots-worker projection and degrades without sessionProjections', async () => {
  const env = await createDshEnv({ withProjection: true })
  try {
    env.botPermissions.set('bot_1', 'workspace-write')
    const handle = await env.adapter.start(baseSpec, startCtx)
    const sessionId = handle.sessionId as string
    const agent = env.agents.get(sessionId) as FakeAgent
    const emit = (env as unknown as { emitEvent(session: unknown, event: Record<string, unknown>): void }).emitEvent
    // Before the loop commits `turn/start`, the projected session has not opened a turn yet.
    assert.equal((await env.adapter.status(handle)).state, 'waiting')
    emit(agent.session, { type: 'turn/start', data: { turn: 1 }, seq: 1, time: 1000 })
    assert.equal((await env.adapter.status(handle)).state, 'running')
    emit(agent.session, { type: 'step/start', data: { turn: 1, step: 1 }, seq: 2, time: 1001 })
    // The projection state drives wait settlement on turn/end (no adapter-side record).
    env.usage.set(sessionId, { turns: 1, lastAssistantText: 'Projected result' })
    const waiting = env.adapter.wait(handle, { signal: new AbortController().signal, timeoutMs: 5000 })
    env.emitTurnEnd(agent.session, { kind: 'completed' })
    const settled = await waiting
    assert.equal(settled.state, 'succeeded')
    assert.equal(settled.result?.summary, 'Projected result')

    // A failed turn/end is derived from the projection state as well.
    const failedHandle = await env.adapter.start(baseSpec, startCtx)
    const failedAgent = env.agents.get(failedHandle.sessionId as string) as FakeAgent
    const failedWait = env.adapter.wait(failedHandle, { signal: new AbortController().signal, timeoutMs: 5000 })
    env.emitTurnEnd(failedAgent.session, { kind: 'error', error: { code: 'RATE_LIMITED', message: 'slow down' } })
    const failedStatus = await failedWait
    assert.equal(failedStatus.state, 'failed')
    assert.equal(failedStatus.error?.code, 'RATE_LIMITED')
    assert.equal(failedStatus.error?.retryable, true)
  } finally {
    await env.dispose()
  }

  // Degraded fallback: no `sessionProjections` — the adapter still observes
  // `turn/end` itself and reports `projection:degraded` from detect().
  const degraded = await createDshEnv()
  try {
    degraded.botPermissions.set('bot_1', 'workspace-write')
    const handle = await degraded.adapter.start(baseSpec, startCtx)
    const agent = degraded.agents.get(handle.sessionId as string) as FakeAgent
    degraded.usage.set(handle.sessionId as string, { turns: 1, lastAssistantText: 'Degraded result' })
    const waiting = degraded.adapter.wait(handle, { signal: new AbortController().signal, timeoutMs: 5000 })
    degraded.emitTurnEnd(agent.session, { kind: 'completed' })
    const settled = await waiting
    assert.equal(settled.state, 'succeeded')
    assert.equal(settled.result?.summary, 'Degraded result')
  } finally {
    await degraded.dispose()
  }
})

test('DshAdapter native worktree strategy creates the worker worktree through ctx.worktrees and reports adapter', async () => {
  const env = await createDshEnv({ withProjection: true })
  try {
    env.botPermissions.set('bot_1', 'workspace-write')
    const calls: Array<{ agentId: string; request: unknown }> = []
    let mode: 'ok' | 'reject' = 'ok'
    provide(env.ctx, 'worktrees', {
      async create(agent: { id: string }, request: unknown) {
        if (mode === 'reject') throw Object.assign(new Error('host unsupported'), { code: 'WORKTREE_HOST_UNSUPPORTED' })
        calls.push({ agentId: agent.id, request })
        return { path: '/tmp/native-worktree', branch: (request as { name?: string }).name ?? 'dsh-x', baseCommit: 'a'.repeat(40), repositoryRoot: '/tmp/repo' }
      },
    })
    const handle = await env.adapter.start(
      { ...baseSpec, repo: '/tmp/repo', worktree: { base: 'main', branch: 'matter-worker-1' } },
      { ...startCtx, worktree: '/tmp/repo', repo: '/tmp/repo', worktreeStrategy: 'dsh-worktrees' },
    )
    assert.equal(handle.worktree, '/tmp/native-worktree')
    assert.equal(handle.worktreeAdapter, 'dsh-worktrees')
    assert.deepEqual(calls, [{ agentId: handle.sessionId as string, request: { name: 'matter-worker-1', from: 'main' } }])
    // The session was created in the repository checkout before the worktree was created.
    assert.equal(env.creates[0]?.cwd, '/tmp/repo')

    // Unavailable native service rejects with a fallbackable code.
    const noService = await createDshEnv({ withProjection: true })
    try {
      await assert.rejects(noService.adapter.start(
        { ...baseSpec, repo: '/tmp/repo' },
        { ...startCtx, worktree: '/tmp/repo', repo: '/tmp/repo', worktreeStrategy: 'dsh-worktrees' },
      ), (error: unknown) => {
        assert.equal((error as { code?: unknown }).code, 'worktree_native_unavailable')
        return true
      })
    } finally {
      await noService.dispose()
    }
    // Native rejection (e.g. WORKTREE_HOST_UNSUPPORTED) maps to worktree_native_rejected.
    mode = 'reject'
    await assert.rejects(env.adapter.start(
      { ...baseSpec, repo: '/tmp/repo' },
      { ...startCtx, worktree: '/tmp/repo', repo: '/tmp/repo', worktreeStrategy: 'dsh-worktrees' },
    ), (error: unknown) => {
      assert.equal((error as { code?: unknown }).code, 'worktree_native_rejected')
      return true
    })
  } finally {
    await env.dispose()
  }
})


test('DshAdapter onTodoWrite forwards worker-session todo snapshots with owner attribution to TaskProjection', async () => {
  const env = await createDshEnv({ withProjection: true })
  try {
    env.botPermissions.set('bot_1', 'workspace-write')
    const handle = await env.adapter.start(baseSpec, startCtx)
    const agent = env.agents.get(handle.sessionId as string) as FakeAgent
    const emit = (env as unknown as { emitEvent(session: unknown, event: Record<string, unknown>): void }).emitEvent
    const writes = (env as unknown as { todoWrites: Array<Record<string, unknown>> }).todoWrites
    emit(agent.session, {
      type: 'todo/write', seq: 17, time: 1234,
      data: { turn: 1, todos: [{ content: 'Read the issue', status: 'completed' }, { content: 'Implement the fix', status: 'in_progress' }, { bad: true }] },
    })
    await new Promise(resolve => setTimeout(resolve, 10))
    assert.equal(writes.length, 1)
    assert.equal(writes[0]?.sessionId, handle.sessionId)
    assert.equal(writes[0]?.seq, 17)
    assert.equal(writes[0]?.botId, 'bot_1')
    assert.equal(writes[0]?.workerRunId, 'wr_1')
    assert.equal(writes[0]?.issueId, 'ISS-1')
    assert.deepEqual(writes[0]?.todos, [
      { content: 'Read the issue', status: 'completed' },
      { content: 'Implement the fix', status: 'in_progress' },
    ])
    // The projection unit also records the latest todo/write seq on the same session.
    // A second write without seq falls back to the per-session monotonic counter.
    emit(agent.session, { type: 'todo/write', time: 1235, data: { turn: 1, todos: [{ content: 'Only step', status: 'pending' }] } })
    await new Promise(resolve => setTimeout(resolve, 10))
    assert.equal(writes.length, 2)
    assert.equal(writes[1]?.seq, 1)
  } finally {
    await env.dispose()
  }
})

test('DshAdapter stop ignores later turn/end and projects only one terminal outcome', async () => {
  const env = await createDshEnv({ withProjection: true })
  try {
    env.botPermissions.set('bot_1', 'workspace-write')
    const handle = await env.adapter.start(baseSpec, startCtx)
    const agent = env.agents.get(handle.sessionId as string) as FakeAgent
    const waiting = env.adapter.wait(handle, { signal: new AbortController().signal, timeoutMs: 5000 })
    await env.adapter.stop(handle, 'user requested')
    const stopped = await waiting
    assert.equal(stopped.state, 'canceled')
    // A late turn/end aborted notification after the stop keeps the canceled outcome.
    env.emitTurnEnd(agent.session, { kind: 'aborted', reason: { kind: 'hook', reason: 'user requested' } })
    const settled = await env.adapter.status(handle)
    assert.equal(settled.state, 'canceled')
  } finally {
    await env.dispose()
  }
})
