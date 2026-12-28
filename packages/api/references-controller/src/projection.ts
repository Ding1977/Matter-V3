/**
 * Read-only body projection for the references views.
 *
 * Hosted documents and work items arrive as validated block trees; repository
 * documents arrive as cached Markdown text. Both become the same neutral,
 * read-only node list so a client renders one shape. Nothing here writes, and
 * the repository path never converts Markdown into blocks.
 *
 * A located projection adds where each node came from: the block id of a
 * hosted block, or the one-based first source line of a Markdown node. The
 * locator matches the edge locator stored for extracted references, so a
 * reader can open the cited body at the node that holds the citation.
 *
 * @module @matter/references-controller/projection
 */

import { parseStoredBlocks, type Block, type InlineNode, type Mark } from "@matter/blocks"
import type {
  ProjectionInlineDto,
  ProjectionListItemDto,
  ProjectionNodeDto,
  ProjectionNodeLocatorDto,
  ProjectionTableRowDto,
} from "./dto.ts"

/** Result of projecting a stored body. */
export interface ProjectionResult {
  /** `ok` when the body was read, `source-unavailable` when it could not be. */
  readonly contentStatus: "ok" | "source-unavailable"
  /** Read-only nodes; empty when the body is empty or unavailable. */
  readonly nodes: readonly ProjectionNodeDto[]
}

/** Projection plus one locator for each node, in node order. */
export interface ProjectionResultWithLocators extends ProjectionResult {
  /** One locator per node, in node order; empty when `nodes` is empty or unavailable. */
  readonly nodeLocators: readonly ProjectionNodeLocatorDto[]
}

/** Whether a sink also records node locators. */
interface ProjectionSink {
  readonly nodes: ProjectionNodeDto[]
  readonly locators?: ProjectionNodeLocatorDto[]
}

function emit(sink: ProjectionSink, node: ProjectionNodeDto, locator: ProjectionNodeLocatorDto): void {
  sink.nodes.push(node)
  sink.locators?.push(locator)
}

/**
 * Project a hosted body stored in the block column.
 * @param stored - raw stored value, `undefined` when the entity carries no body.
 * @returns projection; an absent or invalid tree degrades to `source-unavailable`.
 */
export function projectBlockBody(stored: unknown): ProjectionResult {
  const result = projectBlocks(stored, false)
  return { contentStatus: result.contentStatus, nodes: result.nodes }
}

/**
 * Project a hosted body and report the block each node came from.
 *
 * Wrapper blocks (`columns`, `syncedBlock`) emit no node of their own; their
 * children carry their own block ids. A `toggle` title carries the toggle's id
 * and its children carry theirs. A block that fails to project is reported as
 * an `unsupported` node located at that block, so it stays reachable.
 * @param stored - raw stored value, `undefined` when the entity carries no body.
 * @returns projection with one locator per node; an absent or invalid tree degrades to `source-unavailable`.
 */
export function projectBlockBodyWithLocators(stored: unknown): ProjectionResultWithLocators {
  return projectBlocks(stored, true)
}

function projectBlocks(stored: unknown, located: boolean): ProjectionResultWithLocators {
  if (stored === undefined) return { contentStatus: "source-unavailable", nodes: [], nodeLocators: [] }
  let parsed: readonly Block[]
  try {
    parsed = parseStoredBlocks(stored)
  } catch {
    return { contentStatus: "source-unavailable", nodes: [], nodeLocators: [] }
  }
  const sink: ProjectionSink = located ? { nodes: [], locators: [] } : { nodes: [] }
  for (const block of parsed) {
    try {
      projectBlock(block, sink)
    } catch {
      emit(sink, { kind: "unsupported", blockType: block.type }, { locator: block.id, line: 0 })
    }
  }
  return { contentStatus: "ok", nodes: sink.nodes, nodeLocators: sink.locators ?? [] }
}

/**
 * Project a repository document from its cached Markdown.
 *
 * This is a tolerant reader, not a parser to blocks: headings, paragraphs, lists,
 * quotes, fenced code, pipe tables, images, rules, and inline links and emphasis
 * are recognised; anything else stays plain text.
 * @param md - cached Markdown text, `undefined` when the record has none.
 * @returns projection; absent text degrades to `source-unavailable`.
 */
export function projectMarkdownBody(md: string | undefined | null): ProjectionResult {
  if (typeof md !== "string") return { contentStatus: "source-unavailable", nodes: [] }
  return { contentStatus: "ok", nodes: projectMarkdown(md) }
}

/**
 * Project cached Markdown and report the first source line of each node.
 *
 * Lines are one-based and count from the first line of the cached text, the
 * same numbering the reference extractor stores for a Markdown edge. The
 * locator is the first line of the node's construct: a fenced code block
 * starts at its opening fence, a table at its header row, a list at its first
 * item, a quote or callout at its first quoted line, and a paragraph at its
 * first line. A node can span several lines, so an edge written on a later
 * line of a multi-line paragraph or table has no locator of its own; a reader
 * matches it to the node whose line range contains it.
 * @param md - cached Markdown text, `undefined` when the record has none.
 * @returns projection with one locator per node; absent text degrades to `source-unavailable`.
 */
export function projectMarkdownBodyWithLocators(md: string | undefined | null): ProjectionResultWithLocators {
  if (typeof md !== "string") return { contentStatus: "source-unavailable", nodes: [], nodeLocators: [] }
  const sink: ProjectionSink = { nodes: [], locators: [] }
  projectMarkdown(md, sink)
  return { contentStatus: "ok", nodes: sink.nodes, nodeLocators: sink.locators ?? [] }
}

function projectBlock(block: Block, sink: ProjectionSink): void {
  const locator: ProjectionNodeLocatorDto = { locator: block.id, line: 0 }
  const push = (node: ProjectionNodeDto): void => emit(sink, node, locator)
  switch (block.type) {
    case "paragraph":
      push({ kind: "paragraph", inline: projectInline(block.inline) })
      return
    case "heading":
      push({ kind: "heading", level: block.level, inline: projectInline(block.inline) })
      return
    case "bulletList":
      push({ kind: "list", ordered: false, items: block.items.map(item => ({ inline: projectInline(item) })) })
      return
    case "orderedList":
      push({
        kind: "list",
        ordered: true,
        ...(block.start === undefined ? {} : { start: block.start }),
        items: block.items.map(item => ({ inline: projectInline(item) })),
      })
      return
    case "todo":
      push({ kind: "todo", checked: block.checked, inline: projectInline(block.inline) })
      return
    case "quote":
      push({ kind: "quote", inline: projectInline(block.inline) })
      return
    case "divider":
      push({ kind: "divider" })
      return
    case "code":
      push({ kind: "code", code: block.code, ...(block.language === undefined ? {} : { language: block.language }) })
      return
    case "image":
      push({ kind: "image", url: block.url, ...(block.caption === undefined ? {} : { caption: block.caption }) })
      return
    case "callout":
      push({ kind: "callout", tone: block.tone ?? "info", inline: projectInline(block.inline) })
      return
    case "table":
      push({ kind: "table", rows: block.rows.map(cells => ({ cells: [...cells] })) })
      return
    case "columns":
      for (const child of block.children) projectBlock(child, sink)
      return
    case "toggle":
      push({ kind: "toggle", inline: [{ kind: "text", text: block.title }] })
      for (const child of block.children) projectBlock(child, sink)
      return
    case "syncedBlock":
      for (const child of block.children) projectBlock(child, sink)
      return
    default: {
      const { type } = block as { readonly type: string }
      const text = unsupportedText(block)
      push({ kind: "unsupported", blockType: type, ...(text === undefined ? {} : { text }) })
    }
  }
}

function unsupportedText(block: Block): string | undefined {
  const record = block as unknown as Record<string, unknown>
  for (const key of ["ref", "asset", "name", "url", "caption"]) {
    const value = record[key]
    if (typeof value === "string" && value !== "") return value
  }
  return undefined
}

function projectInline(inline: readonly InlineNode[]): ProjectionInlineDto[] {
  const out: ProjectionInlineDto[] = []
  for (const node of inline) {
    switch (node.type) {
      case "text": {
        const marks = node.marks ?? []
        const names = marks.filter(mark => mark.type !== "color").map(mark => mark.type)
        const color = marks.find((mark): mark is Extract<Mark, { type: "color" }> => mark.type === "color")?.value
        out.push({
          kind: "text",
          text: node.text,
          ...(names.length === 0 ? {} : { marks: names }),
          ...(color === undefined ? {} : { color }),
        })
        break
      }
      case "mention":
        out.push({ kind: "mention", memberId: node.memberId, label: node.label, text: `@${node.label}` })
        break
      case "link":
        out.push({ kind: "link", href: node.href, text: plainInline(node.children) })
        break
      case "code":
        out.push({ kind: "code", text: node.text, marks: ["code"] })
        break
      case "hardBreak":
        out.push({ kind: "hardBreak" })
        break
    }
  }
  return out
}

function plainInline(inline: readonly InlineNode[]): string {
  let out = ""
  for (const node of inline) {
    switch (node.type) {
      case "text": out += node.text; break
      case "mention": out += `@${node.label}`; break
      case "code": out += node.text; break
      case "link": out += plainInline(node.children); break
      case "hardBreak": out += "\n"; break
    }
  }
  return out
}

// ---------------------------------------------------------------------------
// Tolerant Markdown reader
// ---------------------------------------------------------------------------

function sameStrings(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
  const left = a ?? []
  const right = b ?? []
  if (left.length !== right.length) return false
  return left.every((value, index) => value === right[index])
}

/**
 * Parse inline Markdown into flat read-only runs. Unrecognised syntax stays
 * literal text; adjacent runs with the same marks fold together.
 * @param source - inline Markdown text.
 * @param inherited - marks carried in from an enclosing emphasis span.
 * @returns runs in source order.
 */
function parseInlineMarkdown(source: string, inherited: readonly string[] = []): ProjectionInlineDto[] {
  const runs: ProjectionInlineDto[] = []
  const push = (dto: ProjectionInlineDto): void => {
    if (dto.text === "" && dto.kind === "text") return
    const last = runs[runs.length - 1]
    if (
      last !== undefined &&
      last.kind === dto.kind &&
      dto.kind !== "hardBreak" &&
      dto.kind !== "mention" &&
      last.href === dto.href &&
      last.color === dto.color &&
      sameStrings(last.marks, dto.marks)
    ) {
      runs[runs.length - 1] = { ...last, text: (last.text ?? "") + (dto.text ?? "") }
      return
    }
    runs.push(dto)
  }
  const withMarks = (marks: readonly string[] | undefined, extra: readonly string[]): string[] => {
    const set = new Set(marks ?? [])
    for (const mark of extra) set.add(mark)
    return [...set]
  }
  const addMark = (dto: ProjectionInlineDto, mark: string): ProjectionInlineDto => {
    if (dto.kind === "hardBreak") return dto
    return { ...dto, marks: withMarks(dto.marks, [mark]) }
  }
  const literal = (value: string): void => {
    push({ kind: "text", text: value, ...(inherited.length === 0 ? {} : { marks: [...inherited] }) })
  }
  const emphasized = (inner: string, mark: string): void => {
    for (const dto of parseInlineMarkdown(inner, [...inherited, mark])) push(dto)
  }
  let buffer = ""
  const flush = (): void => {
    if (buffer !== "") literal(buffer)
    buffer = ""
  }
  let index = 0
  while (index < source.length) {
    const ch = source[index] ?? ""
    const rest = source.slice(index)
    if (ch === "\\" && index + 1 < source.length) {
      const next = source[index + 1] ?? ""
      if (/[\\`*_{}\[\]()#+\-.!~|>]/.test(next)) {
        buffer += next
        index += 2
        continue
      }
    }
    if (ch === "\n") {
      flush()
      push({ kind: "hardBreak" })
      index += 1
      continue
    }
    if (ch === "`") {
      const match = /^(`+)([\s\S]*?)\1(?!`)/.exec(rest)
      if (match !== null && (match[2] ?? "").trim().length > 0) {
        flush()
        push({ kind: "code", text: (match[2] ?? "").trim(), marks: withMarks(inherited, ["code"]) })
        index += match[0].length
        continue
      }
    }
    if (ch === "!" && source[index + 1] === "[") {
      const match = /^!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/.exec(rest)
      if (match !== null) {
        flush()
        const caption = (match[1] ?? "").trim()
        const href = match[2] ?? ""
        push({ kind: "link", href, text: caption === "" ? href : caption, ...(inherited.length === 0 ? {} : { marks: [...inherited] }) })
        index += match[0].length
        continue
      }
    }
    if (ch === "[") {
      const match = /^\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/.exec(rest)
      if (match !== null) {
        flush()
        const href = match[2] ?? ""
        for (const dto of parseInlineMarkdown(match[1] ?? "", [...inherited])) {
          if (dto.kind === "hardBreak") push({ kind: "link", href, text: " " })
          else push({ ...dto, kind: "link", href })
        }
        index += match[0].length
        continue
      }
    }
    if (ch === "<") {
      const match = /^<((?:https?|mailto):[^>\s]+)>/.exec(rest)
      if (match !== null) {
        flush()
        const target = match[1] ?? ""
        push({ kind: "link", href: target, text: target, ...(inherited.length === 0 ? {} : { marks: [...inherited] }) })
        index += match[0].length
        continue
      }
    }
    if (ch === "*" || ch === "_" || ch === "~") {
      const double = ch !== "~" && source[index + 1] === ch
      const triple = double && source[index + 2] === ch
      const startsWord = ch === "_" && /[A-Za-z0-9]/.test(source[index - 1] ?? "")
      if (triple && ch === "*") {
        const close = source.indexOf("***", index + 3)
        if (close > index + 3) {
          flush()
          for (const dto of parseInlineMarkdown(source.slice(index + 3, close), [...inherited])) {
            push(addMark(addMark(dto, "bold"), "italic"))
          }
          index = close + 3
          continue
        }
      }
      if (double && !startsWord) {
        const marker = ch + ch
        const close = source.indexOf(marker, index + 2)
        if (close > index + 2 && source[close + 2] !== ch && source[index + 2] !== " " && source[close - 1] !== " ") {
          flush()
          for (const dto of parseInlineMarkdown(source.slice(index + 2, close), [...inherited])) push(addMark(dto, "bold"))
          index = close + 2
          continue
        }
      }
      if (ch === "~" && source[index + 1] === "~" && source[index + 2] !== " " && source[index + 2] !== undefined) {
        const close = source.indexOf("~~", index + 2)
        if (close > index + 2 && source[close - 1] !== " ") {
          flush()
          for (const dto of parseInlineMarkdown(source.slice(index + 2, close), [...inherited])) push(addMark(dto, "strike"))
          index = close + 2
          continue
        }
      }
      if ((ch === "*" || ch === "_") && !startsWord) {
        const next = source[index + 1] ?? ""
        if (next !== "" && next !== " " && next !== ch) {
          const close = source.indexOf(ch, index + 1)
          if (close > index + 1 && source[close - 1] !== " " && source[close + 1] !== ch) {
            flush()
            emphasized(source.slice(index + 1, close), "italic")
            index = close + 1
            continue
          }
        }
      }
    }
    buffer += ch
    index += 1
  }
  flush()
  return runs
}

/** A fence opener: three or more backticks or tildes, optionally with a language. */
function fenceOpener(line: string): { readonly marker: string; readonly language?: string } | undefined {
  const match = /^\s{0,3}(`{3,}|~{3,})\s*([^\s`]*)[^`]*$/.exec(line)
  if (match === null) return undefined
  const marker = match[1] ?? ""
  const language = (match[2] ?? "").trim()
  return { marker, ...(language === "" ? {} : { language }) }
}

/** The delimiter row of a GFM table: pipes and dashes, optional alignment colons. */
function isTableDelimiter(line: string): boolean {
  const trimmed = line.trim()
  if (!trimmed.includes("-") || !trimmed.includes("|")) return false
  return /^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?$/.test(trimmed)
}

/** Split one table row on unescaped pipes. */
function splitTableRow(line: string): string[] {
  let trimmed = line.trim()
  if (trimmed.startsWith("|")) trimmed = trimmed.slice(1)
  if (trimmed.endsWith("|") && !trimmed.endsWith("\\|")) trimmed = trimmed.slice(0, -1)
  const cells: string[] = []
  let cell = ""
  for (let index = 0; index < trimmed.length; index += 1) {
    const ch = trimmed[index] ?? ""
    if (ch === "\\" && trimmed[index + 1] === "|") {
      cell += "|"
      index += 1
      continue
    }
    if (ch === "|") {
      cells.push(cell.trim())
      cell = ""
      continue
    }
    cell += ch
  }
  cells.push(cell.trim())
  return cells
}

/** What a line starts: a list item, quote, or ordinary paragraph text. */
function listItem(line: string): { readonly ordered: boolean; readonly start?: number; readonly checked?: boolean; readonly text: string } | undefined {
  const todo = /^\s{0,3}[-*+]\s+\[([ xX])\]\s+(.*)$/.exec(line)
  if (todo !== null) return { ordered: false, checked: (todo[1] ?? "").toLowerCase() === "x", text: todo[2] ?? "" }
  const unordered = /^\s{0,3}[-*+]\s+(.*)$/.exec(line)
  if (unordered !== null) return { ordered: false, text: unordered[1] ?? "" }
  const ordered = /^\s{0,3}(\d{1,9})[.)]\s+(.*)$/.exec(line)
  if (ordered !== null) {
    const start = Number(ordered[1])
    return { ordered: true, ...(start === 1 ? {} : { start }), text: ordered[2] ?? "" }
  }
  return undefined
}

/** Project one Markdown document line by line, optionally recording each node's first source line. */
function projectMarkdown(md: string, sink?: ProjectionSink): ProjectionNodeDto[] {
  const out: ProjectionSink = sink ?? { nodes: [] }
  const nodes = out.nodes
  const emitAt = (lineIndex: number, node: ProjectionNodeDto): void => {
    const line = lineIndex + 1
    emit(out, node, { locator: String(line), line })
  }
  const lines = md.split(/\r?\n/)
  let index = 0
  while (index < lines.length) {
    const line = lines[index] ?? ""
    const start = index
    const trimmed = line.trim()
    if (trimmed === "") {
      index += 1
      continue
    }
    const fence = fenceOpener(line)
    if (fence !== undefined) {
      const marker = fence.marker
      const closer = new RegExp(`^\\s{0,3}${marker[0] === "`" ? "`" : "~"}{${marker.length},}\\s*$`)
      const codeLines: string[] = []
      index += 1
      while (index < lines.length && !closer.test(lines[index] ?? "")) {
        codeLines.push(lines[index] ?? "")
        index += 1
      }
      index += 1
      const code = codeLines.join("\n")
      emitAt(start, {
        kind: "code",
        code,
        ...(marker[0] === "~" || marker[0] === "`" ? (fence.language === undefined ? {} : { language: fence.language }) : {}),
      })
      continue
    }
    const atx = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line)
    if (atx !== null) {
      emitAt(start, { kind: "heading", level: (atx[1] ?? "#").length, inline: parseInlineMarkdown(atx[2] ?? "") })
      index += 1
      continue
    }
    if (/^\s{0,3}(?:[-*_]\s*){3,}$/.test(line)) {
      emitAt(start, { kind: "divider" })
      index += 1
      continue
    }
    const image = /^\s{0,3}!\[([^\]]*)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)\s*$/.exec(line)
    if (image !== null) {
      const caption = (image[1] ?? "") !== "" ? image[1] : image[3]
      emitAt(start, { kind: "image", url: image[2] ?? "", ...(caption === undefined || caption === "" ? {} : { caption }) })
      index += 1
      continue
    }
    if (isTableDelimiter(lines[index + 1] ?? "") && line.includes("|")) {
      const rows: ProjectionTableRowDto[] = [{ cells: splitTableRow(line) }]
      index += 2
      while (index < lines.length && (lines[index] ?? "").includes("|") && (lines[index] ?? "").trim() !== "") {
        rows.push({ cells: splitTableRow(lines[index] ?? "") })
        index += 1
      }
      emitAt(start, { kind: "table", rows })
      continue
    }
    if (/^\s{0,3}>/.test(line)) {
      const quoteLines: string[] = []
      while (index < lines.length && /^\s{0,3}>/.test(lines[index] ?? "")) {
        quoteLines.push((lines[index] ?? "").replace(/^\s{0,3}>\s?/, ""))
        index += 1
      }
      const alert = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*$/i.exec((quoteLines[0] ?? "").trim())
      if (alert !== null) {
        quoteLines.shift()
        const tone = (alert[1] ?? "").toUpperCase() === "WARNING" ? "warn" : (alert[1] ?? "").toUpperCase() === "CAUTION" ? "error" : (alert[1] ?? "").toUpperCase() === "TIP" ? "success" : "info"
        emitAt(start, { kind: "callout", tone, inline: parseInlineMarkdown(quoteLines.join("\n")) })
      } else {
        emitAt(start, { kind: "quote", inline: parseInlineMarkdown(quoteLines.join("\n")) })
      }
      continue
    }
    const firstItem = listItem(line)
    if (firstItem !== undefined) {
      if (firstItem.checked !== undefined) {
        emitAt(start, { kind: "todo", checked: firstItem.checked, inline: parseInlineMarkdown(firstItem.text) })
        index += 1
        continue
      }
      const items: ProjectionListItemDto[] = []
      const ordered = firstItem.ordered
      let listStart: number | undefined = firstItem.start
      while (index < lines.length) {
        const item = listItem(lines[index] ?? "")
        if (item === undefined || item.ordered !== ordered || item.checked !== undefined) break
        if (listStart === undefined && item.start !== undefined) listStart = item.start
        items.push({ inline: parseInlineMarkdown(item.text) })
        index += 1
      }
      emitAt(start, { kind: "list", ordered, ...(listStart === undefined ? {} : { start: listStart }), items })
      continue
    }
    const paragraphLines: string[] = []
    while (index < lines.length) {
      const current = lines[index] ?? ""
      if (current.trim() === "") break
      if (paragraphLines.length > 0 && (
        fenceOpener(current) !== undefined ||
        /^\s{0,3}(#{1,6})\s+/.test(current) ||
        /^\s{0,3}>/.test(current) ||
        listItem(current) !== undefined ||
        /^\s{0,3}(?:[-*_]\s*){3,}$/.test(current) ||
        /^\s{0,3}!\[[^\]]*\]\([^)]+\)\s*$/.test(current)
      )) break
      paragraphLines.push(current.trim())
      index += 1
    }
    emitAt(start, { kind: "paragraph", inline: parseInlineMarkdown(paragraphLines.join("\n")) })
  }
  return nodes
}
