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

import { useEffect, useState, type ReactNode } from "react"
import type {
  IssuesView,
  IssueDto,
  MatterIssueSource,
  MatterSection,
  MatterSourceKind,
} from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import {
  countIssues,
  groupIssues,
  priorityLabelKey,
  priorityTone,
  statusLabelKey,
  type IssueGroup,
  type PriorityTone,
} from "../domain/index.ts"
import { ListTemplate, type TemplateGroup, type TemplateListState, type TemplateRow } from "../templates/index.ts"
import { EmptySectionIcon, PlusIcon, RefreshIcon } from "./icons.tsx"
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

/** One board column. */
function BoardColumn(props: {
  readonly group: IssueGroup
  readonly t: Translate
  readonly onOpenIssue: (issue: IssueDto) => void
}): ReactNode {
  const { group, t, onOpenIssue } = props
  return (
    <section className={css.boardCol} data-status={group.status}>
      <div className={css.boardHead}>
        <StatusDot status={group.status} />
        <span>{t(statusLabelKey(group.status))}</span>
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
  readonly t: Translate
  readonly onOpenIssue: (issue: IssueDto) => void
}): ReactNode {
  return (
    <div className={css.board}>
      {props.groups.map((group) => (
        <BoardColumn key={group.status} group={group} t={props.t} onOpenIssue={props.onOpenIssue} />
      ))}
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
}): ReactNode {
  const { load, view, onView, sourceKind, t, onOpenIssue, onRetry } = props
  const count = load.status === "ready" ? countIssues(load.issues) : undefined
  const errorMessage = load.status === "error" ? load.message : undefined
  const toolbar = <ViewToolbar view={view} onView={onView} count={count} sample={sourceKind === "sample"} t={t} />

  if (view === "board") {
    if (load.status === "loading") {
      return <div className={css.section}>{toolbar}<div className={css.stateBox}>{t("loading")}</div></div>
    }
    if (load.status === "error") {
      return <div className={css.section}>{toolbar}<ErrorBox t={t} onRetry={onRetry} message={errorMessage} /></div>
    }
    const groups = groupIssues(load.issues)
    return (
      <div className={css.section}>
        {toolbar}
        {groups.length === 0
          ? <div className={css.stateBox}><EmptyBox t={t} /></div>
          : <Board groups={groups} t={t} onOpenIssue={onOpenIssue} />}
      </div>
    )
  }

  const groups: TemplateGroup[] | undefined = load.status === "ready"
    ? groupIssues(load.issues).map((group) => ({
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
      : load.issues.length === 0
        ? "empty"
        : "ready"

  return (
    <div className={css.section}>
      <ListTemplate
        toolbar={toolbar}
        state={listState}
        loading={<span>{t("loading")}</span>}
        empty={<EmptyBox t={t} />}
        error={<ErrorBox t={t} onRetry={onRetry} message={errorMessage} />}
        {...(groups === undefined ? {} : { groups })}
        density="normal"
        onRowClick={(key) => {
          if (load.status !== "ready") return
          const issue = load.issues.find((entry) => entry.id === key)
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
  const { source, sourceKind, t, onOpenIssue } = props
  const [section, setSection] = useState<MatterSection>("issues")
  const [view, setView] = useState<IssuesView>("list")
  const [load, setLoad] = useState<Load>({ status: "loading" })
  const [reload, setReload] = useState(0)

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
            <button type="button" className={`${css.btn} ${css.btnPrimary}`} disabled title={t("createIssueSoon")}>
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
            />
          )
          : <EmptySection section={section} t={t} />}
      </div>
    </div>
  )
}
