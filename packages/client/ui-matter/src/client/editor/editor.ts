/**
 * Boot a BlockNote editor instance from our A-tier blocks and read its
 * document back as our blocks.
 */

import { BlockNoteEditor } from "@blocknote/core"
import type { OurABlock } from "./contract/types.ts"
import { bnBlocksToOur, ourBlockToBn } from "./mapping/blocks.ts"
import type { BnEditor, BnPartialBlock } from "./mapping/schema.ts"
import { blockNoteSchema } from "./mapping/schema.ts"

/**
 * Create an unmounted BlockNote editor seeded with our blocks.
 * @param blocks - A-tier blocks in document order.
 * @param dictionary - Optional BlockNote UI dictionary; must be provided at creation for placeholders and menus.
 * @returns BlockNote editor instance.
 */
export function bootBodyEditor(blocks: readonly OurABlock[], dictionary?: Record<string, unknown>): BnEditor {
  const initialContent: BnPartialBlock[] = blocks.flatMap(ourBlockToBn)
  return BlockNoteEditor.create({
    schema: blockNoteSchema,
    ...(dictionary === undefined ? {} : { dictionary: dictionary as never }),
    ...(initialContent.length === 0 ? {} : { initialContent: initialContent as never }),
  })
}

/**
 * Read the current BlockNote document back as our A-tier blocks.
 * @param editor - live BlockNote editor.
 * @returns A-tier blocks in document order.
 */
export function readBodyEditor(editor: BnEditor): OurABlock[] {
  return bnBlocksToOur(editor.document as never)
}
