import { Fragment, useEffect, useMemo, useRef, useState, useSyncExternalStore, useId } from "react"
import type {
  CSSProperties, KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent, ReactNode, RefObject,
} from "react"
import {
  RightRail, RightRailLayout, RightRailToggle, useGhostScrollbar, useRightRail,
  type RightRailLabels, type RightRailTab,
} from "@matter/ui-right-rail"
import { translate, dictionaryFor, type MessageDictionary, type MessageKey } from "./locales.ts"
import { TimelinePanel, TIMELINE_TAB_ID } from "./TimelinePanel.tsx"
import { normalizeTimelineView } from "./timeline.ts"
import {
  buildHomeModel, filterGroups, formatCompactNumber, homeSearchEntries, mergeHomeSearchResults, searchHomeCandidates,
  type HomeGroup, type HomeHeader, type HomeSearchResult, type HomeSession, type TimelineSummary,
} from "./model.ts"
import type { HomeRuntime } from "./runtime.ts"
import type {
  ActivitySummaryView, ArchiveActivityView, ArchivedFilter, ChangeRequestStateView, ChangeRequestView, HomeFilter,
  SessionListStateView, SessionSearchArchivedScope, SessionSearchItemView, SessionStatusMap, WorkspaceSnapshotView,
  WorktreeCheckView,
} from "./types.ts"
import css from "./HomePage.module.css"

const SHORTCUT_ID = "workspace-hub.toggle"
const OVERVIEW_TAB_ID = "overview"
const FILTERS: readonly HomeFilter[] = ["all", "running", "waiting", "blocked", "attention"]
const ARCHIVED_STORAGE_KEY = "matter.home.archived.v1"
const FOCUS_WORKSPACE_STORAGE_KEY = "matter.workspaceHub.focusWorkspace"
const NO_SESSION_ACCESS = (): boolean => false

/** Read and consume the workspace id requested by another panel (for example Matter projects). */
function readFocusWorkspace(): string {
  try {
    const value = globalThis.localStorage?.getItem(FOCUS_WORKSPACE_STORAGE_KEY)
    if (typeof value === "string" && value !== "") {
      globalThis.localStorage?.removeItem(FOCUS_WORKSPACE_STORAGE_KEY)
      return value
    }
  } catch {
    // Storage is optional; fall back to the all-workspaces scope.
  }
  return "all"
}

type SelectorHook<T> = <R>(selector: (state: T) => R) => R

type SessionMenuTarget = {
  readonly kind: "session"
  readonly value: { readonly sessionId: string; readonly displayTitle: string }
}
type WorkspaceMenuTarget = {
  readonly kind: "workspace"
  readonly value: { readonly workspaceId: string; readonly path: string; readonly displayTitle: string }
}
type MenuTarget = SessionMenuTarget | WorkspaceMenuTarget

interface MenuTriggerHandlers {
  readonly onContextMenu?: (event: unknown) => void
  readonly onKeyDown?: (event: unknown) => void
  readonly tabIndex?: number
}

interface ContextMenuBindingsLike {
  readonly getTriggerProps: (
    target: MenuTarget | undefined,
    handlers?: MenuTriggerHandlers,
    opener?: string,
  ) => MenuTriggerHandlers
}

type RenderFactorySlotLike = (
  name: string,
  props?: Readonly<Record<string, unknown>>,
  options?: { readonly fallback?: ReactNode },
) => ReactNode

interface RemoteSearchState {
  readonly query: string
  readonly archived?: SessionSearchArchivedScope
  readonly status: "idle" | "loading" | "ready" | "error"
  readonly items: readonly SessionSearchItemView[]
  readonly hasMore: boolean
  /** DSH 0.4.0-rc.1 `done` frame: Host full-text index availability. */
  readonly available?: boolean
}

const ARCHIVED_SEARCH: Readonly<Record<ArchivedFilter, SessionSearchArchivedScope>> = {
  default: "exclude",
  show: "include",
  only: "only",
}

export interface HomePageProps {
  readonly useSessions: SelectorHook<SessionListStateView>
  readonly useWorkspaces: SelectorHook<WorkspaceSnapshotView>
  readonly useSessionStatus: SelectorHook<SessionStatusMap>
  readonly runtime: HomeRuntime
  /** DSH slot owner prop. Present in the assembled page; tests can leave it out. */
  readonly renderSlot?: (name: string, owner?: Readonly<Record<string, unknown>>) => ReactNode
  /** DSH standard props used by the native context menu and shared factories. */
  readonly useContextMenu?: () => ContextMenuBindingsLike
  readonly renderFactorySlot?: RenderFactorySlotLike
  readonly useSessionAccess?: (sessionId: string, action: string) => boolean
}

function tr(dict: MessageDictionary, key: MessageKey, values?: Readonly<Record<string, string | number>>): string {
  return translate(dict, key, values)
}

function relativeParts(value: number, now: number): { readonly key: MessageKey; readonly values?: { readonly n: number } } {
  const diff = Math.max(0, now - value)
  const minute = 60_000
  const hour = 3_600_000
  const day = 86_400_000
  if (diff < minute) return { key: "time.justNow" }
  if (diff < hour) return { key: "time.minutes", values: { n: Math.floor(diff / minute) } }
  if (diff < day) return { key: "time.hours", values: { n: Math.floor(diff / hour) } }
  if (diff < 30 * day) return { key: "time.days", values: { n: Math.floor(diff / day) } }
  if (diff < 365 * day) return { key: "time.months", values: { n: Math.floor(diff / (30 * day)) } }
  return { key: "time.years", values: { n: Math.floor(diff / (365 * day)) } }
}

/** Sidebar-style compact relative time, matching DSH's session rows. */
function formatRelativeTime(value: number, now: number, dict: MessageDictionary): string {
  const parts = relativeParts(value, now)
  return tr(dict, parts.key, parts.values)
}

/** Hover-card relative time with the trailing "前"/"ago" template. */
function formatHoverTime(value: number, now: number, dict: MessageDictionary): string {
  const parts = relativeParts(value, now)
  if (parts.key === "time.justNow") return tr(dict, parts.key)
  return tr(dict, "time.ago", { t: tr(dict, parts.key, parts.values) })
}

function formatDateTime(value: number, locale: string): string {
  try {
    return new Intl.DateTimeFormat(locale.toLowerCase().startsWith("zh") ? "zh-CN" : "en", {
      month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
    }).format(value)
  } catch {
    return new Date(value).toLocaleString()
  }
}

function percentOf(progress: number): number {
  return Math.max(0, Math.min(100, Math.round(progress * 100)))
}

function stateKey(session: HomeSession): MessageKey {
  if (session.status.kind === "waiting") {
    switch (session.status.waitingKind) {
      case "approval": return "state.waitingApproval"
      case "plan": return "state.waitingPlan"
      case "question": return "state.waitingQuestion"
      default: return "state.waitingOther"
    }
  }
  switch (session.status.kind) {
    case "running": return "state.running"
    case "failed": return "state.failed"
    case "completed-unread": return "state.completedUnread"
    case "new": return "state.new"
    default: return "state.idle"
  }
}

function activityLabelKey(activity: ActivitySummaryView): MessageKey {
  switch (activity.id) {
    case "background-jobs": return "detail.jobs"
    case "shared-tasks": return "detail.tasks"
    case "subagents": return "detail.subagents"
  }
}

function collectionLabel(activity: ActivitySummaryView, dict: MessageDictionary): string {
  const name = tr(dict, activityLabelKey(activity))
  if (activity.total === 0) return `${name} 0`
  if (activity.id === "shared-tasks" || activity.id === "background-jobs") {
    return `${name} ${String(activity.active)}/${String(activity.total)}`
  }
  return `${name} ${String(activity.total)}`
}

function iconChevron(expanded: boolean): ReactNode {
  return (
    <svg className={css.chevron} width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
      <path d={expanded ? "M4 6l4 4 4-4" : "M6 4l4 4-4 4"} fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

/**
 * Use a glyph from DSH's own theme icon sprite, exactly as the official
 * product-icon components do. The theme remains free to replace the symbol.
 */
function OfficialIcon(props: { readonly name: string; readonly size?: number; readonly className?: string }) {
  const id = `dsw-icon-${props.name}-regular`
  return (
    <svg
      width={props.size ?? 16}
      height={props.size ?? 16}
      className={props.className}
      data-icon={id}
      aria-hidden="true"
    >
      <use href={`#${id}`} />
    </svg>
  )
}

type DotState = "done" | "warning" | "ongoing" | "error" | "idle"

/**
 * DSH's StateDot geometry and semantic palette, copied under this package's
 * class prefix because client plugins cannot import another Client package.
 */
function StatusDot(props: { readonly state: DotState }) {
  if (props.state === "ongoing") {
    const edge = 14
    const style = {
      width: edge,
      height: edge,
      "--dsh-state-dot-stroke": `${edge / 12}px`,
      "--dsh-state-dot-inset": `${edge / 16}px`,
    } as CSSProperties
    return (
      <span className={css.stateSpinner} data-state="ongoing" style={style} aria-hidden="true">
        <span className={css.spinnerTrack} />
        <span className={css.spinnerRotor}>
          <span className={css.spinnerClip} data-side="left"><span className={css.spinnerArc} /></span>
          <span className={css.spinnerClip} data-side="right"><span className={css.spinnerArc} /></span>
        </span>
      </span>
    )
  }
  const edge = 10
  return <span className={css.stateDot} data-state={props.state} style={{ width: edge, height: edge }} aria-hidden="true" />
}

function ProgressBar(props: {
  readonly parts: TimelineSummary["parts"]
  readonly progress: number
  readonly label: string
}) {
  const parts = (["done", "active", "pending", "blocked"] as const).map(part => ({
    part,
    width: Math.max(0, Math.min(1, props.parts[part].fraction)) * 100,
  }))
  return (
    <div
      className={css.progressBar}
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percentOf(props.progress)}
      aria-label={props.label}
    >
      {parts.map(({ part, width }) =>
        width <= 0 ? null : <span key={part} data-part={part} style={{ width: `${String(width)}%` }} />)}
    </div>
  )
}

function toneOfChangeRequest(request: ChangeRequestView): MessageKey {
  switch (request.tone) {
    case "blocked": return "tone.blocked"
    case "open": return "tone.open"
    case "draft": return "tone.draft"
    case "unknown": return "tone.unknown"
    case "merged": return "tone.merged"
    case "closed": return "tone.closed"
  }
}

function checksKey(checks: ChangeRequestStateView["checksRollup"]): MessageKey | null {
  switch (checks) {
    case "pending": return "checks.pending"
    case "success": return "checks.success"
    case "failure": return "checks.failure"
    default: return null
  }
}

function abbreviateHomePath(path: string, home: string | undefined): string {
  if (home === undefined || home === "") return path
  const normalizedHome = home.replace(/\/+$/u, "")
  if (path === normalizedHome) return "~"
  return path.startsWith(`${normalizedHome}/`) ? `~${path.slice(normalizedHome.length)}` : path
}

function archiveActivityLine(activity: ArchiveActivityView, dict: MessageDictionary): string {
  const kind = activity.kind
  const key = `archive.kind.${kind}` as MessageKey
  const title = key in dict ? tr(dict, key) : kind
  const items = activity.items ?? []
  if (items.length === 0) return title
  const names = items.map(item => item.label ?? item.id).join(tr(dict, "archive.listSeparator"))
  return `${title}: ${names}`
}

function readArchivedFilter(): ArchivedFilter {
  if (typeof window === "undefined") return "default"
  try {
    const value = window.localStorage.getItem(ARCHIVED_STORAGE_KEY)
    return value === "show" || value === "only" ? value : "default"
  } catch {
    return "default"
  }
}

/**
 * Minimal change-request lifecycle glyph matching Forge's session-row mark;
 * copied from the official SVG geometry and colored only with DSH tokens.
 */
function ChangeRequestGlyph(props: { readonly tone: ChangeRequestView["tone"]; readonly checks?: ChangeRequestStateView["checksRollup"] }) {
  const branchEnds = (
    <>
      <circle cx="4" cy="3.5" r="1.6" />
      <circle cx="4" cy="12.5" r="1.6" />
      <circle cx="12" cy="12.5" r="1.6" />
    </>
  )
  const towardBase = (
    <>
      <path d="M12 10.9V5.5C12 4.4 11.1 3.5 10 3.5H8.2" />
      <path d="M9.6 1.9L8 3.5L9.6 5.1" />
    </>
  )
  const open = <>{branchEnds}<path d="M4 5.1V10.9" />{towardBase}</>
  const shape = props.tone === "blocked"
    ? <><path d="M2.6 2.1L5.4 4.9M5.4 2.1L2.6 4.9" /><circle cx="4" cy="12.5" r="1.6" /><circle cx="12" cy="12.5" r="1.6" /><path d="M4 5.6V10.9" />{towardBase}</>
    : props.tone === "draft"
      ? <>{branchEnds}<path d="M4 5.1V10.9M12 10.4V9.6M12 7.9V7.1M12 5.4V4.6" /></>
      : props.tone === "merged"
        ? <><circle cx="4.5" cy="3.5" r="1.6" /><circle cx="4.5" cy="12.5" r="1.6" /><circle cx="11.5" cy="8" r="1.6" /><path d="M4.5 5.1V10.9M4.5 5.1C4.5 7 6.5 8 9.9 8" /></>
        : props.tone === "closed"
          ? <>{branchEnds}<path d="M4 5.1V10.9M12 10.9V7.1M10.4 1.9L13.6 5.1M13.6 1.9L10.4 5.1" /></>
          : open
  const head: readonly [number, number] = props.tone === "merged" ? [11.5, 8] : [12, 12.5]
  const checks = props.checks === "pending" || props.checks === "success" || props.checks === "failure" ? props.checks : undefined
  return (
    <svg
      className={css.crGlyph}
      width={14}
      height={14}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.3}
      strokeLinecap="round"
      strokeLinejoin="round"
      data-tone={props.tone}
      aria-hidden="true"
    >
      {shape}
      {checks !== undefined && <circle cx={head[0]} cy={head[1]} r="2.3" stroke="none" className={css.checksMark} data-checks={checks} />}
    </svg>
  )
}

function jobStatusKey(status: string): MessageKey | null {
  switch (status) {
    case "running": return "job.running"
    case "stopping": return "job.stopping"
    case "completed": return "job.completed"
    case "killed": return "job.killed"
    case "failed": return "job.failed"
    default: return null
  }
}

function taskStatusKey(status: string | undefined): MessageKey | null {
  switch (status) {
    case "pending": return "task.pending"
    case "in_progress": return "task.in_progress"
    case "completed": return "task.completed"
    case "blocked": return "task.blocked"
    case "paused": return "task.paused"
    case "done": return "task.done"
    case "active": return "task.active"
    case "retired": return "task.retired"
    default: return null
  }
}

function subagentStatusKey(status: string | undefined): MessageKey | null {
  switch (status) {
    case "running": return "subagent.running"
    case "completed": return "subagent.completed"
    case "inactive": return "subagent.inactive"
    case "external": return "subagent.external"
    default: return null
  }
}

function Header(props: {
  readonly header: HomeHeader
  readonly onRefresh: () => void
  readonly shortcutLabel: string
  readonly dict: MessageDictionary
  readonly refreshing: boolean
  readonly refreshError: boolean
  readonly scopeText?: string
  readonly railToggle?: ReactNode
}) {
  const { header, dict } = props
  return (
    <header className={css.header}>
      <div className={css.titleRow}>
        <div className={css.titleBlock}>
          <h2 className={css.columnTitle}>{tr(dict, "summary.sessionsHeading")}</h2>
          {props.scopeText !== undefined && (
            <p className={css.scopeText}>
              <span>{props.scopeText}</span>
              {header.forgeAvailable && (
                <span className={css.scopeMeta}>
                  <span>{tr(dict, "summary.worktrees", { count: header.worktreeCount })}</span>
                  <span>{tr(dict, "summary.worktreesChecked", { checked: header.worktreesChecked, total: header.worktreeCount })}</span>
                  {header.worktreesChanged > 0 && (
                    <span>{tr(dict, "summary.worktreesChanged", { count: header.worktreesChanged })}</span>
                  )}
                  {header.worktreesMissing > 0 && (
                    <span className={css.noticeError}>{tr(dict, "summary.worktreesMissing", { count: header.worktreesMissing })}</span>
                  )}
                  {header.openChangeRequestCount > 0 && <span>{`${tr(dict, "summary.open")} ${String(header.openChangeRequestCount)}`}</span>}
                  {header.draftChangeRequestCount > 0 && <span>{`${tr(dict, "summary.draft")} ${String(header.draftChangeRequestCount)}`}</span>}
                  {header.unknownChangeRequestCount > 0 && <span>{`${tr(dict, "summary.unknown")} ${String(header.unknownChangeRequestCount)}`}</span>}
                </span>
              )}
            </p>
          )}
        </div>
        <div className={css.headerActions}>
          <span className={css.shortcut}><kbd>{props.shortcutLabel}</kbd></span>
          <button
            type="button"
            className={css.refreshButton}
            onClick={props.onRefresh}
            disabled={props.refreshing}
            aria-busy={props.refreshing}
          >
            {tr(dict, props.refreshing ? "page.refreshing" : "page.refresh")}
          </button>
          {props.railToggle}
        </div>
      </div>
      {(header.projectionsLoading > 0 || header.projectionErrors > 0 || props.refreshError) && (
        <div className={css.dataNotice}>
          {header.projectionsLoading > 0 && <span role="status">{tr(dict, "summary.loading", { count: header.projectionsLoading })}</span>}
          {header.projectionErrors > 0 && (
            <span role="status" className={css.noticeError}>
              {tr(dict, "summary.errors", { count: header.projectionErrors })}
              <button type="button" className={css.linkButton} onClick={props.onRefresh} disabled={props.refreshing}>{tr(dict, "page.retry")}</button>
            </span>
          )}
          {props.refreshError && (
            <span role="alert" className={css.noticeError}>
              {tr(dict, "page.refreshFailed")}
              <button type="button" className={css.linkButton} onClick={props.onRefresh} disabled={props.refreshing}>{tr(dict, "page.retry")}</button>
            </span>
          )}
        </div>
      )}
    </header>
  )
}

function ActivityList(props: { readonly activities: readonly ActivitySummaryView[]; readonly dict: MessageDictionary }) {
  return (
    <div className={css.activityList}>
      {props.activities.map(activity => (
        <section key={activity.id} className={css.activityBlock} aria-label={tr(props.dict, activityLabelKey(activity))}>
          <div className={css.activityHead}>
            <strong>{tr(props.dict, activityLabelKey(activity))}</strong>
            <span>{activity.active > 0
              ? tr(props.dict, "detail.activityCount", { active: activity.active, total: activity.total })
              : tr(props.dict, "detail.activityCountStatic", { total: activity.total })}</span>
          </div>
          {activity.items.length > 0 && (
            <ul className={css.activityItems}>
              {activity.items.map(item => (
                <li key={`${activity.id}:${item.key}`} className={css.activityItem}>
                  <span className={css.activityItemTitle}>{item.title}</span>
                  {item.status && (
                    <span className={css.activityItemMeta}>
                      {tr(props.dict, (
                        activity.id === "background-jobs" ? jobStatusKey(item.status) ?? "tone.unknown"
                          : activity.id === "shared-tasks" ? taskStatusKey(item.status) ?? "tone.unknown"
                            : subagentStatusKey(item.status) ?? "tone.open"
                      ))}
                    </span>
                  )}
                  {item.detail && <span className={css.activityItemMeta}>{item.detail}</span>}
                </li>
              ))}
            </ul>
          )}
          {activity.total > activity.items.length && (
            <span className={css.activityMore}>
              {tr(props.dict, "detail.activityMore", { count: activity.total - activity.items.length })}
            </span>
          )}
        </section>
      ))}
    </div>
  )
}

function SessionDetails(props: {
  readonly session: HomeSession
  readonly dict: MessageDictionary
  readonly locale: string
  readonly now: number
  readonly runtime: HomeRuntime
  readonly worktreeCheck?: WorktreeCheckView
}) {
  const { session, dict, locale, now } = props
  const timeline = session.timeline
  const hasPlan = timeline !== null || session.timelineState === "loading" || session.timelineState === "error"
  const hasUsage = session.stats !== null || session.token !== null || session.model !== null
    || session.projectionState === "loading" || session.projectionState === "idle" || session.projectionState === "missing"
    || session.projectionState === "error" || session.projectionState === "migration-required"
  return (
    <div className={css.details}>
      <h2 className={css.detailsTitle}>{session.title}</h2>
      {hasPlan && (
        <section className={css.detailSection}>
          <h3 className={css.detailHeading}>{tr(dict, "detail.plan")}</h3>
          {timeline !== null ? (
            <>
              <div className={css.detailProgressLine}>
                <strong>{timeline.treeTitle}</strong>
                {timeline.treeCount > 1 && <span>{tr(dict, "detail.trees", { count: timeline.treeCount })}</span>}
                <span>{percentOf(timeline.progress)}%</span>
              </div>
              <ProgressBar
                parts={timeline.parts}
                progress={timeline.progress}
                label={tr(dict, "row.progress", { percent: percentOf(timeline.progress) })}
              />
              {timeline.blockedTask !== undefined ? (
                <p className={css.detailImportant}>{tr(dict, "detail.blockedTask")}{timeline.blockedTask.title}{timeline.blockedTask.note ? ` — ${timeline.blockedTask.note}` : ""}</p>
              ) : timeline.activeTask !== undefined ? (
                <p className={css.detailLine}>{tr(dict, "detail.currentTask")}{timeline.activeTask.title}{timeline.activeTask.note ? ` — ${timeline.activeTask.note}` : ""}</p>
              ) : null}
              {timeline.lastUpdatedAt !== undefined && (
                <p className={css.detailMeta}>{tr(dict, "detail.lastUpdate", { time: formatDateTime(timeline.lastUpdatedAt, locale) })}</p>
              )}
              {timeline.recentReport !== undefined && (
                <div className={css.report}>
                  <span className={css.detailLabel}>{tr(dict, "detail.latestReport")}</span>
                  {timeline.recentReport.at !== undefined && <span className={css.detailMeta}>{formatDateTime(timeline.recentReport.at, locale)}</span>}
                  {timeline.recentReport.progress && <p>{tr(dict, "detail.reportProgress", { text: timeline.recentReport.progress })}</p>}
                </div>
              )}
            </>
          ) : session.timelineState === "loading" ? (
            <p className={css.detailMeta}>{tr(dict, "detail.loading")}</p>
          ) : session.timelineState === "error" ? (
            <p className={css.detailMeta}>{tr(dict, "detail.unavailable")}</p>
          ) : (
            <p className={css.detailMeta}>{tr(dict, "detail.noTree")}</p>
          )}
        </section>
      )}
      {hasUsage && (
        <section className={css.detailSection}>
          <h3 className={css.detailHeading}>{tr(dict, "detail.stats")}</h3>
          {session.stats !== null ? (
            <div className={css.metricRow}>
              <span>{tr(dict, "detail.turns", { count: session.stats.turns })}</span>
              <span>{tr(dict, "detail.steps", { count: session.stats.steps })}</span>
            </div>
          ) : session.projectionState === "error" || session.projectionState === "migration-required" ? (
            <p className={css.detailMeta}>{tr(dict, "detail.unavailable")}</p>
          ) : session.projectionState === "loading" || session.projectionState === "idle" || session.projectionState === "missing" ? (
            <p className={css.detailMeta}>{tr(dict, "detail.loading")}</p>
          ) : (
            <p className={css.detailMeta}>{tr(dict, "detail.noStats")}</p>
          )}
          {session.stats !== null && <p className={css.detailMeta}>{tr(dict, "detail.stepsNote")}</p>}
          {session.token !== null && (
            <div className={css.metricRow}>
              <span>{tr(dict, "detail.input", { value: formatCompactNumber(session.token.inputTotal) })}</span>
              <span>{tr(dict, "detail.output", { value: formatCompactNumber(session.token.outputTokens) })}</span>
              <span>{tr(dict, "detail.uncached", { value: formatCompactNumber(session.token.uncachedInputTokens) })}</span>
              {session.token.cacheObserved && <span>{tr(dict, "detail.cacheRead", { value: formatCompactNumber(session.token.cacheReadTokens) })}</span>}
              {session.token.cacheObserved && <span>{tr(dict, "detail.cacheWrite", { value: formatCompactNumber(session.token.cacheWriteTokens) })}</span>}
            </div>
          )}
          {session.token !== null && !session.token.cacheObserved && <p className={css.detailMeta}>{tr(dict, "detail.cacheUnobserved")}</p>}
          {session.model !== null && (
            <div className={css.modelDetails}>
              {session.model.lastUsed !== null ? (
                <p className={css.detailLine}>
                  {tr(dict, "detail.modelLast")}<strong>{session.model.lastUsed.model}</strong>
                  <span className={css.detailMeta}> · {tr(dict, "detail.provider", { name: session.model.lastUsed.provider })}</span>
                </p>
              ) : (
                <p className={css.detailMeta}>{tr(dict, "detail.modelNone")}</p>
              )}
              {session.model.next !== null && session.model.lastUsed !== null
                && (session.model.next.provider !== session.model.lastUsed.provider || session.model.next.model !== session.model.lastUsed.model) && (
                  <p className={css.detailLine}>{tr(dict, "detail.modelNext")}{session.model.next.model} · {tr(dict, "detail.provider", { name: session.model.next.provider })}</p>
                )}
            </div>
          )}
        </section>
      )}
      {session.activities.length > 0 && (
        <section className={css.detailSection}>
          <h3 className={css.detailHeading}>{tr(dict, "detail.activity")}</h3>
          <ActivityList activities={session.activities} dict={dict} />
        </section>
      )}
      {(session.worktree.worktree !== null || session.worktree.changeRequests.length > 0) && (
        <section className={css.detailSection}>
          <h3 className={css.detailHeading}>{tr(dict, "detail.worktree")}</h3>
          {session.worktree.worktree !== null ? (
            <div className={css.metricRow}>
              <span>{tr(dict, "detail.worktreeBranch", { branch: session.worktree.worktree.branch })}</span>
              <span>{tr(dict, "detail.worktreeBase", { base: session.worktree.worktree.from ?? session.worktree.worktree.baseCommit.slice(0, 7) })}</span>
              <span className={css.pathText} title={session.worktree.worktree.path}>{tr(dict, "detail.worktreePath", { path: session.worktree.worktree.path })}</span>
            </div>
          ) : (
            <p className={css.detailMeta}>{tr(dict, "detail.worktreeNone")}</p>
          )}
          {props.worktreeCheck !== undefined && (
            <WorktreeCheckDetail check={props.worktreeCheck} dict={dict} />
          )}
          {session.worktree.changeRequests.length > 0 && (
            <ul className={css.changeRequests}>
              {session.worktree.changeRequests.map(request => (
                <li key={request.url}>
                  <span className={css.toneTag} data-tone={request.tone}>{tr(dict, toneOfChangeRequest(request))}</span>
                  {request.state !== undefined
                    ? <span>{tr(dict, "detail.changeRequest", { number: `#${String(request.state.number)}`, title: request.state.title })}</span>
                    : <span>{tr(dict, "detail.changeRequestPending")}</span>}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
      {!hasPlan && !hasUsage && session.activities.length === 0 && session.worktree.worktree === null
        && session.worktree.changeRequests.length === 0 && session.projectionState === "ready" && (
          <p className={css.detailMeta}>{tr(dict, "detail.noStats")}</p>
        )}
    </div>
  )
}

function WorktreeCheckDetail(props: { readonly check: WorktreeCheckView; readonly dict: MessageDictionary }) {
  const { check, dict } = props
  if (check.state === "loading") {
    return <p className={css.detailMeta}>{tr(dict, "detail.worktreeChecking")}</p>
  }
  if (check.state === "error") {
    return (
      <p className={css.detailImportant}>
        {check.checkout === "failed"
          ? (check.message ? tr(dict, "detail.worktreeCheckFailed", { message: check.message }) : tr(dict, "detail.worktreeGitUnavailable"))
          : (check.message ? tr(dict, "detail.worktreeCheckFailed", { message: check.message }) : tr(dict, "detail.worktreeCheckUnavailable"))}
      </p>
    )
  }
  if (check.missing === true) return <p className={css.detailImportant}>{tr(dict, "detail.worktreeMissing")}</p>
  if (check.restoring === true) return <p className={css.detailImportant}>{tr(dict, "detail.worktreeRestoring")}</p>
  if (check.creatingPhase !== undefined) return <p className={css.detailMeta}>{tr(dict, "detail.worktreeCreating", { phase: check.creatingPhase })}</p>
  if (check.failure !== undefined) return <p className={css.detailImportant}>{tr(dict, "detail.worktreeCreateFailed", { message: check.failure })}</p>
  if (check.checkout === "none") return <p className={css.detailMeta}>{tr(dict, "detail.worktreeNotGit")}</p>
  if (check.checkout === "failed") return <p className={css.detailImportant}>{check.message ? tr(dict, "detail.worktreeCheckFailed", { message: check.message }) : tr(dict, "detail.worktreeGitUnavailable")}</p>
  if (check.checkout !== "ready") return null
  if (check.fileCount === undefined) return <p className={css.detailMeta}>{tr(dict, "detail.worktreeNoLocal")}</p>
  return (
    <>
      <p className={css.detailLine}>
        {check.fileCount === 0
          ? tr(dict, "detail.worktreeNoChanges")
          : tr(dict, "detail.worktreeChanges", { count: check.fileCount, add: check.additions ?? 0, del: check.deletions ?? 0 })}
      </p>
    </>
  )
}

function dotStateOf(session: HomeSession): DotState {
  switch (session.status.kind) {
    case "running": return "ongoing"
    case "waiting": return "warning"
    case "failed": return "error"
    case "completed-unread": return "done"
    default: return "idle"
  }
}

export interface SessionCardMetricsProps {
  readonly session: HomeSession
  readonly dict: MessageDictionary
}

/**
 * Official DSH stats pills: gauge for turn/step counts, database for billed
 * token total and cache hit. Geometry and glyph choice follow ui-chat's
 * StatsPills; the interactions stay local until a real stats view is opened.
 */
export function SessionCardMetrics(props: SessionCardMetricsProps) {
  const { session, dict } = props
  const stats = session.stats
  const token = session.token
  const total = token === null ? 0 : token.inputTotal + token.outputTokens
  return (
    <div className={css.metrics}>
      {stats !== null && stats.steps > 0 && (
        <span className={css.metricPill}>
          <OfficialIcon name="gauge-outline" size={14} />
          <span className={css.metricLabel}>
            {tr(dict, "metrics.counts", { turns: stats.turns, steps: stats.steps })}
          </span>
        </span>
      )}
      {token !== null && total > 0 && (
        <span className={css.metricPill}>
          <OfficialIcon name="database-outline" size={14} />
          <span className={css.metricLabel}>
            {tr(dict, "metrics.tokens", { value: formatCompactNumber(total) })}
            {token.cacheHitPercent !== null && (
              <>
                <span className={css.metricSep} aria-hidden="true">·</span>
                {tr(dict, "metrics.cacheHit", { percent: token.cacheHitPercent })}
              </>
            )}
          </span>
        </span>
      )}
    </div>
  )
}

export interface SessionCardProps {
  readonly session: HomeSession
  readonly selected: boolean
  readonly dict: MessageDictionary
  readonly locale: string
  readonly now: number
  readonly worktreeCheck?: WorktreeCheckView
  readonly projectName: string
  readonly detailId?: string
  /** True while this session's target right-rail tab is active and open. */
  readonly panelOpen?: boolean
  readonly homePath?: string
  readonly menuTarget?: SessionMenuTarget
  readonly menuBindings?: ContextMenuBindingsLike
  readonly renderMenuButton?: (target: MenuTarget, label: string, opener: string) => ReactNode
  readonly useSessionAccess?: (sessionId: string, action: string) => boolean
  readonly onPinToggle?: () => void
  readonly onArchiveToggle?: () => void
  readonly onOpen: () => void
  readonly onSelect: () => void
  readonly renderSlot?: (name: string, owner?: Readonly<Record<string, unknown>>) => ReactNode
}

/**
 * One session card. The wrapper is the owner of the
 * `workspaceHub.session.card.metrics` list, so metric rows use real DSH slots
 * rather than a parallel local extension registry.
 */
export function SessionCard(props: SessionCardProps) {
  const { session, dict, locale, now } = props
  const timeline = session.timeline
  const progressLabel = timeline === null ? null : tr(dict, "row.progress", { percent: percentOf(timeline.progress) })
  const primaryTask = timeline?.activeTask?.title
  const fallback = timeline === null ? session.activities.find(activity => activity.active > 0) : undefined
  const worktree = session.worktree.worktree
  const topRequest = session.worktree.changeRequests[0]
  const branchLabel = worktree?.branch ?? null
  const crLabel = topRequest === undefined
    ? null
    : `${tr(dict, toneOfChangeRequest(topRequest))}${topRequest.state !== undefined && checksKey(topRequest.state.checksRollup) !== null ? ` · ${tr(dict, checksKey(topRequest.state.checksRollup)!)}` : ""}`
  const worktreeWarning = props.worktreeCheck?.missing === true ? tr(dict, "row.worktreeMissing")
    : props.worktreeCheck?.restoring === true ? tr(dict, "row.worktreeRestoring")
      : props.worktreeCheck?.creatingPhase !== undefined ? tr(dict, "row.worktreeCreating")
        : props.worktreeCheck?.failure !== undefined ? tr(dict, "row.worktreeCreateFailed")
          : props.worktreeCheck?.state === "error" ? tr(dict, "row.worktreeCheckFailed")
            : null
  const relative = formatRelativeTime(session.updatedAt, now, dict)
  const hoverRelative = formatHoverTime(session.updatedAt, now, dict)
  const timelineAction = timeline === null
    ? null
    : timeline.status === "active" ? "pause" : timeline.status === "done" ? "done" : "resume"
  const timelineActionLabel = timeline === null
    ? ""
    : `${tr(dict, "timeline.title")} · ${tr(dict, `timeline.status.${timeline.status}` as MessageKey)}`
  const worktreeIconLabel = branchLabel === null
    ? null
    : [tr(dict, "row.worktree", { branch: branchLabel }), worktreeWarning].filter((part): part is string => part !== null && part !== "").join(" · ")
  const statusLabel = tr(dict, stateKey(session))
  const statusState = dotStateOf(session)
  const panelExpanded = props.selected && props.panelOpen === true
  const metricOwner = { session, dict }
  const menuOpener = useId()
  const hasMenu = props.menuTarget !== undefined && props.menuBindings !== undefined && !session.blank
  const menuTrigger = hasMenu
    ? props.menuBindings!.getTriggerProps(props.menuTarget, undefined, menuOpener)
    : {}
  const menuButton = hasMenu && props.renderMenuButton !== undefined
    ? props.renderMenuButton(props.menuTarget!, tr(dict, "row.actions", { title: session.title }), menuOpener)
    : null
  const access = props.useSessionAccess ?? NO_SESSION_ACCESS
  const pinAllowed = access(session.id, session.pinned ? "workspace/unpinSession" : "workspace/pinSession")
  const archiveAllowed = access(session.id, session.archived === true ? "workspace/unarchiveSession" : "workspace/archiveSession")
  const canPin = !session.blank && session.archived !== true && pinAllowed === true
  const canArchive = !session.blank && archiveAllowed === true
  const [hoverOpen, setHoverOpen] = useState(false)
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => {
    if (hoverTimer.current !== null) clearTimeout(hoverTimer.current)
  }, [])
  const openHover = (event: ReactPointerEvent<HTMLElement>): void => {
    if (event.pointerType === "touch" || session.blank) return
    if (hoverTimer.current !== null) clearTimeout(hoverTimer.current)
    hoverTimer.current = setTimeout(() => {
      hoverTimer.current = null
      setHoverOpen(true)
    }, 800)
  }
  const closeHover = (): void => {
    if (hoverTimer.current !== null) {
      clearTimeout(hoverTimer.current)
      hoverTimer.current = null
    }
    setHoverOpen(false)
  }
  const workingDirectory = session.workingDirectory
  const hoverRequests = session.worktree.changeRequests.slice(0, 3)
  const hoverMoreRequests = session.worktree.changeRequests.length - hoverRequests.length
  return (
    <div
      role="listitem"
      className={css.sessionCard}
      data-selected={props.selected || undefined}
      data-status={session.status.kind}
      data-archived={session.archived === true || undefined}
      {...menuTrigger}
      onPointerEnter={openHover}
      onPointerLeave={closeHover}
    >
      <div className={css.cardGrid}>
        <span className={css.statusIcon} data-cell="state" role="img" aria-label={statusLabel} title={statusLabel}>
          <StatusDot state={statusState} />
        </span>
        <div className={css.titleCell}>
          <button
            type="button"
            className={css.sessionTitle}
            aria-label={tr(dict, "row.open", { title: session.title })}
            title={session.title}
            disabled={session.archived === true}
            onClick={props.onOpen}
          >{session.title}</button>
          {session.archived === true && <span className={css.archivedTag}>{tr(dict, "row.archived")}</span>}
          {session.pinned && <span className={css.pinned}>{tr(dict, "row.pinned")}</span>}
          <span className={css.projectTag} title={props.projectName}>
            <OfficialIcon name="folder-close" size={13} />
            <span>{props.projectName}</span>
          </span>
        </div>
        <div className={css.actionCell} data-cell="session-actions">
          <span className={css.cardActions}>
            <span className={css.quickActions}>
              {canPin && props.onPinToggle !== undefined && (
                <button
                  type="button"
                  className={css.quickButton}
                  aria-label={tr(dict, session.pinned ? "actions.unpin" : "actions.pin")}
                  title={tr(dict, session.pinned ? "actions.unpin" : "actions.pin")}
                  onClick={(event) => { event.stopPropagation(); props.onPinToggle?.() }}
                >
                  <OfficialIcon name={session.pinned ? "pin-fill" : "pin-outline"} size={14} />
                </button>
              )}
              {canArchive && props.onArchiveToggle !== undefined && (
                <button
                  type="button"
                  className={css.quickButton}
                  aria-label={tr(dict, session.archived === true ? "actions.unarchive" : "actions.archive")}
                  title={tr(dict, session.archived === true ? "actions.unarchive" : "actions.archive")}
                  onClick={(event) => { event.stopPropagation(); props.onArchiveToggle?.() }}
                >
                  <OfficialIcon name={session.archived === true ? "unarchive-outline" : "archive-outline"} size={14} />
                </button>
              )}
            </span>
            {menuButton}
          </span>
        </div>

        <span className={css.statusIcon} data-cell="timeline-control">
          {timeline !== null && timelineAction !== null && (
            <span
              className={css.timelineControl}
              data-action={timelineAction}
              role="img"
              aria-label={timelineActionLabel}
              title={timelineActionLabel}
            >
              <OfficialIcon
                name={timelineAction === "done" ? "check-outline" : timelineAction === "pause" ? "pause-outline" : "play-outline"}
                size={18}
              />
            </span>
          )}
        </span>
        <div className={css.modelCell}>
          {session.model?.lastUsed && (
            <span className={css.modelTag} title={`${session.model.lastUsed.provider} · ${session.model.lastUsed.model}`}>
              {session.model.lastUsed.model}
            </span>
          )}
          <div className={css.metricsSlot}>
            {props.renderSlot !== undefined
              ? props.renderSlot("workspaceHub.session.card.metrics", metricOwner)
              : <SessionCardMetrics {...metricOwner} />}
          </div>
        </div>
        <div className={css.timeCell}>
          <time className={css.time} dateTime={new Date(session.updatedAt).toISOString()} title={formatDateTime(session.updatedAt, locale)}>
            {relative}
          </time>
        </div>

        <span className={css.statusIcon} data-cell="git">
          {branchLabel !== null && (
            <span
              className={css.gitIcon}
              data-warning={worktreeWarning !== null || undefined}
              role="img"
              aria-label={worktreeIconLabel ?? undefined}
              title={worktreeIconLabel ?? undefined}
            >
              <OfficialIcon name="branch-outline" size={13} />
            </span>
          )}
          {topRequest !== undefined && (
            <span
              className={css.gitIcon}
              data-tone={topRequest.tone}
              role="img"
              aria-label={crLabel ?? undefined}
              title={crLabel ?? undefined}
            >
              <ChangeRequestGlyph tone={topRequest.tone} checks={topRequest.state?.checksRollup} />
            </span>
          )}
        </span>
        <div className={css.timelineCell}>
          {timeline !== null ? (
            <>
              <div className={css.timelineRow}>
                <span className={css.progressCell}>
                  <ProgressBar parts={timeline.parts} progress={timeline.progress} label={progressLabel ?? ""} />
                  <span className={css.percent}>{percentOf(timeline.progress)}%</span>
                  {(primaryTask ?? timeline.treeTitle) !== undefined && (
                    <span className={css.currentTask} title={primaryTask ?? timeline.treeTitle}>{primaryTask ?? timeline.treeTitle}</span>
                  )}
                </span>
                {session.hasBlockedTasks && timeline.blockedTask !== undefined && (
                  <span className={css.blockedFlag} title={timeline.blockedTask.note}>{tr(dict, "row.blocked", { title: timeline.blockedTask.title })}</span>
                )}
                {session.activities.map(activity => (
                  <span key={activity.id} className={css.activityBadge} data-activity={activity.id}>
                    {collectionLabel(activity, dict)}
                  </span>
                ))}
              </div>
              {timeline.recentReport !== undefined && (
                <div className={css.reportLine} title={timeline.recentReport.progress}>
                  <span className={css.reportLabel}>{tr(dict, "detail.latestReport")}</span>
                  {timeline.recentReport.progress !== undefined && (
                    <span className={css.reportText}>{timeline.recentReport.progress}</span>
                  )}
                  {timeline.recentReport.at !== undefined && (
                    <time
                      className={css.reportTime}
                      dateTime={new Date(timeline.recentReport.at).toISOString()}
                      title={formatDateTime(timeline.recentReport.at, locale)}
                    >
                      {formatDateTime(timeline.recentReport.at, locale)}
                    </time>
                  )}
                </div>
              )}
            </>
          ) : fallback !== undefined ? (
            <div className={css.timelineRow}>
              <span className={css.fallbackActivity}>{tr(dict, activityLabelKey(fallback))} · {fallback.items[0]?.title}</span>
              {session.activities.map(activity => (
                <span key={activity.id} className={css.activityBadge} data-activity={activity.id}>
                  {collectionLabel(activity, dict)}
                </span>
              ))}
            </div>
          ) : session.activities.length > 0 ? (
            <div className={css.timelineRow}>
              {session.activities.map(activity => (
                <span key={activity.id} className={css.activityBadge} data-activity={activity.id}>
                  {collectionLabel(activity, dict)}
                </span>
              ))}
            </div>
          ) : null}
          {worktreeWarning !== null && <span className={css.warningLine}>{worktreeWarning}</span>}
        </div>
        <div className={css.actionCell} data-cell="expand-timeline">
          <button
            type="button"
            className={css.expandButton}
            aria-expanded={panelExpanded}
            disabled={session.archived === true}
            {...(props.detailId !== undefined ? { "aria-controls": props.detailId } : {})}
            aria-label={tr(dict, panelExpanded ? "row.collapse" : "row.expand", { title: session.title })}
            title={tr(dict, panelExpanded ? "row.collapse" : "row.expand", { title: session.title })}
            onClick={props.onSelect}
          >{iconChevron(panelExpanded)}</button>
        </div>
      </div>
      {hoverOpen && (
        <div className={css.hoverCard} role="tooltip">
          <div className={css.hoverTitle}>{session.title}</div>
          {workingDirectory !== undefined && (
            <div className={css.hoverPath}>{abbreviateHomePath(workingDirectory, props.homePath)}</div>
          )}
          <div className={css.hoverTime}>{hoverRelative}</div>
          {(worktree !== null || session.worktree.changeRequests.length > 0) && (
            <div className={css.hoverForge}>
              {worktree !== null && (
                <div className={css.hoverItem}>
                  <span className={css.hoverIcon} aria-hidden="true"><OfficialIcon name="branch-outline" size={12} /></span>
                  <span className={css.hoverBody}>
                    <span className={css.hoverItemTitle}>{worktree.branch}</span>
                    <span className={css.hoverNote}>
                      {tr(dict, "hover.worktreeFrom", { base: worktree.from ?? worktree.baseCommit.slice(0, 7) })}
                    </span>
                  </span>
                </div>
              )}
              {hoverRequests.map(request => (
                <div className={css.hoverItem} key={request.url}>
                  <span className={css.hoverIcon} data-tone={request.tone} aria-hidden="true">
                    <ChangeRequestGlyph tone={request.tone} />
                  </span>
                  <span className={css.hoverBody}>
                    <span className={css.hoverItemTitle}>
                      {request.state !== undefined
                        ? tr(dict, "detail.changeRequest", { number: `#${String(request.state.number)}`, title: request.state.title })
                        : tr(dict, "hover.changeRequestPending")}
                    </span>
                    {request.state !== undefined && (
                      <span className={css.hoverNote}>
                        <span>{tr(dict, toneOfChangeRequest(request))}</span>
                        {checksKey(request.state.checksRollup) !== null && (
                          <>
                            <span aria-hidden="true"> · </span>
                            <span>{tr(dict, checksKey(request.state.checksRollup)!)}</span>
                          </>
                        )}
                      </span>
                    )}
                  </span>
                </div>
              ))}
              {hoverMoreRequests > 0 && (
                <div className={css.hoverMore}>{tr(dict, "hover.more", { count: hoverMoreRequests })}</div>
              )}
            </div>
          )}
          <div className={css.hoverStatus}>
            <StatusDot state={statusState} />
            <span>{statusLabel}</span>
          </div>
          {session.archived === true && (
            <div className={css.hoverStatus}>
              <OfficialIcon name="archive-outline" size={14} />
              <span>{tr(dict, "row.archived")}</span>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function displayNameOfGroup(group: HomeGroup, dict: MessageDictionary): string {
  return group.workspace ? group.title : tr(dict, "group.ungrouped")
}

function ProjectRail(props: {
  readonly groups: readonly HomeGroup[]
  readonly totalSessions: number
  readonly workspaceCount: number
  readonly activeScope: string
  readonly onScope: (scope: string) => void
  readonly dict: MessageDictionary
  readonly searchOpen: boolean
  readonly searchQuery: string
  readonly searchInput: RefObject<HTMLInputElement | null>
  readonly onToggleSearch: () => void
  readonly onSearchQuery: (value: string) => void
  readonly onSearchKeyDown: (event: ReactKeyboardEvent<HTMLInputElement>) => void
  readonly onAddWorkspace?: () => void
  readonly archivedFilter: ArchivedFilter
  readonly viewMenuOpen: boolean
  readonly onToggleViewMenu: () => void
  readonly onArchivedFilter: (filter: ArchivedFilter) => void
  readonly workspaceError?: string | null
  readonly onWorkspaceRetry?: () => void
  readonly onWorkspaceDismissError?: () => void
  readonly menuBindings?: ContextMenuBindingsLike
  readonly renderWorkspaceMenu?: (target: WorkspaceMenuTarget, label: string, opener: string) => ReactNode
}) {
  const { dict } = props
  const projectScroll = useGhostScrollbar<HTMLElement>()
  return (
    <aside className={css.projectRail}>
      <header className={css.railHeader}>
        <div className={css.railHeaderRow}>
          <h1 className={css.title}>{tr(dict, "page.title")}</h1>
          <div className={css.railHeaderActions}>
            <button
              type="button"
              className={css.iconButton}
              aria-label={tr(dict, "search.open")}
              aria-expanded={props.searchOpen}
              title={tr(dict, "search.open")}
              onClick={props.onToggleSearch}
            >
              <OfficialIcon name="search-outline" size={15} />
            </button>
            <div className={css.viewMenuAnchor} data-view-options-root="">
              <button
                type="button"
                className={css.iconButton}
                aria-label={tr(dict, "view.options")}
                aria-expanded={props.viewMenuOpen}
                aria-haspopup="menu"
                title={tr(dict, "view.options")}
                onClick={props.onToggleViewMenu}
              >
                <OfficialIcon name="sliders-two-outline" size={16} />
              </button>
              {props.viewMenuOpen && (
                <div className={css.viewMenu} role="menu" aria-label={tr(dict, "view.options")}>
                  <div className={css.viewMenuLabel}>{tr(dict, "view.archivedLabel")}</div>
                  {(["default", "show", "only"] as const).map(mode => (
                    <button
                      key={mode}
                      type="button"
                      role="menuitemradio"
                      aria-checked={props.archivedFilter === mode}
                      className={css.viewMenuItem}
                      onClick={() => { props.onArchivedFilter(mode) }}
                    >
                      <span>{tr(dict, `view.archived.${mode}` as MessageKey)}</span>
                      {props.archivedFilter === mode && <OfficialIcon name="check-outline" size={14} />}
                    </button>
                  ))}
                </div>
              )}
            </div>
            {props.onAddWorkspace !== undefined && (
              <button
                type="button"
                className={css.iconButton}
                aria-label={tr(dict, "workspace.add")}
                title={tr(dict, "workspace.add")}
                onClick={props.onAddWorkspace}
              >
                <OfficialIcon name="project-add-outline" size={16} />
              </button>
            )}
          </div>
        </div>
        <p className={css.subtitle}>{tr(dict, "page.subtitle")}</p>
        <p className={css.railSummary}>
          {tr(dict, "summary.workspaces", { count: props.workspaceCount })}
          <span aria-hidden="true"> · </span>
          {tr(dict, "summary.sessions", { count: props.totalSessions })}
        </p>
        {props.searchOpen && (
          <div className={css.searchBox}>
            <OfficialIcon name="search-outline" size={13} />
            <input
              ref={props.searchInput}
              className={css.searchInput}
              type="text"
              value={props.searchQuery}
              maxLength={500}
              placeholder={tr(dict, "search.placeholder")}
              aria-label={tr(dict, "search.label")}
              onChange={event => { props.onSearchQuery(event.target.value) }}
              onKeyDown={props.onSearchKeyDown}
            />
            {props.searchQuery !== "" && (
              <button
                type="button"
                className={css.searchClear}
                aria-label={tr(dict, "search.clear")}
                title={tr(dict, "search.clear")}
                onClick={() => { props.onSearchQuery("") }}
              >
                <OfficialIcon name="close-fill" size={12} />
              </button>
            )}
          </div>
        )}
        {props.workspaceError !== undefined && props.workspaceError !== null && (
          <div className={css.workspaceAlert} role="alert">
            <span>{tr(dict, "workspace.error", { message: props.workspaceError })}</span>
            <span className={css.workspaceAlertActions}>
              {props.onWorkspaceRetry !== undefined && (
                <button type="button" className={css.linkButton} onClick={props.onWorkspaceRetry}>
                  {tr(dict, "page.retry")}
                </button>
              )}
              {props.onWorkspaceDismissError !== undefined && (
                <button type="button" className={css.linkButton} onClick={props.onWorkspaceDismissError}>
                  {tr(dict, "workspace.dismiss")}
                </button>
              )}
            </span>
          </div>
        )}
      </header>
      <div className={css.railSectionTitle}>{tr(dict, "page.projects")}</div>
      <nav ref={projectScroll.ref} onScroll={projectScroll.onScroll} className={css.projectList} aria-label={tr(dict, "page.projectFilter")}>
        <div className={css.projectRow} data-active={props.activeScope === "all" || undefined}>
          <button
            type="button"
            className={css.projectButton}
            aria-pressed={props.activeScope === "all"}
            onClick={() => { props.onScope("all") }}
          >
            <OfficialIcon name="layers-outline" size={16} />
            <span className={css.projectName}>{tr(dict, "page.allProjects")}</span>
          </button>
          <span className={css.projectTrailing}>
            <span className={css.projectCount}>{props.totalSessions}</span>
          </span>
        </div>
        {props.groups.map((group) => {
          const name = displayNameOfGroup(group, dict)
          const target: WorkspaceMenuTarget | undefined = group.workspace
            ? { kind: "workspace", value: { workspaceId: group.id, path: group.path, displayTitle: name } }
            : undefined
          const opener = `workspace-hub-workspace-menu-${group.id}`
          const trigger = target !== undefined && props.menuBindings !== undefined
            ? props.menuBindings.getTriggerProps(target, undefined, opener)
            : {}
          const active = props.activeScope === group.id
          return (
            <div key={group.id} className={css.projectRow} data-active={active || undefined}>
              <button
                type="button"
                className={css.projectButton}
                aria-pressed={active}
                onClick={() => { props.onScope(group.id) }}
                title={group.path !== "" ? group.path : undefined}
                {...trigger}
              >
                <OfficialIcon name={active ? "folder-open" : "folder-close"} size={16} />
                <span className={css.projectName}>{name}</span>
              </button>
              <span className={css.projectTrailing}>
                <span className={css.projectCount}>{group.sessions.length}</span>
                {target !== undefined && props.renderWorkspaceMenu !== undefined && (
                  <span className={css.projectMenu}>
                    {props.renderWorkspaceMenu(target, tr(dict, "project.actions", { title: name }), opener)}
                  </span>
                )}
              </span>
            </div>
          )
        })}
      </nav>
    </aside>
  )
}

function SearchResultRow(props: {
  readonly result: HomeSearchResult
  readonly dict: MessageDictionary
  readonly useSessionAccess: (sessionId: string, action: string) => boolean
  readonly onOpen: () => void
  readonly onUnarchive: () => void
}) {
  const { result, dict } = props
  const session = result.session
  const archived = session.archived === true
  const canUnarchive = props.useSessionAccess(session.id, "workspace/unarchiveSession")
  return (
    <div role="listitem" className={css.searchResultItem}>
      <button
        type="button"
        className={css.searchResultButton}
        disabled={archived}
        onClick={props.onOpen}
      >
        <span className={css.searchResultHead}>
          <span className={css.statusCluster}>
            <StatusDot state={dotStateOf(session)} />
            <span className={css.visuallyHidden}>{tr(dict, stateKey(session))}</span>
          </span>
          <span className={css.searchResultTitle}>{session.title}</span>
          {archived && <span className={css.archivedTag}>{tr(dict, "row.archived")}</span>}
        </span>
        <span className={css.searchResultMeta}>
          <span className={css.searchResultWorkspace}>
            {result.workspaceName !== "" ? result.workspaceName : tr(dict, "group.ungrouped")}
          </span>
          {result.snippet !== undefined && (
            <span className={css.searchResultSnippet}>{result.snippet}</span>
          )}
        </span>
      </button>
      {archived && canUnarchive && (
        <button
          type="button"
          className={css.searchUnarchive}
          onClick={props.onUnarchive}
        >{tr(dict, "search.unarchive")}</button>
      )}
    </div>
  )
}

function LoadingSkeleton(props: { readonly dict: MessageDictionary }) {
  return (
    <div className={css.loadingSkeleton} aria-label={tr(props.dict, "page.loading")} role="status">
      <div className={css.skeletonLine} />
      <div className={css.skeletonLine} />
      <div className={css.skeletonLine} />
    </div>
  )
}

/**
 * The Home page. It joins existing Client state with per-Session projections
 * requested through ctx.sessions.refreshProjections; it never retains a
 * Session for a row.
 */
type TimeBucketId = "today" | "yesterday" | "earlier"

interface TimeGroup {
  readonly id: TimeBucketId
  readonly sessions: readonly HomeSession[]
}

function startOfLocalDay(value: number): number {
  const date = new Date(value)
  date.setHours(0, 0, 0, 0)
  return date.getTime()
}

function groupSessionsByTime(sessions: readonly HomeSession[], now: number): readonly TimeGroup[] {
  const today = startOfLocalDay(now)
  const yesterday = today - 86_400_000
  const buckets: Record<TimeBucketId, HomeSession[]> = { today: [], yesterday: [], earlier: [] }
  const ordered = sessions.slice().sort((left, right) => {
    if (left.pinned !== right.pinned) return left.pinned ? -1 : 1
    return right.updatedAt - left.updatedAt
  })
  for (const session of ordered) {
    const bucket: TimeBucketId = session.updatedAt >= today ? "today"
      : session.updatedAt >= yesterday ? "yesterday" : "earlier"
    buckets[bucket].push(session)
  }
  return (["today", "yesterday", "earlier"] as const)
    .filter(id => buckets[id].length > 0)
    .map(id => ({ id, sessions: buckets[id] }))
}

/**
 * The Home page. It joins existing Client state with per-Session projections
 * requested through ctx.sessions.refreshProjections; a list row never retains
 * a Session. Only the explicitly selected session's worktree gets a Forge
 * follow stream, and that reference is released when selection closes.
 */
export function HomePage(props: HomePageProps) {
  const { runtime, useSessions, useWorkspaces, useSessionStatus } = props
  const sessionState = useSessions(state => state)
  const workspaceSnapshot = useWorkspaces(state => state)
  const statuses = useSessionStatus(state => state)
  const localeSnapshot = useSyncExternalStore(runtime.subscribeLocale, runtime.getLocaleSnapshot, runtime.getLocaleSnapshot)
  const shortcuts = useSyncExternalStore(runtime.subscribeShortcuts, runtime.getShortcuts, runtime.getShortcuts)
  const jobsSnapshot = useSyncExternalStore(runtime.subscribeJobs, runtime.getJobsSnapshot, runtime.getJobsSnapshot)
  const optionalServiceRevision = useSyncExternalStore(
    runtime.subscribeOptionalServices,
    runtime.getOptionalServiceRevision,
    runtime.getOptionalServiceRevision,
  )
  const contextMenu = props.useContextMenu?.()
  const renderFactorySlot = props.renderFactorySlot
  const sessionAccess = props.useSessionAccess ?? NO_SESSION_ACCESS
  const [forgeStates, setForgeStates] = useState<ReadonlyMap<string, import("./types.ts").ChangeRequestStateView>>(() => new Map())
  const [filter, setFilter] = useState<HomeFilter>("all")
  const [archivedFilter, setArchivedFilter] = useState<ArchivedFilter>(readArchivedFilter)
  const [viewMenuOpen, setViewMenuOpen] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [archiveConfirm, setArchiveConfirm] = useState<{
    readonly sessionId: string
    readonly title: string
    readonly activity: readonly ArchiveActivityView[]
  } | null>(null)
  const [archiveBusy, setArchiveBusy] = useState(false)
  const [selectedScope, setSelectedScope] = useState<string>(() => readFocusWorkspace())
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null)
  const [collapsedGroups, setCollapsedGroups] = useState<ReadonlySet<string>>(() => new Set())
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState("")
  const searchInput = useRef<HTMLInputElement>(null)
  const [remoteSearch, setRemoteSearch] = useState<RemoteSearchState>({
    query: "", status: "idle", items: [], hasMore: false,
  })
  const [workspaceFlowOpen, setWorkspaceFlowOpen] = useState(false)
  const [workspaceFlowBusy, setWorkspaceFlowBusy] = useState(false)
  const [workspaceError, setWorkspaceError] = useState<string | null>(null)
  const [refreshNonce, setRefreshNonce] = useState(0)
  const [refreshing, setRefreshing] = useState(false)
  const [refreshError, setRefreshError] = useState(false)
  const [now, setNow] = useState(() => Date.now())
  const [worktreeChecks, setWorktreeChecks] = useState<Readonly<Record<string, WorktreeCheckView>>>({})
  const [liveTimeline, setLiveTimeline] = useState<Readonly<Record<string, unknown>>>({})
  const attempted = useRef<Set<string>>(new Set())
  const refreshRequest = useRef(0)
  const refreshPending = useRef(false)
  const rail = useRightRail({
    defaultTab: OVERVIEW_TAB_ID,
    defaultWidth: 340,
    minWidth: 300,
    maxWidth: 520,
  })
  const dict = dictionaryFor(localeSnapshot.active)
  const locale = localeSnapshot.active
  const homePath = runtime.getHomePath?.()
  const model = useMemo(
    () => buildHomeModel({
      sessionState, workspaceSnapshot, statuses, crStates: forgeStates, jobsRows: jobsSnapshot.rows, archivedFilter,
    }),
    [sessionState, workspaceSnapshot, statuses, forgeStates, jobsSnapshot, archivedFilter],
  )
  const searchEntries = useMemo(() => homeSearchEntries(model.groups), [model.groups])
  const normalizedQuery = searchQuery.trim()
  const localSearch = useMemo(
    () => searchHomeCandidates(searchEntries, normalizedQuery),
    [searchEntries, normalizedQuery],
  )
  const archivedSearch = ARCHIVED_SEARCH[archivedFilter]
  const currentRemote = remoteSearch.query === normalizedQuery && remoteSearch.archived === archivedSearch
    ? remoteSearch
    : { query: normalizedQuery, status: normalizedQuery === "" ? "idle" as const : "loading" as const, items: [], hasMore: false }
  const searchResults = useMemo(
    () => normalizedQuery === ""
      ? { items: [], hasMore: false }
      : mergeHomeSearchResults(localSearch, searchEntries, currentRemote, runtime.searchResultLimit),
    [normalizedQuery, localSearch, searchEntries, currentRemote, runtime.searchResultLimit],
  )

  useEffect(() => {
    if (!searchOpen) return
    const input = searchInput.current
    input?.focus()
    input?.select()
  }, [searchOpen])

  useEffect(() => {
    if (normalizedQuery === "") {
      setRemoteSearch({ query: "", archived: archivedSearch, status: "idle", items: [], hasMore: false })
      return
    }
    const controller = new AbortController()
    setRemoteSearch({ query: normalizedQuery, archived: archivedSearch, status: "loading", items: [], hasMore: false })
    const timer = window.setTimeout(() => {
      void runtime.searchSessions(normalizedQuery, controller.signal, archivedSearch).then((result) => {
        if (controller.signal.aborted) return
        setRemoteSearch({
          query: normalizedQuery, archived: archivedSearch, status: "ready", items: result.items, hasMore: result.hasMore,
          ...(result.available === undefined ? {} : { available: result.available }),
        })
      }, () => {
        if (controller.signal.aborted) return
        setRemoteSearch({ query: normalizedQuery, archived: archivedSearch, status: "error", items: [], hasMore: false })
      })
    }, 250)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [normalizedQuery, archivedSearch, runtime])

  useEffect(() => {
    const timer = setInterval(() => { setNow(Date.now()) }, 60_000)
    return () => { clearInterval(timer) }
  }, [])

  useEffect(() => {
    if (typeof window === "undefined") return
    try { window.localStorage.setItem(ARCHIVED_STORAGE_KEY, archivedFilter) } catch { /* ignore storage denial */ }
  }, [archivedFilter])

  useEffect(() => {
    if (!viewMenuOpen) return
    const closeOutside = (event: PointerEvent): void => {
      if (event.target instanceof Element && event.target.closest("[data-view-options-root]") !== null) return
      setViewMenuOpen(false)
    }
    const closeEscape = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return
      event.preventDefault()
      setViewMenuOpen(false)
    }
    document.addEventListener("pointerdown", closeOutside)
    document.addEventListener("keydown", closeEscape)
    return () => {
      document.removeEventListener("pointerdown", closeOutside)
      document.removeEventListener("keydown", closeEscape)
    }
  }, [viewMenuOpen])

  useEffect(() => {
    if (archiveConfirm === null) return
    const closeEscape = (event: KeyboardEvent): void => {
      if (event.key !== "Escape" || archiveBusy) return
      event.preventDefault()
      setArchiveConfirm(null)
    }
    document.addEventListener("keydown", closeEscape)
    return () => { document.removeEventListener("keydown", closeEscape) }
  }, [archiveConfirm, archiveBusy])

  useEffect(() => () => { refreshRequest.current += 1 }, [])

  useEffect(() => runtime.subscribeForgeChangeRequests(setForgeStates), [runtime, refreshNonce, optionalServiceRevision])

  const allVisibleIds = useMemo(
    () => model.groups.flatMap(group => group.sessions.map(session => session.id)),
    [model.groups],
  )
  const visibleKey = allVisibleIds.join("\u0000")

  useEffect(() => {
    for (const sessionId of allVisibleIds) {
      const snapshot = sessionState.projectionsBySession[sessionId]
      if (snapshot?.state === "ready" || snapshot?.state === "loading") continue
      if (attempted.current.has(sessionId)) continue
      attempted.current.add(sessionId)
      void runtime.refreshProjections(sessionId).catch(error => {
        console.warn("[ui-workspace-hub] full projections unavailable:", error)
      })
    }
  }, [visibleKey, sessionState.projectionsBySession, runtime, refreshNonce])

  const selectedSession = useMemo(
    () => model.groups.flatMap(group => group.sessions).find(session => session.id === selectedSessionId),
    [model.groups, selectedSessionId],
  )
  const timelineSessionId = rail.open && rail.activeTabId === TIMELINE_TAB_ID && selectedSession !== undefined
    ? selectedSession.id : ""
  useEffect(() => {
    if (timelineSessionId === "" || runtime.followTimeline === undefined) return
    let cleanup: (() => void) | undefined
    try {
      cleanup = runtime.followTimeline(timelineSessionId, (view) => {
        setLiveTimeline(current => ({ ...current, [timelineSessionId]: view }))
      })
    } catch (error) {
      console.warn("[ui-workspace-hub] live Timeline unavailable:", error)
    }
    return () => { cleanup?.() }
  }, [timelineSessionId, runtime, refreshNonce])
  // A worktree panel opens Forge's Session-scoped stream only for the row the
  // user explicitly selected; moving selection or closing clears that stream.
  const selectedCheckId = rail.open && selectedSession !== undefined && selectedSession.worktree.worktree !== null
    ? selectedSession.id : ""
  useEffect(() => {
    if (selectedCheckId === "") return
    let cleanup: (() => void) | undefined
    try {
      cleanup = runtime.startWorktreeCheck(selectedCheckId, check => {
        setWorktreeChecks(current => ({ ...current, [selectedCheckId]: check }))
      })
    } catch (error) {
      console.warn("[ui-workspace-hub] worktree check unavailable:", error)
    }
    return () => { cleanup?.() }
  }, [selectedCheckId, runtime, refreshNonce])

  const headerWithChecks = useMemo(() => {
    const checked = new Set<string>()
    const changed = new Set<string>()
    const missing = new Set<string>()
    for (const session of model.groups.flatMap(group => group.sessions)) {
      const path = session.worktree.worktree?.path
      const check = worktreeChecks[session.id]
      if (path === undefined || check?.state !== "ready") continue
      checked.add(path)
      if (check.missing === true) missing.add(path)
      else if ((check.fileCount ?? 0) > 0) changed.add(path)
    }
    return {
      ...model.header,
      worktreesChecked: checked.size,
      worktreesChanged: changed.size,
      worktreesMissing: missing.size,
    }
  }, [model.groups, model.header, worktreeChecks])

  const availableFilters = useMemo(
    () => FILTERS.filter(item => item === "all" || item === "running" || item === "waiting"
      || (item === "blocked" && model.header.timelineAvailable)
      || (item === "attention" && model.header.forgeAvailable)),
    [model.header.timelineAvailable, model.header.forgeAvailable],
  )
  const activeFilter: HomeFilter = availableFilters.includes(filter) ? filter : "all"
  const activeScope = selectedScope === "all" || model.groups.some(group => group.id === selectedScope)
    ? selectedScope : "all"
  const scopedGroups = useMemo(
    () => activeScope === "all" ? model.groups : model.groups.filter(group => group.id === activeScope),
    [model.groups, activeScope],
  )
  const visibleSessions = useMemo(
    () => filterGroups(scopedGroups, activeFilter).flatMap(group => group.sessions),
    [scopedGroups, activeFilter],
  )
  const visibleIdsForJobs = useMemo(() => visibleSessions.map(session => session.id), [visibleSessions])
  const visibleJobsKey = visibleIdsForJobs.join("\u0000")
  useEffect(() => {
    const cleanups: (() => void)[] = []
    for (const sessionId of visibleIdsForJobs) {
      try {
        cleanups.push(runtime.watchJobRows(sessionId))
      } catch (error) {
        console.warn("[ui-workspace-hub] job activity unavailable:", error)
      }
    }
    return () => { for (const cleanup of cleanups) cleanup() }
  }, [visibleJobsKey, runtime, optionalServiceRevision])

  const displayGroups = useMemo(() => groupSessionsByTime(visibleSessions, now), [visibleSessions, now])
  const projectNames = useMemo(() => {
    const names = new Map<string, string>()
    for (const group of model.groups) names.set(group.id, displayNameOfGroup(group, dict))
    return names
  }, [model.groups, dict])

  const shortcut = shortcuts.find(entry => entry.id === SHORTCUT_ID)
  const shortcutLabel = shortcut !== undefined && shortcut.keys.length > 0
    ? tr(dict, "page.shortcut", { keys: shortcut.keys.filter(key => key !== "+").join("+") })
    : tr(dict, "page.shortcutNone")

  const refresh = (): void => {
    if (refreshPending.current) return
    refreshPending.current = true
    const request = ++refreshRequest.current
    setRefreshing(true)
    setRefreshError(false)
    attempted.current.clear()
    setNow(Date.now())
    setRefreshNonce(value => value + 1)
    void runtime.refreshList().then(() => {
      if (refreshRequest.current !== request) return
      refreshPending.current = false
      setRefreshing(false)
    }, error => {
      if (refreshRequest.current !== request) return
      refreshPending.current = false
      setRefreshing(false)
      setRefreshError(true)
      console.warn("[ui-workspace-hub] session list refresh failed:", error)
    })
  }
  const activateSession = (sessionId: string, tabId: string = OVERVIEW_TAB_ID): void => {
    if (selectedSessionId === sessionId && rail.open && rail.activeTabId === tabId) {
      rail.close()
      return
    }
    setSelectedSessionId(sessionId)
    rail.openTab(tabId)
  }
  const chooseScope = (scope: string): void => {
    setSelectedScope(scope)
    setSelectedSessionId(null)
  }
  const clearFilters = (): void => {
    setFilter("all")
    setSelectedScope("all")
  }
  const toggleGroup = (groupId: string): void => {
    setCollapsedGroups(current => {
      const next = new Set(current)
      if (next.has(groupId)) next.delete(groupId)
      else next.add(groupId)
      return next
    })
  }
  const toggleSearch = (): void => {
    if (searchOpen) {
      setSearchOpen(false)
      setSearchQuery("")
      return
    }
    setSearchOpen(true)
  }
  const closeSearch = (): void => {
    setSearchQuery("")
    setSearchOpen(false)
  }
  const openSearchResult = (sessionId: string): void => {
    runtime.openSession(sessionId)
    closeSearch()
  }
  const onSearchKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>): void => {
    if (event.key === "Escape") {
      event.preventDefault()
      closeSearch()
      return
    }
    const first = searchResults.items[0]
    if (event.key === "Enter" && first !== undefined && first.session.archived !== true) {
      event.preventDefault()
      openSearchResult(first.session.id)
    }
  }
  const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error)
  const togglePin = (session: HomeSession): void => {
    const operation = session.pinned ? runtime.unpinSession : runtime.pinSession
    void operation(session.id).catch((error: unknown) => {
      setActionError(tr(dict, session.pinned ? "action.unpinFailed" : "action.pinFailed", { message: messageOf(error) }))
    })
  }
  const unarchive = (sessionId: string): void => {
    void runtime.unarchiveSession(sessionId).catch((error: unknown) => {
      setActionError(tr(dict, "action.unarchiveFailed", { message: messageOf(error) }))
    })
  }
  const toggleArchive = (session: HomeSession): void => {
    if (session.archived === true) {
      unarchive(session.id)
      return
    }
    void runtime.archiveSession(session.id).then((result) => {
      if (result.ok) return
      if ("kind" in result && result.kind === "active") {
        setArchiveConfirm({ sessionId: session.id, title: session.title, activity: result.activity })
        return
      }
      setActionError(tr(dict, "action.archiveFailed", { message: "message" in result ? result.message : tr(dict, "detail.unavailable") }))
    }, (error: unknown) => {
      setActionError(tr(dict, "action.archiveFailed", { message: messageOf(error) }))
    })
  }
  const confirmArchive = (): void => {
    const pending = archiveConfirm
    if (pending === null || archiveBusy) return
    setArchiveBusy(true)
    void runtime.archiveSession(pending.sessionId, { stopActivity: true }).then((result) => {
      setArchiveBusy(false)
      setArchiveConfirm(null)
      if (!result.ok && "message" in result) {
        setActionError(tr(dict, "action.archiveFailed", { message: result.message }))
      }
    }, (error: unknown) => {
      setArchiveBusy(false)
      setArchiveConfirm(null)
      setActionError(tr(dict, "action.archiveFailed", { message: messageOf(error) }))
    })
  }
  const addWorkspace = (): void => {
    if (renderFactorySlot === undefined) return
    setWorkspaceError(null)
    setWorkspaceFlowBusy(false)
    setWorkspaceFlowOpen(true)
  }
  const finishWorkspaceFlow = (): void => {
    setWorkspaceFlowOpen(false)
    setWorkspaceFlowBusy(false)
  }
  const renderMenuButton = renderFactorySlot === undefined
    ? undefined
    : (target: MenuTarget, label: string, opener: string): ReactNode => renderFactorySlot(
      "contextMenu.button", { target, label, size: "row", opener }, { fallback: null },
    )

  const loading = sessionState.phase === "pending" || workspaceSnapshot.phase === "pending"
  const hasNoSessions = model.totalSessions === 0
  const hasNoWorkspaces = model.header.workspaceCount === 0
  const hasEmptyVisible = !loading && !hasNoSessions && visibleSessions.length === 0
  const searching = normalizedQuery !== ""
  const searchPending = searching && currentRemote.status === "loading"
  const scopeGroup = model.groups.find(group => group.id === activeScope)
  const scopeTitle = activeScope === "all" || scopeGroup === undefined
    ? tr(dict, "page.allProjects") : displayNameOfGroup(scopeGroup, dict)
  const scopeText = loading ? undefined : `${scopeTitle} · ${tr(dict, "summary.sessions", { count: visibleSessions.length })}`
  const railLabels: RightRailLabels = {
    expandAria: tr(dict, "rightRail.expand"),
    collapseAria: tr(dict, "rightRail.collapse"),
    tabsAria: tr(dict, "rightRail.tabs"),
    emptyTitle: tr(dict, "page.rightPanelEmptyTitle"),
    emptyBody: tr(dict, "page.rightPanelEmptyBody"),
  }
  const selectedTimelineView = selectedSession === undefined ? null : (
    liveTimeline[selectedSession.id] !== undefined
      ? normalizeTimelineView(liveTimeline[selectedSession.id])
      : selectedSession.timelineView
  )
  const overviewTab: RightRailTab | null = selectedSession === undefined ? null : {
    id: OVERVIEW_TAB_ID,
    title: tr(dict, "page.rightPanel"),
    content: (
      <SessionDetails
        session={selectedSession}
        dict={dict}
        locale={locale}
        now={now}
        runtime={runtime}
        worktreeCheck={worktreeChecks[selectedSession.id]}
      />
    ),
  }
  const timelineTab: RightRailTab | null = selectedSession === undefined || selectedTimelineView === null ? null : {
    id: TIMELINE_TAB_ID,
    title: tr(dict, "timeline.tabTitle"),
    keepMounted: true,
    content: (
      <TimelinePanel
        key={selectedSession.id}
        view={selectedTimelineView}
        state={selectedSession.timelineState === "error" ? "error" : selectedSession.timelineState === "loading" ? "loading" : "ready"}
        dict={dict}
        locale={locale}
      />
    ),
  }
  const railTabs: readonly RightRailTab[] = overviewTab === null
    ? []
    : timelineTab === null ? [overviewTab] : [overviewTab, timelineTab]

  return (
    <div className={css.root}>
      {workspaceFlowOpen && renderFactorySlot !== undefined && renderFactorySlot("directory.browser", {
        open: true,
        busy: workspaceFlowBusy,
        onPicked: (path: string) => {
          setWorkspaceFlowBusy(true)
          void runtime.createWorkspace(path).then((created) => {
            finishWorkspaceFlow()
            runtime.startSession(created.workspaceId)
          }, (error: unknown) => {
            finishWorkspaceFlow()
            setWorkspaceError(error instanceof Error ? error.message : String(error))
          })
        },
        onCancel: finishWorkspaceFlow,
        onError: (message: string) => {
          finishWorkspaceFlow()
          setWorkspaceError(message)
        },
      }, { fallback: null })}
      {archiveConfirm !== null && (
        <div className={css.modalBackdrop}>
          <div className={css.archiveModal} role="alertdialog" aria-modal="true" aria-labelledby="workspace-hub-archive-title">
            <h2 id="workspace-hub-archive-title" className={css.archiveTitle}>{tr(dict, "archive.confirmTitle")}</h2>
            <p className={css.archiveBody}>{tr(dict, "archive.confirmBody", { title: archiveConfirm.title })}</p>
            {archiveConfirm.activity.length > 0 && (
              <ul className={css.archiveActivityList} aria-label={tr(dict, "archive.confirmActivity")}>
                {archiveConfirm.activity.map((activity, index) => (
                  <li key={`${activity.kind}-${String(index)}`}>{archiveActivityLine(activity, dict)}</li>
                ))}
              </ul>
            )}
            <div className={css.modalActions}>
              <button
                type="button"
                className={css.refreshButton}
                disabled={archiveBusy}
                autoFocus
                onClick={() => { if (!archiveBusy) setArchiveConfirm(null) }}
              >{tr(dict, "archive.cancel")}</button>
              <button
                type="button"
                className={css.refreshButton}
                disabled={archiveBusy}
                onClick={confirmArchive}
              >{tr(dict, archiveBusy ? "archive.pending" : "archive.confirmAction")}</button>
            </div>
          </div>
        </div>
      )}
      <RightRailLayout
        rail={rail}
        className={css.railLayout}
        mainClassName={css.homeMain}
        railElement={(
          <RightRail
            rail={rail}
            tabs={railTabs}
            labels={railLabels}
            ariaLabel={tr(dict, "rightRail.region")}
          />
        )}
      >
        <div className={css.page} data-scope={activeScope}>
          <ProjectRail
            groups={model.groups}
            totalSessions={model.header.sessionCount}
            workspaceCount={model.header.workspaceCount}
            activeScope={activeScope}
            onScope={chooseScope}
            dict={dict}
            searchOpen={searchOpen}
            searchQuery={searchQuery}
            searchInput={searchInput}
            onToggleSearch={toggleSearch}
            onSearchQuery={setSearchQuery}
            onSearchKeyDown={onSearchKeyDown}
            onAddWorkspace={renderFactorySlot === undefined ? undefined : addWorkspace}
            archivedFilter={archivedFilter}
            viewMenuOpen={viewMenuOpen}
            onToggleViewMenu={() => { setViewMenuOpen(open => !open) }}
            onArchivedFilter={(next) => {
              setArchivedFilter(next)
              setViewMenuOpen(false)
            }}
            workspaceError={workspaceError}
            onWorkspaceRetry={() => {
              setWorkspaceError(null)
              setWorkspaceFlowBusy(false)
              setWorkspaceFlowOpen(true)
            }}
            onWorkspaceDismissError={() => { setWorkspaceError(null) }}
            menuBindings={contextMenu}
            renderWorkspaceMenu={renderMenuButton}
          />
          <div className={css.center}>
            <Header
              header={headerWithChecks}
              onRefresh={refresh}
              shortcutLabel={shortcutLabel}
              dict={dict}
              refreshing={refreshing}
              refreshError={refreshError}
              scopeText={scopeText}
              railToggle={<RightRailToggle rail={rail} labels={railLabels} />}
            />
            {actionError !== null && (
              <div className={css.dataNotice}>
                <span role="alert" className={css.noticeError}>{actionError}</span>
                <button type="button" className={css.linkButton} onClick={() => { setActionError(null) }}>
                  {tr(dict, "workspace.dismiss")}
                </button>
              </div>
            )}
            {!loading && !searching && (
              <div className={css.filters} role="group" aria-label={tr(dict, "filter.label")}>
                {availableFilters.map(item => {
                  const count = item === "running" ? headerWithChecks.runningCount
                    : item === "waiting" ? headerWithChecks.waitingCount
                      : item === "blocked" ? headerWithChecks.blockedCount
                        : item === "attention" ? headerWithChecks.attentionChangeRequestCount
                          : null
                  return (
                    <button
                      key={item}
                      type="button"
                      className={css.filterButton}
                      aria-pressed={activeFilter === item}
                      onClick={() => { setFilter(item) }}
                    >
                      <span>{tr(dict, `filter.${item}` as MessageKey)}</span>
                      {count !== null && <span className={css.filterCount}>{count}</span>}
                    </button>
                  )
                })}
              </div>
            )}
            {loading ? (
              <LoadingSkeleton dict={dict} />
            ) : searching ? (
              <div className={css.searchResultsWrap}>
                {searchPending && <p className={css.searchStatus} role="status">{tr(dict, "search.pending")}</p>}
                {searchResults.items.length > 0 ? (
                  <div className={css.searchResults} role="list" aria-label={tr(dict, "search.resultsAria")}>
                    {searchResults.items.map(result => (
                      <SearchResultRow
                        key={result.session.id}
                        result={result}
                        dict={dict}
                        useSessionAccess={sessionAccess}
                        onOpen={() => { if (result.session.archived !== true) openSearchResult(result.session.id) }}
                        onUnarchive={() => { unarchive(result.session.id) }}
                      />
                    ))}
                  </div>
                ) : !searchPending ? (
                  <div className={css.searchEmpty}>{tr(dict, "search.noMatches")}</div>
                ) : null}
                {searchResults.hasMore && !searchPending && (
                  <p className={css.searchNote}>{tr(dict, "search.hasMore", { n: runtime.searchResultLimit })}</p>
                )}
              </div>
            ) : hasNoSessions && hasNoWorkspaces ? (
            <div className={css.emptyState}>
              <div className={css.emptyMark} aria-hidden="true">◌</div>
              <h2>{tr(dict, "page.emptyTitle")}</h2>
              <p>{tr(dict, "page.emptyBody")}</p>
            </div>
          ) : hasNoSessions ? (
            <div className={css.emptyState}>
              <h2>{tr(dict, "page.noSessionsTitle")}</h2>
              <p>{tr(dict, "page.noSessionsBody")}</p>
            </div>
            ) : hasEmptyVisible ? (
              <div className={css.emptyState}>
                <h2>{tr(dict, "page.filteredEmpty")}</h2>
                <button type="button" className={css.linkButton} onClick={clearFilters}>
                  {tr(dict, "page.clearFilter")}
                </button>
              </div>
            ) : (
              <div className={css.groups}>
                {displayGroups.map(group => {
                  const collapsed = collapsedGroups.has(group.id)
                  const label = tr(dict, `time.${group.id}` as MessageKey)
                  return (
                    <section key={group.id} className={css.timeGroup}>
                      <div className={css.timeHeader}>
                        <button
                          type="button"
                          className={css.groupToggle}
                          aria-expanded={!collapsed}
                          aria-label={tr(dict, collapsed ? "time.expand" : "time.collapse", { title: label })}
                          onClick={() => { toggleGroup(group.id) }}
                        >{iconChevron(!collapsed)}
                          <span className={css.groupName}>{label}</span>
                        </button>
                        <span className={css.groupMeta}>{tr(dict, "group.count", { count: group.sessions.length })}</span>
                      </div>
                      {!collapsed && (
                        <div className={css.sessionList} role="list" aria-label={tr(dict, "summary.sessionsHeading")}>
                          {group.sessions.map(session => {
                            const hasTimeline = session.timelineView !== null || liveTimeline[session.id] !== undefined
                            const targetTab = hasTimeline ? TIMELINE_TAB_ID : OVERVIEW_TAB_ID
                            const cardOwner = {
                              session,
                              selected: selectedSessionId === session.id,
                              dict,
                              locale,
                              now,
                              worktreeCheck: worktreeChecks[session.id],
                              projectName: projectNames.get(session.workspaceId) ?? tr(dict, "group.ungrouped"),
                              detailId: rail.panelId,
                              panelOpen: rail.open && rail.activeTabId === targetTab,
                              homePath,
                              ...(session.blank === true ? {} : {
                                menuTarget: {
                                  kind: "session" as const,
                                  value: { sessionId: session.id, displayTitle: session.storedTitle },
                                },
                              }),
                              menuBindings: contextMenu,
                              renderMenuButton,
                              onPinToggle: () => { togglePin(session) },
                              onArchiveToggle: () => { toggleArchive(session) },
                              onOpen: () => { runtime.openSession(session.id) },
                              onSelect: () => { activateSession(session.id, targetTab) },
                            }
                            return props.renderSlot !== undefined
                              ? <Fragment key={session.id}>{props.renderSlot("workspaceHub.session.card", cardOwner)}</Fragment>
                              : <SessionCard key={session.id} {...cardOwner} useSessionAccess={sessionAccess} />
                          })}
                        </div>
                      )}
                    </section>
                  )
                })}
              </div>
            )}
          </div>
        </div>
      </RightRailLayout>
    </div>
  )
}
