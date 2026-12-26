import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { BotActivity, type ActivitySidecarRecord, type RegisterTimelineActivityInput } from '../src/host/activity.ts'
import { Config } from '../src/host/config.ts'
import type { Config as BotsConfig } from '../src/host/config.ts'
import { dshBotsDomain, type DshBotsDomain } from '../src/host/domain.ts'
import { TimelineExecutionReader } from '../src/host/execution.ts'
import { BotsMetrics } from '../src/host/metrics.ts'
import { SerialQueue } from '../src/host/queue.ts'
import { BotScheduler } from '../src/host/scheduler.ts'
import { BotTransition } from '../src/host/transition.ts'
import { BotWake, type WakeOutboxRecord } from '../src/host/wake.ts'
import { createStorageHarness, provide, type StorageHarness } from './support.ts'

export interface FakeAgent {
  readonly id: string
  readonly session: {
    readonly id: string
    readonly header: { readonly agentPreset?: string; readonly origin?: string }
  }
  followup(message: unknown): void
}

export interface DeliveredMessage {
  readonly sessionId: string
  readonly message: unknown
}

export interface WakeEnvOptions {
  readonly clock?: { value: number }
  readonly wake?: Partial<BotsConfig['wake']>
  readonly scheduler?: Partial<BotsConfig['scheduler']>
  readonly withSchedule?: boolean
  readonly withSessionController?: boolean
}

export interface WakeEnv {
  readonly harness: StorageHarness
  readonly ctx: Context
  readonly domain: DshBotsDomain
  readonly clock: { value: number }
  readonly botsRoot: string
  readonly queue: SerialQueue
  readonly config: BotsConfig
  readonly activity: BotActivity
  readonly transition: BotTransition
  readonly wake: BotWake
  readonly scheduler: BotScheduler
  readonly metrics: BotsMetrics
  readonly logs: string[]
  readonly rngValue: { value: number }
  readonly agents: Map<string, FakeAgent>
  readonly resolveOverrides: Map<string, unknown>
  readonly followupErrors: Map<string, unknown>
  readonly archivedSessionIds: Set<string>
  readonly delivered: DeliveredMessage[]
  readonly flushCalls: string[]
  readonly scheduleCalls: unknown[]
  flushOk: boolean
  flushError: unknown
  scheduleError: unknown
  ensureHomeSessionCalls: number
  ensureHomeSession: (botId: string) => Promise<{ readonly homeSessionId?: string } | undefined>
  seedBot(id?: string, overrides?: Record<string, unknown>): Promise<string>
  addAgent(sessionId: string, overrides?: { readonly origin?: string }): FakeAgent
  registerActivity(overrides?: Partial<RegisterTimelineActivityInput>, botId?: string): Promise<ActivitySidecarRecord>
  outbox(): readonly WakeOutboxRecord[]
  dispose(): Promise<void>
}

/** Build an isolated S2+S3 stack with fake sessionController/agents/sessions/schedule. */
export async function createWakeEnv(options: WakeEnvOptions = {}): Promise<WakeEnv> {
  const harness = await createStorageHarness()
  const domain = await harness.facility.open(dshBotsDomain)
  const ctx = new Context()
  const clock = options.clock ?? { value: 10_000 }
  const botsRoot = mkdtempSync(join(tmpdir(), 'dsh-bots-wake-'))
  const queue = new SerialQueue()
  const config = Config({
    botsRoot,
    ...(options.wake === undefined ? {} : { wake: options.wake }),
    ...(options.scheduler === undefined ? {} : { scheduler: options.scheduler }),
  } as BotsConfig) as BotsConfig
  const logs: string[] = []
  const logger = {
    info(message: string) { logs.push(message) },
    warn(message: string) { logs.push(message) },
    debug(message: string) { logs.push(message) },
  }
  const metrics = new BotsMetrics()
  const execution = new TimelineExecutionReader(ctx)
  const activity = new BotActivity(ctx, {
    ready: Promise.resolve(domain),
    now: () => clock.value,
    config,
    queue,
    execution,
  })
  const transition = new BotTransition(activity, execution)
  await activity.ensureInitialized()

  const agents = new Map<string, FakeAgent>()
  const resolveOverrides = new Map<string, unknown>()
  const followupErrors = new Map<string, unknown>()
  const archivedSessionIds = new Set<string>()
  const delivered: DeliveredMessage[] = []
  const flushCalls: string[] = []
  const scheduleCalls: unknown[] = []
  const rngValue = { value: 0.5 }
  const env = {
    harness,
    ctx,
    domain,
    clock,
    botsRoot,
    queue,
    config,
    activity,
    transition,
    metrics,
    logs,
    rngValue,
    agents,
    resolveOverrides,
    followupErrors,
    archivedSessionIds,
    delivered,
    flushCalls,
    scheduleCalls,
    flushOk: true,
    flushError: undefined as unknown,
    scheduleError: undefined as unknown,
    ensureHomeSessionCalls: 0,
    ensureHomeSession: async (_botId: string): Promise<{ readonly homeSessionId?: string } | undefined> => undefined,
  }
  const addAgent = (sessionId: string, overrides: { readonly origin?: string } = {}): FakeAgent => {
    const agent: FakeAgent = {
      id: sessionId,
      session: {
        id: sessionId,
        header: {
          agentPreset: 'matter',
          ...(overrides.origin === undefined ? {} : { origin: overrides.origin }),
        },
      },
      followup(message: unknown) {
        const error = followupErrors.get(sessionId)
        if (error !== undefined) throw error
        delivered.push({ sessionId, message })
      },
    }
    agents.set(sessionId, agent)
    return agent
  }
  provide(ctx, 'agents', { get: (id: string) => agents.get(id), list: () => [...agents.values()] })
  provide(ctx, 'sessions', {
    get: (id: string) => (agents.has(id) ? { id } : undefined),
    flush: async (session: unknown) => {
      const id = typeof session === 'object' && session !== null && typeof (session as { id?: unknown }).id === 'string'
        ? (session as { id: string }).id
        : 'unknown'
      flushCalls.push(id)
      if (env.flushError !== undefined) throw env.flushError
      return env.flushOk
    },
  })
  if (options.withSessionController !== false) {
    provide(ctx, 'sessionController', {
      resolveAgent: async (sessionId: string) => {
        if (resolveOverrides.has(sessionId)) {
          const override = resolveOverrides.get(sessionId)
          if (override instanceof Error) throw override
          return override
        }
        const agent = agents.get(sessionId)
        if (agent === undefined) return { error: { code: 'session/not-found', message: 'not found', details: { sessionId } } }
        return { agent }
      },
    })
  }
  provide(ctx, 'workspaceRegistry', {
    get archivedSessionIds() {
      return [...archivedSessionIds]
    },
    isSessionArchived: (sessionId: string) => archivedSessionIds.has(sessionId),
  })
  if (options.withSchedule !== false) {
    provide(ctx, 'schedule', {
      create: async (request: unknown) => {
        scheduleCalls.push(request)
        if (env.scheduleError !== undefined) throw env.scheduleError
        return { id: 'schedule_1' }
      },
    })
  }
  let fullEnv: WakeEnv | undefined
  const wake = new BotWake(ctx, {
    ready: Promise.resolve(domain),
    now: () => clock.value,
    config,
    queue,
    activity,
    metrics,
    logger,
    rng: () => rngValue.value,
    instanceId: 'wake_test_1',
    ensureHomeSession: async (botId) => {
      env.ensureHomeSessionCalls += 1
      if (fullEnv === undefined) return undefined
      return await fullEnv.ensureHomeSession(botId)
    },
  })
  const scheduler = new BotScheduler(ctx, {
    ready: Promise.resolve(domain),
    now: () => clock.value,
    config,
    queue,
    activity,
    wake,
    metrics,
    logger,
    rng: () => rngValue.value,
    instanceId: 'sched_test_1',
  })
  let regCounter = 0
  fullEnv = {
    ...env,
    wake,
    scheduler,
    addAgent,
    async seedBot(id = 'bot_1', overrides: Record<string, unknown> = {}): Promise<string> {
      const sessionId = typeof overrides.homeSessionId === 'string' ? overrides.homeSessionId : `session-home-${id}`
      await domain.table('bots').put(id, {
        id,
        hostId: 'local',
        name: `Bot ${id}`,
        folder: id,
        homeDir: join(botsRoot, id),
        agentPreset: 'matter',
        homeSessionState: 'ready',
        homeSessionId: sessionId,
        whoCanAsk: [],
        paused: false,
        createdAt: 1,
        updatedAt: 1,
        rev: 1,
        ...overrides,
      } as never)
      if (overrides.homeSessionId !== null) addAgent(sessionId)
      return sessionId
    },
    async registerActivity(overrides: Partial<RegisterTimelineActivityInput> = {}, botId = 'bot_1'): Promise<ActivitySidecarRecord> {
      regCounter += 1
      const result = await activity.registerFromTimeline({
        ownerSessionId: `session-home-${botId}`,
        botId,
        treeId: 'tree-1',
        rootTaskId: `root-${regCounter}`,
        title: `Activity ${regCounter}`,
        description: `Description ${regCounter}`,
        ...overrides,
      })
      return result.activity
    },
    outbox(): readonly WakeOutboxRecord[] {
      return [...domain.table('mail_outbox').entries()].map(([, row]) => row as unknown as WakeOutboxRecord)
    },
    async dispose(): Promise<void> {
      wake.stop()
      scheduler.stop()
      await scheduler.whenIdle()
      await harness.dispose()
      rmSync(botsRoot, { recursive: true, force: true })
    },
  }
  Object.defineProperties(fullEnv, {
    flushOk: {
      enumerable: true,
      configurable: true,
      get: () => env.flushOk,
      set: (value: boolean) => { env.flushOk = value },
    },
    flushError: {
      enumerable: true,
      configurable: true,
      get: () => env.flushError,
      set: (value: unknown) => { env.flushError = value },
    },
    scheduleError: {
      enumerable: true,
      configurable: true,
      get: () => env.scheduleError,
      set: (value: unknown) => { env.scheduleError = value },
    },
    ensureHomeSessionCalls: {
      enumerable: true,
      configurable: true,
      get: () => env.ensureHomeSessionCalls,
    },
  })
  return fullEnv
}
