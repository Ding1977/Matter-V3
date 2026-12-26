/**
 * Anchor-attached popup menu with Escape/outside-pointer dismissal and roving
 * keyboard focus. The menu body is supplied by the caller (the sidebar's
 * `sidebar.panellist.actions` slot), so rows keep their own semantics.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { focusWithoutRing } from './platform.ts'
import { isBehindModal as isBehindModalLayer } from './modal-layer.ts'

const ITEM_SELECTOR = '[role="menuitem"]:not([aria-disabled="true"]):not(:disabled), button:not(:disabled), a[href], input:not(:disabled)'

export interface MenuProps {
  readonly open: boolean
  readonly onClose: () => void
  readonly anchor: ReactNode
  readonly children: ReactNode
  readonly className?: string
  readonly listClassName?: string
  readonly portal?: boolean
  readonly autoFocus?: boolean
}

/**
 * Render a menu anchored to its trigger.
 * @param props.open - whether the menu body is mounted.
 * @param props.onClose - Escape, outside press, or application dismissal.
 * @param props.anchor - trigger element (its own click handler toggles `open`).
 * @param props.children - menu rows.
 */
export function Menu({ open, onClose, anchor, children, className, listClassName, portal = true }: MenuProps) {
  const anchorRef = useRef<HTMLSpanElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null)

  const items = useCallback((): HTMLElement[] => {
    const menu = menuRef.current
    if (menu === null) return []
    return [...menu.querySelectorAll<HTMLElement>(ITEM_SELECTOR)]
      .filter(item => !item.closest('[inert], [hidden]'))
  }, [])

  useLayoutEffect(() => {
    if (!open) {
      setPosition(null)
      return
    }
    const measure = (): void => {
      const anchor = anchorRef.current
      const menu = menuRef.current
      if (anchor === null || menu === null) return
      const anchorRect = anchor.getBoundingClientRect()
      const menuRect = menu.getBoundingClientRect()
      const vw = Math.max(320, window.innerWidth || 1024)
      const vh = Math.max(240, window.innerHeight || 768)
      const width = menuRect.width || 240
      const height = menuRect.height || 200
      const margin = 8
      let left: number
      let top: number
      if (anchorRect.right + margin + width <= vw - margin) {
        left = anchorRect.right + margin
        top = anchorRect.top
      } else if (anchorRect.left - margin - width >= margin) {
        left = anchorRect.left - margin - width
        top = anchorRect.top
      } else {
        left = anchorRect.left
        top = anchorRect.bottom + 4
        if (top + height > vh - margin) top = Math.max(margin, anchorRect.top - height - 4)
      }
      left = Math.min(Math.max(margin, left), Math.max(margin, vw - width - margin))
      top = Math.min(Math.max(margin, top), Math.max(margin, vh - height - margin))
      setPosition(previous => previous !== null && previous.left === left && previous.top === top ? previous : { left, top })
    }
    measure()
    window.addEventListener('resize', measure)
    return () => { window.removeEventListener('resize', measure) }
  }, [open])

  useEffect(() => {
    if (!open) return
    const document = anchorRef.current?.ownerDocument ?? globalThis.document
    if (document === undefined) return
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : undefined
    const menu = menuRef.current
    if (menu !== null) {
      const first = menu.querySelector<HTMLElement>('[data-menu-autofocus], [role="menuitem"], button, [href], input:not(:disabled)')
      const target = first ?? menu
      if (target === menu) menu.focus()
      else target.focus()
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (menuRef.current === null || event.defaultPrevented) return
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        closeRef.current()
        return
      }
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Home' && event.key !== 'End') return
      const current = items()
      if (current.length === 0) return
      event.preventDefault()
      const active = document.activeElement
      const index = current.indexOf(active as HTMLElement)
      let next: HTMLElement
      if (event.key === 'Home') next = current[0]!
      else if (event.key === 'End') next = current[current.length - 1]!
      else if (event.key === 'ArrowDown') next = current[(index + 1 + current.length) % current.length]!
      else next = current[(index - 1 + current.length) % current.length]!
      next.focus()
    }
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target as Node | null
      if (target === null) return
      if (menuRef.current?.contains(target) === true) return
      if (anchorRef.current?.contains(target) === true) return
      closeRef.current()
    }
    document.addEventListener('keydown', onKeyDown, true)
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => {
      document.removeEventListener('keydown', onKeyDown, true)
      document.removeEventListener('pointerdown', onPointerDown, true)
      const menuElement = menuRef.current
      const focusInside = menuElement !== null && menuElement.contains(document.activeElement)
      const menuUnmounted = menuElement === null
      if ((focusInside || menuUnmounted) && previous !== undefined && previous.isConnected && !isBehindModalLayer(previous)) {
        const active = document.activeElement
        if (active === null || active === document.body || focusInside) focusWithoutRing(previous)
      }
    }
  }, [items, open])

  const bubble = (
    <div
      ref={menuRef}
      role="menu"
      tabIndex={-1}
      data-dsh-bots-menu-surface=""
      className={`dsh-bots-menu-surface${listClassName === undefined ? '' : ` ${listClassName}`}`}
      style={{
        left: position?.left ?? 8,
        top: position?.top ?? 8,
        visibility: position === null ? 'hidden' : 'visible',
      }}
    >
      {children}
    </div>
  )
  return (
    <>
      <span ref={anchorRef} className={`dsh-bots-menu-anchor${className === undefined ? '' : ` ${className}`}`}>{anchor}</span>
      {open && (portal && typeof document !== 'undefined' ? createPortal(bubble, document.body) : bubble)}
    </>
  )
}
