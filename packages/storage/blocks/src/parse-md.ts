/**
 * Markdown → block tree.
 *
 * This is the server-side write path for content written as Markdown by an
 * agent, an editor import, or an external tool. It accepts the Markdown subset
 * {@link exportMarkdown} emits, so an exported document parses back to the same
 * block types, and rejects the remaining constructs with a typed failure that
 * names the construct rather than lowering it to a paragraph.
 *
 * Container blocks (`toggle`, `syncedBlock`) and block-level `$$` math are
 * matched on source lines before the remaining prose chunks go through `mdast`:
 * `<details>` and `<!-- synced from ... -->` carry children by indentation, and
 * `mdast` reads raw HTML as an opaque node rather than nested Markdown.
 *
 * Kept on the `./parse-md` subpath so a browser bundle that only reads blocks
 * never loads the `mdast` toolchain.
 *
 * @module @matter/blocks/parse-md
 */

import { fromMarkdown } from "mdast-util-from-markdown"
import { gfmFromMarkdown } from "mdast-util-gfm"
import { gfm } from "micromark-extension-gfm"
import { BlockError } from "./errors.ts"
import { BLOCK_TYPES, type Block, type InlineNode, type Mark, type RichText } from "./spec.ts"

/** Options for {@link parseMarkdown}. */
export interface ParseMarkdownOptions {
  /** Allocates ids for blocks that carry no `<!--bk:...-->` comment. */
  readonly createBlockId?: () => string
  /** Resolves a bare `@handle` to a member id; without it a bare handle is rejected. */
  readonly resolveMention?: (handle: string) => string | undefined
}

const GFM = { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] }

/** One container indent unit, matching `exportMarkdown`. */
const INDENT_UNIT = "  "

/** An id comment line. */
const ID_COMMENT = /^<!--bk:([^:>]+)(?::([A-Za-z]+))?-->$/

/** The synced-block marker emitted by `exportMarkdown`. */
const SYNCED_COMMENT = /^<!-- synced from matter:\/\/block\/(.+?) -->$/

/** A `<details>` opener line. */
const DETAILS_OPEN = /^<details(?:\s|>)/

/** GitHub alert kinds mapped onto the callout tone vocabulary. */
const ALERT_TONES: Readonly<Record<string, "info" | "warn" | "success" | "error">> = {
  NOTE: "info",
  TIP: "success",
  WARNING: "warn",
  CAUTION: "error",
}

// Node types are derived from the parser's own return type so this module never
// imports the types-only `mdast` package directly.
type MdRoot = ReturnType<typeof fromMarkdown>
type MdNode = MdRoot["children"][number]
type MdHeading = Extract<MdNode, { type: "heading" }>
type MdParagraph = Extract<MdNode, { type: "paragraph" }>
type MdList = Extract<MdNode, { type: "list" }>
type MdListItem = MdList["children"][number]
type MdBlockquote = Extract<MdNode, { type: "blockquote" }>
type MdCode = Extract<MdNode, { type: "code" }>
type MdTable = Extract<MdNode, { type: "table" }>
type MdHtml = Extract<MdNode, { type: "html" }>
type MdPhrasing = MdParagraph["children"][number]
type MdText = Extract<MdPhrasing, { type: "text" }>
type MdLink = Extract<MdPhrasing, { type: "link" }>
type MdImage = Extract<MdPhrasing, { type: "image" }>
type MdInlineCode = Extract<MdPhrasing, { type: "inlineCode" }>

/** Comment payload declaring the next block's id and type. */
interface IdComment {
  readonly id: string
  readonly type?: string
}

/** A fenced-code delimiter tracked while scanning lines. */
interface FenceMarker {
  readonly char: "`" | "~"
  readonly length: number
}

/**
 * Parse Markdown into a block tree.
 *
 * The result is normalized: list markers, setext headings, and indented code
 * become their canonical forms, and a loose list splits back into one block per
 * item. Exporting the result reproduces the canonical Markdown, not necessarily
 * the input bytes. Markdown produced by `exportMarkdown` parses back to the
 * same block types, including callouts, toggles, math, synced blocks, and
 * `matter://view|asset|template` references.
 * @param markdown - Markdown text.
 * @param options - id allocator and mention resolver.
 * @returns the parsed blocks.
 * @throws BlockError `validation/unsupported-markdown` or `validation/unresolved-mention`.
 */
export function parseMarkdown(markdown: string, options: ParseMarkdownOptions = {}): Block[] {
  const createBlockId = options.createBlockId ?? (() => crypto.randomUUID())
  return parseFlow(markdown.split(/\r?\n/), options, createBlockId, 0)
}

/**
 * Parse one nesting level of source lines.
 * @param lines - source lines, still carrying their container indentation.
 * @param options - mention resolver.
 * @param createBlockId - id allocator.
 * @param depth - current container depth.
 * @returns blocks at this level.
 */
function parseFlow(
  lines: readonly string[],
  options: ParseMarkdownOptions,
  createBlockId: () => string,
  depth: number,
): Block[] {
  const blocks: Block[] = []
  let pending: IdComment | undefined
  let index = 0
  while (index < lines.length) {
    const raw = lines[index] ?? ""
    const line = stripDepth(raw, depth)
    const trimmed = line.trim()
    if (trimmed === "") {
      index += 1
      continue
    }
    const comment = idCommentFromText(trimmed)
    if (comment !== undefined) {
      if (pending !== undefined) reject("block-id-comment", "two id comments precede one block")
      pending = comment
      index += 1
      continue
    }
    const declared = pending
    pending = undefined
    const synced = SYNCED_COMMENT.exec(trimmed)
    if (synced !== null) {
      const result = syncedBlockOf(lines, index, synced[1] ?? "", declared, options, createBlockId, depth)
      blocks.push(result.block)
      index = result.next
      continue
    }
    if (DETAILS_OPEN.test(trimmed)) {
      const result = toggleOf(lines, index, declared, options, createBlockId, depth)
      blocks.push(result.block)
      index = result.next
      continue
    }
    if (trimmed === "$$") {
      const result = mathOf(lines, index, declared, createBlockId)
      blocks.push(result.block)
      index = result.next
      continue
    }
    const prose = collectProse(lines, index, depth)
    blocks.push(...parseProse(prose.lines, declared, options, createBlockId))
    index = prose.next
  }
  if (pending !== undefined) reject("block-id-comment", `id comment for ${pending.id} has no block after it`)
  return blocks
}

/**
 * Collect prose lines up to the next block construct, leaving code fences intact.
 * @param lines - source lines at this depth.
 * @param start - first line index.
 * @param depth - current container depth.
 * @returns the de-indented prose lines and the next line index.
 */
function collectProse(lines: readonly string[], start: number, depth: number): { readonly lines: string[]; readonly next: number } {
  const collected: string[] = []
  let fence: FenceMarker | undefined
  let index = start
  while (index < lines.length) {
    const raw = lines[index] ?? ""
    if (fence === undefined) {
      const line = stripDepth(raw, depth)
      if (startsConstruct(line.trim())) break
      const opening = fenceOpener(line.trim())
      if (opening !== undefined) fence = opening
      collected.push(line)
    } else {
      collected.push(raw)
      if (closesFence(raw, fence)) fence = undefined
    }
    index += 1
  }
  return { lines: collected, next: index }
}

/**
 * Whether a trimmed line starts a construct handled before `mdast`.
 * @param trimmed - trimmed line text.
 * @returns `true` for id comments, synced markers, `<details>`, and `$$`.
 */
function startsConstruct(trimmed: string): boolean {
  return ID_COMMENT.test(trimmed)
    || SYNCED_COMMENT.test(trimmed)
    || DETAILS_OPEN.test(trimmed)
    || trimmed === "$$"
}

/**
 * Parse prose lines through `mdast`, applying a preceding id comment to the first block.
 * @param textLines - de-indented source lines.
 * @param declared - id comment that precedes this prose.
 * @param options - mention resolver.
 * @param createBlockId - id allocator.
 * @returns parsed blocks.
 */
function parseProse(
  textLines: readonly string[],
  declared: IdComment | undefined,
  options: ParseMarkdownOptions,
  createBlockId: () => string,
): Block[] {
  if (textLines.length === 0) {
    if (declared !== undefined) reject("block-id-comment", `id comment for ${declared.id} has no block after it`)
    return []
  }
  const root = fromMarkdown(textLines.join("\n"), GFM)
  return blocksOfNodes(root.children, declared, createBlockId, options)
}

/**
 * Convert top-level mdast nodes, applying a preceding id comment to the first block.
 * @param nodes - mdast top-level nodes.
 * @param declared - id comment preceding the first node.
 * @param createBlockId - id allocator.
 * @param options - mention resolver.
 * @returns parsed blocks.
 */
function blocksOfNodes(
  nodes: readonly MdNode[],
  declared: IdComment | undefined,
  createBlockId: () => string,
  options: ParseMarkdownOptions,
): Block[] {
  const blocks: Block[] = []
  let pending: IdComment | undefined = declared
  for (const node of nodes) {
    if (node.type === "html") {
      const comment = idCommentFromText(node.value)
      if (comment !== undefined) {
        if (pending !== undefined) reject("block-id-comment", "two id comments precede one block")
        pending = comment
        continue
      }
    }
    const visible = pending
    pending = undefined
    blocks.push(...blockOf(node, visible, createBlockId, options))
  }
  if (pending !== undefined) reject("block-id-comment", `id comment for ${pending.id} has no block after it`)
  return blocks
}

/**
 * Parse a synced-block comment and its indented children.
 * @param lines - source lines at this depth.
 * @param start - line index of the synced comment.
 * @param ref - referenced block id.
 * @param declared - id comment that precedes the marker.
 * @param options - mention resolver.
 * @param createBlockId - id allocator.
 * @param depth - current container depth.
 * @returns the block and next line index.
 */
function syncedBlockOf(
  lines: readonly string[],
  start: number,
  ref: string,
  declared: IdComment | undefined,
  options: ParseMarkdownOptions,
  createBlockId: () => string,
  depth: number,
): { readonly block: Block; readonly next: number } {
  if (ref === "") reject("syncedBlock", "synced comment carries no block reference")
  assertDeclared(declared?.type, "syncedBlock", "synced comment")
  const children = takeIndentedChildren(lines, start + 1, depth)
  return {
    block: {
      id: declared?.id ?? createBlockId(),
      rev: 1,
      type: "syncedBlock",
      ref,
      children: parseFlow(children.lines, options, createBlockId, depth + 1),
    },
    next: children.next,
  }
}

/**
 * Take the indented child lines that follow a synced-block marker.
 *
 * Children exported at `depth + 1` begin with one more indent unit. Fence and
 * math bodies are part of the child even though the exporter leaves them
 * unindented, so scanning tracks those regions until they close.
 * @param lines - source lines at this depth.
 * @param start - first candidate line index.
 * @param depth - current container depth.
 * @returns the raw child lines and the next line index.
 */
function takeIndentedChildren(
  lines: readonly string[],
  start: number,
  depth: number,
): { readonly lines: string[]; readonly next: number } {
  const prefix = INDENT_UNIT.repeat(depth + 1)
  const collected: string[] = []
  let fence: FenceMarker | undefined
  let math = false
  let index = start
  while (index < lines.length) {
    const raw = lines[index] ?? ""
    const trimmed = raw.trim()
    if (fence !== undefined) {
      collected.push(raw)
      if (closesFence(raw, fence)) fence = undefined
      index += 1
      continue
    }
    if (math) {
      collected.push(raw)
      if (trimmed === "$$") math = false
      index += 1
      continue
    }
    if (trimmed === "") {
      if (!nextIsIndented(lines, index + 1, prefix)) break
      collected.push(raw)
      index += 1
      continue
    }
    if (!raw.startsWith(prefix)) break
    const opening = fenceOpener(trimmed)
    if (opening !== undefined) fence = opening
    else if (trimmed === "$$") math = true
    collected.push(raw)
    index += 1
  }
  return { lines: collected, next: index }
}

/**
 * Whether the next non-blank line at or after `start` carries the child indent.
 * @param lines - source lines.
 * @param start - starting index.
 * @param prefix - indent prefix expected for children.
 * @returns `true` when a child line follows the blank run.
 */
function nextIsIndented(lines: readonly string[], start: number, prefix: string): boolean {
  for (let index = start; index < lines.length; index += 1) {
    const line = lines[index] ?? ""
    if (line.trim() === "") continue
    return line.startsWith(prefix)
  }
  return false
}

/**
 * Parse a `<details>` toggle and its children.
 * @param lines - source lines at this depth.
 * @param start - line index of the `<details>` opener.
 * @param declared - id comment that precedes the opener.
 * @param options - mention resolver.
 * @param createBlockId - id allocator.
 * @param depth - current container depth.
 * @returns the toggle block and next line index.
 */
function toggleOf(
  lines: readonly string[],
  start: number,
  declared: IdComment | undefined,
  options: ParseMarkdownOptions,
  createBlockId: () => string,
  depth: number,
): { readonly block: Block; readonly next: number } {
  const opener = stripDepth(lines[start] ?? "", depth)
  let title = summaryTitle(opener)
  let index = start + 1
  if (title === undefined) {
    while (index < lines.length && (lines[index] ?? "").trim() === "") index += 1
    const candidate = lines[index]?.trim() ?? ""
    title = summaryTitle(candidate)
    if (title === undefined) reject("toggle", "a <details> toggle must start with a <summary> title")
    index += 1
  }
  const inner: string[] = []
  let nesting = 1
  let fence: FenceMarker | undefined
  let math = false
  let closed = false
  while (index < lines.length) {
    const raw = lines[index] ?? ""
    const trimmed = raw.trim()
    if (fence !== undefined) {
      inner.push(raw)
      if (closesFence(raw, fence)) fence = undefined
      index += 1
      continue
    }
    if (math) {
      inner.push(raw)
      if (trimmed === "$$") math = false
      index += 1
      continue
    }
    if (DETAILS_OPEN.test(trimmed)) {
      nesting += 1
      inner.push(raw)
      index += 1
      continue
    }
    if (trimmed === "</details>") {
      nesting -= 1
      index += 1
      if (nesting === 0) {
        closed = true
        break
      }
      inner.push(raw)
      continue
    }
    const opening = fenceOpener(trimmed)
    if (opening !== undefined) fence = opening
    else if (trimmed === "$$") math = true
    inner.push(raw)
    index += 1
  }
  if (!closed) reject("toggle", "a <details> toggle has no closing </details>")
  assertDeclared(declared?.type, "toggle", "<details>")
  return {
    block: {
      id: declared?.id ?? createBlockId(),
      rev: 1,
      type: "toggle",
      title,
      children: parseFlow(inner, options, createBlockId, depth + 1),
    },
    next: index,
  }
}

/**
 * Read the title out of a `<summary>...</summary>` run.
 * @param text - line or fragment holding the element.
 * @returns the title, or `undefined` when absent.
 */
function summaryTitle(text: string): string | undefined {
  const match = /<summary>(.*?)<\/summary>/.exec(text)
  return match === null ? undefined : (match[1] ?? "")
}

/**
 * Parse a block-level `$$` math block.
 * @param lines - source lines at this depth.
 * @param start - line index of the opening `$$`.
 * @param declared - id comment that precedes the block.
 * @returns the math block and next line index.
 */
function mathOf(
  lines: readonly string[],
  start: number,
  declared: IdComment | undefined,
  createBlockId: () => string,
): { readonly block: Block; readonly next: number } {
  const tex: string[] = []
  let index = start + 1
  let closed = false
  while (index < lines.length) {
    if ((lines[index] ?? "").trim() === "$$") {
      closed = true
      index += 1
      break
    }
    tex.push(lines[index] ?? "")
    index += 1
  }
  if (!closed) reject("math", "a $$ math block has no closing $$")
  assertDeclared(declared?.type, "math", "math")
  return {
    block: { id: declared?.id ?? createBlockId(), rev: 1, type: "math", tex: tex.join("\n") },
    next: index,
  }
}

/**
 * Remove the container indent unit for one depth.
 * @param line - raw source line.
 * @param depth - container depth.
 * @returns the line without its leading indent for this depth.
 */
function stripDepth(line: string, depth: number): string {
  if (depth === 0) return line
  const prefix = INDENT_UNIT.repeat(depth)
  return line.startsWith(prefix) ? line.slice(prefix.length) : line
}

/**
 * Detect an opening code fence.
 * @param trimmed - trimmed line text.
 * @returns the fence marker, or `undefined`.
 */
function fenceOpener(trimmed: string): FenceMarker | undefined {
  const match = /^(`{3,}|~{3,})/.exec(trimmed)
  if (match === null) return undefined
  const marker = match[1] ?? ""
  return { char: marker[0] === "~" ? "~" : "`", length: marker.length }
}

/**
 * Whether a line closes the given code fence.
 * @param line - raw source line.
 * @param fence - open fence marker.
 * @returns `true` when the line is a closing delimiter no shorter than the opener.
 */
function closesFence(line: string, fence: FenceMarker): boolean {
  const trimmed = line.trim()
  if (trimmed === "") return false
  let count = 0
  while (trimmed[count] === fence.char) count += 1
  return count >= fence.length && count === trimmed.length
}

/**
 * Convert one top-level node into blocks.
 * @param node - mdast node.
 * @param declared - id comment that precedes this node.
 * @param createBlockId - id allocator.
 * @param options - mention resolver.
 * @returns one or more blocks.
 */
function blockOf(
  node: MdNode,
  declared: IdComment | undefined,
  createBlockId: () => string,
  options: ParseMarkdownOptions,
): Block[] {
  const id = declared?.id ?? createBlockId()
  const type = declared?.type
  switch (node.type) {
    case "heading":
      return [headingOf(node, id, type, options)]
    case "paragraph":
      return [paragraphOf(node, id, type, options)]
    case "list":
      return listOf(node, id, type, createBlockId, options)
    case "blockquote":
      return [quoteOf(node, id, type, options)]
    case "thematicBreak":
      assertDeclared(type, "divider", "thematicBreak")
      return [{ id, rev: 1, type: "divider" }]
    case "code":
      return [codeOf(node, id, type)]
    case "table":
      assertDeclared(type, "table", "table")
      return [tableOf(node, id)]
    case "html":
      return [htmlOf(node, id, type)]
    default:
      reject(node.type, `unsupported top-level markdown node ${node.type}`)
  }
}

/**
 * Parse a heading.
 * @param node - heading node.
 * @param id - block id.
 * @returns heading block.
 */
function headingOf(node: MdHeading, id: string, type: string | undefined, options: ParseMarkdownOptions): Block {
  assertDeclared(type, "heading", "heading")
  return { id, rev: 1, type: "heading", level: node.depth, inline: resolvedInline(node.children, options) }
}

/**
 * Parse a paragraph into a paragraph, an image, or a reference block.
 * @param node - paragraph node.
 * @param id - block id.
 * @param type - declared type from an id comment.
 * @param options - mention resolver.
 * @returns the block.
 */
function paragraphOf(node: MdParagraph, id: string, type: string | undefined, options: ParseMarkdownOptions): Block {
  const [only] = node.children
  if (node.children.length === 1 && only?.type === "image") return imageOf(only, id)
  if (node.children.length === 1 && only?.type === "link") return referenceOf(only, id, type)
  if (isBlockMath(node)) reject("math", "inline $$ math has no block form; use a fenced $$ math block")
  assertDeclared(type, "paragraph", "paragraph")
  return { id, rev: 1, type: "paragraph", inline: resolvedInline(node.children, options) }
}

/**
 * Parse a single image.
 * @param node - image node.
 * @param id - block id.
 * @returns image block.
 */
function imageOf(node: MdImage, id: string): Block {
  const caption = node.alt ?? undefined
  return { id, rev: 1, type: "image", url: node.url, ...(caption === undefined || caption === "" ? {} : { caption }) }
}

/**
 * Parse a paragraph whose only child is a link into a reference block when the
 * target or the id comment identifies one.
 * @param node - link node.
 * @param id - block id.
 * @param type - declared type from an id comment.
 * @returns the reference block, or a paragraph carrying the link.
 */
function referenceOf(node: MdLink, id: string, type: string | undefined): Block {
  const label = textOf(node)
  if (type !== undefined && type !== "paragraph") {
    const ref = node.url.split("/").pop() ?? ""
    if (type === "issueRef") return { id, rev: 1, type: "issueRef", ref }
    if (type === "docRef") return { id, rev: 1, type: "docRef", ref }
    if (type === "view") return { id, rev: 1, type: "view", ref }
    if (type === "template") return { id, rev: 1, type: "template", ref, ...(label === "" ? {} : { name: label }) }
    if (type === "attachment") return { id, rev: 1, type: "attachment", asset: ref, name: label }
    if (type === "bookmark") return { id, rev: 1, type: "bookmark", url: node.url, ...captionOf(label, node.url) }
    if (type === "embed") return { id, rev: 1, type: "embed", url: node.url }
    if (type === "video") return { id, rev: 1, type: "video", url: node.url, ...captionOf(label, "视频") }
    if (type === "audio") return { id, rev: 1, type: "audio", url: node.url, ...captionOf(label, "音频") }
    if (type === "pdf") return { id, rev: 1, type: "pdf", url: node.url }
  }
  if (node.url.startsWith("matter://issue/")) return { id, rev: 1, type: "issueRef", ref: refOf(node.url) }
  if (node.url.startsWith("matter://doc/")) return { id, rev: 1, type: "docRef", ref: refOf(node.url) }
  if (node.url.startsWith("matter://view/")) return { id, rev: 1, type: "view", ref: refOf(node.url) }
  if (node.url.startsWith("matter://asset/")) {
    return { id, rev: 1, type: "attachment", asset: refOf(node.url), name: label }
  }
  if (node.url.startsWith("matter://template/")) {
    const ref = refOf(node.url)
    return { id, rev: 1, type: "template", ref, ...(label === "" || label === ref ? {} : { name: label }) }
  }
  assertDeclared(type, "paragraph", "paragraph")
  return { id, rev: 1, type: "paragraph", inline: [linkOf(node, [], {})] }
}

/**
 * Extract the trailing segment of a `matter://` target.
 * @param url - link target.
 * @returns the id segment.
 */
function refOf(url: string): string {
  const ref = url.split("/").pop()
  if (ref === undefined || ref === "") reject("reference", `reference ${url} carries no id`)
  return ref
}

/**
 * Build a caption field from a link label, omitting the exporter's default label.
 * @param label - link text.
 * @param fallback - label the exporter writes when no caption is stored.
 * @returns the caption property, or an empty object.
 */
function captionOf(label: string, fallback: string): { readonly caption?: string } {
  return label === "" || label === fallback ? {} : { caption: label }
}

/**
 * Parse a list into bullet, ordered, or todo blocks.
 * @param node - list node.
 * @param id - block id.
 * @param type - declared type from an id comment.
 * @param createBlockId - id allocator for split items.
 * @param options - mention resolver.
 * @returns one block per list, or one per item when the list is loose or a task list.
 */
function listOf(
  node: MdList,
  id: string,
  type: string | undefined,
  createBlockId: () => string,
  options: ParseMarkdownOptions,
): Block[] {
  const items = node.children.map(item => inlineShape(itemInline(item, options), options))
  for (const item of node.children) {
    if (item.children.length !== 1 || item.children[0]?.type !== "paragraph") {
      reject("nested list", "list items must hold exactly one paragraph; nested lists have no block form")
    }
  }
  const tasks = node.children.some(item => item.checked !== null && item.checked !== undefined)
  const ordered = node.ordered === true
  const start = ordered && node.start !== null && node.start !== undefined ? node.start : 1
  if (tasks) {
    assertDeclared(type, "todo", "list")
    return node.children.map((item, index) => ({
      id: index === 0 ? id : createBlockId(),
      rev: 1,
      type: "todo",
      checked: item.checked === true,
      inline: items[index] ?? [],
    }))
  }
  if (node.spread) {
    return items.map((inline, index) => (ordered
      ? {
        id: index === 0 ? id : createBlockId(),
        rev: 1,
        type: "orderedList",
        items: [inline],
        ...(start === 1 ? {} : { start }),
      }
      : { id: index === 0 ? id : createBlockId(), rev: 1, type: "bulletList", items: [inline] }))
  }
  assertDeclared(type, ordered ? "orderedList" : "bulletList", "list")
  if (ordered) {
    return [{ id, rev: 1, type: "orderedList", items, ...(start === 1 ? {} : { start }) }]
  }
  return [{ id, rev: 1, type: "bulletList", items }]
}

/**
 * Read one list item's first paragraph as inline nodes.
 * @param item - list item.
 * @returns inline nodes.
 */
function itemInline(item: MdListItem, options: ParseMarkdownOptions): InlineNode[] {
  const first = item.children[0]
  if (first === undefined || first.type !== "paragraph") return []
  return resolvedInline(first.children, options)
}

/**
 * Convert phrasing content and resolve bare-handle mentions against the injected resolver.
 * @param children - mdast phrasing nodes.
 * @param options - mention resolver.
 * @returns inline nodes.
 */
function resolvedInline(children: readonly MdPhrasing[], options: ParseMarkdownOptions): InlineNode[] {
  return inlineOf(children, [], options).map(node => resolveMention(node, options))
}

/**
 * Materialize marks and mentions for a list item.
 * @param inline - inline nodes.
 * @param options - mention resolver.
 * @returns inline nodes with mentions resolved.
 */
function inlineShape(inline: InlineNode[], options: ParseMarkdownOptions): RichText {
  return inline.map(node => resolveMention(node, options))
}

/**
 * Resolve a bare-handle mention node, if one slipped through.
 * @param node - inline node.
 * @param options - mention resolver.
 * @returns the node, with a mention id filled in when resolvable.
 */
function resolveMention(node: InlineNode, options: ParseMarkdownOptions): InlineNode {
  if (node.type === "mention" && node.memberId === "") {
    const resolved = options.resolveMention?.(node.label)
    if (resolved === undefined) {
      reject("unresolved-mention", `bare @${node.label} does not resolve to one member`)
    }
    return { ...node, memberId: resolved }
  }
  return node
}

/**
 * Parse a blockquote holding exactly one paragraph, or a GitHub alert callout.
 * @param node - blockquote node.
 * @param id - block id.
 * @param type - declared type from an id comment.
 * @param options - mention resolver.
 * @returns quote or callout block.
 */
function quoteOf(
  node: MdBlockquote,
  id: string,
  type: string | undefined,
  options: ParseMarkdownOptions,
): Block {
  const [only, extra] = node.children
  if (only?.type !== "paragraph" || extra !== undefined) {
    reject("quote", "a quote must hold exactly one paragraph; multi-paragraph quotes have no block form")
  }
  const alert = alertOf(only.children)
  if (alert !== undefined) {
    assertDeclared(type, "callout", "callout")
    return { id, rev: 1, type: "callout", tone: alert.tone, inline: resolvedInline(alert.children, options) }
  }
  assertDeclared(type, "quote", "quote")
  return { id, rev: 1, type: "quote", inline: resolvedInline(only.children, options) }
}

/**
 * Recognize the leading `[!KIND]` alert marker of a blockquote paragraph.
 * @param children - phrasing children of the quote paragraph.
 * @returns the tone and remaining children, or `undefined` for a plain quote.
 */
function alertOf(children: readonly MdPhrasing[]): {
  readonly tone: "info" | "warn" | "success" | "error"
  readonly children: readonly MdPhrasing[]
} | undefined {
  const first = children[0]
  if (first?.type !== "text" || !first.value.startsWith("[!")) return undefined
  const match = /^\[!([A-Za-z]+)\](?:[ \t]*\r?\n)?/.exec(first.value)
  if (match === null) reject("callout", "malformed GitHub alert syntax")
  const kind = (match[1] ?? "").toUpperCase()
  const tone = ALERT_TONES[kind]
  if (tone === undefined) reject("callout", `unknown GitHub alert kind [!${match[1] ?? ""}]`)
  const rest = first.value.slice(match[0].length)
  const remainder: MdPhrasing[] = rest === "" ? [] : [{ ...first, value: rest }]
  return { tone, children: [...remainder, ...children.slice(1)] }
}

/**
 * Parse a fenced code block, honouring a declared mermaid type.
 * @param node - code node.
 * @param id - block id.
 * @param type - declared type from an id comment.
 * @returns code or mermaid block.
 */
function codeOf(node: MdCode, id: string, type: string | undefined): Block {
  if (type === "mermaid" || (type === undefined && node.lang === "mermaid")) {
    return { id, rev: 1, type: "mermaid", code: node.value }
  }
  assertDeclared(type, "code", "code")
  return { id, rev: 1, type: "code", code: node.value, ...(node.lang === null || node.lang === undefined ? {} : { language: node.lang }) }
}

/**
 * Parse a GFM table.
 * @param node - table node.
 * @param id - block id.
 * @returns table block.
 */
function tableOf(node: MdTable, id: string): Block {
  const rows = [node.children[0], ...node.children.slice(1)]
    .filter((row): row is NonNullable<typeof row> => row !== undefined)
    .map(row => row.children.map(cell => cell.children.map(child => (child.type === "text" ? child.value : "")).join("")))
  return { id, rev: 1, type: "table", rows }
}

/**
 * Handle a raw HTML node: toc and breadcrumb markers, or a rejection.
 * @param node - html node.
 * @param id - block id.
 * @param type - declared type from an id comment.
 * @returns toc or breadcrumb block.
 */
function htmlOf(node: MdHtml, id: string, type: string | undefined): Block {
  const text = node.value.trim()
  if (text === "<!-- toc -->") {
    assertDeclared(type, "toc", "toc")
    return { id, rev: 1, type: "toc" }
  }
  if (text === "<!-- breadcrumb -->") {
    assertDeclared(type, "breadcrumb", "breadcrumb")
    return { id, rev: 1, type: "breadcrumb" }
  }
  if (text.startsWith("<!-- synced from ")) {
    reject("syncedBlock", "malformed synced block comment")
  }
  if (DETAILS_OPEN.test(text)) {
    reject("toggle", "a <details> toggle must start at the beginning of its own line")
  }
  reject("html", `raw HTML ${JSON.stringify(text.slice(0, 24))} has no block form`)
}

/**
 * Read an id comment payload from raw text.
 * @param value - comment text.
 * @returns the payload, or `undefined` when this is not an id comment.
 */
function idCommentFromText(value: string): IdComment | undefined {
  const match = ID_COMMENT.exec(value.trim())
  if (match === null) return undefined
  const id = match[1] ?? ""
  const type = match[2]
  if (id === "") reject("block-id-comment", "id comment carries an empty id")
  if (type !== undefined && !BLOCK_TYPES.some(candidate => candidate === type)) {
    reject("block-id-comment", `id comment names unknown block type ${type}`)
  }
  return { id, ...(type === undefined ? {} : { type }) }
}

/**
 * Reject a declared type that cannot produce the parsed construct.
 * @param declared - declared type from an id comment.
 * @param actual - type the Markdown itself parses into.
 * @param construct - Markdown construct name used in the message.
 */
function assertDeclared(declared: string | undefined, actual: string, construct: string): void {
  if (declared !== undefined && declared !== actual) {
    reject("block-id-comment", `id comment declares ${declared} but the ${construct} parses as ${actual}`)
  }
}

/**
 * Detect single-line `$$...$$` math, which has no block form.
 * @param node - paragraph node.
 * @returns `true` when the paragraph wraps only math delimiters.
 */
function isBlockMath(node: MdParagraph): boolean {
  const first = node.children[0]
  const last = node.children[node.children.length - 1]
  return node.children.length <= 3
    && first?.type === "text" && first.value.trimStart().startsWith("$$")
    && last?.type === "text" && last.value.trimEnd().endsWith("$$")
}

/**
 * Convert phrasing content into inline nodes.
 * @param children - mdast phrasing nodes.
 * @param marks - marks inherited from enclosing emphasis.
 * @param options - mention resolver.
 * @returns inline nodes.
 */
function inlineOf(
  children: readonly MdPhrasing[],
  marks: readonly Mark[],
  options: ParseMarkdownOptions = {},
): InlineNode[] {
  const out: InlineNode[] = []
  for (const child of children) out.push(...inlineNodeOf(child, marks, options))
  return out
}

/**
 * Convert one phrasing node into inline nodes.
 * @param node - mdast phrasing node.
 * @param marks - marks inherited from enclosing emphasis.
 * @param options - mention resolver.
 * @returns inline nodes.
 */
function inlineNodeOf(
  node: MdPhrasing,
  marks: readonly Mark[],
  options: ParseMarkdownOptions,
): InlineNode[] {
  switch (node.type) {
    case "text":
      return textNodes(node, marks)
    case "strong":
      return inlineOf(node.children, [...marks, { type: "bold" }], options)
    case "emphasis":
      return inlineOf(node.children, [...marks, { type: "italic" }], options)
    case "delete":
      return inlineOf(node.children, [...marks, { type: "strike" }], options)
    case "inlineCode":
      return [inlineCodeOf(node)]
    case "link":
      return [linkOf(node, marks, options)]
    case "break":
      return [{ type: "hardBreak" }]
    case "image":
      reject("image", "an inline image has no inline form; put it on its own line as an image block")
    case "html":
      reject("html", "raw inline HTML has no inline form")
    case "footnoteReference":
      reject("footnote", "footnotes have no block form")
    default:
      reject(node.type, `unsupported inline markdown node ${node.type}`)
  }
}

/**
 * Convert text, splitting bare handles into mentions.
 * @param node - text node.
 * @param marks - inherited marks.
 * @returns text and mention nodes.
 */
function textNodes(node: MdText, marks: readonly Mark[]): InlineNode[] {
  const out: InlineNode[] = []
  const pattern = /@([\p{L}\p{N}_-]+)/gu
  let cursor = 0
  for (const match of node.value.matchAll(pattern)) {
    const index = match.index ?? 0
    if (index > cursor) out.push({ type: "text", text: node.value.slice(cursor, index), ...(marks.length === 0 ? {} : { marks: [...marks] }) })
    out.push({ type: "mention", memberId: "", label: match[1] ?? "" })
    cursor = index + match[0].length
  }
  if (cursor < node.value.length) {
    out.push({ type: "text", text: node.value.slice(cursor), ...(marks.length === 0 ? {} : { marks: [...marks] }) })
  }
  return out
}

/**
 * Convert inline code.
 * @param node - inline code node.
 * @returns code node.
 */
function inlineCodeOf(node: MdInlineCode): InlineNode {
  return { type: "code", text: node.value }
}

/**
 * Convert a link, recognizing the self-contained mention form.
 * @param node - link node.
 * @param marks - inherited marks.
 * @param options - mention resolver.
 * @returns a mention or link node.
 */
function linkOf(node: MdLink, marks: readonly Mark[], options: ParseMarkdownOptions): InlineNode {
  if (node.url.startsWith("#member/")) {
    const memberId = node.url.slice("#member/".length)
    const label = textOf(node).replace(/^@/, "")
    if (memberId === "") return resolveMention({ type: "mention", memberId: "", label }, options)
    return { type: "mention", memberId, label }
  }
  return { type: "link", href: node.url, children: inlineOf(node.children, marks, options) }
}

/**
 * Read a node's plain text.
 * @param node - node with children or text.
 * @returns concatenated text.
 */
function textOf(node: MdPhrasing): string {
  if ("value" in node && typeof node.value === "string") return node.value
  if ("children" in node) return node.children.map(child => textOf(child)).join("")
  return ""
}

/**
 * Raise an unsupported-Markdown failure.
 * @param construct - construct name reported to the caller.
 * @param message - human-readable detail.
 * @returns never.
 */
function reject(construct: string, message: string): never {
  throw new BlockError(
    construct === "unresolved-mention" ? "validation/unresolved-mention" : "validation/unsupported-markdown",
    `${construct}: ${message}`,
    { cause: { construct } },
  )
}
