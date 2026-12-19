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
import type {
  IssueDto,
  MatterIssueSource,
  MatterSection,
  MatterSourceKind,
} from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import {
  applyIssueView,
  countIssues,
  groupIssuesBy,
  labelTone,
  priorityLabelKey,
  priorityTone,
  sortIssues,
  statusLabelKey,
  typeLabelKey,
  type IssueGroup,
  type PriorityTone,
} from "../domain/index.ts"
import {
  EMPTY_FILTER,
  loadViewState,
  patchView,
  saveViewState,
  type DisplayProperties,
  type IssueGroupBy,
  type IssueViewConfig,
  type IssueViewState,
} from "../views.ts"
import { ListTemplate, type TemplateGroup, type TemplateListState, type TemplateRow } from "../templates/index.ts"
import { ListToolbar } from "./ListToolbar.tsx"
import { IssueCreateDialog } from "./IssueCreateDialog.tsx"
import { ProjectsSection } from "./ProjectsSection.tsx"
import { DocsSection } from "./DocsSection.tsx"
import { PersonAvatar } from "../detail/PropertyCapsule.tsx"
import { EmptySectionIcon, PriorityIcon, StatusIcon } from "./icons.tsx"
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
          <span className={css.labelDot} data-tone={String(labelTone(label))} aria-hidden="true" />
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
    trailing.push(<span key="type" className={css.issueType}>{t(typeLabelKey(issue.issueType))}</span>)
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

/** One board column. */
function BoardColumn(props: {
  readonly group: IssueGroup
  readonly groupBy: IssueGroupBy
  readonly t: Translate
  readonly onOpenIssue: (issue: IssueDto) => void
}): ReactNode {
  const { group, groupBy, t, onOpenIssue } = props
  return (
    <section className={css.boardCol} data-group={group.key}>
      <div className={css.boardHead}>
        <GroupMark groupBy={groupBy} value={group.key} />
        <span>{groupLabel(groupBy, group.key, t)}</span>
        <span className={css.boardCount}>{group.issues.length}</span>
      </div>
      {group.issues.map((issue) => {
        const toneClass = PRIORITY_CLASS[priorityTone(issue.priority)]
        return (
          <button
            key={issue.id}
            type="button"
            className={css.card}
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
        )
      })}
    </section>
  )
}

/** Board view of the grouped work items. */
function Board(props: {
  readonly groups: readonly IssueGroup[]
  readonly groupBy: IssueGroupBy
  readonly t: Translate
  readonly onOpenIssue: (issue: IssueDto) => void
}): ReactNode {
  return (
    <div className={css.board}>
      {props.groups.map((group) => (
        <BoardColumn
          key={group.key === "" ? "all" : group.key}
          group={group}
          groupBy={props.groupBy}
          t={props.t}
          onOpenIssue={props.onOpenIssue}
        />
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
}): ReactNode {
  const { load, viewState, onViewStateChange, t, onOpenIssue, onRetry, onCreate } = props
  const activeView: IssueViewConfig = viewState.views.find((view) => view.id === viewState.activeId)
    ?? viewState.views[0]!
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
  const toolbar = (
    <ListToolbar
      viewState={viewState}
      activeView={activeView}
      onChangeViewState={onViewStateChange}
      count={count}
      searchable={total !== undefined && total > 0}
      onCreate={onCreate}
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
        : <Board groups={groups} groupBy={activeView.groupBy} t={t} onOpenIssue={onOpenIssue} />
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
        containerProps={{ "data-matter-list": "issues" }}
      />
    )
  }

  return (
    <div className={css.section}>
      <div className={css.issuesPane}>
        {toolbar}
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
  const { source, sourceKind, t, onOpenIssue, fixedSection, titleKey, introKey, headerActions } = props
  const [sectionState, setSection] = useState<MatterSection>(fixedSection ?? "issues")
  const [viewState, setViewState] = useState<IssueViewState>(() => loadViewState(undefined, t("defaultViewName")))
  const [load, setLoad] = useState<Load>({ status: "loading" })
  const [reload, setReload] = useState(0)
  const [createOpen, setCreateOpen] = useState(false)

  useEffect(() => {
    if (fixedSection !== undefined) setSection(fixedSection)
  }, [fixedSection])

  const section = fixedSection ?? sectionState

  useEffect(() => {
    saveViewState(viewState)
  }, [viewState])

  useEffect(() => {
    const subscribe = source.subscribeChanges
    if (subscribe === undefined) return
    return subscribe((change) => {
      if (change.kind === "issue" || change.kind === "reset") setReload((value) => value + 1)
    })
  }, [source])

  useEffect(() => {
    let alive = true
    setLoad({ status: "loading" })
    source.list().then((issues) => {
      if (alive) setLoad({ status: "ready", issues })
    }).catch((error: unknown) => {
      if (alive) setLoad({ status: "error", message: error instanceof Error ? error.message : String(error) })
    })
    return () => { alive = false }
  }, [source, reload])

  const retry = (): void => { setReload((value) => value + 1) }

  return (
    <div className={css.root} data-matter-view="workspace">
      <header className={css.header}>
        <div className={css.headerBar}>
          <div className={css.heading}>
            <h1 className={css.title}>{t(titleKey ?? "panel")}</h1>
            <div className={css.introRow}>
              <p className={css.intro}>{t(introKey ?? "intro")}</p>
              {sourceKind === "sample" ? <span className={css.sampleHint}>{t("sampleHint")}</span> : null}
            </div>
          </div>
          {headerActions === undefined ? null : <div className={css.headerActions}>{headerActions}</div>}
        </div>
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
            />
          )
          : section === "projects"
            ? <ProjectsSection source={source} t={t} />
            : section === "docs"
              ? <DocsSection source={source} t={t} />
              : <EmptySection section={section} t={t} />}
      </div>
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
