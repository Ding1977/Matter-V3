/**
 * Project create dialog: title, summary, property pills, description,
 * optional milestones and a single primary action, matching the reference
 * new-project modal. Metadata and dates go through the project Remote
 * namespace with an idempotent request id; description is written to the
 * project's hosted overview document after create; milestone rows are created
 * through the project milestone port with stable idempotent ids.
 *
 * @module @matter/ui-matter/client/views/ProjectCreateDialog
 */

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react"
import { createPortal } from "react-dom"
import { ISSUE_PRIORITIES, PROJECT_STATUSES } from "@matter/vocab"
import {
  Box,
  Calendar,
  CheckCircle2,
  CircleDashed,
  CircleDot,
  KeyRound,
  PauseCircle,
  Tag,
  Trash2,
  UserRound,
  UsersRound,
  XCircle,
} from "lucide-react"
import type { CreateProjectRequest, MatterIssueSource, MemberDto, ProjectDto } from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import { SelectMenu } from "../components/SelectMenu.tsx"
import { useLabelCatalog } from "../components/useLabelCatalog.ts"
import { LabelsPicker } from "../components/LabelsPicker.tsx"
import { DatePicker } from "../components/DatePicker.tsx"
import { CloseIcon, PlusIcon, PriorityIcon } from "./icons.tsx"
import { Popover } from "./Popover.tsx"
import css from "./project-create.module.css"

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

/** Emoji choices for the project icon tile. */
const PROJECT_ICONS = ["📦", "🚀", "🎯", "📊", "🛠️", "✨", "🌱", "🧪", "🏗️", "📋", "🎨", "🧭", "⚡", "🔒", "💡", "🧩"]

/** Glyph for one workflow status rendered in pills and menus. */
function statusGlyph(status: string): ReactNode {
  switch (status) {
    case "active": return <CircleDot size={14} strokeWidth={1.5} aria-hidden="true" />
    case "paused": return <PauseCircle size={14} strokeWidth={1.5} aria-hidden="true" />
    case "completed": return <CheckCircle2 size={14} strokeWidth={1.5} aria-hidden="true" />
    case "canceled": return <XCircle size={14} strokeWidth={1.5} aria-hidden="true" />
    default: return <CircleDashed size={14} strokeWidth={1.5} aria-hidden="true" />
  }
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
  const [summary, setSummary] = useState("")
  const [description, setDescription] = useState("")
  const [icon, setIcon] = useState("")
  const [iconOpen, setIconOpen] = useState(false)
  const [priority, setPriority] = useState("none")
  const [status, setStatus] = useState("planned")
  const [leadId, setLeadId] = useState("")
  const [members, setMembers] = useState<readonly string[]>([])
  const [memberList, setMemberList] = useState<readonly MemberDto[]>([])
  const [labels, setLabels] = useState<readonly string[]>([])
  const [startDate, setStartDate] = useState("")
  const [targetDate, setTargetDate] = useState("")
  const [labelsOpen, setLabelsOpen] = useState(false)
  const [startOpen, setStartOpen] = useState(false)
  const [targetOpen, setTargetOpen] = useState(false)
  const [milestones, setMilestones] = useState<readonly { readonly id: string; readonly title: string }[]>([])
  const pendingMilestoneFocus = useRef<string | null>(null)
  const labelCatalog = useLabelCatalog(source)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const requestIdRef = useRef(newRequestId())
  const titleRef = useRef<HTMLInputElement>(null)
  const summaryRef = useRef<HTMLInputElement>(null)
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
    if (typeof source.listMembers !== "function") return
    let alive = true
    source.listMembers().then((entries) => {
      if (alive) setMemberList(entries)
    }).catch(() => {
      if (alive) setMemberList([])
    })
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

  const activeMembers = memberList.filter(member => member.status === "active")
  const memberOptions = activeMembers.map(member => ({
    value: member.userId,
    label: member.name === "" ? (member.email === "" ? member.userId : member.email) : member.name,
  }))

  const addMilestone = (): void => {
    const id = newRequestId()
    pendingMilestoneFocus.current = id
    setMilestones(current => [...current, { id, title: "" }])
  }

  const removeMilestone = (id: string): void => {
    setMilestones(current => current.filter(row => row.id !== id))
  }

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
    const milestoneRows = milestones.filter(row => row.title.trim() !== "")
    if (milestoneRows.length > 0 && source.createMilestone === undefined) {
      setError(t("milestoneUnavailable"))
      return
    }
    const request: CreateProjectRequest = {
      requestId: requestIdRef.current,
      title: trimmed,
      ...(rawKey === "" ? {} : { key: rawKey }),
      ...(summary.trim() === "" ? {} : { summary: summary.trim() }),
      ...(icon === "" ? {} : { icon }),
      ...(priority === "none" ? {} : { priority }),
      ...(status === "planned" ? {} : { status }),
      ...(leadId.trim() === "" ? {} : { leadId: leadId.trim() }),
      ...(labels.length === 0 ? {} : { labels }),
      ...(members.length === 0 ? {} : { members }),
      ...(startDate === "" ? {} : { startDate, startResolution: "day" }),
      ...(targetDate === "" ? {} : { targetDate, targetResolution: "day" }),
    }
    setBusy(true)
    setError(null)
    try {
      const created = await createProject.call(source, request)
      const overviewText = description.trim()
      if (overviewText !== "" && created.overviewDocumentId !== undefined
        && source.getDocumentForEditor !== undefined && source.updateDocumentContent !== undefined) {
        const editor = await source.getDocumentForEditor(created.overviewDocumentId)
        await source.updateDocumentContent({
          documentId: editor.id,
          baseContentRev: editor.contentRev,
          md: description,
        })
      }
      if (milestoneRows.length > 0 && source.createMilestone !== undefined) {
        for (const row of milestoneRows) {
          await source.createMilestone({
            requestId: row.id,
            projectId: created.id,
            title: row.title.trim(),
          })
        }
      }
      setBusy(false)
      setIconOpen(false)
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
        <div className={css.header}>
          <h2 id="matter-project-create-title" className={css.heading}>{t("newProject")}</h2>
          <button
            type="button"
            className={css.close}
            aria-label={t("close")}
            title={t("close")}
            onClick={() => { if (!busy) onClose() }}
            disabled={busy}
          >
            <CloseIcon />
          </button>
        </div>
        <form className={css.form} onSubmit={onSubmit}>
          <div className={css.body}>
            <div className={css.editor}>
              <div className={css.iconRow}>
                <Popover
                  open={iconOpen && !busy}
                  onOpenChange={(next) => { if (!busy) setIconOpen(next) }}
                  label={t("projectIcon")}
                  width={236}
                  align="start"
                  zIndex={1300}
                  panelAttrs={{ "data-project-icon-picker": "" }}
                  trigger={(toggle) => (
                    <button
                      type="button"
                      className={css.iconTrigger}
                      aria-label={t("projectIcon")}
                      aria-haspopup="dialog"
                      aria-expanded={iconOpen}
                      disabled={busy}
                      onClick={toggle}
                    >
                      {icon === ""
                        ? <Box size={18} strokeWidth={1.75} aria-hidden="true" />
                        : <span aria-hidden="true">{icon}</span>}
                    </button>
                  )}
                >
                  <div className={css.iconGrid} role="group" aria-label={t("projectIcon")}>
                    {PROJECT_ICONS.map(emoji => (
                      <button
                        key={emoji}
                        type="button"
                        className={css.iconChoice}
                        data-selected={icon === emoji ? "true" : undefined}
                        aria-label={emoji}
                        aria-pressed={icon === emoji}
                        onClick={() => {
                          setIcon(emoji)
                          setIconOpen(false)
                        }}
                      >
                        {emoji}
                      </button>
                    ))}
                    <button
                      type="button"
                      className={css.iconReset}
                      disabled={icon === ""}
                      onClick={() => {
                        setIcon("")
                        setIconOpen(false)
                      }}
                    >
                      {t("projectIconReset")}
                    </button>
                  </div>
                </Popover>
              </div>
              <input
                ref={titleRef}
                className={css.titleInput}
                name="project-title"
                value={title}
                onChange={(event) => { setTitle(event.target.value) }}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault()
                    summaryRef.current?.focus()
                  }
                }}
                placeholder={t("projectTitlePlaceholder")}
                aria-label={t("projectTitle")}
                aria-required="true"
                autoComplete="off"
                disabled={busy}
              />
              <input
                ref={summaryRef}
                className={css.summaryInput}
                name="project-summary"
                value={summary}
                onChange={(event) => { setSummary(event.target.value) }}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault()
                    descriptionRef.current?.focus()
                  }
                }}
                placeholder={t("projectSummaryPlaceholder")}
                aria-label={t("projectSummary")}
                autoComplete="off"
                disabled={busy}
              />
              <div className={css.properties}>
                <span className={css.pill}>
                  <span className={css.pillIcon} aria-hidden="true">{statusGlyph(status)}</span>
                  <SelectMenu
                    label={t("field_status")}
                    name="project-status"
                    triggerVariant="ghost"
                    triggerClassName={css.pillTrigger}
                    searchLabel={t("searchOptions")}
                    emptyMessage={t("noOptionsMatch")}
                    value={status}
                    options={PROJECT_STATUSES.map(entry => ({
                      value: entry,
                      label: t(`projectStatus_${entry}`),
                      icon: statusGlyph(entry),
                    }))}
                    onChange={setStatus}
                    disabled={busy}
                  />
                </span>
                <span className={css.pill}>
                  <span className={css.pillIcon} aria-hidden="true">
                    <PriorityIcon priority={priority === "none" ? undefined : priority} />
                  </span>
                  <SelectMenu
                    label={t("field_priority")}
                    name="project-priority"
                    triggerVariant="ghost"
                    triggerClassName={css.pillTrigger}
                    searchLabel={t("searchOptions")}
                    emptyMessage={t("noOptionsMatch")}
                    value={priority}
                    options={ISSUE_PRIORITIES.map(entry => ({
                      value: entry,
                      label: t(`priority_${entry}`),
                      icon: <PriorityIcon priority={entry === "none" ? undefined : entry} />,
                    }))}
                    onChange={setPriority}
                    disabled={busy}
                  />
                </span>
                <span className={css.pill}>
                  <span className={css.pillIcon} aria-hidden="true">
                    <UserRound size={14} strokeWidth={1.5} />
                  </span>
                  <SelectMenu
                    label={t("projectLead")}
                    name="project-lead"
                    triggerVariant="ghost"
                    triggerClassName={css.pillTrigger}
                    placeholder={t("projectLead")}
                    searchLabel={t("searchOptions")}
                    emptyMessage={t("noOptionsMatch")}
                    value={leadId}
                    options={memberOptions}
                    onChange={setLeadId}
                    disabled={busy}
                  />
                </span>
                <span className={css.pill}>
                  <span className={css.pillIcon} aria-hidden="true">
                    <UsersRound size={14} strokeWidth={1.5} />
                  </span>
                  <SelectMenu
                    label={t("projectMembers")}
                    name="project-members"
                    triggerVariant="ghost"
                    triggerClassName={css.pillTrigger}
                    placeholder={t("projectMembers")}
                    searchLabel={t("searchOptions")}
                    emptyMessage={t("noOptionsMatch")}
                    selectedValues={members}
                    options={memberOptions}
                    onSelectedChange={setMembers}
                    disabled={busy}
                  />
                </span>
                <span className={css.pill}>
                  <span className={css.pillIcon} aria-hidden="true">
                    <Calendar size={14} strokeWidth={1.5} />
                  </span>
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
                    zIndex={1300}
                  />
                </span>
                <span className={css.pill}>
                  <span className={css.pillIcon} aria-hidden="true">
                    <Calendar size={14} strokeWidth={1.5} />
                  </span>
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
                    zIndex={1300}
                  />
                </span>
                <span className={css.pill}>
                  <span className={css.pillIcon} aria-hidden="true">
                    <Tag size={14} strokeWidth={1.5} />
                  </span>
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
                    triggerVariant="ghost"
                    triggerClassName={css.pillTrigger}
                    placeholder={t("field_labels")}
                    triggerLabel={t("field_labels")}
                    searchLabel={t("searchOrAdd", { field: t("field_labels") })}
                  />
                </span>
                <label className={`${css.pill} ${css.keyPill}`}>
                  <span className={css.pillIcon} aria-hidden="true">
                    <KeyRound size={14} strokeWidth={1.5} />
                  </span>
                  <input
                    className={css.keyInput}
                    name="project-key"
                    value={key}
                    onChange={(event) => { setKey(event.target.value.toUpperCase()) }}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault()
                        summaryRef.current?.focus()
                      }
                    }}
                    placeholder={t("projectKey")}
                    aria-label={t("projectKey")}
                    autoComplete="off"
                    maxLength={16}
                    spellCheck={false}
                    disabled={busy}
                  />
                </label>
              </div>
              <div className={css.divider} aria-hidden="true" />
              <textarea
                ref={descriptionRef}
                className={css.descriptionInput}
                name="project-description"
                value={description}
                onChange={(event) => { setDescription(event.target.value) }}
                placeholder={t("projectDescriptionPlaceholder")}
                aria-label={t("descriptionTitle")}
                disabled={busy}
              />
              <div className={css.milestones}>
                <div className={css.milestoneBar}>
                  <span className={css.milestoneLabel}>{t("milestones")}</span>
                  <button
                    type="button"
                    className={css.milestoneAdd}
                    disabled={busy}
                    onClick={addMilestone}
                  >
                    <span className={css.pillIcon} aria-hidden="true"><PlusIcon /></span>
                    <span>{t("milestoneAdd")}</span>
                  </button>
                </div>
                {milestones.length === 0
                  ? null
                  : (
                    <ul className={css.milestoneList}>
                      {milestones.map(row => (
                        <li key={row.id} className={css.milestoneRow}>
                          <input
                            className={css.milestoneInput}
                            name="project-milestone"
                            value={row.title}
                            ref={(node) => {
                              if (node !== null && pendingMilestoneFocus.current === row.id) {
                                pendingMilestoneFocus.current = null
                                node.focus()
                              }
                            }}
                            onChange={(event) => {
                              const next = event.target.value
                              setMilestones(current => current.map(entry => entry.id === row.id ? { ...entry, title: next } : entry))
                            }}
                            onKeyDown={(event) => {
                              if (event.key === "Enter") {
                                event.preventDefault()
                                if (row.title.trim() !== "") addMilestone()
                              }
                            }}
                            placeholder={t("milestoneTitle")}
                            aria-label={t("milestoneTitle")}
                            disabled={busy}
                          />
                          <button
                            type="button"
                            className={css.milestoneRemove}
                            aria-label={t("milestoneDelete")}
                            title={t("milestoneDelete")}
                            disabled={busy}
                            onClick={() => { removeMilestone(row.id) }}
                          >
                            <Trash2 size={14} strokeWidth={1.5} aria-hidden="true" />
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
              </div>
            </div>
          </div>
          {error !== null ? <p className={css.error} role="alert">{error}</p> : null}
          <div className={css.footer}>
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
