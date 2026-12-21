/**
 * Block-level drag handle for the inline issue editor. Only the drag handle
 * is rendered (the narrow right sidebar has no room for the add button); the
 * menu behavior comes from BlockNote's official DragHandleButton.
 *
 * Dragging is implemented with Pointer Events (pointerdown / pointermove /
 * pointerup) instead of HTML5 drag-and-drop so it also works in embedded web
 * views. The handle's top edge is aligned to the hovered block's top edge with
 * a measured translateY because BlockNote's hard-coded per-block offsets
 * assume taller headings than the DSH prose scale.
 *
 * @module @matter/ui-matter/client/editor/BlockSideMenu
 */

import { DragHandleButton, SideMenu, useBlockNoteEditor } from "@blocknote/react"
import { useEffect, useLayoutEffect, useRef, type PointerEvent as ReactPointerEvent, type ReactElement, type RefObject } from "react"

/** Subset of BlockNote's side-menu extension store used for alignment. */
type SideMenuStore = {
  readonly state?: { readonly block?: { readonly id?: string } } | undefined
  readonly subscribe?: (listener: () => void) => (() => void) | void
}

/** Minimal editor surface needed for pointer-based block reordering. */
type BlockDragEditor = {
  readonly document?: readonly { readonly id: string }[]
  getExtension?: (key: string) => unknown
  moveBlocksUp?: (blockId: string) => void
  moveBlocksDown?: (blockId: string) => void
}

interface ActiveBlockDrag {
  readonly pointerId: number
  readonly startX: number
  readonly startY: number
  readonly sourceId: string
  active: boolean
  targetId: string | null
  placement: "before" | "after" | null
  ghostLine: HTMLElement | null
  dimmed: HTMLElement | null
  dimmedOpacity: string
  cleanup: () => void
}

/** Find the rendered block content element for one top-level block id. */
function blockElementOf(id: string): HTMLElement | null {
  for (const selector of [`.bn-block-content[data-id="${CSS.escape(id)}"]`, `.bn-block[data-id="${CSS.escape(id)}"]`]) {
    const element = document.querySelector<HTMLElement>(selector)
    if (element !== null) return element
  }
  return null
}

/** Resolve the drop target placement for one pointer Y inside the editor. */
function blockDropTargetAt(
  editor: BlockDragEditor,
  clientY: number,
  sourceId: string,
): { readonly id: string; readonly placement: "before" | "after"; readonly rect: DOMRect } | null {
  const blocks = editor.document ?? []
  let last: { readonly id: string; readonly rect: DOMRect } | null = null
  for (const block of blocks) {
    if (block.id === sourceId) continue
    const element = blockElementOf(block.id)
    if (element === null) continue
    const rect = element.getBoundingClientRect()
    if (rect.height <= 0) continue
    last = { id: block.id, rect }
    if (clientY <= rect.bottom) {
      return { id: block.id, placement: clientY < rect.top + rect.height / 2 ? "before" : "after", rect }
    }
  }
  return last === null ? null : { id: last.id, placement: "after", rect: last.rect }
}

/** Apply the source block move after a pointer drop. */
function moveBlockToTarget(
  editor: BlockDragEditor,
  sourceId: string,
  targetId: string,
  placement: "before" | "after",
): void {
  const blocks = editor.document ?? []
  const ids = blocks.map(block => block.id)
  const from = ids.indexOf(sourceId)
  const to = ids.indexOf(targetId)
  if (from < 0 || to < 0 || from === to) return
  if (from < to) {
    const steps = placement === "after" ? to - from : to - from - 1
    for (let index = 0; index < steps; index += 1) editor.moveBlocksDown?.(sourceId)
    return
  }
  const steps = placement === "before" ? from - to : from - to - 1
  for (let index = 0; index < steps; index += 1) editor.moveBlocksUp?.(sourceId)
}

/** Align the side-menu wrapper's top edge with the active block's top edge. */
function useSideMenuAlign(
  editor: { getExtension: (key: string) => unknown },
  holder: RefObject<HTMLDivElement | null>,
): void {
  useLayoutEffect(() => {
    const node = holder.current
    if (node === null) return
    const extension = (editor.getExtension as (key: string) => { readonly store?: SideMenuStore } | undefined)("sideMenu")
    const store = extension?.store
    const align = (): void => {
      const box = node.parentElement
      const id = store?.state?.block?.id
      if (box === null || typeof id !== "string") return
      const selector = `.bn-block-content[data-id="${CSS.escape(id)}"], .bn-block[data-id="${CSS.escape(id)}"]`
      const block = document.querySelector<HTMLElement>(selector)
      if (block === null) return
      const b = block.getBoundingClientRect()
      const m = box.getBoundingClientRect()
      const dy = b.top - m.top
      node.style.transform = Math.abs(dy) < 0.5 ? "" : `translateY(${dy.toFixed(1)}px)`
    }
    align()
    const wrapper = node.parentElement
    const frame = requestAnimationFrame(align)
    const watcher = typeof MutationObserver === "undefined" ? null : new MutationObserver(align)
    if (wrapper !== null) watcher?.observe(wrapper, { attributes: true, attributeFilter: ["style"] })
    const unsubscribe = store?.subscribe?.(align)
    window.addEventListener("resize", align)
    return () => {
      cancelAnimationFrame(frame)
      watcher?.disconnect()
      if (typeof unsubscribe === "function") unsubscribe()
      window.removeEventListener("resize", align)
    }
  }, [editor, holder])
}

/** Pointer-based block drag session attached to the side-menu wrapper. */
function useBlockPointerDrag(
  editor: BlockDragEditor,
  holder: RefObject<HTMLDivElement | null>,
): (event: ReactPointerEvent<HTMLDivElement>) => void {
  const dragRef = useRef<ActiveBlockDrag | null>(null)
  return (event) => {
    const target = event.target
    if (!(target instanceof Element)) return
    const button = target.closest("button")
    if (button === null || event.button !== 0 || dragRef.current !== null) return
    // Drop BlockNote's native HTML5 drag so Pointer Events stay authoritative
    // inside embedded browsers.
    button.draggable = false
    button.removeAttribute("draggable")
    const extension = editor.getExtension?.("sideMenu") as { readonly store?: SideMenuStore } | undefined
    const sourceId = extension?.store?.state?.block?.id
    if (typeof sourceId !== "string" || sourceId === "") return
    const pointerId = event.pointerId
    const startX = event.clientX
    const startY = event.clientY
    const drag: ActiveBlockDrag = {
      pointerId,
      startX,
      startY,
      sourceId,
      active: false,
      targetId: null,
      placement: null,
      ghostLine: null,
      dimmed: null,
      dimmedOpacity: "",
      cleanup: () => undefined,
    }
    const onMove = (move: PointerEvent): void => {
      if (move.pointerId !== pointerId) return
      if (!drag.active) {
        if (Math.hypot(move.clientX - startX, move.clientY - startY) < 5) return
        drag.active = true
        document.body.style.userSelect = "none"
        const sourceElement = blockElementOf(sourceId)
        if (sourceElement !== null) {
          drag.dimmed = sourceElement
          drag.dimmedOpacity = sourceElement.style.opacity
          sourceElement.style.opacity = "0.45"
        }
        const line = document.createElement("div")
        line.setAttribute("data-matter-block-drop-line", "")
        line.style.cssText = [
          "position:fixed",
          "height:2px",
          "border-radius:1px",
          "background:var(--dsw-alias-state-business-primary)",
          "pointer-events:none",
          "z-index:10000",
          "display:none",
        ].join(";")
        document.body.appendChild(line)
        drag.ghostLine = line
      }
      move.preventDefault()
      const targetBlock = blockDropTargetAt(editor, move.clientY, sourceId)
      const line = drag.ghostLine
      if (targetBlock === null || line === null) {
        drag.targetId = null
        drag.placement = null
        if (line !== null) line.style.display = "none"
        return
      }
      drag.targetId = targetBlock.id
      drag.placement = targetBlock.placement
      const host = holder.current?.closest<HTMLElement>(".bn-editor") ?? holder.current
      const hostRect = host?.getBoundingClientRect()
      line.style.display = "block"
      line.style.left = `${String(hostRect?.left ?? targetBlock.rect.left)}px`
      line.style.width = `${String(hostRect?.width ?? targetBlock.rect.width)}px`
      line.style.top = `${String(targetBlock.placement === "before" ? targetBlock.rect.top - 2 : targetBlock.rect.bottom + 2)}px`
    }
    const cleanupInteraction = (): void => {
      window.removeEventListener("pointermove", onMove, true)
      window.removeEventListener("pointerup", onUp, true)
      window.removeEventListener("pointercancel", onCancel, true)
      dragRef.current = null
      drag.ghostLine?.remove()
      drag.ghostLine = null
      if (drag.dimmed !== null) {
        drag.dimmed.style.opacity = drag.dimmedOpacity
        drag.dimmed = null
      }
      document.body.style.removeProperty("user-select")
    }
    const suppressClick = (): void => {
      const blockClick = (click: Event): void => {
        click.preventDefault()
        click.stopPropagation()
        window.removeEventListener("click", blockClick, true)
      }
      window.addEventListener("click", blockClick, true)
      window.setTimeout(() => { window.removeEventListener("click", blockClick, true) }, 80)
    }
    const onUp = (up: PointerEvent): void => {
      if (up.pointerId !== pointerId) return
      const targetId = drag.targetId
      const placement = drag.placement
      const moved = drag.active
      if (moved) up.preventDefault()
      cleanupInteraction()
      if (!moved) return
      suppressClick()
      if (targetId !== null && placement !== null && targetId !== sourceId) {
        moveBlockToTarget(editor, sourceId, targetId, placement)
      }
    }
    const onCancel = (cancel: PointerEvent): void => {
      if (cancel.pointerId !== pointerId) return
      cleanupInteraction()
    }
    window.addEventListener("pointermove", onMove, true)
    window.addEventListener("pointerup", onUp, true)
    window.addEventListener("pointercancel", onCancel, true)
    drag.cleanup = cleanupInteraction
    dragRef.current = drag
  }
}

/**
 * Render the aligned block drag handle.
 * @returns the side-menu element.
 */
export function BlockSideMenu(): ReactElement {
  const editor = useBlockNoteEditor() as unknown as BlockDragEditor
  const holder = useRef<HTMLDivElement | null>(null)
  useSideMenuAlign(editor as { getExtension: (key: string) => unknown }, holder)
  const onPointerDown = useBlockPointerDrag(editor, holder)
  useEffect(() => {
    const node = holder.current
    if (node === null) return
    const sync = (): void => {
      for (const button of node.querySelectorAll<HTMLButtonElement>("button")) {
        if (button.draggable) button.draggable = false
        if (button.hasAttribute("draggable")) button.removeAttribute("draggable")
      }
    }
    sync()
    const watcher = typeof MutationObserver === "undefined" ? null : new MutationObserver(sync)
    watcher?.observe(node, { childList: true, subtree: true, attributes: true, attributeFilter: ["draggable"] })
    return () => { watcher?.disconnect() }
  }, [])
  return (
    <div
      ref={holder}
      className="matter-body-side-menu"
      style={{ display: "flex" }}
      onPointerDown={onPointerDown}
      onDragStartCapture={(event) => {
        // Embedded browsers do not support HTML5 drag-and-drop; pointer drag
        // handles reordering, so cancel the native dragstart path entirely.
        event.preventDefault()
        event.stopPropagation()
      }}
    >
      <SideMenu>
        <DragHandleButton />
      </SideMenu>
    </div>
  )
}
