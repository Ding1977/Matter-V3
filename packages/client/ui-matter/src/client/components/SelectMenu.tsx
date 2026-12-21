/**
 * Shared select control composed from the official DSH Menu and Button
 * primitives. Menu owns the list surface, keyboard walk, selection check and
 * theme highlight; Button owns the default panel trigger geometry and focus
 * ring. Detail property pickers pass their capsule as `trigger` so both list
 * and detail dropdowns share one menu component and behavior.
 *
 * @module @matter/ui-matter/client/components/SelectMenu
 */

import { useState, type ReactNode } from "react"
import { Button, Menu } from "@deepseek-ai/dsh-client-ui-primitives/client"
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
}

/** Props of the shared select control. */
export interface SelectMenuProps {
  /** Localized accessible name of the select. */
  readonly label: string
  /** Current value. */
  readonly value: string
  /** Selectable options in display order. */
  readonly options: readonly SelectMenuOption[]
  /** Called when the user chooses another value. */
  readonly onChange: (value: string) => void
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
  /** Controlled open state; omitted keeps internal state. */
  readonly open?: boolean
  /** Open state change request. */
  readonly onOpenChange?: (open: boolean) => void
  /** Extra menu content rendered below the options, such as a save error line. */
  readonly children?: ReactNode
  /** Optional class on the portaled menu card. */
  readonly listClassName?: string
}

/**
 * Render one official-Menu select.
 * @param props - label, current value, options, trigger and change callback.
 * @returns the Menu with its trigger anchor.
 */
export function SelectMenu(props: SelectMenuProps): ReactNode {
  const {
    label,
    value,
    options,
    onChange,
    className,
    disabled = false,
    name,
    triggerLabel,
    trigger,
    triggerClassName,
    open: controlledOpen,
    onOpenChange,
    children,
    listClassName,
  } = props
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false)
  const controlled = controlledOpen !== undefined
  const open = controlledOpen ?? uncontrolledOpen
  const changeOpen = (next: boolean): void => {
    if (!controlled) setUncontrolledOpen(next)
    onOpenChange?.(next)
  }
  const current = options.find((option) => option.value === value)
  const items = options.map((option) => ({
    id: option.value,
    label: option.label,
    ...(option.icon === undefined ? {} : { icon: option.icon }),
    ...(option.disabled === undefined ? {} : { disabled: option.disabled }),
  }))
  const accessibleName = triggerLabel ?? label
  return (
    <Menu
      open={open && !disabled}
      className={className === undefined ? css.anchor : `${css.anchor} ${className}`}
      anchor={trigger === undefined
        ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className={css.trigger}
            aria-label={accessibleName}
            aria-haspopup="menu"
            aria-expanded={open}
            disabled={disabled}
            {...(name === undefined ? {} : { name })}
            onClick={() => { changeOpen(!open) }}
          >
            <span className={css.triggerLabel}>{current?.label ?? ""}</span>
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
            {...(name === undefined ? {} : { name })}
            onClick={() => { changeOpen(!open) }}
          >
            {trigger}
          </button>
        )}
      items={items}
      selectedId={value}
      onSelect={(id) => {
        onChange(id)
        if (!controlled) changeOpen(false)
      }}
      onClose={() => { changeOpen(false) }}
      portal
      align="start"
      side="bottom"
      compact
      autoFocus
      listClassName={listClassName}
    >
      {children}
    </Menu>
  )
}
