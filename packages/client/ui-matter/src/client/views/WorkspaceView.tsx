/**
 * Matter workspace tab body: header with section tabs, the saved-view list/board
 * toolbar, and empty states for the sections without a body yet.
 *
 * The workspace lives in a right-sidebar page tab. Saved views hold the shape,
 * grouping, sorting, completed policy, properties, filters and search text; the
 * list data arrives through a source port so this view can be rendered with the
 * Remote adapter or the sample source.
 *
 * @module @matter/ui-matter/client/views/WorkspaceView
 */

import { useEffect, useState, type ReactNode } from "react"
import { ArrowUpRight, Copy, Link as LinkIcon, Trash2 } from "lucide-react"
import { Capsule, PersonAvatar, PriorityCapsuleIcon } from "../components/Capsule.tsx"
import { useLabelCatalog } from "../components/useLabelCatalog.ts"
import { catalogLabelHex } from "../label-catalog.ts"
import type {
  DocumentDto,
  IssueDto,
  MatterIssueSource,
  ProjectDto,
  TeamDto,
  MatterSection,
  MatterSourceKind,
} from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import {
  applyIssueView,
  countIssues,
  groupIssuesBy,
  priorityLabelKey,
  sortIssues,
  statusLabelKey,
  typeLabelKey,
  type IssueGroup,
} from "../domain/index.ts"
import {
  EMPTY_FILTER,
  addView,
  deleteView,
  isDisplayDefault,
  loadViewState,
  patchView,
  renameView,
  resetDisplay,
  saveViewState,
  selectView,
  setDefaultIssueView,
  updateActiveView,
  type DisplayProperties,
  type IssueGroupBy,
  type IssueViewConfig,
  type IssueViewState,
} from "../views.ts"
import { ListTemplate, type TemplateGroup, type TemplateListState, type TemplateRow } from "../templates/index.ts"
import { ContextMenu } from "./ContextMenu.tsx"
import { DeleteIssueDialog } from "./DeleteIssueDialog.tsx"
import { copyText, issueLink } from "./issue-actions.ts"
import { ListToolbar } from "./ListToolbar.tsx"
import { FilterPanel } from "./FilterPanel.tsx"
import { DisplayPanel } from "./DisplayPanel.tsx"
import { TimelineView } from "./TimelineView.tsx"
import { issueMilestoneMarkers, issueTimelineGroups, issueTimelineUnscheduled } from "./issue-timeline.tsx"
import { dateRange } from "../timeline-model.ts"
import { IssueCreateDialog } from "./IssueCreateDialog.tsx"
import { emitIssueViewsChange, subscribeIssueViewsChange } from "./rail-sync.ts"
import { BoardView, type BoardColumnModel } from "./BoardView.tsx"
import { ProjectsSection } from "./ProjectsSection.tsx"
import { DocumentsSection } from "./DocumentsSection.tsx"
import { EmptySectionIcon, PriorityIcon, StatusIcon } from "./icons.tsx"
import { MembersSection } from "./MembersSection.tsx"
import { TeamsSection } from "./TeamsSection.tsx"
import css from "./workspace.module.css"

/** Sections in display order. */
export const MATTER_SECTIONS: readonly { readonly id: MatterSection; readonly labelKey: string }[] = [
  { id: "projects", labelKey: "tab_projects" },
  { id: "issues", labelKey: "tab_issues" },
  { id: "docs", labelKey: "tab_docs" },
  { id: "teams", labelKey: "tab_teams" },
  { id: "deliverables", labelKey: "tab_deliverables" },
  { id: "members", labelKey: "tab_members" },
]

/** Body copy for the sections that only show an empty state for now. */
export const EMPTY_SECTION_BODY: Partial<Record<MatterSection, string>> = {
  projects: "empty_projects_body",
  docs: "empty_docs_body",
  deliverables: "empty_deliverables_body",
  members: "empty_members_body",
}

/** Props the workspace tab body receives. */
export interface WorkspaceViewProps {
  /** Read source for work items. */
  readonly source: MatterIssueSource
  /** Whether the source is the Remote adapter or the built-in sample. */
  readonly sourceKind: MatterSourceKind
  /** Dictionary lookup. */
  readonly t: Translate
  /** Open one work item's detail tab in the right sidebar. */
  readonly onOpenIssue: (issue: IssueDto) => void
  /** Render one fixed section without section tabs (central panels). */
  readonly fixedSection?: MatterSection
  /** Optional header title key; defaults to the workspace title. */
  readonly titleKey?: string
  /** Optional header intro key; defaults to the workspace intro. */
  readonly introKey?: string
  /** Optional controls placed at the end of the header row. */
  readonly headerActions?: ReactNode
  /** Open one project from the projects list into the detail rail. */
  readonly onOpenProject?: (project: ProjectDto) => void
  /** Open one document from the documents list into the full-page detail. */
  readonly onOpenDocument?: (document: DocumentDto) => void
  /** Open the full-page document create view from the documents list. */
  readonly onCreateDocument?: () => void
  /** Selected document id highlighted in the documents list. */
  readonly selectedDocumentId?: string
  /** Bump to refresh the documents list after a detail write. */
  readonly documentsRefreshKey?: number
  /** Selected project id highlighted in the projects list. */
  readonly selectedProjectId?: string
  /** Bump to refresh the project list after a detail write. */
  readonly projectsRefreshKey?: number
  /** Include archived projects in the projects list. */
  readonly includeArchivedProjects?: boolean
  /** Bump to refresh the issues list after an external write such as delete. */
  readonly refreshKey?: number
  /** Open one team from the teams list into its detail page. */
  readonly onOpenTeam?: (team: TeamDto) => void
  /** Selected team id highlighted in the teams list. */
  readonly selectedTeamId?: string
  /** Bump to refresh the teams list after a detail write. */
  readonly teamsRefreshKey?: number
}

/** Load state of the work-item list. */
type Load =
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly message: string }
  | { readonly status: "ready"; readonly issues: readonly IssueDto[] }

/**
 * Status dot for board cards and the detail header.
 * @param props - status value.
 * @returns the dot.
 */
export function StatusDot({ status }: { readonly status: string }): ReactNode {
  return <span className={css.dot} data-status={status} aria-hidden="true" />
}

/** Cache full date formatters per UI language. */
const fullDateFormatters = new Map<string, Intl.DateTimeFormat>()

/** Resolve the UI date locale from the active dictionary. */
function dateLocale(t: Translate): string {
  return t("editorLocale") === "en" ? "en-US" : "zh-CN"
}

/** Format a timestamp as a compact M/D label, e.g. 8/12 or 12/15. */
function formatShortDate(ms: number): string {
  if (!Number.isFinite(ms)) return ""
  const date = new Date(ms)
  return `${String(date.getMonth() + 1)}/${String(date.getDate())}`
}

/** Format the full timestamp for the hover title. */
function formatFullDate(ms: number, t: Translate): string {
  if (!Number.isFinite(ms)) return ""
  const locale = dateLocale(t)
  let formatter = fullDateFormatters.get(locale)
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat(locale, {
      year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
    })
    fullDateFormatters.set(locale, formatter)
  }
  return formatter.format(new Date(ms))
}

/** Build one list-template row from a work item (priority, id, status, title). */
function rowOf(issue: IssueDto, t: Translate, properties: DisplayProperties): TemplateRow {
  const labels = issue.labels ?? []
  const shownLabels = labels.slice(0, 2)
  const moreLabels = labels.length - shownLabels.length
  const blankTitle = issue.title.trim() === ""
  const trailing: ReactNode[] = []
  if (properties.labels) {
    for (const label of shownLabels) {
      trailing.push(
        <span key={`label:${label}`} className={css.labelChip} title={label}>
          <span className={css.labelDot} style={{ background: catalogLabelHex(label) }} aria-hidden="true" />
          <span className={css.labelText}>{label}</span>
        </span>,
      )
    }
    if (moreLabels > 0) {
      trailing.push(<span key="label-more" className={css.labelMore}>+{moreLabels}</span>)
    }
  }
  const assignees = issue.assignees ?? []
  if (assignees.length > 0) {
    trailing.push(
      <span key="assignees" className={css.assignees}>
        {assignees.slice(0, 2).map((name) => <PersonAvatar key={name} name={name} />)}
        {assignees.length > 2 ? <span className={css.assigneeMore}>+{assignees.length - 2}</span> : null}
      </span>,
    )
  }
  if (properties.due && issue.dueDate !== undefined) {
    trailing.push(
      <span key="due" className={css.dueDate} title={`${t("field_due")}: ${issue.dueDate}`}>{issue.dueDate}</span>,
    )
  }
  if (properties.type) {
    trailing.push(<Capsule key="type" label={t(typeLabelKey(issue.issueType))} />)
  }
  if (properties.created) {
    trailing.push(
      <span
        key="created"
        className={css.timestamp}
        data-issue-time="created"
        title={`${t("field_created")}: ${formatFullDate(issue.createdAt, t)}`}
      >
        {formatShortDate(issue.createdAt)}
      </span>,
    )
  }
  if (properties.updated) {
    trailing.push(
      <span
        key="updated"
        className={css.timestamp}
        data-issue-time="updated"
        title={`${t("field_updated")}: ${formatFullDate(issue.updatedAt, t)}`}
      >
        {formatShortDate(issue.updatedAt)}
      </span>,
    )
  }
  return {
    key: issue.id,
    leading: (
      <>
        <span
          className={css.priorityMark}
          data-priority={issue.priority ?? "none"}
          title={t(priorityLabelKey(issue.priority))}
        >
          <PriorityIcon priority={issue.priority} />
        </span>
        <span className={css.issueId}>{issue.id}</span>
        <span className={css.statusMark} data-status={issue.status} title={t(statusLabelKey(issue.status))}>
          <StatusIcon status={issue.status} />
        </span>
      </>
    ),
    title: blankTitle ? <span className={css.untitledTitle}>{t("untitledIssue")}</span> : issue.title,
    ...(trailing.length === 0 ? {} : { trailing: <>{trailing}</> }),
  }
}

/** Icon for a group header, following the view's grouping field. */
function GroupMark({ groupBy, value }: { readonly groupBy: IssueGroupBy; readonly value: string }): ReactNode {
  if (groupBy === "status") {
    return (
      <span className={css.statusMark} data-status={value}>
        <StatusIcon status={value} />
      </span>
    )
  }
  if (groupBy === "priority") {
    return (
      <span className={css.priorityMark} data-priority={value}>
        <PriorityIcon priority={value} />
      </span>
    )
  }
  if (groupBy === "type") return <span className={css.typeMark} aria-hidden="true" />
  return null
}

/** Localized label for a group key. */
function groupLabel(groupBy: IssueGroupBy, key: string, t: Translate): string {
  if (groupBy === "status") return t(statusLabelKey(key))
  if (groupBy === "priority") return t(priorityLabelKey(key))
  if (groupBy === "type") return t(typeLabelKey(key))
  return t("groupAll")
}

/** Centered error with a retry action. */
function ErrorBox(props: {
  readonly t: Translate
  readonly onRetry: () => void
  readonly message?: string
}): ReactNode {
  const { t, onRetry, message } = props
  return (
    <div className={css.stateBox}>
      <span>{t("loadFailed")}</span>
      {message === undefined ? null : <span className={css.stateHint}>{message}</span>}
      <button type="button" className={css.retry} onClick={onRetry}>{t("retry")}</button>
    </div>
  )
}

/** Empty-list message. */
function EmptyBox({ t }: { readonly t: Translate }): ReactNode {
  return (
    <>
      <span className={css.emptyIcon} aria-hidden="true"><EmptySectionIcon /></span>
      <span className={css.emptyTitle}>{t("emptyIssuesTitle")}</span>
      <span className={css.stateHint}>{t("emptyIssuesBody")}</span>
    </>
  )
}

/** Empty filtered result with a local way back to the full list. */
function NoMatchesBox(props: { readonly t: Translate; readonly onClear: () => void }): ReactNode {
  const { t, onClear } = props
  return (
    <>
      <span className={css.emptyIcon} aria-hidden="true"><EmptySectionIcon /></span>
      <span className={css.emptyTitle}>{t("noMatchesTitle")}</span>
      <span className={css.stateHint}>{t("noMatchesBody")}</span>
      <button type="button" className={css.retry} onClick={onClear}>{t("clearIssueFilters")}</button>
    </>
  )
}

/** Placeholder rows shown while the list read is in flight. */
function ListSkeleton({ label, rows = 5 }: { readonly label: string; readonly rows?: number }): ReactNode {
  const widths = [42, 56, 34, 48, 38]
  return (
    <div className={css.skeleton} role="status" aria-busy="true">
      <span className={css.srOnly}>{label}</span>
      {Array.from({ length: rows }, (_, index) => (
        <div className={css.skeletonRow} key={index} aria-hidden="true">
          <span className={css.skeletonMark} />
          <span className={css.skeletonId} />
          <span className={css.skeletonMark} />
          <span className={css.skeletonTitle} style={{ width: `${String(widths[index % widths.length])}%` }} />
          <span className={css.skeletonMeta} />
        </div>
      ))}
    </div>
  )
}

/** Work-items section: toolbar plus list or board, with loading/empty/error. */
function IssuesSection(props: {
  readonly load: Load
  readonly viewState: IssueViewState
  readonly onViewStateChange: (updater: (current: IssueViewState) => IssueViewState) => void
  readonly t: Translate
  readonly onOpenIssue: (issue: IssueDto) => void
  readonly onRetry: () => void
  readonly onCreate: () => void
  readonly onRowContextMenu?: (issue: IssueDto, point: { readonly x: number; readonly y: number }) => void
  readonly milestones?: readonly import("../contract/index.ts").ProjectMilestoneDto[]
  readonly issueNotice?: string | null
  readonly onRescheduleIssue?: (issue: IssueDto, next: { readonly startDate: string; readonly endDate: string }) => void
}): ReactNode {
  const {
    load, viewState, onViewStateChange, t, onOpenIssue, onRetry, onCreate, onRowContextMenu,
    milestones = [], issueNotice = null, onRescheduleIssue,
  } = props
  const activeView: IssueViewConfig = viewState.views.find((view) => view.id === viewState.activeId)
    ?? viewState.views[0]!
  const timelineContext = activeView.type === "timeline"
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set())
  const toggleGroup = (key: string): void => {
    setCollapsed((current) => {
      const next = new Set(current)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }
  const total = load.status === "ready" ? countIssues(load.issues) : undefined
  const visible = load.status === "ready" ? applyIssueView(load.issues, activeView) : []
  const count = load.status === "ready" ? countIssues(visible) : undefined
  const noMatches = total !== undefined && total > 0 && visible.length === 0
  const clearFilters = (): void => {
    onViewStateChange((current) => patchView(current, current.activeId, {
      query: "",
      filter: EMPTY_FILTER,
      completed: "all",
    }))
  }
  const emptyNode = noMatches ? <NoMatchesBox t={t} onClear={clearFilters} /> : <EmptyBox t={t} />
  const errorMessage = load.status === "error" ? load.message : undefined
  const patch = (update: Partial<Omit<IssueViewConfig, "id" | "name" | "builtin">>): void => {
    onViewStateChange((current) => patchView(current, current.activeId, update))
  }
  const toolbar = (
    <ListToolbar
      viewState={viewState}
      activeView={activeView}
      onChangeViewState={onViewStateChange}
      actions={{
        update: (state, viewId, update) => ({
          ...state,
          views: state.views.map((view) => (view.id === viewId ? update(view) : view)),
        }),
        rename: renameView,
        remove: deleteView,
        select: selectView,
        add: (state, from, format) => addView(state, from, format),
      }}
      count={count}
      searchable={total !== undefined && total > 0}
      searchLabel={timelineContext ? t("timelineSearchLabel") : t("searchLabel")}
      searchPlaceholder={timelineContext ? t("timelineSearchPlaceholder") : t("searchPlaceholder")}
      viewsLabel={timelineContext ? t("timelineViewsLabel") : t("viewsLabel")}
      viewNameOverride={timelineContext ? (view) => view.builtin === true ? t("timelineViewName") : view.name : undefined}
      filter={{
        count: activeView.filter.conditions.length,
        panel: (
          <FilterPanel
            filter={activeView.filter}
            onChange={(filter) => { patch({ filter }) }}
            milestones={milestones}
            t={t}
          />
        ),
      }}
      display={{
        changed: !isDisplayDefault(activeView),
        panel: (
          <DisplayPanel
            view={activeView}
            onPatch={patch}
            onReset={() => { onViewStateChange((current) => updateActiveView(current, resetDisplay)) }}
            defaultViewId={viewState.defaultViewId}
            onSetDefault={() => { onViewStateChange((current) => setDefaultIssueView(current, current.activeId)) }}
            t={t}
          />
        ),
      }}
      create={{ label: t(timelineContext ? "timelineCreateIssue" : "createIssue"), onClick: onCreate }}
      t={t}
    />
  )
  const sorted = load.status === "ready" ? sortIssues(visible, activeView.sort, activeView.sortDir) : []

  let body: ReactNode
  if (activeView.type === "board") {
    if (load.status === "loading") {
      body = <div className={css.stateBox}>{t("loading")}</div>
    } else if (load.status === "error") {
      body = <ErrorBox t={t} onRetry={onRetry} message={errorMessage} />
    } else {
      const groups = groupIssuesBy(sorted, activeView.groupBy, activeView.showEmptyGroups)
      body = groups.length === 0
        ? <div className={css.stateBox}>{emptyNode}</div>
        : (
          <BoardView
            columns={groups.map((group): BoardColumnModel => ({
              key: group.key,
              label: groupLabel(activeView.groupBy, group.key, t),
              icon: <GroupMark groupBy={activeView.groupBy} value={group.key} />,
              count: group.issues.length,
              cards: group.issues.map((issue) => ({
                key: issue.id,
                title: issue.title,
                meta: (
                  <span className={css.cardMeta}>
                    <span className={css.cardId}><StatusDot status={issue.status} />{issue.id}</span>
                    {issue.priority === undefined || issue.priority === "none"
                      ? null
                      : (
                        <Capsule
                          label={t(priorityLabelKey(issue.priority))}
                          icon={<PriorityCapsuleIcon priority={issue.priority} />}
                        />
                      )}
                  </span>
                ),
                attrs: { "data-issue-id": issue.id },
              })),
              attrs: { "data-group": group.key },
            }))}
            onOpen={(key) => {
              const issue = load.issues.find((entry) => entry.id === key)
              if (issue !== undefined) onOpenIssue(issue)
            }}
          />
        )
    }
  } else if (activeView.type === "timeline") {
    if (load.status === "loading") {
      body = <div className={css.stateBox}>{t("loading")}</div>
    } else if (load.status === "error") {
      body = <ErrorBox t={t} onRetry={onRetry} message={errorMessage} />
    } else if (visible.length === 0) {
      body = <div className={css.stateBox}>{emptyNode}</div>
    } else {
      const dated = sorted.filter(issue => dateRange(issue.startDate, issue.dueDate) !== undefined)
      const undated = sorted.filter(issue => dateRange(issue.startDate, issue.dueDate) === undefined)
      const timelineGroups = issueTimelineGroups(
        groupIssuesBy(dated, activeView.groupBy, activeView.showEmptyGroups),
        key => groupLabel(activeView.groupBy, key, t),
        activeView.properties,
        t,
        onRescheduleIssue === undefined ? undefined : { reschedulable: issue => issue.deletedAt === undefined },
      )
      const projectIds = new Set(visible.map(issue => issue.projectId).filter((id): id is string => id !== undefined))
      const markers = activeView.timeline.showMilestones ? issueMilestoneMarkers(milestones, projectIds) : []
      body = (
        <div data-issue-timeline="">
          <TimelineView
            key={activeView.id}
            groups={timelineGroups}
            t={t}
            zoom={activeView.timeline.zoom}
            onZoomChange={(zoom) => { patch({ timeline: { ...activeView.timeline, zoom } }) }}
            showHead={activeView.timeline.showHead}
            onShowHeadChange={(showHead) => { patch({ timeline: { ...activeView.timeline, showHead } }) }}
            showToday={activeView.timeline.showToday}
            showMilestones={activeView.timeline.showMilestones}
            columns={activeView.timeline.columns}
            markers={markers}
            onOpen={(id) => {
              if (load.status !== "ready") return
              const issue = load.issues.find(entry => entry.id === id)
              if (issue !== undefined) onOpenIssue(issue)
            }}
            emptyText={t("projectView_timelineEmpty")}
            {...(onRescheduleIssue === undefined
              ? {}
              : {
                onReschedule: (id, next) => {
                  if (load.status !== "ready") return
                  const issue = load.issues.find(entry => entry.id === id)
                  if (issue !== undefined) onRescheduleIssue(issue, next)
                },
              })}
            {...(activeView.timeline.showUnscheduled && undated.length > 0
              ? { unscheduled: issueTimelineUnscheduled(undated, t) }
              : {})}
          />
        </div>
      )
    }
  } else {
    const groups: TemplateGroup[] | undefined = activeView.groupBy === "none"
      ? undefined
      : (load.status === "ready"
        ? groupIssuesBy(sorted, activeView.groupBy, activeView.showEmptyGroups).map((group) => {
          const groupKey = `${activeView.groupBy}:${group.key}`
          return {
            key: groupKey,
            label: groupLabel(activeView.groupBy, group.key, t),
            icon: <GroupMark groupBy={activeView.groupBy} value={group.key} />,
            muted: !activeView.groupColor,
            count: group.issues.length,
            collapsed: collapsed.has(groupKey),
            onToggle: () => { toggleGroup(groupKey) },
            rows: group.issues.map((issue) => rowOf(issue, t, activeView.properties)),
          }
        })
        : undefined)
    const rows = activeView.groupBy === "none" && load.status === "ready"
      ? sorted.map((issue) => rowOf(issue, t, activeView.properties))
      : undefined
    const listState: TemplateListState = load.status === "loading"
      ? "loading"
      : load.status === "error"
        ? "error"
        : visible.length === 0
          ? "empty"
          : "ready"
    body = (
      <ListTemplate
        state={listState}
        loading={<ListSkeleton label={t("loading")} />}
        empty={emptyNode}
        error={<ErrorBox t={t} onRetry={onRetry} message={errorMessage} />}
        {...(groups === undefined ? {} : { groups })}
        {...(rows === undefined ? {} : { rows })}
        density={activeView.compact ? "compact" : "normal"}
        onRowClick={(key) => {
          if (load.status !== "ready") return
          const issue = load.issues.find((entry) => entry.id === key)
          if (issue !== undefined) onOpenIssue(issue)
        }}
        {...(onRowContextMenu === undefined
          ? {}
          : {
            onRowContextMenu: (key: string, point: { readonly x: number; readonly y: number }) => {
              if (load.status !== "ready") return
              const issue = load.issues.find((entry) => entry.id === key)
              if (issue !== undefined) onRowContextMenu(issue, point)
            },
          })}
        containerProps={{ "data-matter-list": "issues" }}
      />
    )
  }

  return (
    <div className={css.section}>
      <div className={css.issuesPane}>
        {toolbar}
        {issueNotice === null
          ? null
          : <p className={css.stateHint} role="alert" data-issue-reschedule-error="">{issueNotice}</p>}
        {body}
      </div>
    </div>
  )
}

/** Empty state for a section that has no body yet. */
function EmptySection({ section, t }: { readonly section: MatterSection; readonly t: Translate }): ReactNode {
  const bodyKey = EMPTY_SECTION_BODY[section]
  if (bodyKey === undefined) return null
  const titleKey = MATTER_SECTIONS.find((entry) => entry.id === section)?.labelKey ?? section
  return (
    <div className={css.empty} data-matter-empty={section}>
      <span className={css.emptyIcon} aria-hidden="true"><EmptySectionIcon /></span>
      <h2 className={css.emptyTitle}>{t(titleKey)}</h2>
      <p className={css.emptyBody}>{t(bodyKey)}</p>
    </div>
  )
}

/**
 * Render the Matter workspace tab body.
 * @param props - source, dictionary and the callback that opens a detail tab.
 * @returns the workspace element.
 */
export function WorkspaceView(props: WorkspaceViewProps): ReactNode {
  const {
    source, sourceKind, t, onOpenIssue, fixedSection, titleKey, introKey, headerActions,
    onOpenProject, onOpenDocument, onCreateDocument, selectedProjectId, selectedDocumentId, projectsRefreshKey,
    documentsRefreshKey, includeArchivedProjects, refreshKey,
    onOpenTeam, selectedTeamId, teamsRefreshKey,
  } = props
  const [sectionState, setSection] = useState<MatterSection>(fixedSection ?? "issues")
  const [viewState, setViewState] = useState<IssueViewState>(() => loadViewState(undefined, t("defaultViewName")))
  const workspaceView = viewState.views.find((view) => view.id === viewState.activeId) ?? viewState.views[0]
  const [load, setLoad] = useState<Load>({ status: "loading" })
  const [milestones, setMilestones] = useState<readonly import("../contract/index.ts").ProjectMilestoneDto[]>([])
  const [reload, setReload] = useState(0)
  const [createOpen, setCreateOpen] = useState(false)
  const [contextMenu, setContextMenu] = useState<{ readonly issue: IssueDto; readonly x: number; readonly y: number } | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<IssueDto | null>(null)
  const [issueNotice, setIssueNotice] = useState<string | null>(null)

  useEffect(() => {
    if (fixedSection !== undefined) setSection(fixedSection)
  }, [fixedSection])

  const section = fixedSection ?? sectionState
  const showsIssues = section === "issues"
  useLabelCatalog(showsIssues ? props.source : undefined)
  const timelineContext = section === "issues" && workspaceView?.type === "timeline"

  useEffect(() => {
    saveViewState(viewState)
    // Keep a mounted right-column rail list on the same saved-view state.
    emitIssueViewsChange({ source: "main", state: viewState })
  }, [viewState])

  useEffect(() => subscribeIssueViewsChange((change) => {
    // A rail view switch persists the state itself; echo only main-originated changes.
    if (change.source !== "rail") return
    setViewState(current => JSON.stringify(current) === JSON.stringify(change.state) ? current : change.state)
  }), [])

  useEffect(() => {
    if (!showsIssues) return
    const subscribe = source.subscribeChanges
    if (subscribe === undefined) return
    return subscribe((change) => {
      if (change.kind === "issue" || change.kind === "reset") setReload((value) => value + 1)
    })
  }, [source, showsIssues])

  useEffect(() => {
    if (!showsIssues) return
    let alive = true
    setLoad({ status: "loading" })
    source.list().then((issues) => {
      if (alive) setLoad({ status: "ready", issues })
    }).catch((error: unknown) => {
      if (alive) setLoad({ status: "error", message: error instanceof Error ? error.message : String(error) })
    })
    return () => { alive = false }
  }, [source, reload, refreshKey, showsIssues])

  useEffect(() => {
    if (!showsIssues || load.status !== "ready" || props.source.listMilestones === undefined) {
      setMilestones([])
      return
    }
    const listMilestones = props.source.listMilestones
    const projectIds = [...new Set(load.issues.map(issue => issue.projectId).filter((id): id is string => id !== undefined))]
    if (projectIds.length === 0) {
      setMilestones([])
      return
    }
    let alive = true
    Promise.all(projectIds.map(projectId => listMilestones.call(props.source, projectId).catch(() => [])))
      .then((groups) => {
        if (alive) setMilestones(groups.flat())
      })
      .catch(() => {
        if (alive) setMilestones([])
      })
    return () => { alive = false }
  }, [load, props.source, showsIssues])

  const retry = (): void => { setReload((value) => value + 1) }
  const rescheduleIssue = (issue: IssueDto, next: { readonly startDate: string; readonly endDate: string }): void => {
    const updateIssue = source.updateIssue
    if (updateIssue === undefined) return
    setIssueNotice(null)
    const optimistic: IssueDto = { ...issue, startDate: next.startDate, dueDate: next.endDate }
    setLoad(current => current.status === "ready"
      ? { status: "ready", issues: current.issues.map(entry => entry.id === issue.id ? optimistic : entry) }
      : current)
    void updateIssue.call(source, {
      issueId: issue.id,
      baseRev: issue.rev,
      patch: { startDate: next.startDate, dueDate: next.endDate },
    }).then((updated) => {
      setLoad(current => current.status === "ready"
        ? { status: "ready", issues: current.issues.map(entry => entry.id === updated.id ? updated : entry) }
        : current)
    }).catch((caught: unknown) => {
      setLoad(current => current.status === "ready"
        ? { status: "ready", issues: current.issues.map(entry => entry.id === issue.id ? issue : entry) }
        : current)
      setIssueNotice(caught instanceof Error ? caught.message : String(caught))
    })
  }

  return (
    <div className={css.root} data-matter-view="workspace">
      <header className={css.header}>
        <div className={css.headerBar} data-window-drag="true">
          <div className={css.heading}>
            <h1 className={css.title}>{t(timelineContext ? "timelinePageTitle" : titleKey ?? "panel")}</h1>
            <div className={css.introRow}>
              <p className={css.intro}>{t(timelineContext ? "timelinePageIntro" : introKey ?? "intro")}</p>
              {sourceKind === "sample" ? <span className={css.sampleHint}>{t("sampleHint")}</span> : null}
            </div>
          </div>
          {headerActions === undefined ? null : <div className={css.headerActions}>{headerActions}</div>}
          {fixedSection === undefined
            ? (
              <div className={css.tabsWrap}>
                <div className={css.tabs} role="tablist" aria-label={t("tabsLabel")}>
                  {MATTER_SECTIONS.map((entry) => {
                    const selected = entry.id === section
                    return (
                      <button
                        key={entry.id}
                        type="button"
                        role="tab"
                        aria-selected={selected}
                        className={selected ? `${css.tab} ${css.tabActive}` : css.tab}
                        onClick={() => { setSection(entry.id) }}
                      >
                        {t(entry.labelKey)}
                      </button>
                    )
                  })}
                </div>
              </div>
            )
            : null}
        </div>
      </header>
      <div className={css.body}>
        {section === "issues"
          ? (
            <IssuesSection
              load={load}
              viewState={viewState}
              onViewStateChange={setViewState}
              t={t}
              onOpenIssue={onOpenIssue}
              onRetry={retry}
              onCreate={() => { setCreateOpen(true) }}
              onRowContextMenu={(issue, point) => { setContextMenu({ issue, x: point.x, y: point.y }) }}
              milestones={milestones}
              issueNotice={issueNotice}
              {...(source.updateIssue === undefined ? {} : { onRescheduleIssue: rescheduleIssue })}
            />
          )
          : section === "projects"
            ? (
              <ProjectsSection
                source={source}
                t={t}
                {...(onOpenProject === undefined ? {} : { onOpenProject })}
                {...(selectedProjectId === undefined ? {} : { selectedProjectId })}
                {...(projectsRefreshKey === undefined ? {} : { refreshKey: projectsRefreshKey })}
                {...(includeArchivedProjects === undefined ? {} : { includeArchived: includeArchivedProjects })}
              />
            )
            : section === "docs"
              ? (
                <DocumentsSection
                  source={source}
                  t={t}
                  {...(onOpenDocument === undefined ? {} : { onOpenDocument })}
                  {...(onCreateDocument === undefined ? {} : { onCreateDocument })}
                  {...(selectedDocumentId === undefined ? {} : { selectedDocumentId })}
                  {...(documentsRefreshKey === undefined ? {} : { refreshKey: documentsRefreshKey })}
                />
              )
              : section === "teams"
                ? (
                  <TeamsSection
                    source={source}
                    t={t}
                    {...(onOpenTeam === undefined ? {} : { onOpenTeam })}
                    {...(selectedTeamId === undefined ? {} : { selectedTeamId })}
                    {...(teamsRefreshKey === undefined ? {} : { refreshKey: teamsRefreshKey })}
                  />
                )
                : section === "members"
                  ? <MembersSection source={source} t={t} />
                  : <EmptySection section={section} t={t} />}
      </div>
      <ContextMenu
        open={contextMenu !== null}
        point={contextMenu === null ? null : { x: contextMenu.x, y: contextMenu.y }}
        label={t("issueContextMenu")}
        items={contextMenu === null
          ? []
          : [
            {
              id: "open",
              label: t("contextOpenIssue"),
              icon: <ArrowUpRight size={14} strokeWidth={1.5} />,
              onSelect: () => { onOpenIssue(contextMenu.issue) },
            },
            {
              id: "copy-link",
              label: t("contextCopyLink"),
              icon: <LinkIcon size={14} strokeWidth={1.5} />,
              onSelect: () => { void copyText(issueLink(contextMenu.issue.id)) },
            },
            {
              id: "copy-id",
              label: t("contextCopyId"),
              icon: <Copy size={14} strokeWidth={1.5} />,
              onSelect: () => { void copyText(contextMenu.issue.id) },
            },
            ...(source.trashIssue === undefined
              ? []
              : [{
                id: "delete",
                label: t("contextDeleteIssue"),
                icon: <Trash2 size={14} strokeWidth={1.5} />,
                danger: true,
                separatorBefore: true,
                onSelect: () => { setDeleteTarget(contextMenu.issue) },
              }]),
          ]}
        onClose={() => { setContextMenu(null) }}
      />
      {deleteTarget === null
        ? null
        : (
          <DeleteIssueDialog
            issue={deleteTarget}
            t={t}
            onClose={() => { setDeleteTarget(null) }}
            onConfirm={async () => {
              const trash = source.trashIssue
              if (trash === undefined) return
              await trash.call(source, deleteTarget.id)
              setReload((value) => value + 1)
            }}
          />
        )}
      {createOpen
        ? (
          <IssueCreateDialog
            source={source}
            t={t}
            onClose={() => { setCreateOpen(false) }}
            onCreated={(created, continueCreating) => {
              setReload((value) => value + 1)
              if (!continueCreating) onOpenIssue(created)
            }}
          />
        )
        : null}
    </div>
  )
}
