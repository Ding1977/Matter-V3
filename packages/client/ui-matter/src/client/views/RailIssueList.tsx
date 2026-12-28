/**
 * Work-items right-column list for the two-column sidebar fork.
 *
 * Registered as the keyed `sidebar.rail.list` entry `matter-issues`. It reads the
 * same source and saved-view store as the central issues panel, renders read-only
 * view switchers followed by the active view's work items (filtered by the view,
 * sorted by its sort rule), and opens a work item in the central `matter-issues`
 * panel when a row is clicked — it never switches the main panel away.
 *
 * Creating, renaming or deleting views stays in the main panel. The fork already
 * prints the list heading, so this component renders no title of its own.
 *
 * @module @matter/ui-matter/client/views/RailIssueList
 */

import { useEffect, useMemo, useState, type ReactNode } from "react"
import type { IssueDto, MatterIssueSource } from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import { applyIssueView, sortIssues, statusLabelKey } from "../domain/index.ts"
import { loadViewState, saveViewState, selectView, type IssueViewConfig, type IssueViewState, type ViewStorage } from "../views.ts"
import {
  emitIssueViewsChange,
  emitOpenIssue,
  subscribeIssueSelection,
  subscribeIssueViewsChange,
  writeDetailParam,
} from "./rail-sync.ts"
import css from "./rail-list.module.css"

/** Props injected by `apply/index.ts` into the `sidebar.rail.list` keyed entry. */
export interface RailIssueListProps {
  /** Read source shared with the central issues panel. */
  readonly source: MatterIssueSource
  /** Dictionary for the `matter.panel` namespace. */
  readonly t: Translate
  /** Switch the central panel (`layout.selectPanel`). */
  readonly selectPanel: (id: string) => void
  /** Panel id opened on row click (`matter-issues`). */
  readonly panelId: string
  /** Optional id of the work item currently open in the central panel (highlighted row). */
  readonly activeIssueId?: string | null
  /** Which saved-view store this list reads; defaults to the workspace store (`localStorage`). */
  readonly viewStorage?: ViewStorage
}

type Load =
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly message: string }
  | { readonly status: "ready"; readonly issues: readonly IssueDto[] }

/**
 * Render the work-items rail list: view switcher, visible rows, and loading/empty/error states.
 * @param props - source, dictionary and panel navigation callbacks.
 * @returns the rail list element.
 */
export function RailIssueList({ source, t, selectPanel, panelId, activeIssueId = null, viewStorage }: RailIssueListProps): ReactNode {
  const [viewState, setViewState] = useState<IssueViewState>(() => loadViewState(viewStorage, t("defaultViewName")))
  const [load, setLoad] = useState<Load>({ status: "loading" })
  const [reload, setReload] = useState(0)
  const [selectedId, setSelectedId] = useState<string | null>(activeIssueId)

  // Keep the highlighted row in step with the central panel (a row opened there or closed returns here).
  useEffect(() => {
    if (activeIssueId !== undefined) setSelectedId(activeIssueId)
  }, [activeIssueId])
  useEffect(() => {
    const follow = (issueId: string | null): void => { setSelectedId(issueId) }
    return subscribeIssueSelection(follow)
  }, [])

  // Main-panel view changes reach the rail through the shared view state.
  useEffect(() => subscribeIssueViewsChange((change) => {
    if (change.source !== "main") return
    setViewState(current => JSON.stringify(current) === JSON.stringify(change.state) ? current : change.state)
  }), [])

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

  const activeView: IssueViewConfig = viewState.views.find((view) => view.id === viewState.activeId) ?? viewState.views[0]!
  const rows = useMemo(
    () => load.status === "ready" ? sortIssues(applyIssueView(load.issues, activeView), activeView.sort, activeView.sortDir) : [],
    [load, activeView],
  )

  const chooseView = (viewId: string): void => {
    setViewState((current) => {
      const next = selectView(current, viewId)
      if (next === current) return current
      saveViewState(next, viewStorage)
      emitIssueViewsChange({ source: "rail", state: next })
      return next
    })
  }

  const openIssue = (issueId: string): void => {
    // Open the detail in the main panel: URL deep-link (for a fresh mount), same-page event
    // (for an already mounted panel) and the panel selection. The rail never opens another panel.
    writeDetailParam("issue", issueId)
    setSelectedId(issueId)
    emitOpenIssue(issueId)
    selectPanel(panelId)
  }

  return (
    <div className={css.root} data-rail-list="matter-issues" data-state={load.status}>
      <div className={css.views} role="group" aria-label={t("railIssuesViews")}>
        {viewState.views.map((view) => {
          const active = view.id === viewState.activeId
          return (
            <button
              key={view.id}
              type="button"
              className={css.viewButton}
              data-rail-view={view.id}
              data-active={active ? "true" : "false"}
              aria-current={active ? "true" : undefined}
              onClick={() => { chooseView(view.id) }}
            >
              {view.name}
            </button>
          )
        })}
      </div>

      {load.status === "loading" ? (
        <div className={css.state} role="status">
          <span className={css.spinner} aria-hidden="true" />
          <span>{t("railListLoading")}</span>
        </div>
      ) : load.status === "error" ? (
        <div className={`${css.state} ${css.stateError}`} role="alert">
          <span>{t("railListLoadFailed")}: {load.message}</span>
          <button type="button" className={css.retry} onClick={() => { setReload((value) => value + 1) }}>
            {t("railListRetry")}
          </button>
        </div>
      ) : rows.length === 0 ? (
        <div className={css.state} role="status">
          <span className={css.emptyTitle}>{t("railIssuesEmpty")}</span>
          <span className={css.emptyHint}>{t("railIssuesEmptyHint")}</span>
        </div>
      ) : (
        <ul className={css.list} role="list">
          {rows.map((issue) => (
            <li key={issue.id}>
              <button
                type="button"
                className={css.row}
                data-rail-issue-row={issue.id}
                data-active={selectedId === issue.id ? "true" : "false"}
                aria-current={selectedId === issue.id ? "true" : undefined}
                onClick={() => { openIssue(issue.id) }}
              >
                <span className={css.rowId}>{issue.id}</span>
                <span className={css.rowTitle}>{issue.title}</span>
                <span className={css.rowStatus} data-status={issue.status} title={t(statusLabelKey(issue.status))} aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
