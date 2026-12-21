/**
 * Shared date picker: a compact calendar panel built on the local Popover and
 * official Button primitives. The create dialog passes its ghost pill trigger;
 * detail property pickers pass their capsule trigger with a controlled open
 * state so async saves can keep the panel open with an inline error.
 *
 * @module @matter/ui-matter/client/components/DatePicker
 */

import { useEffect, useState, type ReactNode } from "react"
import { Button } from "@deepseek-ai/dsh-client-ui-primitives/client"
import { DswIcon } from "../views/icons.tsx"
import { Popover } from "../views/Popover.tsx"
import css from "./date-picker.module.css"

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

/** Short M/D label for a YYYY-MM-DD value. */
function shortIsoLabel(value: string): string {
  const parts = parseIsoDate(value)
  return parts === null ? value : `${String(parts.month + 1)}/${String(parts.day)}`
}

/** Props of the shared date picker. */
export interface DatePickerProps {
  /** Accessible name of the calendar panel and default trigger. */
  readonly label: string
  /** Current civil date as YYYY-MM-DD, or an empty string. */
  readonly value: string
  /** Called with the chosen YYYY-MM-DD date or an empty string when cleared. */
  readonly onChange: (value: string) => void
  /** Default-trigger text when no date is selected. */
  readonly placeholder: string
  /** Clear action label shown while a date is selected. */
  readonly clearLabel: string
  /** Previous-month navigation label. */
  readonly prevLabel: string
  /** Next-month navigation label. */
  readonly nextLabel: string
  /** BCP 47 locale used for the month title and weekday initials. */
  readonly locale: string
  /** Disable the trigger and calendar controls. */
  readonly disabled?: boolean
  /** Accessible name of the trigger when it differs from the panel label. */
  readonly triggerLabel?: string
  /** Replace the default ghost pill trigger contents, such as a detail capsule. */
  readonly trigger?: ReactNode
  /** Trigger class used with a custom {@link trigger}. */
  readonly triggerClassName?: string
  /** Controlled open state; omitted closes the panel after a date is chosen. */
  readonly open?: boolean
  /** Open state change request. */
  readonly onOpenChange?: (open: boolean) => void
  /** Fixed stacking order for panels opened above a modal. */
  readonly zIndex?: number
  /** Extra content rendered under the calendar, such as a save error line. */
  readonly children?: ReactNode
}

/**
 * Render one date picker with its calendar panel.
 * @param props - date value, localized labels, trigger and change callback.
 * @returns the Popover anchor and portaled calendar.
 */
export function DatePicker(props: DatePickerProps): ReactNode {
  const {
    label,
    value,
    onChange,
    placeholder,
    clearLabel,
    prevLabel,
    nextLabel,
    locale,
    disabled = false,
    triggerLabel,
    trigger,
    triggerClassName,
    open: controlledOpen,
    onOpenChange,
    zIndex,
    children,
  } = props
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false)
  const controlled = controlledOpen !== undefined
  const open = controlledOpen ?? uncontrolledOpen
  const changeOpen = (next: boolean): void => {
    if (disabled) return
    if (!controlled) setUncontrolledOpen(next)
    onOpenChange?.(next)
  }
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
  const choose = (next: string): void => {
    onChange(next)
    if (!controlled) changeOpen(false)
  }
  const cells: (number | null)[] = [
    ...Array.from({ length: offset }, () => null),
    ...Array.from({ length: dayCount }, (_, index) => index + 1),
  ]
  const accessibleName = triggerLabel ?? label
  return (
    <Popover
      open={open}
      onOpenChange={changeOpen}
      label={label}
      width={252}
      align="start"
      {...(zIndex === undefined ? {} : { zIndex })}
      trigger={(toggle) => trigger === undefined
        ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className={css.trigger}
            aria-label={accessibleName}
            aria-haspopup="dialog"
            aria-expanded={open}
            title={value === "" ? undefined : value}
            disabled={disabled}
            onClick={() => { if (!disabled) toggle() }}
          >
            <span className={css.triggerLabel} data-placeholder={value === "" ? "" : undefined}>
              {value === "" ? placeholder : shortIsoLabel(value)}
            </span>
            <DswIcon name="chevron-down-outline" size={14} />
          </Button>
        )
        : (
          <button
            type="button"
            className={triggerClassName}
            aria-label={accessibleName}
            aria-haspopup="dialog"
            aria-expanded={open}
            disabled={disabled}
            onClick={() => { if (!disabled) toggle() }}
          >
            {trigger}
          </button>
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
            disabled={disabled}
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
            disabled={disabled}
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
                disabled={disabled}
                onClick={() => { choose(iso) }}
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
                disabled={disabled}
                onClick={() => { choose("") }}
              >
                {clearLabel}
              </Button>
            </div>
          )}
        {children}
      </div>
    </Popover>
  )
}
