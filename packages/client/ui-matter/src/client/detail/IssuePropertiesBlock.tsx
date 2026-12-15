/**
 * Issue properties detail block. Renders every canonical property value as a
 * capsule; when the source exposes write methods the capsules open compact
 * editors and save with the issue's current revision.
 *
 * @module @matter/ui-matter/client/detail/IssuePropertiesBlock
 */

import { useEffect, useState, type ReactNode } from "react"
import { ISSUE_PRIORITIES, ISSUE_STATUSES, ISSUE_TYPES } from "@matter/vocab"
import type { IssueDetailDto, MatterIssueSource } from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import { priorityLabelKey, statusLabelKey, typeLabelKey } from "../domain/index.ts"
import { DetailFields, type TemplateField } from "../templates/detail-template.tsx"
import { Popover } from "../views/Popover.tsx"
import {
  PersonCapsule,
  PriorityCapsuleIcon,
  PropertyCapsule,
  PropertyChipList,
  StatusCapsuleIcon,
  priorityCapsuleTone,
  statusCapsuleTone,
  type CapsuleTone,
} from "./PropertyCapsule.tsx"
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
function splitList(value: string): string[] {
  return value.split(/[,，\n]/).map((part) => part.trim()).filter((part) => part !== "")
}

interface PopoverApi {
  readonly busy: boolean
  readonly open: boolean
  readonly run: (action: () => Promise<void>) => void
  readonly close: () => void
}

/** Popover shell shared by all property editors. */
function PropertyPopover(props: {
  readonly label: string
  readonly trigger: ReactNode
  readonly width: number
  readonly t: Translate
  readonly onReload: () => Promise<void>
  readonly children: (api: PopoverApi) => ReactNode
}): ReactNode {
  const { label, trigger, width, t, onReload, children } = props
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const run = (action: () => Promise<void>): void => {
    if (busy) return
    setBusy(true)
    setError(null)
    action().then(() => {
      setBusy(false)
      setOpen(false)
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
      setOpen(false)
    }).catch((caught: unknown) => {
      setBusy(false)
      setError(messageOf(caught))
    })
  }

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (busy) return
        setOpen(next)
        if (!next) setError(null)
      }}
      label={t("editField", { field: label })}
      width={width}
      align="start"
      trigger={(toggle) => (
        <button
          type="button"
          className={css.trigger}
          disabled={busy}
          aria-label={t("editField", { field: label })}
          onClick={() => {
            if (busy) return
            setError(null)
            toggle()
          }}
        >
          {trigger}
        </button>
      )}
    >
      <div className={css.editor}>
        {error === null
          ? null
          : (
            <div className={css.error} role="alert">
              <span>{t("editorSaveFailed")}: {error}</span>
              <button type="button" className={css.reloadBtn} disabled={busy} onClick={reload}>
                {t("editorReload")}
              </button>
            </div>
          )}
        {children({ busy, open, run, close: () => { if (!busy) { setOpen(false); setError(null) } } })}
      </div>
    </Popover>
  )
}

interface ChoiceOption {
  readonly value: string
  readonly label: string
  readonly tone: CapsuleTone
  readonly icon?: ReactNode
  readonly current: boolean
}

/** Single-choice menu (status / priority / type). */
function ChoiceField(props: {
  readonly label: string
  readonly trigger: ReactNode
  readonly options: readonly ChoiceOption[]
  readonly t: Translate
  readonly onReload: () => Promise<void>
  readonly onSave: (value: string) => Promise<void>
}): ReactNode {
  const { label, trigger, options, t, onReload, onSave } = props
  return (
    <PropertyPopover label={label} trigger={trigger} width={220} t={t} onReload={onReload}>
      {({ busy, run }) => (
        <div className={css.options} role="listbox" aria-label={label}>
          {options.map((option) => (
            <button
              key={option.value}
              type="button"
              role="option"
              aria-selected={option.current}
              className={css.option}
              disabled={busy}
              onClick={() => { run(() => onSave(option.value)) }}
            >
              <PropertyCapsule
                label={option.label}
                tone={option.tone}
                {...(option.icon === undefined ? {} : { icon: option.icon })}
              />
              {option.current ? <span className={css.check} aria-hidden="true">✓</span> : null}
            </button>
          ))}
        </div>
      )}
    </PropertyPopover>
  )
}

/** Text/date form used by text, date and list fields. */
function TextFieldProps(props: {
  readonly label: string
  readonly trigger: ReactNode
  readonly initial: string
  readonly kind: "text" | "date"
  readonly placeholder?: string
  readonly t: Translate
  readonly onReload: () => Promise<void>
  readonly onSave: (value: string) => Promise<void>
}): ReactNode {
  const { label, trigger, initial, kind, placeholder, t, onReload, onSave } = props
  return (
    <PropertyPopover label={label} trigger={trigger} width={260} t={t} onReload={onReload}>
      {({ busy, open, run, close }) => (
        <TextForm
          label={label}
          initial={initial}
          kind={kind}
          {...(placeholder === undefined ? {} : { placeholder })}
          open={open}
          busy={busy}
          t={t}
          onSave={(value) => { run(() => onSave(value)) }}
          onClose={close}
        />
      )}
    </PropertyPopover>
  )
}

/** Controlled form body; resets the draft each time the popover opens. */
function TextForm(props: {
  readonly label: string
  readonly initial: string
  readonly kind: "text" | "date"
  readonly placeholder?: string
  readonly open: boolean
  readonly busy: boolean
  readonly t: Translate
  readonly onSave: (value: string) => void
  readonly onClose: () => void
}): ReactNode {
  const { label, initial, kind, placeholder, open, busy, t, onSave, onClose } = props
  const [draft, setDraft] = useState(initial)
  useEffect(() => {
    if (open) setDraft(initial)
  }, [open, initial])
  return (
    <form
      className={css.form}
      onSubmit={(event) => {
        event.preventDefault()
        onSave(draft)
      }}
    >
      <input
        className={css.input}
        type={kind}
        value={draft}
        {...(placeholder === undefined ? {} : { placeholder })}
        aria-label={label}
        disabled={busy}
        autoFocus
        onChange={(event) => { setDraft(event.currentTarget.value) }}
      />
      <div className={css.actions}>
        <button type="button" className={css.secondaryBtn} disabled={busy} onClick={onClose}>
          {t("cancel")}
        </button>
        <button type="submit" className={css.primaryBtn} disabled={busy}>
          {busy ? t("saving") : t("save")}
        </button>
      </div>
    </form>
  )
}

/** One tag/list capsule row trigger. */
function TagCapsules(props: { readonly tags: readonly string[]; readonly t: Translate }): ReactNode {
  const { tags, t } = props
  if (tags.length === 0) return <PropertyCapsule label={t("noValue")} empty dot={false} />
  return (
    <PropertyChipList>
      {tags.map((tag) => <PropertyCapsule key={tag} label={tag} />)}
    </PropertyChipList>
  )
}

/**
 * Render the canonical issue properties as capsules with optional editors.
 * @param props - source, detail, dictionary and update callbacks.
 * @returns property rows.
 */
export function IssuePropertiesBlock(props: IssuePropertiesBlockProps): ReactNode {
  const { source, detail, t, onIssueUpdated, onDetailUpdated } = props
  const { issue, assignees } = detail

  const reload = async (): Promise<void> => {
    onDetailUpdated(await source.get(issue.id))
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
    <PropertyCapsule
      label={t(statusLabelKey(issue.status))}
      icon={<StatusCapsuleIcon status={issue.status} />}
    />
  )
  const priorityLabel = issue.priority === undefined ? t("noValue") : t(priorityLabelKey(issue.priority))
  const priorityValue = issue.priority === undefined
    ? <PropertyCapsule label={priorityLabel} empty />
    : <PropertyCapsule label={priorityLabel} icon={<PriorityCapsuleIcon priority={issue.priority} />} />
  const typeValue = <PropertyCapsule label={t(typeLabelKey(issue.issueType))} />
  const assigneesValue = assignees.length === 0
    ? <PropertyCapsule label={t("unassigned")} empty />
    : <PropertyChipList>{assignees.map((name) => <PersonCapsule key={name} label={name} />)}</PropertyChipList>
  const dateValue = (value: string | undefined): ReactNode => value === undefined
    ? <PropertyCapsule label={t("noValue")} empty dot={false} />
    : <PropertyCapsule label={value} dot={false} />
  const textValue = (value: string | undefined): ReactNode => value === undefined
    ? <PropertyCapsule label={t("noValue")} empty />
    : <PropertyCapsule label={value} />
  const labelsValue = <TagCapsules tags={issue.labels} t={t} />
  const areasValue = <TagCapsules tags={issue.areas} t={t} />

  const fields: TemplateField[] = [
    {
      key: "status", label: t("field_status"),
      value: statusEditable
        ? (
          <ChoiceField
            label={t("field_status")}
            trigger={statusValue}
            t={t}
            onReload={reload}
            options={ISSUE_STATUSES.map((status) => ({
              value: status,
              label: t(statusLabelKey(status)),
              tone: statusCapsuleTone(status),
              icon: <StatusCapsuleIcon status={status} />,
              current: status === issue.status,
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
            t={t}
            onReload={reload}
            options={ISSUE_PRIORITIES.map((priority) => ({
              value: priority,
              label: t(priorityLabelKey(priority)),
              tone: priorityCapsuleTone(priority),
              icon: <PriorityCapsuleIcon priority={priority} />,
              current: (issue.priority ?? "none") === priority,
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
            t={t}
            onReload={reload}
            options={ISSUE_TYPES.map((type) => ({
              value: type,
              label: t(typeLabelKey(type)),
              tone: "neutral",
              current: type === issue.issueType,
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
          <TextFieldProps
            label={t("field_start")} trigger={dateValue(issue.startDate)} initial={issue.startDate ?? ""} kind="date"
            t={t} onReload={reload} onSave={(value) => savePatch({ startDate: value === "" ? null : value })}
          />
        )
        : dateValue(issue.startDate),
    },
    {
      key: "due", label: t("field_due"),
      value: patchEditable
        ? (
          <TextFieldProps
            label={t("field_due")} trigger={dateValue(issue.dueDate)} initial={issue.dueDate ?? ""} kind="date"
            t={t} onReload={reload} onSave={(value) => savePatch({ dueDate: value === "" ? null : value })}
          />
        )
        : dateValue(issue.dueDate),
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
      value: patchEditable
        ? (
          <TextFieldProps
            label={t("field_milestone")} trigger={textValue(issue.milestone)} initial={issue.milestone ?? ""} kind="text"
            t={t} onReload={reload}
            onSave={(value) => savePatch({ milestone: value.trim() === "" ? null : value.trim() })}
          />
        )
        : textValue(issue.milestone),
    },
    {
      key: "labels", label: t("field_labels"),
      value: patchEditable
        ? (
          <TextFieldProps
            label={t("field_labels")} trigger={labelsValue} initial={issue.labels.join(", ")} kind="text"
            placeholder={t("createLabelsPlaceholder")} t={t} onReload={reload}
            onSave={(value) => savePatch({ labels: splitList(value) })}
          />
        )
        : labelsValue,
    },
    {
      key: "areas", label: t("field_areas"),
      value: patchEditable
        ? (
          <TextFieldProps
            label={t("field_areas")} trigger={areasValue} initial={issue.areas.join(", ")} kind="text"
            placeholder={t("createLabelsPlaceholder")} t={t} onReload={reload}
            onSave={(value) => savePatch({ areas: splitList(value) })}
          />
        )
        : areasValue,
    },
  ]

  return <DetailFields fields={fields} />
}
