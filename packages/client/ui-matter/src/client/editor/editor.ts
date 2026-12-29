/**
 * Boot a BlockNote editor instance from our editable blocks and read its
 * document back as our blocks.
 */

import { BlockNoteEditor } from "@blocknote/core"
import type { OurABlock } from "./contract/types.ts"
import { createPlainTextGuardExtension } from "./plain-text-guard.ts"
import { bnBlocksToOur, ourBlockToBn } from "./mapping/blocks.ts"
import type { BnEditor, BnPartialBlock } from "./mapping/schema.ts"
import { blockNoteSchema } from "./mapping/schema.ts"

/**
 * Table features the Matter host cannot represent: merged/split cells (host
 * rows are a plain string matrix) and cell colors/header toggles. Kept false
 * explicitly so the merge button and cell menu stay off while row/column
 * handles remain available.
 */
export const MATTER_TABLE_SETTINGS = {
  splitCells: false,
  cellBackgroundColor: false,
  cellTextColor: false,
  headers: false,
} as const

/**
 * Create an unmounted BlockNote editor seeded with our blocks.
 * @param blocks - editable blocks in document order.
 * @param dictionary - Optional BlockNote UI dictionary; must be provided at creation for placeholders and menus.
 * @returns BlockNote editor instance.
 */
export function bootBodyEditor(blocks: readonly OurABlock[], dictionary?: Record<string, unknown>): BnEditor {
  const initialContent: BnPartialBlock[] = blocks.flatMap(ourBlockToBn)
  return BlockNoteEditor.create({
    schema: blockNoteSchema,
    tables: MATTER_TABLE_SETTINGS,
    extensions: [createPlainTextGuardExtension()],
    ...(dictionary === undefined ? {} : { dictionary: dictionary as never }),
    ...(initialContent.length === 0 ? {} : { initialContent: initialContent as never }),
  })
}

/**
 * Read the current BlockNote document back as our editable blocks.
 * @param editor - live BlockNote editor.
 * @returns editable blocks in document order.
 */
export function readBodyEditor(editor: BnEditor): OurABlock[] {
  return bnBlocksToOur(editor.document as never)
}
