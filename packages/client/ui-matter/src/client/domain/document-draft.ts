/**
 * Draft rules for the full-page document create flow: when a draft counts as
 * real content and how its first create request is shaped.
 *
 * Blank means the title is empty and the block tree contains only empty
 * paragraphs or empty lists. Anything else (text, heading text, divider, image,
 * non-empty code, or an unknown block type) counts as content so a save never
 * silently drops user input.
 *
 * @module @matter/ui-matter/client/domain/document-draft
 */

import type { Block, InlineNode } from "@matter/blocks"
import { parseStoredBlocksWithReport } from "@matter/blocks"

/** Plain text of a list of host inline nodes. */
function inlineText(nodes: readonly InlineNode[]): string {
  let text = ""
  for (const node of nodes) {
    if (node.type === "text" || node.type === "code") text += node.text
    else if (node.type === "mention") text += node.label
    else if (node.type === "link") text += inlineText(node.children)
  }
  return text
}

/** Whether one host block carries real content. */
function blockHasContent(block: Block): boolean {
  switch (block.type) {
    case "paragraph":
    case "heading":
    case "quote":
    case "todo":
      return inlineText(block.inline).trim() !== ""
    case "bulletList":
    case "orderedList":
      return block.items.some((item) => inlineText(item).trim() !== "")
    case "code":
      return block.code.trim() !== ""
    case "image":
      return block.url.trim() !== ""
    case "divider":
      return true
    default:
      return true
  }
}

/**
 * Whether a serialized host block tree is blank.
 * @param blocksJson - serialized blocks; missing or unparsable data is blank only when empty.
 * @returns true when no block carries content.
 */
export function isBlankDocumentBlocks(blocksJson: string | undefined): boolean {
  if (blocksJson === undefined || blocksJson.trim() === "") return true
  let blocks: readonly Block[]
  try {
    const result = parseStoredBlocksWithReport(JSON.parse(blocksJson))
    // A dropped unknown block is still stored content: never treat it as blank.
    if (result.diagnostics.some(diagnostic => diagnostic.kind === "unknown-type")) return false
    blocks = result.blocks
  } catch {
    return false
  }
  return !blocks.some(blockHasContent)
}

/**
 * Whether the draft has any actual content: a non-empty title or body.
 * @param title - draft title.
 * @param blocksJson - serialized draft body blocks.
 * @returns true when the draft should be saved.
 */
export function hasDocumentDraftContent(title: string, blocksJson: string | undefined): boolean {
  return title.trim() !== "" || !isBlankDocumentBlocks(blocksJson)
}
