/**
 * Plain-text-only guard for the editable blocks whose host mapping keeps text
 * only (table cells and toggle titles). The host stores `table.rows` as a
 * string matrix and `toggle.title` as plain text, so any inline mark applied
 * inside a table cell or a toggle title would be silently dropped on save.
 *
 * The guard blocks mark shortcuts (bold/italic/underline/strike/code/color)
 * in those contexts and tells the toolbar to disable the corresponding inline
 * formatting controls. Nothing here changes the host contract.
 *
 * @module @matter/ui-matter/client/editor/plain-text-guard
 */

import type { Extension, BlockNoteEditor } from "@blocknote/core"
import { createExtension } from "@blocknote/core"

/** Loose editor shape used by the extension (the schema is custom). */
type LooseEditor = BlockNoteEditor<any, any, any>

/** Keyboard shortcuts that apply inline marks the host drops in plain-text-only blocks. */
export const PLAIN_TEXT_BLOCKED_SHORTCUTS = [
  "Mod-b", "Mod-B",
  "Mod-i", "Mod-I",
  "Mod-u", "Mod-U",
  "Mod-e", "Mod-E",
  "Mod-Shift-s", "Mod-Shift-S", "Mod-Shift-x", "Mod-Shift-X",
  "Mod-k", "Mod-K",
] as const

/** Modifier letters for those shortcuts (lowercased, plus shift variants). */
const BLOCKED_KEYS = new Set(["b", "i", "u", "e", "s", "x", "k"])

/**
 * Whether a ProseMirror selection sits in a block whose host mapping keeps text
 * only: a table cell (`tableParagraph` chain) or a toggle title (the
 * `toggleListItem` node directly, not its children).
 * @param editor - live editor.
 * @returns true when inline marks should be blocked.
 */
export function selectionIsPlainTextOnly(editor: LooseEditor): boolean {
  const selection = editor.prosemirrorState?.selection
  if (selection === undefined) return false
  const { $from, $to } = selection
  for (const $pos of [$from, $to]) {
    for (let depth = $pos.depth; depth >= 0; depth -= 1) {
      const name = $pos.node(depth).type.name
      if (name === "tableParagraph" || name === "tableCell" || name === "tableHeader") return true
      if (name === "toggleListItem") {
        // The selection's direct parent is the toggle's own inline content
        // (title), not a child block under it.
        const directParent = $pos.parent.type.name
        if (directParent === "toggleListItem") return true
      }
    }
  }
  return false
}

/**
 * Whether a keyboard event is one of the blocked inline-mark shortcuts.
 * @param event - keydown event.
 * @returns true when it would apply an inline mark.
 */
export function isBlockedMarkShortcut(event: KeyboardEvent): boolean {
  if (!event.metaKey && !event.ctrlKey) return false
  if (event.altKey) return false
  const key = event.key.toLowerCase()
  if (!BLOCKED_KEYS.has(key)) return false
  // Ctrl+B/I/U/E are all mark toggles; Ctrl+Shift+S/X are strike variants.
  return true
}

/**
 * BlockNote extension that intercepts inline-mark shortcuts while the selection
 * is inside a table cell or a toggle title. It attaches a capture-phase keydown
 * listener to the editor DOM so it sees the event before ProseMirror/Tiptap
 * keymaps run, and only consumes the event in plain-text-only contexts.
 * @param onBlocked - optional callback invoked when a shortcut is blocked.
 * @returns BlockNote extension factory instance ready for `extensions: [...]`.
 */
export function createPlainTextGuardExtension(onBlocked?: () => void) {
  return createExtension(({ editor }: { readonly editor: LooseEditor }): Extension => ({
    key: "matterPlainTextGuard",
    mount: ({ dom, signal }: { readonly dom: HTMLElement; readonly signal: AbortSignal }) => {
      const guard = (event: KeyboardEvent): void => {
        if (!isBlockedMarkShortcut(event)) return
        if (!selectionIsPlainTextOnly(editor)) return
        event.preventDefault()
        event.stopPropagation()
        event.stopImmediatePropagation()
        onBlocked?.()
      }
      dom.addEventListener("keydown", guard, { capture: true, signal })
    },
  }))()
}
