/**
 * Work-item create dialog.
 *
 * The shell follows the DSH modal surface (unblurred mask, secondary layer,
 * panel radius, prominent elevation, frame-safe overlay padding); the inner
 * layout follows the v2 create-issue modal: breadcrumb header, borderless
 * title, description area, property pills pinned above the footer, and a
 * footer with "create more" and the primary create action.
 *
 * @module @matter/ui-matter/client/views/IssueCreateDialog
 */

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react"
import { createPortal } from "react-dom"
import { ISSUE_PRIORITIES, ISSUE_TYPES } from "@matter/vocab"
import type { CreateIssueRequest, IssueDto, MatterIssueSource, ProjectDto } from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import { priorityLabelKey, typeLabelKey } from "../domain/index.ts"
import { CloseIcon, PlusIcon, PriorityIcon } from "./icons.tsx"
import css from "./issue-create.module.css"

/** Props the create dialog receives. */
export interface IssueCreateDialogProps {
  /** Work-item source that receives the create request. */
  readonly source: MatterIssueSource
  /** Dictionary lookup. */
  readonly t: Translate
  /** Close the dialog. */
  readonly onClose: () => void
  /** Called after a successful create; `continueCreating` reflects the footer checkbox. */
  readonly onCreated: (issue: IssueDto, continueCreating: boolean) => void
}

/**
 * Make one client request id for create idempotency.
 * @returns a request id.
 */
function newRequestId(): string {
  const crypto = globalThis.crypto as { randomUUID?: () => string } | undefined
  if (typeof crypto?.randomUUID === "function") return crypto.randomUUID()
  return `create-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

/** Parse comma-separated values into a wire array. */
function parseList(raw: string): readonly string[] {
  return raw.split(/[,，]/).map((part) => part.trim()).filter((part) => part !== "")
}

/** Focusable elements inside the dialog for the Tab trap. */
const FOCUSABLE = 'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])'

/**
 * Render the create-work-item dialog in a body portal.
 * @param props - source, dictionary, close and created callbacks.
 * @returns the portal element.
 */
export function IssueCreateDialog({ source, t, onClose, onCreated }: IssueCreateDialogProps): ReactNode {
  const [title, setTitle] = useState("")
  const [description, setDescription] = useState("")
  const [issueType, setIssueType] = useState("task")
  const [priority, setPriority] = useState("none")
  const [labels, setLabels] = useState("")
  const [areas, setAreas] = useState("")
  const [projectId, setProjectId] = useState("")
  const [projects, setProjects] = useState<readonly ProjectDto[]>([])
  const [dueDate, setDueDate] = useState("")
  const [createMore, setCreateMore] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const requestIdRef = useRef(newRequestId())
  const titleRef = useRef<HTMLInputElement>(null)
  const descriptionRef = useRef<HTMLTextAreaElement>(null)
  const dialogRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = "hidden"
    titleRef.current?.focus({ preventScroll: true })
    return () => {
      document.body.style.overflow = previousOverflow
      if (previousFocus?.isConnected === true) previousFocus.focus({ preventScroll: true })
    }
  }, [])

  useEffect(() => {
    let alive = true
    source.listProjects?.().then((entries) => {
      if (alive) setProjects(entries)
    }).catch(() => undefined)
    return () => { alive = false }
  }, [source])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        event.preventDefault()
        if (!busy) onClose()
        return
      }
      if (event.key !== "Tab") return
      const dialog = dialogRef.current
      if (dialog === null) return
      const focusable = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE))
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (first === undefined || last === undefined) return
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }
    document.addEventListener("keydown", onKeyDown)
    return () => { document.removeEventListener("keydown", onKeyDown) }
  }, [busy, onClose])

  const resetDraft = (): void => {
    setTitle("")
    setDescription("")
    setLabels("")
    setAreas("")
    setProjectId("")
    setDueDate("")
    setError(null)
    requestIdRef.current = newRequestId()
    titleRef.current?.focus({ preventScroll: true })
  }

  const submit = async (): Promise<void> => {
    const trimmed = title.trim()
    if (trimmed === "" || busy) return
    const request: CreateIssueRequest = {
      requestId: requestIdRef.current,
      title: trimmed,
      issueType,
      ...(priority === "none" ? {} : { priority }),
      ...(parseList(labels).length === 0 ? {} : { labels: parseList(labels) }),
      ...(parseList(areas).length === 0 ? {} : { areas: parseList(areas) }),
      ...(projectId === "" ? {} : { projectId }),
      ...(dueDate.trim() === "" ? {} : { dueDate: dueDate.trim() }),
      ...(description.trim() === "" ? {} : { md: description }),
    }
    setBusy(true)
    setError(null)
    try {
      const created = await source.create(request)
      setBusy(false)
      if (createMore) {
        onCreated(created, true)
        resetDraft()
      } else {
        onCreated(created, false)
        onClose()
      }
    } catch (caught: unknown) {
      setBusy(false)
      setError(caught instanceof Error ? caught.message : String(caught))
    }
  }

  const onSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    void submit()
  }
  const closeFromMask = (): void => {
    if (!busy) onClose()
  }

  return createPortal(
    <div className={css.root}>
      <div className={css.mask} aria-hidden="true" onClick={closeFromMask} />
      <div
        ref={dialogRef}
        className={css.dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby="matter-create-title"
      >
        <div className={css.head}>
          <div className={css.crumbs}>
            <span className={css.teamDot} aria-hidden="true" />
            <span>{t("panel")}</span>
            <span className={css.crumbSep} aria-hidden="true">/</span>
            <h2 id="matter-create-title" className={css.crumbCurrent}>{t("createIssue")}</h2>
          </div>
          <button
            type="button"
            className={css.close}
            aria-label={t("close")}
            title={t("close")}
            disabled={busy}
            onClick={() => { if (!busy) onClose() }}
          >
            <CloseIcon />
          </button>
        </div>
        <form className={css.form} onSubmit={onSubmit}>
          <div className={css.content}>
            <input
              ref={titleRef}
              className={css.titleInput}
              value={title}
              placeholder={t("createTitlePlaceholder")}
              aria-label={t("createTitlePlaceholder")}
              autoComplete="off"
              disabled={busy}
              onChange={(event) => { setTitle(event.target.value) }}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault()
                  descriptionRef.current?.focus()
                }
              }}
            />
            <textarea
              ref={descriptionRef}
              className={css.descriptionInput}
              value={description}
              placeholder={t("createDescriptionPlaceholder")}
              aria-label={t("descriptionTitle")}
              disabled={busy}
              onChange={(event) => { setDescription(event.target.value) }}
            />
          </div>
          <div className={css.properties}>
            <label className={css.propertyPill}>
              <span className={css.propertyPrefix}>{t("field_type")}</span>
              <select
                className={css.propertySelect}
                aria-label={t("field_type")}
                value={issueType}
                disabled={busy}
                onChange={(event) => { setIssueType(event.target.value) }}
              >
                {ISSUE_TYPES.map((type) => (
                  <option key={type} value={type}>{t(typeLabelKey(type))}</option>
                ))}
              </select>
            </label>
            <label className={css.propertyPill}>
              <PriorityIcon priority={priority === "none" ? undefined : priority} />
              <select
                className={css.propertySelect}
                aria-label={t("field_priority")}
                value={priority}
                disabled={busy}
                onChange={(event) => { setPriority(event.target.value) }}
              >
                {ISSUE_PRIORITIES.map((value) => (
                  <option key={value} value={value}>{t(priorityLabelKey(value))}</option>
                ))}
              </select>
            </label>
            {projects.length === 0
              ? null
              : (
                <label className={css.propertyPill}>
                  <span className={css.propertyPrefix}>{t("field_project")}</span>
                  <select
                    className={css.propertySelect}
                    aria-label={t("field_project")}
                    value={projectId}
                    disabled={busy}
                    onChange={(event) => { setProjectId(event.target.value) }}
                  >
                    <option value="">{t("docProjectUnbound")}</option>
                    {projects.map((project) => (
                      <option key={project.id} value={project.id}>{project.title}</option>
                    ))}
                  </select>
                </label>
              )}
            <label className={`${css.propertyPill} ${css.propertyPillGrow}`}>
              <span className={css.propertyPrefix}>{t("field_areas")}</span>
              <input
                className={`${css.propertyInput} ${css.propertyGrowInput}`}
                value={areas}
                placeholder={t("createLabelsPlaceholder")}
                aria-label={t("field_areas")}
                disabled={busy}
                onChange={(event) => { setAreas(event.target.value) }}
              />
            </label>
            <label className={`${css.propertyPill} ${css.propertyPillGrow}`}>
              <span className={css.propertyPrefix}>{t("field_labels")}</span>
              <input
                className={`${css.propertyInput} ${css.propertyGrowInput}`}
                value={labels}
                placeholder={t("createLabelsPlaceholder")}
                aria-label={t("field_labels")}
                disabled={busy}
                onChange={(event) => { setLabels(event.target.value) }}
              />
            </label>
            <label className={css.propertyPill}>
              <span className={css.propertyPrefix}>{t("field_due")}</span>
              <input
                type="date"
                className={css.propertyInput}
                value={dueDate}
                aria-label={t("field_due")}
                disabled={busy}
                onChange={(event) => { setDueDate(event.target.value) }}
              />
            </label>
          </div>
          {error === null
            ? null
            : (
              <p className={css.error} role="alert">
                <strong className={css.errorTitle}>{t("createFailed")}</strong>
                {` ${error}`}
              </p>
            )}
          <div className={css.footer}>
            <label className={css.moreLabel}>
              <input
                type="checkbox"
                checked={createMore}
                disabled={busy}
                onChange={(event) => { setCreateMore(event.target.checked) }}
              />
              {t("createMore")}
            </label>
            <button type="submit" className={css.primaryBtn} disabled={busy || title.trim() === ""}>
              <PlusIcon />
              {busy ? t("creating") : t("createIssue")}
            </button>
          </div>
        </form>
      </div>
    </div>,
    document.body,
  )
}
