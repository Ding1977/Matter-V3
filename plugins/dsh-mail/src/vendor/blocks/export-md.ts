/**
 * One-way, lossy projection from the block tree to canonical Markdown.
 *
 * The output is Matter's contract field and its search and export source. It is
 * not a reversible archive: layout, sync, query results, and metadata that
 * Markdown cannot express are lowered or dropped, and the list is documented in
 * the package README. Callers that need full structure read `blocks`.
 *
 * @module @matter/blocks/export-md
 */

import { isContainer, type Block, type InlineNode, type Mark, type RichText } from "./spec.ts"

/** One top-level block separator. */
const BLOCK_SEP = "\n\n"

/** One container indent unit. */
const INDENT = "  "

/** Options for {@link exportMarkdown}. */
export interface ExportMarkdownOptions {
  /** Prefix every block with an id and type comment so a round trip can keep identity. */
  readonly withIds?: boolean
}

/**
 * Render a block tree as canonical Markdown.
 * @param blocks - tree roots.
 * @param options - id comments toggle.
 * @returns Markdown text without a trailing newline.
 */
export function exportMarkdown(blocks: readonly Block[], options: ExportMarkdownOptions = {}): string {
  return renderBlocks(blocks, options, 0)
}

/**
 * Render one level of blocks.
 * @param blocks - blocks at this level.
 * @param options - id comments toggle.
 * @param depth - container depth used for indentation.
 * @returns Markdown text for this level.
 */
function renderBlocks(blocks: readonly Block[], options: ExportMarkdownOptions, depth: number): string {
  const indent = INDENT.repeat(depth)
  return blocks
    .map(block => {
      const body = renderBlock(block, options, depth)
      if (options.withIds !== true) return body
      return `${indent}<!--bk:${block.id}:${block.type}-->\n${body}`
    })
    .join(BLOCK_SEP)
}

/**
 * Render one block, including its children for containers.
 * @param block - block to render.
 * @param options - id comments toggle.
 * @param depth - current container depth.
 * @returns Markdown text for the block.
 */
function renderBlock(block: Block, options: ExportMarkdownOptions, depth: number): string {
  const indent = INDENT.repeat(depth)
  const childrenOf = (list: readonly Block[]): string => renderBlocks(list, options, depth + 1)
  switch (block.type) {
    case "paragraph":
      return indentInline(block.inline, indent)
    case "heading":
      return `${indent}${"#".repeat(block.level)} ${inlineToMarkdown(block.inline)}`
    case "bulletList":
      return block.items.map(item => `${indent}- ${inlineToMarkdown(item)}`).join("\n")
    case "orderedList":
      return block.items
        .map((item, offset) => `${indent}${String((block.start ?? 1) + offset)}. ${inlineToMarkdown(item)}`)
        .join("\n")
    case "todo":
      return `${indent}- [${block.checked ? "x" : " "}] ${inlineToMarkdown(block.inline)}`
    case "quote":
      return inlineToMarkdown(block.inline)
        .split("\n")
        .map(line => `${indent}> ${line}`)
        .join("\n")
    case "divider":
      return `${indent}---`
    case "code":
      return `${indent}${fence(block.code, block.language)}`
    case "image":
      return `${indent}![${block.caption ?? ""}](${block.url})`
    case "issueRef":
      return `${indent}[${block.ref}](matter://issue/${block.ref})`
    case "docRef":
      return `${indent}[${block.ref}](matter://doc/${block.ref})`
    case "mermaid":
      return `${indent}${fence(block.code, "mermaid")}`
    case "callout":
      return callout(block, indent)
    case "table":
      return tableMarkdown(block.rows, indent)
    case "view":
      return `${indent}[视图 ${block.ref}](matter://view/${block.ref})`
    case "video":
      return `${indent}[${block.caption ?? "视频"}](${block.url})`
    case "audio":
      return `${indent}[${block.caption ?? "音频"}](${block.url})`
    case "pdf":
      return `${indent}[pdf](${block.url})`
    case "bookmark":
      return `${indent}[${block.caption ?? block.url}](${block.url})`
    case "attachment":
      return `${indent}[${block.name}](matter://asset/${block.asset})`
    case "math":
      return `${indent}$$\n${block.tex}\n$$`
    case "toc":
      return `${indent}<!-- toc -->`
    case "breadcrumb":
      return `${indent}<!-- breadcrumb -->`
    case "template":
      return `${indent}[${block.name ?? block.ref}](matter://template/${block.ref})`
    case "embed":
      return `${indent}[embed](${block.url})`
    case "columns":
      return childrenOf(block.children)
    case "toggle":
      return `${indent}<details>\n${indent}  <summary>${block.title}</summary>\n${childrenOf(block.children)}\n${indent}</details>`
    case "syncedBlock":
      return `${indent}<!-- synced from matter://block/${block.ref} -->\n${childrenOf(block.children)}`
  }
}

/**
 * Render inline content, keeping container indentation on continuation lines.
 * @param inline - inline nodes.
 * @param indent - indentation for this depth.
 * @returns Markdown text.
 */
function indentInline(inline: RichText, indent: string): string {
  return inlineToMarkdown(inline)
    .split("\n")
    .map(line => `${indent}${line}`)
    .join("\n")
}

/**
 * Render inline nodes.
 * @param inline - inline nodes.
 * @returns Markdown text without indentation.
 */
export function inlineToMarkdown(inline: RichText): string {
  return inline.map(node => renderInlineNode(node)).join("")
}

/**
 * Render one inline node.
 * @param node - inline node.
 * @returns Markdown text.
 */
function renderInlineNode(node: InlineNode): string {
  switch (node.type) {
    case "text":
      return applyMarks(node.text, node.marks ?? [])
    case "mention":
      return `[@${node.label}](#member/${node.memberId})`
    case "link":
      return `[${inlineToMarkdown(node.children)}](${node.href})`
    case "code":
      return node.text.includes("`") ? `\`\` ${node.text} \`\`` : `\`${node.text}\``
    case "hardBreak":
      return "  \n"
  }
}

/**
 * Wrap text with mark syntax. Underline and color have no Markdown form and are
 * dropped, which the README lists as lossy.
 * @param text - run text.
 * @param marks - marks on the run.
 * @returns Markdown text.
 */
function applyMarks(text: string, marks: readonly Mark[]): string {
  let rendered = text
  for (const mark of marks) {
    if (mark.type === "code") rendered = `\`${rendered}\``
    else if (mark.type === "strike") rendered = `~~${rendered}~~`
    else if (mark.type === "italic") rendered = `_${rendered}_`
    else if (mark.type === "bold") rendered = `**${rendered}**`
  }
  return rendered
}

/**
 * Build a fenced code block whose fence outlives any backtick run inside.
 * @param body - code text.
 * @param language - fence language, when known.
 * @returns fenced Markdown.
 */
function fence(body: string, language?: string): string {
  const longest = Math.max(0, ...[...body.matchAll(/`+/g)].map(match => match[0].length))
  const ticks = "`".repeat(Math.max(3, longest + 1))
  return `${ticks}${language ?? ""}\n${body}\n${ticks}`
}

/**
 * Render a callout as a GitHub alert blockquote, which survives as a quote on
 * plain Markdown readers.
 * @param block - callout block.
 * @param indent - indentation for this depth.
 * @returns Markdown text.
 */
function callout(block: Extract<Block, { type: "callout" }>, indent: string): string {
  const kind = block.tone === "warn" ? "WARNING" : block.tone === "success" ? "TIP" : block.tone === "error" ? "CAUTION" : "NOTE"
  const body = inlineToMarkdown(block.inline)
    .split("\n")
    .map(line => `${indent}> ${line}`)
    .join("\n")
  return `${indent}> [!${kind}]\n${body}`
}

/**
 * Render a table, escaping cell pipes.
 * @param rows - table rows, first row used as the header.
 * @param indent - indentation for this depth.
 * @returns Markdown text.
 */
function tableMarkdown(rows: readonly (readonly string[])[], indent: string): string {
  if (rows.length === 0) return `${indent}| |`
  const width = Math.max(...rows.map(row => row.length))
  const line = (row: readonly string[]): string =>
    `${indent}| ${Array.from({ length: width }, (_unused, index) => escapeCell(row[index] ?? "")).join(" | ")} |`
  const header = line(rows[0] ?? [])
  const separator = `${indent}| ${Array.from({ length: width }, () => "---").join(" | ")} |`
  const body = rows.slice(1).map(row => line(row))
  return [header, separator, ...body].join("\n")
}

/**
 * Escape pipes and newlines inside one table cell.
 * @param cell - raw cell text.
 * @returns safe cell text.
 */
function escapeCell(cell: string): string {
  return cell.replace(/\|/g, "\\|").replace(/\n/g, " ")
}

/**
 * Whether a block holds children.
 * @param block - block to inspect.
 * @returns `true` for containers.
 */
export function hasChildren(block: Block): boolean {
  return isContainer(block)
}
