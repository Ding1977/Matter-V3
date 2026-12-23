/**
 * Projects workspace: the same shared list toolbar, state slots and board
 * visualization used by work items, plus project-specific view configuration
 * and a dated timeline. Filtering/sorting/grouping live in `project-views.ts`;
 * saved views persist locally and never own project truth. Detail opens in the
 * shared right rail.
 *
 * @module @matter/ui-matter/client/views/ProjectsSection
 */

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react"
import { ArrowUpRight, Copy, Link as LinkIcon, Trash2 } from "lucide-react"
import type { MatterIssueSource, MemberDto, ProjectDto, ProjectMilestoneDto, ProjectProgressDto } from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import {
  activeProjectView,
  browserProjectViewStorage,
  EMPTY_PROJECT_FILTERS,
  deleteProjectView,
  duplicateProjectView,
  groupProjects,
  isProjectArchived,
  isProjectDisplayDefault,
  loadProjectViewState,
  nextProjectViewName,
  patchProjectView,
  projectGroupNodes,
  projectProgressPercent,
  renameProjectView,
  resetProjectDisplay,
  saveProjectViewState,
  selectProjectView,
  setDefaultProjectView,
  shapeProjects,
  type ProjectFilters,
  type ProjectGroupBy,
  type ProjectGroupNode,
  type ProjectSort,
  type ProjectViewConfig,
  type ProjectViewState,
} from "../project-views.ts"
import { civilDay, dateRange } from "../timeline-model.ts"
import { projectPlanDateLabel } from "../domain/project-date.ts"
import {
  ListTemplate,
  TemplateStateSlot,
  type TemplateColumn,
  type TemplateGroup,
  type TemplateListState,
  type TemplateRow,
} from "../templates/index.ts"
import { BoardView, type BoardColumnModel } from "./BoardView.tsx"
import { ListToolbar } from "./ListToolbar.tsx"
import { ProjectDisplayPanel, ProjectFilterPanel } from "./ProjectViewPanels.tsx"
import { ContextMenu } from "./ContextMenu.tsx"
import { DeleteProjectDialog } from "./DeleteProjectDialog.tsx"
import { copyText, projectLink } from "./issue-actions.ts"
import { LABEL_COLOR_HEX } from "../domain/labels.ts"
import {
  ProjectDateCell,
  ProjectDefaultGlyph,
  ProjectHealthCell,
  ProjectLabelsCell,
  ProjectLeadCell,
  ProjectMembersCell,
  ProjectPriorityCell,
  ProjectProgressCell,
  ProjectStatusCell,
  formatCivilDate,
  memberDisplayName,
} from "./project-list-cells.tsx"
import { TimelineView, type TimelineEntry, type TimelineGroup, type TimelineMilestoneMarker } from "./TimelineView.tsx"
import { ProjectIconGlyph } from "../components/ProjectIcon.tsx"
import { PlusIcon, PriorityIcon, RefreshIcon } from "./icons.tsx"
import { Tooltip } from "@deepseek-ai/dsh-client-ui-primitives/client"
import { ProjectCreateDialog } from "./ProjectCreateDialog.tsx"
import css from "./knowledge.module.css"
import toolbarCss from "./toolbar.module.css"
import vcss from "./project-views.module.css"
import wcss from "./workspace.module.css"

/** Props of the projects section. */
export interface ProjectsSectionProps {
  /** Work-item source that also carries the project port. */
  readonly source: MatterIssueSource
  /** Dictionary lookup. */
  readonly t: Translate
  /** Open one project in the detail rail; omitted keeps the list read-only. */
  readonly onOpenProject?: (project: ProjectDto) => void
  /** Currently selected project id, highlighted in the list. */
  readonly selectedProjectId?: string
  /** Bump to refetch after a detail write. */
  readonly refreshKey?: number
  /** Optional legacy visibility force; view settings normally own this toggle. */
  readonly includeArchived?: boolean
}

/** Load state of the project collection. */
type LoadState =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly projects: readonly ProjectDto[] }
  | { readonly status: "error"; readonly message: string }

/** Localized project status label key. */
function statusKey(status: string): string {
  return `projectStatus_${status}`
}

/** Progress phrase; null ratio is "not measurable", never 0%. */
function progressLabel(progress: ProjectProgressDto | undefined, t: Translate): string {
  if (progress === undefined || progress.progress === null) return t("projectProgressEmpty")
  return `${String(projectProgressPercent(progress) ?? 0)}% · ${t("projectProgressSummary", {
    completed: progress.completed,
    scope: progress.scope,
  })}`
}

/** Group label for a field value. */
function groupLabel(groupBy: ProjectGroupBy, key: string, t: Translate): string {
  switch (groupBy) {
    case "status": return t(statusKey(key))
    case "priority": return t(`priority_${key}`)
    case "health": return key === "__none" ? t("projectView_unreported") : t(`health_${key}`)
    case "lead": return key === "__none" ? t("projectView_groupNone_lead") : key
    case "label": return key === "__none" ? t("projectView_groupNone_label") : key
    case "none": return t("projectView_default")
  }
}

/** Bar tone for a project workflow status. */
function projectTone(status: string): string {
  switch (status) {
    case "active": return "active"
    case "completed": return "completed"
    case "paused": return "paused"
    case "canceled": return "canceled"
    case "archived": return "off"
    default: return "planned"
  }
}

/** Group icon for status/health groups. */
function GroupMark({ groupBy, value }: { readonly groupBy: ProjectGroupBy; readonly value: string }): ReactNode {
  if (groupBy === "status") return <span className={css.stateDot} data-status={value} aria-hidden="true" />
  if (groupBy === "health") {
    const status = value === "on-track" ? "completed" : value === "at-risk" ? "paused" : value === "off-track" ? "canceled" : ""
    return <span className={css.stateDot} data-status={status} data-health={value} aria-hidden="true" />
  }
  return <span className={css.stateDot} aria-hidden="true" />
}

/** One column of the project list table. */
interface ProjectTableColumnSpec {
  readonly key: "health" | "priority" | "lead" | "members" | "start" | "target" | "created" | "status" | "progress" | "labels"
  readonly width: string
  readonly className: string
  readonly labelKey: string
  readonly sort?: ProjectSort
}

/** Column order, widths and responsive classes (hidden classes come from project-views CSS). */
const PROJECT_TABLE_COLUMNS: readonly ProjectTableColumnSpec[] = [
  { key: "health", width: "104px", className: vcss.colHealth, labelKey: "projectProp_health", sort: "health" },
  { key: "priority", width: "48px", className: vcss.colPriority, labelKey: "projectProp_priority", sort: "priority" },
  { key: "lead", width: "54px", className: vcss.colLead, labelKey: "projectProp_lead" },
  { key: "members", width: "70px", className: vcss.colMembers, labelKey: "projectProp_members" },
  { key: "start", width: "92px", className: vcss.colStart, labelKey: "projectProp_start" },
  { key: "target", width: "100px", className: vcss.colTarget, labelKey: "projectProp_target", sort: "target" },
  { key: "created", width: "88px", className: vcss.colCreated, labelKey: "projectProp_created", sort: "created" },
  { key: "status", width: "92px", className: vcss.colStatus, labelKey: "projectProp_status" },
  { key: "progress", width: "68px", className: vcss.colProgress, labelKey: "projectProp_progress" },
  { key: "labels", width: "112px", className: vcss.colLabels, labelKey: "projectProp_labels" },
]

/** Milestone shown inline in the project name cell: current focus first. */
function focusMilestone(milestones: readonly ProjectMilestoneDto[]): ProjectMilestoneDto | undefined {
  return milestones.find(milestone => milestone.state === "next")
    ?? milestones.find(milestone => milestone.state !== "done")
    ?? milestones[0]
}

/** Empty state for a workspace without projects. */
function EmptyProjects({ t }: { readonly t: Translate }): ReactNode {
  return (
    <div className={wcss.empty} data-matter-empty="projects">
      <span className={wcss.emptyTitle}>{t("empty_projects_title")}</span>
      <span className={wcss.stateHint}>{t("empty_projects_body")}</span>
    </div>
  )
}

/** Empty state when filters exclude every project. */
function NoMatches({ t, onClear }: { readonly t: Translate; readonly onClear: () => void }): ReactNode {
  return (
    <div className={wcss.empty} data-project-no-matches role="status">
      <span className={wcss.emptyTitle}>{t("projectView_noMatches")}</span>
      <button type="button" className={wcss.retry} onClick={onClear}>{t("projectView_clear")}</button>
    </div>
  )
}

/**
 * Render the projects workspace.
 * @param props - source, dictionary, selection/refresh callbacks.
 * @returns the section element.
 */
export function ProjectsSection(props: ProjectsSectionProps): ReactNode {
  const { source, t, onOpenProject, selectedProjectId, refreshKey = 0 } = props
  const [load, setLoad] = useState<LoadState>({ status: "loading" })
  const [reload, setReload] = useState(0)
  const [createOpen, setCreateOpen] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [milestonesByProject, setMilestonesByProject] = useState<ReadonlyMap<string, readonly ProjectMilestoneDto[]>>(new Map())
  const [members, setMembers] = useState<readonly MemberDto[]>([])
  const [contextMenu, setContextMenu] = useState<{ readonly project: ProjectDto; readonly x: number; readonly y: number } | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<ProjectDto | null>(null)
  const [viewState, setViewState] = useState<ProjectViewState>(() =>
    loadProjectViewState(browserProjectViewStorage(), t("projectView_default")))
  const listProjects = source.listProjects
  const canCreate = typeof source.createProject === "function"
  const view = activeProjectView(viewState)

  useEffect(() => {
    saveProjectViewState(browserProjectViewStorage(), viewState)
  }, [viewState])

  useEffect(() => {
    const subscribe = source.subscribeChanges
    if (subscribe === undefined) return
    return subscribe((change) => {
      if (change.kind === "reset" || change.kind === "project") setReload((value) => value + 1)
    })
  }, [source])

  useEffect(() => {
    if (listProjects === undefined) {
      setLoad({ status: "error", message: t("projectNoPort") })
      return
    }
    let alive = true
    setLoad({ status: "loading" })
    listProjects.call(source, { includeArchived: true, includeDeleted: true }).then((projects) => {
      if (alive) setLoad({ status: "ready", projects })
    }).catch((error: unknown) => {
      if (alive) setLoad({ status: "error", message: error instanceof Error ? error.message : String(error) })
    })
    return () => { alive = false }
  }, [source, listProjects, reload, refreshKey, t])

  const retry = useCallback((): void => {
    setNotice(null)
    setReload((value) => value + 1)
  }, [])

  const projects = load.status === "ready" ? load.projects : []
  useEffect(() => {
    if (source.listMembers === undefined) {
      setMembers([])
      return
    }
    let alive = true
    source.listMembers().then((list) => {
      if (alive) setMembers(list)
    }).catch(() => {
      if (alive) setMembers([])
    })
    return () => { alive = false }
  }, [source])

  useEffect(() => {
    const listMilestones = source.listMilestones
    if (load.status !== "ready" || listMilestones === undefined) {
      setMilestonesByProject(new Map())
      return
    }
    let alive = true
    const ids = load.projects.map(project => project.id)
    Promise.all(ids.map(id => listMilestones.call(source, id).catch(() => []))).then((groups) => {
      if (!alive) return
      const map = new Map<string, readonly ProjectMilestoneDto[]>()
      ids.forEach((id, index) => map.set(id, groups[index] ?? []))
      setMilestonesByProject(map)
    }).catch(() => {
      if (alive) setMilestonesByProject(new Map())
    })
    return () => { alive = false }
  }, [load, source])
  const shaped = useMemo(() => shapeProjects(projects, view), [projects, view])
  const grouped = useMemo(() => groupProjects(shaped, view), [shaped, view])
  const patchActive = (patch: Partial<Omit<ProjectViewConfig, "id" | "name" | "builtin">>): void => {
    setViewState(current => patchProjectView(current, current.activeId, patch))
  }
  const patchFilter = (next: ProjectFilters): void => {
    patchActive({ filters: next })
  }
  const clearFilters = (): void => {
    patchActive({ filters: EMPTY_PROJECT_FILTERS, query: "" })
  }
  const activeFilterCount = view.filters.conditions.length
  const noMatches = load.status === "ready" && projects.length > 0 && shaped.length === 0
  const filterLabel = activeFilterCount > 0 ? t("filterActive", { count: activeFilterCount }) : t("filterLabel")

  const locale = t("editorLocale") === "en" ? "en-US" : "zh-CN"
  const properties = view.properties
  const propertyColumns: TemplateColumn[] = PROJECT_TABLE_COLUMNS
    .filter(column => properties[column.key])
    .map(column => ({
      key: column.key,
      label: t(column.labelKey),
      width: column.width,
      className: column.className,
      ...(column.sort !== undefined && view.sort === column.sort ? { sorted: view.sortDir } : {}),
    }))

  const rowOf = (project: ProjectDto): TemplateRow => {
    const archived = isProjectArchived(project)
    const colorHex = project.color === undefined ? undefined : (LABEL_COLOR_HEX as Readonly<Record<string, string>>)[project.color]
    const hasIcon = project.icon !== undefined && project.icon !== ""
    const milestone = properties.milestones
      ? focusMilestone(milestonesByProject.get(project.id) ?? [])
      : undefined
    const milestoneDate = milestone?.targetDate === undefined ? "" : formatCivilDate(milestone.targetDate, locale)
    const cells: Record<string, ReactNode> = {
      health: <ProjectHealthCell project={project} t={t} />,
      priority: <ProjectPriorityCell project={project} t={t} />,
      lead: <ProjectLeadCell project={project} members={members} t={t} />,
      members: <ProjectMembersCell project={project} members={members} t={t} />,
      start: <ProjectDateCell kind="start" project={project} locale={locale} t={t} />,
      target: <ProjectDateCell kind="target" project={project} locale={locale} t={t} />,
      created: <ProjectDateCell kind="created" project={project} locale={locale} t={t} />,
      status: <ProjectStatusCell project={project} t={t} />,
      progress: <ProjectProgressCell progress={project.progress} status={project.status} t={t} />,
      labels: <ProjectLabelsCell project={project} />,
    }
    return {
      key: project.id,
      leading: (
        <span className={vcss.projectLeading}>
          {colorHex === undefined
            ? null
            : <span className={vcss.projectColorDot} data-project-color={project.color} style={{ background: colorHex }} aria-hidden="true" />}
          {hasIcon
            ? <ProjectIconGlyph className={vcss.projectIcon} icon={project.icon} size={15} />
            : null}
          {colorHex === undefined && !hasIcon ? <ProjectDefaultGlyph /> : null}
        </span>
      ),
      title: (
        <span className={vcss.projectNameCell}>
          <span className={vcss.projectNameLine}>
            <span className={vcss.projectRowName}>{project.title}</span>
            <span className={vcss.projectKey} data-project-key>{project.key}</span>
            {archived ? <span className={vcss.rowBadge}>{t("projectStatus_archived")}</span> : null}
            {project.deletedAt !== undefined ? <span className={vcss.rowBadge}>{t("projectDeleted")}</span> : null}
            {milestone === undefined
              ? null
              : (
                <span className={vcss.milestoneInline} data-project-milestone={milestone.id}>
                  <span className={vcss.milestoneInlineDiamond} data-milestone-state={milestone.state} aria-hidden="true" />
                  <span className={vcss.milestoneInlineTitle}>{milestone.title}</span>
                  {milestoneDate === "" ? null : <span className={vcss.milestoneInlineDate}>{milestoneDate}</span>}
                </span>
              )}
          </span>
          {properties.summary && project.summary !== undefined && project.summary !== ""
            ? <span className={vcss.projectNameSummary} data-project-summary>{project.summary}</span>
            : null}
        </span>
      ),
      cells,
      selected: selectedProjectId === project.id,
      rowProps: { "data-project-id": project.id },
    }
  }

  const openProject = (project: ProjectDto): void => { onOpenProject?.(project) }
  const openByKey = (key: string): void => {
    const project = shaped.find(entry => entry.id === key)
    if (project !== undefined) openProject(project)
  }
  const rescheduleProject = (project: ProjectDto, next: { readonly startDate: string; readonly endDate: string }): void => {
    const updateProject = source.updateProject
    if (updateProject === undefined) return
    setNotice(null)
    const optimistic: ProjectDto = {
      ...project,
      startDate: next.startDate,
      startResolution: "day",
      targetDate: next.endDate,
      targetResolution: "day",
    }
    setLoad(current => current.status === "ready"
      ? { status: "ready", projects: current.projects.map(entry => entry.id === project.id ? optimistic : entry) }
      : current)
    void updateProject.call(source, {
      projectId: project.id,
      baseRev: project.rev,
      patch: {
        startDate: next.startDate,
        startResolution: "day",
        targetDate: next.endDate,
        targetResolution: "day",
      },
    }).then((updated) => {
      setLoad(current => current.status === "ready"
        ? { status: "ready", projects: current.projects.map(entry => entry.id === updated.id ? updated : entry) }
        : current)
    }).catch((caught: unknown) => {
      setLoad(current => current.status === "ready"
        ? { status: "ready", projects: current.projects.map(entry => entry.id === project.id ? project : entry) }
        : current)
      setNotice(caught instanceof Error ? caught.message : String(caught))
    })
  }
  const rescheduleMilestone = (milestoneId: string, date: string): void => {
    const updateMilestone = source.updateMilestone
    if (updateMilestone === undefined) return
    let projectId: string | undefined
    let previous: ProjectMilestoneDto | undefined
    for (const [id, list] of milestonesByProject) {
      const found = list.find(entry => entry.id === milestoneId)
      if (found !== undefined) {
        projectId = id
        previous = found
        break
      }
    }
    if (projectId === undefined || previous === undefined || previous.targetDate === date) return
    setNotice(null)
    const before = milestonesByProject.get(projectId) ?? []
    const optimistic = before.map(entry => entry.id === milestoneId ? { ...entry, targetDate: date } : entry)
    setMilestonesByProject(current => {
      const next = new Map(current)
      next.set(projectId, optimistic)
      return next
    })
    void updateMilestone.call(source, {
      milestoneId,
      baseRev: previous.rev,
      patch: { targetDate: date },
    }).then((updated) => {
      setMilestonesByProject(current => {
        const next = new Map(current)
        next.set(projectId, (current.get(projectId) ?? []).map(entry => entry.id === updated.id ? updated : entry))
        return next
      })
    }).catch((caught: unknown) => {
      setMilestonesByProject(current => {
        const next = new Map(current)
        next.set(projectId, before)
        return next
      })
      setNotice(caught instanceof Error ? caught.message : String(caught))
    })
  }

  const timelineEntryOf = (project: ProjectDto): TimelineEntry => {
    const archived = isProjectArchived(project)
    const colorHex = project.color === undefined ? undefined : (LABEL_COLOR_HEX as Readonly<Record<string, string>>)[project.color]
    const hasIcon = project.icon !== undefined && project.icon !== ""
    const percent = projectProgressPercent(project.progress)
    const subtitleParts = [project.key]
    if (properties.status) subtitleParts.push(t(statusKey(project.status)))
    if (properties.priority && project.priority !== undefined && project.priority !== "none") {
      subtitleParts.push(t(`priority_${project.priority}`))
    }
    const badges: ReactNode[] = []
    if (archived) badges.push(<span key="archived" className={vcss.rowBadge}>{t("projectStatus_archived")}</span>)
    if (project.deletedAt !== undefined) badges.push(<span key="deleted" className={vcss.rowBadge}>{t("projectDeleted")}</span>)
    if (properties.summary && project.summary !== undefined && project.summary !== "") {
      badges.push(<span key="summary" className={vcss.projectSummary} data-project-summary>{project.summary}</span>)
    }
    if (properties.health && project.health !== undefined) {
      badges.push(<span key="health" className={css.chip} data-project-health={project.health}>{t(`health_${project.health}`)}</span>)
    }
    if (properties.health && project.healthStale === true) {
      badges.push(<span key="stale" className={css.chip} data-project-health-stale>{t("projectHealthStale")}</span>)
    }
    if (properties.lead && project.leadId !== undefined) {
      badges.push(<span key="lead" className={css.chip}>{memberDisplayName(members, project.leadId)}</span>)
    }
    if (properties.start && project.startDate !== undefined) {
      badges.push(<span key="start" className={css.chip}>{formatCivilDate(project.startDate, locale)}</span>)
    }
    if (properties.target && project.targetDate !== undefined) {
      badges.push(<span key="target" className={css.chip}>{formatCivilDate(project.targetDate, locale)}</span>)
    }
    if (properties.progress && percent !== null) {
      badges.push(<span key="progress" className={css.chip}>{String(percent)}%</span>)
    }
    if (properties.labels) {
      for (const label of (project.labels ?? []).slice(0, 2)) badges.push(<span key={`label:${label}`} className={css.chip}>{label}</span>)
    }
    const startLabel = project.startDate === undefined ? undefined : projectPlanDateLabel(project.startDate, project.startResolution, locale)
    const targetLabel = project.targetDate === undefined ? undefined : projectPlanDateLabel(project.targetDate, project.targetResolution, locale)
    const barLabel = properties.target && targetLabel !== undefined
      ? targetLabel
      : properties.start && startLabel !== undefined
        ? startLabel
        : undefined
    const barTitle = [startLabel, targetLabel].filter((value): value is string => value !== undefined && value !== "").join(" → ")
    const milestones: readonly TimelineMilestoneMarker[] = properties.milestones && view.timeline.showMilestones
      ? (milestonesByProject.get(project.id) ?? []).flatMap((milestone): readonly TimelineMilestoneMarker[] => (
        milestone.targetDate === undefined || civilDay(milestone.targetDate) === undefined
          ? []
          : [{
            id: milestone.id,
            title: milestone.title,
            date: milestone.targetDate,
            state: milestone.state,
            reschedulable: !archived && source.updateMilestone !== undefined,
          }]
      ))
      : []
    return {
      id: project.id,
      title: project.title,
      subtitle: subtitleParts.join(" · "),
      icon: (
        <>
          {colorHex === undefined
            ? null
            : <span className={vcss.projectColorDot} data-project-color={project.color} style={{ background: colorHex }} aria-hidden="true" />}
          {hasIcon ? <ProjectIconGlyph className={vcss.projectIcon} icon={project.icon} size={14} /> : null}
          {colorHex === undefined && !hasIcon ? <ProjectDefaultGlyph /> : null}
        </>
      ),
      ...(badges.length === 0 ? {} : { badges: <>{badges}</> }),
      ...(project.startDate === undefined ? {} : { startDate: project.startDate }),
      ...(project.targetDate === undefined ? {} : { endDate: project.targetDate }),
      ...(percent === null ? { progress: null } : { progress: percent / 100 }),
      tone: projectTone(project.status),
      ...(barLabel === undefined ? {} : { barLabel }),
      ...(barTitle === "" ? {} : { barTitle }),
      ...(milestones.length === 0 ? {} : { milestones }),
      reschedulable: !archived && source.updateProject !== undefined,
    }
  }

  const toolbar = (
    <ListToolbar
      viewState={viewState}
      activeView={view}
      onChangeViewState={setViewState}
      actions={{
        update: (state, viewId, update) => ({
          ...state,
          views: state.views.map(entry => entry.id === viewId ? update(entry) : entry),
        }),
        rename: renameProjectView,
        remove: deleteProjectView,
        select: selectProjectView,
        add: (state, from, format) => {
          const used = new Set(state.views.map(entry => entry.id))
          const base = `pview-${Date.now().toString(36)}`
          let id = base
          let suffix = 1
          while (used.has(id)) {
            suffix += 1
            id = `${base}-${String(suffix)}`
          }
          const next = duplicateProjectView(state, from.id, id, nextProjectViewName(state.views, format))
          return { state: next, view: activeProjectView(next) }
        },
      }}
      count={load.status === "ready" ? shaped.length : undefined}
      searchable={load.status === "ready" && projects.length > 0}
      searchLabel={t("projectView_search")}
      searchPlaceholder={t("projectView_searchPlaceholder")}
      searchInputName="project-view-query"
      viewsLabel={t("projectView_tabs")}
      filter={{
        count: activeFilterCount,
        label: filterLabel,
        panel: (
          <ProjectFilterPanel
            filter={view.filters}
            activeCount={activeFilterCount}
            onChange={patchFilter}
            onClear={clearFilters}
            members={members}
            labels={[...new Set(projects.flatMap(project => project.labels ?? []))]}
            t={t}
          />
        ),
      }}
      display={{
        changed: !isProjectDisplayDefault(view),
        width: 380,
        panel: (
          <ProjectDisplayPanel
            view={view}
            onPatch={patchActive}
            defaultViewId={viewState.defaultViewId}
            onSetDefault={() => {
              setViewState(current => setDefaultProjectView(current, current.activeId))
            }}
            onReset={() => {
              setViewState(current => ({
                ...current,
                views: current.views.map(entry => entry.id === current.activeId ? resetProjectDisplay(entry) : entry),
              }))
            }}
            t={t}
          />
        ),
      }}
      extraActions={(
        <Tooltip side="bottom" portal label={t("refresh")}>
          <button type="button" className={toolbarCss.iconBtn} aria-label={t("refresh")} onClick={retry}>
            <RefreshIcon />
          </button>
        </Tooltip>
      )}
      {...(canCreate
        ? {
          create: {
            label: t("newProject"),
            icon: <PlusIcon />,
            showLabel: true,
            attrs: { "data-matter-action": "create-project" },
            onClick: () => { setNotice(null); setCreateOpen(true) },
          },
        }
        : {})}
      t={t}
    />
  )

  const errorNode = load.status === "error"
    ? (
      <div className={`${css.notice} ${css.noticeError}`} role="alert">
        <span className={css.grow}>{t("loadFailed")}：{load.message}</span>
        <button type="button" className={css.btn} onClick={retry}>{t("retry")}</button>
      </div>
    )
    : <span>{t("retry")}</span>
  const listState: TemplateListState = load.status === "loading"
    ? "loading"
    : load.status === "error"
      ? "error"
      : shaped.length === 0
        ? "empty"
        : "ready"
  const emptyNode = noMatches ? <NoMatches t={t} onClear={clearFilters} /> : <EmptyProjects t={t} />
  const loadingNode = <span>{t("loading")}</span>

  let content: ReactNode
  if (view.type === "list") {
    const nested = view.groupBy !== "none" || view.subGroupBy !== "none"
    const topGroupBy: ProjectGroupBy = view.groupBy === "none" && view.subGroupBy !== "none" ? view.subGroupBy : view.groupBy
    const groupToTemplate = (node: ProjectGroupNode, depth: number): TemplateGroup => {
      const by = depth === 0 ? topGroupBy : view.subGroupBy
      const subgroups = node.subgroups
      const rows = node.projects.map(rowOf)
      return {
        key: depth === 0 ? `group:${node.key}` : `subgroup:${node.key}`,
        ...(node.key === "" ? {} : { label: groupLabel(by, node.key, t) }),
        icon: node.key === "" ? undefined : <GroupMark groupBy={by} value={node.key} />,
        count: node.projects.length,
        rows: subgroups === undefined || subgroups.length === 0 ? rows : [],
        ...(subgroups === undefined || subgroups.length === 0
          ? {}
          : {
            children: subgroups.map(sub => ({
              key: `sub:${sub.key}`,
              label: groupLabel(view.subGroupBy, sub.key, t),
              icon: <GroupMark groupBy={view.subGroupBy} value={sub.key} />,
              count: sub.projects.length,
              rows: sub.projects.map(rowOf),
              groupProps: { "data-project-group": sub.key },
            })),
          }),
        ...(depth === 0 && canCreate
          ? {
            add: {
              label: t("newProject"),
              onClick: () => { setNotice(null); setCreateOpen(true) },
            },
          }
          : {}),
        groupProps: { "data-project-group": node.key },
      }
    }
    const groups: TemplateGroup[] | undefined = nested
      ? projectGroupNodes(shaped, view).map(node => groupToTemplate(node, 0))
      : undefined
    const rows = nested ? undefined : shaped.map(rowOf)
    content = (
      <ListTemplate
        state={listState}
        loading={loadingNode}
        empty={emptyNode}
        error={errorNode}
        columns={propertyColumns}
        nameLabel={t("projectView_colName")}
        {...(groups === undefined ? {} : { groups })}
        {...(rows === undefined ? {} : { rows })}
        density={view.compact ? "compact" : "normal"}
        onRowClick={(key) => {
          if (load.status === "ready") openByKey(key)
        }}
        onRowContextMenu={(key, point) => {
          if (load.status !== "ready") return
          const project = projects.find(entry => entry.id === key)
          if (project !== undefined) setContextMenu({ project, x: point.x, y: point.y })
        }}
        containerProps={{ "data-matter-list": "projects" }}
      />
    )
  } else if (view.type === "board") {
    if (listState !== "ready") {
      content = <TemplateStateSlot state={listState} loading={loadingNode} empty={emptyNode} error={errorNode} />
    } else {
      const columns: BoardColumnModel[] = grouped.map(group => ({
        key: group.key,
        label: groupLabel(view.groupBy, group.key, t),
        icon: <GroupMark groupBy={view.groupBy} value={group.key} />,
        count: group.projects.length,
        attrs: { "data-project-group": group.key },
        empty: t("projectView_noMatches"),
        cards: group.projects.map((project) => {
          const percent = projectProgressPercent(project.progress)
          const labels = project.labels ?? []
          const properties = view.properties
          const colorHex = project.color === undefined ? undefined : (LABEL_COLOR_HEX as Readonly<Record<string, string>>)[project.color]
          return {
            key: project.id,
            title: (
              <span className={vcss.projectRowTitle}>
                {colorHex === undefined
                  ? null
                  : <span className={vcss.projectColorDot} data-project-color={project.color} style={{ background: colorHex }} aria-hidden="true" />}
                {project.icon === undefined || project.icon === ""
                  ? null
                  : <ProjectIconGlyph className={vcss.projectIcon} icon={project.icon} size={14} />}
                <span className={vcss.projectRowName}>{project.title}</span>
              </span>
            ),
            selected: selectedProjectId === project.id,
            attrs: { "data-project-id": project.id },
            meta: (
              <span className={vcss.boardCardMeta}>
                <span className={css.key}>{project.key}</span>
                <span className={css.stateChip} data-status={project.status}>
                  <span className={css.stateDot} data-status={project.status} aria-hidden="true" />
                  {t(statusKey(project.status))}
                </span>
                {project.priority !== undefined && project.priority !== "none"
                  ? <span className={css.chip}>{t(`priority_${project.priority}`)}</span>
                  : null}
                {properties.summary && project.summary !== undefined && project.summary !== ""
                  ? <span className={vcss.projectSummary} data-project-summary>{project.summary}</span>
                  : null}
                {properties.health && project.health !== undefined
                  ? <span className={css.chip} data-project-health={project.health}>{t(`health_${project.health}`)}</span>
                  : null}
                {properties.health && project.healthStale === true
                  ? <span className={css.chip} data-project-health-stale>{t("projectHealthStale")}</span>
                  : null}
                {properties.target && project.targetDate !== undefined ? <span>{project.targetDate}</span> : null}
                {properties.lead && project.leadId !== undefined ? <span>{t("projectLead")} · {project.leadId}</span> : null}
                {properties.labels ? labels.slice(0, 2).map(label => <span key={label} className={css.chip}>{label}</span>) : null}
              </span>
            ),
            details: !properties.progress
              ? null
              : percent === null
                ? <span className={wcss.stateHint}>{t("projectProgressEmpty")}</span>
                : (
                  <>
                    <span className={vcss.boardCardMeta} data-project-progress>{progressLabel(project.progress, t)}</span>
                    <span className={vcss.meter} aria-hidden="true"><span className={vcss.meterFill} style={{ width: `${String(percent)}%`, display: "block" }} /></span>
                  </>
                ),
          }
        }),
      }))
      content = <BoardView columns={columns} onOpen={openByKey} containerProps={{ "data-project-board": "" }} />
    }
  } else {
    if (listState !== "ready") {
      content = (
        <div data-project-timeline="">
          <TemplateStateSlot state={listState} loading={loadingNode} empty={emptyNode} error={errorNode} />
        </div>
      )
    } else {
      const dated = shaped.filter(project => dateRange(project.startDate, project.targetDate) !== undefined)
      const undated = shaped.filter(project => dateRange(project.startDate, project.targetDate) === undefined)
      const timelineGroups: readonly TimelineGroup[] = groupProjects(dated, {
        groupBy: view.groupBy,
        showEmptyGroups: view.showEmptyGroups,
      }).map(group => ({
        id: group.key === "" ? "all" : group.key,
        title: group.key === "" ? "" : groupLabel(view.groupBy, group.key, t),
        count: group.projects.length,
        entries: group.projects.map(timelineEntryOf),
      }))
      content = (
        <div data-project-timeline="">
          <TimelineView
            key={view.id}
            groups={timelineGroups}
            t={t}
            zoom={view.timeline.zoom}
            onZoomChange={(zoom) => { patchActive({ timeline: { ...view.timeline, zoom } }) }}
            showHead={view.timeline.showHead}
            onShowHeadChange={(showHead) => { patchActive({ timeline: { ...view.timeline, showHead } }) }}
            showToday={view.timeline.showToday}
            showMilestones={view.timeline.showMilestones}
            {...(selectedProjectId === undefined ? {} : { selectedId: selectedProjectId })}
            onOpen={openByKey}
            emptyText={t("projectView_timelineEmpty")}
            {...(source.updateProject === undefined
              ? {}
              : {
                onReschedule: (id, next) => {
                  const project = shaped.find(entry => entry.id === id)
                  if (project !== undefined) rescheduleProject(project, next)
                },
              })}
            {...(source.updateMilestone === undefined ? {} : { onMilestoneReschedule: rescheduleMilestone })}
            {...(view.timeline.showUnscheduled && undated.length > 0
              ? {
                unscheduled: undated.map(project => ({
                  id: project.id,
                  title: project.title,
                  label: project.key,
                  icon: <PriorityIcon priority={project.priority ?? "none"} />,
                  attrs: { "data-project-id": project.id },
                })),
              }
              : {})}
          />
        </div>
      )
    }
  }

  return (
    <div className={wcss.section} data-matter-section="projects">
      <div className={wcss.issuesPane}>
        {toolbar}
        {notice !== null ? <p className={css.notice} role="status">{notice}</p> : null}
        {content}
      </div>
      {deleteTarget === null
        ? null
        : (
          <DeleteProjectDialog
            project={deleteTarget}
            t={t}
            onClose={() => { setDeleteTarget(null) }}
            onConfirm={async () => {
              if (source.trashProject === undefined) return
              await source.trashProject({ projectId: deleteTarget.id, baseRev: deleteTarget.rev })
              setDeleteTarget(null)
              setReload(value => value + 1)
            }}
          />
        )}
      <ContextMenu
        open={contextMenu !== null}
        point={contextMenu === null ? null : { x: contextMenu.x, y: contextMenu.y }}
        label={t("projectContextMenu")}
        items={contextMenu === null
          ? []
          : [
            { id: "open", label: t("contextOpenIssue"), icon: <ArrowUpRight size={14} strokeWidth={1.5} />, onSelect: () => { openProject(contextMenu.project) } },
            { id: "copy-link", label: t("contextCopyLink"), icon: <LinkIcon size={14} strokeWidth={1.5} />, onSelect: () => { void copyText(projectLink(contextMenu.project.id)) } },
            { id: "copy-id", label: t("contextCopyId"), icon: <Copy size={14} strokeWidth={1.5} />, onSelect: () => { void copyText(contextMenu.project.id) } },
            ...(source.trashProject === undefined
              ? []
              : [{
                id: "delete",
                label: t("deleteProjectTitle"),
                icon: <Trash2 size={14} strokeWidth={1.5} />,
                danger: true,
                separatorBefore: true,
                onSelect: () => { setDeleteTarget(contextMenu.project) },
              }]),
          ]}
        onClose={() => { setContextMenu(null) }}
      />
      {createOpen
        ? (
          <ProjectCreateDialog
            source={source}
            t={t}
            onClose={() => { setCreateOpen(false) }}
            onCreated={(created) => {
              setNotice(t("projectCreated", { title: created.title }))
              setReload((value) => value + 1)
              setCreateOpen(false)
              openProject(created)
            }}
          />
        )
        : null}
    </div>
  )
}
