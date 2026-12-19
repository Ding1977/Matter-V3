/**
 * Project detail rail: loads one project and renders it through the shared
 * detail template + display controller used by issue details. Properties are
 * one capsule-based detail block backed by the same pickers as issues; overview
 * content remains a Matter document under its own `contentRev`.
 *
 * @module @matter/ui-matter/client/views/ProjectDetailView
 */

import { useEffect, useState, type ReactNode } from "react"
import type { MatterIssueSource, ProjectDto, ProjectMilestoneDto, ProjectProgressDto, ProjectUpdateDto } from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import { DetailDisplayController } from "../detail/DetailDisplayController.tsx"
import type { ResolvedDetailBlock } from "../detail/contract.ts"
import { IssueTitle } from "../detail/IssueTitle.tsx"
import { PROJECT_DETAIL_VIEWS_STORAGE_KEY } from "../detail/layout.ts"
import { ProjectPropertiesBlock } from "../detail/ProjectPropertiesBlock.tsx"
import { IssueDetailTemplate } from "../templates/index.ts"
import css from "./project-detail.module.css"

/** Props the project detail rail receives. */
export interface ProjectDetailViewProps {
  /** Read/write source for projects and their overview document. */
  readonly source: MatterIssueSource
  /** Dictionary lookup. */
  readonly t: Translate
  /** Project to show. */
  readonly projectId: string
  /** Called after a successful project write so the list can refresh. */
  readonly onChanged?: (project: ProjectDto) => void
}

/** Overview editor load state. */
type OverviewState =
  | { readonly status: "none" }
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly message: string }
  | { readonly status: "ready"; readonly contentRev: number; readonly md: string; readonly savedMd: string }

/** Inline milestone editor state; `contentRev` and `rev` let edits use the exact revisions they read. */
interface MilestoneForm {
  readonly mode: "create" | "edit"
  readonly id?: string
  readonly title: string
  readonly targetDate: string
  readonly md: string
  readonly rev: number
  readonly contentRev: number
  readonly savedMd: string
}

/** Inline progress-update editor; frozen snapshot is never edited. */
interface UpdateForm {
  readonly mode: "create" | "edit"
  readonly id?: string
  readonly health: string
  readonly md: string
  readonly rev: number
  readonly contentRev: number
  readonly savedHealth: string
  readonly savedMd: string
}

/** Project load state. */
type ProjectState =
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly message: string }
  | { readonly status: "ready"; readonly project: ProjectDto }

/** Zero-work progress used when an older source omits the derived model. */
const EMPTY_PROGRESS: ProjectProgressDto = {
  total: 0, scope: 0, completed: 0, started: 0, unstarted: 0, excluded: 0, canceled: 0, duplicate: 0, progress: null,
}

/** Human error message. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Progress block body with a null-ratio empty state distinct from 0%. */
function ProgressBlock({ progress, t }: { readonly progress: ProjectProgressDto; readonly t: Translate }): ReactNode {
  const percent = progress.progress === null ? null : Math.round(progress.progress * 100)
  return (
    <div className={css.section} data-project-progress-block>
      {percent === null
        ? <p className={css.muted} data-project-progress-null>{t("projectProgressEmpty")}</p>
        : (
          <div className={css.progressHead}>
            <span className={css.progressValue}>{String(percent)}%</span>
            <span className={css.progressRatio}>{String(progress.completed)}/{String(progress.scope)} · {t("projectProgressSummary", { completed: progress.completed, scope: progress.scope })}</span>
          </div>
        )}
      {percent === null ? null : (
        <div className={css.progressTrack} role="progressbar" aria-label={t("projectProgress")} aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
          <div className={css.progressFill} style={{ width: `${String(percent)}%` }} />
        </div>
      )}
      <ul className={css.progressCounts}>
        <li><span className={css.progressDot} data-tone="done" aria-hidden="true" />{t("projectCountDone")} {progress.completed}</li>
        <li><span className={css.progressDot} data-tone="started" aria-hidden="true" />{t("projectCountStarted")} {progress.started}</li>
        <li><span className={css.progressDot} data-tone="excluded" aria-hidden="true" />{t("projectCountExcluded")} {progress.excluded}</li>
        {progress.unstarted > 0 ? <li><span className={css.progressDot} aria-hidden="true" />{t("projectCountUnstarted")} {progress.unstarted}</li> : null}
      </ul>
    </div>
  )
}

/**
 * Render one project's detail.
 * @param props - source, dictionary, project id and change callback.
 * @returns the detail element.
 */
export function ProjectDetailView(props: ProjectDetailViewProps): ReactNode {
  const { source, t, projectId, onChanged } = props
  const [load, setLoad] = useState<ProjectState>({ status: "loading" })
  const [overview, setOverview] = useState<OverviewState>({ status: "none" })
  const [reload, setReload] = useState(0)
  const [notice, setNotice] = useState<{ readonly kind: "error" | "success"; readonly text: string } | undefined>(undefined)
  const [busy, setBusy] = useState<"overview" | "archive" | "milestone" | "update" | undefined>(undefined)
  const [milestones, setMilestones] = useState<readonly ProjectMilestoneDto[]>([])
  const [milestoneError, setMilestoneError] = useState<string | undefined>(undefined)
  const [milestoneForm, setMilestoneForm] = useState<MilestoneForm | undefined>(undefined)
  const [milestoneReload, setMilestoneReload] = useState(0)
  const [updates, setUpdates] = useState<readonly ProjectUpdateDto[]>([])
  const [updateError, setUpdateError] = useState<string | undefined>(undefined)
  const [updateForm, setUpdateForm] = useState<UpdateForm | undefined>(undefined)
  const [updateReload, setUpdateReload] = useState(0)

  useEffect(() => {
    let alive = true
    setLoad({ status: "loading" })
    setNotice(undefined)
    if (source.listProjects === undefined) {
      setLoad({ status: "error", message: t("projectNoPort") })
      return
    }
    source.listProjects({ includeArchived: true }).then((projects) => {
      if (!alive) return
      const found = projects.find(entry => entry.id === projectId)
      if (found === undefined) {
        setLoad({ status: "error", message: t("projectNotFound") })
        return
      }
      setLoad({ status: "ready", project: found })
      setMilestoneForm(undefined)
      setMilestoneError(undefined)
      if (source.listMilestones === undefined) {
        setMilestones([])
        return
      }
      source.listMilestones(projectId).then((list) => {
        if (alive) setMilestones(list)
      }).catch((error: unknown) => {
        if (alive) {
          setMilestones([])
          setMilestoneError(messageOf(error))
        }
      })
      setUpdateForm(undefined)
      setUpdateError(undefined)
      if (source.listUpdates === undefined) {
        setUpdates([])
        return
      }
      source.listUpdates(projectId).then((list) => {
        if (alive) setUpdates(list)
      }).catch((error: unknown) => {
        if (alive) {
          setUpdates([])
          setUpdateError(messageOf(error))
        }
      })
    }).catch((error: unknown) => {
      if (alive) setLoad({ status: "error", message: messageOf(error) })
    })
    return () => { alive = false }
  }, [source, projectId, reload, milestoneReload, updateReload, t])

  const project = load.status === "ready" ? load.project : undefined
  const overviewDocumentId = project?.overviewDocumentId

  useEffect(() => {
    let alive = true
    setOverview({ status: "none" })
    if (overviewDocumentId === undefined) return
    if (source.getDocumentForEditor === undefined) {
      setOverview({ status: "error", message: t("projectOverviewUnavailable") })
      return
    }
    setOverview({ status: "loading" })
    source.getDocumentForEditor(overviewDocumentId).then((editor) => {
      if (alive) setOverview({ status: "ready", contentRev: editor.contentRev, md: editor.md, savedMd: editor.md })
    }).catch((error: unknown) => {
      if (alive) setOverview({ status: "error", message: messageOf(error) })
    })
    return () => { alive = false }
  }, [overviewDocumentId, source, reload, t])

  const accept = (updated: ProjectDto): void => {
    setLoad({ status: "ready", project: updated })
    onChanged?.(updated)
  }

  const saveOverview = async (): Promise<void> => {
    if (busy !== undefined || project === undefined || overview.status !== "ready") return
    if (source.updateDocumentContent === undefined || project.overviewDocumentId === undefined) {
      setNotice({ kind: "error", text: t("projectOverviewUnavailable") })
      return
    }
    setBusy("overview")
    setNotice(undefined)
    try {
      const updated = await source.updateDocumentContent({
        documentId: project.overviewDocumentId,
        baseContentRev: overview.contentRev,
        md: overview.md,
      })
      setOverview({
        status: "ready",
        contentRev: updated.contentRev,
        md: updated.md ?? overview.md,
        savedMd: updated.md ?? overview.md,
      })
      setNotice({ kind: "success", text: t("projectOverviewSaved") })
    } catch (error: unknown) {
      setNotice({ kind: "error", text: messageOf(error) })
    } finally {
      setBusy(undefined)
    }
  }

  const toggleArchive = async (): Promise<void> => {
    if (busy !== undefined || project === undefined) return
    setBusy("archive")
    setNotice(undefined)
    try {
      let updated: ProjectDto
      if (project.archivedAt !== undefined || project.status === "archived") {
        if (source.unarchiveProject === undefined) throw new Error(t("projectNoPort"))
        updated = await source.unarchiveProject({
          projectId: project.id,
          baseRev: project.rev,
          ...(project.status === "archived" ? { status: "planned" } : {}),
        })
      } else {
        if (source.archiveProject === undefined) throw new Error(t("projectNoPort"))
        updated = await source.archiveProject({ projectId: project.id, baseRev: project.rev })
      }
      accept(updated)
    } catch (error: unknown) {
      setNotice({ kind: "error", text: messageOf(error) })
    } finally {
      setBusy(undefined)
    }
  }

  const refreshMilestones = async (): Promise<void> => {
    if (source.listMilestones === undefined || project === undefined) return
    try {
      setMilestones(await source.listMilestones(project.id))
      setMilestoneError(undefined)
    } catch (error: unknown) {
      setMilestoneError(messageOf(error))
    }
  }

  const openMilestoneForm = (entry?: ProjectMilestoneDto): void => {
    setNotice(undefined)
    setMilestoneForm(entry === undefined
      ? { mode: "create", title: "", targetDate: "", md: "", rev: 0, contentRev: 0, savedMd: "" }
      : {
        mode: "edit", id: entry.id, title: entry.title, targetDate: entry.targetDate ?? "",
        md: entry.md ?? "", rev: entry.rev, contentRev: entry.contentRev, savedMd: entry.md ?? "",
      })
  }

  const submitMilestone = async (): Promise<void> => {
    if (busy !== undefined || project === undefined || milestoneForm === undefined) return
    const title = milestoneForm.title.trim()
    if (title === "") {
      setNotice({ kind: "error", text: t("milestoneTitle") + " · " + t("projectRequired") })
      return
    }
    const targetDate = milestoneForm.targetDate === "" ? undefined : milestoneForm.targetDate
    setBusy("milestone")
    setNotice(undefined)
    try {
      if (milestoneForm.mode === "create") {
        if (source.createMilestone === undefined) throw new Error(t("milestoneUnavailable"))
        const created = await source.createMilestone({
          requestId: `milestone-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
          projectId: project.id,
          title,
          ...(targetDate === undefined ? {} : { targetDate }),
          ...(milestoneForm.md === "" ? {} : { md: milestoneForm.md }),
        })
        setMilestoneForm(undefined)
        setNotice({ kind: "success", text: t("milestoneCreated", { title: created.title }) })
      } else {
        if (milestoneForm.id === undefined || source.updateMilestone === undefined) throw new Error(t("milestoneUnavailable"))
        let updated = await source.updateMilestone({
          milestoneId: milestoneForm.id,
          baseRev: milestoneForm.rev,
          patch: {
            ...(title === milestones.find(entry => entry.id === milestoneForm.id)?.title ? {} : { title }),
            ...(targetDate === undefined && milestoneForm.targetDate === "" ? { targetDate: null } : { targetDate }),
          },
        })
        if (milestoneForm.md !== milestoneForm.savedMd) {
          if (source.updateMilestoneContent === undefined) throw new Error(t("milestoneUnavailable"))
          try {
            updated = await source.updateMilestoneContent({
              milestoneId: updated.id,
              baseContentRev: milestoneForm.contentRev,
              md: milestoneForm.md,
            })
          } catch (error: unknown) {
            // Metadata may already be committed. Refresh both revisions before
            // retrying so the saved draft is not stuck on a stale baseRev.
            let committed = updated
            if (source.listMilestones !== undefined) {
              try {
                const latest = await source.listMilestones(project.id)
                setMilestones(latest)
                committed = latest.find(entry => entry.id === updated.id) ?? committed
              } catch {
                // Keep the metadata response; its revisions are newer than the draft's.
              }
            }
            setMilestoneForm(current => current === undefined || current.id !== committed.id
              ? current
              : {
                ...current,
                rev: committed.rev,
                contentRev: committed.contentRev,
                title: committed.title,
                targetDate: committed.targetDate ?? "",
                savedMd: committed.md ?? current.savedMd,
              })
            throw error
          }
        }
        setMilestoneForm(undefined)
        setNotice({ kind: "success", text: t("milestoneUpdated", { title: updated.title }) })
      }
      await refreshMilestones()
    } catch (error: unknown) {
      setNotice({ kind: "error", text: messageOf(error) })
    } finally {
      setBusy(undefined)
    }
  }

  const deleteMilestone = async (entry: ProjectMilestoneDto): Promise<void> => {
    if (busy !== undefined || source.deleteMilestone === undefined) return
    setBusy("milestone")
    setNotice(undefined)
    try {
      await source.deleteMilestone({ milestoneId: entry.id, baseRev: entry.rev })
      setMilestoneForm(current => current?.id === entry.id ? undefined : current)
      setNotice({ kind: "success", text: t("milestoneDeleted", { title: entry.title }) })
      await refreshMilestones()
    } catch (error: unknown) {
      setNotice({ kind: "error", text: messageOf(error) })
    } finally {
      setBusy(undefined)
    }
  }

  const moveMilestone = async (index: number, delta: -1 | 1): Promise<void> => {
    if (busy !== undefined || source.reorderMilestones === undefined || project === undefined) return
    const target = index + delta
    if (target < 0 || target >= milestones.length) return
    const ids = milestones.map(entry => entry.id)
    const moved = ids[index]
    const swapped = ids[target]
    if (moved === undefined || swapped === undefined) return
    ids[index] = swapped
    ids[target] = moved
    setBusy("milestone")
    setNotice(undefined)
    try {
      setMilestones(await source.reorderMilestones({ projectId: project.id, ids }))
    } catch (error: unknown) {
      setNotice({ kind: "error", text: messageOf(error) })
    } finally {
      setBusy(undefined)
    }
  }

  const refreshUpdates = async (): Promise<void> => {
    if (source.listUpdates === undefined || project === undefined) return
    try {
      setUpdates(await source.listUpdates(project.id))
      setUpdateError(undefined)
    } catch (error: unknown) {
      setUpdateError(messageOf(error))
    }
  }

  const refreshProject = async (): Promise<void> => {
    if (source.listProjects === undefined || project === undefined) return
    try {
      const list = await source.listProjects({ includeArchived: true })
      const found = list.find(entry => entry.id === project.id)
      if (found !== undefined) accept(found)
    } catch {
      // The write already succeeded; keep the current row until the next refresh.
    }
  }

  const openUpdateForm = (entry?: ProjectUpdateDto): void => {
    setNotice(undefined)
    setUpdateForm(entry === undefined
      ? { mode: "create", health: "on-track", md: "", rev: 0, contentRev: 0, savedHealth: "on-track", savedMd: "" }
      : {
        mode: "edit", id: entry.id, health: entry.health, md: entry.md ?? "",
        rev: entry.rev, contentRev: entry.contentRev, savedHealth: entry.health, savedMd: entry.md ?? "",
      })
  }

  const submitUpdate = async (): Promise<void> => {
    if (busy !== undefined || project === undefined || updateForm === undefined) return
    setBusy("update")
    setNotice(undefined)
    try {
      if (updateForm.mode === "create") {
        if (source.createUpdate === undefined) throw new Error(t("updateUnavailable"))
        await source.createUpdate({
          requestId: `update-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
          projectId: project.id,
          health: updateForm.health,
          ...(updateForm.md === "" ? {} : { md: updateForm.md }),
        })
        setUpdateForm(undefined)
        setNotice({ kind: "success", text: t("updateCreated") })
      } else {
        if (updateForm.id === undefined || source.updateUpdate === undefined) throw new Error(t("updateUnavailable"))
        const contentChanged = updateForm.md !== updateForm.savedMd
        const healthChanged = updateForm.health !== updateForm.savedHealth
        if (!contentChanged && !healthChanged) {
          setUpdateForm(undefined)
          return
        }
        await source.updateUpdate({
          updateId: updateForm.id,
          baseRev: updateForm.rev,
          ...(healthChanged ? { health: updateForm.health } : {}),
          ...(contentChanged ? { baseContentRev: updateForm.contentRev, md: updateForm.md } : {}),
        })
        setUpdateForm(undefined)
        setNotice({ kind: "success", text: t("updateUpdated") })
      }
      await refreshUpdates()
      await refreshProject()
    } catch (error: unknown) {
      setNotice({ kind: "error", text: messageOf(error) })
    } finally {
      setBusy(undefined)
    }
  }

  const removeUpdate = async (entry: ProjectUpdateDto): Promise<void> => {
    if (busy !== undefined || source.deleteUpdate === undefined) return
    setBusy("update")
    setNotice(undefined)
    try {
      await source.deleteUpdate({ updateId: entry.id, baseRev: entry.rev })
      setUpdateForm(current => current?.id === entry.id ? undefined : current)
      setNotice({ kind: "success", text: t("updateDeleted") })
      await refreshUpdates()
      await refreshProject()
    } catch (error: unknown) {
      setNotice({ kind: "error", text: messageOf(error) })
    } finally {
      setBusy(undefined)
    }
  }

  if (load.status !== "ready" || project === undefined) {
    return (
      <div className={css.root} data-matter-project-detail={projectId} data-state={load.status}>
        <IssueDetailTemplate
          title={projectId}
          state={load.status === "loading" ? "loading" : "error"}
          loading={<span>{t("loading")}</span>}
          error={(
            <span>
              {load.status === "error" ? load.message : t("loadFailed")}
              <button type="button" className={css.btn} onClick={() => { setReload(value => value + 1) }}>{t("retry")}</button>
            </span>
          )}
        />
      </div>
    )
  }

  const archived = project.archivedAt !== undefined || project.status === "archived"
  const progress = project.progress ?? EMPTY_PROGRESS
  const dirtyOverview = overview.status === "ready" && overview.md !== overview.savedMd

  const milestoneAction = source.listMilestones !== undefined && !archived && milestoneForm === undefined
    ? (
      <button
        type="button"
        className={`${css.btn} ${css.btnCompact}`}
        disabled={busy !== undefined || source.createMilestone === undefined}
        onClick={() => { openMilestoneForm() }}
      >
        {t("milestoneAdd")}
      </button>
    )
    : undefined
  const overviewAction = overview.status === "ready"
    ? (
      <button
        type="button"
        className={`${css.btn} ${css.btnPrimary}`}
        disabled={busy !== undefined || archived || !dirtyOverview}
        onClick={() => { void saveOverview() }}
      >
        {busy === "overview" ? t("saving") : dirtyOverview ? t("save") : t("saved")}
      </button>
    )
    : undefined
  const updateAction = source.listUpdates !== undefined && !archived && updateForm === undefined
    ? (
      <button
        type="button"
        className={`${css.btn} ${css.btnCompact}`}
        disabled={busy !== undefined || source.createUpdate === undefined}
        onClick={() => { openUpdateForm() }}
      >
        {t("updateAdd")}
      </button>
    )
    : undefined

  const archiveAction = (
    <button
      type="button"
      className={`${css.btn} ${css.btnCompact} ${archived ? css.btnPrimary : css.btnDanger}`}
      disabled={busy !== undefined}
      onClick={() => { void toggleArchive() }}
    >
      {archived ? t("projectUnarchive") : t("projectArchive")}
    </button>
  )
  const handleProjectChange = (updated: ProjectDto, saved: boolean): void => {
    accept(updated)
    if (saved) setNotice({ kind: "success", text: t("projectUpdated") })
  }

  const blocks: readonly ResolvedDetailBlock[] = [
    {
      id: "properties",
      title: t("detailTabProperties"),
      order: 5,
      attrs: { "data-project-attributes": "" },
      action: archiveAction,
      content: (
        <ProjectPropertiesBlock
          source={source}
          project={project}
          t={t}
          archived={archived}
          onProjectChange={handleProjectChange}
        />
      ),
    },
    {
      id: "progress",
      title: t("projectProgress"),
      order: 10,
      attrs: { "data-project-progress-block": "" },
      content: <ProgressBlock progress={progress} t={t} />,
    },
    {
      id: "milestones",
      title: `${t("milestones")} · ${String(milestones.length)}`,
      order: 20,
      attrs: { "data-project-milestones": "" },
      ...(milestoneAction === undefined ? {} : { action: milestoneAction }),
      content: (
        <>

  {milestoneError !== undefined
    ? (
      <div className={`${css.notice} ${css.noticeError}`} role="alert">
        <span>{milestoneError}</span>
        <button type="button" className={`${css.btn} ${css.btnCompact}`} onClick={() => { setMilestoneReload(value => value + 1) }}>{t("retry")}</button>
      </div>
    )
    : null}
  {source.listMilestones === undefined
    ? <p className={css.muted}>{t("milestoneUnavailable")}</p>
    : milestoneForm !== undefined
      ? (
        <div className={css.milestoneForm} data-milestone-form={milestoneForm.mode}>
          <h4 className={css.sectionTitle}>{milestoneForm.mode === "create" ? t("milestoneCreateTitle") : t("milestoneEditTitle")}</h4>
          <label className={css.field}>
            <span className={css.label}>{t("milestoneTitle")}</span>
            <input
              className={css.input}
              name="milestone-title"
              value={milestoneForm.title}
              disabled={busy !== undefined}
              onChange={(event) => { setMilestoneForm(current => current === undefined ? current : { ...current, title: event.target.value }) }}
            />
          </label>
          <label className={css.field}>
            <span className={css.label}>{t("milestoneTarget")}</span>
            <input
              type="date"
              className={css.input}
              name="milestone-target"
              value={milestoneForm.targetDate}
              disabled={busy !== undefined}
              onChange={(event) => { setMilestoneForm(current => current === undefined ? current : { ...current, targetDate: event.target.value }) }}
            />
          </label>
          <label className={css.field}>
            <span className={css.label}>{t("milestoneDescription")}</span>
            <textarea
              className={`${css.textarea} ${css.milestoneTextarea}`}
              name="milestone-md"
              placeholder={t("milestoneDescriptionPlaceholder")}
              value={milestoneForm.md}
              disabled={busy !== undefined}
              onChange={(event) => { setMilestoneForm(current => current === undefined ? current : { ...current, md: event.target.value }) }}
            />
          </label>
          <div className={css.actions}>
            <button type="button" className={css.btn} disabled={busy !== undefined} onClick={() => { setMilestoneForm(undefined) }}>{t("milestoneCancel")}</button>
            <button
              type="button"
              className={`${css.btn} ${css.btnPrimary}`}
              disabled={busy !== undefined}
              onClick={() => { void submitMilestone() }}
            >
              {busy === "milestone" ? t("milestoneSaving") : t("milestoneSave")}
            </button>
          </div>
        </div>
      )
      : milestones.length === 0 && milestoneError === undefined
        ? <p className={css.muted}>{t("milestoneEmpty")}</p>
        : (
          <ol className={css.milestoneList} data-milestone-list>
            {milestones.map((entry, index) => {
              const percent = entry.progress.progress === null ? null : Math.round(entry.progress.progress * 100)
              return (
                <li key={entry.id} className={css.milestoneCard} data-milestone-id={entry.id} data-milestone-state={entry.state}>
                  <div className={css.milestoneTop}>
                    <h4 className={css.milestoneTitle}>{entry.title}</h4>
                    <div className={css.milestoneActions}>
                      {!archived && source.reorderMilestones !== undefined && milestones.length > 1
                        ? (
                          <>
                            <button type="button" className={`${css.btn} ${css.btnCompact}`} disabled={busy !== undefined || index === 0} aria-label={t("milestoneUp")} title={t("milestoneUp")} onClick={() => { void moveMilestone(index, -1) }}>↑</button>
                            <button type="button" className={`${css.btn} ${css.btnCompact}`} disabled={busy !== undefined || index === milestones.length - 1} aria-label={t("milestoneDown")} title={t("milestoneDown")} onClick={() => { void moveMilestone(index, 1) }}>↓</button>
                          </>
                        )
                        : null}
                      {!archived && source.updateMilestone !== undefined
                        ? <button type="button" className={`${css.btn} ${css.btnCompact}`} disabled={busy !== undefined} onClick={() => { openMilestoneForm(entry) }}>{t("milestoneEdit")}</button>
                        : null}
                      {!archived && source.deleteMilestone !== undefined
                        ? <button type="button" className={`${css.btn} ${css.btnCompact} ${css.btnDanger}`} disabled={busy !== undefined} onClick={() => { void deleteMilestone(entry) }}>{t("milestoneDelete")}</button>
                        : null}
                    </div>
                  </div>
                  <div className={css.milestoneMeta}>
                    <span className={css.milestoneState} data-state={entry.state}>{t(`milestoneState_${entry.state}`)}</span>
                    <span>{entry.targetDate ?? t("milestoneNoTarget")}</span>
                    <span data-milestone-progress>
                      {percent === null
                        ? t("milestoneNoWork")
                        : `${String(percent)}% · ${String(entry.progress.completed)}/${String(entry.progress.scope)}`}
                    </span>
                  </div>
                  {percent === null ? null : (
                    <div className={css.milestoneMeter} role="progressbar" aria-label={entry.title} aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
                      <div className={css.milestoneMeterFill} style={{ width: `${String(percent)}%` }} />
                    </div>
                  )}
                  {entry.md !== undefined && entry.md.trim() !== ""
                    ? <p className={css.milestoneBody}>{entry.md.replace(/^#{1,6}\s+/gm, "").replace(/\*\*/g, "")}</p>
                    : null}
                </li>
              )
            })}
          </ol>
        )}
        </>
      ),
    },
    {
      id: "overview",
      title: t("projectOverview"),
      order: 30,
      attrs: { "data-project-overview-editor": "" },
      ...(overviewAction === undefined ? {} : { action: overviewAction }),
      content: (
        <>

  {overview.status === "none"
    ? <p className={css.muted}>{t("projectOverviewUnavailable")}</p>
    : overview.status === "loading"
      ? <p className={css.muted}>{t("loading")}</p>
      : overview.status === "error"
        ? (
          <div className={`${css.notice} ${css.noticeError}`} role="alert">
            <span>{t("projectOverviewUnavailable")}：{overview.message}</span>
            <button type="button" className={css.btn} onClick={() => { setReload(value => value + 1) }}>{t("retry")}</button>
          </div>
        )
        : (
          <>
            <textarea
              className={css.textarea}
              name="project-overview"
              aria-label={t("projectOverview")}
              placeholder={t("projectOverviewPlaceholder")}
              value={overview.md}
              disabled={busy !== undefined || archived}
              onChange={(event) => {
                const md = event.target.value
                setOverview(current => current.status === "ready" ? { ...current, md } : current)
              }}
            />
            <span className={css.overviewStatus}>
              {t("projectOverviewRevHint").replace("{rev}", String(overview.contentRev))}
            </span>
          </>
        )}
        </>
      ),
    },
    {
      id: "updates",
      title: `${t("updates")} · ${String(updates.length)}`,
      order: 40,
      attrs: { "data-project-updates": "" },
      ...(updateAction === undefined ? {} : { action: updateAction }),
      content: (
        <>

  {updateError !== undefined
    ? (
      <div className={`${css.notice} ${css.noticeError}`} role="alert">
        <span>{updateError}</span>
        <button type="button" className={`${css.btn} ${css.btnCompact}`} onClick={() => { setUpdateReload(value => value + 1) }}>{t("retry")}</button>
      </div>
    )
    : null}
  {source.listUpdates === undefined
    ? <p className={css.muted}>{t("updateUnavailable")}</p>
    : updateForm !== undefined
      ? (
        <div className={css.milestoneForm} data-update-form={updateForm.mode}>
          <h4 className={css.sectionTitle}>{updateForm.mode === "create" ? t("updateAdd") : t("updateEditTitle")}</h4>
          <label className={css.field}>
            <span className={css.label}>{t("updateHealth")}</span>
            <select
              className={css.select}
              name="update-health"
              value={updateForm.health}
              disabled={busy !== undefined}
              onChange={(event) => { setUpdateForm(current => current === undefined ? current : { ...current, health: event.target.value }) }}
            >
              {["on-track", "at-risk", "off-track"].map(health => (
                <option key={health} value={health}>{t(`health_${health}`)}</option>
              ))}
            </select>
          </label>
          <label className={css.field}>
            <span className={css.label}>{t("updateBody")}</span>
            <textarea
              className={`${css.textarea} ${css.milestoneTextarea}`}
              name="update-md"
              placeholder={t("updateBodyPlaceholder")}
              value={updateForm.md}
              disabled={busy !== undefined}
              onChange={(event) => { setUpdateForm(current => current === undefined ? current : { ...current, md: event.target.value }) }}
            />
          </label>
          <div className={css.actions}>
            <button type="button" className={css.btn} disabled={busy !== undefined} onClick={() => { setUpdateForm(undefined) }}>{t("milestoneCancel")}</button>
            <button
              type="button"
              className={`${css.btn} ${css.btnPrimary}`}
              disabled={busy !== undefined || (updateForm.mode === "edit" && updateForm.md === updateForm.savedMd && updateForm.health === updateForm.savedHealth)}
              onClick={() => { void submitUpdate() }}
            >
              {busy === "update" ? t("updateSaving") : updateForm.mode === "create" ? t("updatePublish") : t("save")}
            </button>
          </div>
        </div>
      )
      : updates.length === 0 && updateError === undefined
        ? <p className={css.muted}>{t("updateEmpty")}</p>
        : (
          <ol className={css.milestoneList} data-update-list>
            {updates.map(entry => {
              const percent = entry.snapshot.progress === null ? null : Math.round(entry.snapshot.progress * 100)
              return (
                <li key={entry.id} className={`${css.milestoneCard} ${css.updateCard}`} data-update-id={entry.id} data-update-health={entry.health}>
                  <div className={css.milestoneTop}>
                    <h4 className={css.milestoneTitle}>{new Date(entry.createdAt).toISOString().slice(0, 10)} · {t(`health_${entry.health}`)}</h4>
                    <div className={css.milestoneActions}>
                      {!archived && source.updateUpdate !== undefined
                        ? <button type="button" className={`${css.btn} ${css.btnCompact}`} disabled={busy !== undefined} onClick={() => { openUpdateForm(entry) }}>{t("updateEdit")}</button>
                        : null}
                      {!archived && source.deleteUpdate !== undefined
                        ? <button type="button" className={`${css.btn} ${css.btnCompact} ${css.btnDanger}`} disabled={busy !== undefined} onClick={() => { void removeUpdate(entry) }}>{t("updateDelete")}</button>
                        : null}
                    </div>
                  </div>
                  <div className={css.milestoneMeta}>
                    <span className={css.milestoneState} data-state={entry.health === "on-track" ? "done" : entry.health === "off-track" ? "overdue" : "open"}>{t(`health_${entry.health}`)}</span>
                    <span data-update-snapshot>
                      {percent === null
                        ? t("milestoneNoWork")
                        : `${String(percent)}% · ${String(entry.snapshot.counts.completed)}/${String(entry.snapshot.counts.scope)}`}
                    </span>
                  </div>
                  {entry.md !== undefined && entry.md.trim() !== ""
                    ? <p className={css.milestoneBody}>{entry.md.replace(/^#{1,6}\s+/gm, "").replace(/\*\*/g, "")}</p>
                    : null}
                  <p className={css.overviewStatus}>{t("updateSnapshotStaleHint")}</p>
                </li>
              )
            })}
          </ol>
        )}
        </>
      ),
    },
  ]

  return (
    <div className={css.root} data-matter-project-detail={projectId} data-state="ready" data-archived={archived ? "true" : "false"}>
      <IssueDetailTemplate
        title={archived || source.updateProject === undefined
          ? project.title
          : (
            <IssueTitle
              value={project.title}
              t={t}
              onSave={async (title) => {
                const updateProject = source.updateProject
                if (updateProject === undefined) throw new Error(t("projectNoPort"))
                const updated = await updateProject.call(source, { projectId: project.id, baseRev: project.rev, patch: { title } })
                accept(updated)
                setNotice({ kind: "success", text: t("projectUpdated") })
              }}
            />
          )}
        meta={`${project.key} · ${t(`projectStatus_${project.status}`)}`}
        body={(
          <div className={css.stack}>
            {archived ? <p className={`${css.notice} ${css.readonlyNotice}`} role="status">{t("projectArchivedNotice")}</p> : null}
            {notice !== undefined
              ? (
                <p className={`${css.notice} ${notice.kind === "error" ? css.noticeError : css.noticeSuccess}`} role={notice.kind === "error" ? "alert" : "status"}>
                  {notice.text}
                </p>
              )
              : null}
            <DetailDisplayController blocks={blocks} t={t} storageKey={PROJECT_DETAIL_VIEWS_STORAGE_KEY} />
          </div>
        )}
      />
    </div>
  )
}
