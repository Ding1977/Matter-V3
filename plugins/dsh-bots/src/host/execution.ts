/**
 * Read-only execution sub-state derived from the official `timeline`
 * session projection. Timeline changes never write an Activity sidecar or
 * change its main status; they only affect the derived `execution` DTO.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { ActivityExecutionDto } from '../shared/remote-types.ts'
import { getHostService } from './home-session.ts'

/** Minimal task fields read from the timeline view. */
export interface TimelineTaskLike {
  readonly id: string
  readonly parent: string | null
  readonly title?: string
  readonly description?: string
  readonly status: string
  readonly done?: readonly [number, number]
  readonly timeShare?: number
  readonly mode?: string
}

/** Minimal tree fields read from the timeline view. */
export interface TimelineTreeLike {
  readonly id: string
  readonly title?: string
  readonly tasks?: readonly TimelineTaskLike[]
}

/** Minimal timeline wire view. */
export interface TimelineViewLike {
  readonly trees?: readonly TimelineTreeLike[]
}

/** One top-level timeline task that identifies a lazily registered Activity. */
export interface TimelineRootDescriptor {
  readonly treeId: string
  readonly rootTaskId: string
  readonly title: string
  readonly description?: string
}

const ROLLUP_VALUES = ['pending', 'active', 'paused', 'blocked', 'done', 'retired'] as const
type Rollup = (typeof ROLLUP_VALUES)[number]

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function normalizeView(value: unknown): TimelineViewLike | undefined {
  if (!isRecord(value)) return undefined
  const trees = value.trees
  if (!Array.isArray(trees)) return undefined
  const normalized: TimelineTreeLike[] = []
  for (const rawTree of trees) {
    if (!isRecord(rawTree) || typeof rawTree.id !== 'string') continue
    const rawTasks = Array.isArray(rawTree.tasks) ? rawTree.tasks : []
    const tasks: TimelineTaskLike[] = []
    for (const rawTask of rawTasks) {
      if (!isRecord(rawTask) || typeof rawTask.id !== 'string') continue
      const parent = typeof rawTask.parent === 'string' ? rawTask.parent : null
      const status = typeof rawTask.status === 'string' ? rawTask.status : 'pending'
      const done = Array.isArray(rawTask.done) && rawTask.done.length === 2
        && typeof rawTask.done[0] === 'number' && typeof rawTask.done[1] === 'number'
        ? [rawTask.done[0], rawTask.done[1]] as const
        : undefined
      tasks.push({
        id: rawTask.id,
        parent,
        ...(typeof rawTask.title === 'string' ? { title: rawTask.title } : {}),
        ...(typeof rawTask.description === 'string' ? { description: rawTask.description } : {}),
        status,
        ...(done === undefined ? {} : { done }),
        ...(typeof rawTask.timeShare === 'number' && rawTask.timeShare > 0 ? { timeShare: rawTask.timeShare } : {}),
        ...(typeof rawTask.mode === 'string' ? { mode: rawTask.mode } : {}),
      })
    }
    normalized.push({
      id: rawTree.id,
      ...(typeof rawTree.title === 'string' ? { title: rawTree.title } : {}),
      tasks,
    })
  }
  return { trees: normalized }
}

/**
 * Extract top-level timeline tasks (parent === null) from a timeline view.
 * @param rawView - timeline wire view.
 * @returns root descriptors in view order.
 */
export function extractTimelineRoots(rawView: unknown): readonly TimelineRootDescriptor[] {
  const view = normalizeView(rawView)
  if (view === undefined) return []
  const roots: TimelineRootDescriptor[] = []
  for (const tree of view.trees ?? []) {
    for (const task of tree.tasks ?? []) {
      if (task.parent !== null) continue
      roots.push({
        treeId: tree.id,
        rootTaskId: task.id,
        title: (task.title ?? tree.title ?? task.id).trim() || task.id,
        ...(task.description === undefined || task.description.length === 0 ? {} : { description: task.description }),
      })
    }
  }
  return roots
}

function isRollup(value: string): value is Rollup {
  return (ROLLUP_VALUES as readonly string[]).includes(value)
}

interface Measure {
  readonly status: Rollup
  readonly progress: number
}

function clampRatio(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.min(1, Math.max(0, value))
}

function leafProgress(task: TimelineTaskLike): number {
  if (task.status === 'done') return 1
  const done = task.done
  if (done === undefined || done[1] <= 0) return 0
  return clampRatio(done[0] / done[1])
}

/**
 * Derive one Activity's execution DTO from the Timeline wire view.
 * @param rawView - timeline wire view.
 * @param sessionId - owner Home session id.
 * @param treeId - timeline tree id.
 * @param rootTaskId - top-level task id.
 * @returns the execution DTO, or null when the tree/task is absent.
 */
export function deriveExecution(
  rawView: unknown,
  sessionId: string,
  treeId: string,
  rootTaskId: string,
): ActivityExecutionDto | null {
  const view = normalizeView(rawView)
  if (view === undefined) return null
  const tree = (view.trees ?? []).find(candidate => candidate.id === treeId)
  if (tree === undefined) return null
  const tasks = tree.tasks ?? []
  const root = tasks.find(task => task.id === rootTaskId)
  if (root === undefined) return null

  const included = new Set<string>([rootTaskId])
  let changed = true
  while (changed) {
    changed = false
    for (const task of tasks) {
      if (included.has(task.id)) continue
      if (task.parent !== null && included.has(task.parent)) {
        included.add(task.id)
        changed = true
      }
    }
  }
  const subtree = tasks.filter(task => included.has(task.id))
  const nonRetired = subtree.filter(task => task.status !== 'retired')
  const children = new Map<string | null, TimelineTaskLike[]>()
  for (const task of nonRetired) {
    const siblings = children.get(task.parent)
    if (siblings === undefined) children.set(task.parent, [task])
    else siblings.push(task)
  }

  const measures = new Map<string, Measure>()
  const measure = (task: TimelineTaskLike): Measure => {
    const cached = measures.get(task.id)
    if (cached !== undefined) return cached
    if (task.status === 'retired' || !isRollup(task.status)) {
      const value: Measure = { status: 'retired', progress: 0 }
      measures.set(task.id, value)
      return value
    }
    const kids = children.get(task.id) ?? []
    if (kids.length === 0) {
      const value: Measure = { status: task.status, progress: leafProgress(task) }
      measures.set(task.id, value)
      return value
    }
    const rows = kids.map((kid) => {
      const value = measure(kid)
      return { task: kid, value, share: (kid.timeShare ?? 1) > 0 ? (kid.timeShare ?? 1) : 1 }
    })
    const statuses = rows.map(row => row.value.status)
    const status: Rollup = statuses.every(state => state === 'done')
      ? 'done'
      : statuses.includes('active')
        ? 'active'
        : statuses.includes('blocked')
          ? 'blocked'
          : statuses.includes('paused')
            ? 'paused'
            : 'pending'
    const largest = Math.max(...rows.map(row => row.share))
    const total = rows.reduce((sum, row) => sum + row.share / largest, 0)
    const progress = status === 'done'
      ? 1
      : total <= 0
        ? 0
        : Math.min(0.9999, rows.reduce((sum, row) => sum + (row.share / largest) * row.value.progress, 0) / total)
    const value: Measure = { status, progress: clampRatio(progress) }
    measures.set(task.id, value)
    return value
  }

  const rootMeasure = measure(root)
  const rollup: Rollup = root.status === 'retired' ? 'retired' : isRollup(rootMeasure.status) ? rootMeasure.status : 'pending'
  const progress = rollup === 'retired' ? 0 : rootMeasure.progress
  const counts: Record<string, number> = {
    total: subtree.length,
    pending: 0,
    active: 0,
    paused: 0,
    blocked: 0,
    done: 0,
    retired: 0,
  }
  for (const task of subtree) {
    const status = task.status === 'retired' ? 'retired' : measure(task).status
    counts[status] = (counts[status] ?? 0) + 1
  }
  return {
    kind: 'plan',
    sessionId,
    treeId,
    rootTaskId,
    rollup,
    progress: Math.round(progress * 10_000) / 10_000,
    counts,
  }
}

/** Structural reader of one Activity's derived execution sub-state. */
export interface ActivityExecutionReader {
  resolve(sidecar: {
    readonly activityId?: string
    readonly ownerSessionId: string
    readonly treeId?: string
    readonly rootTaskId?: string
  }): ActivityExecutionDto | null
}

interface SessionLike {
  readonly id?: string
}

interface SessionsServiceLike {
  get?(sessionId: string): SessionLike | undefined
}

interface ProjectionsServiceLike {
  getProjections?(subject: unknown, keys?: readonly string[]): {
    values?: Record<string, unknown>
  } | undefined
}

/**
 * Reserved execution to the official `timeline` projection read-only.
 * Missing sessions or projections degrade to `null` (execution state none)
 * without touching sidecar state.
 */
export class TimelineExecutionReader implements ActivityExecutionReader {
  private readonly sessions: SessionsServiceLike | undefined
  private readonly projections: ProjectionsServiceLike | undefined

  /**
   * @param ctx - plugin context; `sessions` and `sessionProjections` are read structurally.
   */
  constructor(private readonly ctx: Context) {
    this.sessions = getHostService<SessionsServiceLike>(ctx, 'sessions')
    this.projections = getHostService<ProjectionsServiceLike>(ctx, 'sessionProjections')
  }

  resolve(sidecar: {
    readonly activityId?: string
    readonly ownerSessionId: string
    readonly treeId?: string
    readonly rootTaskId?: string
  }): ActivityExecutionDto | null {
    if (sidecar.treeId === undefined || sidecar.rootTaskId === undefined) return null
    const session = this.sessions?.get?.(sidecar.ownerSessionId)
    if (session === undefined || session === null) return null
    let view: unknown
    try {
      const snapshot = this.projections?.getProjections?.(session, ['timeline'])
      view = snapshot?.values?.['timeline']
    } catch {
      return null
    }
    return deriveExecution(view, sidecar.ownerSessionId, sidecar.treeId, sidecar.rootTaskId)
  }

  /** Expose registered timeline view from one live session for the registrar. */
  timelineViewOf(session: unknown): unknown {
    try {
      const snapshot = this.projections?.getProjections?.(session, ['timeline'])
      return snapshot?.values?.['timeline']
    } catch {
      return undefined
    }
  }

  /** The current raw view and derived execution for one session (read-only). */
  viewForSession(sessionId: string): unknown {
    const session = this.sessions?.get?.(sessionId)
    return session === undefined ? undefined : this.timelineViewOf(session)
  }

  /** Return the zero-offset read helper for a sidecar locator (delegates to resolve). */
  resolveLocator(ownerSessionId: string, treeId: string | undefined, rootTaskId: string | undefined): ActivityExecutionDto | null {
    if (treeId === undefined || rootTaskId === undefined) return null
    const session = this.sessions?.get?.(ownerSessionId)
    if (session === undefined) return null
    const view = this.timelineViewOf(session)
    return deriveExecution(view, ownerSessionId, treeId, rootTaskId)
  }

  /** Current view property used by tests to verify ctx wiring. */
  get context(): Context {
    return this.ctx
  }
}
