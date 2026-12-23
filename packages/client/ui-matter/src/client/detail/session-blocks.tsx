/**
 * Session-linked detail blocks: code review entries and the session task
 * timeline. Both read summary projections through the MatterIssueSource; the
 * review block opens the official session-scoped changes-review resource
 * instead of reimplementing a diff viewer.
 *
 * @module @matter/ui-matter/client/detail/session-blocks
 */

import { useEffect, useState, type ReactNode } from "react"
import type {
  MatterIssueSource,
  SessionLinkDto,
  SessionReviewDto,
  SessionTimelineDto,
  SessionTimelineTaskDto,
} from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import type { IssueDetailBlockContribution } from "./contract.ts"
import css from "./session-blocks.module.css"

/** Generic async read state. */
type LoadState<T> =
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly message: string }
  | { readonly status: "ready"; readonly value: T }

/** Human-readable message for an unknown failure. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

const ROLE_KEYS: Readonly<Record<string, string>> = {
  primary: "sessionRolePrimary",
  participant: "sessionRoleParticipant",
  author: "sessionRoleAuthor",
  reviewer: "sessionRoleReviewer",
  observer: "sessionRoleObserver",
}

const STATUS_KEYS: Readonly<Record<string, string>> = {
  pending: "timelineStatusPending",
  active: "timelineStatusActive",
  done: "timelineStatusDone",
  blocked: "timelineStatusBlocked",
}

/** Translate a session role or return the raw value. */
function roleLabel(t: Translate, role: string): string {
  const key = ROLE_KEYS[role]
  return key === undefined ? role : t(key)
}

/** Translate a timeline task status or return the raw value. */
function statusLabel(t: Translate, status: string): string {
  const key = STATUS_KEYS[status]
  return key === undefined ? status : t(key)
}

interface ReviewEntry {
  readonly session: SessionLinkDto
  readonly reviews: readonly SessionReviewDto[]
}

interface TimelineEntry {
  readonly session: SessionLinkDto
  readonly timeline: SessionTimelineDto | undefined
}

/**
 * Code review block content.
 * @param props - source, issue id and dictionary.
 * @returns linked session review entries.
 */
function IssueReviewBlock(props: { readonly source: MatterIssueSource; readonly issueId: string; readonly t: Translate }): ReactNode {
  const { source, issueId, t } = props
  const [epoch, setEpoch] = useState(0)
  const [state, setState] = useState<LoadState<readonly ReviewEntry[]>>({ status: "loading" })

  useEffect(() => {
    let alive = true
    const readSessions = source.getIssueSessions
    const readReviews = source.getSessionReviews
    if (readSessions === undefined || readReviews === undefined) {
      setState({ status: "ready", value: [] })
      return
    }
    setState({ status: "loading" })
    readSessions.call(source, issueId).then(async (sessions) => {
      const entries = await Promise.all(sessions.map(async (session) => ({
        session,
        reviews: await readReviews.call(source, session.sessionId),
      })))
      if (alive) setState({ status: "ready", value: entries })
    }).catch((error: unknown) => {
      if (alive) setState({ status: "error", message: messageOf(error) })
    })
    return () => { alive = false }
  }, [source, issueId, epoch])

  if (state.status === "loading") return <p className={css.message}>{t("loading")}</p>
  if (state.status === "error") {
    return (
      <div className={css.errorBox} role="alert">
        <span>{t("editorLoadFailed")}: {state.message}</span>
        <button type="button" className={css.textBtn} onClick={() => { setEpoch((value) => value + 1) }}>
          {t("retry")}
        </button>
      </div>
    )
  }
  const entries = state.value.filter((entry) => entry.reviews.length > 0)
  if (entries.length === 0) return <p className={css.empty}>{t("reviewEmpty")}</p>
  const opener = source.openSessionResource
  return (
    <div className={css.stack} data-session-reviews="">
      {entries.map(({ session, reviews }) => (
        <section className={css.session} key={session.sessionId}>
          <div className={css.sessionHead}>
            <span className={css.sessionTitle}>{session.title ?? session.sessionId}</span>
            <span className={css.roleChip}>{roleLabel(t, session.role)}</span>
          </div>
          <ul className={css.reviewList}>
            {reviews.map((review) => (
              <li className={css.reviewRow} key={review.address}>
                <div className={css.reviewMain}>
                  <span className={css.reviewTitle}>{review.title ?? t("reviewUntitled")}</span>
                  <span className={css.reviewMeta}>
                    {t("reviewFiles", { count: review.files })}
                    {review.additions === undefined ? null : <span className={css.add}>+{review.additions}</span>}
                    {review.deletions === undefined ? null : <span className={css.del}>−{review.deletions}</span>}
                  </span>
                </div>
                <button
                  type="button"
                  className={css.textBtn}
                  disabled={opener === undefined}
                  onClick={() => { opener?.(review.address) }}
                >
                  {t("openReview")}
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  )
}

interface FlatTask {
  readonly task: SessionTimelineTaskDto
  readonly depth: number
}

/** Flatten nested session tasks while retaining indentation depth. */
function flattenTasks(tasks: readonly SessionTimelineTaskDto[], depth = 0, out: FlatTask[] = []): FlatTask[] {
  for (const task of tasks) {
    out.push({ task, depth })
    if (task.children !== undefined) flattenTasks(task.children, depth + 1, out)
  }
  return out
}

/**
 * Session timeline block content.
 * @param props - source, issue id and dictionary.
 * @returns linked session task timelines.
 */
function IssueTimelineBlock(props: { readonly source: MatterIssueSource; readonly issueId: string; readonly t: Translate }): ReactNode {
  const { source, issueId, t } = props
  const [epoch, setEpoch] = useState(0)
  const [state, setState] = useState<LoadState<readonly TimelineEntry[]>>({ status: "loading" })

  useEffect(() => {
    let alive = true
    const readSessions = source.getIssueSessions
    const readTimeline = source.getSessionTimeline
    if (readSessions === undefined || readTimeline === undefined) {
      setState({ status: "ready", value: [] })
      return
    }
    setState({ status: "loading" })
    readSessions.call(source, issueId).then(async (sessions) => {
      const entries = await Promise.all(sessions.map(async (session) => ({
        session,
        timeline: await readTimeline.call(source, session.sessionId),
      })))
      if (alive) setState({ status: "ready", value: entries })
    }).catch((error: unknown) => {
      if (alive) setState({ status: "error", message: messageOf(error) })
    })
    return () => { alive = false }
  }, [source, issueId, epoch])

  if (state.status === "loading") return <p className={css.message}>{t("loading")}</p>
  if (state.status === "error") {
    return (
      <div className={css.errorBox} role="alert">
        <span>{t("editorLoadFailed")}: {state.message}</span>
        <button type="button" className={css.textBtn} onClick={() => { setEpoch((value) => value + 1) }}>
          {t("retry")}
        </button>
      </div>
    )
  }
  const entries = state.value.filter((entry) => entry.timeline !== undefined && entry.timeline.tasks.length > 0)
  if (entries.length === 0) return <p className={css.empty}>{t("timelineEmpty")}</p>
  return (
    <div className={css.stack} data-session-timeline="">
      {entries.map(({ session, timeline }) => {
        const tasks = flattenTasks(timeline?.tasks ?? [])
        const done = tasks.filter((entry) => entry.task.status === "done").length
        return (
          <section className={css.session} key={session.sessionId}>
            <div className={css.sessionHead}>
              <span className={css.sessionTitle}>{session.title ?? session.sessionId}</span>
              <span className={css.progress}>{t("timelineProgress", { done, total: tasks.length })}</span>
            </div>
            <ul className={css.timelineList}>
              {tasks.map(({ task, depth }) => (
                <li className={css.taskRow} key={task.id} style={{ paddingLeft: depth * 14 }}>
                  <span className={css.statusDot} data-status={task.status} aria-hidden="true" />
                  <div className={css.taskMain}>
                    <span className={css.taskTitle}>{task.title}</span>
                    <span className={css.taskMeta}>
                      {statusLabel(t, task.status)}
                      {task.note === undefined ? null : <span className={css.taskNote}>{task.note}</span>}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )
      })}
    </div>
  )
}

/** Worker-reported runtime sessions linked to this work item. */
function IssueSessionsBlock(props: { readonly source: MatterIssueSource; readonly issueId: string; readonly t: Translate }): ReactNode {
  const { source, issueId, t } = props
  const [epoch, setEpoch] = useState(0)
  const [state, setState] = useState<LoadState<readonly SessionLinkDto[]>>({ status: "loading" })
  useEffect(() => {
    let alive = true
    const read = source.getIssueSessions
    if (read === undefined) {
      setState({ status: "ready", value: [] })
      return
    }
    setState({ status: "loading" })
    read.call(source, issueId).then((sessions) => {
      if (alive) setState({ status: "ready", value: sessions })
    }).catch((error: unknown) => {
      if (alive) setState({ status: "error", message: messageOf(error) })
    })
    return () => { alive = false }
  }, [source, issueId, epoch])
  if (state.status === "loading") return <p className={css.message}>{t("loading")}</p>
  if (state.status === "error") {
    return (
      <div className={css.errorBox} role="alert">
        <span>{t("editorLoadFailed")}: {state.message}</span>
        <button type="button" className={css.textBtn} onClick={() => { setEpoch((value) => value + 1) }}>{t("retry")}</button>
      </div>
    )
  }
  if (state.value.length === 0) return <p className={css.empty} data-issue-sessions-empty="true">{t("issueSessionsEmpty")}</p>
  return (
    <div className={css.stack} data-issue-sessions="">
      {state.value.map((session, index) => (
        <section className={css.session} key={`${session.sessionId}:${session.handoffId ?? String(index)}`} data-issue-session={session.sessionId}>
          <div className={css.sessionHead}>
            <span className={css.sessionTitle}>{session.sessionId}</span>
            <span className={css.roleChip}>{session.provider ?? session.role}</span>
          </div>
          <p className={css.message}>
            {session.workerId === undefined ? null : `${t("issueSessionWorker")} ${session.workerId}`}
            {session.handoffId === undefined ? null : ` · ${t("issueSessionHandoff")} ${session.handoffId}`}
            {session.createdAt === undefined ? null : ` · ${new Date(session.createdAt).toISOString()}`}
          </p>
        </section>
      ))}
    </div>
  )
}

/** Session-linked detail block contributions. */
export const issueDetailSessionBlocks: readonly IssueDetailBlockContribution[] = [
  {
    id: "sessions",
    scope: "issue",
    order: 35,
    title: (t) => t("detailTabSessions"),
    group: (t) => t("detailGroupCollaboration"),
    available: ({ source }) => source.getIssueSessions !== undefined,
    render: ({ detail: { issue }, source, t }) => <IssueSessionsBlock source={source} issueId={issue.id} t={t} />,
  },
  {
    id: "review",
    scope: "issue",
    order: 40,
    title: (t) => t("detailTabReview"),
    group: (t) => t("detailGroupCollaboration"),
    available: ({ source }) => source.getIssueSessions !== undefined && source.getSessionReviews !== undefined,
    render: ({ detail: { issue }, source, t }) => <IssueReviewBlock source={source} issueId={issue.id} t={t} />,
  },
  {
    id: "timeline",
    scope: "issue",
    order: 50,
    title: (t) => t("detailTabTimeline"),
    group: (t) => t("detailGroupCollaboration"),
    available: ({ source }) => source.getIssueSessions !== undefined && source.getSessionTimeline !== undefined,
    render: ({ detail: { issue }, source, t }) => <IssueTimelineBlock source={source} issueId={issue.id} t={t} />,
  },
]
