/** Client-side contracts consumed by the Home panel. All are read-only views. */

export type SessionId = string
export type WorkspaceId = string

export type SessionPhase = "pending" | "ready"
export type HomeFilter = "all" | "running" | "waiting" | "blocked" | "attention"

export interface SessionStatusView {
  readonly running?: boolean
  readonly pendingInteraction?: { readonly kind: string } | undefined
  readonly completionUnread?: boolean
  readonly completionFailed?: boolean
}

export type SessionStatusMap = ReadonlyMap<SessionId, SessionStatusView>

export type ArchivedFilter = "default" | "show" | "only"

export interface ArchiveActivityItemView {
  readonly id: string
  readonly label?: string
}

export interface ArchiveActivityView {
  readonly kind: string
  readonly items?: readonly ArchiveActivityItemView[]
}

export type ArchiveSessionResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly kind: "active"; readonly activity: readonly ArchiveActivityView[] }
  | { readonly ok: false; readonly message: string }

export interface SessionSummaryView {
  readonly id: SessionId
  readonly title?: string
  readonly displayTitle: string
  readonly cwd?: string
  readonly updatedAt: number
  readonly running: boolean
  readonly blank: boolean
  readonly parentId?: SessionId
  readonly origin?: string
  readonly projectionValues?: Readonly<Record<string, unknown>>
}

/** One Host content-search hit; `snippet` is rendered text, not markup. */
export interface SessionSearchItemView {
  readonly sessionId: SessionId
  readonly snippet: string
}

/** Archived-Session scope sent to `session/searchStream` (DSH 0.4.0-rc.1). */
export type SessionSearchArchivedScope = "exclude" | "include" | "only"

export interface SessionSearchResultView {
  readonly items: readonly SessionSearchItemView[]
  readonly hasMore: boolean
  /** DSH 0.4.0-rc.1 `done` frame: whether the Host has a full-text index. */
  readonly available?: boolean
  /** DSH 0.4.0-rc.1 `done` frame: whether stored history was fully indexed. */
  readonly complete?: boolean
}

export interface SessionProjectionSnapshot {
  readonly values: Readonly<Record<string, unknown>>
  readonly state: "idle" | "loading" | "ready" | "migration-required" | "error"
  readonly error?: unknown
}

export interface SessionListStateView {
  readonly ids: readonly SessionId[]
  readonly byId: Readonly<Record<SessionId, SessionSummaryView>>
  readonly phase: SessionPhase
  readonly projectionsBySession: Readonly<Record<SessionId, SessionProjectionSnapshot>>
}

export interface WorkspaceView {
  readonly workspaceId: WorkspaceId
  readonly title: string
  readonly path: string
  readonly sessionIds: readonly SessionId[]
}

export interface WorkspaceSnapshotView {
  readonly items: readonly WorkspaceView[]
  readonly archivedSessionIds: readonly SessionId[]
  readonly pinnedSessionIds: readonly SessionId[]
  readonly phase: SessionPhase
}

export interface JobViewLike {
  readonly id: string
  readonly label: string
  readonly status: "running" | "stopping" | "completed" | "killed" | "failed"
  readonly progress?: string
  readonly startedAt?: number
  readonly finishedAt?: number
}

export interface JobsSnapshotLike {
  readonly rows: Readonly<Record<string, readonly JobViewLike[]>>
}

export interface ChangeRequestStateView {
  readonly url: string
  readonly number: number
  readonly title: string
  readonly state: "draft" | "open" | "merged" | "closed"
  readonly draft: boolean
  readonly checksRollup: "none" | "pending" | "success" | "failure"
  readonly reviewDecision?: string
  readonly mergeability?: string
}

export type ChangeRequestMap = ReadonlyMap<string, ChangeRequestStateView>
export type ChangeRequestTone = "blocked" | "open" | "draft" | "unknown" | "merged" | "closed"

export interface TimelineTaskRevision {
  readonly at: number
  readonly title?: string
  readonly status?: string
  readonly note?: string
  readonly description?: string
  readonly details?: string
  readonly progress?: number
  readonly previousProgress?: number | null
}

export interface TimelineTask {
  readonly id: string
  readonly parent: string | null
  readonly title: string
  readonly status: "pending" | "active" | "paused" | "blocked" | "done" | "retired"
  readonly done: readonly [number, number]
  readonly timeShare: number
  readonly remaining?: number | null
  readonly mode?: "serial" | "parallel"
  readonly note?: string
  readonly description?: string
  readonly details?: string
  readonly priority?: string | null
  readonly history?: readonly TimelineTaskRevision[]
  readonly updatedAt: number
}

export interface TimelineTree {
  readonly id: string
  readonly title: string
  readonly description?: string
  readonly createdAt?: number
  readonly tasks: readonly TimelineTask[]
  readonly lastTaskUpdate?: number
}

export interface TimelineReport {
  readonly id: string
  readonly level?: number
  readonly createdAt?: number
  readonly start?: number
  readonly end?: number
  readonly policy?: string
  readonly children?: readonly string[]
  readonly source?: string
  readonly toolCount?: number
  readonly covered?: number
  readonly workMs?: number
  readonly ranges?: readonly (readonly [number, number])[]
  readonly summary?: {
    readonly progress?: readonly string[]
    readonly uncertainties?: readonly string[]
    readonly userActions?: readonly string[]
  }
}

export interface TimelineAnnotationTarget {
  readonly kind: "tree" | "task" | "report"
  readonly tree?: string
  readonly task?: string
  readonly report?: string
}

export interface TimelineAnnotation {
  readonly id: string
  readonly target: TimelineAnnotationTarget
  readonly text: string
  readonly createdAt: number
  readonly reply?: { readonly text: string; readonly createdAt: number } | null
  readonly control?: {
    readonly action?: string
    readonly delivery?: string
    readonly outcome?: { readonly status?: string } | null
  }
}

export interface TimelineViewLike {
  readonly trees: readonly TimelineTree[]
  readonly activeTreeId: string | null
  readonly annotations?: readonly TimelineAnnotation[]
  readonly reports?: readonly TimelineReport[]
  readonly error?: string | null
}

export interface SessionStatsView {
  readonly turns: number
  readonly steps: number
}

export interface TokenUsageView {
  readonly uncachedInputTokens: number
  readonly outputTokens: number
  readonly cacheReadTokens: number
  readonly cacheWriteTokens: number
}

export interface ModelSelectionView {
  readonly provider: string
  readonly model: string
  readonly reasoningEffort?: string
}

export interface ModelView {
  readonly lastUsed: ModelSelectionView | null
  readonly next: ModelSelectionView | null
}

export interface WorktreeView {
  readonly path: string
  readonly branch: string
  readonly from: string | null
  readonly baseCommit: string
  readonly repositoryRoot: string
}

export interface ChangeRequestBindingView {
  readonly url: string
  readonly dismissed?: boolean
}

export interface ForgeWorktreeModel {
  readonly worktree: WorktreeView | null
  readonly changeRequests: readonly ChangeRequestView[]
}

export interface ChangeRequestView {
  readonly url: string
  readonly state?: ChangeRequestStateView
  readonly tone: ChangeRequestTone
}

export interface ActivityItemView {
  readonly key: string
  readonly title: string
  readonly detail?: string
  readonly status?: string
}

export interface ActivitySummaryView {
  readonly id: "background-jobs" | "shared-tasks" | "subagents"
  readonly total: number
  readonly active: number
  readonly items: readonly ActivityItemView[]
}

/** One on-demand Forge inspection of the expanded Session's checkout. */
export interface WorktreeCheckView {
  readonly state: "loading" | "ready" | "error"
  readonly message?: string
  /** Forge's checkout inspection: non-Git, unreadable, pending, or a ready checkout. */
  readonly checkout?: "pending" | "none" | "failed" | "ready"
  readonly checkoutBranch?: string | null
  readonly detached?: boolean
  readonly missing?: boolean
  readonly restoring?: boolean
  readonly creatingPhase?: string
  readonly failure?: string
  readonly fileCount?: number
  readonly additions?: number
  readonly deletions?: number
  readonly base?: string | null
  readonly checkedAt?: number
}
