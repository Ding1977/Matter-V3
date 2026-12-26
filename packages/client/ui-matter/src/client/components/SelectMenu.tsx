/**
 * Shared select control composed from the official DSH Menu and Button
 * primitives. Menu owns the list surface, search field, keyboard walk,
 * selection checks and theme highlight; Button owns the default trigger
 * geometry and focus ring. List panels, the create dialog and detail property
 * pickers all use this one component so their dropdowns share one look and one
 * behavior.
 *
 * @module @matter/ui-matter/client/components/SelectMenu
 */

import { useEffect, useMemo, useState, type ReactNode } from "react"
import { Button, Menu, type MenuEntry } from "@deepseek-ai/dsh-client-ui-primitives/client"
import { DswIcon } from "../views/icons.tsx"
import css from "./select-menu.module.css"

/** One selectable option. */
export interface SelectMenuOption {
  /** Wire value returned on selection. */
  readonly value: string
  /** Localized label shown in the trigger and menu row. */
  readonly label: string
  /** Optional leading icon shown before the menu row label. */
  readonly icon?: ReactNode
  /** Disable this option while keeping the menu open. */
  readonly disabled?: boolean
  /** Optional group heading rendered above the first option of the group. */
  readonly group?: string
}

/** Props of the shared select control. */
export interface SelectMenuProps {
  /** Localized accessible name of the select. */
  readonly label: string
  /** Current value in single-select mode. */
  readonly value?: string
  /** Selectable options in display order. */
  readonly options: readonly SelectMenuOption[]
  /** Called when the user chooses another value in single-select mode. */
  readonly onChange?: (value: string) => void
  /** Multi-select values; when present rows toggle and the menu stays open. */
  readonly selectedValues?: readonly string[]
  /** Called with the toggled multi-select values. */
  readonly onSelectedChange?: (values: readonly string[]) => void
  /** Optional layout class for the anchor wrapper. */
  readonly className?: string
  /** Disable the trigger and keep the menu closed. */
  readonly disabled?: boolean
  /** Optional DOM name hook for tests and integrations. */
  readonly name?: string
  /** Accessible name of the trigger when it differs from the select label. */
  readonly triggerLabel?: string
  /** Replace the default outline Button contents with a custom trigger, such as a detail capsule. */
  readonly trigger?: ReactNode
  /** Trigger class used with a custom {@link trigger}. */
  readonly triggerClassName?: string
  /** Default trigger style; `ghost` drops the outline for inline property pills. */
  readonly triggerVariant?: "outline" | "ghost"
  /** Placeholder shown in the default trigger when nothing is selected. */
  readonly placeholder?: string
  /** Enable the search field above the rows. */
  readonly searchLabel?: string
  /** Empty result message shown under the search field. */
  readonly emptyMessage?: string
  /** Offer an add row for a query that matches no option exactly. */
  readonly onCreate?: (value: string) => void
  /** Localized label of the add row; defaults to the raw query. */
  readonly createLabel?: (value: string) => string
  /** Controlled open state; omitted keeps internal state. */
  readonly open?: boolean
  /** Open state change request. */
  readonly onOpenChange?: (open: boolean) => void
  /** Extra menu content rendered below the options, such as save actions or an error line. */
  readonly children?: ReactNode
  /** Optional class on the portaled menu card. */
  readonly listClassName?: string
}

/** Synthetic row id prefix for the inline add row. */
const CREATE_PREFIX = "__select_create__:"

/** Stable class on the portaled menu card, used by Popover outside-click checks. */
export const SELECT_MENU_LIST_CLASS = "matter-select-menu-list"

/**
 * Render one official-Menu select.
 * @param props - label, current value(s), options, trigger and change callbacks.
 * @returns the Menu with its trigger anchor.
 */
export function SelectMenu(props: SelectMenuProps): ReactNode {
  const {
    label,
    value,
    options,
    onChange,
    selectedValues,
    onSelectedChange,
    className,
    disabled = false,
    name,
    triggerLabel,
    trigger,
    triggerClassName,
    triggerVariant = "outline",
    placeholder,
    searchLabel,
    emptyMessage,
    onCreate,
    createLabel,
    open: controlledOpen,
    onOpenChange,
    children,
    listClassName,
  } = props
  const isMulti = selectedValues !== undefined
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false)
  const [query, setQuery] = useState("")
  const controlled = controlledOpen !== undefined
  const open = controlledOpen ?? uncontrolledOpen
  const changeOpen = (next: boolean): void => {
    if (!controlled) setUncontrolledOpen(next)
    onOpenChange?.(next)
  }
  useEffect(() => {
    if (!open) setQuery("")
  }, [open])

  const mergedOptions = useMemo(() => {
    const merged: SelectMenuOption[] = [...options]
    if (selectedValues === undefined) return merged
    for (const selected of selectedValues) {
      if (!merged.some((option) => option.value === selected)) merged.push({ value: selected, label: selected })
    }
    return merged
  }, [options, selectedValues])

  const trimmed = query.trim()
  const normalized = trimmed.toLowerCase()
  const visible = normalized === ""
    ? mergedOptions
    : mergedOptions.filter((option) => option.label.toLowerCase().includes(normalized))
  const canCreate = onCreate !== undefined
    && trimmed !== ""
    && !mergedOptions.some((option) => option.label.toLowerCase() === normalized)
  const items: MenuEntry[] = []
  let lastGroup: string | undefined
  for (const option of visible) {
    if (option.group !== undefined && option.group !== lastGroup) {
      items.push({ type: "label", id: `group:${option.group}`, text: option.group })
      lastGroup = option.group
    } else if (option.group === undefined) {
      lastGroup = undefined
    }
    items.push({
      id: option.value,
      label: option.label,
      ...(option.icon === undefined ? {} : { icon: option.icon }),
      ...(option.disabled === undefined ? {} : { disabled: option.disabled }),
    })
  }
  if (canCreate) {
    items.push({
      id: `${CREATE_PREFIX}${trimmed}`,
      label: createLabel === undefined ? trimmed : createLabel(trimmed),
      icon: <DswIcon name="plus-outline" size={14} />,
    })
  }
  const selectedList = selectedValues ?? []
  const current = mergedOptions.find((option) => option.value === value)
  const selectedLabels = selectedList.map((entry) => mergedOptions.find((option) => option.value === entry)?.label ?? entry)
  const displayText = isMulti
    ? selectedLabels.length === 0
      ? placeholder ?? ""
      : selectedLabels.length <= 2
        ? selectedLabels.join(", ")
        : `${selectedLabels.slice(0, 2).join(", ")} +${String(selectedLabels.length - 2)}`
    : current?.label ?? placeholder ?? ""
  const placeholderShown = isMulti ? selectedLabels.length === 0 : current === undefined
  const select = (id: string): void => {
    if (id.startsWith(CREATE_PREFIX)) {
      const created = id.slice(CREATE_PREFIX.length)
      onCreate?.(created)
      setQuery("")
      if (!isMulti && !controlled) changeOpen(false)
      return
    }
    if (isMulti) {
      onSelectedChange?.(selectedList.includes(id)
        ? selectedList.filter((entry) => entry !== id)
        : [...selectedList, id])
      return
    }
    onChange?.(id)
    if (!controlled) changeOpen(false)
  }
  const accessibleName = triggerLabel ?? label
  const triggerClass = triggerClassName === undefined ? css.trigger : `${css.trigger} ${triggerClassName}`
  const listClass = listClassName === undefined
    ? `${css.list} ${SELECT_MENU_LIST_CLASS}`
    : `${css.list} ${SELECT_MENU_LIST_CLASS} ${listClassName}`
  const multiTitle = isMulti && selectedLabels.length > 0 ? selectedLabels.join(", ") : undefined
  return (
    <Menu
      open={open && !disabled}
      className={className === undefined ? css.anchor : `${css.anchor} ${className}`}
      anchor={trigger === undefined
        ? (
          <Button
            type="button"
            variant={triggerVariant}
            size="sm"
            className={triggerClass}
            aria-label={accessibleName}
            aria-haspopup="menu"
            aria-expanded={open}
            disabled={disabled}
            {...(multiTitle === undefined ? {} : { title: multiTitle })}
            {...(name === undefined ? {} : { name })}
            onClick={() => { changeOpen(!open) }}
          >
            <span className={css.triggerLabel} data-placeholder={placeholderShown ? "" : undefined}>{displayText}</span>
            <DswIcon name="chevron-down-outline" size={14} />
          </Button>
        )
        : (
          <button
            type="button"
            className={triggerClassName}
            aria-label={accessibleName}
            aria-haspopup="menu"
            aria-expanded={open}
            disabled={disabled}
            onClick={() => { changeOpen(!open) }}
          >
            {trigger}
          </button>
        )}
      items={items}
      selectedId={isMulti ? undefined : value}
      selectedIds={isMulti ? selectedList : undefined}
      onSelect={select}
      onClose={() => { changeOpen(false) }}
      {...(searchLabel === undefined
        ? {}
        : {
          search: {
            label: searchLabel,
            value: query,
            onChange: setQuery,
            ...(emptyMessage === undefined ? {} : { emptyMessage }),
          },
        })}
      portal
      align="start"
      side="bottom"
      autoFocus
      minWidthFromAnchor
      listClassName={listClass}
    >
      {children}
    </Menu>
  )
}
