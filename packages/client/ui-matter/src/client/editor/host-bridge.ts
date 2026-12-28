/**
 * Bridge between the persisted @matter/blocks tree and the BlockNote editor's
 * editable blocks. The host stores block-level `rev` and structured inline
 * nodes; the editor maps the editable subset (paragraph, heading, lists, todo,
 * quote, divider, code, image, table, callout, toggle, issueRef, docRef) with
 * inline styles and links.
 *
 * Unsupported host block types are detected before editing so a save can never
 * silently flatten them. Saving bumps each block's rev and keeps stable ids
 * where the editor preserves them. Tables keep only plain-text cells; merged
 * cells are read back as a rectangular matrix. Callout `tone` stays omitted
 * when the host omitted it. Reference blocks (`issueRef` / `docRef`) keep
 * `ref` and the optional `preview` omission; a reference block whose `ref` is
 * still empty in the editor is an unfilled draft and is dropped on save (the
 * host requires `ref: string(min1)`), so no invalid host document is emitted.
 */

import type { Block, BlockCompatDiagnostic, InlineNode, Mark, StoredBlocksResult } from "@matter/blocks"
import { parseStoredBlocksWithReport, walkBlocks } from "@matter/blocks"
import type { OurABlock, OurRich } from "./contract/types.ts"
import { isOurAType } from "./contract/blocks.ts"
import type { OurMark } from "./contract/marks.ts"

/**
 * Parse a persisted blocksJson payload with compatibility for schema drift.
 *
 * Accepts both the bare `Block[]` and the versioned `{ blocksVersion, blocks }`
 * envelope. A known block keeps its known fields and has unknown ones stripped;
 * an unknown block type is dropped and reported in the diagnostics. Throws on
 * the same invalid structure as the strict schema.
 * @param blocksJson - serialized block tree from getForEditor.
 * @returns validated host blocks and compatibility diagnostics.
 * @throws ZodError or Error when the payload is not a block tree.
 */
export function parseHostBlocksWithReport(blocksJson: string): StoredBlocksResult {
  const raw: unknown = JSON.parse(blocksJson)
  return parseStoredBlocksWithReport(raw)
}

/**
 * Parse a persisted blocksJson payload into host blocks, dropping schema drift
 * that the compat reader tolerates (see {@link parseHostBlocksWithReport}).
 * @param blocksJson - serialized block tree from getForEditor.
 * @returns validated host blocks.
 */
export function parseHostBlocks(blocksJson: string): readonly Block[] {
  return parseHostBlocksWithReport(blocksJson).blocks
}

/**
 * Whether a compat read found schema drift in a stored tree.
 *
 * Any diagnostic (a stripped unknown field, a dropped unknown block, or a newer
 * envelope version) means the stored tree carries content this build cannot
 * write back faithfully, so an editor stays read-only instead of saving over it.
 * @param diagnostics - diagnostics from {@link parseHostBlocksWithReport}.
 * @returns true when the reader tolerated or dropped anything.
 */
export function hasBlockDrift(diagnostics: readonly BlockCompatDiagnostic[]): boolean {
  return diagnostics.length > 0
}

/**
 * Whether every host block belongs to the editable block subset, walking
 * container children recursively (an unsupported child inside a toggle makes
 * the whole tree non-editable).
 * @param blocks - host blocks.
 * @returns true when all blocks (and nested children) can be represented by the editor schema.
 */
export function isEditableHostBlocks(blocks: readonly Block[]): boolean {
  let editable = true
  walkBlocks(blocks, (block) => {
    if (!isOurAType(block.type)) editable = false
  })
  return editable
}

/** Convert a host inline mark to our editor mark; null when unrepresentable. */
function hostMarkToOur(mark: Mark): OurMark | null {
  switch (mark.type) {
    case "bold": return { type: "bold" }
    case "italic": return { type: "italic" }
    case "underline": return { type: "underline" }
    case "strike": return { type: "strikethrough" }
    case "code": return { type: "code" }
    case "color": return { type: "color", value: mark.value }
    default: return null
  }
}

/** Convert our mark back to a host mark; null when the host has no equivalent. */
function ourMarkToHost(mark: OurMark): Mark | null {
  switch (mark.type) {
    case "bold": return { type: "bold" }
    case "italic": return { type: "italic" }
    case "underline": return { type: "underline" }
    case "strikethrough": return { type: "strike" }
    case "code": return { type: "code" }
    case "color": return { type: "color", value: mark.value }
    default: return null
  }
}

/** Member mention link prefix used while a mention is inside the editor. */
const MENTION_PREFIX = "#member/"

/**
 * Convert host inline nodes to our rich-text runs.
 * @param nodes - host inline nodes.
 * @returns editor rich-text runs.
 */
export function hostInlineToOur(nodes: readonly InlineNode[]): readonly OurRich[] {
  const out: OurRich[] = []
  const push = (text: string, marks: readonly OurMark[]): void => {
    if (text === "") return
    out.push({ text, marks })
  }
  const walk = (list: readonly InlineNode[], linkHref?: string): void => {
    for (const node of list) {
      const linkMark: OurMark | undefined = linkHref === undefined ? undefined : { type: "link", href: linkHref }
      if (node.type === "text") {
        const marks = (node.marks ?? []).flatMap((mark) => {
          const converted = hostMarkToOur(mark)
          return converted === null ? [] : [converted]
        })
        push(node.text, linkMark === undefined ? marks : [...marks, linkMark])
      } else if (node.type === "mention") {
        push(`@${node.label}`, [{
          type: "link",
          href: `${MENTION_PREFIX}${encodeURIComponent(node.memberId)}`,
        }])
      } else if (node.type === "link") {
        walk(node.children, node.href)
      } else if (node.type === "code") {
        const marks: OurMark[] = [{ type: "code" }]
        if (linkMark !== undefined) marks.push(linkMark)
        push(node.text, marks)
      } else if (node.type === "hardBreak") {
        push("\n", linkMark === undefined ? [] : [linkMark])
      }
    }
  }
  walk(nodes)
  return out
}

/**
 * Convert our rich-text runs back to host inline nodes.
 * @param richs - editor rich-text runs.
 * @returns host inline nodes.
 */
export function ourRichToHost(richs: readonly OurRich[]): InlineNode[] {
  const out: InlineNode[] = []
  const pushText = (text: string, marks: readonly Mark[]): void => {
    if (text === "") return
    const parts = text.split("\n")
    for (let index = 0; index < parts.length; index += 1) {
      if (index > 0) out.push({ type: "hardBreak" })
      const part = parts[index] ?? ""
      if (part === "") continue
      out.push(marks.length === 0 ? { type: "text", text: part } : { type: "text", text: part, marks })
    }
  }
  for (const rich of richs) {
    const link = rich.marks.find((mark): mark is Extract<OurMark, { type: "link" }> => mark.type === "link")
    const marks = rich.marks.flatMap((mark) => {
      const converted = ourMarkToHost(mark)
      return converted === null ? [] : [converted]
    })
    if (link === undefined) {
      pushText(rich.text, marks)
      continue
    }
    if (link.href.startsWith(MENTION_PREFIX) && marks.length === 0 && rich.text.startsWith("@")) {
      out.push({
        type: "mention",
        memberId: decodeURIComponent(link.href.slice(MENTION_PREFIX.length)),
        label: rich.text.slice(1),
      })
      continue
    }
    out.push({
      type: "link",
      href: link.href,
      children: [{ type: "text", text: rich.text, ...(marks.length === 0 ? {} : { marks }) }],
    })
  }
  return out
}

/** Convert one editable host block to our editor block. */
function hostBlockToOur(block: Block): OurABlock | undefined {
  switch (block.type) {
    case "paragraph":
      return { id: block.id, type: "paragraph", rich: hostInlineToOur(block.inline) }
    case "heading":
      return { id: block.id, type: "heading", rich: hostInlineToOur(block.inline), level: block.level }
    case "todo":
      return { id: block.id, type: "todo", rich: hostInlineToOur(block.inline), checked: block.checked }
    case "quote":
      return { id: block.id, type: "quote", rich: hostInlineToOur(block.inline) }
    case "divider":
      return { id: block.id, type: "divider" }
    case "code":
      return {
        id: block.id,
        type: "code",
        code: block.code,
        ...(block.language === undefined ? {} : { language: block.language }),
      }
    case "image":
      return {
        id: block.id,
        type: "image",
        url: block.url,
        ...(block.caption === undefined ? {} : { caption: block.caption }),
      }
    case "bulletList":
      return { id: block.id, type: "bulletList", items: block.items.map((item) => hostInlineToOur(item)) }
    case "orderedList":
      return {
        id: block.id,
        type: "orderedList",
        items: block.items.map((item) => hostInlineToOur(item)),
        ...(block.start === undefined ? {} : { start: block.start }),
      }
    case "table":
      return { id: block.id, type: "table", rows: block.rows.map((row) => [...row]) }
    case "callout":
      return {
        id: block.id,
        type: "callout",
        rich: hostInlineToOur(block.inline),
        ...(block.tone === undefined ? {} : { tone: block.tone }),
      }
    case "toggle":
      return {
        id: block.id,
        type: "toggle",
        title: block.title,
        children: hostBlocksToOur(block.children),
      }
    case "issueRef":
      return {
        id: block.id,
        type: "issueRef",
        ref: block.ref,
        ...(block.preview === undefined ? {} : { preview: block.preview }),
      }
    case "docRef":
      return {
        id: block.id,
        type: "docRef",
        ref: block.ref,
        ...(block.preview === undefined ? {} : { preview: block.preview }),
      }
    default:
      return undefined
  }
}

/**
 * Convert validated host blocks to editor blocks (call only after the
 * editable-type guard passes).
 * @param blocks - host blocks.
 * @returns editor blocks.
 */
export function hostBlocksToOur(blocks: readonly Block[]): readonly OurABlock[] {
  return blocks.map((block) => {
    const converted = hostBlockToOur(block)
    if (converted === undefined) throw new Error(`unsupported block type: ${block.type}`)
    return converted
  })
}

/**
 * Convert edited blocks back to host blocks, assigning stable ids and bumped
 * per-block revisions against the previous host document.
 * @param blocks - editor blocks.
 * @param previous - host blocks originally loaded into the editor.
 * @returns host blocks ready for updateContent.
 */
export function ourBlocksToHost(blocks: readonly OurABlock[], previous: readonly Block[]): readonly Block[] {
  const previousById = new Map<string, Block>()
  walkBlocks(previous, (block) => { previousById.set(block.id, block) })
  const usedIds = new Set<string>()
  let generated = 0
  const identity = (raw: string): { readonly id: string; readonly rev: number } => {
    const original = raw.trim()
    let id = original
    if (id === "" || usedIds.has(id)) {
      do {
        generated += 1
        id = `block-${Date.now().toString(36)}-${String(generated)}`
      } while (usedIds.has(id) || previousById.has(id))
    }
    usedIds.add(id)
    return { id, rev: (previousById.get(original)?.rev ?? 0) + 1 }
  }
  const convert = (block: OurABlock): Block | undefined => {
    if (block.type === "issueRef" || block.type === "docRef") {
      const ref = block.ref === "" ? preservedRef(block, previousById) : block.ref
      if (ref === undefined) return undefined
      const { id, rev } = identity(block.id)
      return block.preview === undefined
        ? { id, rev, type: block.type, ref }
        : { id, rev, type: block.type, ref, preview: block.preview }
    }
    const { id, rev } = identity(block.id)
    switch (block.type) {
      case "paragraph":
        return { id, rev, type: "paragraph", inline: ourRichToHost(block.rich) }
      case "heading":
        return {
          id, rev, type: "heading",
          level: Math.min(6, Math.max(1, Math.round(block.level))),
          inline: ourRichToHost(block.rich),
        }
      case "bulletList":
        return { id, rev, type: "bulletList", items: block.items.map((item) => ourRichToHost(item)) }
      case "orderedList":
        return {
          id, rev, type: "orderedList",
          items: block.items.map((item) => ourRichToHost(item)),
          ...(block.start === undefined ? {} : { start: Math.max(1, Math.round(block.start)) }),
        }
      case "todo":
        return { id, rev, type: "todo", checked: block.checked, inline: ourRichToHost(block.rich) }
      case "quote":
        return { id, rev, type: "quote", inline: ourRichToHost(block.rich) }
      case "divider":
        return { id, rev, type: "divider" }
      case "code":
        return {
          id, rev, type: "code", code: block.code,
          ...(block.language === undefined || block.language.trim() === "" ? {} : { language: block.language }),
        }
      case "image":
        return {
          id, rev, type: "image", url: block.url,
          ...(block.caption === undefined || block.caption === "" ? {} : { caption: block.caption }),
        }
      case "table":
        return { id, rev, type: "table", rows: block.rows.map((row) => [...row]) }
      case "callout":
        return {
          id, rev, type: "callout",
          inline: ourRichToHost(block.rich),
          ...(block.tone === undefined ? {} : { tone: block.tone }),
        }
      case "toggle":
        return {
          id, rev, type: "toggle", title: block.title,
          children: block.children.map(convert).filter((child): child is Block => child !== undefined),
        }
    }
  }
  // Reference blocks whose ref is still empty (`ref: string(min1)` in the host
  // schema) are unfilled drafts and are omitted from the written host tree; a
  // previously saved ref is kept when the editor cleared it, so editing never
  // emits an invalid host document or silently deletes a stored reference.
  return blocks.map(convert).filter((block): block is Block => block !== undefined)
}

/**
 * Previous ref for a reference block whose editor ref was cleared: undefined
 * when the block is new or the previous block was not the same reference kind.
 * @param block - reference block with an empty editor ref.
 * @param previousById - host blocks loaded into the editor, keyed by id.
 * @returns the previous non-empty ref, or undefined when nothing is preserved.
 */
function preservedRef(block: Extract<OurABlock, { type: "issueRef" | "docRef" }>, previousById: ReadonlyMap<string, Block>): string | undefined {
  const previous = previousById.get(block.id)
  if (previous === undefined || previous.type !== block.type) return undefined
  return previous.ref === "" ? undefined : previous.ref
}
