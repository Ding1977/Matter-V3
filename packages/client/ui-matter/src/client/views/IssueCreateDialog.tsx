/**
 * Work-item create dialog.
 *
 * The shell follows the DSH modal surface (unblurred mask, secondary layer,
 * panel radius, prominent elevation, frame-safe overlay padding); the inner
 * layout follows the v2 create-issue modal: borderless title, description
 * area, icon property pills pinned above the footer, and a footer with the
 * official "create more" switch and the primary create action.
 *
 * @module @matter/ui-matter/client/views/IssueCreateDialog
 */

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react"
import { createPortal } from "react-dom"
import { ISSUE_PRIORITIES, ISSUE_TYPES } from "@matter/vocab"
import { Switch } from "@deepseek-ai/dsh-client-ui-primitives/client"
import { Calendar, Layers, Tag } from "lucide-react"
import type { CreateIssueRequest, IssueDto, MatterIssueSource, ProjectDto } from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import { labelTone, priorityLabelKey, typeLabelKey } from "../domain/index.ts"
import { DatePicker } from "../components/DatePicker.tsx"
import { SelectMenu } from "../components/SelectMenu.tsx"
import { CloseIcon, DswIcon, PlusIcon, PriorityIcon } from "./icons.tsx"
import css from "./issue-create.module.css"

/** Props the create dialog receives. */
export interface IssueCreateDialogProps {
  /** Work-item source that receives the create request. */
  readonly source: MatterIssueSource
  /** Dictionary lookup. */
  readonly t: Translate
  /** Close the dialog. */
  readonly onClose: () => void
  /** Called after a successful create; `continueCreating` reflects the footer switch. */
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
  const [labels, setLabels] = useState<readonly string[]>([])
  const [areas, setAreas] = useState<readonly string[]>([])
  const [labelOptions, setLabelOptions] = useState<readonly string[]>([])
  const [areaOptions, setAreaOptions] = useState<readonly string[]>([])
  const [projectId, setProjectId] = useState("")
  const [projects, setProjects] = useState<readonly ProjectDto[]>([])
  const [dueDate, setDueDate] = useState("")
  const [createMore, setCreateMore] = useState(false)
  const [expanded, setExpanded] = useState(false)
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
    source.list().then((issues) => {
      if (!alive) return
      const nextAreas = new Set<string>()
      const nextLabels = new Set<string>()
      for (const issue of issues) {
        for (const area of issue.areas ?? []) nextAreas.add(area)
        for (const label of issue.labels ?? []) nextLabels.add(label)
      }
      setAreaOptions([...nextAreas])
      setLabelOptions([...nextLabels])
    }).catch(() => undefined)
    return () => { alive = false }
  }, [source])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        if (event.defaultPrevented) return
        if (document.querySelector('[role="menu"], [data-menu-popup], [role="dialog"]:not([aria-modal="true"])') !== null) return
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
    setLabels([])
    setAreas([])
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
      ...(labels.length === 0 ? {} : { labels }),
      ...(areas.length === 0 ? {} : { areas }),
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
        className={expanded ? `${css.dialog} ${css.dialogExpanded}` : css.dialog}
        role="dialog"
        aria-modal="true"
        aria-label={t("createIssue")}
      >
        <div className={css.actions}>
          <button
            type="button"
            className={css.iconButton}
            aria-label={expanded ? t("createCollapse") : t("createExpand")}
            aria-pressed={expanded}
            onClick={() => { setExpanded((next) => !next) }}
          >
            <DswIcon name="fullscreen-outline" />
          </button>
          <button
            type="button"
            className={css.iconButton}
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
            <span className={css.propertyPill}>
              <span className={css.propertyIcon} aria-hidden="true"><span className={css.typeDot} /></span>
              <SelectMenu
                label={t("field_type")}
                triggerVariant="ghost"
                triggerClassName={css.propertyTrigger}
                searchLabel={t("searchOptions")}
                emptyMessage={t("noOptionsMatch")}
                value={issueType}
                disabled={busy}
                options={ISSUE_TYPES.map((type) => ({
                  value: type,
                  label: t(typeLabelKey(type)),
                  icon: <span className={css.menuDot} aria-hidden="true" />,
                }))}
                onChange={setIssueType}
              />
            </span>
            <span className={css.propertyPill}>
              <span className={css.propertyIcon} aria-hidden="true">
                <PriorityIcon priority={priority === "none" ? undefined : priority} />
              </span>
              <SelectMenu
                label={t("field_priority")}
                triggerVariant="ghost"
                triggerClassName={css.propertyTrigger}
                searchLabel={t("searchOptions")}
                emptyMessage={t("noOptionsMatch")}
                value={priority}
                disabled={busy}
                options={ISSUE_PRIORITIES.map((value) => ({
                  value,
                  label: t(priorityLabelKey(value)),
                  icon: <PriorityIcon priority={value === "none" ? undefined : value} />,
                }))}
                onChange={setPriority}
              />
            </span>
            {projects.length === 0
              ? null
              : (
                <span className={css.propertyPill}>
                  <span className={css.propertyIcon} aria-hidden="true">
                    <DswIcon name="folder-open-outline" size={14} />
                  </span>
                  <SelectMenu
                    label={t("field_project")}
                    triggerVariant="ghost"
                    triggerClassName={css.propertyTrigger}
                    searchLabel={t("searchOptions")}
                    emptyMessage={t("noOptionsMatch")}
                    value={projectId}
                    disabled={busy}
                    options={[
                      { value: "", label: t("docProjectUnbound"), icon: <DswIcon name="folder-open-outline" size={14} /> },
                      ...projects.map((project) => ({
                        value: project.id,
                        label: project.title,
                        icon: <DswIcon name="folder-open-outline" size={14} />,
                      })),
                    ]}
                    onChange={setProjectId}
                  />
                </span>
              )}
            <span className={css.propertyPill}>
              <span className={css.propertyIcon} aria-hidden="true">
                <Layers size={14} strokeWidth={1.5} />
              </span>
              <SelectMenu
                label={t("field_areas")}
                triggerVariant="ghost"
                triggerClassName={css.propertyTrigger}
                placeholder={t("field_areas")}
                searchLabel={t("searchOrAdd", { field: t("field_areas") })}
                emptyMessage={t("noOptionsMatch")}
                createLabel={(value) => t("createAddOption", { value })}
                selectedValues={areas}
                options={areaOptions.map((area) => ({
                  value: area,
                  label: area,
                  icon: <span className={css.menuDot} aria-hidden="true" />,
                }))}
                onSelectedChange={setAreas}
                onCreate={(value) => {
                  setAreas((current) => current.includes(value) ? current : [...current, value])
                  setAreaOptions((current) => current.includes(value) ? current : [...current, value])
                }}
                disabled={busy}
              />
            </span>
            <span className={css.propertyPill}>
              <span className={css.propertyIcon} aria-hidden="true">
                <Tag size={14} strokeWidth={1.5} />
              </span>
              <SelectMenu
                label={t("field_labels")}
                triggerVariant="ghost"
                triggerClassName={css.propertyTrigger}
                placeholder={t("field_labels")}
                searchLabel={t("searchOrAdd", { field: t("field_labels") })}
                emptyMessage={t("noOptionsMatch")}
                createLabel={(value) => t("createAddOption", { value })}
                selectedValues={labels}
                options={labelOptions.map((label) => ({
                  value: label,
                  label,
                  icon: <span className={css.menuDot} data-tone={String(labelTone(label))} aria-hidden="true" />,
                }))}
                onSelectedChange={setLabels}
                onCreate={(value) => {
                  setLabels((current) => current.includes(value) ? current : [...current, value])
                  setLabelOptions((current) => current.includes(value) ? current : [...current, value])
                }}
                disabled={busy}
              />
            </span>
            <span className={css.propertyPill}>
              <span className={css.propertyIcon} aria-hidden="true">
                <Calendar size={14} strokeWidth={1.5} />
              </span>
              <DatePicker
                label={t("field_due")}
                placeholder={t("sortFieldDue")}
                clearLabel={t("dateClear")}
                prevLabel={t("calendarPrev")}
                nextLabel={t("calendarNext")}
                locale={t("editorLocale") === "en" ? "en-US" : "zh-CN"}
                value={dueDate}
                disabled={busy}
                onChange={setDueDate}
                zIndex={1300}
              />
            </span>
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
            <div className={css.footerActions}>
              <Switch
                checked={createMore}
                label={t("createMore")}
                disabled={busy}
                onChange={(next) => { setCreateMore(next) }}
              />
              <span className={css.moreText}>{t("createMore")}</span>
              <button type="submit" className={css.primaryBtn} disabled={busy || title.trim() === ""}>
                <PlusIcon />
                {busy ? t("creating") : t("createIssue")}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>,
    document.body,
  )
}
