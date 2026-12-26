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
import { BotWake, type WakeOutboxRecord } from '../src/host/wake.ts'
import { WorkerRuns, type WorkerRunRecord } from '../src/host/worker.ts'
import type {
  WorkerAdapter,
  WorkerAdapterKind,
  WorkerAdapterStartContext,
  WorkerDetectResult,
  WorkerHandle,
  WorkerSpec,
  WorkerStatus,
} from '../src/host/worker-types.ts'
import { WorktreeManager } from '../src/host/worktree.ts'
import { createStorageHarness, provide, type StorageHarness } from './support.ts'

export interface FakeAdapterOverrides {
  detect?: (adapter: FakeAdapter) => Promise<WorkerDetectResult> | WorkerDetectResult
  start?: (spec: WorkerSpec, ctx: WorkerAdapterStartContext, adapter: FakeAdapter) => Promise<WorkerHandle> | WorkerHandle
  wait?: (handle: WorkerHandle, options: { readonly signal: AbortSignal; readonly timeoutMs: number }, adapter: FakeAdapter) => Promise<WorkerStatus> | WorkerStatus
  send?: (handle: WorkerHandle, input: { readonly kind: 'steer'; readonly text: string }) => Promise<void> | void
  stop?: (handle: WorkerHandle, reason: string, adapter: FakeAdapter) => Promise<void> | void
  status?: (handle: WorkerHandle, adapter: FakeAdapter) => Promise<WorkerStatus> | WorkerStatus
  attach?: (ref: { readonly sessionId?: string; readonly workerId?: string }) => Promise<WorkerHandle | undefined> | WorkerHandle | undefined
}

/** Configurable in-memory worker adapter for WorkerRuns integration tests. */
export class FakeAdapter implements WorkerAdapter {
  readonly kind: WorkerAdapterKind
  readonly overrides: FakeAdapterOverrides
  readonly detectCalls: number[] = []
  readonly starts: Array<{ readonly spec: WorkerSpec; readonly ctx: WorkerAdapterStartContext }> = []
  readonly sends: Array<{ readonly handle: WorkerHandle; readonly input: { readonly kind: 'steer'; readonly text: string } }> = []
  readonly stops: Array<{ readonly handle: WorkerHandle; readonly reason: string }> = []
  readonly statusCalls: WorkerHandle[] = []
  readonly waitCalls: WorkerHandle[] = []
  readonly attachCalls: Array<{ readonly sessionId?: string; readonly workerId?: string }> = []
  /** Set false for kinds without send support. */
  sendSupported = true
  private sequence = 0

  constructor(kind: WorkerAdapterKind = 'dsh-session', overrides: FakeAdapterOverrides = {}) {
    this.kind = kind
    this.overrides = overrides
  }

  async detect(): Promise<WorkerDetectResult> {
    this.detectCalls.push(1)
    if (this.overrides.detect !== undefined) return await this.overrides.detect(this)
    return { available: true, command: 'fake-adapter' }
  }

  async start(spec: WorkerSpec, ctx: WorkerAdapterStartContext): Promise<WorkerHandle> {
    this.starts.push({ spec, ctx })
    if (this.overrides.start !== undefined) return await this.overrides.start(spec, ctx, this)
    this.sequence += 1
    const sessionId = `fake-worker-session-${this.sequence}`
    return {
      externalId: sessionId,
      sessionId,
      ...(ctx.worktree === undefined ? {} : { worktree: ctx.worktree }),
      ...(ctx.permissionSnapshot === undefined ? {} : { permissionSnapshot: ctx.permissionSnapshot }),
    }
  }

  async wait(handle: WorkerHandle, options: { readonly signal: AbortSignal; readonly timeoutMs: number }): Promise<WorkerStatus> {
    this.waitCalls.push(handle)
    if (this.overrides.wait !== undefined) return await this.overrides.wait(handle, options, this)
    return { state: 'succeeded', result: { status: 'succeeded', summary: 'fake worker completed' } }
  }

  async send(handle: WorkerHandle, input: { readonly kind: 'steer'; readonly text: string }): Promise<void> {
    if (!this.sendSupported) throw Object.assign(new Error('send unsupported'), { code: 'send_unsupported' })
    this.sends.push({ handle, input })
    if (this.overrides.send !== undefined) await this.overrides.send(handle, input)
  }

  async stop(handle: WorkerHandle, reason: string): Promise<void> {
    this.stops.push({ handle, reason })
    if (this.overrides.stop !== undefined) await this.overrides.stop(handle, reason, this)
  }

  async status(handle: WorkerHandle): Promise<WorkerStatus> {
    this.statusCalls.push(handle)
    if (this.overrides.status !== undefined) return await this.overrides.status(handle, this)
    return { state: 'running' }
  }

  async attach(ref: { readonly sessionId?: string; readonly workerId?: string }): Promise<WorkerHandle | undefined> {
    this.attachCalls.push({ ...(ref.sessionId === undefined ? {} : { sessionId: ref.sessionId }), ...(ref.workerId === undefined ? {} : { workerId: ref.workerId }) })
    if (this.overrides.attach !== undefined) return await this.overrides.attach(ref)
    return undefined
  }
}

export interface WorkerEnvOptions {
  readonly clock?: { value: number }
  readonly workers?: Partial<BotsConfig['workers']>
  readonly scheduler?: Partial<BotsConfig['scheduler']>
  readonly worktree?: Partial<BotsConfig['worktree']>
  readonly graceMs?: number
  readonly withWritePermission?: boolean
}

export interface WorkerEnv {
  readonly harness: StorageHarness
  readonly ctx: Context
  readonly domain: DshBotsDomain
  readonly clock: { value: number }
  readonly botsRoot: string
  readonly worktreeBasePath: string
  readonly queue: SerialQueue
  readonly config: BotsConfig
  readonly activity: BotActivity
  readonly wake: BotWake
  readonly scheduler: BotScheduler
  readonly workers: WorkerRuns
  readonly worktree: WorktreeManager
  readonly metrics: BotsMetrics
  readonly logs: string[]
  readonly adapters: Map<WorkerAdapterKind, WorkerAdapter>
  readonly fake: FakeAdapter
  readonly rngValue: { value: number }
  permissionSets: Array<{ readonly sessionId: string; readonly preset: string }>
  readonly permissionCurrent: Map<string, string>
  seedBot(id?: string, overrides?: Record<string, unknown>): Promise<string>
  registerActivity(overrides?: Partial<RegisterTimelineActivityInput>, botId?: string): Promise<ActivitySidecarRecord>
  runs(): readonly WorkerRunRecord[]
  events(): readonly Record<string, unknown>[]
  outbox(): readonly WakeOutboxRecord[]
  dispose(): Promise<void>
}

/** Build an isolated WorkerRuns stack over temporary storage and worktree directories. */
export async function createWorkerEnv(options: WorkerEnvOptions = {}): Promise<WorkerEnv> {
  const harness = await createStorageHarness()
  const domain = await harness.facility.open(dshBotsDomain)
  const ctx = new Context()
  const clock = options.clock ?? { value: 10_000 }
  const botsRoot = mkdtempSync(join(tmpdir(), 'dsh-bots-worker-'))
  const worktreeBasePath = join(botsRoot, 'worktrees')
  const queue = new SerialQueue()
  const config = Config({
    botsRoot,
    workers: options.workers,
    scheduler: options.scheduler,
    worktree: { basePath: worktreeBasePath, ...options.worktree },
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
  const permissionCurrent = new Map<string, string>()
  const permissionSets: Array<{ readonly sessionId: string; readonly preset: string }> = []
  const presets: Record<string, { readonly sandbox: string; readonly approval: string }> = {
    'danger-full-access': { sandbox: 'danger-full-access', approval: 'never' },
    'workspace-write': { sandbox: 'workspace-write', approval: 'ask' },
    'read-only': { sandbox: 'read-only', approval: 'ask' },
  }
  if (options.withWritePermission !== false) {
    provide(ctx, 'permissionPresets', {
      defaultPreset: 'workspace-write',
      resolve(name: string) {
        const spec = presets[name]
        if (spec === undefined) throw new Error(`unknown preset ${name}`)
        return spec
      },
      current(session: { readonly id?: string }) {
        return (session.id !== undefined ? permissionCurrent.get(session.id) : undefined) ?? 'workspace-write'
      },
      set(session: { readonly id?: string }, name: string) {
        if (session.id !== undefined) {
          permissionCurrent.set(session.id, name)
          permissionSets.push({ sessionId: session.id, preset: name })
        }
      },
    })
  }
  const rngValue = { value: 0.5 }
  const wake = new BotWake(ctx, {
    ready: Promise.resolve(domain),
    now: () => clock.value,
    config,
    queue,
    activity,
    metrics,
    logger,
    rng: () => rngValue.value,
    instanceId: 'wake_worker_test',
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
    instanceId: 'sched_worker_test',
  })
  const worktree = new WorktreeManager(ctx, {
    ready: Promise.resolve(domain),
    now: () => clock.value,
    config,
    activity,
  })
  const fake = new FakeAdapter('dsh-session')
  const adapters = new Map<WorkerAdapterKind, WorkerAdapter>([['dsh-session', fake]])
  const workers = new WorkerRuns({
    ctx,
    ready: Promise.resolve(domain),
    now: () => clock.value,
    config,
    queue,
    activity,
    wake,
    scheduler,
    metrics,
    logger,
    worktree,
    adapters,
    ...(options.graceMs === undefined ? {} : { graceMs: options.graceMs }),
  })
  let regCounter = 0
  const env: WorkerEnv = {
    harness,
    ctx,
    domain,
    clock,
    botsRoot,
    worktreeBasePath,
    queue,
    config,
    activity,
    wake,
    scheduler,
    workers,
    worktree,
    metrics,
    logs,
    adapters,
    fake,
    rngValue,
    permissionSets,
    permissionCurrent,
    async seedBot(id = 'bot_1', overrides: Record<string, unknown> = {}): Promise<string> {
      const sessionId = typeof overrides.homeSessionId === 'string' ? overrides.homeSessionId : `session-home-${id}`
      await domain.table('bots').put(id, {
        id,
        hostId: 'local',
        name: `Bot ${id}`,
        folder: id,
        homeDir: join(botsRoot, id),
        agentPreset: 'matter',
        permissionMode: 'workspace-write',
        homeSessionState: 'ready',
        homeSessionId: sessionId,
        whoCanAsk: [],
        paused: false,
        createdAt: 1,
        updatedAt: 1,
        rev: 1,
        ...overrides,
      } as never)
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
    runs(): readonly WorkerRunRecord[] {
      return [...domain.table('worker_runs').entries()].map(([, row]) => row as unknown as WorkerRunRecord)
    },
    events(): readonly Record<string, unknown>[] {
      return [...domain.table('activity_events').entries()].map(([, row]) => row as unknown as Record<string, unknown>)
    },
    outbox(): readonly WakeOutboxRecord[] {
      return [...domain.table('mail_outbox').entries()].map(([, row]) => row as unknown as WakeOutboxRecord)
    },
    async dispose(): Promise<void> {
      workers.dispose()
      wake.stop()
      scheduler.stop()
      await Promise.race([
        scheduler.whenIdle(),
        new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 150)
          timer.unref?.()
        }),
      ])
      await harness.dispose()
      rmSync(botsRoot, { recursive: true, force: true })
    },
  }
  return env
}

/** Poll until a predicate holds or a short timeout passes. */
export async function waitUntil(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('waitUntil timed out')
    await new Promise(resolve => setTimeout(resolve, 2))
  }
}
