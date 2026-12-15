/**
 * Block-level drag handle for the inline issue editor. Only the drag handle
 * is rendered (the narrow right sidebar has no room for the add button); the
 * menu and drag behavior come from BlockNote's official DragHandleButton.
 *
 * The handle's vertical center is aligned to the hovered block with a measured
 * translateY because BlockNote's hard-coded per-block offsets assume taller
 * headings than the DSH prose scale.
 *
 * @module @matter/ui-matter/client/editor/BlockSideMenu
 */

import { DragHandleButton, SideMenu, useBlockNoteEditor } from "@blocknote/react"
import { useLayoutEffect, useRef, type ReactElement, type RefObject } from "react"

/** Subset of BlockNote's side-menu extension store used for alignment. */
type SideMenuStore = {
  readonly state?: { readonly block?: { readonly id?: string } } | undefined
  readonly subscribe?: (listener: () => void) => (() => void) | void
}

/** Align the side-menu wrapper's center with the active block's center. */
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
      const dy = b.top + b.height / 2 - (m.top + m.height / 2)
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

/**
 * Render the aligned block drag handle.
 * @returns the side-menu element.
 */
export function BlockSideMenu(): ReactElement {
  const editor = useBlockNoteEditor()
  const holder = useRef<HTMLDivElement | null>(null)
  useSideMenuAlign(editor, holder)
  return (
    <div ref={holder} className="matter-body-side-menu" style={{ display: "flex" }}>
      <SideMenu>
        <DragHandleButton />
      </SideMenu>
    </div>
  )
}
