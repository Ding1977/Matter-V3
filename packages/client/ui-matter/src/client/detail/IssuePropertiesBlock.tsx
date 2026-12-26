/**
 * Issue properties detail block. Renders every canonical property value as a
 * capsule; when the source exposes write methods, single-choice capsules open
 * the shared SelectMenu picker, date capsules open the shared DatePicker
 * calendar, and text/list capsules open local Popover editors, saving with the
 * issue's current revision.
 *
 * @module @matter/ui-matter/client/detail/IssuePropertiesBlock
 */

import { useEffect, useState, type ReactNode } from "react"
import { Check } from "lucide-react"
import { ISSUE_PRIORITIES, ISSUE_STATUSES, ISSUE_TYPES } from "@matter/vocab"
import type {
  CreateIssuePropertyRequest,
  IssueCustomValue,
  IssueDetailDto,
  IssueDto,
  IssuePropertyDto,
  MatterIssueSource,
  ProjectMilestoneDto,
} from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import { priorityLabelKey, statusLabelKey, typeLabelKey } from "../domain/index.ts"
import { DetailFields, type TemplateField } from "../templates/detail-template.tsx"
import { Popover } from "../views/Popover.tsx"
import {
  Capsule,
  CapsuleList,
  PersonCapsule,
  PriorityCapsuleIcon,
  StatusCapsuleIcon,
} from "../components/Capsule.tsx"
import { DatePicker } from "../components/DatePicker.tsx"
import { LabelsPicker } from "../components/LabelsPicker.tsx"
import { SelectMenu, type SelectMenuOption } from "../components/SelectMenu.tsx"
import { useLabelCatalog } from "../components/useLabelCatalog.ts"
import { catalogAreaHex, catalogLabelHex } from "../label-catalog.ts"
import { areaColor, labelColorHex, SYSTEM_AREA_TAGS, typeColor } from "../domain/labels.ts"
import { visiblePropertyKeys } from "./layout.ts"
import { PropertyRowMenu } from "./property-menu.tsx"
import {
  useDetailPropertyLayout,
} from "./property-layout.tsx"
import { useDetailPropertiesDisplayMode } from "./property-display.tsx"
import type { PropertyFieldKind, PropertyInfo, PropertyOption } from "./property-info.tsx"
import css from "./property-editor.module.css"

/** Props for the issue properties block. */
export interface IssuePropertiesBlockProps {
  readonly source: MatterIssueSource
  readonly detail: IssueDetailDto
  readonly t: Translate
  readonly onIssueUpdated: (issue: IssueDetailDto["issue"]) => void
  readonly onDetailUpdated: (detail: IssueDetailDto) => void
}

/** Human-readable failure message. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Split comma/Chinese-comma/newline separated list input. */
export function splitList(value: string): string[] {
  return value.split(/[,，\n]/).map((part) => part.trim()).filter((part) => part !== "")
}

/** Error line inside an open property menu; retrying reloads the record. */
function EditorError(props: {
  readonly message: string
  readonly t: Translate
  readonly busy: boolean
  readonly onReload: () => void
}): ReactNode {
  const { message, t, busy, onReload } = props
  return (
    <div className={css.error} role="alert">
      <span>{t("editorSaveFailed")}: {message}</span>
      <button type="button" className={css.reloadBtn} disabled={busy} onClick={onReload}>
        {t("editorReload")}
      </button>
    </div>
  )
}

/**
 * Save/reload state shared by the value pickers. A successful write or reload
 * closes the menu; a failure keeps it open with the error line.
 */
function usePropertyEditor(onReload: () => Promise<void>, onDone: () => void) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const run = (action: () => Promise<void>, options?: { readonly keepOpen?: boolean }): void => {
    if (busy) return
    setBusy(true)
    setError(null)
    action().then(() => {
      setBusy(false)
      if (options?.keepOpen !== true) onDone()
    }).catch((caught: unknown) => {
      setBusy(false)
      setError(messageOf(caught))
    })
  }
  const reload = (): void => {
    if (busy) return
    setBusy(true)
    setError(null)
    onReload().then(() => {
      setBusy(false)
      onDone()
    }).catch((caught: unknown) => {
      setBusy(false)
      setError(messageOf(caught))
    })
  }
  const clearError = (): void => { setError(null) }
  return { busy, error, run, reload, clearError }
}

/** Single-choice value picker for status, priority, type and select options, sharing the list SelectMenu. */
export function ChoiceField(props: {
  readonly label: string
  readonly trigger: ReactNode
  readonly current: string
  readonly options: readonly SelectMenuOption[]
  readonly t: Translate
  readonly onReload: () => Promise<void>
  readonly onSave: (value: string) => Promise<void>
}): ReactNode {
  const { label, trigger, current, options, t, onReload, onSave } = props
  const [open, setOpen] = useState(false)
  const editor = usePropertyEditor(onReload, () => { setOpen(false) })
  return (
    <SelectMenu
      label={label}
      triggerLabel={t("editField", { field: label })}
      trigger={trigger}
      triggerClassName={css.trigger}
      open={open}
      onOpenChange={(next) => {
        if (editor.busy) return
        setOpen(next)
        if (!next) editor.clearError()
      }}
      value={current}
      options={options.map((option) => ({
        ...option,
        disabled: editor.busy || option.disabled === true,
      }))}
      onChange={(value) => { editor.run(() => onSave(value)) }}
      searchLabel={t("searchOptions")}
      emptyMessage={t("noOptionsMatch")}
      listClassName={css.choiceMenu}
    >
      {editor.error === null
        ? null
        : <EditorError message={editor.error} t={t} busy={editor.busy} onReload={editor.reload} />}
    </SelectMenu>
  )
}

/** Date value picker sharing the calendar panel with the create dialog. */
export function DateFieldProps(props: {
  readonly label: string
  readonly trigger: ReactNode
  readonly value: string
  readonly t: Translate
  readonly onReload: () => Promise<void>
  readonly onSave: (value: string, resolution?: string) => Promise<void>
  /** Current plan-date granularity, when the field supports granularity. */
  readonly resolution?: string
  /** Granularity choices shown inside the calendar panel. */
  readonly resolutionOptions?: readonly { readonly value: string; readonly label: string }[]
  /** Save a granularity change while the calendar stays open. */
  readonly onResolutionChange?: (value: string) => Promise<void>
}): ReactNode {
  const {
    label, trigger, value, t, onReload, onSave,
    resolution, resolutionOptions, onResolutionChange,
  } = props
  const [open, setOpen] = useState(false)
  const [draftResolution, setDraftResolution] = useState(resolution ?? "day")
  useEffect(() => {
    if (open) setDraftResolution(resolution ?? "day")
  }, [open, resolution])
  const editor = usePropertyEditor(onReload, () => { setOpen(false) })
  const chooseResolution = (next: string): void => {
    if (editor.busy) return
    setDraftResolution(next)
    if (value === "" || onResolutionChange === undefined) return
    editor.run(() => onResolutionChange(next), { keepOpen: true })
  }
  return (
    <DatePicker
      label={label}
      triggerLabel={t("editField", { field: label })}
      trigger={trigger}
      triggerClassName={css.trigger}
      placeholder={label}
      clearLabel={t("dateClear")}
      prevLabel={t("calendarPrev")}
      nextLabel={t("calendarNext")}
      locale={t("editorLocale") === "en" ? "en-US" : "zh-CN"}
      value={value}
      disabled={editor.busy}
      open={open}
      onOpenChange={(next) => {
        if (editor.busy) return
        setOpen(next)
        if (!next) editor.clearError()
      }}
      onChange={(next) => { editor.run(() => onSave(next, draftResolution)) }}
    >
      {resolutionOptions !== undefined && onResolutionChange !== undefined
        ? (
          <div className={css.resolutionBar} data-date-resolution={draftResolution}>
            <span className={css.resolutionLabel}>{t("projectResolution")}</span>
            <div className={css.resolutionOptions} role="group" aria-label={t("projectResolution")}>
              {resolutionOptions.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  className={css.resolutionOption}
                  data-resolution-option={option.value}
                  aria-pressed={draftResolution === option.value}
                  disabled={editor.busy}
                  onClick={() => { chooseResolution(option.value) }}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>
        )
        : null}
      {editor.error === null
        ? null
        : <EditorError message={editor.error} t={t} busy={editor.busy} onReload={editor.reload} />}
    </DatePicker>
  )
}

/** Text / number value picker; its native input takes focus when the picker opens. */
export function TextFieldProps(props: {
  readonly label: string
  readonly trigger: ReactNode
  readonly initial: string
  readonly kind: "text" | "number"
  readonly placeholder?: string
  readonly t: Translate
  readonly onReload: () => Promise<void>
  readonly onSave: (value: string) => Promise<void>
}): ReactNode {
  const { label, trigger, initial, kind, placeholder, t, onReload, onSave } = props
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState(initial)
  const editor = usePropertyEditor(onReload, () => { setOpen(false) })
  const close = (): void => {
    if (editor.busy) return
    setOpen(false)
    editor.clearError()
  }
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) {
          setOpen(true)
          return
        }
        close()
      }}
      label={label}
      width={236}
      align="start"
      trigger={(toggle) => (
        <button
          type="button"
          className={css.trigger}
          disabled={editor.busy}
          aria-label={t("editField", { field: label })}
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => {
            if (editor.busy) return
            editor.clearError()
            setDraft(initial)
            toggle()
          }}
        >
          {trigger}
        </button>
      )}
    >
      <form
        className={css.form}
        onSubmit={(event) => {
          event.preventDefault()
          editor.run(() => onSave(draft))
        }}
      >
        <input
          className={css.input}
          type={kind}
          value={draft}
          {...(placeholder === undefined ? {} : { placeholder })}
          aria-label={label}
          disabled={editor.busy}
          autoFocus
          onChange={(event) => { setDraft(event.currentTarget.value) }}
        />
        <div className={css.actions}>
          <button type="button" className={css.secondaryBtn} disabled={editor.busy} onClick={close}>
            {t("cancel")}
          </button>
          <button type="submit" className={css.primaryBtn} disabled={editor.busy}>
            {editor.busy ? t("saving") : t("save")}
          </button>
        </div>
      </form>
      {editor.error === null
        ? null
        : <EditorError message={editor.error} t={t} busy={editor.busy} onReload={editor.reload} />}
    </Popover>
  )
}

/**
 * Multi-option custom property picker: toggles ordered options through the
 * shared SelectMenu. `immediate` saves on every toggle (no save step);
 * otherwise the draft is confirmed with the footer actions.
 */
export function MultiChoiceField(props: {
  readonly label: string
  readonly trigger: ReactNode
  readonly options: readonly string[]
  readonly optionColors?: Readonly<Record<string, string>>
  readonly current: readonly string[]
  readonly t: Translate
  readonly onReload: () => Promise<void>
  readonly onSave: (next: readonly string[]) => Promise<void>
  readonly immediate?: boolean
}): ReactNode {
  const { label, trigger, options, optionColors, current, t, onReload, onSave, immediate = false } = props
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState<readonly string[]>(current)
  const editor = usePropertyEditor(onReload, immediate ? () => undefined : () => { setOpen(false) })
  useEffect(() => {
    if (open) setDraft(current)
  }, [current, open])
  const change = (next: readonly string[]): void => {
    setDraft(next)
    if (immediate) editor.run(() => onSave(next))
  }
  return (
    <SelectMenu
      label={label}
      triggerLabel={t("editField", { field: label })}
      trigger={trigger}
      triggerClassName={css.trigger}
      open={open}
      onOpenChange={(next) => {
        if (editor.busy) return
        setOpen(next)
        if (next) setDraft(current)
        else editor.clearError()
      }}
      selectedValues={draft}
      options={options.map((option) => ({
        value: option,
        label: option,
        disabled: immediate && editor.busy,
        ...(optionColors?.[option] === undefined
          ? {}
          : { icon: <span className={css.optionDot} style={{ background: optionColors[option] }} aria-hidden="true" /> }),
      }))}
      onSelectedChange={change}
      searchLabel={t("searchOptions")}
      emptyMessage={t("noOptionsMatch")}
      listClassName={css.choiceMenu}
    >
      {immediate
        ? null
        : (
          <div className={css.multiActions}>
            <button
              type="button"
              className={css.secondaryBtn}
              disabled={editor.busy}
              onClick={() => {
                if (editor.busy) return
                setOpen(false)
                editor.clearError()
              }}
            >
              {t("cancel")}
            </button>
            <button
              type="button"
              className={css.primaryBtn}
              disabled={editor.busy}
              onClick={() => { editor.run(() => onSave(draft)) }}
            >
              {editor.busy ? t("saving") : t("save")}
            </button>
          </div>
        )}
      {editor.error === null
        ? null
        : <EditorError message={editor.error} t={t} busy={editor.busy} onReload={editor.reload} />}
    </SelectMenu>
  )
}

/** Multi-select label picker for the fixed labels property; each toggle saves immediately. */
export function LabelsField(props: {
  readonly label: string
  readonly trigger: ReactNode
  readonly current: readonly string[]
  readonly source: MatterIssueSource
  readonly customLabels: readonly import("../contract/index.ts").LabelDto[]
  readonly onCustomLabelsChange: (labels: readonly import("../contract/index.ts").LabelDto[]) => void
  readonly t: Translate
  readonly onReload: () => Promise<void>
  readonly onSave: (next: readonly string[]) => Promise<void>
}): ReactNode {
  const { label, trigger, current, source, customLabels, onCustomLabelsChange, t, onReload, onSave } = props
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState<readonly string[]>(current)
  const editor = usePropertyEditor(onReload, () => undefined)
  useEffect(() => {
    if (open) setDraft(current)
  }, [current, open])
  return (
    <LabelsPicker
      source={source}
      value={draft}
      onChange={(next) => {
        setDraft(next)
        editor.run(() => onSave(next))
      }}
      customLabels={customLabels}
      onCustomLabelsChange={onCustomLabelsChange}
      t={t}
      open={open}
      onOpenChange={(next) => {
        if (editor.busy) return
        setOpen(next)
        if (next) setDraft(current)
        else editor.clearError()
      }}
      optionsDisabled={editor.busy}
      trigger={trigger}
      triggerClassName={css.trigger}
      triggerLabel={t("editField", { field: label })}
      placeholder={label}
      searchLabel={t("searchOptions")}
    >
      {editor.error === null
        ? null
        : <EditorError message={editor.error} t={t} busy={editor.busy} onReload={editor.reload} />}
    </LabelsPicker>
  )
}

/** One tag/list capsule row trigger. */
export function TagCapsules(props: {
  readonly tags: readonly string[]
  readonly t: Translate
  readonly kind?: "label" | "area"
  /** Empty-value label; defaults to the shared no-value text. */
  readonly emptyLabel?: string
  /** Optional trailing capsule shown when the row can be edited. */
  readonly addLabel?: string
}): ReactNode {
  const { tags, t, kind = "label", emptyLabel, addLabel } = props
  if (tags.length === 0) {
    const empty = <Capsule label={emptyLabel ?? t("noValue")} empty dot={false} />
    if (addLabel === undefined) return empty
    return (
      <CapsuleList>
        {empty}
        <Capsule label={addLabel} dot={false} />
      </CapsuleList>
    )
  }
  return (
    <CapsuleList>
      {tags.map((tag) => (
        <Capsule
          key={tag}
          label={tag}
          dotColor={kind === "area" ? catalogAreaHex(tag) : catalogLabelHex(tag)}
        />
      ))}
      {addLabel === undefined ? null : <Capsule label={addLabel} dot={false} />}
    </CapsuleList>
  )
}

/**
 * Render the canonical issue properties as capsules with optional editors.
 * @param props - source, detail, dictionary and update callbacks.
 * @returns property rows.
 */
export function IssuePropertiesBlock(props: IssuePropertiesBlockProps): ReactNode {
  const { source, detail, t, onIssueUpdated, onDetailUpdated } = props
  const labelCatalog = useLabelCatalog(source)
  const { issue, assignees } = detail
  const propertyLayout = useDetailPropertyLayout()
  const propertiesDisplay = useDetailPropertiesDisplayMode()
  const [milestones, setMilestones] = useState<readonly ProjectMilestoneDto[]>([])
  const [customProperties, setCustomProperties] = useState<readonly IssuePropertyDto[]>([])
  const [relationIssues, setRelationIssues] = useState<readonly IssueDto[]>([])
  const [propertiesError, setPropertiesError] = useState<string | null>(null)
  const [propertiesReloadKey, setPropertiesReloadKey] = useState(0)
  const projectId = issue.projectId
  const milestoneId = issue.milestoneId

  useEffect(() => {
    let alive = true
    const listMilestones = source.listMilestones
    if (listMilestones === undefined || projectId === undefined) {
      setMilestones([])
      return
    }
    listMilestones.call(source, projectId).then((entries) => {
      if (alive) setMilestones(entries)
    }).catch(() => {
      if (alive) setMilestones([])
    })
    return () => { alive = false }
  }, [source, projectId, milestoneId])

  useEffect(() => {
    let alive = true
    const listProperties = source.listIssueProperties
    if (listProperties === undefined) {
      setCustomProperties([])
      setPropertiesError(null)
      return
    }
    listProperties.call(source).then((entries) => {
      if (!alive) return
      setCustomProperties(entries)
      setPropertiesError(null)
    }).catch((error: unknown) => {
      if (!alive) return
      setCustomProperties([])
      setPropertiesError(messageOf(error))
    })
    return () => { alive = false }
  }, [source, propertiesReloadKey])

  useEffect(() => {
    let alive = true
    if (!customProperties.some((property) => property.type === "relation")) {
      setRelationIssues([])
      return
    }
    source.list().then((entries) => {
      if (alive) setRelationIssues(entries)
    }).catch(() => {
      if (alive) setRelationIssues([])
    })
    return () => { alive = false }
  }, [source, customProperties])

  const reload = async (): Promise<void> => {
    onDetailUpdated(await source.get(issue.id))
  }

  const reloadProperties = async (): Promise<void> => {
    const listProperties = source.listIssueProperties
    if (listProperties === undefined) return
    const entries = await listProperties.call(source)
    setCustomProperties(entries)
    setPropertiesError(null)
  }
  const createProperty = source.createIssueProperty
  const createCustomProperty = createProperty === undefined
    ? undefined
    : async (request: CreateIssuePropertyRequest): Promise<void> => {
      await createProperty.call(source, request)
      await reloadProperties()
      await reload()
    }
  const updateProperty = source.updateIssueProperty
  const updateCustomProperty = updateProperty === undefined
    ? undefined
    : async (request: Parameters<NonNullable<MatterIssueSource["updateIssueProperty"]>>[0]): Promise<void> => {
      await updateProperty.call(source, request)
      await reloadProperties()
      await reload()
    }
  const deleteProperty = source.deleteIssueProperty
  const deleteCustomProperty = deleteProperty === undefined
    ? undefined
    : async (propertyId: string): Promise<void> => {
      await deleteProperty.call(source, { propertyId })
      await reloadProperties()
      await reload()
    }
  const patchEditable = source.updateIssue !== undefined
  const savePatch = async (patch: Parameters<NonNullable<MatterIssueSource["updateIssue"]>>[0]["patch"]): Promise<void> => {
    const update = source.updateIssue
    if (update === undefined) throw new Error("issue update is unavailable")
    const updated = await update.call(source, { issueId: issue.id, baseRev: issue.rev, patch })
    onIssueUpdated(updated)
  }

  const statusEditable = source.setStatus !== undefined
  const assigneesEditable = source.setAssignees !== undefined

  const statusValue = (
    <Capsule
      label={t(statusLabelKey(issue.status))}
      icon={<StatusCapsuleIcon status={issue.status} />}
    />
  )
  const priorityLabel = issue.priority === undefined ? t("noValue") : t(priorityLabelKey(issue.priority))
  const priorityValue = issue.priority === undefined
    ? <Capsule label={priorityLabel} empty />
    : <Capsule label={priorityLabel} icon={<PriorityCapsuleIcon priority={issue.priority} />} />
  const typeValue = (
    <Capsule
      label={t(typeLabelKey(issue.issueType))}
      dotColor={labelColorHex(typeColor(issue.issueType))}
    />
  )
  const assigneesValue = assignees.length === 0
    ? <Capsule label={t("unassigned")} empty />
    : <CapsuleList>{assignees.map((name) => <PersonCapsule key={name} label={name} />)}</CapsuleList>
  const dateValue = (value: string | undefined): ReactNode => value === undefined
    ? <Capsule label={t("noValue")} empty dot={false} />
    : <Capsule label={value} dot={false} />
  const textValue = (value: string | undefined): ReactNode => value === undefined
    ? <Capsule label={t("noValue")} empty />
    : <Capsule label={value} />
  const labelsValue = <TagCapsules tags={issue.labels} t={t} kind="label" />
  const areasValue = <TagCapsules tags={issue.areas} t={t} kind="area" />
  const githubLinks = (issue.externalLinks ?? []).filter((link) => link.provider === "github" && link.kind === "issue")
  const githubValue = githubLinks.length === 0
    ? <Capsule label={t("noValue")} empty dot={false} />
    : (
      <CapsuleList>
        {githubLinks.map((link) => {
          const label = `#${link.externalId}`
          const title = t("openGithubIssue", { number: link.externalId })
          return link.url === undefined
            ? <Capsule key={link.externalId} label={label} dot={false} />
            : (
              <a
                key={link.externalId}
                className={css.externalLink}
                href={link.url}
                target="_blank"
                rel="noreferrer noopener"
                aria-label={title}
                title={title}
                data-external-issue="github"
              >
                <Capsule label={label} dot={false} />
              </a>
            )
        })}
      </CapsuleList>
    )

  const baseFields: TemplateField[] = [
    {
      key: "status", label: t("field_status"),
      value: statusEditable
        ? (
          <ChoiceField
            label={t("field_status")}
            trigger={statusValue}
            current={issue.status}
            t={t}
            onReload={reload}
            options={ISSUE_STATUSES.map((status) => ({
              value: status,
              label: t(statusLabelKey(status)),
              icon: <StatusCapsuleIcon status={status} />,
            }))}
            onSave={async (value) => {
              const setStatus = source.setStatus
              if (setStatus === undefined) throw new Error("status update is unavailable")
              const updated = await setStatus.call(source, { issueId: issue.id, baseRev: issue.rev, status: value })
              onIssueUpdated(updated)
            }}
          />
        )
        : statusValue,
    },
    {
      key: "priority", label: t("field_priority"),
      value: patchEditable
        ? (
          <ChoiceField
            label={t("field_priority")}
            trigger={priorityValue}
            current={issue.priority ?? "none"}
            t={t}
            onReload={reload}
            options={ISSUE_PRIORITIES.map((priority) => ({
              value: priority,
              label: t(priorityLabelKey(priority)),
              icon: <PriorityCapsuleIcon priority={priority} />,
            }))}
            onSave={(value) => savePatch({ priority: value === "none" ? null : value })}
          />
        )
        : priorityValue,
    },
    {
      key: "type", label: t("field_type"),
      value: patchEditable
        ? (
          <ChoiceField
            label={t("field_type")}
            trigger={typeValue}
            current={issue.issueType}
            t={t}
            onReload={reload}
            options={ISSUE_TYPES.map((type) => ({
              value: type,
              label: t(typeLabelKey(type)),
              icon: <span className={css.optionDot} style={{ background: labelColorHex(typeColor(type)) }} aria-hidden="true" />,
            }))}
            onSave={(value) => savePatch({ issueType: value })}
          />
        )
        : typeValue,
    },
    {
      key: "assignees", label: t("field_assignees"),
      value: assigneesEditable
        ? (
          <TextFieldProps
            label={t("field_assignees")}
            trigger={assigneesValue}
            initial={assignees.join(", ")}
            kind="text"
            placeholder={t("createLabelsPlaceholder")}
            t={t}
            onReload={reload}
            onSave={async (value) => {
              const setAssignees = source.setAssignees
              if (setAssignees === undefined) throw new Error("assignee update is unavailable")
              await setAssignees.call(source, { issueId: issue.id, memberIds: splitList(value) })
              onDetailUpdated(await source.get(issue.id))
            }}
          />
        )
        : assigneesValue,
    },
    {
      key: "start", label: t("field_start"),
      value: patchEditable
        ? (
          <DateFieldProps
            label={t("field_start")} trigger={dateValue(issue.startDate)} value={issue.startDate ?? ""}
            t={t} onReload={reload} onSave={(value) => savePatch({ startDate: value === "" ? null : value })}
          />
        )
        : dateValue(issue.startDate),
    },
    {
      key: "due", label: t("field_due"),
      value: patchEditable
        ? (
          <DateFieldProps
            label={t("field_due")} trigger={dateValue(issue.dueDate)} value={issue.dueDate ?? ""}
            t={t} onReload={reload} onSave={(value) => savePatch({ dueDate: value === "" ? null : value })}
          />
        )
        : dateValue(issue.dueDate),
    },
    {
      key: "github", label: t("field_github"),
      value: githubValue,
    },
    {
      key: "project", label: t("field_project"),
      value: patchEditable
        ? (
          <TextFieldProps
            label={t("field_project")} trigger={textValue(issue.projectId)} initial={issue.projectId ?? ""} kind="text"
            t={t} onReload={reload}
            onSave={(value) => savePatch({ projectId: value.trim() === "" ? null : value.trim() })}
          />
        )
        : textValue(issue.projectId),
    },
    {
      key: "milestone", label: t("field_milestone"),
      value: (() => {
        const current = milestones.find(entry => entry.id === issue.milestoneId)
        const shown = current?.title ?? issue.milestone
        if (patchEditable && issue.projectId !== undefined && source.listMilestones !== undefined) {
          return (
            <ChoiceField
              label={t("field_milestone")}
              trigger={textValue(current?.title)}
              current={current?.id ?? ""}
              t={t}
              onReload={reload}
              options={[
                { value: "", label: t("field_noMilestone") },
                ...milestones.map(entry => ({ value: entry.id, label: entry.title })),
              ]}
              onSave={(value) => savePatch({ milestoneId: value === "" ? null : value })}
            />
          )
        }
        return issue.milestoneId !== undefined && current === undefined ? textValue(undefined) : textValue(shown)
      })(),
    },
    {
      key: "labels", label: t("field_labels"),
      value: patchEditable
        ? (
          <LabelsField
            label={t("field_labels")}
            trigger={labelsValue}
            current={issue.labels}
            source={source}
            customLabels={labelCatalog.labels}
            onCustomLabelsChange={labelCatalog.setLabels}
            t={t}
            onReload={reload}
            onSave={(value) => savePatch({ labels: value })}
          />
        )
        : labelsValue,
    },
    {
      key: "areas", label: t("field_areas"),
      value: patchEditable
        ? (
          <MultiChoiceField
            label={t("field_areas")}
            trigger={areasValue}
            options={Array.from(new Set([...SYSTEM_AREA_TAGS.map(tag => tag.name), ...issue.areas]))}
            optionColors={{
              ...Object.fromEntries(SYSTEM_AREA_TAGS.map(tag => [tag.name, labelColorHex(tag.color)])),
              ...Object.fromEntries(issue.areas.map(area => [area, labelColorHex(areaColor(area))])),
            }}
            current={issue.areas}
            immediate
            t={t}
            onReload={reload}
            onSave={(value) => savePatch({ areas: value })}
          />
        )
        : areasValue,
    },
  ]

  const customFields: TemplateField[] = customProperties.map((property) => {
    const value = issue.customFields?.[property.id]
    const display: ReactNode = (() => {
      if (value === undefined) {
        const dotless = property.type === "date" || property.type === "checkbox" || property.type === "url" || property.type === "relation"
        return <Capsule label={t("noValue")} empty {...(dotless ? { dot: false } : {})} />
      }
      if (property.type === "multi") {
        const values = Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : []
        return values.length === 0
          ? <Capsule label={t("noValue")} empty />
          : <CapsuleList>{values.map((entry) => <Capsule key={entry} label={entry} />)}</CapsuleList>
      }
      if (property.type === "date") return <Capsule label={String(value)} dot={false} />
      if (property.type === "checkbox") {
        if (typeof value !== "boolean") return <Capsule label={t("noValue")} empty dot={false} />
        return value === true
          ? <Capsule label={t("propertyYes")} icon={<Check size={12} strokeWidth={1.8} />} />
          : <Capsule label={t("propertyNo")} dot={false} />
      }
      if (property.type === "person") {
        return typeof value === "string" && value.trim() !== ""
          ? <PersonCapsule label={value} />
          : <Capsule label={t("noValue")} empty />
      }
      if (property.type === "url") {
        if (typeof value !== "string" || value.trim() === "") return <Capsule label={t("noValue")} empty dot={false} />
        if (!/^https?:\/\//iu.test(value)) return <Capsule label={value} dot={false} />
        return (
          <a
            className={css.externalLink}
            href={value}
            target="_blank"
            rel="noreferrer noopener"
            title={value}
          >
            <Capsule label={value} dot={false} />
          </a>
        )
      }
      if (property.type === "relation") {
        if (typeof value !== "string" || value === "") return <Capsule label={t("noValue")} empty dot={false} />
        const target = relationIssues.find((entry) => entry.id === value)
        return <Capsule label={target?.title ?? value} title={target === undefined ? value : `${target.id} · ${target.title}`} dot={false} />
      }
      return <Capsule label={String(value)} />
    })()
    const editorValue: ReactNode = (() => {
      if (!patchEditable) return display
      const saveValue = (next: IssueCustomValue | null): Promise<void> =>
        savePatch({ customFields: { [property.id]: next } })
      switch (property.type) {
        case "text":
          return (
            <TextFieldProps
              label={property.name}
              trigger={display}
              initial={typeof value === "string" ? value : ""}
              kind="text"
              t={t}
              onReload={reload}
              onSave={(next) => saveValue(next === "" ? null : next)}
            />
          )
        case "number":
          return (
            <TextFieldProps
              label={property.name}
              trigger={display}
              initial={typeof value === "number" ? String(value) : ""}
              kind="number"
              t={t}
              onReload={reload}
              onSave={(next) => {
                const trimmed = next.trim()
                if (trimmed === "") return saveValue(null)
                const parsed = Number(trimmed)
                if (!Number.isFinite(parsed)) return Promise.reject(new Error(t("propertyNumberInvalid")))
                return saveValue(parsed)
              }}
            />
          )
        case "date":
          return (
            <DateFieldProps
              label={property.name}
              trigger={display}
              value={typeof value === "string" ? value : ""}
              t={t}
              onReload={reload}
              onSave={(next) => saveValue(next === "" ? null : next)}
            />
          )
        case "select":
          return (
            <ChoiceField
              label={property.name}
              trigger={display}
              current={typeof value === "string" ? value : ""}
              options={[
                { value: "", label: t("noValue") },
                ...property.options.map((option) => ({ value: option, label: option })),
              ]}
              t={t}
              onReload={reload}
              onSave={(next) => saveValue(next === "" ? null : next)}
            />
          )
        case "multi": {
          const current = Array.isArray(value)
            ? value.filter((entry): entry is string => typeof entry === "string")
            : []
          return (
            <MultiChoiceField
              label={property.name}
              trigger={display}
              options={property.options}
              current={current}
              t={t}
              onReload={reload}
              onSave={(next) => saveValue(next.length === 0 ? null : next)}
            />
          )
        }
        case "checkbox":
          return (
            <ChoiceField
              label={property.name}
              trigger={display}
              current={value === true ? "true" : value === false ? "false" : ""}
              options={[
                { value: "", label: t("noValue") },
                { value: "true", label: t("propertyYes") },
                { value: "false", label: t("propertyNo") },
              ]}
              t={t}
              onReload={reload}
              onSave={(next) => saveValue(next === "" ? null : next === "true")}
            />
          )
        case "url":
          return (
            <TextFieldProps
              label={property.name}
              trigger={display}
              initial={typeof value === "string" ? value : ""}
              kind="text"
              placeholder={t("propertyUrlPlaceholder")}
              t={t}
              onReload={reload}
              onSave={(next) => {
                const trimmed = next.trim()
                return saveValue(trimmed === "" ? null : trimmed)
              }}
            />
          )
        case "person":
          return (
            <TextFieldProps
              label={property.name}
              trigger={display}
              initial={typeof value === "string" ? value : ""}
              kind="text"
              placeholder={t("propertyPersonPlaceholder")}
              t={t}
              onReload={reload}
              onSave={(next) => {
                const trimmed = next.trim()
                return saveValue(trimmed === "" ? null : trimmed)
              }}
            />
          )
        case "relation": {
          const current = typeof value === "string" ? value : ""
          const options: SelectMenuOption[] = [
            { value: "", label: t("noValue") },
            ...relationIssues
              .filter((entry) => entry.id !== issue.id)
              .map((entry) => ({ value: entry.id, label: `${entry.id} · ${entry.title}` })),
          ]
          if (current !== "" && !options.some((option) => option.value === current)) {
            options.push({ value: current, label: current })
          }
          return (
            <ChoiceField
              label={property.name}
              trigger={display}
              current={current}
              options={options}
              t={t}
              onReload={reload}
              onSave={(next) => saveValue(next === "" ? null : next)}
            />
          )
        }
      }
    })()
    return {
      key: property.id,
      label: property.name,
      value: editorValue,
      rowMenu: true,
    }
  })
  const fields: TemplateField[] = [...baseFields, ...customFields]
  const defaultKeys = fields.map((field) => field.key)
  const kindByKey: Record<string, PropertyFieldKind> = {
    status: "status",
    priority: "select",
    type: "select",
    assignees: "person",
    start: "date",
    due: "date",
    github: "url",
    project: "relation",
    milestone: "relation",
    labels: "multi",
    areas: "multi",
  }
  const optionsByKey: Record<string, readonly PropertyOption[] | undefined> = {
    status: ISSUE_STATUSES.map((status) => ({
      id: status,
      label: t(statusLabelKey(status)),
      icon: <StatusCapsuleIcon status={status} />,
    })),
    priority: ISSUE_PRIORITIES.map((priority) => ({
      id: priority,
      label: t(priorityLabelKey(priority)),
      icon: <PriorityCapsuleIcon priority={priority} />,
    })),
    type: ISSUE_TYPES.map((type) => ({ id: type, label: t(typeLabelKey(type)) })),
    milestone: milestones.length === 0
      ? undefined
      : milestones.map((milestone) => ({ id: milestone.id, label: milestone.title })),
  }
  const customKeys = new Set<string>()
  for (const property of customProperties) {
    kindByKey[property.id] = property.type
    customKeys.add(property.id)
    if (property.type === "select" || property.type === "multi") {
      optionsByKey[property.id] = property.options.map((option) => ({ id: option, label: option }))
    }
  }
  const infos: readonly PropertyInfo[] = fields.map((field) => {
    const name = typeof field.label === "string" ? field.label : field.key
    const options = optionsByKey[field.key]
    const custom = customKeys.has(field.key)
    return {
      key: field.key,
      name,
      kind: kindByKey[field.key] ?? "text",
      ...(options === undefined ? {} : { options }),
      ...(custom ? { custom: true } : {}),
    }
  })
  const infoByKey = new Map(infos.map((info) => [info.key, info]))
  const fieldByKey = new Map(fields.map((field) => [field.key, field]))
  const visibleFields: TemplateField[] = []
  for (const key of visiblePropertyKeys(defaultKeys, propertyLayout?.properties)) {
    const field = fieldByKey.get(key)
    const info = infoByKey.get(key)
    if (field === undefined || info === undefined) continue
    visibleFields.push({
      ...field,
      label: (
        <PropertyRowMenu
          info={info}
          infos={infos}
          t={t}
          {...(createCustomProperty === undefined ? {} : { onCreateProperty: createCustomProperty })}
          {...(updateCustomProperty === undefined ? {} : { onUpdateProperty: updateCustomProperty })}
          {...(customKeys.has(key) && deleteCustomProperty !== undefined
            ? { onDeleteProperty: () => deleteCustomProperty(key) }
            : {})}
        />
      ),
      rowMenu: true,
    })
  }
  const propertyErrorLine = propertiesError === null
    ? null
    : (
      <div className={css.error} role="alert">
        <span>{t("editorLoadFailed")}: {propertiesError}</span>
        <button
          type="button"
          className={css.reloadBtn}
          onClick={() => { setPropertiesReloadKey((value) => value + 1) }}
        >
          {t("editorReload")}
        </button>
      </div>
    )
  if (fields.length > 0 && visibleFields.length === 0) {
    return (
      <>
        <div className={css.allHidden} data-property-all-hidden="">
          <span>{t("propertyAllHidden")}</span>
          <button type="button" className={css.resetLayoutBtn} onClick={() => { propertyLayout?.reset() }}>
            {t("propertyResetLayout")}
          </button>
        </div>
        {propertyErrorLine}
      </>
    )
  }
  return (
    <>
      <DetailFields fields={visibleFields} display={propertiesDisplay} />
      {propertyErrorLine}
    </>
  )
}
