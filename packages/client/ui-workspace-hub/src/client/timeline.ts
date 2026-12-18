/** Defensive reader for the installed Timeline plugin's wire view. */

import type {
  TimelineAnnotation, TimelineAnnotationTarget, TimelineReport, TimelineTask, TimelineTaskRevision, TimelineTree,
  TimelineViewLike,
} from "./types.ts"

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function stringField(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined
}

function stringList(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const list = value.filter((item): item is string => typeof item === "string")
  return list.length === 0 && value.length > 0 ? undefined : list
}

const TASK_STATUSES = new Set<TimelineTask["status"]>(["pending", "active", "paused", "blocked", "done", "retired"])

function normalizeRevision(raw: unknown): TimelineTaskRevision | undefined {
  if (!isRecord(raw)) return undefined
  const at = finiteNumber(raw.at)
  if (at === undefined) return undefined
  const previous = raw.previousProgress
  return {
    at,
    ...(stringField(raw.title) === undefined ? {} : { title: stringField(raw.title) }),
    ...(stringField(raw.status) === undefined ? {} : { status: stringField(raw.status) }),
    ...(stringField(raw.note) === undefined ? {} : { note: stringField(raw.note) }),
    ...(stringField(raw.description) === undefined ? {} : { description: stringField(raw.description) }),
    ...(stringField(raw.details) === undefined ? {} : { details: stringField(raw.details) }),
    ...(finiteNumber(raw.progress) === undefined ? {} : { progress: finiteNumber(raw.progress) }),
    ...(previous === null || finiteNumber(previous) !== undefined ? { previousProgress: finiteNumber(previous) ?? null } : {}),
  }
}

function normalizeTask(raw: unknown): TimelineTask | undefined {
  if (!isRecord(raw)) return undefined
  const id = stringField(raw.id)
  if (id === undefined || id === "") return undefined
  const doneRaw = raw.done
  const done: readonly [number, number] = Array.isArray(doneRaw)
    && typeof doneRaw[0] === "number" && Number.isFinite(doneRaw[0])
    && typeof doneRaw[1] === "number" && Number.isFinite(doneRaw[1]) && doneRaw[1] > 0
    ? [doneRaw[0], doneRaw[1]]
    : [0, 1]
  const statusRaw = stringField(raw.status) as TimelineTask["status"] | undefined
  const status = statusRaw !== undefined && TASK_STATUSES.has(statusRaw) ? statusRaw : "pending"
  const parent = raw.parent === null ? null : stringField(raw.parent) ?? null
  const priority = raw.priority === null ? null : stringField(raw.priority)
  const modeRaw = stringField(raw.mode)
  const history = Array.isArray(raw.history)
    ? raw.history.flatMap((item) => {
      const revision = normalizeRevision(item)
      return revision === undefined ? [] : [revision]
    })
    : undefined
  const remaining = raw.remaining === null ? null : finiteNumber(raw.remaining)
  return {
    id,
    parent,
    title: stringField(raw.title) ?? id,
    status,
    done,
    timeShare: Math.max(0.000001, finiteNumber(raw.timeShare) ?? 1),
    ...(remaining === undefined ? {} : { remaining }),
    ...(modeRaw === "serial" || modeRaw === "parallel" ? { mode: modeRaw } : {}),
    ...(stringField(raw.note) === undefined ? {} : { note: stringField(raw.note) }),
    ...(stringField(raw.description) === undefined ? {} : { description: stringField(raw.description) }),
    ...(stringField(raw.details) === undefined ? {} : { details: stringField(raw.details) }),
    ...(raw.priority === null || priority !== undefined ? { priority: priority ?? null } : {}),
    ...(history === undefined ? {} : { history }),
    updatedAt: finiteNumber(raw.updatedAt) ?? 0,
  }
}

function normalizeTree(raw: unknown): TimelineTree | undefined {
  if (!isRecord(raw)) return undefined
  const id = stringField(raw.id)
  if (id === undefined || id === "") return undefined
  const tasks = Array.isArray(raw.tasks)
    ? raw.tasks.flatMap((item) => {
      const task = normalizeTask(item)
      return task === undefined ? [] : [task]
    })
    : []
  return {
    id,
    title: stringField(raw.title) ?? id,
    ...(stringField(raw.description) === undefined ? {} : { description: stringField(raw.description) }),
    ...(finiteNumber(raw.createdAt) === undefined ? {} : { createdAt: finiteNumber(raw.createdAt) }),
    tasks,
    ...(finiteNumber(raw.lastTaskUpdate) === undefined ? {} : { lastTaskUpdate: finiteNumber(raw.lastTaskUpdate) }),
  }
}

function normalizeReport(raw: unknown): TimelineReport | undefined {
  if (!isRecord(raw)) return undefined
  const id = stringField(raw.id)
  if (id === undefined || id === "") return undefined
  const summaryRaw = isRecord(raw.summary) ? raw.summary : undefined
  const summary = summaryRaw === undefined ? undefined : {
    progress: stringList(summaryRaw.progress),
    uncertainties: stringList(summaryRaw.uncertainties),
    userActions: stringList(summaryRaw.userActions),
  }
  const children = stringList(raw.children)
  const ranges = Array.isArray(raw.ranges)
    ? raw.ranges.flatMap((range): readonly (readonly [number, number])[] => {
      if (!Array.isArray(range) || range.length < 2) return []
      const start = finiteNumber(range[0])
      const end = finiteNumber(range[1])
      return start === undefined || end === undefined ? [] : [[start, end] as const]
    })
    : undefined
  return {
    id,
    ...(finiteNumber(raw.level) === undefined ? {} : { level: finiteNumber(raw.level) }),
    ...(finiteNumber(raw.createdAt) === undefined ? {} : { createdAt: finiteNumber(raw.createdAt) }),
    ...(finiteNumber(raw.start) === undefined ? {} : { start: finiteNumber(raw.start) }),
    ...(finiteNumber(raw.end) === undefined ? {} : { end: finiteNumber(raw.end) }),
    ...(stringField(raw.policy) === undefined ? {} : { policy: stringField(raw.policy) }),
    ...(children === undefined ? {} : { children }),
    ...(stringField(raw.source) === undefined ? {} : { source: stringField(raw.source) }),
    ...(finiteNumber(raw.toolCount) === undefined ? {} : { toolCount: finiteNumber(raw.toolCount) }),
    ...(finiteNumber(raw.covered) === undefined ? {} : { covered: finiteNumber(raw.covered) }),
    ...(finiteNumber(raw.workMs) === undefined ? {} : { workMs: finiteNumber(raw.workMs) }),
    ...(ranges === undefined ? {} : { ranges }),
    ...(summary === undefined ? {} : {
      summary: {
        ...(summary.progress === undefined ? {} : { progress: summary.progress }),
        ...(summary.uncertainties === undefined ? {} : { uncertainties: summary.uncertainties }),
        ...(summary.userActions === undefined ? {} : { userActions: summary.userActions }),
      },
    }),
  }
}

function normalizeTarget(raw: unknown): TimelineAnnotationTarget | undefined {
  if (!isRecord(raw)) return undefined
  const kind = stringField(raw.kind)
  if (kind !== "tree" && kind !== "task" && kind !== "report") return undefined
  return {
    kind,
    ...(stringField(raw.tree) === undefined ? {} : { tree: stringField(raw.tree) }),
    ...(stringField(raw.task) === undefined ? {} : { task: stringField(raw.task) }),
    ...(stringField(raw.report) === undefined ? {} : { report: stringField(raw.report) }),
  }
}

function normalizeAnnotation(raw: unknown): TimelineAnnotation | undefined {
  if (!isRecord(raw)) return undefined
  const id = stringField(raw.id)
  const target = normalizeTarget(raw.target)
  const text = stringField(raw.text)
  if (id === undefined || id === "" || target === undefined || text === undefined) return undefined
  const replyRaw = isRecord(raw.reply) ? raw.reply : undefined
  const replyText = replyRaw === undefined ? undefined : stringField(replyRaw.text)
  const replyAt = replyRaw === undefined ? undefined : finiteNumber(replyRaw.createdAt)
  const controlRaw = isRecord(raw.control) ? raw.control : undefined
  const outcomeRaw = controlRaw !== undefined && isRecord(controlRaw.outcome) ? controlRaw.outcome : undefined
  return {
    id,
    target,
    text,
    createdAt: finiteNumber(raw.createdAt) ?? 0,
    ...(replyText === undefined || replyAt === undefined ? {} : { reply: { text: replyText, createdAt: replyAt } }),
    ...(controlRaw === undefined ? {} : {
      control: {
        ...(stringField(controlRaw.action) === undefined ? {} : { action: stringField(controlRaw.action) }),
        ...(stringField(controlRaw.delivery) === undefined ? {} : { delivery: stringField(controlRaw.delivery) }),
        ...(controlRaw.outcome === null ? { outcome: null } : outcomeRaw === undefined ? {} : {
          outcome: { ...(stringField(outcomeRaw.status) === undefined ? {} : { status: stringField(outcomeRaw.status) }) },
        }),
      },
    }),
    ...(raw.reply === null ? { reply: null } : {}),
  }
}

/**
 * Read an untrusted Timeline projection value into the narrow read-only view.
 * Invalid records are dropped one by one; missing arrays become empty so the
 * right rail can render loading/empty states without crashing.
 */
export function normalizeTimelineView(raw: unknown): TimelineViewLike {
  if (!isRecord(raw)) {
    return { trees: [], annotations: [], activeTreeId: null, reports: [], error: null }
  }
  const readList = <T,>(value: unknown, normalize: (item: unknown) => T | undefined): T[] => (
    Array.isArray(value)
      ? value.flatMap((item) => {
        const normalized = normalize(item)
        return normalized === undefined ? [] : [normalized]
      })
      : []
  )
  const trees = readList(raw.trees, normalizeTree)
  const reports = readList(raw.reports, normalizeReport)
  const annotations = readList(raw.annotations, normalizeAnnotation)
  const activeRaw = raw.activeTreeId
  const activeTreeId = typeof activeRaw === "string" ? activeRaw : null
  const error = stringField(raw.error) ?? null
  return { trees, annotations, activeTreeId, reports, error }
}
