import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { BotActivity, type ActivitySidecarRecord, type RegisterTimelineActivityInput } from '../src/host/activity.ts'
import { Config } from '../src/host/config.ts'
import type { Config as BotsConfig } from '../src/host/config.ts'
import { dshBotsDomain, type DshBotsDomain } from '../src/host/domain.ts'
import { TimelineExecutionReader, type ActivityExecutionReader } from '../src/host/execution.ts'
import { SerialQueue } from '../src/host/queue.ts'
import { BotTransition } from '../src/host/transition.ts'
import type { ActivityExecutionDto } from '../src/shared/remote-types.ts'
import { createStorageHarness, provide, type StorageHarness } from './support.ts'

export interface TimelineHarness {
  view: unknown
  listener?: (session: unknown, changes: readonly { readonly key?: string; readonly val?: unknown }[], seq: unknown) => void
  sessionProjections?: {
    getProjections(subject: unknown, keys?: readonly string[]): { readonly values: Record<string, unknown> }
    onEventChanged(listener: (session: unknown, changes: readonly { readonly key?: string; readonly val?: unknown }[], seq: unknown) => void): () => void
  }
}

export interface ActivityEnvOptions {
  readonly clock?: { value: number }
  readonly execution?: ActivityExecutionReader
  readonly timeline?: TimelineHarness
  readonly config?: Partial<BotsConfig>
}

export interface ActivityEnv {
  readonly harness: StorageHarness
  readonly ctx: Context
  readonly domain: DshBotsDomain
  readonly clock: { value: number }
  readonly activity: BotActivity
  readonly transition: BotTransition
  readonly execution: ActivityExecutionReader
  readonly queue: SerialQueue
  readonly botsRoot: string
  readonly sessions: Map<string, { readonly id: string }>
  readonly timeline?: TimelineHarness
  seedBot(id?: string, overrides?: Record<string, unknown>): Promise<string>
  registerRoot(activityId?: ActivitySidecarRecord, overrides?: Partial<RegisterTimelineActivityInput>): Promise<{ readonly activity: ActivitySidecarRecord; readonly created: boolean }>
  emitTimelineChange(sessionId: string, view: unknown): void
  dispose(): Promise<void>
}

/** Build an isolated Activity service stack over a temporary storage domain. */
export async function createActivityEnv(options: ActivityEnvOptions = {}): Promise<ActivityEnv> {
  const harness = await createStorageHarness()
  const domain = await harness.facility.open(dshBotsDomain)
  const ctx = new Context()
  const clock = options.clock ?? { value: 1000 }
  const botsRoot = mkdtempSync(join(tmpdir(), 'dsh-bots-activity-'))
  const sessions = new Map<string, { readonly id: string }>()
  let timeline = options.timeline
  if (timeline !== undefined) {
    const projectionService = {
      getProjections: (_subject: unknown, _keys?: readonly string[]) => ({ values: { timeline: timeline?.view } }),
      onEventChanged: (listener: (session: unknown, changes: readonly { readonly key?: string; readonly val?: unknown }[], seq: unknown) => void) => {
        if (timeline !== undefined) timeline.listener = listener
        return () => {
          if (timeline !== undefined) timeline.listener = undefined
        }
      },
    }
    if (timeline !== undefined) timeline.sessionProjections = projectionService
    provide(ctx, 'sessions', { get: (id: string) => sessions.get(id) })
    provide(ctx, 'sessionProjections', projectionService)
  }
  const queue = new SerialQueue()
  const config = Config({ botsRoot, ...options.config } as BotsConfig) as BotsConfig
  const execution = options.execution ?? new TimelineExecutionReader(ctx)
  const activity = new BotActivity(ctx, {
    ready: Promise.resolve(domain),
    now: () => clock.value,
    config,
    queue,
    execution,
  })
  const transition = new BotTransition(activity, execution)
  await activity.ensureInitialized()
  let regCounter = 0
  const env: ActivityEnv = {
    harness,
    ctx,
    domain,
    clock,
    activity,
    transition,
    execution,
    queue,
    botsRoot,
    sessions,
    ...(timeline === undefined ? {} : { timeline }),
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
      sessions.set(sessionId, { id: sessionId })
      return sessionId
    },
    async registerRoot(_activity, overrides: Partial<RegisterTimelineActivityInput> = {}): Promise<{ readonly activity: ActivitySidecarRecord; readonly created: boolean }> {
      regCounter += 1
      return await activity.registerFromTimeline({
        ownerSessionId: 'session-home-bot_1',
        botId: 'bot_1',
        treeId: 'tree-1',
        rootTaskId: `root-${regCounter}`,
        title: `Activity ${regCounter}`,
        description: `Description ${regCounter}`,
        ...overrides,
      })
    },
    emitTimelineChange(sessionId: string, view: unknown): void {
      if (timeline === undefined) throw new Error('timeline harness not configured')
      timeline.view = view
      timeline.listener?.({ id: sessionId }, [{ key: 'timeline', val: view }], 1)
    },
    async dispose(): Promise<void> {
      await harness.dispose()
      rmSync(botsRoot, { recursive: true, force: true })
    },
  }
  return env
}

/** Build an execution reader backed by a mutable map keyed by activityId. */
export function mapExecution(map: Map<string, ActivityExecutionDto | null>): ActivityExecutionReader {
  return {
    resolve(sidecar) {
      return map.get(sidecar.activityId ?? '') ?? null
    },
  }
}
