/**
 * Matter workspace tab body: header with section tabs, the work-item list and
 * board, and empty states for the sections without a body yet.
 *
 * The workspace lives in a right-sidebar page tab. It keeps its own section and
 * view selection; the list data arrives through a source port so this view can
 * be rendered with the Remote adapter or the sample source.
 *
 * @module @matter/ui-matter/client/views/WorkspaceView
 */

import { useEffect, useState, type DragEvent, type ReactNode } from "react"
import { ISSUE_PRIORITIES, ISSUE_STATUSES, ISSUE_TYPES } from "@matter/vocab"
import type {
  IssuesView,
  IssueDto,
  MatterIssueSource,
  MatterNamedRef,
  MatterSection,
  MatterSourceKind,
} from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import {
  countIssues,
  EMPTY_ISSUE_FILTERS,
  groupIssues,
  hasActiveIssueFilters,
  priorityLabelKey,
  priorityTone,
  selectIssues,
  statusLabelKey,
  typeLabelKey,
  type IssueGroup,
  type IssueFilterState,
  type IssueSort,
  type PriorityTone,
} from "../domain/index.ts"
import { ListTemplate, type TemplateGroup, type TemplateListState, type TemplateRow } from "../templates/index.ts"
import { EmptySectionIcon, PlusIcon, RefreshIcon } from "./icons.tsx"
import { IssueCreateDialog, newIssueRequestId } from "./IssueForms.tsx"
import { CloseGateDialog, StatusSelect, useIssueStatusMove, type IssueStatusMove } from "./IssueStatusControl.tsx"
import css from "./workspace.module.css"

/** Sections in display order. */
export const MATTER_SECTIONS: readonly { readonly id: MatterSection; readonly labelKey: string }[] = [
  { id: "projects", labelKey: "tab_projects" },
  { id: "issues", labelKey: "tab_issues" },
  { id: "docs", labelKey: "tab_docs" },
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

/** Tone class for a priority chip. */
const PRIORITY_CLASS: Readonly<Record<PriorityTone, string | undefined>> = {
  high: css.prioHigh,
  medium: css.prioMedium,
  low: css.prioLow,
  none: undefined,
}

const SORT_OPTIONS: readonly { readonly value: IssueSort; readonly labelKey: string }[] = [
  { value: "default", labelKey: "sortDefault" },
  { value: "updated", labelKey: "sortUpdated" },
  { value: "priority", labelKey: "sortPriority" },
  { value: "due", labelKey: "sortDue" },
]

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
  /** Bumped after a write so another page state can re-read the Host. */
  readonly revision?: number
  /** Open the newly created work item after the write succeeds. */
  readonly onIssueCreated?: (issue: IssueDto) => void
}

/** Load state of the work-item list. */
type Load =
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly message: string }
  | { readonly status: "ready"; readonly issues: readonly IssueDto[] }

/**
 * Status dot for rows and board columns.
 * @param props - status value.
 * @returns the dot.
 */
export function StatusDot({ status }: { readonly status: string }): ReactNode {
  return <span className={css.dot} data-status={status} aria-hidden="true" />
}

/** Build one list-template row from a work item. */
function rowOf(issue: IssueDto, t: Translate): TemplateRow {
  const toneClass = PRIORITY_CLASS[priorityTone(issue.priority)]
  return {
    key: issue.id,
    leading: <StatusDot status={issue.status} />,
    title: (
      <>
        <span className={css.issueId}>{issue.id}</span>
        {issue.title}
      </>
    ),
    trailing: toneClass === undefined
      ? undefined
      : <span className={`${css.prio} ${toneClass}`}>{t(priorityLabelKey(issue.priority))}</span>,
  }
}

/** View switch (list / board) plus count and the sample-data hint. */
function ViewToolbar(props: {
  readonly view: IssuesView
  readonly onView: (view: IssuesView) => void
  readonly count?: number
  readonly sample: boolean
  readonly t: Translate
}): ReactNode {
  const { view, onView, count, sample, t } = props
  return (
    <div className={css.toolbar}>
      <div className={css.seg} role="tablist" aria-label={t("viewLabel")}>
        <button
          type="button"
          role="tab"
          aria-selected={view === "list"}
          className={view === "list" ? `${css.segBtn} ${css.segBtnActive}` : css.segBtn}
          onClick={() => { onView("list") }}
        >
          {t("viewList")}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={view === "board"}
          className={view === "board" ? `${css.segBtn} ${css.segBtnActive}` : css.segBtn}
          onClick={() => { onView("board") }}
        >
          {t("viewBoard")}
        </button>
      </div>
      {count === undefined ? null : <span className={css.count}>{t("countIssues", { count })}</span>}
      {sample ? <span className={css.sampleHint}>{t("sampleHint")}</span> : null}
    </div>
  )
}

/** Shared filters for list and board. Keyword search covers id and title only. */
function IssueFilters(props: {
  readonly filter: IssueFilterState
  readonly onChange: (next: IssueFilterState) => void
  readonly onClear: () => void
  readonly projects: readonly MatterNamedRef[]
  readonly t: Translate
}): ReactNode {
  const { filter, onChange, onClear, projects, t } = props
  const update = (patch: Partial<IssueFilterState>): void => { onChange({ ...filter, ...patch }) }
  return (
    <div className={css.filters} role="group" aria-label={t("filterGroup")} data-matter-filters="">
      <input
        type="search"
        className={css.filterInput}
        value={filter.query}
        placeholder={t("filterSearch")}
        aria-label={t("filterSearch")}
        onChange={(event) => { update({ query: event.target.value }) }}
      />
      <select
        className={css.filterSelect}
        aria-label={t("field_status")}
        value={filter.status}
        onChange={(event) => { update({ status: event.target.value }) }}
      >
        <option value="all">{t("filterAll")}</option>
        {ISSUE_STATUSES.map((status) => (
          <option key={status} value={status}>{t(statusLabelKey(status))}</option>
        ))}
      </select>
      <select
        className={css.filterSelect}
        aria-label={t("field_priority")}
        value={filter.priority}
        onChange={(event) => { update({ priority: event.target.value }) }}
      >
        <option value="all">{t("filterAll")}</option>
        {ISSUE_PRIORITIES.map((priority) => (
          <option key={priority} value={priority}>{t(priorityLabelKey(priority))}</option>
        ))}
      </select>
      <select
        className={css.filterSelect}
        aria-label={t("field_type")}
        value={filter.issueType}
        onChange={(event) => { update({ issueType: event.target.value }) }}
      >
        <option value="all">{t("filterAll")}</option>
        {ISSUE_TYPES.map((type) => (
          <option key={type} value={type}>{t(typeLabelKey(type))}</option>
        ))}
      </select>
      <select
        className={css.filterSelect}
        aria-label={t("field_project")}
        value={filter.projectId}
        onChange={(event) => { update({ projectId: event.target.value }) }}
      >
        <option value="all">{t("filterAll")}</option>
        {projects.map((project) => (
          <option key={project.id} value={project.id}>{project.title}</option>
        ))}
      </select>
      <select
        className={css.filterSelect}
        aria-label={t("filterSort")}
        value={filter.sort}
        onChange={(event) => { update({ sort: event.target.value as IssueSort }) }}
      >
        {SORT_OPTIONS.map((option) => (
          <option key={option.value} value={option.value}>{t(option.labelKey)}</option>
        ))}
      </select>
      {hasActiveIssueFilters(filter)
        ? <button type="button" className={css.filterClear} onClick={onClear}>{t("clearFilters")}</button>
        : null}
    </div>
  )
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
      <span>{t("emptyIssuesTitle")}</span>
      <span className={css.stateHint}>{t("emptyIssuesBody")}</span>
    </>
  )
}

/** Empty search result with a local way back to the full list. */
function NoMatchesBox(props: { readonly t: Translate; readonly onClear: () => void }): ReactNode {
  const { t, onClear } = props
  return (
    <>
      <span>{t("noMatchesTitle")}</span>
      <span className={css.stateHint}>{t("noMatchesBody")}</span>
      <button type="button" className={css.retry} onClick={onClear}>{t("clearFilters")}</button>
    </>
  )
}

/** One board column. */
function BoardColumn(props: {
  readonly group: IssueGroup
  readonly t: Translate
  readonly onOpenIssue: (issue: IssueDto) => void
  readonly statusMove: IssueStatusMove
  readonly canMove: boolean
  readonly canDrop: boolean
  readonly dropActive: boolean
  readonly onDragStart: (issue: IssueDto) => void
  readonly onDragEnd: () => void
  readonly onDragOverColumn: () => void
  readonly onDragLeaveColumn: () => void
  readonly onDropColumn: () => void
}): ReactNode {
  const { group, t, onOpenIssue, statusMove, canDrop, canMove, dropActive } = props
  return (
    <section
      className={dropActive ? `${css.boardCol} ${css.boardColOver}` : css.boardCol}
      data-status={group.status}
      onDragOver={(event: DragEvent<HTMLElement>) => {
        if (!canDrop) return
        event.preventDefault()
        event.dataTransfer.dropEffect = "move"
        props.onDragOverColumn()
      }}
      onDragLeave={(event: DragEvent<HTMLElement>) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) props.onDragLeaveColumn()
      }}
      onDrop={(event: DragEvent<HTMLElement>) => {
        if (!canDrop) return
        event.preventDefault()
        props.onDropColumn()
      }}
    >
      <div className={css.boardHead}>
        <StatusDot status={group.status} />
        <span>{t(statusLabelKey(group.status))}</span>
        <span className={css.boardCount}>{group.issues.length}</span>
      </div>
      {group.issues.map((issue) => {
        const toneClass = PRIORITY_CLASS[priorityTone(issue.priority)]
        const busy = statusMove.busyIssue === issue.id
        return (
          <div
            key={issue.id}
            className={css.card}
            draggable={canMove && !busy}
            onDragStart={(event: DragEvent<HTMLElement>) => {
              if (busy) {
                event.preventDefault()
                return
              }
              event.dataTransfer.effectAllowed = "move"
              event.dataTransfer.setData("text/plain", issue.id)
              props.onDragStart(issue)
            }}
            onDragEnd={props.onDragEnd}
          >
            <button
              type="button"
              className={css.cardOpen}
              data-issue-id={issue.id}
              onClick={() => { onOpenIssue(issue) }}
            >
              <span className={css.cardTitle}>{issue.title}</span>
              <span className={css.cardMeta}>
                <span className={css.cardId}><StatusDot status={issue.status} />{issue.id}</span>
                {toneClass === undefined
                  ? null
                  : <span className={`${css.prio} ${toneClass}`}>{t(priorityLabelKey(issue.priority))}</span>}
              </span>
            </button>
            {canMove
              ? (
                <div className={css.cardMove}>
                  <StatusSelect
                    label={t("moveIssueLabel", { id: issue.id })}
                    value={issue.status}
                    t={t}
                    busy={busy}
                    onChange={(target) => { void statusMove.move(issue, target) }}
                  />
                </div>
              )
              : null}
            {statusMove.error?.issueId === issue.id
              ? <span className={css.cardError}>{statusMove.error.message}</span>
              : null}
          </div>
        )
      })}
    </section>
  )
}

/** Board view of the grouped work items. */
function Board(props: {
  readonly groups: readonly IssueGroup[]
  readonly t: Translate
  readonly onOpenIssue: (issue: IssueDto) => void
  readonly statusMove: IssueStatusMove
  readonly canMove: boolean
}): ReactNode {
  const [draggingId, setDraggingId] = useState<string | undefined>(undefined)
  const [overStatus, setOverStatus] = useState<string | undefined>(undefined)
  const dragging = props.groups.flatMap((group) => group.issues).find((issue) => issue.id === draggingId)
  return (
    <div className={css.board}>
      {props.groups.map((group) => {
        const canDrop = dragging !== undefined && dragging.status !== group.status
        return (
          <BoardColumn
            key={group.status}
            group={group}
            t={props.t}
            onOpenIssue={props.onOpenIssue}
            statusMove={props.statusMove}
            canMove={props.canMove}
            canDrop={canDrop}
            dropActive={canDrop && overStatus === group.status}
            onDragStart={(issue) => { setDraggingId(issue.id) }}
            onDragEnd={() => { setDraggingId(undefined); setOverStatus(undefined) }}
            onDragOverColumn={() => { setOverStatus(group.status) }}
            onDragLeaveColumn={() => {
              setOverStatus((current) => current === group.status ? undefined : current)
            }}
            onDropColumn={() => {
              if (dragging !== undefined && dragging.status !== group.status) {
                void props.statusMove.move(dragging, group.status)
              }
              setDraggingId(undefined)
              setOverStatus(undefined)
            }}
          />
        )
      })}
    </div>
  )
}

/** Work-items section: toolbar plus list or board, with loading/empty/error. */
function IssuesSection(props: {
  readonly load: Load
  readonly view: IssuesView
  readonly onView: (view: IssuesView) => void
  readonly sourceKind: MatterSourceKind
  readonly t: Translate
  readonly onOpenIssue: (issue: IssueDto) => void
  readonly onRetry: () => void
  readonly filter: IssueFilterState
  readonly onFilter: (next: IssueFilterState) => void
  readonly onClearFilters: () => void
  readonly projects: readonly MatterNamedRef[]
  readonly statusMove: IssueStatusMove
  readonly canMove: boolean
}): ReactNode {
  const {
    load, view, onView, sourceKind, t, onOpenIssue, onRetry, filter, onFilter, onClearFilters, projects,
    statusMove, canMove,
  } = props
  const allIssues = load.status === "ready" ? load.issues : []
  const visible = load.status === "ready" ? selectIssues(allIssues, filter) : []
  const count = load.status === "ready" ? countIssues(visible) : undefined
  const errorMessage = load.status === "error" ? load.message : undefined
  const noMatches = load.status === "ready" && allIssues.length > 0 && visible.length === 0
  const emptyNode = noMatches
    ? <NoMatchesBox t={t} onClear={onClearFilters} />
    : <EmptyBox t={t} />
  const toolbar = (
    <>
      <ViewToolbar view={view} onView={onView} count={count} sample={sourceKind === "sample"} t={t} />
      {load.status === "ready" && allIssues.length > 0
        ? <IssueFilters
          filter={filter}
          onChange={onFilter}
          onClear={onClearFilters}
          projects={projects}
          t={t}
        />
        : null}
    </>
  )

  if (view === "board") {
    if (load.status === "loading") {
      return <div className={css.section}>{toolbar}<div className={css.stateBox}>{t("loading")}</div></div>
    }
    if (load.status === "error") {
      return <div className={css.section}>{toolbar}<ErrorBox t={t} onRetry={onRetry} message={errorMessage} /></div>
    }
    const present = groupIssues(visible)
    const byStatus = new Map(present.map((group) => [group.status, group]))
    const groups: readonly IssueGroup[] = [
      ...ISSUE_STATUSES.map((status) => byStatus.get(status) ?? { status, issues: [] }),
      ...present.filter((group) => !(ISSUE_STATUSES as readonly string[]).includes(group.status)),
    ]
    return (
      <div className={css.section}>
        {toolbar}
        {visible.length === 0
          ? <div className={css.stateBox}>{emptyNode}</div>
          : <Board groups={groups} t={t} onOpenIssue={onOpenIssue} statusMove={statusMove} canMove={canMove} />}
      </div>
    )
  }

  const groups: TemplateGroup[] | undefined = load.status === "ready"
    ? groupIssues(visible).map((group) => ({
      key: group.status,
      label: t(statusLabelKey(group.status)),
      icon: <StatusDot status={group.status} />,
      count: group.issues.length,
      rows: group.issues.map((issue) => rowOf(issue, t)),
    }))
    : undefined
  const listState: TemplateListState = load.status === "loading"
    ? "loading"
    : load.status === "error"
      ? "error"
      : visible.length === 0
        ? "empty"
        : "ready"

  return (
    <div className={css.section}>
      <ListTemplate
        toolbar={toolbar}
        state={listState}
        loading={<span>{t("loading")}</span>}
        empty={emptyNode}
        error={<ErrorBox t={t} onRetry={onRetry} message={errorMessage} />}
        {...(groups === undefined ? {} : { groups })}
        density="normal"
        onRowClick={(key) => {
          if (load.status !== "ready") return
          const issue = visible.find((entry) => entry.id === key)
          if (issue !== undefined) onOpenIssue(issue)
        }}
        containerProps={{ "data-matter-list": "issues" }}
      />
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
  const { source, sourceKind, t, onOpenIssue, revision = 0, onIssueCreated } = props
  const [section, setSection] = useState<MatterSection>("issues")
  const [view, setView] = useState<IssuesView>("list")
  const [load, setLoad] = useState<Load>({ status: "loading" })
  const [reload, setReload] = useState(0)
  const [filter, setFilter] = useState<IssueFilterState>(EMPTY_ISSUE_FILTERS)
  const [projectRefs, setProjectRefs] = useState<readonly MatterNamedRef[]>([])
  const [createRequestId, setCreateRequestId] = useState<string | undefined>(undefined)

  useEffect(() => {
    let alive = true
    setLoad({ status: "loading" })
    source.list(reload > 0 ? { refresh: true } : undefined).then((issues) => {
      if (alive) setLoad({ status: "ready", issues })
    }).catch((error: unknown) => {
      if (alive) setLoad({ status: "error", message: error instanceof Error ? error.message : String(error) })
    })
    return () => { alive = false }
  }, [source, reload, revision])

  useEffect(() => {
    let alive = true
    if (source.projects === undefined) {
      setProjectRefs([])
      return () => { alive = false }
    }
    source.projects().then((refs) => {
      if (alive) setProjectRefs(refs)
    }).catch(() => {
      if (alive) setProjectRefs([])
    })
    return () => { alive = false }
  }, [source])

  const retry = (): void => { setReload((value) => value + 1) }
  const clearFilters = (): void => { setFilter(EMPTY_ISSUE_FILTERS) }
  const statusMove = useIssueStatusMove(source, t, (detail) => {
    setLoad((current) => current.status === "ready"
      ? {
        status: "ready",
        issues: current.issues.map((issue) => issue.id === detail.issue.id ? detail.issue : issue),
      }
      : current)
  }, (issue) => {
    setLoad((current) => current.status === "ready"
      ? {
        status: "ready",
        issues: current.issues.map((entry) => entry.id === issue.id ? issue : entry),
      }
      : current)
  })
  const canMoveStatus = source.setStatus !== undefined

  const projectTitles = new Map(projectRefs.map((project) => [project.id, project.title]))
  const projectIds = load.status === "ready"
    ? [...new Set(load.issues
      .map((issue) => issue.projectId)
      .filter((id): id is string => id !== undefined))]
    : []
  const projectsInUse: readonly MatterNamedRef[] = projectIds
    .map((id) => ({ id, title: projectTitles.get(id) ?? id }))
    .sort((left, right) => left.title.localeCompare(right.title))
  // Filters only offer projects that actually occur in the list; the create
  // form needs every project, including a project with zero work items.
  const allProjects: readonly MatterNamedRef[] = projectRefs.length > 0 ? projectRefs : projectsInUse

  return (
    <div className={css.root} data-matter-view="workspace">
      <header className={css.header}>
        <div className={css.head}>
          <div className={css.heading}>
            <h1 className={css.title}>{t("panel")}</h1>
            <p className={css.intro}>{t("intro")}</p>
          </div>
          <div className={css.actions}>
            <button type="button" className={`${css.btn} ${css.btnOutline}`} onClick={retry}>
              <RefreshIcon />
              {t("refresh")}
            </button>
            <button
              type="button"
              className={`${css.btn} ${css.btnPrimary}`}
              disabled={sourceKind === "sample" || source.create === undefined}
              title={sourceKind === "sample" || source.create === undefined ? t("sampleReadOnly") : undefined}
              onClick={() => {
                if (sourceKind === "sample" || source.create === undefined) return
                setCreateRequestId(newIssueRequestId())
              }}
            >
              <PlusIcon />
              {t("createIssue")}
            </button>
          </div>
        </div>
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
      </header>
      <div className={css.body}>
        {section === "issues"
          ? (
            <IssuesSection
              load={load}
              view={view}
              onView={setView}
              sourceKind={sourceKind}
              t={t}
              onOpenIssue={onOpenIssue}
              onRetry={retry}
              filter={filter}
              onFilter={setFilter}
              onClearFilters={clearFilters}
              projects={projectsInUse}
              statusMove={statusMove}
              canMove={canMoveStatus}
            />
          )
          : <EmptySection section={section} t={t} />}
      </div>
      {createRequestId === undefined || source.create === undefined
        ? null
        : (
          <IssueCreateDialog
            source={source}
            projects={allProjects}
            t={t}
            requestId={createRequestId}
            onClose={() => { setCreateRequestId(undefined) }}
            onCreated={(issue) => {
              setCreateRequestId(undefined)
              setSection("issues")
              setFilter(EMPTY_ISSUE_FILTERS)
              setReload((value) => value + 1)
              onIssueCreated?.(issue)
            }}
          />
        )}
      {statusMove.gateIssue === undefined
        ? null
        : (
          <CloseGateDialog
            source={source}
            issue={statusMove.gateIssue}
            t={t}
            onClose={statusMove.closeGate}
            onClosed={statusMove.onGateClosed}
          />
        )}
    </div>
  )
}
