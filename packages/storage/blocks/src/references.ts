/**
 * Pure extraction of content references from a block tree.
 *
 * The extractor is read-only: it never rewrites a block, never resolves a target
 * and never fetches content. A reference keeps the text its author wrote next to
 * the parsed target, so a later projection can still show that text when the
 * target is gone. The extractor depends on the block schemas only and stays free
 * of the Markdown parser, so read-only clients can import it from the root entry.
 *
 * @module @matter/blocks/references
 */

import { parseLinkTarget } from "./markdown-references.ts"
import type { Block, InlineNode } from "./spec.ts"

/** The block-level construct a reference was read from. */
export type ReferenceOrigin = "docRef" | "issueRef" | "link" | "syncedBlock"

/** Where a reference points after parsing the author's target text. */
export type ReferenceTarget =
  | { readonly kind: "doc"; readonly ref: string }
  | { readonly kind: "issue"; readonly ref: string }
  | { readonly kind: "url"; readonly ref: string }
  | { readonly kind: "synced"; readonly ref: string }

/** One reference found in a block tree. */
export interface ExtractedReference {
  /** Block that carries the reference. */
  readonly blockId: string
  /** Type of that block. */
  readonly blockType: string
  /** Which block-level construct produced the reference. */
  readonly origin: ReferenceOrigin
  /** Text the author wrote: the `ref` of a reference block, or a link's label. */
  readonly authorText: string
  /** Parsed target, kept separate from {@link authorText}. */
  readonly target: ReferenceTarget
  /** Fragment of an inline link without `#`, or `""`. */
  readonly anchor: string
  /** Ids of the containers from the root down to the reference block's parent. */
  readonly path: readonly string[]
  /** Plain text of the block that carries the reference. */
  readonly snippet: string
}

/** Maximum snippet length in characters. */
const SNIPPET_LIMIT = 280

/**
 * Flatten inline rich text to plain text.
 * @param inline - inline nodes.
 * @returns plain text; hard breaks become newlines.
 */
export function inlinePlainText(inline: readonly InlineNode[]): string {
  let out = ""
  for (const node of inline) {
    switch (node.type) {
      case "text": out += node.text; break
      case "mention": out += `@${node.label}`; break
      case "code": out += node.text; break
      case "link": out += inlinePlainText(node.children); break
      case "hardBreak": out += "\n"; break
    }
  }
  return out
}

/**
 * Parse a `matter://` URL into a reference target.
 * @param href - URL an author wrote.
 * @returns the target, or `undefined` for a non-reference URL.
 */
export function parseMatterReference(href: string): ReferenceTarget | undefined {
  const match = /^matter:\/\/(doc|issue)\/([^/?#]+)(?:[?#](.*))?$/.exec(href)
  if (match === null) return undefined
  const kind = match[1] === "doc" ? "doc" : "issue"
  return { kind, ref: decodeURIComponent(match[2] ?? "") }
}

/**
 * Extract every content reference from a block tree in document order.
 *
 * Reference blocks (`docRef`, `issueRef`) and `syncedBlock` contribute themselves;
 * `link` inline nodes contribute from every text-bearing block and list item,
 * including nested containers. An inline link is classified like a Markdown
 * destination: `matter://doc/…` and `matter://issue/…` become managed targets and
 * any other absolute URL becomes a `url`. In-page anchors (`#…`) and relative
 * paths are not references and are skipped. A `syncedBlock` is reported as a
 * reference only — its children are still walked so references written inside it
 * are found, but nothing here grants or implies editability.
 *
 * @param blocks - tree roots.
 * @returns references in depth-first order; the input is not modified.
 */
export function extractBlockReferences(blocks: readonly Block[]): readonly ExtractedReference[] {
  const found: ExtractedReference[] = []
  const visit = (list: readonly Block[], path: readonly string[]): void => {
    for (const block of list) {
      const own = [...path, block.id]
      switch (block.type) {
        case "docRef":
          found.push({
            blockId: block.id, blockType: block.type, origin: "docRef",
            authorText: block.ref, target: { kind: "doc", ref: block.ref },
            anchor: "", path, snippet: clip(block.ref),
          })
          break
        case "issueRef":
          found.push({
            blockId: block.id, blockType: block.type, origin: "issueRef",
            authorText: block.ref, target: { kind: "issue", ref: block.ref },
            anchor: "", path, snippet: clip(block.ref),
          })
          break
        case "syncedBlock":
          found.push({
            blockId: block.id, blockType: block.type, origin: "syncedBlock",
            authorText: block.ref, target: { kind: "synced", ref: block.ref },
            anchor: "", path, snippet: clip(block.ref),
          })
          break
        default: {
          const texts = inlineTextsOf(block)
          for (const inline of texts) {
            const snippet = clip(inlinePlainText(inline))
            collectLinks(inline, block, path, snippet, found)
          }
          break
        }
      }
      if (isContainerBlock(block)) visit(block.children, own)
    }
  }
  visit(blocks, [])
  return found
}

/** Text runs carried by one block, each list item a separate snippet scope. */
function inlineTextsOf(block: Block): readonly (readonly InlineNode[])[] {
  switch (block.type) {
    case "paragraph":
    case "heading":
    case "todo":
    case "quote":
    case "callout":
      return [block.inline]
    case "bulletList":
    case "orderedList":
      return block.items
    default:
      return []
  }
}

function isContainerBlock(block: Block): block is Extract<Block, { readonly children: readonly Block[] }> {
  return block.type === "columns" || block.type === "toggle" || block.type === "syncedBlock"
}

function collectLinks(
  inline: readonly InlineNode[],
  block: Block,
  path: readonly string[],
  snippet: string,
  found: ExtractedReference[],
): void {
  for (const node of inline) {
    if (node.type !== "link") continue
    const label = clip(inlinePlainText(node.children))
    const hash = node.href.indexOf("#")
    const anchor = hash < 0 ? "" : node.href.slice(hash + 1)
    // Only absolute destinations are references: in-page anchors stay in the
    // page and relative paths stay in their repository.
    const target = parseLinkTarget(node.href)
    if (target.kind === "anchor" || target.kind === "repo") continue
    found.push({
      blockId: block.id, blockType: block.type, origin: "link",
      authorText: label === "" ? clip(node.href) : label,
      target, anchor, path, snippet,
    })
    collectLinks(node.children, block, path, snippet, found)
  }
}

function clip(text: string): string {
  return text.length <= SNIPPET_LIMIT ? text : `${text.slice(0, SNIPPET_LIMIT - 1)}…`
}
