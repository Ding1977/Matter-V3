/**
 * Read-only renderer for host block trees the editable editor cannot round-trip.
 *
 * The block editor only owns the editable subset (paragraph, heading, lists,
 * todo, quote, divider, code, image, table, callout, toggle, issueRef, docRef).
 * When a document contains other blocks (for example mermaid, or a toggle whose
 * children hold an unsupported block), the editor boundary degrades to this
 * renderer instead of throwing, so stored content stays visible without opening
 * an edit surface that could silently flatten it. Container children (toggle,
 * columns, syncedBlock) are expanded recursively; issueRef/docRef render as
 * read-only reference cards; unknown blocks still show their labeled fallback
 * note. Rendering of table, callout and reference blocks remains available
 * here for callers that show a host tree read-only.
 *
 * @module @matter/ui-matter/client/editor/ReadonlyHostBlocks
 */

import { createElement, type CSSProperties, type ReactNode } from "react"
import type { Block, InlineNode, Mark } from "@matter/blocks"
import css from "./readonly-blocks.module.css"

/** Props for {@link ReadonlyHostBlocks}. */
export interface ReadonlyHostBlocksProps {
  /** Host block tree to render. */
  readonly blocks: readonly Block[]
  /** Accessible name for the read-only block group. */
  readonly ariaLabel?: string
  /** Extra class applied to the read-only root. */
  readonly className?: string
}

/** Schemes an ordinary link may use; anything else renders as literal text. */
function safeHref(href: string): boolean {
  return /^(https?:|mailto:)/i.test(href.trim())
}

/** Wrap one inline node in its marks. */
function withMarks(content: ReactNode, marks: readonly Mark[] | undefined): ReactNode {
  let wrapped = content
  for (const mark of marks ?? []) {
    switch (mark.type) {
      case "bold": wrapped = <strong>{wrapped}</strong>; break
      case "italic": wrapped = <em>{wrapped}</em>; break
      case "underline": wrapped = <u>{wrapped}</u>; break
      case "strike": wrapped = <s>{wrapped}</s>; break
      case "code": wrapped = <code className={css.inlineCode}>{wrapped}</code>; break
      case "color": wrapped = <span style={{ color: mark.value } as CSSProperties}>{wrapped}</span>; break
    }
  }
  return wrapped
}

/** Render one inline node. */
function InlineOne({ node }: { readonly node: InlineNode }): ReactNode {
  switch (node.type) {
    case "text":
      return <>{withMarks(node.text, node.marks)}</>
    case "mention":
      return <span className={css.mention}>@{node.label}</span>
    case "link": {
      const children = <InlineNodes nodes={node.children} />
      if (!safeHref(node.href)) return <span>{children}</span>
      return <a className={css.inlineLink} href={node.href} target="_blank" rel="noreferrer">{children}</a>
    }
    case "code":
      return <code className={css.inlineCode}>{node.text}</code>
    case "hardBreak":
      return <br />
  }
}

/** Render an inline node list. */
function InlineNodes({ nodes }: { readonly nodes: readonly InlineNode[] }): ReactNode {
  return <>{nodes.map((node, index) => <InlineOne key={index} node={node} />)}</>
}

/** Heading level clamped to 1–6, mapped to a safe tag and style class. */
function headingProps(level: number): { readonly tag: string; readonly className: string } {
  const clamped = Math.min(6, Math.max(1, Math.round(level)))
  const className = clamped <= 2 ? css.heading2 : clamped === 3 ? css.heading3 : css.heading4
  return { tag: `h${clamped}`, className }
}

/** Render one table from its row matrix; the first row becomes the header. */
function ReadonlyTable({ rows }: { readonly rows: readonly (readonly string[])[] }): ReactNode {
  if (rows.length === 0) return null
  const [header, ...body] = rows
  return (
    <div className={css.tableWrap}>
      <table className={css.table}>
        {header === undefined
          ? null
          : (
            <thead>
              <tr>{header.map((cell, index) => <th key={index} className={css.tableHeadCell}>{cell}</th>)}</tr>
            </thead>
          )}
        <tbody>
          {body.map((row, rowIndex) => (
            <tr key={rowIndex}>{row.map((cell, cellIndex) => <td key={cellIndex} className={css.tableCell}>{cell}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/** Best-effort literal text for a block this renderer does not know. */
function fallbackText(raw: Record<string, unknown>): string {
  const inline = raw["inline"]
  if (Array.isArray(inline)) {
    const text = inline
      .map(node => (typeof node === "object" && node !== null && typeof (node as { readonly text?: unknown }).text === "string"
        ? (node as { readonly text: string }).text
        : ""))
      .join("")
    if (text !== "") return text
  }
  for (const key of ["code", "title", "url", "name"]) {
    const value = raw[key]
    if (typeof value === "string" && value !== "") return value
  }
  const rows = raw["rows"]
  if (Array.isArray(rows)) {
    return rows
      .map(row => (Array.isArray(row) ? row.filter(cell => typeof cell === "string").join(" · ") : ""))
      .filter(line => line !== "")
      .join(" / ")
  }
  return ""
}

/** Render the children of a host container recursively. */
function ReadonlyChildren({ blocks }: { readonly blocks: readonly Block[] }): ReactNode {
  return (
    <div className={css.containerChildren}>
      {blocks.map(child => <ReadonlyBlock key={child.id} block={child} />)}
    </div>
  )
}

/** Render one host block. */
function ReadonlyBlock({ block }: { readonly block: Block }): ReactNode {
  switch (block.type) {
    case "paragraph":
      return <p className={css.paragraph}><InlineNodes nodes={block.inline} /></p>
    case "heading": {
      const { tag, className } = headingProps(block.level)
      return createElement(tag, { className }, <InlineNodes nodes={block.inline} />)
    }
    case "bulletList":
      return (
        <ul className={css.list}>
          {block.items.map((item, index) => <li key={index}><InlineNodes nodes={item} /></li>)}
        </ul>
      )
    case "orderedList": {
      const start = block.start !== undefined && block.start !== 1 ? block.start : undefined
      return (
        <ol className={css.list} start={start}>
          {block.items.map((item, index) => <li key={index}><InlineNodes nodes={item} /></li>)}
        </ol>
      )
    }
    case "todo":
      return (
        <p className={css.todoRow}>
          <input type="checkbox" checked={block.checked} readOnly disabled aria-label={block.checked ? "done" : "todo"} />
          <span><InlineNodes nodes={block.inline} /></span>
        </p>
      )
    case "quote":
      return <blockquote className={css.quote}><InlineNodes nodes={block.inline} /></blockquote>
    case "divider":
      return <hr className={css.divider} />
    case "code":
      return (
        <pre className={css.code} data-language={block.language}>
          <code>{block.code}</code>
        </pre>
      )
    case "image":
      return (
        <figure className={css.figure}>
          <img className={css.image} src={block.url} alt={block.caption ?? ""} loading="lazy" referrerPolicy="no-referrer" />
          {block.caption !== undefined && block.caption !== "" ? <figcaption className={css.caption}>{block.caption}</figcaption> : null}
        </figure>
      )
    case "table":
      return <ReadonlyTable rows={block.rows} />
    case "callout": {
      const tone = block.tone ?? "info"
      return (
        <div className={css.callout} data-tone={tone} role="note">
          <InlineNodes nodes={block.inline} />
        </div>
      )
    }
    case "toggle":
      return (
        <div className={css.container} data-readonly-container="toggle" role="group">
          {block.title === "" ? null : <div className={css.toggleTitle}>{block.title}</div>}
          <ReadonlyChildren blocks={block.children} />
        </div>
      )
    case "issueRef":
      return (
        <div className={css.reference} data-reference-kind="issueRef" role="note">
          <span className={css.referenceKind}>{block.type}</span>
          <span className={css.referenceRef}>{block.ref}</span>
        </div>
      )
    case "docRef":
      return (
        <div className={css.reference} data-reference-kind="docRef" role="note">
          <span className={css.referenceKind}>{block.type}</span>
          <span className={css.referenceRef}>{block.ref}</span>
        </div>
      )
    case "columns":
      return (
        <div className={css.container} data-readonly-container="columns" role="group">
          <ReadonlyChildren blocks={block.children} />
        </div>
      )
    case "syncedBlock":
      return (
        <div className={css.container} data-readonly-container="syncedBlock" role="group">
          <ReadonlyChildren blocks={block.children} />
        </div>
      )
    default: {
      const raw = block as unknown as Record<string, unknown>
      const blockType = typeof raw["type"] === "string" ? raw["type"] : "unknown"
      const text = fallbackText(raw)
      return (
        <div className={css.unsupported} data-readonly-unsupported={blockType} role="note">
          <span className={css.unsupportedBadge}>{blockType}</span>
          {text !== "" ? <span className={css.unsupportedText}>{text}</span> : null}
        </div>
      )
    }
  }
}

/**
 * Render a host block tree read-only; unknown blocks degrade to a labeled note
 * with their literal text instead of disappearing.
 * @param props - host blocks, accessible name and optional class.
 * @returns the read-only block group.
 */
export function ReadonlyHostBlocks(props: ReadonlyHostBlocksProps): ReactNode {
  const { blocks, ariaLabel, className } = props
  const rootClass = className === undefined ? css.root : `${css.root} ${className}`
  return (
    <div className={rootClass} role="group" aria-label={ariaLabel} data-matter-readonly-blocks="">
      {blocks.map(block => <ReadonlyBlock key={block.id} block={block} />)}
    </div>
  )
}
