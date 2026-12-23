/**
 * Project-scoped work-item views: a built-in "all" lens plus server-persisted
 * saved views, rendered with the shared list/board toolbar and templates. The
 * owning project filter is always injected by this surface; view configs never
 * carry a projectId.
 *
 * @module @matter/ui-matter/client/views/ProjectIssueTabs
 */

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react"
import { ChevronLeft, ChevronRight, Link2 } from "lucide-react"
import type {
  IssueDto, ListSavedViewsRequest, MatterIssueSource, ProjectMilestoneDto, SavedViewConfig, SavedViewDto,
} from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import { BoardView, type BoardColumnModel } from "./BoardView.tsx"
import { ListToolbar } from "./ListToolbar.tsx"
import { FilterPanel } from "./FilterPanel.tsx"
import { DisplayPanel } from "./DisplayPanel.tsx"
import { TimelineView } from "./TimelineView.tsx"
import { issueMilestoneMarkers, issueTimelineGroups, issueTimelineUnscheduled } from "./issue-timeline.tsx"
import { parseTimelineViewSettings } from "../timeline-model.ts"
import { dateRange } from "../timeline-model.ts"
import { IssueCreateDialog } from "./IssueCreateDialog.tsx"
import { ProjectLinkIssuesDialog } from "./ProjectLinkIssuesDialog.tsx"
import { ComposeIcon, PriorityIcon, StatusIcon } from "./icons.tsx"
import { ListTemplate, type TemplateGroup, type TemplateListState, type TemplateRow } from "../templates/index.ts"
import {
  applyIssueView,
  countIssues,
  groupIssuesBy,
  priorityLabelKey,
  sortIssues,
  statusLabelKey,
  typeLabelKey,
} from "../domain/index.ts"
import {
  addView,
  BUILTIN_VIEW_ID,
  DEFAULT_PROPERTIES,
  defaultSortDir,
  defaultView,
  deleteView,
  EMPTY_FILTER,
  isDisplayDefault,
  nextViewName,
  patchView,
  renameView,
  resetDisplay,
  selectView,
  updateActiveView,
  type DisplayProperties,
  type DisplayProperty,
  type FilterCondition,
  type IssueGroupBy,
  type IssueSort,
  type IssueViewConfig,
  type IssueViewState,
  type SortDirection,
} from "../views.ts"
import workspaceCss from "./workspace.module.css"
import vcss from "./project-views.module.css"

/** Props of the project work-item views surface. */
export interface ProjectIssueTabsProps {
  readonly source: MatterIssueSource
  readonly t: Translate
  readonly projectId: string
  readonly archived: boolean
  /** Open one work item in the project page's issue detail view. */
  readonly onOpenIssue?: (issue: IssueDto) => void
}

/** Built-in synthetic view id, never stored on the server. */
const BUILTIN_ID = `builtin:${BUILTIN_VIEW_ID}`
const PROPERTY_IDS: readonly DisplayProperty[] = ["labels", "due", "type", "created", "updated"]
const GROUP_BYS: readonly IssueGroupBy[] = ["status", "priority", "type", "none"]
const SORTS: readonly IssueSort[] = ["manual", "priority", "created", "updated", "due", "title"]
const DIRECTIONS: readonly SortDirection[] = ["asc", "desc"]

function requestId(): string {
  const random = globalThis.crypto?.randomUUID?.()
  return random ?? `view-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

function builtinView(t: Translate): IssueViewConfig {
  return { ...defaultView(t("projectIssuesAll")), id: BUILTIN_ID }
}

/** Convert a stored saved-view DTO into the local view shape. */
export function viewOfSaved(saved: SavedViewDto, t: Translate): IssueViewConfig {
  const config = saved.config
  if (config === null || typeof config !== "object") {
    return { ...defaultView(saved.name), id: saved.id }
  }
  const base = defaultView(saved.name)
  const filter = config.filter !== undefined && Array.isArray(config.filter.conditions)
    ? config.filter.conditions
      .filter(condition => typeof condition.field === "string" && typeof condition.op === "string")
      .map(condition => ({
        field: condition.field as FilterCondition["field"],
        op: condition.op as FilterCondition["op"],
        value: typeof condition.value === "string" ? condition.value : "",
      }))
    : []
  const logic = config.filter?.logic === "or" ? "or" : "and"
  const properties: DisplayProperties = config.display?.properties === undefined
    ? { ...DEFAULT_PROPERTIES }
    : {
      labels: config.display.properties.includes("labels"),
      due: config.display.properties.includes("due"),
      type: config.display.properties.includes("type"),
      created: config.display.properties.includes("created"),
      updated: config.display.properties.includes("updated"),
    }
  const groupBy = GROUP_BYS.includes(config.groupBy as IssueGroupBy) ? config.groupBy as IssueGroupBy : base.groupBy
  const sort = SORTS.includes(config.sort as IssueSort) ? config.sort as IssueSort : base.sort
  const sortDir = DIRECTIONS.includes(config.sortDir as SortDirection) ? config.sortDir as SortDirection : base.sortDir
  return {
    ...base,
    id: saved.id,
    name: saved.name,
    type: config.type === "board" ? "board" : config.type === "timeline" ? "timeline" : "list",
    groupBy,
    sort,
    sortDir,
    compact: config.display?.compact === true,
    groupColor: config.display?.groupColor !== false,
    showEmptyGroups: config.display?.showEmptyGroups === true,
    timeline: parseTimelineViewSettings(config.display?.timeline),
    properties,
    filter: { logic, conditions: filter },
    query: typeof config.query === "string" ? config.query : "",
  }
}

/** Convert one local view into a persisted saved-view config. */
export function savedConfigOf(view: IssueViewConfig): SavedViewConfig {
  const type: SavedViewConfig["type"] = view.type
  const enabled = PROPERTY_IDS.filter(id => view.properties[id])
  return {
    version: 1,
    type,
    ...(view.query.trim() === "" ? {} : { query: view.query }),
    filter: {
      logic: view.filter.logic,
      conditions: view.filter.conditions.map(condition => ({
        field: condition.field,
        op: condition.op,
        value: condition.value ?? "",
      })),
    },
    groupBy: view.groupBy,
    sort: view.sort,
    sortDir: view.sortDir,
    display: {
      compact: view.compact,
      showEmptyGroups: view.showEmptyGroups,
      groupColor: view.groupColor,
      properties: enabled,
      timeline: { ...view.timeline },
    },
  }
}

function groupLabel(groupBy: IssueGroupBy, key: string, t: Translate): string {
  switch (groupBy) {
    case "status": return t(statusLabelKey(key))
    case "priority": return t(priorityLabelKey(key))
    case "type": return t(typeLabelKey(key))
    default: return key === "" ? t("projectView_default") : key
  }
}

function rowOf(issue: IssueDto, t: Translate, properties: DisplayProperties): TemplateRow {
  const trailing: ReactNode[] = []
  if (properties.labels) {
    for (const label of (issue.labels ?? []).slice(0, 2)) {
      trailing.push(<span key={`label:${label}`} className={workspaceCss.labelChip} title={label}><span className={workspaceCss.labelText}>{label}</span></span>)
    }
  }
  if (properties.due && issue.dueDate !== undefined) {
    trailing.push(<span key="due" className={workspaceCss.dueDate} title={`${t("field_due")}: ${issue.dueDate}`}>{issue.dueDate}</span>)
  }
  if (properties.type) trailing.push(<span key="type" className={workspaceCss.labelChip}>{t(typeLabelKey(issue.issueType))}</span>)
  const title = issue.title.trim() === "" ? t("untitledIssue") : issue.title
  return {
    key: issue.id,
    leading: (
      <>
        <span className={workspaceCss.priorityMark} data-priority={issue.priority ?? "none"} title={t(priorityLabelKey(issue.priority))}>
          <PriorityIcon priority={issue.priority} />
        </span>
        <span className={workspaceCss.issueId}>{issue.id}</span>
        <span className={workspaceCss.statusMark} data-status={issue.status} title={t(statusLabelKey(issue.status))}>
          <StatusIcon status={issue.status} />
        </span>
      </>
    ),
    title,
    trailing,
    rowProps: {
      "data-issue-id": issue.id,
      "data-milestone-id": issue.milestoneId ?? "__none",
    },
  }
}

/** Render project-scoped work-item view tabs. */
export function ProjectIssueTabs(props: ProjectIssueTabsProps): ReactNode {
  const { source, t, projectId, archived, onOpenIssue } = props
  const [load, setLoad] = useState<{ status: "loading" } | { status: "error"; message: string } | { status: "ready"; issues: readonly IssueDto[] }>({ status: "loading" })
  const [viewState, setViewState] = useState<IssueViewState>(() => ({ views: [builtinView(t)], activeId: BUILTIN_ID }))
  const [milestones, setMilestones] = useState<readonly ProjectMilestoneDto[]>([])
  const [saveError, setSaveError] = useState<string | null>(null)
  const [reorderBusy, setReorderBusy] = useState(false)
  const [rescheduleError, setRescheduleError] = useState<string | null>(null)
  const [reload, setReload] = useState(0)
  const [createOpen, setCreateOpen] = useState(false)
  const [linkOpen, setLinkOpen] = useState(false)
  const serverViewsRef = useRef<Map<string, SavedViewDto>>(new Map())
  const timersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map())
  const stateRef = useRef(viewState)
  stateRef.current = viewState
  const loadViews = useCallback((): void => {
    const listViews = source.listViews
    if (listViews === undefined) return
    const request: ListSavedViewsRequest = { scopeKind: "project", scopeId: projectId }
    listViews.call(source, request).then((saved) => {
      const map = new Map<string, SavedViewDto>()
      for (const entry of saved) map.set(entry.id, entry)
      serverViewsRef.current = map
      setViewState(current => {
        const active = current.views.find(view => view.id === current.activeId)
        const builtin = current.views.find(view => view.id === BUILTIN_ID) ?? builtinView(t)
        const next = [builtin, ...saved.map(entry => viewOfSaved(entry, t))]
        // Keep local edits to the built-in while replacing server-backed tabs.
        const keepBuiltin = active?.id === BUILTIN_ID ? { ...builtin, ...active, id: BUILTIN_ID, builtin: true } : builtin
        const activeId = next.some(view => view.id === current.activeId) ? current.activeId : BUILTIN_ID
        return { views: [keepBuiltin, ...next.slice(1)], activeId }
      })
    }).catch((caught: unknown) => {
      setSaveError(caught instanceof Error ? caught.message : String(caught))
    })
  }, [source, projectId, t])

  useEffect(() => {
    let alive = true
    setLoad({ status: "loading" })
    const list = source.list
    Promise.resolve(list.call(source, { projectId })).then((issues) => {
      if (alive) setLoad({ status: "ready", issues: issues.filter(issue => issue.projectId === projectId) })
    }).catch((caught: unknown) => {
      if (alive) setLoad({ status: "error", message: caught instanceof Error ? caught.message : String(caught) })
    })
    return () => { alive = false }
  }, [source, projectId, reload])

  useEffect(() => {
    loadViews()
    return () => {
      for (const timer of timersRef.current.values()) clearTimeout(timer)
      timersRef.current.clear()
    }
  }, [loadViews])

  useEffect(() => {
    if (source.listMilestones === undefined) {
      setMilestones([])
      return
    }
    let alive = true
    source.listMilestones(projectId).then((entries) => {
      if (alive) setMilestones(entries)
    }).catch(() => {
      if (alive) setMilestones([])
    })
    return () => { alive = false }
  }, [source, projectId])

  const schedulePersist = useCallback((view: IssueViewConfig): void => {
    if (view.id === BUILTIN_ID || archived || source.updateView === undefined) return
    const existing = timersRef.current.get(view.id)
    if (existing !== undefined) clearTimeout(existing)
    const timer = setTimeout(() => {
      timersRef.current.delete(view.id)
      const server = serverViewsRef.current.get(view.id)
      if (server === undefined || source.updateView === undefined) return
      source.updateView({
        viewId: server.id,
        baseRev: server.rev,
        patch: { config: savedConfigOf(view) },
      }).then((updated) => {
        serverViewsRef.current.set(view.id, updated)
        setSaveError(null)
      }).catch((caught: unknown) => {
        setSaveError(caught instanceof Error ? caught.message : String(caught))
      })
    }, 400)
    timersRef.current.set(view.id, timer)
  }, [archived, source])

  const patchTimeline = (update: Partial<IssueViewConfig["timeline"]>): void => {
    setViewState(current => {
      const currentView = current.views.find(view => view.id === current.activeId)
      if (currentView === undefined) return current
      const changed = patchView(current, current.activeId, { timeline: { ...currentView.timeline, ...update } })
      const active = changed.views.find(view => view.id === changed.activeId)
      if (active !== undefined) schedulePersist(active)
      return changed
    })
  }

  const rescheduleIssue = (issue: IssueDto, next: { readonly startDate: string; readonly endDate: string }): void => {
    const updateIssue = source.updateIssue
    if (updateIssue === undefined) return
    setRescheduleError(null)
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
      setRescheduleError(caught instanceof Error ? caught.message : String(caught))
    })
  }

  const actions = {
    update: (state: IssueViewState, viewId: string, update: (view: IssueViewConfig) => IssueViewConfig): IssueViewState => {
      const next = {
        ...state,
        views: state.views.map(view => view.id === viewId ? update(view) : view),
      }
      const changed = next.views.find(view => view.id === viewId)
      if (changed !== undefined) schedulePersist(changed)
      return next
    },
    rename: (state: IssueViewState, viewId: string, name: string): IssueViewState => {
      if (archived || viewId === BUILTIN_ID) return state
      const next = renameView(state, viewId, name)
      if (viewId === BUILTIN_ID) return state
      const server = serverViewsRef.current.get(viewId)
      const renamed = next.views.find(view => view.id === viewId)
      if (server !== undefined && renamed !== undefined && source.updateView !== undefined) {
        source.updateView({ viewId: server.id, baseRev: server.rev, patch: { name: renamed.name } }).then((updated) => {
          serverViewsRef.current.set(viewId, updated)
        }).catch((caught: unknown) => {
          setSaveError(caught instanceof Error ? caught.message : String(caught))
        })
      }
      return next
    },
    remove: (state: IssueViewState, viewId: string): IssueViewState => {
      if (archived || viewId === BUILTIN_ID) return state
      const next = deleteView(state, viewId)
      const server = serverViewsRef.current.get(viewId)
      if (server !== undefined && source.deleteView !== undefined) {
        source.deleteView({ viewId: server.id, baseRev: server.rev }).then(() => {
          serverViewsRef.current.delete(viewId)
        }).catch((caught: unknown) => {
          setSaveError(caught instanceof Error ? caught.message : String(caught))
        })
      }
      return next
    },
    select: (state: IssueViewState, viewId: string): IssueViewState => selectView(state, viewId),
    add: (state: IssueViewState, from: IssueViewConfig, format: (index: number) => string) => {
      if (archived) return { state, view: from }
      const tempId = `pending-${Date.now().toString(36)}`
      const seeded: IssueViewState = { ...state, views: [...state.views, { ...from, id: tempId, name: nextViewName(state.views, format), builtin: false }] }
      const added = addView({ ...state, views: state.views }, from, format)
      const view: IssueViewConfig = added.view
      const nextState: IssueViewState = { views: [...state.views, view], activeId: view.id }
      if (source.createView === undefined) return { state: nextState, view }
      const config = savedConfigOf(view)
      source.createView({
        requestId: requestId(),
        scopeKind: "project",
        scopeId: projectId,
        name: view.name,
        config,
      }).then((created) => {
        serverViewsRef.current.set(view.id, created)
        const finalName = stateRef.current.views.find(entry => entry.id === view.id)?.name ?? created.name
        if (source.updateView !== undefined && finalName !== created.name) {
          return source.updateView({ viewId: created.id, baseRev: created.rev, patch: { name: finalName } }).then((updated) => {
            serverViewsRef.current.set(view.id, updated)
          })
        }
        return undefined
      }).catch((caught: unknown) => {
        setSaveError(caught instanceof Error ? caught.message : String(caught))
      })
      void seeded
      return { state: nextState, view }
    },
  }

  const activeView = viewState.views.find(view => view.id === viewState.activeId) ?? viewState.views[0] ?? builtinView(t)
  const userViews = viewState.views.filter(view => view.id !== BUILTIN_ID)
  const activeUserIndex = userViews.findIndex(view => view.id === activeView.id)
  const canMoveEarlier = activeUserIndex > 0 && !archived && !reorderBusy && source.reorderViews !== undefined
  const canMoveLater = activeUserIndex >= 0 && activeUserIndex < userViews.length - 1 && !archived && !reorderBusy && source.reorderViews !== undefined

  const moveActiveView = async (delta: -1 | 1): Promise<void> => {
    if (archived || reorderBusy || source.reorderViews === undefined) return
    const index = userViews.findIndex(view => view.id === activeView.id)
    const target = index + delta
    if (index < 0 || target < 0 || target >= userViews.length) return
    const localIds = userViews.map(view => view.id)
    const moved = localIds[index]
    const swapped = localIds[target]
    if (moved === undefined || swapped === undefined) return
    localIds[index] = swapped
    localIds[target] = moved
    const serverIds: string[] = []
    for (const localId of localIds) {
      const server = serverViewsRef.current.get(localId)
      if (server === undefined) return
      serverIds.push(server.id)
    }
    setReorderBusy(true)
    setSaveError(null)
    try {
      const updated = await source.reorderViews({ scopeKind: "project", scopeId: projectId, ids: serverIds })
      const previous = new Map([...serverViewsRef.current.entries()].map(([localId, saved]) => [saved.id, localId]))
      for (const saved of updated) {
        const localId = previous.get(saved.id) ?? saved.id
        serverViewsRef.current.set(localId, saved)
      }
      setViewState(current => {
        const byId = new Map(current.views.map(view => [view.id, view]))
        const builtin = current.views.find(view => view.id === BUILTIN_ID) ?? builtinView(t)
        const ordered = localIds.flatMap((id) => {
          const view = byId.get(id)
          return view === undefined ? [] : [view]
        })
        return { views: [builtin, ...ordered], activeId: current.activeId }
      })
    } catch (caught: unknown) {
      setSaveError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      setReorderBusy(false)
    }
  }

  const issues = load.status === "ready" ? load.issues : []
  const canCreate = !archived
  const canLink = !archived && source.updateIssue !== undefined
  const emptyActions = canCreate || canLink
    ? (
      <div className={vcss.emptyActions} data-project-issues-empty-actions="">
        {canCreate
          ? (
            <button
              type="button"
              className={vcss.emptyPrimary}
              data-project-issue-create=""
              onClick={() => { setCreateOpen(true) }}
            >
              <ComposeIcon />
              <span>{t("createIssue")}</span>
            </button>
          )
          : null}
        {canLink
          ? (
            <button
              type="button"
              className={vcss.emptySecondary}
              data-project-issue-link=""
              onClick={() => { setLinkOpen(true) }}
            >
              <Link2 size={16} strokeWidth={1.5} aria-hidden="true" />
              <span>{t("linkIssueAdd")}</span>
            </button>
          )
          : null}
      </div>
    )
    : undefined
  const shaped = applyIssueView(issues, activeView)
  const sorted = sortIssues(shaped, activeView.sort, activeView.sortDir)
  const groups = groupIssuesBy(sorted, activeView.groupBy, activeView.showEmptyGroups)

  const toolbar = (
    <ListToolbar
      viewState={viewState}
      activeView={activeView}
      onChangeViewState={setViewState}
      actions={actions}
      count={load.status === "ready" ? countIssues(shaped) : undefined}
      searchable={load.status === "ready" && issues.length > 0}
      filter={{
        count: activeView.filter.conditions.length,
        panel: (
          <FilterPanel
            filter={activeView.filter}
            milestones={milestones}
            t={t}
            onChange={(filter) => {
              setViewState(current => {
                const changed = updateActiveView(current, view => ({ ...view, filter }))
                const active = changed.views.find(view => view.id === changed.activeId)
                if (active !== undefined) schedulePersist(active)
                return changed
              })
            }}
          />
        ),
      }}
      display={{
        changed: !isDisplayDefault(activeView),
        panel: (
          <DisplayPanel
            view={activeView}
            onPatch={(patch) => {
              setViewState(current => {
                const changed = patchView(current, current.activeId, patch)
                const active = changed.views.find(view => view.id === changed.activeId)
                if (active !== undefined) schedulePersist(active)
                return changed
              })
            }}
            onReset={() => {
              setViewState(current => {
                const changed = updateActiveView(current, resetDisplay)
                const active = changed.views.find(view => view.id === changed.activeId)
                if (active !== undefined) schedulePersist(active)
                return changed
              })
            }}
            t={t}
          />
        ),
      }}
      secondaryActions={canLink
        ? [{
          id: "link-issues",
          label: t("linkIssueAdd"),
          icon: <Link2 size={16} strokeWidth={1.5} aria-hidden="true" />,
          attrs: { "data-project-issue-link": "" },
          onClick: () => { setLinkOpen(true) },
        }]
        : undefined}
      {...(canCreate
        ? {
          create: {
            label: t("createIssue"),
            attrs: { "data-project-issue-create": "" },
            onClick: () => { setCreateOpen(true) },
          },
        }
        : {})}
      viewsReadOnly={archived}
      extraActions={archived || userViews.length === 0
        ? undefined
        : (
          <span className={vcss.viewMoveGroup} data-project-view-reorder-group="">
            <button
              type="button"
              className={vcss.viewMoveBtn}
              aria-label={t("viewMoveEarlier")}
              title={t("viewMoveEarlier")}
              data-project-view-reorder="earlier"
              disabled={!canMoveEarlier}
              onClick={() => { void moveActiveView(-1) }}
            >
              <ChevronLeft size={14} strokeWidth={1.5} aria-hidden="true" />
            </button>
            <button
              type="button"
              className={vcss.viewMoveBtn}
              aria-label={t("viewMoveLater")}
              title={t("viewMoveLater")}
              data-project-view-reorder="later"
              disabled={!canMoveLater}
              onClick={() => { void moveActiveView(1) }}
            >
              <ChevronRight size={14} strokeWidth={1.5} aria-hidden="true" />
            </button>
          </span>
        )}
      t={t}
    />
  )

  let body: ReactNode
  if (load.status === "loading") {
    body = <div className={workspaceCss.stateBox}>{t("loading")}</div>
  } else if (load.status === "error") {
    body = (
      <div className={workspaceCss.stateBox} role="alert">
        {load.message}
        <button type="button" className={workspaceCss.retry} onClick={() => { setReload(value => value + 1) }}>{t("retry")}</button>
      </div>
    )
  } else if (sorted.length === 0) {
    body = (
      <div className={workspaceCss.stateBox} data-project-issues-empty>
        <span>{t("projectIssuesEmpty")}</span>
        {issues.length === 0 ? emptyActions : null}
      </div>
    )
  } else if (activeView.type === "board") {
    const columns: BoardColumnModel[] = groups.map(group => ({
      key: group.key,
      label: groupLabel(activeView.groupBy, group.key, t),
      count: group.issues.length,
      attrs: { "data-group": group.key },
      cards: group.issues.map(issue => ({
        key: issue.id,
        title: issue.title,
        meta: (
          <span className={workspaceCss.cardMeta}>
            <span className={workspaceCss.cardId}><span className={workspaceCss.dot} data-status={issue.status} aria-hidden="true" />{issue.id}</span>
          </span>
        ),
        attrs: { "data-issue-id": issue.id },
      })),
    }))
    body = <BoardView columns={columns} onOpen={(key) => {
      const issue = issues.find(entry => entry.id === key)
      if (issue !== undefined) onOpenIssue?.(issue)
    }} containerProps={{ "data-project-issues-board": "" }} />
  } else if (activeView.type === "timeline") {
    const dated = sorted.filter(issue => dateRange(issue.startDate, issue.dueDate) !== undefined)
    const undated = sorted.filter(issue => dateRange(issue.startDate, issue.dueDate) === undefined)
    const canReschedule = !archived && source.updateIssue !== undefined
    const timelineGroups = issueTimelineGroups(
      groupIssuesBy(dated, activeView.groupBy, activeView.showEmptyGroups),
      key => groupLabel(activeView.groupBy, key, t),
      activeView.properties,
      t,
      canReschedule ? { reschedulable: issue => issue.deletedAt === undefined } : undefined,
    )
    const markers = activeView.timeline.showMilestones ? issueMilestoneMarkers(milestones) : []
    body = (
      <div data-project-issues-timeline="">
        <TimelineView
          key={activeView.id}
          groups={timelineGroups}
          t={t}
          zoom={activeView.timeline.zoom}
          onZoomChange={(zoom) => { patchTimeline({ zoom }) }}
          showHead={activeView.timeline.showHead}
          onShowHeadChange={(showHead) => { patchTimeline({ showHead }) }}
          showToday={activeView.timeline.showToday}
          showMilestones={activeView.timeline.showMilestones}
          columns={activeView.timeline.columns}
          markers={markers}
          onOpen={(id) => {
            const issue = issues.find(entry => entry.id === id)
            if (issue !== undefined) onOpenIssue?.(issue)
          }}
          emptyText={t("projectView_timelineEmpty")}
          {...(canReschedule
            ? {
              onReschedule: (id, next) => {
                const issue = issues.find(entry => entry.id === id)
                if (issue !== undefined) rescheduleIssue(issue, next)
              },
            }
            : {})}
          {...(activeView.timeline.showUnscheduled && undated.length > 0
            ? { unscheduled: issueTimelineUnscheduled(undated, t) }
            : {})}
        />
      </div>
    )
  } else {
    const templateGroups: TemplateGroup[] | undefined = activeView.groupBy === "none"
      ? undefined
      : groups.map(group => ({
        key: `${activeView.groupBy}:${group.key}`,
        label: groupLabel(activeView.groupBy, group.key, t),
        count: group.issues.length,
        rows: group.issues.map(issue => rowOf(issue, t, activeView.properties)),
      }))
    const rows = activeView.groupBy === "none" ? sorted.map(issue => rowOf(issue, t, activeView.properties)) : undefined
    const state: TemplateListState = "ready"
    body = (
      <ListTemplate
        state={state}
        {...(templateGroups === undefined ? {} : { groups: templateGroups })}
        {...(rows === undefined ? {} : { rows })}
        density={activeView.compact ? "compact" : "normal"}
        onRowClick={(key) => {
          const issue = issues.find(entry => entry.id === key)
          if (issue !== undefined) onOpenIssue?.(issue)
        }}
        containerProps={{ "data-matter-list": "project-issues", "data-project-issues-view": activeView.id }}
      />
    )
  }

  return (
    <div className={vcss.projectIssueTabs} data-project-issue-tabs="">
      {toolbar}
      {saveError === null
        ? null
        : <p className={workspaceCss.stateHint} role="alert">{t("projectIssueViewSaveFailed")}: {saveError}</p>}
      {rescheduleError === null
        ? null
        : <p className={workspaceCss.stateHint} role="alert" data-project-issue-reschedule-error="">{rescheduleError}</p>}
      {body}
      {createOpen
        ? (
          <IssueCreateDialog
            source={source}
            t={t}
            initialProjectId={projectId}
            onClose={() => { setCreateOpen(false) }}
            onCreated={(_created, continueCreating) => {
              setReload(value => value + 1)
              if (!continueCreating) setCreateOpen(false)
            }}
          />
        )
        : null}
      {linkOpen
        ? (
          <ProjectLinkIssuesDialog
            source={source}
            t={t}
            projectId={projectId}
            onClose={() => { setLinkOpen(false) }}
            onLinked={() => { setReload(value => value + 1) }}
          />
        )
        : null}
    </div>
  )
}
