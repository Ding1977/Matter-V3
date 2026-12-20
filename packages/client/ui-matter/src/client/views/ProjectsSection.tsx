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
import type { MatterIssueSource, ProjectDto, ProjectProgressDto } from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import {
  activeProjectView,
  browserProjectViewStorage,
  deleteProjectView,
  duplicateProjectView,
  groupProjects,
  isProjectArchived,
  isProjectDisplayDefault,
  loadProjectViewState,
  nextProjectViewName,
  patchProjectView,
  projectProgressPercent,
  projectTimelineBar,
  projectTimelineBounds,
  renameProjectView,
  resetProjectDisplay,
  saveProjectViewState,
  selectProjectView,
  shapeProjects,
  type ProjectFilters,
  type ProjectGroupBy,
  type ProjectViewConfig,
  type ProjectViewState,
} from "../project-views.ts"
import {
  ListTemplate,
  TemplateStateSlot,
  type TemplateGroup,
  type TemplateListState,
  type TemplateRow,
} from "../templates/index.ts"
import { BoardView, type BoardColumnModel } from "./BoardView.tsx"
import { ListToolbar } from "./ListToolbar.tsx"
import { ProjectDisplayPanel, ProjectFilterPanel } from "./ProjectViewPanels.tsx"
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

/** Group icon for status/health groups. */
function GroupMark({ groupBy, value }: { readonly groupBy: ProjectGroupBy; readonly value: string }): ReactNode {
  if (groupBy === "status") return <span className={css.stateDot} data-status={value} aria-hidden="true" />
  if (groupBy === "health") {
    const status = value === "on-track" ? "completed" : value === "at-risk" ? "paused" : value === "off-track" ? "canceled" : ""
    return <span className={css.stateDot} data-status={status} data-health={value} aria-hidden="true" />
  }
  return <span className={css.stateDot} aria-hidden="true" />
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
    listProjects.call(source, { includeArchived: true }).then((projects) => {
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
  const shaped = useMemo(() => shapeProjects(projects, view), [projects, view])
  const grouped = useMemo(() => groupProjects(shaped, view), [shaped, view])
  const patchActive = (patch: Partial<Omit<ProjectViewConfig, "id" | "name" | "builtin">>): void => {
    setViewState(current => patchProjectView(current, current.activeId, patch))
  }
  const patchFilters = (patch: Partial<ProjectFilters>): void => {
    patchActive({ filters: { ...view.filters, ...patch } })
  }
  const clearFilters = (): void => {
    patchActive({ filters: { ...view.filters, status: "all", priority: "all", health: "all", lead: "", label: "" }, query: "" })
  }
  const activeFilterCount = [
    view.filters.status !== "all", view.filters.priority !== "all", view.filters.health !== "all",
    view.filters.lead.trim() !== "", view.filters.label.trim() !== "",
  ].filter(Boolean).length
  const noMatches = load.status === "ready" && projects.length > 0 && shaped.length === 0
  const filterLabel = activeFilterCount > 0 ? t("filterActive", { count: activeFilterCount }) : t("filterLabel")

  const rowOf = (project: ProjectDto): TemplateRow => {
    const labels = project.labels ?? []
    const archived = isProjectArchived(project)
    return {
      key: project.id,
      leading: project.priority === undefined || project.priority === "none"
        ? <span className={css.stateDot} data-status={project.status} aria-hidden="true" />
        : <span className={css.prioChip} title={t(`priority_${project.priority}`)}><PriorityIcon priority={project.priority} /></span>,
      title: project.title,
      selected: selectedProjectId === project.id,
      trailing: (
        <>
          <span className={css.key} data-project-key>{project.key}</span>
          <span className={css.stateChip} data-status={project.status}>
            <span className={css.stateDot} aria-hidden="true" />
            {t(statusKey(project.status))}
          </span>
          {project.priority !== undefined && project.priority !== "none"
            ? <span className={css.prioChip}>{t(`priority_${project.priority}`)}</span>
            : null}
          {project.leadId !== undefined && project.leadId !== ""
            ? <span className={css.lead}>{t("projectLead")} · <span className={css.leadName}>{project.leadId}</span></span>
            : null}
          {project.health !== undefined
            ? <span className={css.stateChip} data-project-health={project.health}>{t(`health_${project.health}`)}</span>
            : null}
          {project.targetDate !== undefined
            ? <span className={css.created} title={t("projectEnd")}>{project.targetDate}</span>
            : null}
          {archived ? <span className={css.chip}>{t("projectStatus_archived")}</span> : null}
          {labels.length > 0
            ? <span className={css.chip} title={labels.join(", ")}>{labels[0]}{labels.length > 1 ? ` +${String(labels.length - 1)}` : ""}</span>
            : null}
          <span className={css.created} data-project-progress>{progressLabel(project.progress, t)}</span>
        </>
      ),
      rowProps: { "data-project-id": project.id },
    }
  }

  const openProject = (project: ProjectDto): void => { onOpenProject?.(project) }
  const openByKey = (key: string): void => {
    const project = shaped.find(entry => entry.id === key)
    if (project !== undefined) openProject(project)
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
      formatCount={(count) => t("projectCount", { count })}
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
            filters={view.filters}
            activeCount={activeFilterCount}
            onChange={patchFilters}
            onClear={clearFilters}
            t={t}
          />
        ),
      }}
      display={{
        changed: !isProjectDisplayDefault(view),
        panel: (
          <ProjectDisplayPanel
            view={view}
            onPatch={patchActive}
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
    const groups: TemplateGroup[] | undefined = view.groupBy === "none"
      ? undefined
      : grouped.map(group => ({
        key: group.key,
        label: groupLabel(view.groupBy, group.key, t),
        icon: <GroupMark groupBy={view.groupBy} value={group.key} />,
        count: group.projects.length,
        rows: group.projects.map(rowOf),
        groupProps: { "data-project-group": group.key },
      }))
    const rows = view.groupBy === "none" ? shaped.map(rowOf) : undefined
    content = (
      <ListTemplate
        state={listState}
        loading={loadingNode}
        empty={emptyNode}
        error={errorNode}
        {...(groups === undefined ? {} : { groups })}
        {...(rows === undefined ? {} : { rows })}
        density={view.compact ? "compact" : "normal"}
        onRowClick={(key) => {
          if (load.status === "ready") openByKey(key)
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
          return {
            key: project.id,
            title: project.title,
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
                {project.health !== undefined
                  ? <span className={css.chip} data-project-health={project.health}>{t(`health_${project.health}`)}</span>
                  : null}
                {project.targetDate !== undefined ? <span>{project.targetDate}</span> : null}
                {project.leadId !== undefined ? <span>{t("projectLead")} · {project.leadId}</span> : null}
                {labels.slice(0, 2).map(label => <span key={label} className={css.chip}>{label}</span>)}
              </span>
            ),
            details: percent === null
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
      content = <TemplateStateSlot state={listState} loading={loadingNode} empty={emptyNode} error={errorNode} />
    } else {
      const bounds = projectTimelineBounds(shaped)
      const dated = bounds === undefined ? [] : shaped.filter(project => projectTimelineBar(project, bounds) !== undefined)
      const undated = shaped.filter(project => bounds === undefined || projectTimelineBar(project, bounds) === undefined)
      content = (
        <div className={vcss.timeline} data-project-timeline>
          {bounds === undefined
            ? null
            : (
              <>
                <div className={vcss.timelineAxis}>
                  <span>{new Date(bounds.minDay * 86_400_000).toISOString().slice(0, 10)}</span>
                  <span>{t("projectView_timelineUnscheduled")}: {undated.length}</span>
                  <span>{new Date(bounds.maxDay * 86_400_000).toISOString().slice(0, 10)}</span>
                </div>
                {dated.map((project) => {
                  const bar = projectTimelineBar(project, bounds)!
                  const label = project.targetDate ?? project.startDate ?? ""
                  return (
                    <button
                      key={project.id}
                      type="button"
                      className={vcss.timelineRow}
                      data-project-id={project.id}
                      data-selected={selectedProjectId === project.id ? "true" : "false"}
                      onClick={() => { openProject(project) }}
                    >
                      <span className={vcss.timelineName}>
                        <span className={vcss.timelineTitle}>{project.title}</span>
                        <span className={vcss.timelineKey}>{project.key} · {t(statusKey(project.status))}</span>
                      </span>
                      <span className={vcss.timelineTrack}>
                        <span className={vcss.timelineBar} data-status={project.status} style={{ left: `${String(bar.left)}%`, width: `${String(bar.width)}%` }}>
                          <span className={vcss.timelineBarText}>{label}</span>
                        </span>
                      </span>
                    </button>
                  )
                })}
              </>
            )}
          {bounds === undefined && undated.length > 0
            ? <p className={vcss.timelineSection}>{t("projectView_timelineEmpty")}</p>
            : null}
          {undated.length > 0
            ? (
              <>
                <h3 className={vcss.timelineSection}>{t("projectView_timelineUnscheduled")} · {undated.length}</h3>
                <div className={vcss.timelineUnscheduled}>
                  {undated.map(project => (
                    <button key={project.id} type="button" data-project-id={project.id} onClick={() => { openProject(project) }}>
                      <PriorityIcon priority={project.priority ?? "none"} />
                      <span>{project.title}</span>
                      <span className={css.key}>{project.key}</span>
                    </button>
                  ))}
                </div>
              </>
            )
            : null}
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
