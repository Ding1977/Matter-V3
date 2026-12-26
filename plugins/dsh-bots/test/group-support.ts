import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { BotActivity, type ActivitySidecarRecord, type RegisterTimelineActivityInput } from '../src/host/activity.ts'
import { Config } from '../src/host/config.ts'
import type { Config as BotsConfig } from '../src/host/config.ts'
import { dshBotsDomain, type DshBotsDomain } from '../src/host/domain.ts'
import { TimelineExecutionReader } from '../src/host/execution.ts'
import { BotGroups, type BotGroupsDeps } from '../src/host/groups.ts'
import { BotMatter } from '../src/host/matter.ts'
import { BotsMetrics } from '../src/host/metrics.ts'
import { SerialQueue } from '../src/host/queue.ts'
import { BotTransition } from '../src/host/transition.ts'
import { BotWake, type WakeOutboxRecord } from '../src/host/wake.ts'
import { createStorageHarness, provide, type StorageHarness } from './support.ts'
import { FAKE_MATTER_TOKEN, FakeMatterServer } from './matter-support.ts'

export interface GroupFakeAgent {
  readonly id: string
  readonly session: { readonly id: string; readonly header: { readonly agentPreset?: string } }
  status?: string
  running?: boolean
  followup(message: unknown): void
  steer(message: unknown): void
}

export interface GroupDeliveredMessage {
  readonly sessionId: string
  readonly message: unknown
  readonly mode: 'followup' | 'steer'
}

export interface GroupEnvOptions {
  readonly clock?: { value: number }
  readonly wake?: Partial<BotsConfig['wake']>
  readonly groups?: Partial<BotsConfig['groups']>
  readonly withMatter?: boolean
  readonly requestSendTimeoutMs?: number
}

export interface GroupEnv {
  readonly harness: StorageHarness
  readonly ctx: Context
  readonly domain: DshBotsDomain
  readonly clock: { value: number }
  readonly botsRoot: string
  readonly queue: SerialQueue
  readonly config: BotsConfig
  readonly activity: BotActivity
  readonly wake: BotWake
  readonly groups: BotGroups
  readonly matter: BotMatter
  readonly transition: BotTransition
  readonly metrics: BotsMetrics
  readonly logs: string[]
  readonly agents: Map<string, GroupFakeAgent>
  readonly delivered: GroupDeliveredMessage[]
  readonly fake: FakeMatterServer | undefined
  flushOk: boolean
  seedBot(id: string, options?: {
    readonly name?: string
    readonly session?: string
    readonly status?: string
    readonly running?: boolean
    readonly paused?: boolean
    readonly archivedAt?: number
    readonly matters?: Record<string, unknown>
  }): Promise<string>
  registerActivity(overrides?: Partial<RegisterTimelineActivityInput>, botId?: string): Promise<ActivitySidecarRecord>
  outbox(): readonly WakeOutboxRecord[]
  startEvents(): void
  stopEvents(): Promise<void>
  dispose(): Promise<void>
}

/** Isolated S6 group stack with real domain, outbox digest, and optional fake Matter SSE server. */
export async function createGroupEnv(options: GroupEnvOptions = {}): Promise<GroupEnv> {
  const harness = await createStorageHarness()
  const domain = await harness.facility.open(dshBotsDomain)
  const ctx = new Context()
  const clock = options.clock ?? { value: 100_000 }
  const botsRoot = mkdtempSync(join(tmpdir(), 'dsh-bots-groups-'))
  const queue = new SerialQueue()
  const fake = options.withMatter === true ? new FakeMatterServer() : undefined
  const baseUrl = fake === undefined ? '' : await fake.start()
  if (fake !== undefined) {
    fake.ensureChannel('CHN-1')
  }
  const config = Config({
    botsRoot,
    ...(options.wake === undefined ? {} : { wake: options.wake }),
    ...(options.groups === undefined ? {} : { groups: options.groups }),
    ...(baseUrl.length === 0 ? {} : {
      matter: {
        baseUrl,
        credentialRef: 'MATTER_BOT_PAT',
        eventsPath: '/api/v1/events',
        pollFallbackMs: 5,
      },
    }),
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
  await activity.ensureInitialized()
  const transition = new BotTransition(activity, execution)
  const agents = new Map<string, GroupFakeAgent>()
  const delivered: GroupDeliveredMessage[] = []
  provide(ctx, 'agents', { get: (id: string) => agents.get(id), list: () => [...agents.values()] })
  provide(ctx, 'sessions', {
    get: (id: string) => (agents.has(id) ? { id } : undefined),
    flush: async () => env.flushOk,
  })
  provide(ctx, 'sessionController', {
    resolveAgent: async (sessionId: string) => {
      const agent = agents.get(sessionId)
      if (agent === undefined) return { error: { code: 'session/not-found', message: 'not found', details: { sessionId } } }
      return { agent }
    },
  })
  provide(ctx, 'workspaceRegistry', {
    archivedSessionIds: [],
    isSessionArchived: () => false,
  })
  if (fake !== undefined) {
    provide(ctx, 'credentials', {
      resolve: async (ref: string) => ref === config.matter.credentialRef ? { value: FAKE_MATTER_TOKEN } : undefined,
    })
  }
  let groups!: BotGroups
  const wake = new BotWake(ctx, {
    ready: Promise.resolve(domain),
    now: () => clock.value,
    config,
    queue,
    activity,
    metrics,
    logger,
    instanceId: 'groups_test_1',
    onDelivered: async (openDomain, row, messageId, at) => {
      await groups.handleOutboxDelivered(openDomain, row, messageId, at)
    },
  })
  const matter = new BotMatter(ctx, {
    ready: Promise.resolve(domain),
    now: () => clock.value,
    config,
    queue,
    activity,
    wake,
    metrics,
    logger,
    onChannelEvent: async (frame) => {
      await groups.handleMatterChannelFrame(frame)
    },
  })
  const groupsDeps: BotGroupsDeps = {
    ready: Promise.resolve(domain),
    now: () => clock.value,
    config,
    queue,
    activity,
    wake,
    metrics,
    logger,
    ...(options.requestSendTimeoutMs === undefined ? {} : { requestSendTimeoutMs: options.requestSendTimeoutMs }),
  }
  groups = new BotGroups(ctx, groupsDeps)
  let regCounter = 0
  let env!: GroupEnv
  env = {
    harness,
    ctx,
    domain,
    clock,
    botsRoot,
    queue,
    config,
    activity,
    wake,
    groups,
    matter,
    transition,
    metrics,
    logs,
    agents,
    delivered,
    fake,
    flushOk: true,
    async seedBot(id: string, seedOptions: { readonly name?: string; readonly session?: string; readonly status?: string; readonly running?: boolean; readonly paused?: boolean; readonly archivedAt?: number; readonly matters?: Record<string, unknown> } = {}): Promise<string> {
      const sessionId = seedOptions.session ?? `session-home-${id}`
      await domain.table('bots').put(id, {
        id,
        hostId: 'local',
        name: seedOptions.name ?? `Bot ${id}`,
        folder: id,
        homeDir: join(botsRoot, id),
        agentPreset: 'matter',
        homeSessionState: 'ready',
        homeSessionId: sessionId,
        whoCanAsk: [],
        paused: seedOptions.paused ?? false,
        ...(seedOptions.archivedAt === undefined ? {} : { archivedAt: seedOptions.archivedAt }),
        ...(seedOptions.matters === undefined ? {} : { matters: seedOptions.matters }),
        createdAt: 1,
        updatedAt: 1,
        rev: 1,
      } as never)
      const agent: GroupFakeAgent = {
        id: sessionId,
        session: { id: sessionId, header: { agentPreset: 'matter' } },
        ...(seedOptions.status === undefined ? {} : { status: seedOptions.status }),
        ...(seedOptions.running === undefined ? {} : { running: seedOptions.running }),
        followup(message: unknown) {
          delivered.push({ sessionId, message, mode: 'followup' })
        },
        steer(message: unknown) {
          delivered.push({ sessionId, message, mode: 'steer' })
        },
      }
      agents.set(sessionId, agent)
      return sessionId
    },
    async registerActivity(overrides: Partial<RegisterTimelineActivityInput> = {}, botId = 'bot_1'): Promise<ActivitySidecarRecord> {
      regCounter += 1
      const registered = await activity.registerFromTimeline({
        ownerSessionId: overrides.ownerSessionId ?? `session-home-${botId}`,
        treeId: overrides.treeId ?? `tree_${regCounter}`,
        rootTaskId: overrides.rootTaskId ?? `task_${regCounter}`,
        botId,
        title: overrides.title ?? `Activity ${regCounter}`,
        ...(overrides.description === undefined ? {} : { description: overrides.description }),
      })
      return registered.activity
    },
    outbox(): readonly WakeOutboxRecord[] {
      return [...domain.table('mail_outbox').entries()].map(([, row]) => row as unknown as WakeOutboxRecord)
    },
    startEvents(): void {
      matter.start()
    },
    async stopEvents(): Promise<void> {
      matter.stop()
      await matter.whenEventsIdle()
    },
    async dispose(): Promise<void> {
      matter.stop()
      await matter.whenEventsIdle().catch(() => undefined)
      await fake?.dispose()
      await harness.dispose()
      rmSync(botsRoot, { recursive: true, force: true })
    },
  }
  return env
}

/** Wait until a predicate is truthy or the timeout expires. */
export async function waitUntil(predicate: () => boolean | Promise<boolean>, timeoutMs = 3000): Promise<void> {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (await predicate()) return
    await new Promise<void>(resolve => setTimeout(resolve, 20))
  }
  throw new Error('waitUntil timed out')
}
