/**
 * Host-only `dsh-bots-usage` session projection and collector.
 *
 * The unit folds durable session events purely and synchronously:
 * `turn/end` counts turns, `tool/result` counts tool calls,
 * `assistant/message` adds provider token usage and keeps the latest
 * assistant text. Unrelated events return the same state reference. Usage
 * rows are written only when durable `turn/end` / `tool/result` events fire
 * and the projection handle is read through `stateOf(session)`; no session
 * rescans, full log reads, or status polling happen here.
 */
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { z } from 'zod'
import type { ActivityUsageRecord, BotActivity } from './activity.ts'
import { getHostService } from './home-session.ts'

/** Projection key of the host-only usage unit. */
export const BOTS_USAGE_PROJECTION_KEY = 'dsh-bots-usage'
/** Schema version of the host-only usage unit. */
export const BOTS_USAGE_STATE_VERSION = 1
/** Maximum stored assistant text characters in projection state. */
export const USAGE_TEXT_LIMIT = 4096

/** Folded host-only usage state for one Home/Worker session. */
export interface DshBotsUsageState {
  readonly turns: number
  readonly toolCalls: number
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cacheRead: number
  readonly cacheWrite: number
  readonly lastAssistantText?: string
}

/** Runtime schema validating persisted usage state. */
export const dshBotsUsageStateSchema = z.strictObject({
  turns: z.number().int().nonnegative(),
  toolCalls: z.number().int().nonnegative(),
  inputTokens: z.number().nonnegative(),
  outputTokens: z.number().nonnegative(),
  cacheRead: z.number().nonnegative(),
  cacheWrite: z.number().nonnegative(),
  lastAssistantText: z.string().optional(),
})

function emptyUsageState(): DshBotsUsageState {
  return {
    turns: 0,
    toolCalls: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheRead: 0,
    cacheWrite: 0,
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function nonNegative(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0
}

function textOfMessage(message: unknown): string | undefined {
  if (!isRecord(message)) return undefined
  const content = message.content
  if (!Array.isArray(content)) return undefined
  let text = ''
  for (const block of content) {
    if (isRecord(block) && block.type === 'text' && typeof block.text === 'string') text += block.text
  }
  return text.length === 0 ? undefined : text.slice(0, USAGE_TEXT_LIMIT)
}

/**
 * Pure synchronous fold for the `dsh-bots-usage` host-only projection unit.
 * @param state - prior folded state.
 * @param event - next committed session event.
 * @returns next state, or the same state reference for unrelated events.
 */
export function applyDshBotsUsage(state: DshBotsUsageState, event: unknown): DshBotsUsageState {
  if (!isRecord(event) || typeof event.type !== 'string') return state
  const data = isRecord(event.data) ? event.data : undefined
  switch (event.type) {
    case 'turn/end':
      return { ...state, turns: state.turns + 1 }
    case 'tool/result':
      return { ...state, toolCalls: state.toolCalls + 1 }
    case 'assistant/message': {
      if (data === undefined) return state
      const usage = isRecord(data.usage) ? data.usage : undefined
      const text = textOfMessage(data.message)
      if (usage === undefined && text === undefined) return state
      const next: {
        turns: number
        toolCalls: number
        inputTokens: number
        outputTokens: number
        cacheRead: number
        cacheWrite: number
        lastAssistantText?: string
      } = {
        turns: state.turns,
        toolCalls: state.toolCalls,
        inputTokens: state.inputTokens + (usage === undefined ? 0 : nonNegative(usage.inputTokens)),
        outputTokens: state.outputTokens + (usage === undefined ? 0 : nonNegative(usage.outputTokens)),
        cacheRead: state.cacheRead + (usage === undefined ? 0 : nonNegative(usage.cacheReadTokens)),
        cacheWrite: state.cacheWrite + (usage === undefined ? 0 : nonNegative(usage.cacheWriteTokens)),
        ...(text === undefined
          ? (state.lastAssistantText === undefined ? {} : { lastAssistantText: state.lastAssistantText })
          : { lastAssistantText: text }),
      }
      return next
    }
    default:
      return state
  }
}

/** Structural projection definition consumed by `sessionProjections.register`. */
export function createDshBotsUsageProjection(): {
  readonly key: typeof BOTS_USAGE_PROJECTION_KEY
  readonly stateVersion: number
  readonly stateSchema: typeof dshBotsUsageStateSchema
  readonly init: () => DshBotsUsageState
  readonly apply: (state: DshBotsUsageState, event: unknown) => DshBotsUsageState
} {
  return {
    key: BOTS_USAGE_PROJECTION_KEY,
    stateVersion: BOTS_USAGE_STATE_VERSION,
    stateSchema: dshBotsUsageStateSchema,
    init: () => emptyUsageState(),
    apply: applyDshBotsUsage,
  }
}

/** Structural projection handle returned by `sessionProjections.register`. */
export interface UsageProjectionHandle {
  stateOf(session: unknown): DshBotsUsageState
  dispose?(): Promise<void> | void
}

interface SessionProjectionsLike {
  register?(definition: unknown): unknown
}

/**
 * Register the host-only usage unit on `sessionProjections` when available.
 * @param ctx - plugin context.
 * @returns the registration promise, or a promise of undefined when unavailable.
 */
export function registerDshBotsUsageProjection(ctx: Context): Promise<UsageProjectionHandle | undefined> {
  const projections = getHostService<SessionProjectionsLike>(ctx, 'sessionProjections')
  if (projections === undefined || typeof projections.register !== 'function') {
    return Promise.resolve(undefined)
  }
  return Promise.resolve()
    .then(() => projections.register?.(createDshBotsUsageProjection()))
    .then((result) => {
      if (result === undefined || result === null) return undefined
      return Promise.resolve(result) as Promise<UsageProjectionHandle>
    })
}

/** Latest folded usage snapshot cached for one session. */
export interface UsagePeek {
  readonly state: DshBotsUsageState
  readonly at: number
}

/** Dependencies of the usage collector. */
export interface DshBotsUsageCollectorDeps {
  readonly activity: BotActivity
  readonly registration?: Promise<UsageProjectionHandle | undefined>
  readonly now?: () => number
  /** Resolve worker session attribution when the session is not a Bot Home session. */
  readonly resolveWorkerSession?: (sessionId: string) =>
    Promise<{ readonly botId: string; readonly activityId: string; readonly workerRunId: string } | undefined>
    | { readonly botId: string; readonly activityId: string; readonly workerRunId: string }
    | undefined
}

/**
 * Listens only for durable `turn/end` / `tool/result` triggers on plugin
 * sessions, reads `stateOf(session)` from the registered projection, and
 * folds deltas into `activity_usage` rows plus a last-message preview cache.
 */
export class DshBotsUsageCollector {
  private readonly handleReady: Promise<UsageProjectionHandle | undefined>
  private readonly lastBySession = new Map<string, UsagePeek>()
  private writeTail: Promise<void> = Promise.resolve()
  private handle: UsageProjectionHandle | undefined
  private disposed = false
  private readonly off: (() => void) | undefined

  /**
   * @param ctx - plugin context for the session event hook and cleanup.
   * @param deps - Activity service, usage registration, and clock.
   */
  constructor(private readonly ctx: Context, private readonly deps: DshBotsUsageCollectorDeps) {
    this.handleReady = (deps.registration ?? Promise.resolve(undefined))
      .then((handle) => {
        this.handle = handle
        return handle
      })
      .catch((error: unknown) => {
        this.ctx.logger?.warn?.(`dsh-bots: usage projection registration failed: ${error instanceof Error ? error.message : 'unknown'}`)
        return undefined
      })
    const on = (ctx as unknown as {
      readonly on?: (name: string, listener: (...args: unknown[]) => unknown) => (() => void) | undefined
    }).on
    if (typeof on === 'function') {
      this.off = on.call(ctx, 'session/event', (session: unknown, event: unknown) => {
        this.onSessionEvent(session, event)
      })
    }
    const effect = (ctx as unknown as { readonly effect?: (cb: () => () => void, label?: string) => unknown }).effect
    if (typeof effect === 'function') {
      effect.call(ctx, () => () => this.dispose(), 'dsh-bots: usage collector')
    }
  }

  /** Resolve once registration has settled (successfully or degraded). */
  async ready(): Promise<void> {
    await this.handleReady
  }

  /** Wait until all previously queued durable usage triggers finished. */
  async whenCaptured(): Promise<void> {
    await this.handleReady
    await this.writeTail
  }

  /** Latest cached usage snapshot for one session, if any trigger has run. */
  peek(sessionId: string): UsagePeek | undefined {
    return this.lastBySession.get(sessionId)
  }

  /** Last assistant message preview (≤200 chars) and timestamp for Bot rows. */
  previewOf(sessionId: string): { readonly text: string; readonly at: number } | undefined {
    const peek = this.lastBySession.get(sessionId)
    if (peek === undefined || peek.state.lastAssistantText === undefined) return undefined
    return { text: peek.state.lastAssistantText.slice(0, 200), at: peek.at }
  }

  /** Stop listening and release the projection handle. */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    try {
      this.off?.()
    } catch (error) {
      this.ctx.logger?.warn?.(`dsh-bots: usage listener dispose failed: ${error instanceof Error ? error.message : 'unknown'}`)
    }
    try {
      const result = this.handle?.dispose?.()
      if (result !== undefined && typeof (result as PromiseLike<unknown>).then === 'function') {
        void Promise.resolve(result).catch((error: unknown) => {
          this.ctx.logger?.warn?.(`dsh-bots: usage projection dispose failed: ${error instanceof Error ? error.message : 'unknown'}`)
        })
      }
    } catch (error) {
      this.ctx.logger?.warn?.(`dsh-bots: usage projection dispose failed: ${error instanceof Error ? error.message : 'unknown'}`)
    }
    this.handle = undefined
  }

  private onSessionEvent(session: unknown, event: unknown): void {
    if (this.disposed) return
    if (!isRecord(event) || (event.type !== 'turn/end' && event.type !== 'tool/result')) return
    this.writeTail = this.writeTail
      .then(() => this.capture(session, event))
      .catch((error: unknown) => {
        this.ctx.logger?.warn?.(`dsh-bots: usage capture failed: ${error instanceof Error ? error.message : 'unknown'}`)
      })
  }

  private async capture(session: unknown, event: Record<string, unknown>): Promise<void> {
    const handle = await this.handleReady
    if (handle === undefined || this.disposed) return
    const sessionId = isRecord(session) && typeof session.id === 'string' ? session.id : undefined
    if (sessionId === undefined) return
    let botId = await this.deps.activity.botIdForHomeSession(sessionId)
    let workerAttribution: { readonly botId: string; readonly activityId: string; readonly workerRunId: string } | undefined
    if (botId === undefined) {
      workerAttribution = await this.deps.resolveWorkerSession?.(sessionId)
      if (workerAttribution === undefined) return
      botId = workerAttribution.botId
    }
    let state: DshBotsUsageState
    try {
      state = handle.stateOf(session)
    } catch {
      return
    }
    const previous = this.lastBySession.get(sessionId)
    const previousState = previous?.state ?? emptyUsageState()
    const delta = {
      input: Math.max(0, state.inputTokens - previousState.inputTokens),
      output: Math.max(0, state.outputTokens - previousState.outputTokens),
      cacheRead: Math.max(0, state.cacheRead - previousState.cacheRead),
      cacheWrite: Math.max(0, state.cacheWrite - previousState.cacheWrite),
      toolCalls: Math.max(0, state.toolCalls - previousState.toolCalls),
    }
    const data = isRecord(event.data) ? event.data : undefined
    const turnValue = data !== undefined && typeof data.turn === 'number' && Number.isFinite(data.turn) ? Math.trunc(data.turn) : undefined
    const at = typeof event.time === 'number' && Number.isFinite(event.time) ? event.time : (this.deps.now ?? (() => Date.now()))()
    this.lastBySession.set(sessionId, { state, at })
    await this.deps.activity.appendUsage({
      botId,
      sessionId,
      ...(workerAttribution === undefined ? {} : {
        activityId: workerAttribution.activityId,
        workerRunId: workerAttribution.workerRunId,
      }),
      ...(turnValue === undefined ? {} : { turnId: `turn:${turnValue}` }),
      at,
      input: delta.input,
      output: delta.output,
      cacheRead: delta.cacheRead,
      cacheWrite: delta.cacheWrite,
      toolCalls: delta.toolCalls,
    })
  }
}

/** Deterministic helper identifying one usage capture row's session/turn key. */
export function usageTurnId(turn: unknown): string | undefined {
  if (typeof turn !== 'number' || !Number.isFinite(turn)) return undefined
  return `turn:${Math.trunc(turn)}`
}

/** Re-export the persisted row type for callers that only import usage.ts. */
export type { ActivityUsageRecord }

/** Stable helper used by tests to build a synthetic message event. */
export function syntheticAssistantEvent(text: string, usage?: {
  readonly inputTokens?: number
  readonly outputTokens?: number
  readonly cacheReadTokens?: number
  readonly cacheWriteTokens?: number
}): Record<string, unknown> {
  return {
    type: 'assistant/message',
    data: {
      turn: 0,
      step: 0,
      message: { role: 'assistant', content: [{ type: 'text', text }] },
      ...(usage === undefined ? {} : { usage }),
    },
  }
}

/** Exported only so tests can build unique row ids when seeding usage. */
export const usageIdPrefix = (): string => `usage_${randomUUID()}`
