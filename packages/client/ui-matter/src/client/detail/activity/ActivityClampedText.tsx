/**
 * Three-line clamp for activity text. Hidden tails shorter than three lines do
 * not collapse; expanded bodies stop being measured; underlined toggles expand
 * when keyboard focus lands on hidden content.
 *
 * @module @matter/ui-matter/client/detail/activity/ActivityClampedText
 */

import { useId, useLayoutEffect, useRef, useState, type FocusEvent, type ReactNode } from "react"
import { ChevronRight } from "lucide-react"
import type { Translate } from "../../locale.ts"
import { ACTIVITY_CLAMP_LINES, textCollapses } from "./activity-clamp.ts"
import { ActivityMarkdown } from "./ActivityMarkdown.tsx"
import css from "./activity.module.css"

/** Fallback line height when computed style is unavailable or `normal` (matches `--activity-line-height`). */
export const FALLBACK_LINE_HEIGHT_PX = 19

function measuredLineHeight(node: HTMLElement): number {
  const parsed = Number.parseFloat(getComputedStyle(node.firstElementChild ?? node).lineHeight)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : FALLBACK_LINE_HEIGHT_PX
}

function matchesFocusVisible(target: Element): boolean {
  try {
    return target.matches(":focus-visible")
  } catch {
    return false
  }
}

/** Props for the clamped body control. */
export interface ActivityClampedTextProps {
  readonly text: string
  readonly t: Translate
  /** `default` for plain bodies, `underlined` for comment bodies. */
  readonly variant?: "default" | "underlined"
  /** Runs before the open state changes; used by callers to preserve scroll position. */
  readonly onToggle?: () => void
}

/**
 * Render activity text with a three-line clamp and Show more / Show less toggle.
 * @param props - markdown text, dictionary, variant and pre-toggle callback.
 * @returns clamped body with conditional toggle.
 */
export function ActivityClampedText(props: ActivityClampedTextProps): ReactNode {
  const { text, t, variant = "default", onToggle } = props
  const [open, setOpen] = useState(false)
  const [clamped, setClamped] = useState(false)
  const body = useRef<HTMLDivElement | null>(null)
  const id = useId()

  useLayoutEffect(() => {
    const node = body.current
    if (node === null) return
    if (open || text.trim() === "") {
      if (!open) setClamped(false)
      return
    }
    const measure = (): void => {
      const lineHeight = measuredLineHeight(node)
      setClamped(textCollapses(node.scrollHeight, ACTIVITY_CLAMP_LINES * lineHeight, lineHeight))
    }
    measure()
    if (typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    if (node.firstElementChild !== null) observer.observe(node.firstElementChild)
    return () => { observer.disconnect() }
  }, [text, open])

  const collapsed = clamped && !open
  const label = open ? t("activityShowLess") : t("activityShowMore")
  const toggle = (): void => {
    onToggle?.()
    setOpen((value) => !value)
  }
  const onFocus = variant === "underlined" && collapsed
    ? (event: FocusEvent<HTMLDivElement>): void => {
      const node = body.current
      const target = event.target
      if (node === null || !(target instanceof Element) || !matchesFocusVisible(target)) return
      const hidden = target.getBoundingClientRect().top >= node.getBoundingClientRect().bottom - 1
        || node.scrollTop > 0
      if (!hidden) return
      onToggle?.()
      setOpen(true)
    }
    : undefined

  return (
    <div className={css.clampRoot}>
      <div
        ref={body}
        id={id}
        data-activity-clamped={collapsed ? "true" : undefined}
        className={collapsed ? css.clamped : undefined}
        onFocus={onFocus}
      >
        <ActivityMarkdown text={text} />
      </div>
      {clamped || open
        ? (
          <button
            type="button"
            data-activity-clamp-toggle=""
            data-variant={variant}
            data-open={open ? "true" : undefined}
            aria-expanded={open}
            aria-controls={id}
            className={css.clampToggle}
            onClick={toggle}
          >
            <span>{label}</span>
            {variant === "underlined"
              ? <ChevronRight className={css.clampChevron} size={12} aria-hidden="true" />
              : null}
          </button>
        )
        : null}
    </div>
  )
}
