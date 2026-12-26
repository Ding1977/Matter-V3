/**
 * Anchored portal popover used by the list toolbar panels.
 *
 * The panel is portaled to the body with fixed positioning so scrolling
 * containers and overflow rules on the Matter pane cannot clip it. It aligns
 * to the trigger's end edge, clamps inside the viewport, flips above the
 * trigger when below runs out of room, closes on outside pointerdown or
 * Escape, and returns focus to the trigger on Escape. Opening focuses the
 * panel unless focus is already inside it (an autofocused input or menu item).
 *
 * @module @matter/ui-matter/client/views/Popover
 */

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react"
import { createPortal } from "react-dom"
import { SELECT_MENU_LIST_CLASS } from "../components/SelectMenu.tsx"
import css from "./popover.module.css"

/** Props the popover receives. */
export interface PopoverProps {
  /** Whether the panel is open. */
  readonly open: boolean
  /** Open/close request. */
  readonly onOpenChange: (open: boolean) => void
  /** Accessible name of the dialog panel. */
  readonly label: string
  /** Desired panel width; clamped to the viewport. */
  readonly width: number
  /** Horizontal alignment against the trigger. */
  readonly align?: "start" | "end"
  /** Optional fixed stacking order for panels opened above a modal. */
  readonly zIndex?: number
  /** Optional data attributes applied to the portaled panel. */
  readonly panelAttrs?: Readonly<Record<string, string>>
  /** Trigger renderer; receives the click toggle. */
  readonly trigger: (toggle: () => void) => ReactNode
  /** Panel content. */
  readonly children: ReactNode
}

/** Computed fixed position of the open panel. */
interface Position {
  readonly top?: number
  readonly bottom?: number
  readonly left: number
  readonly width: number
  readonly maxHeight: number
}

/**
 * Render an anchored popover panel in a body portal.
 * @param props - open state, trigger renderer, width and panel content.
 * @returns the trigger and, when open, the portaled panel.
 */
export function Popover(props: PopoverProps): ReactNode {
  const { open, onOpenChange, label, width, align = "end", zIndex, panelAttrs, trigger, children } = props
  const anchorRef = useRef<HTMLSpanElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState<Position | null>(null)

  useLayoutEffect(() => {
    if (!open) {
      setPosition(null)
      return
    }
    const update = (): void => {
      const anchor = anchorRef.current
      if (anchor === null) return
      const rect = anchor.getBoundingClientRect()
      const viewportWidth = window.innerWidth
      const viewportHeight = window.innerHeight
      const panelWidth = Math.min(width, viewportWidth - 16)
      const rawLeft = align === "end" ? rect.right - panelWidth : rect.left
      const left = Math.max(8, Math.min(rawLeft, viewportWidth - panelWidth - 8))
      const spaceBelow = viewportHeight - rect.bottom - 8
      const spaceAbove = rect.top - 8
      const flip = spaceBelow < 300 && spaceAbove > spaceBelow
      const maxHeight = Math.max(120, Math.min(520, flip ? spaceAbove : spaceBelow))
      setPosition(flip
        ? { bottom: viewportHeight - rect.top + 6, left, width: panelWidth, maxHeight }
        : { top: rect.bottom + 6, left, width: panelWidth, maxHeight })
    }
    update()
    window.addEventListener("resize", update)
    window.addEventListener("scroll", update, true)
    return () => {
      window.removeEventListener("resize", update)
      window.removeEventListener("scroll", update, true)
    }
  }, [open, width, align])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target
      if (!(target instanceof Node)) return
      if (panelRef.current?.contains(target) === true) return
      if (anchorRef.current?.contains(target) === true) return
      // SelectMenu renders its list through the official Menu in a body
      // portal, so a choice inside a dropdown is outside the panel DOM subtree.
      // Treat portaled menu surfaces as part of the popover; closing here would
      // unmount the dropdown on pointerdown before its click can select. The
      // stable SelectMenu list class backstops the official data attribute.
      if (target instanceof Element && target.closest(`[data-menu-material], .${SELECT_MENU_LIST_CLASS}`) !== null) return
      onOpenChange(false)
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return
      // An open portaled Menu closes itself on Escape in the capture phase and
      // calls preventDefault(); let that first press close only the dropdown
      // and a second press close this popover.
      if (event.defaultPrevented) return
      event.stopPropagation()
      onOpenChange(false)
      anchorRef.current?.querySelector<HTMLElement>("button")?.focus()
    }
    document.addEventListener("pointerdown", onPointerDown, true)
    document.addEventListener("keydown", onKeyDown)
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true)
      document.removeEventListener("keydown", onKeyDown)
    }
  }, [open, onOpenChange])

  useEffect(() => {
    if (!open || position === null) return
    const panel = panelRef.current
    if (panel === null || panel.contains(document.activeElement)) return
    panel.focus({ preventScroll: true })
  }, [open, position])

  return (
    <>
      <span ref={anchorRef} className={css.anchor}>{trigger(() => { onOpenChange(!open) })}</span>
      {open && position !== null
        ? createPortal(
          <div
            ref={panelRef}
            role="dialog"
            aria-label={label}
            tabIndex={-1}
            className={css.panel}
            {...(panelAttrs ?? {})}
            style={{
              left: position.left,
              width: position.width,
              maxHeight: position.maxHeight,
              ...(zIndex === undefined ? {} : { zIndex }),
              ...(position.bottom === undefined ? { top: position.top } : { bottom: position.bottom }),
            }}
          >
            {children}
          </div>,
          document.body,
        )
        : null}
    </>
  )
}
