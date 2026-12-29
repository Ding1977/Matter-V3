/**
 * Matter customisation of BlockNote's built-in `toggleListItem` render frame.
 *
 * - View state: a toggle is open by default; only an explicit collapse writes
 *   `false` to `localStorage` under `toggle-<blockId>`. The state is view-only
 *   and never written to the host document.
 * - A collapsed toggle appends its child count to the title row through the
 *   title block-content wrapper's `data-toggle-count` attribute (styled in ADAPT_19).
 * - The arrow button's `aria-label` reflects the current state (collapse while
 *   open, expand while collapsed).
 * - Enter in the title starts a plain paragraph child (`into-children`) instead
 *   of nesting another toggle item, so the default open state also fixes the
 *   Enter-creates-nested-toggle behaviour.
 *
 * @module @matter/ui-matter/client/editor/toggle-block
 */

import { createToggleFrame, type Block, type BlockKeyboard, type BlockNoteEditor } from "@blocknote/core"
import { toggleLabelsOf } from "./editor-labels.ts"

/** Loose BlockNote block shape used by the frame hooks. */
type LooseBlock = Block<any, any, any>
/** Loose BlockNote editor shape used by the frame hooks. */
type LooseEditor = BlockNoteEditor<any, any, any>

/** Storage key for one toggle's local view state. */
function toggleStorageKey(id: string): string {
  return `toggle-${id}`
}

/**
 * Toggle view state: open by default unless localStorage records an explicit
 * collapse. Storage failures (private mode, disabled storage) fall back to open.
 */
export const matterToggledState = {
  /**
   * Whether the toggle is open.
   * @param block - block carrying the toggle id.
   * @returns true unless localStorage holds `"false"` for this block id.
   */
  get(block: { readonly id: string }): boolean {
    if (typeof window === "undefined") return true
    try {
      return window.localStorage.getItem(toggleStorageKey(block.id)) !== "false"
    } catch (_storageFailure) {
      // Storage blocked (private mode or policy): keep the default open state.
      return true
    }
  },
  /**
   * Persist the toggle view state.
   * @param block - block carrying the toggle id.
   * @param open - whether the toggle is open.
   */
  set(block: { readonly id: string }, open: boolean): void {
    if (typeof window === "undefined") return
    try {
      window.localStorage.setItem(toggleStorageKey(block.id), open ? "true" : "false")
    } catch (_storageFailure) {
      // Storage blocked: the toggle still flips for this session in memory.
    }
  },
}

/**
 * Read the current toggle view state for a block id.
 * @param id - toggle block id.
 * @returns true when open.
 */
export function readToggleOpen(id: string): boolean {
  return matterToggledState.get({ id })
}

/**
 * Keyboard settings for the toggle block derived from the Matter open state.
 * Non-empty Enter in the title starts a plain paragraph child; empty Enter
 * resets to a paragraph; collapsed toggles split like the upstream default.
 * @param block - toggle block being edited.
 * @returns partial BlockNote keyboard settings.
 */
export function matterToggleKeyboard(block: LooseBlock): Partial<BlockKeyboard> {
  const open = matterToggledState.get(block)
  return {
    splitKeepsType: true,
    emptyEnterResets: true,
    enter: open ? "into-children" : "split",
    splitKeepsChildren: !open,
    emptyChildEnter: open ? "stay" : "outdent",
  }
}

/**
 * Render frame for the toggle: upstream frame plus Matter's default-open state,
 * child-count attribute on the title and state-aware arrow label.
 * @param block - toggle block.
 * @param editor - BlockNote editor.
 * @returns frame node view hooks consumed by BlockNote's block container.
 */
export function renderMatterToggleFrame(block: LooseBlock, editor: LooseEditor) {
  const frame = createToggleFrame(block, editor, matterToggledState)
  const button = frame.dom.querySelector<HTMLButtonElement>(".bn-toggle-button")
  const labels = toggleLabelsOf(editor)
  // Child-count suffix lives outside the ProseMirror content slot: mutating
  // nodes inside the slot trips ProseMirror's DOM observer, while nodes in the
  // frame chrome are ignored.
  const count = document.createElement("span")
  count.className = "matter-toggle-count"
  count.setAttribute("aria-hidden", "true")
  frame.dom.append(count)
  let current: LooseBlock = block
  const setAttr = (element: Element, name: string, value: string | null): void => {
    if (value === null) {
      if (element.hasAttribute(name)) element.removeAttribute(name)
    } else if (element.getAttribute(name) !== value) {
      element.setAttribute(name, value)
    }
  }
  const sync = (): void => {
    const open = matterToggledState.get(current)
    const children = current.children.length
    setAttr(frame.dom, "data-toggle-open", open ? "true" : "false")
    if (button !== null) {
      setAttr(button, "aria-label", open ? labels.collapseLabel : labels.expandLabel)
    }
    const text = !open && children > 0
      ? pickCountText(editor, children)
      : ""
    if (count.textContent !== text) count.textContent = text
  }
  const originalUpdate = frame.update
  button?.addEventListener("click", sync)
  sync()
  return {
    dom: frame.dom,
    slot: frame.slot,
    update(updated: LooseBlock): boolean {
      current = updated
      const ok = originalUpdate(updated)
      sync()
      return ok
    },
    destroy(): void {
      button?.removeEventListener("click", sync)
      count.remove()
    },
  }
}

/** Localized collapsed child-count text for the current editor locale. */
function pickCountText(editor: unknown, children: number): string {
  const source = (editor as { readonly dictionary?: { readonly locale?: unknown } } | undefined)?.dictionary?.locale === "zh"
    ? "zh"
    : "en"
  const template = source === "zh" ? "{count} 项" : "{count} items"
  return template.replace("{count}", String(children))
}
