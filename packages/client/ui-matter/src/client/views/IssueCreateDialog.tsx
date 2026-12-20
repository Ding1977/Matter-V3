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
import { Button, Menu, Switch } from "@deepseek-ai/dsh-client-ui-primitives/client"
import { Calendar, Layers, Tag } from "lucide-react"
import type { CreateIssueRequest, IssueDto, MatterIssueSource, ProjectDto } from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import { labelTone, priorityLabelKey, typeLabelKey } from "../domain/index.ts"
import { CloseIcon, DswIcon, PlusIcon, PriorityIcon } from "./icons.tsx"
import { Popover } from "./Popover.tsx"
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

/** One compact select rendered inside a create property pill. */
function CreateSelect(props: {
  readonly label: string
  readonly searchLabel: string
  readonly emptyMessage: string
  readonly value: string
  readonly options: readonly { readonly value: string; readonly label: string; readonly icon?: ReactNode }[]
  readonly onChange: (value: string) => void
  readonly disabled?: boolean
}): ReactNode {
  const { label, searchLabel, emptyMessage, value, options, onChange, disabled = false } = props
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState("")
  const current = options.find((option) => option.value === value)
  const filtered = query.trim() === ""
    ? options
    : options.filter((option) => option.label.toLowerCase().includes(query.trim().toLowerCase()))
  const items = filtered.map((option) => ({ id: option.value, label: option.label, ...(option.icon === undefined ? {} : { icon: option.icon }) }))
  const close = (): void => {
    setOpen(false)
    setQuery("")
  }
  return (
    <Menu
      open={open && !disabled}
      anchor={(
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className={css.propertyTrigger}
          aria-label={label}
          aria-haspopup="menu"
          aria-expanded={open}
          disabled={disabled}
          onClick={() => { setOpen((next) => !next) }}
        >
          <span className={css.propertyTriggerLabel}>{current?.label ?? ""}</span>
          <DswIcon name="chevron-down-outline" size={14} />
        </Button>
      )}
      items={items}
      selectedId={value}
      onSelect={(id) => {
        close()
        onChange(id)
      }}
      onClose={close}
      search={{
        label: searchLabel,
        value: query,
        onChange: setQuery,
        emptyMessage,
      }}
      portal
      align="start"
      side="bottom"
      autoFocus
      minWidthFromAnchor
      listClassName={css.createMenu}
    />
  )
}

/** Prefix used for the synthetic "add new value" menu row. */
const ADD_VALUE_PREFIX = "add-value:"

/** One multi-value tag menu rendered inside a create property pill. */
function CreateTagSelect(props: {
  readonly label: string
  readonly placeholder: string
  readonly searchLabel: string
  readonly emptyMessage: string
  readonly addLabel: (value: string) => string
  readonly values: readonly string[]
  readonly options: readonly string[]
  readonly renderIcon: (value: string) => ReactNode
  readonly onChange: (next: readonly string[]) => void
  readonly disabled?: boolean
}): ReactNode {
  const { label, placeholder, searchLabel, emptyMessage, addLabel, values, options, renderIcon, onChange, disabled = false } = props
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState("")
  const allOptions = [...options]
  for (const selected of values) {
    if (!allOptions.includes(selected)) allOptions.push(selected)
  }
  const trimmed = query.trim()
  const filtered = trimmed === ""
    ? allOptions
    : allOptions.filter((value) => value.toLowerCase().includes(trimmed.toLowerCase()))
  const canAdd = trimmed !== "" && !allOptions.some((value) => value.toLowerCase() === trimmed.toLowerCase())
  const items = [
    ...filtered.map((value) => ({ id: value, label: value, icon: renderIcon(value) })),
    ...(canAdd ? [{ id: `${ADD_VALUE_PREFIX}${trimmed}`, label: addLabel(trimmed), icon: <DswIcon name="plus-outline" size={14} /> }] : []),
  ]
  const close = (): void => {
    setOpen(false)
    setQuery("")
  }
  const toggle = (value: string): void => {
    onChange(values.includes(value) ? values.filter((entry) => entry !== value) : [...values, value])
  }
  const display = values.length === 0
    ? placeholder
    : values.length <= 2
      ? values.join(", ")
      : `${values.slice(0, 2).join(", ")} +${String(values.length - 2)}`
  return (
    <Menu
      open={open && !disabled}
      anchor={(
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className={css.propertyTrigger}
          aria-label={label}
          aria-haspopup="menu"
          aria-expanded={open}
          title={values.length === 0 ? undefined : values.join(", ")}
          disabled={disabled}
          onClick={() => { setOpen((next) => !next) }}
        >
          <span className={css.propertyTriggerLabel} data-placeholder={values.length === 0 ? "" : undefined}>{display}</span>
          <DswIcon name="chevron-down-outline" size={14} />
        </Button>
      )}
      items={items}
      selectedIds={values}
      onSelect={(id) => {
        if (id.startsWith(ADD_VALUE_PREFIX)) {
          toggle(id.slice(ADD_VALUE_PREFIX.length))
          setQuery("")
        } else {
          toggle(id)
        }
      }}
      onClose={close}
      search={{
        label: searchLabel,
        value: query,
        onChange: setQuery,
        ...(trimmed === "" ? {} : { emptyMessage }),
      }}
      portal
      align="start"
      side="bottom"
      autoFocus
      minWidthFromAnchor
      listClassName={css.createMenu}
    />
  )
}

/** Parsed local civil date parts of a YYYY-MM-DD string. */
function parseIsoDate(value: string): { readonly year: number; readonly month: number; readonly day: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (match === null) return null
  const year = Number(match[1])
  const month = Number(match[2]) - 1
  const day = Number(match[3])
  if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) return null
  return { year, month, day }
}

/** Format local civil date parts as YYYY-MM-DD. */
function isoOf(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, "0")}-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`
}

/** Short M/D calendar label for a YYYY-MM-DD value. */
function shortIsoLabel(value: string): string {
  const parts = parseIsoDate(value)
  return parts === null ? value : `${String(parts.month + 1)}/${String(parts.day)}`
}

/** One date pill that opens a small calendar panel. */
function CreateDateField(props: {
  readonly label: string
  readonly placeholder: string
  readonly clearLabel: string
  readonly prevLabel: string
  readonly nextLabel: string
  readonly value: string
  readonly t: Translate
  readonly onChange: (next: string) => void
  readonly disabled?: boolean
}): ReactNode {
  const { label, placeholder, clearLabel, prevLabel, nextLabel, value, t, onChange, disabled = false } = props
  const [open, setOpen] = useState(false)
  const [view, setView] = useState(() => {
    const today = new Date()
    const parsed = parseIsoDate(value)
    return { year: parsed?.year ?? today.getFullYear(), month: parsed?.month ?? today.getMonth() }
  })
  useEffect(() => {
    if (!open) return
    const today = new Date()
    const parsed = parseIsoDate(value)
    setView({ year: parsed?.year ?? today.getFullYear(), month: parsed?.month ?? today.getMonth() })
  }, [open])
  const locale = t("editorLocale") === "en" ? "en-US" : "zh-CN"
  const monthLabel = new Intl.DateTimeFormat(locale, { year: "numeric", month: "long" }).format(new Date(view.year, view.month, 1))
  const weekdayFormat = new Intl.DateTimeFormat(locale, { weekday: "narrow" })
  const weekdays = Array.from({ length: 7 }, (_, index) => weekdayFormat.format(new Date(2024, 0, 1 + index)))
  const offset = (new Date(view.year, view.month, 1).getDay() + 6) % 7
  const dayCount = new Date(view.year, view.month + 1, 0).getDate()
  const today = new Date()
  const todayIso = isoOf(today.getFullYear(), today.getMonth(), today.getDate())
  const shiftMonth = (delta: number): void => {
    setView((current) => {
      const next = new Date(current.year, current.month + delta, 1)
      return { year: next.getFullYear(), month: next.getMonth() }
    })
  }
  const cells: (number | null)[] = [
    ...Array.from({ length: offset }, () => null),
    ...Array.from({ length: dayCount }, (_, index) => index + 1),
  ]
  return (
    <Popover
      open={open}
      onOpenChange={(next) => { if (!disabled) setOpen(next) }}
      label={t("sortFieldDue")}
      width={252}
      align="start"
      zIndex={1300}
      trigger={(toggle) => (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className={css.propertyTrigger}
          aria-label={label}
          aria-haspopup="dialog"
          aria-expanded={open}
          title={value === "" ? undefined : value}
          disabled={disabled}
          onClick={toggle}
        >
          <span className={css.propertyTriggerLabel} data-placeholder={value === "" ? "" : undefined}>
            {value === "" ? placeholder : shortIsoLabel(value)}
          </span>
          <DswIcon name="chevron-down-outline" size={14} />
        </Button>
      )}
    >
      <div className={css.calendar}>
        <div className={css.calendarHead}>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className={css.calendarNav}
            aria-label={prevLabel}
            icon={<DswIcon name="chevron-left-outline" size={14} />}
            onClick={() => { shiftMonth(-1) }}
          />
          <span className={css.calendarTitle}>{monthLabel}</span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className={css.calendarNav}
            aria-label={nextLabel}
            icon={<DswIcon name="chevron-right-outline" size={14} />}
            onClick={() => { shiftMonth(1) }}
          />
        </div>
        <div className={css.calendarWeekdays}>
          {weekdays.map((weekday, index) => <span key={index}>{weekday}</span>)}
        </div>
        <div className={css.calendarGrid}>
          {cells.map((day, index) => {
            if (day === null) return <span key={`empty:${String(index)}`} aria-hidden="true" />
            const iso = isoOf(view.year, view.month, day)
            return (
              <button
                key={iso}
                type="button"
                className={css.calendarDay}
                data-date={iso}
                data-selected={iso === value ? "true" : undefined}
                data-today={iso === todayIso ? "true" : undefined}
                aria-label={iso}
                aria-pressed={iso === value}
                onClick={() => {
                  onChange(iso)
                  setOpen(false)
                }}
              >
                {day}
              </button>
            )
          })}
        </div>
        {value === ""
          ? null
          : (
            <div className={css.calendarFooter}>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => {
                  onChange("")
                  setOpen(false)
                }}
              >
                {clearLabel}
              </Button>
            </div>
          )}
      </div>
    </Popover>
  )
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
              <CreateSelect
                label={t("field_type")}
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
              <CreateSelect
                label={t("field_priority")}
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
                  <CreateSelect
                    label={t("field_project")}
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
              <CreateTagSelect
                label={t("field_areas")}
                placeholder={t("field_areas")}
                searchLabel={t("searchOrAdd", { field: t("field_areas") })}
                emptyMessage={t("noOptionsMatch")}
                addLabel={(value) => t("createAddOption", { value })}
                values={areas}
                options={areaOptions}
                disabled={busy}
                renderIcon={() => <span className={css.menuDot} aria-hidden="true" />}
                onChange={setAreas}
              />
            </span>
            <span className={css.propertyPill}>
              <span className={css.propertyIcon} aria-hidden="true">
                <Tag size={14} strokeWidth={1.5} />
              </span>
              <CreateTagSelect
                label={t("field_labels")}
                placeholder={t("field_labels")}
                searchLabel={t("searchOrAdd", { field: t("field_labels") })}
                emptyMessage={t("noOptionsMatch")}
                addLabel={(value) => t("createAddOption", { value })}
                values={labels}
                options={labelOptions}
                disabled={busy}
                renderIcon={(value) => <span className={css.menuDot} data-tone={String(labelTone(value))} aria-hidden="true" />}
                onChange={setLabels}
              />
            </span>
            <span className={css.propertyPill}>
              <span className={css.propertyIcon} aria-hidden="true">
                <Calendar size={14} strokeWidth={1.5} />
              </span>
              <CreateDateField
                label={t("field_due")}
                placeholder={t("sortFieldDue")}
                clearLabel={t("dateClear")}
                prevLabel={t("calendarPrev")}
                nextLabel={t("calendarNext")}
                value={dueDate}
                t={t}
                disabled={busy}
                onChange={setDueDate}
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
