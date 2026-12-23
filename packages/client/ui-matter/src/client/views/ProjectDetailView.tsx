/**
 * Project detail rail: loads one project and renders it through the shared
 * detail template + display controller used by issue details. Properties are
 * one capsule-based detail block backed by the same pickers as issues; overview
 * content remains a Matter document under its own `contentRev`.
 *
 * @module @matter/ui-matter/client/views/ProjectDetailView
 */

import { useEffect, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react"
import type { Block } from "@matter/blocks"
import type { DocumentDto, IssueDto, MatterIssueSource, ProjectActivityItemDto, ProjectDto, ProjectExternalLinkDto, ProjectMilestoneDto, ProjectProgressDto, ProjectUpdateDto } from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import { DetailDisplayController } from "../detail/DetailDisplayController.tsx"
import type { ResolvedDetailBlock } from "../detail/contract.ts"
import { IssueTitle } from "../detail/IssueTitle.tsx"
import { ProjectIconPicker, ProjectSummaryInline } from "../detail/ProjectIdentity.tsx"
import { LABEL_COLOR_HEX } from "../domain/labels.ts"
import { PROJECT_DETAIL_VIEWS_STORAGE_KEY } from "../detail/layout.ts"
import { ProjectPropertiesBlock } from "../detail/ProjectPropertiesBlock.tsx"
import { isEditableHostBlocks } from "../editor/host-bridge.ts"
import { BlockBodyEditor } from "../editor/BlockBodyEditor.tsx"
import { IssueDetailTemplate } from "../templates/index.ts"
import { ProjectIssueTabs } from "./ProjectIssueTabs.tsx"
import { useDetailWidth } from "./useDetailWidth.ts"
import detailCss from "./detail.module.css"
import css from "./project-detail.module.css"

/** Props the project detail rail receives. */
export interface ProjectDetailViewProps {
  /** Read/write source for projects and their overview document. */
  readonly source: MatterIssueSource
  /** Dictionary lookup. */
  readonly t: Translate
  /** Project to show. */
  readonly projectId: string
  /** Called after a successful project write so the list can refresh. */
  readonly onChanged?: (project: ProjectDto) => void
  /** Increment to re-read the project and its blocks from the source. */
  readonly refreshKey?: number
  /** Render inside a right rail without page-level padding adjustments. */
  readonly embedded?: boolean
  /** Open one work item from the project's work-item tab. */
  readonly onOpenIssue?: (issue: IssueDto) => void
}

/** Overview editor load state; the block tree is the editing truth, md the projection. */
type OverviewState =
  | { readonly status: "none" }
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly message: string }
  | {
    readonly status: "ready"
    readonly contentRev: number
    readonly md: string
    readonly blocks: readonly Block[]
    readonly savedBlocksKey: string
  }

/** Inline milestone editor state; `contentRev` and `rev` let edits use the exact revisions they read. */
interface MilestoneForm {
  readonly mode: "create" | "edit"
  readonly id?: string
  readonly title: string
  readonly targetDate: string
  readonly blocks: readonly Block[]
  readonly loadingEditor?: boolean
  readonly rev: number
  readonly contentRev: number
  readonly savedBlocksKey: string
}

/** Inline progress-update editor; frozen snapshot is never edited. */
interface UpdateForm {
  readonly mode: "create" | "edit"
  readonly id?: string
  readonly health: string
  readonly blocks: readonly Block[]
  readonly loadingEditor?: boolean
  readonly rev: number
  readonly contentRev: number
  readonly savedHealth: string
  readonly savedBlocksKey: string
}

/** Stable content key for a block list, ignoring revisions. */
function blocksKey(blocks: readonly Block[]): string {
  return JSON.stringify(blocks)
}

/** Parse a serialized block tree, falling back to an empty tree. */
function parseBlocks(json: string): readonly Block[] {
  try {
    const parsed: unknown = JSON.parse(json)
    return Array.isArray(parsed) ? parsed as readonly Block[] : []
  } catch {
    return []
  }
}

/** Relative or compact timestamp for activity rows. */
function activityTime(at: number): string {
  try {
    return new Date(at).toISOString().slice(0, 16).replace("T", " ")
  } catch {
    return String(at)
  }
}

/** Stable locale keys for project activity event names. */
const PROJECT_ACTIVITY_EVENT_KEYS: Readonly<Record<string, string>> = {
  "project/created": "projectActivityEvent_project_created",
  "project/changed": "projectActivityEvent_project_changed",
  "project/archived": "projectActivityEvent_project_archived",
  "project/unarchived": "projectActivityEvent_project_unarchived",
  "project/trashed": "projectActivityEvent_project_trashed",
  "project/restored": "projectActivityEvent_project_restored",
  "project/purged": "projectActivityEvent_project_purged",
  "project-milestone/created": "projectActivityEvent_project_milestone_created",
  "project-milestone/changed": "projectActivityEvent_project_milestone_changed",
  "project-milestone/content-updated": "projectActivityEvent_project_milestone_content_updated",
  "project-milestone/deleted": "projectActivityEvent_project_milestone_deleted",
  "project-milestone/reordered": "projectActivityEvent_project_milestone_reordered",
  "project-update/created": "projectActivityEvent_project_update_created",
  "project-update/changed": "projectActivityEvent_project_update_changed",
  "project-update/deleted": "projectActivityEvent_project_update_deleted",
}

/** Translate one project activity event name, keeping unknown values raw. */
function projectActivityEventLabel(t: Translate, eventType: string): string {
  const key = PROJECT_ACTIVITY_EVENT_KEYS[eventType]
  return key === undefined ? eventType : t(key)
}

/** Signed integer label for a delta. */
function signed(value: number): string {
  return value > 0 ? `+${String(value)}` : String(value)
}

/** Readable summary of the derived diff between adjacent live updates. */
function diffSummaryText(diff: NonNullable<ProjectUpdateDto["diff"]>, t: Translate): string {
  const parts: string[] = []
  if (diff.progressDelta !== null) {
    parts.push(`${t("projectProgress")} ${signed(Math.round(diff.progressDelta * 100))}%`)
  }
  if (diff.counts.completed !== 0) parts.push(`${t("projectCountDone")} ${signed(diff.counts.completed)}`)
  if (diff.counts.started !== 0) parts.push(`${t("projectCountStarted")} ${signed(diff.counts.started)}`)
  if (diff.counts.scope !== 0) parts.push(`${t("projectProgressSummary", { completed: diff.counts.scope >= 0 ? `+${String(diff.counts.scope)}` : String(diff.counts.scope), scope: diff.counts.scope })}`)
  if (diff.planChanges.length > 0) parts.push(`${t("detailTabProperties")} · ${diff.planChanges.join(", ")}`)
  return parts.length === 0 ? t("noValue") : parts.join(" · ")
}

/** Pull request external link aggregated from a project work item. */
interface ProjectEvidencePullRequest {
  readonly issueId: string
  readonly provider: string
  readonly kind: string
  readonly externalId: string
  readonly url?: string
}

/** Flattened todo projection task from one linked session. */
interface ProjectEvidenceTodo {
  readonly key: string
  readonly issueId: string
  readonly sessionId: string
  readonly title: string
  readonly status: string
  readonly note?: string
}

/** Project-scope engineering evidence read model (JP5). */
interface ProjectEvidenceState {
  readonly missingDeliverable: readonly IssueDto[]
  readonly linksByRole: Readonly<Record<string, number>>
  readonly pullRequests: readonly ProjectEvidencePullRequest[]
  readonly pullRequestsUnavailable: boolean
  readonly sessions: readonly { readonly issueId: string; readonly sessionId: string; readonly title?: string }[]
  readonly sessionsUnavailable: boolean
  readonly todos: readonly ProjectEvidenceTodo[]
  readonly todosUnavailable: boolean
  readonly partialUnreadable: boolean
}

/** Translate a session timeline task status or return the raw value. */
function timelineStatusLabel(t: Translate, status: string): string {
  switch (status) {
    case "pending": return t("timelineStatusPending")
    case "active": return t("timelineStatusActive")
    case "done": return t("timelineStatusDone")
    case "blocked": return t("timelineStatusBlocked")
    default: return status
  }
}

/** Flatten nested timeline tasks into display rows. */
function flattenTimelineTasks(
  issueId: string,
  sessionId: string,
  tasks: readonly { readonly id: string; readonly title: string; readonly status: string; readonly note?: string; readonly children?: readonly unknown[] }[],
  parentKey = "",
): ProjectEvidenceTodo[] {
  const rows: ProjectEvidenceTodo[] = []
  for (const task of tasks) {
    const key = `${issueId}:${sessionId}:${parentKey}${task.id}`
    rows.push({
      key,
      issueId,
      sessionId,
      title: task.title,
      status: task.status,
      ...(task.note === undefined ? {} : { note: task.note }),
    })
    const children = Array.isArray(task.children) ? task.children as typeof tasks : []
    if (children.length > 0) rows.push(...flattenTimelineTasks(issueId, sessionId, children, `${parentKey}${task.id}/`))
  }
  return rows
}

/** Project load state. */
type ProjectState =
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly message: string }
  | { readonly status: "ready"; readonly project: ProjectDto }

/** Zero-work progress used when an older source omits the derived model. */
const EMPTY_PROGRESS: ProjectProgressDto = {
  total: 0, scope: 0, completed: 0, started: 0, unstarted: 0, excluded: 0, canceled: 0, duplicate: 0, progress: null,
}

/** Human error message. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Progress block body with a null-ratio empty state distinct from 0%. */
function ProgressBlock({ progress, t }: { readonly progress: ProjectProgressDto; readonly t: Translate }): ReactNode {
  const percent = progress.progress === null ? null : Math.round(progress.progress * 100)
  return (
    <div className={css.section} data-project-progress-block>
      {percent === null
        ? <p className={css.muted} data-project-progress-null>{t("projectProgressEmpty")}</p>
        : (
          <div className={css.progressHead}>
            <span className={css.progressValue}>{String(percent)}%</span>
            <span className={css.progressRatio}>{String(progress.completed)}/{String(progress.scope)} · {t("projectProgressSummary", { completed: progress.completed, scope: progress.scope })}</span>
          </div>
        )}
      {percent === null ? null : (
        <div className={css.progressTrack} role="progressbar" aria-label={t("projectProgress")} aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
          <div className={css.progressFill} style={{ width: `${String(percent)}%` }} />
        </div>
      )}
      <ul className={css.progressCounts}>
        <li><span className={css.progressDot} data-tone="done" aria-hidden="true" />{t("projectCountDone")} {progress.completed}</li>
        <li><span className={css.progressDot} data-tone="started" aria-hidden="true" />{t("projectCountStarted")} {progress.started}</li>
        <li><span className={css.progressDot} data-tone="excluded" aria-hidden="true" />{t("projectCountExcluded")} {progress.excluded}</li>
        {progress.unstarted > 0 ? <li><span className={css.progressDot} aria-hidden="true" />{t("projectCountUnstarted")} {progress.unstarted}</li> : null}
      </ul>
    </div>
  )
}

/**
 * Render one project's detail.
 * @param props - source, dictionary, project id and change callback.
 * @returns the detail element.
 */
export function ProjectDetailView(props: ProjectDetailViewProps): ReactNode {
  const { source, t, projectId, onChanged, refreshKey = 0, onOpenIssue } = props
  const width = useDetailWidth()
  const [load, setLoad] = useState<ProjectState>({ status: "loading" })
  const [pageTab, setPageTab] = useState<"overview" | "issues">("overview")
  const [overview, setOverview] = useState<OverviewState>({ status: "none" })
  const [reload, setReload] = useState(0)
  const [notice, setNotice] = useState<{ readonly kind: "error" | "success"; readonly text: string } | undefined>(undefined)
  const [busy, setBusy] = useState<"overview" | "archive" | "milestone" | "update" | undefined>(undefined)
  const [milestones, setMilestones] = useState<readonly ProjectMilestoneDto[]>([])
  const [milestoneError, setMilestoneError] = useState<string | undefined>(undefined)
  const [milestoneForm, setMilestoneForm] = useState<MilestoneForm | undefined>(undefined)
  const [milestoneReload, setMilestoneReload] = useState(0)
  const [updates, setUpdates] = useState<readonly ProjectUpdateDto[]>([])
  const [updateError, setUpdateError] = useState<string | undefined>(undefined)
  const [updateForm, setUpdateForm] = useState<UpdateForm | undefined>(undefined)
  const [updateReload, setUpdateReload] = useState(0)
  const [activity, setActivity] = useState<readonly ProjectActivityItemDto[]>([])
  const [activityNextBeforeSeq, setActivityNextBeforeSeq] = useState<number | undefined>(undefined)
  const [activityMoreBusy, setActivityMoreBusy] = useState(false)
  const [activityError, setActivityError] = useState<string | undefined>(undefined)
  const [documents, setDocuments] = useState<readonly DocumentDto[]>([])
  const [links, setLinks] = useState<readonly ProjectExternalLinkDto[]>([])
  const [linkUrl, setLinkUrl] = useState("")
  const [linkBusy, setLinkBusy] = useState(false)
  const [evidence, setEvidence] = useState<ProjectEvidenceState | undefined>(undefined)
  const [evidenceError, setEvidenceError] = useState<string | undefined>(undefined)
  const [evidenceLoading, setEvidenceLoading] = useState(false)

  useEffect(() => {
    let alive = true
    setLoad({ status: "loading" })
    setNotice(undefined)
    if (source.listProjects === undefined) {
      setLoad({ status: "error", message: t("projectNoPort") })
      return
    }
    source.listProjects({ includeArchived: true, includeDeleted: true }).then((projects) => {
      if (!alive) return
      const found = projects.find(entry => entry.id === projectId)
      if (found === undefined) {
        setLoad({ status: "error", message: t("projectNotFound") })
        return
      }
      setLoad({ status: "ready", project: found })
      setMilestoneForm(undefined)
      setMilestoneError(undefined)
      if (source.listMilestones === undefined) {
        setMilestones([])
      } else {
        source.listMilestones(projectId).then((list) => {
          if (alive) setMilestones(list)
        }).catch((error: unknown) => {
          if (alive) {
            setMilestones([])
            setMilestoneError(messageOf(error))
          }
        })
      }
      setUpdateForm(undefined)
      setUpdateError(undefined)
      if (source.listUpdates === undefined) {
        setUpdates([])
      } else {
        source.listUpdates(projectId).then((list) => {
          if (alive) setUpdates(list)
        }).catch((error: unknown) => {
          if (alive) {
            setUpdates([])
            setUpdateError(messageOf(error))
          }
        })
      }
      setActivityError(undefined)
      setActivityNextBeforeSeq(undefined)
      if (source.listProjectActivity === undefined) {
        setActivity([])
      } else {
        source.listProjectActivity({ projectId, limit: 20 }).then((page) => {
          if (alive) {
            setActivity(page.items)
            setActivityNextBeforeSeq(page.nextBeforeSeq)
          }
        }).catch((error: unknown) => {
          if (alive) {
            setActivity([])
            setActivityNextBeforeSeq(undefined)
            setActivityError(messageOf(error))
          }
        })
      }
    }).catch((error: unknown) => {
      if (alive) setLoad({ status: "error", message: messageOf(error) })
    })
    return () => { alive = false }
  }, [source, projectId, reload, refreshKey, milestoneReload, updateReload, t])

  const project = load.status === "ready" ? load.project : undefined
  const overviewDocumentId = project?.overviewDocumentId

  useEffect(() => {
    let alive = true
    setOverview({ status: "none" })
    if (overviewDocumentId === undefined) return
    if (source.getDocumentForEditor === undefined) {
      setOverview({ status: "error", message: t("projectOverviewUnavailable") })
      return
    }
    setOverview({ status: "loading" })
    source.getDocumentForEditor(overviewDocumentId).then((editor) => {
      const blocks = parseBlocks(editor.blocksJson)
      if (alive) {
        setOverview({
          status: "ready",
          contentRev: editor.contentRev,
          md: editor.md,
          blocks,
          savedBlocksKey: blocksKey(blocks),
        })
      }
    }).catch((error: unknown) => {
      if (alive) setOverview({ status: "error", message: messageOf(error) })
    })
    return () => { alive = false }
  }, [overviewDocumentId, source, reload, refreshKey, t])

  useEffect(() => {
    let alive = true
    if (source.listDocuments === undefined) {
      setDocuments([])
      return
    }
    source.listDocuments().then((list) => {
      if (alive) setDocuments(list.filter(doc => doc.projectId === projectId))
    }).catch(() => {
      if (alive) setDocuments([])
    })
    return () => { alive = false }
  }, [source, projectId, reload, refreshKey])

  useEffect(() => {
    let alive = true
    if (source.listProjectLinks === undefined) {
      setLinks([])
      return
    }
    source.listProjectLinks(projectId).then((list) => {
      if (alive) setLinks(list)
    }).catch(() => {
      if (alive) setLinks([])
    })
    return () => { alive = false }
  }, [source, projectId, reload, refreshKey])

  const loadMoreActivity = async (): Promise<void> => {
    if (source.listProjectActivity === undefined || activityNextBeforeSeq === undefined || activityMoreBusy) return
    setActivityMoreBusy(true)
    setActivityError(undefined)
    try {
      const page = await source.listProjectActivity({ projectId, beforeSeq: activityNextBeforeSeq, limit: 20 })
      setActivity(current => {
        const seen = new Set(current.map(entry => entry.id))
        return [...current, ...page.items.filter(entry => !seen.has(entry.id))]
      })
      setActivityNextBeforeSeq(page.nextBeforeSeq)
    } catch (error: unknown) {
      setActivityError(messageOf(error))
    } finally {
      setActivityMoreBusy(false)
    }
  }

  const addLink = async (): Promise<void> => {
    if (linkBusy || source.addProjectLink === undefined || project === undefined) return
    const url = linkUrl.trim()
    if (url === "") return
    setLinkBusy(true)
    try {
      await source.addProjectLink({ projectId: project.id, url, requestId: `link-${Date.now().toString(36)}` })
      setLinkUrl("")
      setLinks(await source.listProjectLinks?.(project.id) ?? [])
      setNotice({ kind: "success", text: t("projectLinkAdded") })
    } catch (error: unknown) {
      setNotice({ kind: "error", text: messageOf(error) })
    } finally {
      setLinkBusy(false)
    }
  }

  useEffect(() => {
    let alive = true
    if (source.list === undefined || load.status !== "ready") {
      setEvidence(undefined)
      return
    }
    setEvidenceLoading(true)
    setEvidenceError(undefined)
    const list = source.list
    list.call(source, { projectId }).then(async (issues) => {
      if (!alive) return
      const details = await Promise.all(issues.map(async (issue) => {
        if (source.get === undefined) return undefined
        try {
          return await source.get(issue.id)
        } catch {
          return undefined
        }
      }))
      let sessionsUnavailable = source.getIssueSessions === undefined
      const sessionGroups = await Promise.all(issues.map(async (issue) => {
        if (source.getIssueSessions === undefined) return []
        try {
          return (await source.getIssueSessions(issue.id)).map(entry => ({
            issueId: issue.id,
            sessionId: entry.sessionId,
            ...(entry.title === undefined ? {} : { title: entry.title }),
          }))
        } catch {
          sessionsUnavailable = true
          return []
        }
      }))
      const pullRequests: ProjectEvidencePullRequest[] = []
      let todosUnavailable = source.getSessionTimeline === undefined || source.getIssueSessions === undefined
      const linkedSessions = sessionGroups.flat()
      const todoGroups = await Promise.all(linkedSessions.map(async (session) => {
        if (source.getSessionTimeline === undefined) return []
        try {
          const timeline = await source.getSessionTimeline(session.sessionId)
          return timeline === undefined ? [] : flattenTimelineTasks(session.issueId, session.sessionId, timeline.tasks)
        } catch {
          todosUnavailable = true
          return []
        }
      }))
      if (sessionsUnavailable) todosUnavailable = true
      if (!alive) return
      const linksByRole: Record<string, number> = {}
      const missingDeliverable: IssueDto[] = []
      issues.forEach((issue, index) => {
        const detail = details[index]
        const links = detail?.links ?? []
        for (const link of links) linksByRole[link.role] = (linksByRole[link.role] ?? 0) + 1
        for (const link of detail?.issue.externalLinks ?? []) {
          const kind = link.kind.toLowerCase()
          if (kind === "pull_request" || kind === "pull-request" || kind === "pr") {
            pullRequests.push({
              issueId: issue.id,
              provider: link.provider,
              kind: link.kind,
              externalId: link.externalId,
              ...(link.url === undefined ? {} : { url: link.url }),
            })
          }
        }
        const excluded = issue.status === "canceled" || issue.status === "duplicate"
        const hasDeliverable = links.some(link => link.role === "deliverable")
        const hasNoDeliverableReason = (issue.noDeliverableReason ?? "").trim() !== ""
        if (!excluded && !hasDeliverable && !hasNoDeliverableReason) missingDeliverable.push(issue)
      })
      setEvidence({
        missingDeliverable,
        linksByRole,
        pullRequests,
        pullRequestsUnavailable: source.get === undefined,
        sessions: linkedSessions,
        sessionsUnavailable,
        todos: todoGroups.flat(),
        todosUnavailable,
        partialUnreadable: details.some(detail => detail === undefined) && source.get !== undefined,
      })
      setEvidenceLoading(false)
    }).catch((caught: unknown) => {
      if (!alive) return
      setEvidence(undefined)
      setEvidenceError(messageOf(caught))
      setEvidenceLoading(false)
    })
    return () => { alive = false }
  }, [source, projectId, load.status, reload, refreshKey])

  const accept = (updated: ProjectDto): void => {
    setLoad({ status: "ready", project: updated })
    onChanged?.(updated)
  }

  const saveOverview = async (): Promise<void> => {
    if (busy !== undefined || project === undefined || overview.status !== "ready") return
    if (source.updateDocumentContent === undefined || project.overviewDocumentId === undefined) {
      setNotice({ kind: "error", text: t("projectOverviewUnavailable") })
      return
    }
    setBusy("overview")
    setNotice(undefined)
    try {
      const updated = await source.updateDocumentContent({
        documentId: project.overviewDocumentId,
        baseContentRev: overview.contentRev,
        blocksJson: JSON.stringify(overview.blocks),
      })
      setOverview({
        status: "ready",
        contentRev: updated.contentRev,
        md: updated.md ?? overview.md,
        blocks: overview.blocks,
        savedBlocksKey: blocksKey(overview.blocks),
      })
      setNotice({ kind: "success", text: t("projectOverviewSaved") })
    } catch (error: unknown) {
      setNotice({ kind: "error", text: messageOf(error) })
    } finally {
      setBusy(undefined)
    }
  }

  const toggleArchive = async (): Promise<void> => {
    if (busy !== undefined || project === undefined) return
    setBusy("archive")
    setNotice(undefined)
    try {
      let updated: ProjectDto
      if (project.archivedAt !== undefined || project.status === "archived") {
        if (source.unarchiveProject === undefined) throw new Error(t("projectNoPort"))
        updated = await source.unarchiveProject({
          projectId: project.id,
          baseRev: project.rev,
          ...(project.status === "archived" ? { status: "planned" } : {}),
        })
      } else {
        if (source.archiveProject === undefined) throw new Error(t("projectNoPort"))
        updated = await source.archiveProject({ projectId: project.id, baseRev: project.rev })
      }
      accept(updated)
    } catch (error: unknown) {
      setNotice({ kind: "error", text: messageOf(error) })
    } finally {
      setBusy(undefined)
    }
  }

  const refreshMilestones = async (): Promise<void> => {
    if (source.listMilestones === undefined || project === undefined) return
    try {
      setMilestones(await source.listMilestones(project.id))
      setMilestoneError(undefined)
    } catch (error: unknown) {
      setMilestoneError(messageOf(error))
    }
  }

  const openMilestoneForm = (entry?: ProjectMilestoneDto): void => {
    setNotice(undefined)
    if (entry === undefined) {
      setMilestoneForm({ mode: "create", title: "", targetDate: "", blocks: [], rev: 0, contentRev: 0, savedBlocksKey: blocksKey([]) })
      return
    }
    setMilestoneForm({
      mode: "edit", id: entry.id, title: entry.title, targetDate: entry.targetDate ?? "",
      blocks: [], loadingEditor: true, rev: entry.rev, contentRev: entry.contentRev, savedBlocksKey: blocksKey([]),
    })
    const loadEditor = source.getMilestoneForEditor
    if (loadEditor === undefined) {
      setMilestoneForm(current => current?.id === entry.id ? { ...current, loadingEditor: false } : current)
      return
    }
    loadEditor(entry.id).then((editor) => {
      const blocks = parseBlocks(editor.blocksJson)
      setMilestoneForm(current => current === undefined || current.id !== entry.id
        ? current
        : { ...current, blocks, contentRev: editor.contentRev, savedBlocksKey: blocksKey(blocks), loadingEditor: false })
    }).catch((error: unknown) => {
      setNotice({ kind: "error", text: messageOf(error) })
      setMilestoneForm(current => current?.id === entry.id ? { ...current, loadingEditor: false } : current)
    })
  }

  const submitMilestone = async (): Promise<void> => {
    if (busy !== undefined || project === undefined || milestoneForm === undefined) return
    const title = milestoneForm.title.trim()
    if (title === "") {
      setNotice({ kind: "error", text: t("milestoneTitle") + " · " + t("projectRequired") })
      return
    }
    const targetDate = milestoneForm.targetDate === "" ? undefined : milestoneForm.targetDate
    setBusy("milestone")
    setNotice(undefined)
    try {
      if (milestoneForm.mode === "create") {
        if (source.createMilestone === undefined) throw new Error(t("milestoneUnavailable"))
        const created = await source.createMilestone({
          requestId: `milestone-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
          projectId: project.id,
          title,
          ...(targetDate === undefined ? {} : { targetDate }),
          ...(milestoneForm.blocks.length === 0 ? {} : { blocksJson: JSON.stringify(milestoneForm.blocks) }),
        })
        setMilestoneForm(undefined)
        setNotice({ kind: "success", text: t("milestoneCreated", { title: created.title }) })
      } else {
        if (milestoneForm.id === undefined || source.updateMilestone === undefined) throw new Error(t("milestoneUnavailable"))
        let updated = await source.updateMilestone({
          milestoneId: milestoneForm.id,
          baseRev: milestoneForm.rev,
          patch: {
            ...(title === milestones.find(entry => entry.id === milestoneForm.id)?.title ? {} : { title }),
            ...(targetDate === undefined && milestoneForm.targetDate === "" ? { targetDate: null } : { targetDate }),
          },
        })
        if (blocksKey(milestoneForm.blocks) !== milestoneForm.savedBlocksKey) {
          if (source.updateMilestoneContent === undefined) throw new Error(t("milestoneUnavailable"))
          try {
            updated = await source.updateMilestoneContent({
              milestoneId: updated.id,
              baseContentRev: milestoneForm.contentRev,
              blocksJson: JSON.stringify(milestoneForm.blocks),
            })
          } catch (error: unknown) {
            // Metadata may already be committed. Refresh both revisions before
            // retrying so the saved draft is not stuck on a stale baseRev.
            let committed = updated
            if (source.listMilestones !== undefined) {
              try {
                const latest = await source.listMilestones(project.id)
                setMilestones(latest)
                committed = latest.find(entry => entry.id === updated.id) ?? committed
              } catch {
                // Keep the metadata response; its revisions are newer than the draft's.
              }
            }
            setMilestoneForm(current => current === undefined || current.id !== committed.id
              ? current
              : {
                ...current,
                rev: committed.rev,
                contentRev: committed.contentRev,
                title: committed.title,
                targetDate: committed.targetDate ?? "",
                savedBlocksKey: current.savedBlocksKey,
              })
            throw error
          }
        }
        setMilestoneForm(undefined)
        setNotice({ kind: "success", text: t("milestoneUpdated", { title: updated.title }) })
      }
      await refreshMilestones()
    } catch (error: unknown) {
      setNotice({ kind: "error", text: messageOf(error) })
    } finally {
      setBusy(undefined)
    }
  }

  const deleteMilestone = async (entry: ProjectMilestoneDto): Promise<void> => {
    if (busy !== undefined || source.deleteMilestone === undefined) return
    setBusy("milestone")
    setNotice(undefined)
    try {
      await source.deleteMilestone({ milestoneId: entry.id, baseRev: entry.rev })
      setMilestoneForm(current => current?.id === entry.id ? undefined : current)
      setNotice({ kind: "success", text: t("milestoneDeleted", { title: entry.title }) })
      await refreshMilestones()
    } catch (error: unknown) {
      setNotice({ kind: "error", text: messageOf(error) })
    } finally {
      setBusy(undefined)
    }
  }

  const reorderMilestoneIds = async (ids: readonly string[]): Promise<void> => {
    if (busy !== undefined || source.reorderMilestones === undefined || project === undefined) return
    setBusy("milestone")
    setNotice(undefined)
    try {
      setMilestones(await source.reorderMilestones({ projectId: project.id, ids }))
    } catch (error: unknown) {
      setNotice({ kind: "error", text: messageOf(error) })
    } finally {
      setBusy(undefined)
    }
  }

  const moveMilestone = async (index: number, delta: -1 | 1): Promise<void> => {
    const target = index + delta
    if (target < 0 || target >= milestones.length) return
    const ids = milestones.map(entry => entry.id)
    const moved = ids[index]
    const swapped = ids[target]
    if (moved === undefined || swapped === undefined) return
    ids[index] = swapped
    ids[target] = moved
    await reorderMilestoneIds(ids)
  }

  const startMilestoneDrag = (event: ReactPointerEvent<HTMLButtonElement>, sourceId: string): void => {
    if (event.button !== 0 || busy !== undefined) return
    event.preventDefault()
    event.stopPropagation()
    const pointerId = event.pointerId
    const startY = event.clientY
    let active = false
    let targetId: string | null = null
    const targetAt = (clientY: number): string | null => {
      let best: string | null = null
      let distance = Number.POSITIVE_INFINITY
      for (const row of document.querySelectorAll<HTMLElement>("[data-milestone-id]")) {
        const id = row.getAttribute("data-milestone-id")
        if (id === null || id === sourceId) continue
        const rect = row.getBoundingClientRect()
        if (rect.height <= 0) continue
        const mid = rect.top + rect.height / 2
        const current = Math.abs(clientY - mid)
        if (current < distance) {
          distance = current
          best = id
        }
      }
      return best
    }
    const onMove = (move: PointerEvent): void => {
      if (move.pointerId !== pointerId) return
      if (!active) {
        if (Math.abs(move.clientY - startY) < 5) return
        active = true
      }
      move.preventDefault()
      targetId = targetAt(move.clientY)
    }
    const done = (): void => {
      window.removeEventListener("pointermove", onMove, true)
      window.removeEventListener("pointerup", up, true)
      window.removeEventListener("pointercancel", cancel, true)
    }
    const up = (pointer: PointerEvent): void => {
      if (pointer.pointerId !== pointerId) return
      done()
      if (!active || targetId === null) return
      const ids = milestones.map(entry => entry.id)
      const from = ids.indexOf(sourceId)
      const to = ids.indexOf(targetId)
      if (from < 0 || to < 0 || from === to) return
      const [moved] = ids.splice(from, 1)
      if (moved === undefined) return
      ids.splice(to, 0, moved)
      void reorderMilestoneIds(ids)
    }
    const cancel = (pointer: PointerEvent): void => {
      if (pointer.pointerId === pointerId) done()
    }
    window.addEventListener("pointermove", onMove, true)
    window.addEventListener("pointerup", up, true)
    window.addEventListener("pointercancel", cancel, true)
  }

  const refreshUpdates = async (): Promise<void> => {
    if (source.listUpdates === undefined || project === undefined) return
    try {
      setUpdates(await source.listUpdates(project.id))
      setUpdateError(undefined)
    } catch (error: unknown) {
      setUpdateError(messageOf(error))
    }
  }

  const refreshProject = async (): Promise<void> => {
    if (source.listProjects === undefined || project === undefined) return
    try {
      const list = await source.listProjects({ includeArchived: true })
      const found = list.find(entry => entry.id === project.id)
      if (found !== undefined) accept(found)
    } catch {
      // The write already succeeded; keep the current row until the next refresh.
    }
  }

  const openUpdateForm = (entry?: ProjectUpdateDto): void => {
    setNotice(undefined)
    if (entry === undefined) {
      setUpdateForm({ mode: "create", health: "on-track", blocks: [], rev: 0, contentRev: 0, savedHealth: "on-track", savedBlocksKey: blocksKey([]) })
      return
    }
    setUpdateForm({
      mode: "edit", id: entry.id, health: entry.health, blocks: [], loadingEditor: true,
      rev: entry.rev, contentRev: entry.contentRev, savedHealth: entry.health, savedBlocksKey: blocksKey([]),
    })
    const loadEditor = source.getUpdateForEditor
    if (loadEditor === undefined) {
      setUpdateForm(current => current?.id === entry.id ? { ...current, loadingEditor: false } : current)
      return
    }
    loadEditor(entry.id).then((editor) => {
      const blocks = parseBlocks(editor.blocksJson)
      setUpdateForm(current => current === undefined || current.id !== entry.id
        ? current
        : { ...current, blocks, contentRev: editor.contentRev, savedBlocksKey: blocksKey(blocks), loadingEditor: false })
    }).catch((error: unknown) => {
      setNotice({ kind: "error", text: messageOf(error) })
      setUpdateForm(current => current?.id === entry.id ? { ...current, loadingEditor: false } : current)
    })
  }

  const submitUpdate = async (): Promise<void> => {
    if (busy !== undefined || project === undefined || updateForm === undefined) return
    setBusy("update")
    setNotice(undefined)
    try {
      if (updateForm.mode === "create") {
        if (source.createUpdate === undefined) throw new Error(t("updateUnavailable"))
        await source.createUpdate({
          requestId: `update-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
          projectId: project.id,
          health: updateForm.health,
          ...(updateForm.blocks.length === 0 ? {} : { blocksJson: JSON.stringify(updateForm.blocks) }),
        })
        setUpdateForm(undefined)
        setNotice({ kind: "success", text: t("updateCreated") })
      } else {
        if (updateForm.id === undefined || source.updateUpdate === undefined) throw new Error(t("updateUnavailable"))
        const contentChanged = blocksKey(updateForm.blocks) !== updateForm.savedBlocksKey
        const healthChanged = updateForm.health !== updateForm.savedHealth
        if (!contentChanged && !healthChanged) {
          setUpdateForm(undefined)
          return
        }
        await source.updateUpdate({
          updateId: updateForm.id,
          baseRev: updateForm.rev,
          ...(healthChanged ? { health: updateForm.health } : {}),
          ...(contentChanged ? { baseContentRev: updateForm.contentRev, blocksJson: JSON.stringify(updateForm.blocks) } : {}),
        })
        setUpdateForm(undefined)
        setNotice({ kind: "success", text: t("updateUpdated") })
      }
      await refreshUpdates()
      await refreshProject()
    } catch (error: unknown) {
      setNotice({ kind: "error", text: messageOf(error) })
    } finally {
      setBusy(undefined)
    }
  }

  const removeUpdate = async (entry: ProjectUpdateDto): Promise<void> => {
    if (busy !== undefined || source.deleteUpdate === undefined) return
    setBusy("update")
    setNotice(undefined)
    try {
      await source.deleteUpdate({ updateId: entry.id, baseRev: entry.rev })
      setUpdateForm(current => current?.id === entry.id ? undefined : current)
      setNotice({ kind: "success", text: t("updateDeleted") })
      await refreshUpdates()
      await refreshProject()
    } catch (error: unknown) {
      setNotice({ kind: "error", text: messageOf(error) })
    } finally {
      setBusy(undefined)
    }
  }

  if (load.status !== "ready" || project === undefined) {
    return (
      <div className={css.root} data-matter-project-detail={projectId} data-state={load.status}>
        <IssueDetailTemplate
          title={projectId}
          state={load.status === "loading" ? "loading" : "error"}
          loading={<span>{t("loading")}</span>}
          error={(
            <span>
              {load.status === "error" ? load.message : t("loadFailed")}
              <button type="button" className={css.btn} onClick={() => { setReload(value => value + 1) }}>{t("retry")}</button>
            </span>
          )}
        />
      </div>
    )
  }

  const archived = project.archivedAt !== undefined || project.status === "archived"
  const progress = project.progress ?? EMPTY_PROGRESS
  const overviewDirty = overview.status === "ready" && blocksKey(overview.blocks) !== overview.savedBlocksKey
  const dirtyOverview = overviewDirty

  const milestoneAction = source.listMilestones !== undefined && !archived && milestoneForm === undefined
    ? (
      <button
        type="button"
        className={`${css.btn} ${css.btnCompact}`}
        disabled={busy !== undefined || source.createMilestone === undefined}
        onClick={() => { openMilestoneForm() }}
      >
        {t("milestoneAdd")}
      </button>
    )
    : undefined
  const overviewAction = overview.status === "ready"
    ? (
      <button
        type="button"
        className={`${css.btn} ${css.btnPrimary}`}
        disabled={busy !== undefined || archived || !dirtyOverview}
        onClick={() => { void saveOverview() }}
      >
        {busy === "overview" ? t("saving") : dirtyOverview ? t("save") : t("saved")}
      </button>
    )
    : undefined
  const updateAction = source.listUpdates !== undefined && !archived && updateForm === undefined
    ? (
      <button
        type="button"
        className={`${css.btn} ${css.btnCompact}`}
        disabled={busy !== undefined || source.createUpdate === undefined}
        onClick={() => { openUpdateForm() }}
      >
        {t("updateAdd")}
      </button>
    )
    : undefined

  const handleProjectChange = (updated: ProjectDto, saved: boolean): void => {
    accept(updated)
    if (saved) setNotice({ kind: "success", text: t("projectUpdated") })
  }

  const blocks: readonly ResolvedDetailBlock[] = [
    {
      id: "properties",
      title: t("detailTabProperties"),
      order: 5,
      attrs: { "data-project-attributes": "" },
      content: (
        <ProjectPropertiesBlock
          source={source}
          project={project}
          t={t}
          archived={archived}
          onProjectChange={handleProjectChange}
        />
      ),
    },
    {
      id: "progress",
      title: t("projectProgress"),
      order: 10,
      attrs: { "data-project-progress-block": "" },
      content: <ProgressBlock progress={progress} t={t} />,
    },
    {
      id: "milestones",
      title: `${t("milestones")} · ${String(milestones.length)}`,
      order: 20,
      attrs: { "data-project-milestones": "" },
      ...(milestoneAction === undefined ? {} : { action: milestoneAction }),
      content: (
        <>

  {milestoneError !== undefined
    ? (
      <div className={`${css.notice} ${css.noticeError}`} role="alert">
        <span>{milestoneError}</span>
        <button type="button" className={`${css.btn} ${css.btnCompact}`} onClick={() => { setMilestoneReload(value => value + 1) }}>{t("retry")}</button>
      </div>
    )
    : null}
  {source.listMilestones === undefined
    ? <p className={css.muted}>{t("milestoneUnavailable")}</p>
    : milestoneForm !== undefined
      ? (
        <div className={css.milestoneForm} data-milestone-form={milestoneForm.mode}>
          <h4 className={css.sectionTitle}>{milestoneForm.mode === "create" ? t("milestoneCreateTitle") : t("milestoneEditTitle")}</h4>
          <label className={css.field}>
            <span className={css.label}>{t("milestoneTitle")}</span>
            <input
              className={css.input}
              name="milestone-title"
              value={milestoneForm.title}
              disabled={busy !== undefined}
              onChange={(event) => { setMilestoneForm(current => current === undefined ? current : { ...current, title: event.target.value }) }}
            />
          </label>
          <label className={css.field}>
            <span className={css.label}>{t("milestoneTarget")}</span>
            <input
              type="date"
              className={css.input}
              name="milestone-target"
              value={milestoneForm.targetDate}
              disabled={busy !== undefined}
              onChange={(event) => { setMilestoneForm(current => current === undefined ? current : { ...current, targetDate: event.target.value }) }}
            />
          </label>
          <label className={css.field}>
            <span className={css.label}>{t("milestoneDescription")}</span>
            {milestoneForm.loadingEditor === true
              ? <p className={css.muted}>{t("loading")}</p>
              : (
                <div className={css.blockEditorWrap} data-milestone-editor>
                  <BlockBodyEditor
                    blocks={milestoneForm.blocks}
                    onChange={(next) => { setMilestoneForm(current => current === undefined ? current : { ...current, blocks: next }) }}
                    locale={t("editorLocale") === "en" ? "en" : "zh"}
                    editable={busy === undefined}
                    ariaLabel={t("milestoneDescription")}
                  />
                </div>
              )}
            {milestoneForm.loadingEditor === true || isEditableHostBlocks(milestoneForm.blocks)
              ? null
              : <p className={css.muted} role="status" data-milestone-unsupported>{t("editorUnsupportedBlocks")}</p>}
          </label>
          <div className={css.actions}>
            <button type="button" className={css.btn} disabled={busy !== undefined} onClick={() => { setMilestoneForm(undefined) }}>{t("milestoneCancel")}</button>
            <button
              type="button"
              className={`${css.btn} ${css.btnPrimary}`}
              disabled={busy !== undefined}
              onClick={() => { void submitMilestone() }}
            >
              {busy === "milestone" ? t("milestoneSaving") : t("milestoneSave")}
            </button>
          </div>
        </div>
      )
      : milestones.length === 0 && milestoneError === undefined
        ? <p className={css.muted}>{t("milestoneEmpty")}</p>
        : (
          <ol className={css.milestoneList} data-milestone-list>
            {milestones.map((entry, index) => {
              const percent = entry.progress.progress === null ? null : Math.round(entry.progress.progress * 100)
              return (
                <li key={entry.id} className={css.milestoneCard} data-milestone-id={entry.id} data-milestone-state={entry.state}>
                  <div className={css.milestoneTop}>
                    {!archived && source.reorderMilestones !== undefined && milestones.length > 1
                      ? (
                        <button
                          type="button"
                          className={`${css.btn} ${css.btnCompact} ${css.milestoneDrag}`}
                          aria-label={`${t("milestoneReorder")}: ${entry.title}`}
                          title={t("milestoneReorder")}
                          disabled={busy !== undefined}
                          onPointerDown={(event) => { startMilestoneDrag(event, entry.id) }}
                        >⋮⋮</button>
                      )
                      : null}
                    <h4 className={css.milestoneTitle}>{entry.title}</h4>
                    <div className={css.milestoneActions}>
                      {!archived && source.reorderMilestones !== undefined && milestones.length > 1
                        ? (
                          <>
                            <button type="button" className={`${css.btn} ${css.btnCompact}`} disabled={busy !== undefined || index === 0} aria-label={t("milestoneUp")} title={t("milestoneUp")} onClick={() => { void moveMilestone(index, -1) }}>↑</button>
                            <button type="button" className={`${css.btn} ${css.btnCompact}`} disabled={busy !== undefined || index === milestones.length - 1} aria-label={t("milestoneDown")} title={t("milestoneDown")} onClick={() => { void moveMilestone(index, 1) }}>↓</button>
                          </>
                        )
                        : null}
                      {!archived && source.updateMilestone !== undefined
                        ? <button type="button" className={`${css.btn} ${css.btnCompact}`} disabled={busy !== undefined} onClick={() => { openMilestoneForm(entry) }}>{t("milestoneEdit")}</button>
                        : null}
                      {!archived && source.deleteMilestone !== undefined
                        ? <button type="button" className={`${css.btn} ${css.btnCompact} ${css.btnDanger}`} disabled={busy !== undefined} onClick={() => { void deleteMilestone(entry) }}>{t("milestoneDelete")}</button>
                        : null}
                    </div>
                  </div>
                  <div className={css.milestoneMeta}>
                    <span className={css.milestoneState} data-state={entry.state}>{t(`milestoneState_${entry.state}`)}</span>
                    <span>{entry.targetDate ?? t("milestoneNoTarget")}</span>
                    <span data-milestone-progress>
                      {percent === null
                        ? t("milestoneNoWork")
                        : `${String(percent)}% · ${String(entry.progress.completed)}/${String(entry.progress.scope)}`}
                    </span>
                  </div>
                  {percent === null ? null : (
                    <div className={css.milestoneMeter} role="progressbar" aria-label={entry.title} aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
                      <div className={css.milestoneMeterFill} style={{ width: `${String(percent)}%` }} />
                    </div>
                  )}
                  {entry.md !== undefined && entry.md.trim() !== ""
                    ? <p className={css.milestoneBody}>{entry.md.replace(/^#{1,6}\s+/gm, "").replace(/\*\*/g, "")}</p>
                    : null}
                </li>
              )
            })}
          </ol>
        )}
        </>
      ),
    },
    {
      id: "overview",
      title: t("projectOverview"),
      order: 30,
      attrs: { "data-project-overview-editor": "" },
      ...(overviewAction === undefined ? {} : { action: overviewAction }),
      content: (
        <>

  {overview.status === "none"
    ? <p className={css.muted}>{t("projectOverviewUnavailable")}</p>
    : overview.status === "loading"
      ? <p className={css.muted}>{t("loading")}</p>
      : overview.status === "error"
        ? (
          <div className={`${css.notice} ${css.noticeError}`} role="alert">
            <span>{t("projectOverviewUnavailable")}：{overview.message}</span>
            <button type="button" className={css.btn} onClick={() => { setReload(value => value + 1) }}>{t("retry")}</button>
          </div>
        )
        : (
          <>
            <div
              className={css.blockEditorWrap}
              data-project-overview-editor=""
              {...(isEditableHostBlocks(overview.blocks) ? {} : { "data-overview-readonly": "true" })}
            >
              <BlockBodyEditor
                blocks={overview.blocks}
                onChange={(next) => {
                  setOverview(current => current.status === "ready" ? { ...current, blocks: next } : current)
                }}
                locale={t("editorLocale") === "en" ? "en" : "zh"}
                editable={busy === undefined && !archived}
                ariaLabel={t("projectOverview")}
              />
            </div>
            {isEditableHostBlocks(overview.blocks)
              ? null
              : <p className={css.muted} role="status" data-overview-unsupported>{t("editorUnsupportedBlocks")}</p>}
            <span className={css.overviewStatus}>
              {t("projectOverviewRevHint").replace("{rev}", String(overview.contentRev))}
            </span>
          </>
        )}
        </>
      ),
    },
    {
      id: "updates",
      title: `${t("updates")} · ${String(updates.length)}`,
      order: 40,
      attrs: { "data-project-updates": "" },
      ...(updateAction === undefined ? {} : { action: updateAction }),
      content: (
        <>

  {project.healthStale === true
    ? <p data-project-health-stale><span className={css.staleBadge}>{t("projectHealthStale")}</span></p>
    : null}
  {updateError !== undefined
    ? (
      <div className={`${css.notice} ${css.noticeError}`} role="alert">
        <span>{updateError}</span>
        <button type="button" className={`${css.btn} ${css.btnCompact}`} onClick={() => { setUpdateReload(value => value + 1) }}>{t("retry")}</button>
      </div>
    )
    : null}
  {source.listUpdates === undefined
    ? <p className={css.muted}>{t("updateUnavailable")}</p>
    : updateForm !== undefined
      ? (
        <div className={css.milestoneForm} data-update-form={updateForm.mode}>
          <h4 className={css.sectionTitle}>{updateForm.mode === "create" ? t("updateAdd") : t("updateEditTitle")}</h4>
          <label className={css.field}>
            <span className={css.label}>{t("updateHealth")}</span>
            <select
              className={css.select}
              name="update-health"
              value={updateForm.health}
              disabled={busy !== undefined}
              onChange={(event) => { setUpdateForm(current => current === undefined ? current : { ...current, health: event.target.value }) }}
            >
              {["on-track", "at-risk", "off-track"].map(health => (
                <option key={health} value={health}>{t(`health_${health}`)}</option>
              ))}
            </select>
          </label>
          <label className={css.field}>
            <span className={css.label}>{t("updateBody")}</span>
            {updateForm.loadingEditor === true
              ? <p className={css.muted}>{t("loading")}</p>
              : (
                <div className={css.blockEditorWrap} data-update-editor>
                  <BlockBodyEditor
                    blocks={updateForm.blocks}
                    onChange={(next) => { setUpdateForm(current => current === undefined ? current : { ...current, blocks: next }) }}
                    locale={t("editorLocale") === "en" ? "en" : "zh"}
                    editable={busy === undefined}
                    ariaLabel={t("updateBody")}
                  />
                </div>
              )}
            {updateForm.loadingEditor === true || isEditableHostBlocks(updateForm.blocks)
              ? null
              : <p className={css.muted} role="status" data-update-unsupported>{t("editorUnsupportedBlocks")}</p>}
          </label>
          <div className={css.actions}>
            <button type="button" className={css.btn} disabled={busy !== undefined} onClick={() => { setUpdateForm(undefined) }}>{t("milestoneCancel")}</button>
            <button
              type="button"
              className={`${css.btn} ${css.btnPrimary}`}
              disabled={busy !== undefined || (updateForm.mode === "edit" && blocksKey(updateForm.blocks) === updateForm.savedBlocksKey && updateForm.health === updateForm.savedHealth)}
              onClick={() => { void submitUpdate() }}
            >
              {busy === "update" ? t("updateSaving") : updateForm.mode === "create" ? t("updatePublish") : t("save")}
            </button>
          </div>
        </div>
      )
      : updates.length === 0 && updateError === undefined
        ? <p className={css.muted}>{t("updateEmpty")}</p>
        : (
          <>
          {updates.length > 1
            ? (
              <div data-health-trend>
                <span className={css.label}>{t("healthTrend")}</span>
                <ul className={css.healthTrend}>
                  {[...updates].reverse().map(entry => (
                    <li key={entry.id} data-health-point={entry.health}>
                      {new Date(entry.createdAt).toISOString().slice(0, 10)} · {t(`health_${entry.health}`)}
                    </li>
                  ))}
                </ul>
              </div>
            )
            : null}
          <ol className={css.milestoneList} data-update-list>
            {updates.map(entry => {
              const percent = entry.snapshot.progress === null ? null : Math.round(entry.snapshot.progress * 100)
              return (
                <li key={entry.id} className={`${css.milestoneCard} ${css.updateCard}`} data-update-id={entry.id} data-update-health={entry.health}>
                  <div className={css.milestoneTop}>
                    <h4 className={css.milestoneTitle}>{new Date(entry.createdAt).toISOString().slice(0, 10)} · {t(`health_${entry.health}`)}</h4>
                    <div className={css.milestoneActions}>
                      {!archived && source.updateUpdate !== undefined
                        ? <button type="button" className={`${css.btn} ${css.btnCompact}`} disabled={busy !== undefined} onClick={() => { openUpdateForm(entry) }}>{t("updateEdit")}</button>
                        : null}
                      {!archived && source.deleteUpdate !== undefined
                        ? <button type="button" className={`${css.btn} ${css.btnCompact} ${css.btnDanger}`} disabled={busy !== undefined} onClick={() => { void removeUpdate(entry) }}>{t("updateDelete")}</button>
                        : null}
                    </div>
                  </div>
                  <div className={css.milestoneMeta}>
                    <span className={css.milestoneState} data-state={entry.health === "on-track" ? "done" : entry.health === "off-track" ? "overdue" : "open"}>{t(`health_${entry.health}`)}</span>
                    <span data-update-snapshot>
                      {percent === null
                        ? t("milestoneNoWork")
                        : `${String(percent)}% · ${String(entry.snapshot.counts.completed)}/${String(entry.snapshot.counts.scope)}`}
                    </span>
                  </div>
                  {entry.md !== undefined && entry.md.trim() !== ""
                    ? <p className={css.milestoneBody}>{entry.md.replace(/^#{1,6}\s+/gm, "").replace(/\*\*/g, "")}</p>
                    : null}
                  {entry.diff === undefined
                    ? null
                    : (
                      <p className={css.diffLine} data-update-diff>
                        {t("updateDiffLabel")}：{diffSummaryText(entry.diff, t)}
                      </p>
                    )}
                  <p className={css.overviewStatus}>{t("updateSnapshotStaleHint")}</p>
                </li>
              )
            })}
          </ol>
          </>
        )}
        </>
      ),
    },
    {
      id: "activity",
      title: t("projectActivity"),
      order: 50,
      attrs: { "data-project-activity": "" },
      content: (
        <>
          {activityError !== undefined
            ? (
              <div className={`${css.notice} ${css.noticeError}`} role="alert">
                <span>{activityError}</span>
                <button type="button" className={`${css.btn} ${css.btnCompact}`} onClick={() => { setReload(value => value + 1) }}>{t("retry")}</button>
              </div>
            )
            : null}
          {source.listProjectActivity === undefined
            ? <p className={css.muted}>{t("projectActivityUnavailable")}</p>
            : activity.length === 0 && activityError === undefined
              ? <p className={css.muted}>{t("projectActivityEmpty")}</p>
              : (
                <>
                  <ol className={css.activityList} data-project-activity-list>
                    {activity.map(entry => (
                      <li key={entry.id} className={css.activityRow} data-activity-event={entry.eventType}>
                        <span className={css.activityEvent}>{projectActivityEventLabel(t, entry.eventType)}</span>
                        <span className={css.activityMeta}>{entry.actorId} · {activityTime(entry.at)}</span>
                      </li>
                    ))}
                  </ol>
                  {activityNextBeforeSeq === undefined
                    ? null
                    : (
                      <button
                        type="button"
                        className={`${css.btn} ${css.btnCompact}`}
                        data-project-activity-more
                        disabled={activityMoreBusy}
                        onClick={() => { void loadMoreActivity() }}
                      >
                        {activityMoreBusy ? t("loading") : t("projectActivityLoadMore")}
                      </button>
                    )}
                </>
              )}
        </>
      ),
    },
    {
      id: "documents",
      title: t("projectDocuments"),
      order: 60,
      attrs: { "data-project-documents": "" },
      content: (
        <>
          {source.listDocuments === undefined
            ? <p className={css.muted}>{t("projectOverviewUnavailable")}</p>
            : documents.length === 0
              ? <p className={css.muted}>{t("projectDocumentsEmpty")}</p>
              : (
                <ul className={css.docList} data-project-doc-list>
                  {documents.map(doc => (
                    <li key={doc.id} className={css.docRow} data-document-id={doc.id}>
                      <span>{doc.title}</span>
                      <span className={css.docMeta}>{doc.source} · {doc.kind} · {doc.id}</span>
                    </li>
                  ))}
                </ul>
              )}
          <div className={css.linkSection} data-project-links>
            <span className={css.label}>{t("projectLinks")}</span>
            {source.listProjectLinks === undefined
              ? <p className={css.muted}>{t("evidenceUnavailable")}</p>
              : links.length === 0
                ? <p className={css.muted}>{t("projectLinksEmpty")}</p>
                : (
                  <ul className={css.docList}>
                    {links.map(link => (
                      <li key={link.id} className={css.docRow} data-project-link-id={link.id}>
                        <a href={link.url} target="_blank" rel="noreferrer">{link.label ?? link.url}</a>
                        <span className={css.docMeta}>{link.provider}/{link.kind}</span>
                      </li>
                    ))}
                  </ul>
                )}
            {!archived && source.addProjectLink !== undefined
              ? (
                <div className={css.linkForm}>
                  <input
                    className={css.input}
                    name="project-link-url"
                    aria-label={t("projectLinkUrl")}
                    placeholder={t("projectLinkUrlPlaceholder")}
                    value={linkUrl}
                    disabled={linkBusy}
                    onChange={(event) => { setLinkUrl(event.target.value) }}
                  />
                  <button
                    type="button"
                    className={`${css.btn} ${css.btnCompact}`}
                    disabled={linkBusy || linkUrl.trim() === ""}
                    onClick={() => { void addLink() }}
                  >
                    {linkBusy ? t("saving") : t("projectLinkAdd")}
                  </button>
                </div>
              )
              : null}
          </div>
        </>
      ),
    },
    {
      id: "evidence",
      title: t("projectEvidence"),
      order: 65,
      attrs: { "data-project-evidence": "" },
      content: (
        <>
          {evidenceError !== undefined
            ? (
              <div className={`${css.notice} ${css.noticeError}`} role="alert">
                <span>{evidenceError}</span>
                <button type="button" className={`${css.btn} ${css.btnCompact}`} onClick={() => { setReload(value => value + 1) }}>{t("retry")}</button>
              </div>
            )
            : null}
          {source.list === undefined
            ? <p className={css.muted}>{t("evidenceUnavailable")}</p>
            : evidenceLoading
              ? <p className={css.muted}>{t("loading")}</p>
              : evidence === undefined
                ? <p className={css.muted}>{t("evidenceUnavailable")}</p>
                : (
                  <div className={css.stack}>
                    <p className={css.muted} data-evidence-workspace>
                      {t("projectWorkspace")}: {project.dshWorkspaceId === undefined
                        ? t("noValue")
                        : source.openWorkspaceHub === undefined
                          ? project.dshWorkspaceId
                          : (
                            <button
                              type="button"
                              className={`${css.btn} ${css.btnCompact}`}
                              data-project-workspace-link={project.dshWorkspaceId}
                              title={t("openWorkspaceHub")}
                              onClick={() => { source.openWorkspaceHub?.(project.dshWorkspaceId) }}
                            >
                              {project.dshWorkspaceId} · {t("openWorkspaceHub")}
                            </button>
                          )}
                    </p>
                    {evidence.partialUnreadable
                      ? <p className={css.muted} data-evidence-partial>{t("evidencePartialUnreadable")}</p>
                      : null}
                    <div data-evidence-gaps>
                      <span className={css.label}>{t("evidenceDeliverableGaps")}</span>
                      {evidence.missingDeliverable.length === 0
                        ? <p className={css.muted} data-evidence-no-gaps>{t("evidenceNoGaps")}</p>
                        : (
                          <ul className={css.docList}>
                            {evidence.missingDeliverable.slice(0, 8).map(issue => (
                              <li key={issue.id} className={css.docRow} data-evidence-gap={issue.id}>
                                <span>{issue.id} · {issue.title}</span>
                                <span className={css.docMeta}>{t(`status_${issue.status}`)}</span>
                              </li>
                            ))}
                          </ul>
                        )}
                    </div>
                    <div data-evidence-roles>
                      <span className={css.label}>{t("evidenceLinksByRole")}</span>
                      <p className={css.muted}>
                        {Object.keys(evidence.linksByRole).length === 0
                          ? t("noValue")
                          : Object.entries(evidence.linksByRole).map(([role, count]) => `${role} ×${String(count)}`).join(" · ")}
                      </p>
                    </div>
                    <div data-evidence-prs>
                      <span className={css.label}>{t("evidencePullRequests")}</span>
                      {evidence.pullRequestsUnavailable
                        ? <p className={css.muted} data-evidence-prs-unavailable>{t("evidencePullRequestsUnavailable")}</p>
                        : evidence.pullRequests.length === 0
                          ? <p className={css.muted} data-evidence-prs-empty>{t("evidenceNoPullRequests")}</p>
                          : (
                            <ul className={css.docList}>
                              {evidence.pullRequests.slice(0, 6).map(pull => (
                                <li key={`${pull.issueId}:${pull.provider}:${pull.externalId}`} className={css.docRow} data-evidence-pr={pull.externalId}>
                                  {pull.url === undefined
                                    ? <span>{pull.provider} {pull.kind} · {pull.externalId}</span>
                                    : <a href={pull.url} target="_blank" rel="noreferrer">{pull.provider} {pull.kind} · {pull.externalId}</a>}
                                  <span className={css.docMeta}>{pull.issueId}</span>
                                </li>
                              ))}
                            </ul>
                          )}
                    </div>
                    <div data-evidence-sessions>
                      <span className={css.label}>{t("evidenceSessions")}</span>
                      {evidence.sessionsUnavailable && evidence.sessions.length === 0
                        ? <p className={css.muted} data-evidence-sessions-unavailable>{t("evidenceSessionsUnavailable")}</p>
                        : evidence.sessions.length === 0
                          ? <p className={css.muted}>{t("evidenceNoSessions")}</p>
                          : (
                            <ul className={css.docList}>
                              {evidence.sessions.slice(0, 6).map(session => (
                                <li key={`${session.issueId}:${session.sessionId}`} className={css.docRow} data-evidence-session={session.sessionId}>
                                  <span>{session.title ?? session.sessionId}</span>
                                  <span className={css.docMeta}>{session.issueId}</span>
                                </li>
                              ))}
                            </ul>
                          )}
                    </div>
                    <div data-evidence-todos>
                      <span className={css.label}>{t("evidenceTodos")}</span>
                      {evidence.todosUnavailable
                        ? <p className={css.muted} data-evidence-todos-unavailable>{t("evidenceTodosUnavailable")}</p>
                        : evidence.todos.length === 0
                          ? <p className={css.muted} data-evidence-todos-empty>{t("evidenceNoTodos")}</p>
                          : (
                            <ul className={css.docList}>
                              {evidence.todos.slice(0, 8).map(todo => (
                                <li key={todo.key} className={css.docRow} data-evidence-todo={todo.key}>
                                  <span>{todo.title}</span>
                                  <span className={css.docMeta}>{timelineStatusLabel(t, todo.status)} · {todo.issueId}</span>
                                </li>
                              ))}
                            </ul>
                          )}
                    </div>
                  </div>
                )}
        </>
      ),
    },
  ]

  return (
    <div className={css.root} data-matter-project-detail={projectId} data-state="ready" data-archived={archived ? "true" : "false"}>
      <div className={detailCss.scroll} ref={width.scrollRef}>
        <div className={detailCss.column} style={props.embedded === true ? undefined : width.columnStyle} data-matter-detail-column="">
          <IssueDetailTemplate
            leading={(
              <span className={css.headerLeading}>
                <ProjectIconPicker
                  source={source}
                  project={project}
                  t={t}
                  archived={archived}
                  onProjectChange={handleProjectChange}
                />
              </span>
            )}
            title={archived || source.updateProject === undefined
              ? project.title
              : (
                <IssueTitle
                  value={project.title}
                  t={t}
                  onSave={async (title) => {
                    const updateProject = source.updateProject
                    if (updateProject === undefined) throw new Error(t("projectNoPort"))
                    const updated = await updateProject.call(source, { projectId: project.id, baseRev: project.rev, patch: { title } })
                    accept(updated)
                    setNotice({ kind: "success", text: t("projectUpdated") })
                  }}
                />
              )}
            meta={(
              <>
                {project.key} · {t(`projectStatus_${project.status}`)}
                <ProjectSummaryInline
                  source={source}
                  project={project}
                  t={t}
                  archived={archived}
                  onProjectChange={handleProjectChange}
                />
                {project.healthStale === true
                  ? <span className={css.headerStale} data-project-header-health-stale>{t("projectHealthStale")}</span>
                  : null}
              </>
            )}
            body={(
          <div className={css.stack}>
            {archived ? <p className={`${css.notice} ${css.readonlyNotice}`} role="status">{t("projectArchivedNotice")}</p> : null}
            {notice !== undefined
              ? (
                <p className={`${css.notice} ${notice.kind === "error" ? css.noticeError : css.noticeSuccess}`} role={notice.kind === "error" ? "alert" : "status"}>
                  {notice.text}
                </p>
              )
              : null}
            <div className={css.pageTabs} role="tablist" aria-label={t("projectIssueViews")}>
              <button
                type="button"
                role="tab"
                aria-selected={pageTab === "overview"}
                className={css.pageTab}
                data-project-page-tab="overview"
                onClick={() => { setPageTab("overview") }}
              >
                {t("projectTabOverview")}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={pageTab === "issues"}
                className={css.pageTab}
                data-project-page-tab="issues"
                onClick={() => { setPageTab("issues") }}
              >
                {t("projectTabIssues")}
              </button>
            </div>
            {pageTab === "overview"
              ? <DetailDisplayController blocks={blocks} t={t} storageKey={PROJECT_DETAIL_VIEWS_STORAGE_KEY} />
              : (
                <ProjectIssueTabs
                  source={source}
                  t={t}
                  projectId={project.id}
                  archived={archived}
                  {...(onOpenIssue === undefined ? {} : { onOpenIssue })}
                />
              )}
          </div>
        )}
      />
        </div>
      </div>
    </div>
  )
}
