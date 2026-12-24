/**
 * Shared label picker for the create dialog and issue detail properties. Lists
 * system collaboration labels and workspace custom labels in groups, keeps
 * archived labels that are already selected, creates a custom label inline
 * when the search query has no match, and opens the custom label manager from
 * the menu footer.
 *
 * @module @matter/ui-matter/client/components/LabelsPicker
 */

import { useRef, useState, type ReactNode } from "react"
import type { LabelDto, MatterIssueSource } from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import { activeCustomLabels, labelColorHex, labelColorFor, SYSTEM_COLLAB_TAGS } from "../domain/labels.ts"
import { LabelManagerDialog } from "../views/LabelManagerDialog.tsx"
import { SelectMenu, type SelectMenuOption } from "./SelectMenu.tsx"
import css from "./labels-picker.module.css"

/** Props of the shared label picker. */
export interface LabelsPickerProps {
  /** Source used by the custom label manager. */
  readonly source: MatterIssueSource
  /** Currently selected label names. */
  readonly value: readonly string[]
  /** Called with the toggled label names. */
  readonly onChange: (next: readonly string[]) => void
  /** Full custom label catalog (including archived rows). */
  readonly customLabels: readonly LabelDto[]
  /** Replace the catalog after manager writes. */
  readonly onCustomLabelsChange: (labels: readonly LabelDto[]) => void
  /** Dictionary lookup. */
  readonly t: Translate
  /** Controlled open state. */
  readonly open: boolean
  /** Open state callback. */
  readonly onOpenChange: (open: boolean) => void
  /** Disable the trigger. */
  readonly disabled?: boolean
  /** Default trigger style. */
  readonly triggerVariant?: "outline" | "ghost"
  /** Extra trigger class. */
  readonly triggerClassName?: string
  /** Placeholder in the default trigger. */
  readonly placeholder?: string
  /** Accessible trigger name. */
  readonly triggerLabel?: string
  /** Custom trigger content, such as a detail capsule. */
  readonly trigger?: ReactNode
  /** Search placeholder label. */
  readonly searchLabel?: string
  /** Disable option rows while a write is in flight without closing the menu. */
  readonly optionsDisabled?: boolean
  /** Extra menu footer content, such as save/cancel actions. */
  readonly children?: ReactNode
}

/** Color dot option icon for one label. */
function labelOption(name: string, customLabels: readonly LabelDto[], group: string): SelectMenuOption {
  return {
    value: name,
    label: name,
    group,
    icon: <span className={css.dot} style={{ background: labelColorHex(labelColorFor(name, customLabels)) }} aria-hidden="true" />,
  }
}

/**
 * Render the grouped label multi-select with a custom label manager footer row.
 * @param props - selection, catalog, dictionary and callbacks.
 * @returns the shared select menu (and manager modal when opened).
 */
export function LabelsPicker(props: LabelsPickerProps): ReactNode {
  const {
    source,
    value,
    onChange,
    customLabels,
    onCustomLabelsChange,
    t,
    open,
    onOpenChange,
    disabled = false,
    triggerVariant,
    triggerClassName,
    placeholder,
    triggerLabel,
    trigger,
    searchLabel,
    optionsDisabled = false,
    children,
  } = props
  const [managerOpen, setManagerOpen] = useState(false)
  const [creating, setCreating] = useState(false)
  const [createError, setCreateError] = useState<string | null>(null)
  const valueRef = useRef(value)
  valueRef.current = value
  const customLabelsRef = useRef(customLabels)
  customLabelsRef.current = customLabels
  const active = activeCustomLabels(customLabels)
  const archivedSelected = customLabels.filter(label => label.archived && value.includes(label.name))
  const options: SelectMenuOption[] = [
    ...SYSTEM_COLLAB_TAGS.map(tag => labelOption(tag.name, customLabels, t("labelSystemGroup"))),
    ...active.map(label => labelOption(label.name, customLabels, t("labelCustomGroup"))),
    ...archivedSelected.map(label => labelOption(label.name, customLabels, t("labelCustomGroup"))),
  ]
  const known = new Set(options.map(option => option.value))
  for (const selected of value) {
    if (!known.has(selected)) options.push(labelOption(selected, customLabels, t("labelCustomGroup")))
  }
  const finalOptions = optionsDisabled ? options.map(option => ({ ...option, disabled: true })) : options
  const canCreate = source.createLabel !== undefined
  const canManage = canCreate && source.updateLabel !== undefined && source.deleteLabel !== undefined
  const createCustomLabel = async (raw: string): Promise<void> => {
    const createLabel = source.createLabel
    if (createLabel === undefined || creating || optionsDisabled) return
    const name = raw.trim()
    if (name === "" || name.length > 40) return
    const lower = name.toLowerCase()
    const taken = [
      ...SYSTEM_COLLAB_TAGS.map(tag => tag.name),
      ...customLabelsRef.current.map(label => label.name),
    ].some(existing => existing.toLowerCase() === lower)
    if (taken) return
    setCreating(true)
    setCreateError(null)
    try {
      const created = await createLabel({ name, color: labelColorFor(name, customLabelsRef.current) })
      onCustomLabelsChange([...customLabelsRef.current, created])
      if (!valueRef.current.includes(created.name)) onChange([...valueRef.current, created.name])
      setCreateError(null)
    } catch (error: unknown) {
      setCreateError(error instanceof Error ? error.message : String(error))
    } finally {
      setCreating(false)
    }
  }
  return (
    <>
      <SelectMenu
        label={triggerLabel ?? t("field_labels")}
        triggerLabel={triggerLabel}
        selectedValues={value}
        options={finalOptions}
        onSelectedChange={onChange}
        open={open}
        onOpenChange={(next) => {
          if (!next) setCreateError(null)
          onOpenChange(next)
        }}
        disabled={disabled}
        {...(triggerVariant === undefined ? {} : { triggerVariant })}
        {...(triggerClassName === undefined ? {} : { triggerClassName })}
        {...(placeholder === undefined ? {} : { placeholder })}
        {...(trigger === undefined ? {} : { trigger })}
        searchLabel={searchLabel ?? t("searchOptions")}
        emptyMessage={t("noOptionsMatch")}
        {...(canCreate
          ? {
            onCreate: (next: string) => { void createCustomLabel(next) },
            createLabel: (next: string) => t("labelCreateOption", { name: next }),
          }
          : {})}
      >
        {children}
        {createError === null
          ? null
          : <span className={css.error} role="alert" title={createError}>{t("labelCreateFailed")}</span>}
        {canManage
          ? (
            <button
              type="button"
              className={css.manage}
              disabled={optionsDisabled}
              onClick={() => {
                onOpenChange(false)
                setManagerOpen(true)
              }}
            >
              {t("labelManage")}
            </button>
          )
          : null}
      </SelectMenu>
      {managerOpen
        ? (
          <LabelManagerDialog
            source={source}
            labels={customLabels}
            t={t}
            onChange={onCustomLabelsChange}
            onClose={() => { setManagerOpen(false) }}
          />
        )
        : null}
    </>
  )
}
