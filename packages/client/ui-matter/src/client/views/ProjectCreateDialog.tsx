/**
 * Project create dialog: title (required), optional key and priority, sent
 * through the project Remote namespace with an idempotent request id.
 *
 * @module @matter/ui-matter/client/views/ProjectCreateDialog
 */

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react"
import { createPortal } from "react-dom"
import { ISSUE_PRIORITIES, PROJECT_STATUSES } from "@matter/vocab"
import type { CreateProjectRequest, MatterIssueSource, ProjectDto } from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import { SelectMenu } from "../components/SelectMenu.tsx"
import { useLabelCatalog } from "../components/useLabelCatalog.ts"
import { LabelsPicker } from "../components/LabelsPicker.tsx"
import { DatePicker } from "../components/DatePicker.tsx"
import { CloseIcon } from "./icons.tsx"
import css from "./form-dialog.module.css"

/** Props of the project create dialog. */
export interface ProjectCreateDialogProps {
  /** Source carrying the project write port. */
  readonly source: MatterIssueSource
  /** Dictionary lookup. */
  readonly t: Translate
  /** Close without creating. */
  readonly onClose: () => void
  /** Called after a successful create. */
  readonly onCreated: (project: ProjectDto) => void
}

/** One client request id for create idempotency. */
function newRequestId(): string {
  const crypto = globalThis.crypto as { randomUUID?: () => string } | undefined
  if (typeof crypto?.randomUUID === "function") return crypto.randomUUID()
  return `project-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

/** Focusable elements for the Tab trap. */
const FOCUSABLE = 'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])'

/** Split comma/Chinese-comma/newline member ids. */
function splitMemberIds(value: string): string[] {
  return value.split(/[,，\n]/).map(part => part.trim()).filter(part => part !== "")
}

/** Backend key rule. */
const KEY_PATTERN = /^[A-Z][A-Z0-9-]{1,15}$/

/**
 * Render the project create dialog in a body portal.
 * @param props - source, dictionary, close and created callbacks.
 * @returns the portal element.
 */
export function ProjectCreateDialog({ source, t, onClose, onCreated }: ProjectCreateDialogProps): ReactNode {
  const [title, setTitle] = useState("")
  const [key, setKey] = useState("")
  const [priority, setPriority] = useState("none")
  const [status, setStatus] = useState("planned")
  const [leadId, setLeadId] = useState("")
  const [labels, setLabels] = useState<readonly string[]>([])
  const [members, setMembers] = useState("")
  const [startDate, setStartDate] = useState("")
  const [targetDate, setTargetDate] = useState("")
  const [labelsOpen, setLabelsOpen] = useState(false)
  const [startOpen, setStartOpen] = useState(false)
  const [targetOpen, setTargetOpen] = useState(false)
  const labelCatalog = useLabelCatalog(source)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const requestIdRef = useRef(newRequestId())
  const titleRef = useRef<HTMLInputElement>(null)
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

  const submit = async (): Promise<void> => {
    if (busy) return
    const trimmed = title.trim()
    if (trimmed === "") {
      setError(t("projectRequired"))
      titleRef.current?.focus({ preventScroll: true })
      return
    }
    const rawKey = key.trim().toUpperCase()
    if (rawKey !== "" && !KEY_PATTERN.test(rawKey)) {
      setError(t("projectKeyInvalid"))
      return
    }
    const createProject = source.createProject
    if (createProject === undefined) {
      setError(t("projectNoPort"))
      return
    }
    const request: CreateProjectRequest = {
      requestId: requestIdRef.current,
      title: trimmed,
      ...(rawKey === "" ? {} : { key: rawKey }),
      ...(priority === "none" ? {} : { priority }),
      ...(status === "planned" ? {} : { status }),
      ...(leadId.trim() === "" ? {} : { leadId: leadId.trim() }),
      ...(labels.length === 0 ? {} : { labels }),
      ...(members.trim() === "" ? {} : { members: splitMemberIds(members) }),
      ...(startDate === "" ? {} : { startDate, startResolution: "day" }),
      ...(targetDate === "" ? {} : { targetDate, targetResolution: "day" }),
    }
    setBusy(true)
    setError(null)
    try {
      const created = await createProject.call(source, request)
      setBusy(false)
      onCreated(created)
      onClose()
    } catch (caught: unknown) {
      setBusy(false)
      setError(caught instanceof Error ? caught.message : String(caught))
    }
  }

  const onSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    void submit()
  }

  return createPortal(
    <div className={css.root}>
      <div className={css.mask} aria-hidden="true" onClick={() => { if (!busy) onClose() }} />
      <div ref={dialogRef} className={css.dialog} role="dialog" aria-modal="true" aria-labelledby="matter-project-create-title">
        <div className={css.head}>
          <h2 id="matter-project-create-title" className={css.heading}>{t("newProject")}</h2>
          <button type="button" className={css.close} aria-label={t("close")} onClick={onClose} disabled={busy}>
            <CloseIcon />
          </button>
        </div>
        <form className={css.form} onSubmit={onSubmit}>
          <div className={css.content}>
            <label className={css.field}>
              <span className={css.label}>{t("projectTitle")}</span>
              <input
                ref={titleRef}
                className={css.input}
                name="project-title"
                value={title}
                onChange={(event) => { setTitle(event.target.value) }}
                placeholder={t("projectTitlePlaceholder")}
                aria-required="true"
                autoComplete="off"
                disabled={busy}
              />
            </label>
            <div className={css.row}>
              <label className={css.field}>
                <span className={css.label}>{t("projectKey")}</span>
                <input
                  className={css.input}
                  name="project-key"
                  value={key}
                  onChange={(event) => { setKey(event.target.value.toUpperCase()) }}
                  placeholder={t("projectKeyPlaceholder")}
                  autoComplete="off"
                  maxLength={16}
                  spellCheck={false}
                  disabled={busy}
                />
              </label>
            </div>
            <div className={css.row}>
              <label className={css.field}>
                <span className={css.label}>{t("field_status")}</span>
                <SelectMenu
                  label={t("field_status")}
                  name="project-status"
                  value={status}
                  options={PROJECT_STATUSES.map(entry => ({ value: entry, label: t(`projectStatus_${entry}`) }))}
                  onChange={setStatus}
                  disabled={busy}
                  className={css.fieldSelect}
                />
              </label>
              <label className={css.field}>
                <span className={css.label}>{t("field_priority")}</span>
                <SelectMenu
                  label={t("field_priority")}
                  name="project-priority"
                  value={priority}
                  options={ISSUE_PRIORITIES.map(entry => ({ value: entry, label: t(`priority_${entry}`) }))}
                  onChange={setPriority}
                  disabled={busy}
                  className={css.fieldSelect}
                />
              </label>
            </div>
            <div className={css.row}>
              <label className={css.field}>
                <span className={css.label}>{t("projectLead")}</span>
                <input
                  className={css.input}
                  name="project-lead"
                  value={leadId}
                  onChange={(event) => { setLeadId(event.target.value) }}
                  placeholder={t("projectLeadPlaceholder")}
                  autoComplete="off"
                  disabled={busy}
                />
              </label>
              <label className={css.field}>
                <span className={css.label}>{t("projectMembers")}</span>
                <input
                  className={css.input}
                  name="project-members"
                  value={members}
                  onChange={(event) => { setMembers(event.target.value) }}
                  placeholder={t("projectMembersPlaceholder")}
                  autoComplete="off"
                  disabled={busy}
                />
              </label>
            </div>
            <div className={css.row}>
              <div className={css.field}>
                <LabelsPicker
                  source={source}
                  value={labels}
                  onChange={setLabels}
                  customLabels={labelCatalog.labels}
                  onCustomLabelsChange={labelCatalog.setLabels}
                  t={t}
                  open={labelsOpen}
                  onOpenChange={setLabelsOpen}
                  disabled={busy}
                  placeholder={t("field_labels")}
                  triggerLabel={t("field_labels")}
                  searchLabel={t("searchOptions")}
                />
              </div>
              <div className={css.field}>
                <DatePicker
                  label={t("projectStart")}
                  value={startDate}
                  onChange={setStartDate}
                  placeholder={t("projectStart")}
                  clearLabel={t("dateClear")}
                  prevLabel={t("calendarPrev")}
                  nextLabel={t("calendarNext")}
                  locale={t("editorLocale") === "en" ? "en-US" : "zh-CN"}
                  disabled={busy}
                  open={startOpen}
                  onOpenChange={setStartOpen}
                />
              </div>
              <div className={css.field}>
                <DatePicker
                  label={t("projectEnd")}
                  value={targetDate}
                  onChange={setTargetDate}
                  placeholder={t("projectEnd")}
                  clearLabel={t("dateClear")}
                  prevLabel={t("calendarPrev")}
                  nextLabel={t("calendarNext")}
                  locale={t("editorLocale") === "en" ? "en-US" : "zh-CN"}
                  disabled={busy}
                  open={targetOpen}
                  onOpenChange={setTargetOpen}
                />
              </div>
            </div>
          </div>
          {error !== null ? <p className={css.error} role="alert">{error}</p> : null}
          <div className={css.footer}>
            <button type="button" className={css.secondaryBtn} onClick={onClose} disabled={busy}>{t("cancel")}</button>
            <button type="submit" className={css.primaryBtn} disabled={busy}>
              {busy ? t("creatingProject") : t("newProject")}
            </button>
          </div>
        </form>
      </div>
    </div>,
    document.body,
  )
}
