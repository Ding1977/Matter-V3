/**
 * System color picker for custom labels. Shows the shared 16-color palette in
 * a compact popover; colors come from palette keys only (no free-form hex).
 *
 * @module @matter/ui-matter/client/components/ColorPicker
 */

import { useState, type ReactNode } from "react"
import { Check } from "lucide-react"
import type { LabelColor } from "@matter/vocab"
import { LABEL_COLORS } from "@matter/vocab"
import type { Translate } from "../locale.ts"
import { LABEL_COLOR_HEX, LABEL_COLOR_NAME_KEYS } from "../domain/labels.ts"
import { DswIcon } from "../views/icons.tsx"
import { Popover } from "../views/Popover.tsx"
import css from "./color-picker.module.css"

/** Props of the system color picker. */
export interface ColorPickerProps {
  /** Accessible name of the picker trigger. */
  readonly label: string
  /** Current palette color key. */
  readonly value: LabelColor
  /** Dictionary lookup for localized color names. */
  readonly t: Translate
  /** Called with the chosen palette color. */
  readonly onChange: (color: LabelColor) => void
  /** Disable the trigger. */
  readonly disabled?: boolean
}

/**
 * Render the compact palette picker.
 * @param props - label, value, dictionary and change callback.
 * @returns trigger button and portaled swatch palette.
 */
export function ColorPicker(props: ColorPickerProps): ReactNode {
  const { label, value, t, onChange, disabled = false } = props
  const [open, setOpen] = useState(false)
  return (
    <Popover
      open={open && !disabled}
      onOpenChange={setOpen}
      label={label}
      width={208}
      align="start"
      trigger={(toggle) => (
        <button
          type="button"
          className={css.trigger}
          aria-label={label}
          aria-haspopup="dialog"
          aria-expanded={open}
          disabled={disabled}
          onClick={toggle}
        >
          <span className={css.dot} style={{ background: LABEL_COLOR_HEX[value] }} aria-hidden="true" />
          <span className={css.value}>{t(LABEL_COLOR_NAME_KEYS[value])}</span>
          <DswIcon name="chevron-down-outline" size={14} />
        </button>
      )}
    >
      <div className={css.palette} role="group" aria-label={label}>
        {LABEL_COLORS.map((color) => {
          const selected = color === value
          const name = t(LABEL_COLOR_NAME_KEYS[color])
          return (
            <button
              key={color}
              type="button"
              className={css.swatch}
              style={{ background: LABEL_COLOR_HEX[color] }}
              aria-label={name}
              aria-pressed={selected}
              title={name}
              onClick={() => {
                onChange(color)
                setOpen(false)
              }}
            >
              {selected ? <Check size={12} strokeWidth={2.4} aria-hidden="true" /> : null}
            </button>
          )
        })}
      </div>
    </Popover>
  )
}
