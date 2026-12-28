/**
 * Projects right-column list for the two-column sidebar fork.
 *
 * Registered as the keyed `sidebar.rail.list` entry `matter-projects`. It reads
 * the same `matterProjects/list` source as the central projects panel, renders
 * one row per project (name + status dot), and opens the project detail in the
 * central `matter-projects` panel when a row is clicked — it never switches the
 * main panel away. Archived and trashed projects are hidden, matching the
 * default project list view. The fork prints the list heading, so this component
 * renders no title of its own.
 *
 * @module @matter/ui-matter/client/views/RailProjectList
 */

import { useEffect, useMemo, useState, type ReactNode } from "react"
import type { MatterIssueSource, ProjectDto } from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import { isProjectArchived } from "../project-views.ts"
import {
  emitOpenProject,
  emitProjectSelection,
  subscribeProjectSelection,
  writeDetailParam,
} from "./rail-sync.ts"
import css from "./rail-list.module.css"

/** Props injected by `apply/index.ts` into the `sidebar.rail.list` keyed entry. */
export interface RailProjectListProps {
  /** Read source shared with the central projects panel. */
  readonly source: MatterIssueSource
  /** Dictionary for the `matter.panel` namespace. */
  readonly t: Translate
  /** Switch the central panel (`layout.selectPanel`). */
  readonly selectPanel: (id: string) => void
  /** Panel id opened on row click (`matter-projects`). */
  readonly panelId: string
  /** Optional id of the project currently open in the central panel (highlighted row). */
  readonly activeProjectId?: string | null
}

type Load =
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly message: string }
  | { readonly status: "ready"; readonly projects: readonly ProjectDto[] }

/**
 * Render the projects rail list: rows, and loading/empty/error states with retry.
 * @param props - source, dictionary and panel navigation callbacks.
 * @returns the rail list element.
 */
export function RailProjectList({ source, t, selectPanel, panelId, activeProjectId = null }: RailProjectListProps): ReactNode {
  const [load, setLoad] = useState<Load>({ status: "loading" })
  const [reload, setReload] = useState(0)
  const [selectedId, setSelectedId] = useState<string | null>(activeProjectId)

  useEffect(() => {
    if (activeProjectId !== undefined) setSelectedId(activeProjectId)
  }, [activeProjectId])
  useEffect(() => subscribeProjectSelection((projectId) => { setSelectedId(projectId) }), [])

  useEffect(() => {
    const subscribe = source.subscribeChanges
    if (subscribe === undefined) return
    return subscribe((change) => {
      if (change.kind === "project" || change.kind === "reset") setReload((value) => value + 1)
    })
  }, [source])

  const listProjects = source.listProjects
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
  }, [source, listProjects, reload, t])

  // Default project list visibility: archived and trashed rows stay out of the rail.
  const rows = useMemo(
    () => load.status === "ready"
      ? load.projects.filter((project) => project.deletedAt === undefined && !isProjectArchived(project))
      : [],
    [load],
  )

  const openProject = (projectId: string): void => {
    // Open the detail in the main panel: URL deep-link, same-page event, then the panel selection.
    writeDetailParam("project", projectId)
    setSelectedId(projectId)
    emitOpenProject(projectId)
    selectPanel(panelId)
  }

  return (
    <div className={css.root} data-rail-list="matter-projects" data-state={load.status}>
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
          <span className={css.emptyTitle}>{t("railProjectsEmpty")}</span>
          <span className={css.emptyHint}>{t("railProjectsEmptyHint")}</span>
        </div>
      ) : (
        <ul className={css.list} role="list">
          {rows.map((project) => (
            <li key={project.id}>
              <button
                type="button"
                className={css.row}
                data-rail-project-row={project.id}
                data-active={selectedId === project.id ? "true" : "false"}
                aria-current={selectedId === project.id ? "true" : undefined}
                onClick={() => { openProject(project.id) }}
              >
                <span className={css.rowTitle}>{project.title}</span>
                <span className={css.rowStatus} data-project-status={project.status} title={t(`projectStatus_${project.status}`)} aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
