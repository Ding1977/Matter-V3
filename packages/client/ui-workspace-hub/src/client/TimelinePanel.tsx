import {
  useEffect, useId, useMemo, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode,
} from "react"
import { useGhostScrollbar } from "@matter/ui-right-rail"
import { translate, type MessageDictionary, type MessageKey } from "./locales.ts"
import { measureTimeline, type TimelineMeasure } from "./model.ts"
import type {
  TimelineAnnotation, TimelineReport, TimelineTask, TimelineTree, TimelineViewLike,
} from "./types.ts"
import css from "./TimelinePanel.module.css"

export const TIMELINE_TAB_ID = "timeline"

type TimelineTab = "tasks" | "reports"
type DetailState =
  | { readonly kind: "task"; readonly treeId: string; readonly taskId: string }
  | { readonly kind: "report"; readonly reportId: string }

function tr(dict: MessageDictionary, key: MessageKey, values?: Readonly<Record<string, string | number>>): string {
  return translate(dict, key, values)
}

function statusLabel(status: TimelineTask["status"], dict: MessageDictionary): string {
  return tr(dict, `timeline.status.${status}` as MessageKey)
}

function formatDateTime(value: number, locale: string): string {
  try {
    return new Intl.DateTimeFormat(locale.toLowerCase().startsWith("zh") ? "zh-CN" : "en", {
      month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
    }).format(new Date(value))
  } catch {
    return new Date(value).toLocaleString()
  }
}

function formatDuration(ms: number, dict: MessageDictionary): string {
  if (ms < 60_000) return tr(dict, "timeline.seconds", { n: Math.max(0, Math.round(ms / 1000)) })
  const minutes = Math.round(ms / 60_000)
  if (minutes < 60) return tr(dict, "timeline.durationMin", { n: minutes })
  const hours = Math.round(minutes / 60)
  if (hours < 24) return tr(dict, "timeline.durationHour", { n: hours })
  return tr(dict, "timeline.durationDay", { n: Math.round(hours / 24) })
}

function percentNumber(progress: number): number {
  return Math.round(Math.max(0, Math.min(1, progress)) * 100)
}

function formatPercentValue(progress: number): string {
  const percent = Math.max(0, Math.min(1, progress)) * 100
  return Math.min(percent, progress < 1 ? 99.99 : 100).toFixed(2)
}

function formatPercent(progress: number): string {
  return `${formatPercentValue(progress)}%`
}

function SpriteIcon(props: { readonly name: string; readonly size?: number }) {
  const id = `dsw-icon-${props.name}-regular`
  return (
    <svg width={props.size ?? 16} height={props.size ?? 16} data-icon={id} aria-hidden="true">
      <use href={`#${id}`} />
    </svg>
  )
}

function statusTone(status: TimelineTask["status"]): string {
  switch (status) {
    case "active": return "info"
    case "blocked": return "warning"
    case "done": return "success"
    case "retired": return "quiet"
    default: return "neutral"
  }
}

function ProgressBar(props: {
  readonly measure: TimelineMeasure
  readonly label: string
  readonly status?: TimelineTask["status"]
}) {
  const percent = percentNumber(props.measure.progress)
  return (
    <div
      className={css.progress}
      data-status={props.status}
      data-segmented=""
      role="progressbar"
      aria-label={props.label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
    >
      {(["done", "active", "pending", "blocked"] as const).map(part => {
        const width = Math.max(0, Math.min(1, props.measure.parts[part].fraction)) * 100
        return width <= 0 ? null : (
          <span key={part} data-part={part} style={{ width: `${String(width)}%` }} />
        )
      })}
    </div>
  )
}

function targetLabel(annotation: TimelineAnnotation, dict: MessageDictionary): string {
  if (annotation.target.kind === "report") {
    return `${tr(dict, "timeline.reportTarget")} ${annotation.target.report ?? ""}`.trim()
  }
  if (annotation.target.kind === "task") {
    return `${tr(dict, "timeline.taskTarget")} ${annotation.target.task ?? ""}`.trim()
  }
  return `${tr(dict, "timeline.planTarget")} ${annotation.target.tree ?? ""}`.trim()
}

function DiscussionList(props: {
  readonly annotations: readonly TimelineAnnotation[]
  readonly dict: MessageDictionary
  readonly locale: string
}) {
  if (props.annotations.length === 0) {
    return <p className={css.muted}>{tr(props.dict, "timeline.noDiscussions")}</p>
  }
  return (
    <div className={css.discussionList}>
      {props.annotations.map(note => (
        <article key={note.id} className={css.discussionCard}>
          <p className={css.discussionText}>{note.text}</p>
          <div className={css.discussionMeta}>
            <span>{formatDateTime(note.createdAt, props.locale)}</span>
            {note.control?.action !== undefined && (
              <span className={css.toneTag} data-status={note.control.outcome?.status ?? note.control.delivery ?? "pending"}>
                {note.control.action}
              </span>
            )}
          </div>
          {note.reply !== undefined && note.reply !== null && (
            <div className={css.discussionReply}>
              <span className={css.discussionReplyLabel}>{tr(props.dict, "timeline.reply")}</span>
              <p className={css.discussionText}>{note.reply.text}</p>
              <span className={css.muted}>{formatDateTime(note.reply.createdAt, props.locale)}</span>
            </div>
          )}
        </article>
      ))}
    </div>
  )
}

function TaskNode(props: {
  readonly task: TimelineTask
  readonly treeId: string
  readonly childrenByParent: ReadonlyMap<string, readonly TimelineTask[]>
  readonly measures: ReadonlyMap<string | null, TimelineMeasure>
  readonly collapsed: ReadonlySet<string>
  readonly onToggle: (key: string) => void
  readonly onOpen: (taskId: string) => void
  readonly dict: MessageDictionary
}) {
  const { task, dict } = props
  const children = props.childrenByParent.get(task.id) ?? []
  const collapseKey = `${props.treeId}:${task.id}`
  const collapsed = props.collapsed.has(collapseKey)
  const measure = props.measures.get(task.id) ?? props.measures.get(null)
  return (
    <li className={css.taskItem}>
      <div className={css.taskRow} data-status={statusTone(task.status)}>
        {children.length > 0 ? (
          <button
            type="button"
            className={css.disclosure}
            aria-expanded={!collapsed}
            aria-label={task.title}
            onClick={() => { props.onToggle(collapseKey) }}
          >
            <span className={css.caret} data-expanded={!collapsed}>
              <SpriteIcon name="chevron-right-outline" size={14} />
            </span>
          </button>
        ) : (
          <span className={css.leaf} data-status={task.status} aria-hidden="true">
            {task.status === "done" && measure?.status === "done"
              ? <SpriteIcon name="check-outline" size={14} />
              : <span className={css.statusDot} />}
          </span>
        )}
        <button
          type="button"
          className={css.taskTitle}
          data-tree-id={props.treeId}
          data-task-id={task.id}
          onClick={() => { props.onOpen(task.id) }}
        >
          <span className={css.taskTitleText}>{task.title}</span>
          <span className={css.taskMeta}>
            <span className={css.statusBadge} data-tone={statusTone(task.status)}>{statusLabel(task.status, dict)}</span>
            {task.priority !== undefined && task.priority !== null && (
              <span className={css.priorityBadge} data-priority={task.priority}>{task.priority}</span>
            )}
            {task.note !== undefined && task.note !== "" && (
              <span className={css.taskNote}>{task.note}</span>
            )}
          </span>
        </button>
        {measure !== undefined && (
          <span className={css.taskProgress}>
            <span className={css.miniProgress} aria-hidden="true">
              {(["done", "active", "pending", "blocked"] as const).map(part => {
                const width = Math.max(0, Math.min(1, measure.parts[part].fraction)) * 100
                return width <= 0 ? null : (
                  <span key={part} data-part={part} style={{ width: `${String(width)}%` }} />
                )
              })}
            </span>
            <span className={css.taskPercent}>{formatPercent(measure.progress)}</span>
          </span>
        )}
      </div>
      {children.length > 0 && !collapsed && (
        <ul className={css.taskChildren}>
          {children.map(child => (
            <TaskNode
              key={child.id}
              task={child}
              treeId={props.treeId}
              childrenByParent={props.childrenByParent}
              measures={props.measures}
              collapsed={props.collapsed}
              onToggle={props.onToggle}
              onOpen={props.onOpen}
              dict={dict}
            />
          ))}
        </ul>
      )}
    </li>
  )
}

function TaskTreeView(props: {
  readonly tree: TimelineTree
  readonly dict: MessageDictionary
  readonly locale: string
  readonly onOpenTask: (taskId: string) => void
}) {
  const { tree, dict } = props
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set())
  const activeTasks = useMemo(
    () => tree.tasks.filter(task => task.status !== "retired"),
    [tree.tasks],
  )
  const measures = useMemo(() => measureTimeline(activeTasks), [activeTasks])
  const rootMeasure = measures.get(null)
  const childrenByParent = useMemo(() => {
    const ids = new Set(activeTasks.map(task => task.id))
    const map = new Map<string, TimelineTask[]>()
    for (const task of activeTasks) {
      const parent = task.parent !== null && ids.has(task.parent) ? task.parent : null
      if (parent === null) continue
      const siblings = map.get(parent)
      if (siblings === undefined) map.set(parent, [task])
      else siblings.push(task)
    }
    return map
  }, [activeTasks])
  const roots = useMemo(() => {
    const ids = new Set(activeTasks.map(task => task.id))
    return activeTasks.filter(task => task.parent === null || !ids.has(task.parent))
  }, [activeTasks])
  const doneCount = activeTasks.filter(task => !childrenByParent.has(task.id) && task.status === "done").length
  const leafCount = activeTasks.filter(task => !childrenByParent.has(task.id)).length
  const elapsed = tree.createdAt !== undefined && tree.lastTaskUpdate !== undefined && tree.lastTaskUpdate >= tree.createdAt
    ? tree.lastTaskUpdate - tree.createdAt
    : undefined
  if (rootMeasure === undefined || roots.length === 0) {
    return <p className={css.muted}>{tr(dict, "timeline.emptyTasks")}</p>
  }
  const action = rootMeasure.status === "active" ? "pause" : rootMeasure.status === "done" ? "done" : "resume"
  const actionLabel = `${tr(dict, "timeline.title")} · ${statusLabel(rootMeasure.status, dict)}`
  return (
    <div className={css.taskTree}>
      <section className={css.overview} data-status={rootMeasure.status} aria-label={tree.title}>
        <div className={css.overviewTitle}>
          <strong>{tr(dict, "timeline.progress")}</strong>
          <span className={css.statusBadge} data-tone={statusTone(rootMeasure.status)}>{statusLabel(rootMeasure.status, dict)}</span>
        </div>
        <div className={css.overall}>
          <span className={css.playback} data-action={action} role="img" aria-label={actionLabel} title={actionLabel}>
            <SpriteIcon name={action === "done" ? "check-outline" : action === "pause" ? "pause-outline" : "play-outline"} size={18} />
          </span>
          <ProgressBar measure={rootMeasure} label={tr(dict, "timeline.progress")} status={rootMeasure.status} />
          <strong className={css.overallPercent}>{formatPercentValue(rootMeasure.progress)}<span>%</span></strong>
        </div>
        <div className={css.overviewMeta}>
          <span>{tr(dict, "timeline.completedTasks", { done: doneCount, total: leafCount })}</span>
          {elapsed !== undefined && <span>{tr(dict, "timeline.elapsed", { time: formatDuration(elapsed, dict) })}</span>}
        </div>
      </section>
      <ul className={css.taskList}>
        {roots.map(task => (
          <TaskNode
            key={task.id}
            task={task}
            treeId={tree.id}
            childrenByParent={childrenByParent}
            measures={measures}
            collapsed={collapsed}
            onToggle={key => {
              setCollapsed(current => {
                const next = new Set(current)
                if (next.has(key)) next.delete(key)
                else next.add(key)
                return next
              })
            }}
            onOpen={props.onOpenTask}
            dict={dict}
          />
        ))}
      </ul>
    </div>
  )
}

function TaskDetail(props: {
  readonly tree: TimelineTree
  readonly task: TimelineTask
  readonly view: TimelineViewLike
  readonly dict: MessageDictionary
  readonly locale: string
  readonly onBack: () => void
}) {
  const { tree, task, dict } = props
  const measures = measureTimeline(tree.tasks)
  const measure = measures.get(task.id)
  const group = tree.tasks.some(child => child.parent === task.id && child.status !== "retired")
  const annotations = (props.view.annotations ?? []).filter(note => (
    note.target.kind === "task" && note.target.task === task.id
    && (note.target.tree === undefined || note.target.tree === tree.id)
  ))
  return (
    <article className={css.detail} aria-label={tr(dict, "timeline.details")}>
      <header className={css.detailHeader}>
        <button
          type="button"
          className={css.iconButton}
          aria-label={tr(dict, "timeline.back")}
          title={tr(dict, "timeline.back")}
          onClick={props.onBack}
        >
          <SpriteIcon name="chevron-left-outline" size={18} />
        </button>
        <h2 className={css.detailTitle}>{task.title}</h2>
        <span className={css.statusBadge} data-tone={statusTone(measure?.status ?? task.status)}>
          {statusLabel(measure?.status ?? task.status, dict)}
        </span>
      </header>
      <div className={css.detailScroll}>
        <p className={css.eyebrow}>{tree.title}</p>
        {task.description !== undefined && task.description !== "" && (
          <p className={css.prose}>{task.description}</p>
        )}
        {task.note !== undefined && task.note !== "" && (
          <p className={css.prose}>{task.note}</p>
        )}
        <dl className={css.taskMetrics}>
          <div>
            <dt>{tr(dict, "timeline.progress")}</dt>
            <dd>{formatPercent(measure?.progress ?? 0)}</dd>
          </div>
          <div>
            <dt>{tr(dict, "timeline.weight")}</dt>
            <dd>{String(Number(task.timeShare.toFixed(2)))}</dd>
          </div>
          {!group && (
            <div>
              <dt>{tr(dict, "timeline.completedUnits")}</dt>
              <dd>{task.done[0]} / {task.done[1]}</dd>
            </div>
          )}
        </dl>
        {task.details !== undefined && task.details !== "" && (
          <p className={css.prose}>{task.details}</p>
        )}
        {task.updatedAt > 0 && (
          <p className={css.muted}>{tr(dict, "timeline.updated", { time: formatDateTime(task.updatedAt, props.locale) })}</p>
        )}
        {task.history !== undefined && task.history.length > 0 && (
          <details className={css.collapsible}>
            <summary>
              {tr(dict, "timeline.history")} <span className={css.count}>{task.history.length}</span>
            </summary>
            <ul className={css.historyList}>
              {task.history.slice().reverse().map((revision, index) => (
                <li key={`${String(revision.at)}-${String(index)}`} className={css.historyItem}>
                  <span className={css.muted}>{formatDateTime(revision.at, props.locale)}</span>
                  <span>
                    {revision.title ?? task.title}
                    {revision.status !== undefined && ` · ${statusLabel(revision.status as TimelineTask["status"], dict)}`}
                    {revision.progress !== undefined && ` · ${formatPercent(revision.progress)}`}
                  </span>
                  {(revision.note ?? revision.description) !== undefined && (
                    <span className={css.muted}>{revision.note ?? revision.description}</span>
                  )}
                </li>
              ))}
            </ul>
          </details>
        )}
        <section className={css.section}>
          <h3 className={css.sectionTitle}>
            {tr(dict, "timeline.discussions")} <span className={css.count}>{(props.view.annotations ?? []).length}</span>
          </h3>
          <DiscussionList
            annotations={annotations.slice().sort((left, right) => right.createdAt - left.createdAt)}
            dict={dict}
            locale={props.locale}
          />
        </section>
      </div>
    </article>
  )
}

function reportSourceLabel(report: TimelineReport, dict: MessageDictionary): string {
  if (report.source === "no-activity") return tr(dict, "timeline.reportNoActivity")
  if (report.source === "model") return tr(dict, "timeline.reportModel")
  return report.source ?? ""
}

function reportPeriod(report: TimelineReport, locale: string): string {
  const start = report.start
  const end = report.end
  if (start !== undefined && end !== undefined) {
    return `${formatDateTime(start, locale)} – ${formatDateTime(end, locale)}`
  }
  if (report.createdAt !== undefined) return formatDateTime(report.createdAt, locale)
  return ""
}

function reportTitle(report: TimelineReport, dict: MessageDictionary, locale: string): string {
  const progress = report.summary?.progress?.find(line => line.trim() !== "")
  return progress ?? (reportPeriod(report, locale) || report.id)
}

function ReportsView(props: {
  readonly view: TimelineViewLike
  readonly dict: MessageDictionary
  readonly locale: string
  readonly onOpenReport: (reportId: string) => void
}) {
  const { dict } = props
  const reports = useMemo(
    () => (props.view.reports ?? [])
      .filter(report => report.source !== "no-activity")
      .slice()
      .sort((left, right) => (right.createdAt ?? right.end ?? right.start ?? 0) - (left.createdAt ?? left.end ?? left.start ?? 0)),
    [props.view.reports],
  )
  if (reports.length === 0) {
    return <p className={css.muted}>{tr(dict, "timeline.emptyReports")}</p>
  }
  return (
    <div className={css.reportList}>
      {reports.map(report => (
        <button
          key={report.id}
          type="button"
          className={css.reportCard}
          data-level={report.level ?? 0}
          data-source={report.source}
          onClick={() => { props.onOpenReport(report.id) }}
        >
          <span className={css.reportHead}>
            <span className={css.levelDot} aria-hidden="true" />
            <span className={css.levelBadge}>
              {report.level !== undefined ? tr(dict, "timeline.reportLevel", { level: report.level + 1 }) : tr(dict, "timeline.reportTarget")}
            </span>
            <span className={css.reportPeriod}>{reportPeriod(report, props.locale)}</span>
          </span>
          <span className={css.reportSummary}>{reportTitle(report, dict, props.locale)}</span>
          <span className={css.reportMeta}>
            {report.source !== undefined && <span>{reportSourceLabel(report, dict)}</span>}
            {report.toolCount !== undefined && <span>{tr(dict, "timeline.reportTools", { count: report.toolCount })}</span>}
          </span>
        </button>
      ))}
    </div>
  )
}

function ReportDetail(props: {
  readonly report: TimelineReport
  readonly view: TimelineViewLike
  readonly dict: MessageDictionary
  readonly locale: string
  readonly onBack: () => void
}) {
  const { report, dict } = props
  const annotations = (props.view.annotations ?? []).filter(note => note.target.kind === "report" && note.target.report === report.id)
  const summary = report.summary
  const children = (report.children ?? []).map(id => (props.view.reports ?? []).find(item => item.id === id)).filter((item): item is TimelineReport => item !== undefined)
  return (
    <article className={css.detail} data-level={report.level ?? 0}>
      <header className={css.detailHeader}>
        <button
          type="button"
          className={css.iconButton}
          aria-label={tr(dict, "timeline.back")}
          title={tr(dict, "timeline.back")}
          onClick={props.onBack}
        >
          <SpriteIcon name="chevron-left-outline" size={18} />
        </button>
        <h2 className={css.detailTitle}>
          {tr(dict, "timeline.reportTarget")} · {report.level !== undefined ? tr(dict, "timeline.reportLevel", { level: report.level + 1 }) : reportTitle(report, dict, props.locale)}
        </h2>
      </header>
      <div className={css.detailScroll}>
        <p className={css.eyebrow}>{reportPeriod(report, props.locale)}</p>
        <h3 className={css.detailSubtitle}>{reportTitle(report, dict, props.locale)}</h3>
        <div className={css.reportMeta}>
          {report.source !== undefined && <span>{tr(dict, "timeline.reportSource")}: {reportSourceLabel(report, dict)}</span>}
          {report.toolCount !== undefined && <span>{tr(dict, "timeline.reportTools", { count: report.toolCount })}</span>}
          {report.covered !== undefined && <span>{tr(dict, "timeline.reportCovered", { count: report.covered })}</span>}
        </div>
        {summary?.progress !== undefined && summary.progress.length > 0 && (
          <section className={css.section} data-section="progress">
            <h4 className={css.sectionTitle}>{tr(dict, "timeline.reportProgress")}</h4>
            <ul className={css.bulletList}>
              {summary.progress.map((line, index) => <li key={index} className={css.prose}>{line}</li>)}
            </ul>
          </section>
        )}
        {summary?.uncertainties !== undefined && summary.uncertainties.length > 0 && (
          <section className={css.section} data-section="uncertainties">
            <h4 className={css.sectionTitle}>{tr(dict, "timeline.reportUncertainties")}</h4>
            <ul className={css.bulletList}>
              {summary.uncertainties.map((line, index) => <li key={index} className={css.prose}>{line}</li>)}
            </ul>
          </section>
        )}
        {summary?.userActions !== undefined && summary.userActions.length > 0 && (
          <section className={css.section} data-section="userActions">
            <h4 className={css.sectionTitle}>{tr(dict, "timeline.reportActions")}</h4>
            <ul className={css.bulletList}>
              {summary.userActions.map((line, index) => <li key={index} className={css.prose}>{line}</li>)}
            </ul>
          </section>
        )}
        {children.length > 0 && (
          <details className={css.collapsible}>
            <summary>
              {tr(dict, "timeline.reportChildren")} · {children.length}
            </summary>
            <div className={css.reportChildren}>
              {children.map(child => (
                <div key={child.id} className={css.reportChild} data-level={child.level ?? 0}>
                  <span className={css.levelDot} aria-hidden="true" />
                  <span className={css.reportChildCopy}>{reportTitle(child, dict, props.locale)}</span>
                  <span className={css.muted}>{reportPeriod(child, props.locale)}</span>
                </div>
              ))}
            </div>
          </details>
        )}
        <section className={css.section}>
          <h3 className={css.sectionTitle}>
            {tr(dict, "timeline.discussions")} <span className={css.count}>{(props.view.annotations ?? []).length}</span>
          </h3>
          <DiscussionList
            annotations={annotations.slice().sort((left, right) => right.createdAt - left.createdAt)}
            dict={dict}
            locale={props.locale}
          />
        </section>
      </div>
    </article>
  )
}

function AllDiscussions(props: {
  readonly annotations: readonly TimelineAnnotation[]
  readonly dict: MessageDictionary
  readonly locale: string
}) {
  if (props.annotations.length === 0) return null
  const sorted = props.annotations.slice().sort((left, right) => right.createdAt - left.createdAt)
  return (
    <section className={css.section} aria-label={tr(props.dict, "timeline.discussionHistory")}>
      <h3 className={css.sectionTitle}>{tr(props.dict, "timeline.discussionHistory")}</h3>
      <div className={css.discussionList}>
        {sorted.map(note => (
          <article key={note.id} className={css.discussionCard}>
            <span className={css.discussionTarget}>{targetLabel(note, props.dict)}</span>
            <p className={css.discussionText}>{note.text}</p>
            <div className={css.discussionMeta}>
              <span>{formatDateTime(note.createdAt, props.locale)}</span>
            </div>
            {note.reply !== undefined && note.reply !== null && (
              <div className={css.discussionReply}>
                <span className={css.discussionReplyLabel}>{tr(props.dict, "timeline.reply")}</span>
                <p className={css.discussionText}>{note.reply.text}</p>
              </div>
            )}
          </article>
        ))}
      </div>
    </section>
  )
}

export interface TimelinePanelProps {
  readonly view: TimelineViewLike | null
  readonly state?: "loading" | "ready" | "error"
  readonly dict: MessageDictionary
  readonly locale: string
}

/**
 * Read-only Timeline right-rail view: task trees, progress, timed reports and
 * discussions from the session's `timeline` projection. Edits stay in the
 * official quiet-conversation Timeline tab.
 */
export function TimelinePanel(props: TimelinePanelProps): ReactNode {
  const { view, dict, locale } = props
  const id = useId()
  const scroll = useGhostScrollbar<HTMLDivElement>()
  const [tab, setTab] = useState<TimelineTab>("tasks")
  const [selectedTreeId, setSelectedTreeId] = useState<string | null>(() => (
    view?.activeTreeId ?? view?.trees[0]?.id ?? null
  ))
  const [detail, setDetail] = useState<DetailState | null>(null)
  const tree = useMemo(() => {
    if (view === null) return undefined
    return view.trees.find(item => item.id === selectedTreeId)
      ?? view.trees.find(item => item.id === view.activeTreeId)
      ?? view.trees[0]
  }, [view, selectedTreeId])

  useEffect(() => {
    if (view === null) return
    if (selectedTreeId !== null && view.trees.some(item => item.id === selectedTreeId)) return
    setSelectedTreeId(view.activeTreeId ?? view.trees[0]?.id ?? null)
    setDetail(null)
  }, [view, selectedTreeId])

  const tabIds = ["tasks", "reports"] as const
  const reportCount = (view?.reports ?? []).filter(report => report.source !== "no-activity").length
  const treeIndex = view === null || tree === undefined ? -1 : view.trees.findIndex(item => item.id === tree.id)
  const selectTree = (treeId: string): void => {
    setSelectedTreeId(treeId)
    setDetail(null)
  }
  const onTabKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>): void => {
    const index = tabIds.indexOf(tab)
    const next = event.key === "Home"
      ? tabIds[0]
      : event.key === "End"
        ? tabIds[1]
        : event.key === "ArrowRight" || event.key === "ArrowLeft"
          ? tabIds[(index + (event.key === "ArrowRight" ? 1 : tabIds.length - 1)) % tabIds.length]
          : undefined
    if (next === undefined) return
    event.preventDefault()
    setTab(next)
    setDetail(null)
    const parent = event.currentTarget.parentElement
    parent?.querySelector<HTMLButtonElement>(`[data-tab="${next}"]`)?.focus()
  }
  const taskDetail = detail?.kind === "task" && view !== null
    ? (() => {
      const selectedTree = view.trees.find(item => item.id === detail.treeId)
      const selectedTask = selectedTree?.tasks.find(item => item.id === detail.taskId)
      return selectedTree !== undefined && selectedTask !== undefined
        ? { tree: selectedTree, task: selectedTask }
        : undefined
    })()
    : undefined
  const reportDetail = detail?.kind === "report" && view !== null
    ? (view.reports ?? []).find(item => item.id === detail.reportId)
    : undefined

  return (
    <div ref={scroll.ref} onScroll={scroll.onScroll} className={css.timeline} data-timeline-panel="">
      <header className={css.header}>
        <strong>{tr(dict, "timeline.title")}</strong>
        <small>{tr(dict, "timeline.guide")}</small>
      </header>
      <div className={css.tabs} role="tablist" aria-label={tr(dict, "timeline.title")}>
        {tabIds.map(item => (
          <button
            key={item}
            type="button"
            id={`${id}-${item}`}
            data-tab={item}
            role="tab"
            aria-selected={tab === item}
            aria-controls={`${id}-content`}
            tabIndex={tab === item ? 0 : -1}
            className={css.tab}
            onClick={() => { setTab(item); setDetail(null) }}
            onKeyDown={onTabKeyDown}
          >
            {tr(dict, item === "tasks" ? "timeline.tasks" : "timeline.reports")}
            {item === "reports" && view !== null && (
              <span className={css.tabCount} aria-hidden="true">{reportCount}</span>
            )}
          </button>
        ))}
      </div>
      {props.state === "loading" && <p className={css.muted} role="status">{tr(dict, "timeline.loading")}</p>}
      {props.state === "error" && <p className={css.error} role="alert">{tr(dict, "timeline.failed")}</p>}
      {props.state !== "loading" && view === null && props.state !== "error" && (
        <p className={css.muted}>{tr(dict, tab === "tasks" ? "timeline.emptyTasks" : "timeline.emptyReports")}</p>
      )}
      {view !== null && props.state !== "loading" && (
        <div
          role="tabpanel"
          id={`${id}-content`}
          aria-labelledby={`${id}-${tab}`}
          tabIndex={0}
          className={css.panel}
        >
          {view.error !== null && view.error !== undefined && (
            <p className={css.error} role="alert">{tr(dict, "timeline.failed")} {view.error}</p>
          )}
          {taskDetail !== undefined ? (
            <TaskDetail
              tree={taskDetail.tree}
              task={taskDetail.task}
              view={view}
              dict={dict}
              locale={locale}
              onBack={() => { setDetail(null) }}
            />
          ) : reportDetail !== undefined ? (
            <ReportDetail
              report={reportDetail}
              view={view}
              dict={dict}
              locale={locale}
              onBack={() => { setDetail(null) }}
            />
          ) : tab === "tasks" ? (
            <>
              {view.trees.length > 0 && (
                <nav
                  className={css.treeNav}
                  aria-label={tr(dict, "timeline.taskTreeChoice")}
                  data-single={view.trees.length === 1 || undefined}
                >
                  {view.trees.length > 1 && (
                    <button
                      type="button"
                      className={css.treeNavButton}
                      aria-label={tr(dict, "timeline.previousTree")}
                      title={tr(dict, "timeline.previousTree")}
                      disabled={treeIndex <= 0}
                      onClick={() => {
                        const previous = view.trees[treeIndex - 1]
                        if (previous !== undefined) selectTree(previous.id)
                      }}
                    >
                      <SpriteIcon name="chevron-left-outline" size={18} />
                    </button>
                  )}
                  <div className={css.treeLabel}>
                    <div className={css.treePicker}>
                      <select
                        aria-label={tr(dict, "timeline.taskTreeChoice")}
                        value={tree?.id ?? ""}
                        onChange={(event) => {
                          if (event.target.value !== "") selectTree(event.target.value)
                        }}
                      >
                        {view.trees.map(item => (
                          <option key={item.id} value={item.id}>{item.title}</option>
                        ))}
                      </select>
                    </div>
                    {view.trees.length > 1 && (
                      <small>{treeIndex + 1} / {view.trees.length}</small>
                    )}
                  </div>
                  {view.trees.length > 1 && (
                    <button
                      type="button"
                      className={css.treeNavButton}
                      aria-label={tr(dict, "timeline.nextTree")}
                      title={tr(dict, "timeline.nextTree")}
                      disabled={treeIndex < 0 || treeIndex >= view.trees.length - 1}
                      onClick={() => {
                        const next = view.trees[treeIndex + 1]
                        if (next !== undefined) selectTree(next.id)
                      }}
                    >
                      <SpriteIcon name="chevron-right-outline" size={18} />
                    </button>
                  )}
                </nav>
              )}
              {tree === undefined ? (
                <p className={css.muted}>{tr(dict, "timeline.emptyTasks")}</p>
              ) : (
                <TaskTreeView
                  key={`${view.activeTreeId ?? ""}:${tree.id}`}
                  tree={tree}
                  dict={dict}
                  locale={locale}
                  onOpenTask={(taskId) => { setDetail({ kind: "task", treeId: tree.id, taskId }) }}
                />
              )}
              <AllDiscussions annotations={view.annotations ?? []} dict={dict} locale={locale} />
            </>
          ) : (
            <>
              <ReportsView
                view={view}
                dict={dict}
                locale={locale}
                onOpenReport={(reportId) => { setDetail({ kind: "report", reportId }) }}
              />
              <AllDiscussions annotations={view.annotations ?? []} dict={dict} locale={locale} />
            </>
          )}
        </div>
      )}
    </div>
  )
}
