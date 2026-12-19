/**
 * Projects section of the Matter workspace: lists workspace projects from the
 * source and creates new ones through the project Remote namespace.
 *
 * @module @matter/ui-matter/client/views/ProjectsSection
 */

import { useCallback, useEffect, useState, type ReactNode } from "react"
import type { MatterIssueSource, ProjectDto } from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import { PlusIcon, PriorityIcon, RefreshIcon } from "./icons.tsx"
import { ProjectCreateDialog } from "./ProjectCreateDialog.tsx"
import css from "./knowledge.module.css"

/** Props of the projects section. */
export interface ProjectsSectionProps {
  /** Work-item source that also carries the project port. */
  readonly source: MatterIssueSource
  /** Dictionary lookup. */
  readonly t: Translate
}

/** Load state of the project list. */
type LoadState =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly projects: readonly ProjectDto[] }
  | { readonly status: "error"; readonly message: string }

/** Project status label key. */
function statusKey(status: string): string {
  return `projectStatus_${status}`
}

/** Short locale-neutral creation date. */
function shortDate(epoch: number): string {
  const date = new Date(epoch)
  if (Number.isNaN(date.getTime())) return ""
  const month = String(date.getMonth() + 1).padStart(2, "0")
  const day = String(date.getDate()).padStart(2, "0")
  return `${String(date.getFullYear())}-${month}-${day}`
}

/**
 * Render the projects section.
 * @param props - source, source kind and dictionary.
 * @returns the section element.
 */
export function ProjectsSection({ source, t }: ProjectsSectionProps): ReactNode {
  const [load, setLoad] = useState<LoadState>({ status: "loading" })
  const [reload, setReload] = useState(0)
  const [createOpen, setCreateOpen] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const listProjects = source.listProjects
  const canCreate = typeof source.createProject === "function"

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
    listProjects.call(source).then((projects) => {
      if (alive) setLoad({ status: "ready", projects })
    }).catch((error: unknown) => {
      if (alive) setLoad({ status: "error", message: error instanceof Error ? error.message : String(error) })
    })
    return () => { alive = false }
  }, [source, listProjects, reload, t])

  const retry = useCallback((): void => {
    setNotice(null)
    setReload((value) => value + 1)
  }, [])

  return (
    <div className={css.section} data-matter-section="projects">
      <div className={css.pane}>
        <div className={css.toolbar}>
          <span className={css.count}>
            {load.status === "ready" ? t("projectCount", { count: load.projects.length }) : t("projects")}
          </span>
          <span className={css.toolbarSpacer} />
          <button type="button" className={css.btn} onClick={retry} aria-label={t("refresh")} title={t("refresh")}>
            <RefreshIcon />
            <span>{t("refresh")}</span>
          </button>
          {canCreate
            ? (
              <button
                type="button"
                className={`${css.btn} ${css.btnPrimary}`}
                onClick={() => { setNotice(null); setCreateOpen(true) }}
                data-matter-action="create-project"
              >
                <PlusIcon />
                <span>{t("newProject")}</span>
              </button>
            )
            : null}
        </div>

        {notice !== null ? <p className={css.notice} role="status">{notice}</p> : null}

        {load.status === "loading"
          ? <p className={css.notice} role="status">{t("loading")}</p>
          : load.status === "error"
            ? (
              <div className={`${css.notice} ${css.noticeError}`} role="alert">
                <span className={css.grow}>{t("loadFailed")}：{load.message}</span>
                <button type="button" className={css.btn} onClick={retry}>{t("retry")}</button>
              </div>
            )
            : load.projects.length === 0
              ? (
                <div className={css.notice} data-matter-empty="projects">
                  <span className={css.grow}>{t("empty_projects_title")} · {t("empty_projects_body")}</span>

                </div>
              )
              : (
                <ul className={css.list} aria-label={t("projects")} data-matter-list="projects">
                  {load.projects.map((project) => (
                    <li key={project.id} className={css.row} data-project-id={project.id}>
                      <div className={css.rowMain} role="group" aria-label={project.title}>
                        <span className={css.rowTitle}>{project.title}</span>
                        <span className={css.rowMeta}>
                          <span className={css.key} data-project-key>{project.key}</span>
                          <span className={css.stateChip} data-status={project.status}>
                            <span className={css.stateDot} aria-hidden="true" />
                            {t(statusKey(project.status))}
                          </span>
                          {project.priority !== undefined && project.priority !== "none"
                            ? (
                              <span className={css.prioChip}>
                                <PriorityIcon priority={project.priority} />
                                {t(`priority_${project.priority}`)}
                              </span>
                            )
                            : null}
                          {project.leadId !== undefined && project.leadId !== ""
                            ? <span className={css.lead}>{t("projectLead")} · <span className={css.leadName}>{project.leadId}</span></span>
                            : null}
                          <span className={css.created}>{shortDate(project.createdAt)}</span>
                        </span>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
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
            }}
          />
        )
        : null}
    </div>
  )
}
