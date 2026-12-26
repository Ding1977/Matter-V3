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

async function createDshEnv(options: { readonly brokenPreset?: boolean; readonly missingController?: boolean; readonly missingPresetsService?: boolean } = {}): Promise<DshEnv> {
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
  const adapter = new DshAdapter({
    ctx,
    config,
    botPermission: async (botId) => botPermissions.get(botId),
    readUsageState: async (sessionId) => usage.get(sessionId),
    gitDiffStat: async (worktree) => gitStats.get(worktree),
    now: () => 1000,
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
  activityId: 'act_1',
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

  const ok = await createDshEnv()
  try {
    const detected = await ok.adapter.detect()
    assert.equal(detected.available, true)
    assert.equal(detected.command, 'sessionController')
    assert.equal(detected.detail, 'preset:matter-worker')
  } finally {
    await ok.dispose()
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
