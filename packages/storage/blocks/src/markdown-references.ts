/**
 * Read-only extraction of links and headings from repository Markdown.
 *
 * Repository files are never rewritten or converted to blocks. This scanner is
 * deliberately small: it skips fenced code and inline code, accepts any other
 * GitHub-flavoured construct (including raw `<details>` HTML) without rejecting
 * it, and reports where each reference was written. Heading anchors follow the
 * GitHub slug convention and are pinned by tests.
 *
 * @module @matter/blocks/markdown-references
 */

/** One heading with its GitHub-style anchor. */
export interface MarkdownHeading {
  /** Anchor slug, unique within the document. */
  readonly slug: string
  /** Heading text with inline markers removed. */
  readonly text: string
  /** One-based source line. */
  readonly line: number
}

/**
 * Where a repository Markdown link points after parsing: a managed document or
 * issue (`matter://`), an in-page heading anchor, a repository-relative path
 * plus optional heading anchor, or an external URL. Repository targets never
 * become managed document ids here.
 */
export type MarkdownTarget =
  | { readonly kind: "doc"; readonly ref: string }
  | { readonly kind: "issue"; readonly ref: string }
  | { readonly kind: "url"; readonly ref: string }
  | { readonly kind: "anchor"; readonly anchor: string }
  | { readonly kind: "repo"; readonly path: string; readonly anchor: string }

/** One link written in repository Markdown. */
export interface MarkdownReference {
  /** Parsed target, kept separate from the author's label and destination. */
  readonly target: MarkdownTarget
  /** Text the author wrote for the link. */
  readonly authorText: string
  /** Destination as written. */
  readonly href: string
  /** One-based line of the link. */
  readonly line: number
  /** Trimmed source line containing the link. */
  readonly snippet: string
  /** Anchor of the enclosing heading, when the link sits under one. */
  readonly section: string
}

/**
 * Compute GitHub-style heading slugs in document order.
 * Lowercase, drop punctuation except letters, digits, spaces, hyphens and
 * underscores (including those inside words), turn each space into a hyphen,
 * and suffix repeats with `-1`, `-2`.
 * @param texts - heading texts in document order.
 * @returns unique slugs, one per heading.
 */
export function headingSlugs(texts: readonly string[]): readonly string[] {
  const seen = new Map<string, number>()
  return texts.map((text) => {
    const base = text.trim().toLowerCase()
      .replace(/<[^>]*>/g, "")
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/[`*]/g, "")
      .replace(/[^\p{L}\p{N}\s_-]/gu, "")
      .replace(/\s/g, "-")
    const count = seen.get(base) ?? 0
    seen.set(base, count + 1)
    return count === 0 ? base : `${base}-${count}`
  })
}

/**
 * Extract headings and links from Markdown without modifying it.
 * @param md - repository Markdown source.
 * @returns headings and references in document order.
 */
export function readMarkdown(md: string): { readonly headings: readonly MarkdownHeading[]; readonly references: readonly MarkdownReference[] } {
  const lines = md.split(/\r?\n/)
  const rawHeadings: { text: string; line: number }[] = []
  const rawLinks: (InlineMarkdownLink & { line: number; snippet: string })[] = []
  let fence: string | undefined
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? ""
    const fenceMatch = /^\s{0,3}(`{3,}|~{3,})/.exec(line)
    if (fenceMatch !== null) {
      const marker = fenceMatch[1] ?? ""
      if (fence === undefined) fence = marker[0]
      else if (marker[0] === fence) fence = undefined
      continue
    }
    if (fence !== undefined) continue
    const atx = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line)
    if (atx !== null) rawHeadings.push({ text: atx[2] ?? "", line: index + 1 })
    for (const link of linksInLine(line)) {
      rawLinks.push({ ...link, line: index + 1, snippet: line.trim() })
    }
  }
  const slugs = headingSlugs(rawHeadings.map(heading => heading.text))
  const headings: MarkdownHeading[] = rawHeadings.map((heading, index) => ({
    slug: slugs[index] ?? "", text: heading.text.replace(/`([^`]*)`/g, "$1").replace(/[*_~]/g, ""), line: heading.line,
  }))
  const references: MarkdownReference[] = rawLinks.map((link) => {
    const enclosing = [...headings].reverse().find(heading => heading.line <= link.line)
    return {
      target: parseLinkTarget(link.href), authorText: link.authorText, href: link.href,
      line: link.line, snippet: link.snippet, section: enclosing?.slug ?? "",
    }
  })
  return { headings, references }
}

/**
 * Extract only the links of repository Markdown.
 * @param md - repository Markdown source.
 * @returns references in document order.
 */
export function extractMarkdownReferences(md: string): readonly MarkdownReference[] {
  return readMarkdown(md).references
}

/** One Markdown-style inline link found anywhere in a line of prose. */
export interface InlineMarkdownLink {
  /** Text the author wrote between the brackets. */
  readonly authorText: string
  /** Destination as written. */
  readonly href: string
}

/**
 * Find inline links in one line, skipping inline code spans, escapes and images.
 *
 * Shared by repository Markdown extraction and the Markdown projection of hosted
 * documents (orders, quotes, tables, notifications), which carry links as text
 * rather than block nodes.
 * @param line - one line of Markdown-flavoured prose.
 * @returns links in reading order.
 */
export function linksInMarkdownLine(line: string): readonly InlineMarkdownLink[] {
  return linksInLine(line)
}

/**
 * Separate a link destination into path and anchor.
 * @param href - destination as written.
 * @returns parsed target.
 */
export function parseLinkTarget(href: string): MarkdownTarget {
  if (href.startsWith("matter://doc/")) return { kind: "doc", ref: decodeURIComponent(href.slice("matter://doc/".length).split(/[?#]/)[0] ?? "") }
  if (href.startsWith("matter://issue/")) return { kind: "issue", ref: decodeURIComponent(href.slice("matter://issue/".length).split(/[?#]/)[0] ?? "") }
  if (/^[a-z][a-z0-9+.-]*:/i.test(href)) return { kind: "url", ref: href }
  if (href.startsWith("#")) return { kind: "anchor", anchor: decodeURIComponent(href.slice(1)) }
  const hash = href.indexOf("#")
  const path = (hash < 0 ? href : href.slice(0, hash)).split("?")[0] ?? ""
  const anchor = hash < 0 ? "" : decodeURIComponent(href.slice(hash + 1))
  return { kind: "repo", path: decodeURIComponent(path), anchor }
}

/**
 * Resolve a repository-relative link against the source file's path.
 * @param fromPath - repository path of the file containing the link.
 * @param target - relative path as written; an empty path or a bare `#anchor`
 *   stays on the source file.
 * @returns normalized repository path, or `undefined` when it escapes the root.
 */
export function resolveRepoPath(fromPath: string, target: string): string | undefined {
  if (target === "" || target.startsWith("#")) return fromPath
  if (target.startsWith("/")) return undefined
  const parts = fromPath.split("/").slice(0, -1)
  for (const segment of target.split("/")) {
    if (segment === "" || segment === ".") continue
    if (segment === "..") {
      if (parts.length === 0) return undefined
      parts.pop()
    } else parts.push(segment)
  }
  return parts.join("/")
}

/**
 * Find inline Markdown links on one line, skipping code spans and images.
 * @param line - one Markdown source line.
 * @returns labels and destinations.
 */
function linksInLine(line: string): InlineMarkdownLink[] {
  const found: InlineMarkdownLink[] = []
  let i = 0
  while (i < line.length) {
    const ch = line[i]
    if (ch === "`") {
      let ticks = 1
      while (line[i + ticks] === "`") ticks += 1
      const close = line.indexOf("`".repeat(ticks), i + ticks)
      if (close >= 0) { i = close + ticks; continue }
      i += ticks
      continue
    }
    if (ch === "\\") { i += 2; continue }
    const image = ch === "!" && line[i + 1] === "["
    if (ch === "[" || image) {
      const start = image ? i + 1 : i
      const closeLabel = matching(line, start, "[", "]")
      if (closeLabel >= 0 && line[closeLabel + 1] === "(") {
        const closeDest = matching(line, closeLabel + 1, "(", ")")
        if (closeDest >= 0) {
          const label = line.slice(start + 1, closeLabel)
          const rawDest = line.slice(closeLabel + 2, closeDest).trim()
          const dest = /^<([^>]*)>/.exec(rawDest)?.[1] ?? rawDest.split(/\s+/)[0] ?? ""
          if (!image) found.push({ authorText: plainLabel(label), href: dest })
          i = closeDest + 1
          continue
        }
      }
    }
    i += 1
  }
  return found
}

function matching(line: string, openAt: number, open: string, close: string): number {
  const escapes = line[openAt] === "("
  let depth = 0
  for (let i = openAt; i < line.length; i += 1) {
    const ch = line[i]
    if (ch === "\\" && escapes) { i += 1; continue }
    if (ch === open) depth += 1
    else if (ch === close) {
      depth -= 1
      if (depth === 0) return i
    }
  }
  return -1
}

function plainLabel(label: string): string {
  return label.replace(/`([^`]*)`/g, "$1").replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[*_~]/g, "").trim()
}
