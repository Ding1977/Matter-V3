/**
 * Compact select control composed from the official DSH Menu and Button
 * primitives. Menu owns the list surface, keyboard walk, selection check and
 * theme highlight; Button owns the trigger geometry and focus ring.
 *
 * @module @matter/ui-matter/client/views/SelectMenu
 */

import { useState, type ReactNode } from "react"
import { Button, Menu } from "@deepseek-ai/dsh-client-ui-primitives/client"
import { DswIcon } from "./icons.tsx"
import css from "./panels.module.css"

/** One selectable option. */
export interface SelectMenuOption {
  /** Wire value returned on selection. */
  readonly value: string
  /** Localized label shown in the trigger and menu row. */
  readonly label: string
}

/** Props of the compact select control. */
export interface SelectMenuProps {
  /** Localized accessible name of the trigger. */
  readonly label: string
  /** Current value. */
  readonly value: string
  /** Selectable options in display order. */
  readonly options: readonly SelectMenuOption[]
  /** Called when the user chooses another value. */
  readonly onChange: (value: string) => void
  /** Optional trigger layout class from the owning panel. */
  readonly className?: string
  /** Disable interaction. */
  readonly disabled?: boolean
  /** Optional DOM name hook for tests and integrations. */
  readonly name?: string
}

/**
 * Render one official-Menu select.
 * @param props - label, current value, options and change callback.
 * @returns the Menu with its Button anchor.
 */
export function SelectMenu(props: SelectMenuProps): ReactNode {
  const { label, value, options, onChange, className, disabled = false, name } = props
  const [open, setOpen] = useState(false)
  const current = options.find((option) => option.value === value)
  const items = options.map((option) => ({ id: option.value, label: option.label }))
  return (
    <Menu
      open={open && !disabled}
      className={className === undefined ? css.selectAnchor : `${css.selectAnchor} ${className}`}
      anchor={(
        <Button
          type="button"
          variant="outline"
          size="sm"
          className={css.selectTrigger}
          aria-label={label}
          aria-haspopup="menu"
          aria-expanded={open}
          disabled={disabled}
          {...(name === undefined ? {} : { name })}
          onClick={() => { setOpen((next) => !next) }}
        >
          <span className={css.triggerLabel}>{current?.label ?? ""}</span>
          <DswIcon name="chevron-down-outline" size={14} />
        </Button>
      )}
      items={items}
      selectedId={value}
      onSelect={(id) => {
        setOpen(false)
        onChange(id)
      }}
      onClose={() => { setOpen(false) }}
      portal
      align="start"
      side="bottom"
      compact
      autoFocus
    />
  )
}
