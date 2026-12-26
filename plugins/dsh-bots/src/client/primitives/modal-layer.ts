/**
 * Modal/drawer keyboard ownership and focus restoration for the sidebar.
 *
 * Structural equivalent of DSH ui-primitives `useModalLayer` (no client
 * package import): top-layer Escape closes, Tab wraps inside the drawer,
 * initial focus uses `data-modal-autofocus`, and focus returns after close.
 */
import { useLayoutEffect, useRef } from 'react'
import type { RefObject } from 'react'
import { focusWithoutRing } from './platform.ts'

/** Menu popups that own traversal while containing focus. */
const MENU_SELECTOR = '[data-dsh-bots-menu-surface], [role="menu"]'

/** Foreground surfaces whose document order decides shortcut ownership. */
const MODAL_SELECTOR = `[role="dialog"][aria-modal="true"], ${MENU_SELECTOR}`

const FOCUSABLE = 'button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), a[href], [tabindex="0"]'

interface Layer {
  readonly element: HTMLElement
  readonly close: () => void
}

const layers = new WeakMap<Document, Layer[]>()

/** Whether an anchor sits behind the current foreground modal. */
export function isBehindModal(anchor: HTMLElement | null): boolean {
  if (anchor === null) return false
  const top = layers.get(anchor.ownerDocument)?.at(-1)
  return top !== undefined && !top.element.contains(anchor)
}

/** Ask the top registered layer to close (used by tests and internal controls). */
export function closeTopModal(document: Document): void {
  const top = layers.get(document)?.at(-1)
  if (top === undefined) return
  const foreground = [...document.querySelectorAll(MODAL_SELECTOR)].at(-1)
  if (foreground === top.element) top.close()
}

/**
 * Give only the top modal Escape and Tab ownership, then restore its previous focus.
 * @param dialog - mounted dialog/drawer element.
 * @param open - whether this layer is active.
 * @param onClose - top-layer Escape or application close action.
 */
export function useModalLayer(dialog: RefObject<HTMLElement | null>, open: boolean, onClose: () => void): void {
  const close = useRef(onClose)
  const pendingRestore = useRef<HTMLElement | undefined>(undefined)
  close.current = onClose
  useLayoutEffect(() => {
    const target = pendingRestore.current
    pendingRestore.current = undefined
    const element = dialog.current
    if (!open && element?.contains(element.ownerDocument.activeElement)
      && target?.isConnected && !target.closest('[inert], [hidden]') && !isBehindModal(target)) {
      focusWithoutRing(target, { preventScroll: true })
    }
    if (!open || element === null) return
    const document = element.ownerDocument
    const previous = document.activeElement
    const stack = layers.get(document) ?? []
    layers.set(document, stack)
    const layer: Layer = { element, close: () => { close.current() } }
    stack.push(layer)
    const initial = element.querySelector<HTMLElement>('[data-modal-autofocus]')
      ?? element.querySelector<HTMLElement>(FOCUSABLE) ?? element
    if (!element.contains(document.activeElement)) focusWithoutRing(initial)
    const keydown = (event: KeyboardEvent): void => {
      if (stack.at(-1) !== layer || event.defaultPrevented || event.isComposing
        || event.ctrlKey || event.altKey || event.metaKey) return
      if (event.key === 'Escape' && !event.shiftKey) {
        event.preventDefault()
        if (!event.repeat) close.current()
        return
      }
      if (event.key !== 'Tab') return
      if (document.activeElement?.closest(MENU_SELECTOR) != null) return
      const items = [...element.querySelectorAll<HTMLElement>(FOCUSABLE)]
        .filter(item => !item.closest('[inert], [hidden]'))
      const first = items[0] ?? element
      const last = items.at(-1) ?? element
      const atEdge = event.shiftKey ? document.activeElement === first : document.activeElement === last
      if (document.activeElement === element || !element.contains(document.activeElement) || atEdge) {
        event.preventDefault()
        ;(event.shiftKey ? last : first).focus()
      }
    }
    document.addEventListener('keydown', keydown)
    return () => {
      const wasTop = stack.at(-1) === layer
      stack.splice(stack.indexOf(layer), 1)
      document.removeEventListener('keydown', keydown)
      if (stack.length === 0) layers.delete(document)
      if (wasTop) {
        const restore = previous instanceof HTMLElement && previous.isConnected ? previous : stack.at(-1)?.element
        if (restore !== undefined) {
          pendingRestore.current = restore
          focusWithoutRing(restore)
        }
      }
    }
  }, [dialog, open])
}
