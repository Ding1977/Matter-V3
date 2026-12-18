/**
 * Pure read model for the Home panel. It never writes to DSH: every value is a
 * projection of existing Sessions, Workspaces, status, jobs and Forge facts.
 */

import { normalizeTimelineView } from "./timeline.ts"
import type {
  ActivityItemView, ActivitySummaryView, ArchivedFilter, ChangeRequestMap, ChangeRequestStateView, ChangeRequestTone,
  ChangeRequestView, ForgeWorktreeModel, HomeFilter, JobViewLike, ModelView, SessionId, SessionListStateView,
  SessionProjectionSnapshot, SessionStatsView, SessionStatusMap, SessionStatusView, SessionSummaryView, TokenUsageView,
  TimelineReport, TimelineTask, TimelineTree, TimelineViewLike, WorkspaceSnapshotView, WorkspaceView, WorktreeView,
  WorktreeCheckView,
} from "./types.ts"

export type ProgressPart = "done" | "active" | "pending" | "blocked"
export type ProgressParts = Readonly<Record<ProgressPart, { readonly fraction: number; readonly leaves: number }>>
export type TimelineTaskState = TimelineTask["status"]

export interface TimelineMeasure {
  readonly progress: number
  readonly status: TimelineTaskState
  readonly parts: ProgressParts
}

export interface TimelineSummary {
  readonly treeId: string
  readonly treeTitle: string
  readonly progress: number
  readonly status: TimelineTaskState
  readonly parts: ProgressParts
  readonly activeTask?: { readonly title: string; readonly note?: string }
  readonly blockedTask?: { readonly title: string; readonly note?: string }
  readonly lastUpdatedAt?: number
  readonly recentReport?: { readonly progress?: string; readonly at?: number }
  readonly treeCount: number
  readonly blockedLeaves: number
}

export interface SessionStatusPresentation {
  readonly kind: "running" | "waiting" | "failed" | "completed-unread" | "new" | "idle"
  readonly waitingKind?: "approval" | "plan" | "question" | "other"
}

export interface TokenUsageSummary extends TokenUsageView {
  /** Prompt-side total: uncached input plus cache reads and writes. */
  readonly inputTotal: number
  /** True only when the cumulative projection actually carries non-zero cache traffic. */
  readonly cacheObserved: boolean
  /** Official StatsPills percentage text; null when no prompt tokens were billed. */
  readonly cacheHitPercent: string | null
}

export interface HomeSession {
  readonly id: SessionId
  /** Display label shown by the page (falls back to id). */
  readonly title: string
  /** Stored durable title only; empty for blank/unnamed rows, used for native menu targets. */
  readonly storedTitle: string
  readonly workspaceId: string
  /** Whether the Host row is the provisional blank New Session row. */
  readonly blank?: boolean
  /** Whether the Workspace registry currently archives this Session. */
  readonly archived?: boolean
  /** Session working directory projected by DSH, falling back to the header cwd. */
  readonly workingDirectory?: string
  readonly updatedAt: number
  readonly pinned: boolean
  readonly running: boolean
  readonly status: SessionStatusPresentation
  readonly timeline: TimelineSummary | null
  /** Full Timeline projection value for the right-rail Timeline view; null when absent. */
  readonly timelineView: TimelineViewLike | null
  readonly timelineState: "loading" | "ready" | "error" | "absent"
  readonly stats: SessionStatsView | null
  readonly token: TokenUsageSummary | null
  readonly model: ModelView | null
  readonly activities: readonly ActivitySummaryView[]
  readonly worktree: ForgeWorktreeModel
  readonly hasBlockedTasks: boolean
  readonly hasAttentionChangeRequest: boolean
  readonly projectionState: SessionProjectionSnapshot["state"] | "missing"
}

export interface HomeGroup {
  readonly id: string
  /** False for the synthetic Ungrouped bucket. */
  readonly workspace: boolean
  readonly title: string
  readonly path: string
  readonly sessions: readonly HomeSession[]
  readonly worktreeCount: number
  readonly attentionChangeRequests: number
}

export interface HomeHeader {
  readonly workspaceCount: number
  readonly sessionCount: number
  readonly runningCount: number
  readonly waitingCount: number
  readonly blockedCount: number
  readonly worktreeCount: number
  readonly attentionChangeRequestCount: number
  readonly openChangeRequestCount: number
  readonly draftChangeRequestCount: number
  readonly unknownChangeRequestCount: number
  readonly worktreesChecked: number
  readonly worktreesChanged: number
  readonly worktreesMissing: number
  readonly timelineAvailable: boolean
  readonly forgeAvailable: boolean
  readonly projectionsLoading: number
  readonly projectionErrors: number
}

export interface HomeModel {
  readonly groups: readonly HomeGroup[]
  readonly header: HomeHeader
  readonly totalSessions: number
}

export interface BuildHomeModelInput {
  readonly sessionState: SessionListStateView
  readonly workspaceSnapshot: WorkspaceSnapshotView
  readonly statuses: SessionStatusMap
  readonly crStates: ChangeRequestMap
  readonly jobsRows: Readonly<Record<string, readonly JobViewLike[]>>
  readonly archivedFilter?: ArchivedFilter
}

const NO_PARTS: ProgressParts = {
  done: { fraction: 0, leaves: 0 },
  active: { fraction: 0, leaves: 0 },
  pending: { fraction: 0, leaves: 0 },
  blocked: { fraction: 0, leaves: 0 },
}

const NO_REPORT_ACTIVITY = "no-activity"

function emptyParts(): Record<ProgressPart, { fraction: number; leaves: number }> {
  return {
    done: { fraction: 0, leaves: 0 },
    active: { fraction: 0, leaves: 0 },
    pending: { fraction: 0, leaves: 0 },
    blocked: { fraction: 0, leaves: 0 },
  }
}

function remainderState(status: TimelineTaskState): "active" | "pending" | "blocked" {
  return status === "active" || status === "blocked" ? status : "pending"
}

/**
 * Mirror Timeline's weighted measure: leaf completion is its done units, while
 * a group uses its children's timeShare divided by the largest sibling share.
 */
export function measureTimeline(tasks: readonly TimelineTask[]): ReadonlyMap<string | null, TimelineMeasure> {
  const children = new Map<string | null, TimelineTask[]>()
  for (const task of tasks) {
    if (task.status === "retired") continue
    const siblings = children.get(task.parent)
    if (siblings === undefined) children.set(task.parent, [task])
    else siblings.push(task)
  }

  const result = new Map<string | null, TimelineMeasure>()
  const visit = (id: string | null, mode: "serial" | "parallel" | undefined): TimelineMeasure | undefined => {
    const rows = children.get(id)
    if (rows === undefined) return undefined
    const values: { task: TimelineTask; value: TimelineMeasure }[] = rows.map(task => {
      const nested = visit(task.id, task.mode)
      if (nested !== undefined) return { task, value: nested }
      const progress = task.status === "done" ? 1 : Math.max(0, Math.min(1, task.done[0] / task.done[1]))
      const parts = emptyParts()
      parts.done.fraction = progress
      parts[task.status === "done" ? "done" : remainderState(task.status)].fraction = 1 - progress
      parts[task.status === "done" ? "done" : remainderState(task.status)].leaves = 1
      const value: TimelineMeasure = { progress, status: task.status, parts }
      result.set(task.id, value)
      return { task, value }
    })
    if (values.length === 0) return undefined
    const largest = Math.max(...rows.map(task => task.timeShare))
    const total = values.reduce((sum, { task }) => sum + task.timeShare / largest, 0)
    const states = values.map(({ value }) => value.status)
    const status: TimelineTaskState = states.every(state => state === "done")
      ? "done"
      : states.includes("active")
        ? "active"
        : states.includes("blocked")
          ? "blocked"
          : states.includes("paused")
            ? "paused"
            : "pending"
    const progress = status === "done"
      ? 1
      : Math.min(
          0.9999,
          values.reduce((sum, { task, value }) => sum + (task.timeShare / largest) * value.progress, 0) / total,
        )
    const parts = emptyParts()
    for (const { task, value } of values) {
      const weight = task.timeShare / largest / total
      for (const part of ["done", "active", "pending", "blocked"] as const) {
        parts[part].fraction += weight * value.parts[part].fraction
        parts[part].leaves += value.parts[part].leaves
      }
    }
    parts.done.fraction = progress
    const rest = parts.active.fraction + parts.pending.fraction + parts.blocked.fraction
    for (const part of ["active", "pending", "blocked"] as const) {
      parts[part].fraction = rest === 0 ? 0 : parts[part].fraction / rest * (1 - progress)
    }
    if (rest === 0) parts[remainderState(status)].fraction = 1 - progress
    const value: TimelineMeasure = { progress, status, parts }
    result.set(id, value)
    return value
  }

  // The virtual root is always measured as serial; its id is null.
  visit(null, "serial")
  return result
}

function activeTree(view: TimelineViewLike): TimelineTree | undefined {
  if (view.activeTreeId === null) return undefined
  return view.trees.find(tree => tree.id === view.activeTreeId)
}

/** Compact, consistent interpretation of the Timeline projection. */
export function summarizeTimeline(view: TimelineViewLike | undefined | null): TimelineSummary | null {
  if (view === undefined || view === null) return null
  const tree = activeTree(view)
  if (tree === undefined) return null
  const measures = measureTimeline(tree.tasks)
  const root = measures.get(null)
  if (root === undefined) return null
  const nonRetired = tree.tasks.filter(task => task.status !== "retired")
  const parents = new Set(nonRetired.map(task => task.parent).filter((parent): parent is string => parent !== null))
  const activeTask = nonRetired.find(task => task.status === "active" && !parents.has(task.id))
    ?? nonRetired.find(task => task.status === "active")
  const blockedTask = nonRetired.find(task => task.status === "blocked" && !parents.has(task.id))
    ?? nonRetired.find(task => task.status === "blocked")
  const latestTime = tree.lastTaskUpdate ?? Math.max(0, ...nonRetired.map(task => task.updatedAt))
  const reports = (view.reports ?? []).filter((report: TimelineReport) => report.source !== NO_REPORT_ACTIVITY)
    .slice()
    .sort((left, right) => (right.createdAt ?? right.end ?? 0) - (left.createdAt ?? left.end ?? 0))
  const newestReport = reports[0]
  const reportText = newestReport?.summary?.progress?.find(line => line.trim() !== "")
  return {
    treeId: tree.id,
    treeTitle: tree.title,
    progress: root.progress,
    status: root.status,
    parts: root.parts,
    ...(activeTask === undefined ? {} : {
      activeTask: { title: activeTask.title, ...(activeTask.note ? { note: activeTask.note } : {}) },
    }),
    ...(blockedTask === undefined ? {} : {
      blockedTask: { title: blockedTask.title, ...(blockedTask.note ? { note: blockedTask.note } : {}) },
    }),
    ...(latestTime > 0 ? { lastUpdatedAt: latestTime } : {}),
    ...(newestReport === undefined ? {} : {
      recentReport: {
        ...(reportText ? { progress: reportText } : {}),
        ...((newestReport.createdAt ?? newestReport.end) !== undefined
          ? { at: newestReport.createdAt ?? newestReport.end }
          : {}),
      },
    }),
    treeCount: view.trees.length,
    blockedLeaves: root.parts.blocked.leaves,
  }
}

function statusOf(entry: SessionSummaryView, status: SessionStatusView | undefined): SessionStatusPresentation {
  const pendingKind = status?.pendingInteraction?.kind
  if (pendingKind !== undefined) {
    const lower = pendingKind.toLowerCase()
    const waitingKind = lower.includes("approv") ? "approval"
      : lower.includes("plan") ? "plan"
        : lower.includes("question") || lower.includes("ask") ? "question" : "other"
    return { kind: "waiting", waitingKind }
  }
  if (status?.running === true || entry.running) return { kind: "running" }
  if (status?.completionUnread === true) {
    return { kind: status.completionFailed === true ? "failed" : "completed-unread" }
  }
  if (status?.completionFailed === true) return { kind: "failed" }
  if (entry.blank) return { kind: "new" }
  return { kind: "idle" }
}

function changedRequestTone(snapshot: ChangeRequestStateView | undefined): ChangeRequestTone {
  if (snapshot === undefined) return "unknown"
  if (snapshot.state !== "open") return snapshot.state
  if (snapshot.draft) return "draft"
  if (snapshot.checksRollup === "failure"
    || snapshot.reviewDecision === "changes-requested"
    || snapshot.mergeability === "conflicting") return "blocked"
  return "open"
}

function forgeOf(values: Readonly<Record<string, unknown>>, crStates: ChangeRequestMap): ForgeWorktreeModel {
  const candidate = values["forgeWorktree"]
  const worktree = candidate !== null && typeof candidate === "object"
    ? candidate as WorktreeView
    : null
  const bindings = Array.isArray(values["forgeChangeRequests"])
    ? values["forgeChangeRequests"] as readonly { readonly url?: unknown; readonly dismissed?: unknown }[]
    : []
  const changeRequests: ChangeRequestView[] = []
  for (const binding of bindings) {
    if (typeof binding.url !== "string" || binding.dismissed === true) continue
    const state = crStates.get(binding.url)
    changeRequests.push({
      url: binding.url,
      ...(state === undefined ? {} : { state }),
      tone: changedRequestTone(state),
    })
  }
  const urgency: Record<ChangeRequestTone, number> = { blocked: 0, open: 1, draft: 2, unknown: 3, merged: 4, closed: 5 }
  changeRequests.sort((left, right) => urgency[left.tone] - urgency[right.tone])
  return { worktree, changeRequests }
}

function numberField(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined
}

function statsOf(values: Readonly<Record<string, unknown>>): SessionStatsView | null {
  const raw = values["sessionStats"] as { turns?: unknown; steps?: unknown } | undefined
  if (raw === undefined || raw === null) return null
  const turns = numberField(raw.turns)
  const steps = numberField(raw.steps)
  if (turns === undefined || steps === undefined) return null
  return { turns, steps }
}

/**
 * Keep only the small, read-only worktree facts from Forge's panel state.
 * The local files are Forge's branch-scope diff: committed and uncommitted
 * changes against the fork point, never labelled "uncommitted".
 */
export function summarizeWorktreeCheck(raw: unknown): WorktreeCheckView {
  if (raw === null || typeof raw !== "object") return { state: "error", message: "invalid Forge panel state" }
  const frame = raw as {
    readonly checkout?: {
      readonly state?: string
      readonly message?: string
      readonly checkout?: { readonly branch?: string | null }
    }
    readonly local?: {
      readonly base?: string | null
      readonly files?: readonly { readonly additions?: number; readonly deletions?: number; readonly untracked?: boolean }[]
      readonly omitted?: number
    } | null
    readonly worktree?: {
      readonly missing?: unknown
      readonly restoration?: unknown
      readonly creation?: { readonly phase?: string } | null
      readonly failure?: { readonly message?: string } | null
    }
  }
  const worktree = frame.worktree
  const missing = worktree?.missing !== undefined && worktree?.missing !== null
  const restoring = worktree?.restoration !== undefined && worktree?.restoration !== null
  const creation = worktree?.creation ?? null
  const failure = worktree?.failure?.message
  const flags = {
    ...(missing ? { missing: true } : {}),
    ...(restoring ? { restoring: true } : {}),
    ...(creation?.phase !== undefined ? { creatingPhase: creation.phase } : {}),
    ...(typeof failure === "string" ? { failure } : {}),
  }
  const checkout = frame.checkout
  if (checkout === undefined || checkout === null) return { state: "error", message: "Forge checkout unavailable", ...flags }
  if (checkout.state === "pending") return { state: "loading", ...flags }
  if (checkout.state === "none") return { state: "ready", checkout: "none", ...flags, checkedAt: Date.now() }
  if (checkout.state === "failed") {
    return { state: "error", checkout: "failed", ...(checkout.message ? { message: checkout.message } : {}), ...flags }
  }
  const branch = checkout.checkout?.branch
  const local = frame.local
  const files = local?.files
  const visible = Array.isArray(files) ? files : undefined
  return {
    state: "ready",
    checkout: "ready",
    ...(branch !== undefined ? { checkoutBranch: branch } : {}),
    ...(branch === null ? { detached: true } : {}),
    ...flags,
    ...(local?.base !== undefined ? { base: local.base } : {}),
    ...(visible === undefined ? {} : {
      fileCount: visible.length,
      additions: visible.reduce((sum, file) => sum + (file.additions ?? 0), 0),
      deletions: visible.reduce((sum, file) => sum + (file.deletions ?? 0), 0),
      untracked: visible.filter(file => file.untracked === true).length,
    }),
    ...(local?.omitted !== undefined ? { omitted: local.omitted } : {}),
    checkedAt: Date.now(),
  }
}

function tokenOf(values: Readonly<Record<string, unknown>>): TokenUsageSummary | null {
  const raw = values["tokenUsage"] as Partial<Record<keyof TokenUsageView, unknown>> | undefined
  if (raw === undefined || raw === null) return null
  const uncached = numberField(raw.uncachedInputTokens)
  const output = numberField(raw.outputTokens)
  const cacheRead = numberField(raw.cacheReadTokens)
  const cacheWrite = numberField(raw.cacheWriteTokens)
  if (uncached === undefined || output === undefined || cacheRead === undefined || cacheWrite === undefined) return null
  return {
    uncachedInputTokens: uncached,
    outputTokens: output,
    cacheReadTokens: cacheRead,
    cacheWriteTokens: cacheWrite,
    inputTotal: uncached + cacheRead + cacheWrite,
    cacheObserved: cacheRead > 0 || cacheWrite > 0,
    cacheHitPercent: formatCacheHitPercent(cacheRead, uncached + cacheRead + cacheWrite),
  }
}

/** Positive-tie rounding to percentage units, matching the official stats formatter. */
function roundedPercentUnits(cacheReadTokens: number, denominator: number, decimalPlaces: 0 | 1): number {
  const unitsPerPercent = decimalPlaces === 0 ? 1 : 10
  const scale = unitsPerPercent * 100
  const doubledScale = scale * 2
  const denominatorQuotient = Math.floor(denominator / doubledScale)
  const denominatorRemainder = denominator % doubledScale
  let lower = 0
  let upper = scale
  while (lower < upper) {
    const candidate = Math.floor((lower + upper + 1) / 2)
    const factor = candidate * 2 - 1
    const threshold = factor * denominatorQuotient
      + Math.ceil(factor * denominatorRemainder / doubledScale)
    if (cacheReadTokens >= threshold) lower = candidate
    else upper = candidate - 1
  }
  return lower
}

/** Convert rounded percent units to text without dropping a visible tenth. */
function displayPercentUnits(units: number, decimalPlaces: 0 | 1): string {
  if (decimalPlaces === 0) return String(units)
  const whole = Math.floor(units / 10)
  const tenths = units % 10
  return tenths === 0 ? String(whole) : `${whole}.${tenths}`
}

/**
 * Official cache-hit share: prompt-side cached input divided by all prompt
 * tokens, never rounding a partial hit up to 100. Copied from DSH's stats
 * token formatter because client plugins cannot import another Client package.
 */
export function formatCacheHitPercent(
  cacheReadTokens: number,
  promptTokens: number,
  decimalPlaces: 0 | 1 = 0,
): string | null {
  if (promptTokens === 0) return null
  const missedInputTokens = promptTokens - cacheReadTokens
  if (missedInputTokens === 0) return "100"
  const roundedUnits = roundedPercentUnits(cacheReadTokens, promptTokens, decimalPlaces)
  const fullHitUnits = decimalPlaces === 0 ? 100 : 1_000
  if (roundedUnits < fullHitUnits) return displayPercentUnits(roundedUnits, decimalPlaces)
  let distinguishingPlaces = 1
  let scaledDoubleGap = missedInputTokens * 200
  const denominatorTens = Math.floor(promptTokens / 10)
  while (scaledDoubleGap <= denominatorTens) {
    scaledDoubleGap *= 10
    distinguishingPlaces += 1
  }
  const denominatorOnes = promptTokens % 10
  let roundedLoss = 5
  for (let loss = 1; loss < 5; loss += 1) {
    const factor = loss * 2 + 1
    const threshold = factor * denominatorTens + Math.floor(factor * denominatorOnes / 10)
    if (scaledDoubleGap <= threshold) {
      roundedLoss = loss
      break
    }
  }
  return `99.${"9".repeat(distinguishingPlaces - 1)}${10 - roundedLoss}`
}

function modelSelectionOf(value: unknown): ModelView["lastUsed"] {
  if (value === null || typeof value !== "object") return null
  const selection = value as { provider?: unknown; model?: unknown; reasoningEffort?: unknown }
  if (typeof selection.provider !== "string" || typeof selection.model !== "string") return null
  return {
    provider: selection.provider,
    model: selection.model,
    ...(typeof selection.reasoningEffort === "string" ? { reasoningEffort: selection.reasoningEffort } : {}),
  }
}

function modelOf(values: Readonly<Record<string, unknown>>): ModelView | null {
  const raw = values["modelSelection"] as { lastUsed?: unknown; next?: unknown } | undefined
  if (raw === undefined || raw === null) return null
  const lastUsed = modelSelectionOf(raw.lastUsed)
  const next = modelSelectionOf(raw.next)
  if (lastUsed === null && next === null) return null
  return { lastUsed, next }
}

function activitiesOf(
  sessionId: SessionId,
  values: Readonly<Record<string, unknown>>,
  jobsRows: Readonly<Record<string, readonly JobViewLike[]>>,
  allSessions: Readonly<Record<SessionId, SessionSummaryView>>,
  statuses: SessionStatusMap,
): readonly ActivitySummaryView[] {
  const result: ActivitySummaryView[] = []
  const jobs = jobsRows[sessionId] ?? []
  if (jobs.length > 0) {
    const running = jobs.filter(job => job.status === "running" || job.status === "stopping")
    const shown = (running.length > 0 ? running : jobs).slice(0, 4).map(job => ({
      key: job.id,
      title: job.label,
      ...(job.progress ? { detail: job.progress } : {}),
      status: job.status,
    }))
    result.push({ id: "background-jobs", total: jobs.length, active: running.length, items: shown })
  }
  const team = values["agentTeam"] as
    | { enabled?: unknown; tasks?: readonly { id?: unknown; subject?: unknown; status?: unknown; ownerName?: unknown }[] }
    | undefined
  if (team !== undefined && Array.isArray(team.tasks) && team.tasks.length > 0) {
    const tasks = team.tasks.filter(task => task.status !== "deleted")
    if (tasks.length > 0) {
      const active = tasks.filter(task => task.status === "in_progress").length
      result.push({
        id: "shared-tasks",
        total: tasks.length,
        active,
        items: tasks.slice(0, 4).map(task => ({
          key: typeof task.id === "string" ? task.id : "",
          title: typeof task.subject === "string" ? task.subject : "",
          status: typeof task.status === "string" ? task.status : undefined,
          ...(typeof task.ownerName === "string" ? { detail: task.ownerName } : {}),
        })),
      })
    }
  }
  const catalog = values["subagentCatalog"]
  if (Array.isArray(catalog) && catalog.length > 0) {
    const entries = catalog as readonly { id?: unknown; label?: unknown; mode?: unknown }[]
    let active = 0
    result.push({
      id: "subagents",
      total: entries.length,
      active: 0,
      items: entries.slice(0, 4).map(entry => {
        const childId = typeof entry.id === "string" ? entry.id : ""
        const summary = allSessions[childId]
        const external = entry.mode === "external"
        const running = !external && (statuses.get(childId)?.running === true || summary?.running === true)
        if (running) active++
        const timing = summary?.projectionValues?.["subagentTiming"] as
          | { readonly lastTurnCompleted?: unknown }
          | undefined
        const status = running ? "running"
          : external ? "external"
            : timing?.lastTurnCompleted === true ? "completed" : "inactive"
        const title = (typeof entry.label === "string" && entry.label !== "" ? entry.label : undefined)
          ?? (summary?.title !== undefined && summary.title !== "" ? summary.title
            : summary?.displayTitle !== undefined && summary.displayTitle !== "" ? summary.displayTitle
              : (childId !== "" ? childId.slice(0, 8) : ""))
        return { key: childId, title, status }
      }),
    })
    result[result.length - 1] = { ...result[result.length - 1]!, active }
  }
  return result
}

export function matchesFilter(session: HomeSession, filter: HomeFilter): boolean {
  switch (filter) {
    case "all": return true
    case "running": return session.status.kind === "running"
    case "waiting": return session.status.kind === "waiting"
    case "blocked": return session.hasBlockedTasks
    case "attention": return session.hasAttentionChangeRequest
  }
}

export function filterGroups(groups: readonly HomeGroup[], filter: HomeFilter): readonly HomeGroup[] {
  if (filter === "all") return groups
  return groups.flatMap(group => {
    const sessions = group.sessions.filter(session => matchesFilter(session, filter))
    if (sessions.length === 0) return []
    const worktrees = new Set(sessions.flatMap(session => session.worktree.worktree === null ? [] : [session.worktree.worktree.path]))
    const attention = new Set(sessions.flatMap(session =>
      session.worktree.changeRequests.filter(request => request.tone === "blocked").map(request => request.url)))
    return [{ ...group, sessions, worktreeCount: worktrees.size, attentionChangeRequests: attention.size }]
  })
}

function sortSessions(sessions: HomeSession[], pinned: readonly SessionId[]): HomeSession[] {
  const pinnedIndex = new Map(pinned.map((id, index) => [id, index]))
  return sessions.slice().sort((left, right) => {
    const leftPinned = pinnedIndex.get(left.id)
    const rightPinned = pinnedIndex.get(right.id)
    if (leftPinned !== undefined || rightPinned !== undefined) {
      if (leftPinned === undefined) return 1
      if (rightPinned === undefined) return -1
      return leftPinned - rightPinned
    }
    return right.updatedAt - left.updatedAt
  })
}

function titleOf(entry: SessionSummaryView): string {
  if (entry.displayTitle !== "") return entry.displayTitle
  if (entry.title !== undefined && entry.title !== "") return entry.title
  return entry.id
}

function timelineAvailability(
  snapshot: SessionProjectionSnapshot | undefined,
): "loading" | "ready" | "error" | "absent" {
  if (snapshot === undefined) return "loading"
  if (snapshot.state === "idle" || snapshot.state === "loading") return "loading"
  if (snapshot.state === "error" || snapshot.state === "migration-required") return "error"
  return snapshot.values["timeline"] === undefined ? "absent" : "ready"
}

function projectedDirectory(merged: Readonly<Record<string, unknown>>, entry: SessionSummaryView): string | undefined {
  const projected = merged["workingDirectory"]
  if (typeof projected === "string" && projected !== "") return projected
  return typeof entry.cwd === "string" && entry.cwd !== "" ? entry.cwd : undefined
}

function rowOf(
  id: SessionId,
  entry: SessionSummaryView,
  workspaceId: string,
  snapshot: SessionProjectionSnapshot | undefined,
  status: SessionStatusView | undefined,
  crStates: ChangeRequestMap,
  jobsRows: Readonly<Record<string, readonly JobViewLike[]>>,
  allSessions: Readonly<Record<SessionId, SessionSummaryView>>,
  statuses: SessionStatusMap,
  archived: boolean,
): HomeSession {
  const merged: Record<string, unknown> = {
    ...(entry.projectionValues ?? {}),
    ...(snapshot?.values ?? {}),
  }
  const timelineRaw = merged["timeline"]
  const timelineView = timelineRaw === undefined ? null : normalizeTimelineView(timelineRaw)
  const timeline = summarizeTimeline(timelineView ?? undefined)
  const worktree = forgeOf(merged, crStates)
  const workingDirectory = projectedDirectory(merged, entry)
  return {
    id,
    title: titleOf(entry),
    storedTitle: entry.title?.trim() ?? "",
    workspaceId,
    ...(entry.blank ? { blank: true } : {}),
    ...(archived ? { archived: true } : {}),
    ...(workingDirectory === undefined ? {} : { workingDirectory }),
    updatedAt: entry.updatedAt,
    pinned: false,
    running: status?.running === true || entry.running,
    status: statusOf(entry, status),
    timeline,
    timelineView,
    timelineState: timelineAvailability(snapshot),
    stats: statsOf(merged),
    token: tokenOf(merged),
    model: modelOf(merged),
    activities: activitiesOf(id, merged, jobsRows, allSessions, statuses),
    worktree,
    hasBlockedTasks: timeline !== null && timeline.blockedLeaves > 0,
    hasAttentionChangeRequest: worktree.changeRequests.some(request => request.tone === "blocked"),
    projectionState: snapshot?.state ?? "missing",
  }
}

function headerOf(
  sessions: readonly HomeSession[],
  groups: readonly HomeGroup[],
  sessionState: SessionListStateView,
): HomeHeader {
  const worktrees = new Set<string>()
  const changeRequests = new Map<string, ChangeRequestTone>()
  let timelineAvailable = false
  let forgeAvailable = false
  for (const session of sessions) {
    if (session.timeline !== null) timelineAvailable = true
    if (session.worktree.worktree !== null) {
      forgeAvailable = true
      worktrees.add(session.worktree.worktree.path)
    }
    for (const request of session.worktree.changeRequests) {
      forgeAvailable = true
      if (!changeRequests.has(request.url)) changeRequests.set(request.url, request.tone)
    }
  }
  let loading = 0
  let errors = 0
  for (const session of sessions) {
    if (session.projectionState === "loading" || session.projectionState === "idle" || session.projectionState === "missing") loading++
    if (session.projectionState === "error" || session.projectionState === "migration-required") errors++
  }
  // sessionState is kept in the signature so the header is visibly derived from
  // the same snapshot as its rows and compilers do not optimise that ownership away.
  void sessionState
  return {
    workspaceCount: groups.filter(group => group.workspace).length,
    sessionCount: sessions.length,
    runningCount: sessions.filter(session => session.status.kind === "running").length,
    waitingCount: sessions.filter(session => session.status.kind === "waiting").length,
    blockedCount: sessions.filter(session => session.hasBlockedTasks).length,
    worktreeCount: worktrees.size,
    attentionChangeRequestCount: [...changeRequests.values()].filter(tone => tone === "blocked").length,
    openChangeRequestCount: [...changeRequests.values()].filter(tone => tone === "open").length,
    draftChangeRequestCount: [...changeRequests.values()].filter(tone => tone === "draft").length,
    unknownChangeRequestCount: [...changeRequests.values()].filter(tone => tone === "unknown").length,
    worktreesChecked: 0,
    worktreesChanged: 0,
    worktreesMissing: 0,
    timelineAvailable,
    forgeAvailable,
    projectionsLoading: loading,
    projectionErrors: errors,
  }
}

/**
 * Build the Home view from currently exposed client state. `ids` is the
 * Host-list membership; retained fallback rows and subagent/side conversations
 * do not become workspace entries.
 */
export function buildHomeModel(input: BuildHomeModelInput): HomeModel {
  const { sessionState, workspaceSnapshot, statuses, crStates, jobsRows } = input
  const archivedFilter = input.archivedFilter ?? "default"
  const archived = new Set(workspaceSnapshot.archivedSessionIds)
  const visible = new Set<SessionId>()
  for (const id of sessionState.ids) {
    if (archivedFilter === "default" && archived.has(id)) continue
    if (archivedFilter === "only" && !archived.has(id)) continue
    const entry = sessionState.byId[id]
    if (entry === undefined || entry.origin === "subagent" || entry.origin === "side") continue
    visible.add(id)
  }
  const pinnedIds = workspaceSnapshot.pinnedSessionIds.filter(id => !archived.has(id))
  const claimed = new Set<SessionId>()
  const groups: HomeGroup[] = []
  for (const workspace of workspaceSnapshot.items) {
    const members: HomeSession[] = []
    for (const id of workspace.sessionIds) {
      if (!visible.has(id) || claimed.has(id)) continue
      claimed.add(id)
      const entry = sessionState.byId[id]
      if (entry === undefined) continue
      members.push(rowOf(
        id, entry, workspace.workspaceId, sessionState.projectionsBySession[id], statuses.get(id), crStates, jobsRows,
        sessionState.byId, statuses, archived.has(id),
      ))
    }
    if (archivedFilter === "only" && members.length === 0) continue
    const sorted = sortSessions(members, pinnedIds).map(session => ({
      ...session,
      pinned: pinnedIds.includes(session.id),
    }))
    groups.push({
      id: workspace.workspaceId,
      workspace: true,
      title: workspace.title,
      path: workspace.path,
      sessions: sorted,
      worktreeCount: new Set(sorted.flatMap(session => session.worktree.worktree === null ? [] : [session.worktree.worktree.path])).size,
      attentionChangeRequests: new Set(
        sorted.flatMap(session => session.worktree.changeRequests.filter(request => request.tone === "blocked").map(request => request.url)),
      ).size,
    })
  }
  const leftovers: HomeSession[] = []
  for (const id of sessionState.ids) {
    if (!visible.has(id) || claimed.has(id)) continue
    const entry = sessionState.byId[id]
    if (entry === undefined) continue
    leftovers.push(rowOf(
      id, entry, "__ungrouped__", sessionState.projectionsBySession[id], statuses.get(id), crStates, jobsRows,
      sessionState.byId, statuses, archived.has(id),
    ))
  }
  if (leftovers.length > 0) {
    const sorted = sortSessions(leftovers, pinnedIds).map(session => ({
      ...session,
      pinned: pinnedIds.includes(session.id),
    }))
    groups.push({
      id: "__ungrouped__",
      workspace: false,
      title: "Ungrouped",
      path: "",
      sessions: sorted,
      worktreeCount: new Set(sorted.flatMap(session => session.worktree.worktree === null ? [] : [session.worktree.worktree.path])).size,
      attentionChangeRequests: new Set(
        sorted.flatMap(session => session.worktree.changeRequests.filter(request => request.tone === "blocked").map(request => request.url)),
      ).size,
    })
  }
  const sessions = groups.flatMap(group => group.sessions)
  return {
    groups,
    header: headerOf(sessions, groups, sessionState),
    totalSessions: sessions.length,
  }
}

export function uniqueWorktrees(groups: readonly HomeGroup[]): readonly { readonly path: string; readonly branch: string; readonly count: number }[] {
  const values = new Map<string, { path: string; branch: string; count: number }>()
  for (const session of groups.flatMap(group => group.sessions)) {
    const worktree = session.worktree.worktree
    if (worktree === null) continue
    const existing = values.get(worktree.path)
    if (existing === undefined) values.set(worktree.path, { path: worktree.path, branch: worktree.branch, count: 1 })
    else existing.count++
  }
  return [...values.values()].sort((left, right) => left.path.localeCompare(right.path))
}

export interface HomeSearchCandidate {
  readonly session: HomeSession
  readonly workspaceName: string
  readonly workspacePath: string
}

export interface HomeSearchResult {
  readonly session: HomeSession
  readonly workspaceName: string
  readonly snippet?: string
}

function normalizeSearchText(value: string): string {
  return value.normalize("NFKC").toLocaleLowerCase().replace(/\p{Diacritic}/gu, "")
}

function searchTokens(query: string): readonly string[] {
  return normalizeSearchText(query).trim().split(/\s+/u).filter(token => token !== "")
}

function wordStartMatch(haystack: string, token: string): boolean {
  const words = haystack.split(/[^\p{L}\p{N}]+/u).filter(word => word !== "")
  return words.some(word => word.startsWith(token))
}

function searchMatchScore(token: string, title: string, workspace: string, path: string, id: string): number | undefined {
  if (title.startsWith(token)) return 0
  if (title.includes(token)) return 1
  if (wordStartMatch(title, token) || wordStartMatch(workspace, token)) return 2
  if (workspace.includes(token) || path.includes(token) || id.includes(token)) return 3
  return undefined
}

function candidateScore(
  candidate: HomeSearchCandidate,
  tokens: readonly string[],
): number | undefined {
  const title = normalizeSearchText(candidate.session.title)
  const workspace = normalizeSearchText(candidate.workspaceName)
  const path = normalizeSearchText(candidate.workspacePath)
  const id = normalizeSearchText(candidate.session.id)
  let highest: number | undefined
  for (const token of tokens) {
    const score = searchMatchScore(token, title, workspace, path, id)
    if (score === undefined) return undefined
    highest = highest === undefined ? score : Math.max(highest, score)
  }
  return highest
}

/** All non-blank sessions addressable by Home search, with their workspace labels. */
export function homeSearchEntries(groups: readonly HomeGroup[]): readonly HomeSearchCandidate[] {
  const entries: HomeSearchCandidate[] = []
  for (const group of groups) {
    const workspaceName = group.workspace ? group.title : ""
    for (const session of group.sessions) {
      if (session.blank === true || session.status.kind === "new") continue
      entries.push({ session, workspaceName, workspacePath: group.path })
    }
  }
  return entries
}

/**
 * Rank local metadata matches the way the sidebar search does: title/workspace
 * words before substring/path/id, newest first for ties, blank rows excluded.
 */
export function searchHomeCandidates(
  entries: readonly HomeSearchCandidate[],
  query: string,
): readonly HomeSearchCandidate[] {
  const tokens = searchTokens(query)
  if (tokens.length === 0) return []
  const scored: { readonly candidate: HomeSearchCandidate; readonly score: number; readonly index: number }[] = []
  let index = 0
  for (const candidate of entries) {
    index += 1
    if (candidate.session.blank === true || candidate.session.status.kind === "new") continue
    const score = candidateScore(candidate, tokens)
    if (score !== undefined) scored.push({ candidate, score, index })
  }
  return scored
    .sort((left, right) => (
      left.score - right.score
      || right.candidate.session.updatedAt - left.candidate.session.updatedAt
      || left.candidate.session.id.localeCompare(right.candidate.session.id)
      || left.index - right.index
    ))
    .map(entry => entry.candidate)
}

/**
 * Merge local metadata hits with the Host content-search page. Local rows lead
 * in rank order; content-only rows follow in backend order, duplicates gain the
 * snippet in place, and the visible list is bounded by the wire result limit.
 */
export function mergeHomeSearchResults(
  ranked: readonly HomeSearchCandidate[],
  entries: readonly HomeSearchCandidate[],
  content: { readonly items: readonly { readonly sessionId: string; readonly snippet: string }[]; readonly hasMore: boolean },
  limit: number,
): { readonly items: readonly HomeSearchResult[]; readonly hasMore: boolean } {
  const included = new Set<SessionId>()
  const snippets = new Map<SessionId, string>()
  for (const item of content.items) if (!snippets.has(item.sessionId)) snippets.set(item.sessionId, item.snippet)
  const results: HomeSearchResult[] = []
  const include = (candidate: HomeSearchCandidate): void => {
    if (included.has(candidate.session.id)) return
    included.add(candidate.session.id)
    const snippet = snippets.get(candidate.session.id)
    results.push({
      session: candidate.session,
      workspaceName: candidate.workspaceName,
      ...(snippet === undefined ? {} : { snippet }),
    })
  }
  for (const candidate of ranked) include(candidate)
  for (const item of content.items) {
    if (included.has(item.sessionId)) continue
    const candidate = entries.find(entry => entry.session.id === item.sessionId)
    if (candidate !== undefined) include(candidate)
  }
  return {
    items: results.slice(0, Math.max(0, limit)),
    hasMore: content.hasMore || results.length > limit,
  }
}

export function formatCompactNumber(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(value >= 10_000_000 ? 0 : 1)}M`
  if (value >= 1_000) return `${(value / 1_000).toFixed(value >= 100_000 ? 0 : 1)}K`
  return String(value)
}

export { NO_PARTS }
