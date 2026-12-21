/**
 * Pointer-positioned context menu for list rows. Renders in a body portal at
 * the right-click point (clamped inside the viewport), closes on outside
 * pointerdown, scroll, resize or Escape, and walks items with arrow keys.
 *
 * @module @matter/ui-matter/client/views/ContextMenu
 */

import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react"
import { createPortal } from "react-dom"
import css from "./context-menu.module.css"

/** One action row of the context menu. */
export interface ContextMenuItem {
  /** Stable row key. */
  readonly id: string
  /** Localized row label. */
  readonly label: string
  /** Optional leading icon. */
  readonly icon?: ReactNode
  /** Render as a destructive action. */
  readonly danger?: boolean
  /** Disable the row. */
  readonly disabled?: boolean
  /** Draw a hairline separator above this row. */
  readonly separatorBefore?: boolean
  /** Row activation; the menu closes after it runs. */
  readonly onSelect: () => void
}

/** Props of the context menu. */
export interface ContextMenuProps {
  /** Whether the menu is open. */
  readonly open: boolean
  /** Viewport coordinates of the opening pointer event. */
  readonly point: { readonly x: number; readonly y: number } | null
  /** Accessible menu name. */
  readonly label: string
  /** Action rows in display order. */
  readonly items: readonly ContextMenuItem[]
  /** Close the menu. */
  readonly onClose: () => void
}

/**
 * Render a pointer-positioned action menu.
 * @param props - open state, point, label, items and close callback.
 * @returns the portaled menu, or null when closed.
 */
export function ContextMenu(props: ContextMenuProps): ReactNode {
  const { open, point, label, items, onClose } = props
  const menuRef = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState<{ readonly left: number; readonly top: number } | null>(null)

  useLayoutEffect(() => {
    if (!open || point === null) {
      setPosition(null)
      return
    }
    const menu = menuRef.current
    const width = menu?.offsetWidth ?? 200
    const height = menu?.offsetHeight ?? 180
    const left = Math.max(8, Math.min(point.x, window.innerWidth - width - 8))
    const top = Math.max(8, Math.min(point.y, window.innerHeight - height - 8))
    setPosition({ left, top })
    const first = menu?.querySelector<HTMLButtonElement>('button[role="menuitem"]:not(:disabled)')
    first?.focus({ preventScroll: true })
  }, [open, point])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target
      if (target instanceof Node && menuRef.current?.contains(target) === true) return
      onClose()
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        event.preventDefault()
        event.stopPropagation()
        onClose()
      }
    }
    const close = (): void => { onClose() }
    document.addEventListener("pointerdown", onPointerDown, true)
    document.addEventListener("keydown", onKeyDown)
    window.addEventListener("resize", close)
    window.addEventListener("scroll", close, true)
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true)
      document.removeEventListener("keydown", onKeyDown)
      window.removeEventListener("resize", close)
      window.removeEventListener("scroll", close, true)
    }
  }, [open, onClose])

  if (!open || point === null) return null
  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      aria-label={label}
      className={css.menu}
      data-matter-context-menu=""
      style={{ left: position?.left ?? point.x, top: position?.top ?? point.y, visibility: position === null ? "hidden" : "visible" }}
      onKeyDown={(event: ReactKeyboardEvent<HTMLDivElement>) => {
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return
        event.preventDefault()
        const rows = Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]:not(:disabled)') ?? [])
        if (rows.length === 0) return
        const current = rows.indexOf(document.activeElement as HTMLButtonElement)
        const step = event.key === "ArrowDown" ? 1 : -1
        const start = current < 0 ? (step > 0 ? -1 : 0) : current
        rows[(start + step + rows.length) % rows.length]?.focus({ preventScroll: true })
      }}
    >
      {items.map((item) => (
        <div key={item.id} className={css.rowWrap}>
          {item.separatorBefore === true ? <div role="separator" className={css.separator} /> : null}
          <button
            type="button"
            role="menuitem"
            className={css.item}
            data-danger={item.danger === true ? "true" : undefined}
            disabled={item.disabled === true}
            onClick={() => {
              item.onSelect()
              onClose()
            }}
          >
            {item.icon === undefined ? null : <span className={css.icon} aria-hidden="true">{item.icon}</span>}
            <span className={css.label}>{item.label}</span>
          </button>
        </div>
      ))}
    </div>,
    document.body,
  )
}
