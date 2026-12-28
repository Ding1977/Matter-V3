/**
 * Host-only `dsh-bots-worker` session projection.
 *
 * The unit folds durable session events purely and synchronously into the
 * observable WorkerRun state (`idle` / `running` / `terminal` plus the last
 * turn-end reason). It is the single derivation for a DSH worker session's
 * status: `DshAdapter.status`/`wait`, restart reconciliation through
 * `sessionController`, and settlement all read `stateOf(session)` instead of
 * keeping a second in-adapter state machine. The persisted `worker_runs` row
 * is the Bots dispatch record; its `status` mirrors this observation.
 *
 * Events: `turn/start` opens a running turn, `step/start`/`step/end` advance
 * the step watermark, `turn/end` closes the turn with its reason
 * (`completed` / `error` / `aborted` / `max-tokens` / `interrupted` /
 * `forked` / `blocked`), and `todo/write` records the last todo batch seq.
 * Unrelated events return the same state reference.
 */
import type { Context } from '@deepseek-ai/cordis'
import { z } from 'zod'
import { getHostService } from './home-session.ts'

/** Projection key of the host-only worker unit. */
export const BOTS_WORKER_PROJECTION_KEY = 'dsh-bots-worker'
/** Schema version of the host-only worker unit. */
export const BOTS_WORKER_STATE_VERSION = 1

/** Derived phase of one worker session. */
export type DshWorkerPhase = 'idle' | 'running' | 'terminal'

/** Folded host-only worker state for one Worker session. */
export interface DshBotsWorkerState {
  readonly phase: DshWorkerPhase
  /** Number of turns opened (`turn/start`). */
  readonly turns: number
  /** Reason kind of the last closed turn. */
  readonly lastTurnKind?: string
  /** Raw failure code of the last `error` turn end (classification stays in the adapter). */
  readonly lastTurnErrorCode?: string
  /** Raw failure message of the last `error` turn end. */
  readonly lastTurnErrorMessage?: string
  /** Cancellation cause kind of the last `aborted` turn end (`hook` / `user` / `disposed` / ...). */
  readonly abortedCause?: string
  /** Hook reason of the last `aborted` turn end, when the cause is `hook`. */
  readonly abortedReason?: string
  /** Epoch ms of the last `turn/end`. */
  readonly lastTurnAt?: number
  /** Epoch ms of the last step event. */
  readonly lastStepAt?: number
  /** Session-log seq of the latest `todo/write` snapshot. */
  readonly lastTodoSeq?: number
}

/** Runtime schema validating persisted worker state. */
export const dshBotsWorkerStateSchema = z.strictObject({
  phase: z.enum(['idle', 'running', 'terminal']),
  turns: z.number().int().nonnegative(),
  lastTurnKind: z.string().optional(),
  lastTurnErrorCode: z.string().optional(),
  lastTurnErrorMessage: z.string().optional(),
  abortedCause: z.string().optional(),
  abortedReason: z.string().optional(),
  lastTurnAt: z.number().optional(),
  lastStepAt: z.number().optional(),
  lastTodoSeq: z.number().int().optional(),
})

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

/** Initial worker state for an empty session log. */
export function emptyDshBotsWorkerState(): DshBotsWorkerState {
  return { phase: 'idle', turns: 0 }
}

/**
 * Pure synchronous fold for the `dsh-bots-worker` host-only projection unit.
 * @param state - prior folded state.
 * @param event - next committed session event.
 * @returns next state, or the same state reference for unrelated events.
 */
export function applyDshBotsWorker(state: DshBotsWorkerState, event: unknown): DshBotsWorkerState {
  if (!isRecord(event) || typeof event.type !== 'string') return state
  const data = isRecord(event.data) ? event.data : undefined
  switch (event.type) {
    case 'turn/start':
      return { ...state, phase: 'running', turns: state.turns + 1 }
    case 'step/start':
    case 'step/end': {
      if (state.phase !== 'running') return state
      const at = typeof event.time === 'number' && Number.isFinite(event.time) ? event.time : state.lastStepAt
      if (at === state.lastStepAt) return state
      return { ...state, ...(at === undefined ? {} : { lastStepAt: at }) }
    }
    case 'turn/end': {
      const reason = data !== undefined && isRecord(data.reason) ? data.reason : { kind: 'completed' }
      const kind = nonEmptyString(reason.kind) ?? 'completed'
      const at = typeof event.time === 'number' && Number.isFinite(event.time) ? event.time : undefined
      const next: {
        phase: DshWorkerPhase
        turns: number
        lastTurnKind: string
        lastTurnErrorCode?: string
        lastTurnErrorMessage?: string
        abortedCause?: string
        abortedReason?: string
        lastTurnAt?: number
        lastStepAt?: number
        lastTodoSeq?: number
      } = {
        phase: 'terminal',
        turns: state.turns,
        lastTurnKind: kind,
        ...(state.lastStepAt === undefined ? {} : { lastStepAt: state.lastStepAt }),
        ...(state.lastTodoSeq === undefined ? {} : { lastTodoSeq: state.lastTodoSeq }),
        ...(at === undefined ? {} : { lastTurnAt: at }),
      }
      if (kind === 'error') {
        const failure = isRecord(reason.error) ? reason.error : undefined
        const code = nonEmptyString(failure?.code)
        const message = nonEmptyString(failure?.message)
        if (code !== undefined) next.lastTurnErrorCode = code
        if (message !== undefined) next.lastTurnErrorMessage = message
      }
      if (kind === 'aborted') {
        const cause = isRecord(reason.reason) ? reason.reason : undefined
        const causeKind = nonEmptyString(cause?.kind)
        const causeReason = nonEmptyString(cause?.reason)
        if (causeKind !== undefined) next.abortedCause = causeKind
        if (causeReason !== undefined) next.abortedReason = causeReason
      }
      return next
    }
    case 'todo/write': {
      const seq = typeof event.seq === 'number' && Number.isFinite(event.seq) ? Math.trunc(event.seq) : undefined
      if (seq === undefined || seq === state.lastTodoSeq) return state
      return { ...state, lastTodoSeq: seq }
    }
    default:
      return state
  }
}

/** Structural projection definition consumed by `sessionProjections.register`. */
export function createDshBotsWorkerProjection(): {
  readonly key: typeof BOTS_WORKER_PROJECTION_KEY
  readonly stateVersion: number
  readonly stateSchema: typeof dshBotsWorkerStateSchema
  readonly init: () => DshBotsWorkerState
  readonly apply: (state: DshBotsWorkerState, event: unknown) => DshBotsWorkerState
} {
  return {
    key: BOTS_WORKER_PROJECTION_KEY,
    stateVersion: BOTS_WORKER_STATE_VERSION,
    stateSchema: dshBotsWorkerStateSchema,
    init: () => emptyDshBotsWorkerState(),
    apply: applyDshBotsWorker,
  }
}

/** Structural projection handle returned by `sessionProjections.register`. */
export interface WorkerProjectionHandle {
  stateOf(session: unknown): DshBotsWorkerState
  dispose?(): Promise<void> | void
}

interface SessionProjectionsLike {
  register?(definition: unknown): unknown
}

/**
 * Register the host-only worker unit on `sessionProjections` when available.
 * @param ctx - plugin context.
 * @returns the registration promise, or a promise of undefined when unavailable.
 */
export function registerDshBotsWorkerProjection(ctx: Context): Promise<WorkerProjectionHandle | undefined> {
  const projections = getHostService<SessionProjectionsLike>(ctx, 'sessionProjections')
  if (projections === undefined || typeof projections.register !== 'function') {
    return Promise.resolve(undefined)
  }
  return Promise.resolve()
    .then(() => projections.register?.(createDshBotsWorkerProjection()))
    .then((result) => {
      if (result === undefined || result === null) return undefined
      return Promise.resolve(result) as unknown as Promise<WorkerProjectionHandle>
    })
    .catch(() => undefined)
}
