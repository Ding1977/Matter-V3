/**
 * Read-only renderer for the host-projected body nodes returned by the
 * references Remote surface (`getDocumentReferences` / `getIssueReferences`).
 * The renderer trusts nothing: unknown node kinds, missing fields, and unknown
 * inline runs degrade to the author's literal text or an explicit notice, never
 * to blank space.
 *
 * No `dangerouslySetInnerHTML`, no HTML injection from author text. Link
 * destinations are kept as written for ordinary http(s)/mailto targets; other
 * schemes render as plain text so a projection cannot smuggle script URLs.
 *
 * A host that reports node positions may also ask for one node to be brought
 * into view. Positions are node-level only: a hosted node is a block, a
 * repository Markdown node starts at its reported line and may span several
 * lines. The renderer therefore highlights a whole node, never a character
 * range. Without positions and focus the output is identical to the plain body.
 *
 * @module @matter/ui-matter/client/views/ProjectedBody
 */

import { createElement, useEffect, useRef, type CSSProperties, type ReactNode } from "react"
import type {
  ProjectionInlineDto,
  ProjectionNodeDto,
  ProjectionNodeLocatorDto,
  ProjectionTableRowDto,
  UnavailableReferencesDto,
} from "@matter/references-controller/types"
import type { Translate } from "../locale.ts"
import css from "./detail.module.css"

/** Props shared by every read-only body surface. */
export interface ProjectedBodyProps {
  /** Projection nodes as returned by the host; absent or empty renders the empty hint. */
  readonly nodes?: readonly ProjectionNodeDto[]
  /** Host content status: `source-unavailable` means the stored body could not be read. */
  readonly contentStatus?: string
  /** Dictionary lookup. */
  readonly t: Translate
  /**
   * Node positions reported by the host, one per body node in node order.
   * Absent or length-mismatched positions add no locator attributes.
   */
  readonly nodeLocators?: readonly ProjectionNodeLocatorDto[]
  /** Node to highlight and scroll into view; ignored unless positions are reported. */
  readonly focus?: ProjectedBodyFocus
}

/** The one node a reference view should bring into view. */
export interface ProjectedBodyFocus {
  /** Zero-based index into `nodes`. */
  readonly index: number
  /** Bumped by the caller each time the reader asks to jump again to the same node. */
  readonly nonce?: number
}

/** Position metadata handed to one rendered node. */
interface NodePosition {
  readonly locator: ProjectionNodeLocatorDto
  readonly focused: boolean
  readonly onElement?: (element: Element | null) => void
}

/** Mark names the projection can carry; unknown marks are ignored. */
const MARK_TAGS: Readonly<Record<string, string>> = {
  bold: "strong",
  italic: "em",
  underline: "u",
  strike: "s",
  strikethrough: "s",
  code: "code",
}

/** Schemes an ordinary link may use; anything else renders as literal text. */
function safeHref(href: string): boolean {
  const trimmed = href.trim()
  if (trimmed === "") return false
  // Relative in-app references (a leading slash or hash) stay plain text here:
  // this surface only opens explicit web or mail destinations.
  return /^(https?:|mailto:)/i.test(trimmed)
}

/** Render one inline run with its marks, preserving the author's literal text. */
function InlineRun({ run }: { readonly run: ProjectionInlineDto }): ReactNode {
  const marks = run.marks ?? []
  let style: CSSProperties | undefined
  if (run.color !== undefined) style = { color: run.color }
  let content: ReactNode
  if (run.kind === "hardBreak") {
    content = <br />
  } else if (run.kind === "link") {
    const href = run.href ?? ""
    const label = run.text ?? href
    if (!safeHref(href)) {
      content = <span className={css.linkFallback}>{label}</span>
    } else {
      content = (
        <a className={css.inlineLink} href={href} rel="noreferrer noopener" target="_blank" data-projection-link={href}>
          {label}
        </a>
      )
    }
  } else if (run.kind === "mention") {
    content = <span className={css.mention} data-member-id={run.memberId}>{run.text ?? (run.label !== undefined ? `@${run.label}` : "")}</span>
  } else if (run.kind === "code") {
    content = <code className={css.inlineCode}>{run.text ?? ""}</code>
  } else if (run.kind === "text") {
    content = <>{run.text ?? ""}</>
  } else {
    // Unknown inline kind: keep whatever literal text the run carried.
    content = <>{run.text ?? ""}</>
  }
  for (const mark of marks) {
    const tag = MARK_TAGS[mark]
    if (tag === undefined) continue
    if (tag === "code") {
      // Code mark wraps the text in <code> in addition to any other mark.
      content = <code className={css.inlineCode}>{content}</code>
    } else {
      content = createElement(tag, null, content)
    }
  }
  if (style !== undefined) content = <span style={style}>{content}</span>
  return <>{content}</>
}

/** Render an inline run list; absent or empty runs render nothing. */
function Inline({ runs }: { readonly runs?: readonly ProjectionInlineDto[] }): ReactNode {
  if (runs === undefined || runs.length === 0) return null
  return <>{runs.map((run, index) => <InlineRun key={index} run={run} />)}</>
}

/** One table row, padded or trimmed to the header width. */
function TableRow({ row, header }: { readonly row: ProjectionTableRowDto; readonly header: boolean }): ReactNode {
  const cells = row.cells ?? []
  if (header) {
    return <tr>{cells.map((cell, index) => <th key={index} className={css.tableHeadCell}>{cell}</th>)}</tr>
  }
  return <tr>{cells.map((cell, index) => <td key={index} className={css.tableCell}>{cell}</td>)}</tr>
}

/** Heading level clamped to 1–6 and mapped to a semantic tag. */
function headingTag(level: number | undefined): string {
  const clamped = Math.min(6, Math.max(1, Math.round(level ?? 2)))
  return `h${clamped}`
}

/** Render one projection node, optionally tagged with its position and focus state. */
function ProjectedNode({ node, position }: { readonly node: ProjectionNodeDto; readonly position?: NodePosition }): ReactNode {
  // Locator attributes only exist when the host reported positions, so callers
  // that pass none keep the plain markup exactly as before.
  const focused = position?.focused === true
  const locatorAttrs: Record<string, unknown> = position === undefined
    ? {}
    : {
        "data-projection-locator": position.locator.locator,
        "data-projection-line": position.locator.line,
        ...(focused ? { "data-projection-focused": "true" } : {}),
      }
  const ref = focused ? position.onElement : undefined
  const focusClass = focused ? ` ${css.referenceFocus}` : ""
  switch (node.kind) {
    case "heading": {
      const tag = headingTag(node.level)
      const className = tag === "h1" || tag === "h2" ? css.heading2 : tag === "h3" ? css.heading3 : css.heading4
      return createElement(tag, { className: `${className}${focusClass}`, ...locatorAttrs, ref }, <Inline runs={node.inline} />)
    }
    case "paragraph":
      return <p className={`${css.paragraph}${focusClass}`} data-projection-node="paragraph" {...locatorAttrs} ref={ref}><Inline runs={node.inline} /></p>
    case "list": {
      const items = node.items ?? []
      if (items.length === 0) {
        if (position === undefined) return null
        return <span className={css.muted} data-projection-empty-node="true" {...locatorAttrs} ref={ref} />
      }
      const rendered = items.map((item, index) => <li key={index}><Inline runs={item.inline} /></li>)
      if (node.ordered === true) {
        const start = typeof node.start === "number" && Number.isFinite(node.start) && node.start !== 1 ? node.start : undefined
        return <ol className={`${css.list}${focusClass}`} start={start} {...locatorAttrs} ref={ref}>{rendered}</ol>
      }
      return <ul className={`${css.list}${focusClass}`} {...locatorAttrs} ref={ref}>{rendered}</ul>
    }
    case "todo":
      return (
        <p className={`${css.todoRow}${focusClass}`} {...locatorAttrs} ref={ref}>
          <input type="checkbox" checked={node.checked === true} readOnly disabled aria-label={node.checked === true ? "done" : "todo"} />
          <span><Inline runs={node.inline} /></span>
        </p>
      )
    case "quote":
      return <blockquote className={`${css.quote}${focusClass}`} {...locatorAttrs} ref={ref}><Inline runs={node.inline} /></blockquote>
    case "code":
      return (
        <pre className={`${css.code}${focusClass}`} data-language={node.language} {...locatorAttrs} ref={ref}>
          <code>{node.code ?? ""}</code>
        </pre>
      )
    case "table": {
      const rows = node.rows ?? []
      if (rows.length === 0) {
        if (position === undefined) return null
        return <span className={css.muted} data-projection-empty-node="true" {...locatorAttrs} ref={ref} />
      }
      const [head, ...body] = rows
      return (
        <div className={`${css.tableWrap}${focusClass}`} {...locatorAttrs} ref={ref}>
          <table className={css.table}>
            {head === undefined ? null : <thead><TableRow row={head} header /></thead>}
            <tbody>{body.map((row, index) => <TableRow key={index} row={row} header={false} />)}</tbody>
          </table>
        </div>
      )
    }
    case "divider":
      return <hr className={`${css.divider}${focusClass}`} {...locatorAttrs} ref={ref} />
    case "image": {
      const url = node.url ?? ""
      if (url === "") return <p className={`${css.paragraph}${focusClass}`} {...locatorAttrs} ref={ref}>{node.caption ?? ""}</p>
      return (
        <figure className={`${css.figure}${focusClass}`} {...locatorAttrs} ref={ref}>
          <img className={css.image} src={url} alt={node.caption ?? ""} loading="lazy" referrerPolicy="no-referrer" />
          {node.caption !== undefined && node.caption !== "" ? <figcaption className={css.caption}>{node.caption}</figcaption> : null}
        </figure>
      )
    }
    case "callout": {
      const tone = node.tone ?? "info"
      return (
        <div className={`${css.callout}${focusClass}`} data-tone={tone} role="note" {...locatorAttrs} ref={ref}>
          <Inline runs={node.inline} />
        </div>
      )
    }
    case "toggle":
      // The projection carries the toggle title as literal inline runs; the
      // children follow as separate nodes, so the title is a plain summary.
      return (
        <div className={`${css.toggle}${focusClass}`} data-toggle="true" {...locatorAttrs} ref={ref}>
          <div className={css.toggleTitle}><Inline runs={node.inline} /></div>
        </div>
      )
    case "unsupported": {
      const label = node.blockType !== undefined && node.blockType !== "" ? node.blockType : "unsupported"
      return (
        <div className={`${css.unsupported}${focusClass}`} data-projection-unsupported={label} role="note" {...locatorAttrs} ref={ref}>
          <span className={css.unsupportedBadge}>{label}</span>
          {node.text !== undefined && node.text !== ""
            ? <span className={css.unsupportedText}>{node.text}</span>
            : null}
        </div>
      )
    }
    default:
      // A node kind this client does not know about: never drop it silently.
      return (
        <div className={`${css.unsupported}${focusClass}`} data-projection-unsupported={node.kind} role="note" {...locatorAttrs} ref={ref}>
          <span className={css.unsupportedBadge}>{node.kind !== "" ? node.kind : "unknown"}</span>
          {node.text !== undefined && node.text !== "" ? <span className={css.unsupportedText}>{node.text}</span> : null}
        </div>
      )
  }
}

/**
 * Render projected reference nodes.
 * @param props - nodes, host content status, dictionary lookup, optional node positions and focus.
 * @returns the rendered body, an empty hint, or a visible source-unavailable notice.
 */
export function ProjectedBody({ nodes, contentStatus, t, nodeLocators, focus }: ProjectedBodyProps): ReactNode {
  const focusedElement = useRef<Element | null>(null)
  const focusIndex = focus?.index
  const focusNonce = focus?.nonce
  // Hooks run unconditionally, before the early returns below. A repeated jump
  // to the same node changes only `nonce`, which still re-runs the effect.
  useEffect(() => {
    if (focusIndex === undefined) return
    const element = focusedElement.current
    if (element !== null && typeof element.scrollIntoView === "function") {
      element.scrollIntoView({ block: "center" })
    }
  }, [focusIndex, focusNonce, nodes])
  if (contentStatus === "source-unavailable") {
    return <p className={css.unavailableNotice} role="alert" data-projection-status="source-unavailable">{t("projectionSourceUnavailable")}</p>
  }
  if (nodes === undefined || nodes.length === 0) {
    return <p className={css.muted} data-projection-empty="true">{t("descriptionEmpty")}</p>
  }
  // Positions are usable only when they line up one-to-one with the nodes; a
  // partial or missing list never tags a node with someone else's locator.
  const positioned = nodeLocators !== undefined && nodeLocators.length === nodes.length
  const activeIndex = positioned && focusIndex !== undefined && Number.isInteger(focusIndex) && focusIndex >= 0 && focusIndex < nodes.length
    ? focusIndex
    : -1
  return (
    <div className={css.projectedBody} data-projection-body="true">
      {nodes.map((node, index) => {
        const locator = positioned ? nodeLocators[index] : undefined
        const position: NodePosition | undefined = locator === undefined
          ? undefined
          : index === activeIndex
            ? { locator, focused: true, onElement: (element) => { focusedElement.current = element } }
            : { locator, focused: false }
        return <ProjectedNode key={index} node={node} position={position} />
      })}
    </div>
  )
}

/** Narrowing helper for an unavailable read; never renders an empty body. */
export function isUnavailableReferences(dto: { readonly status: string } | UnavailableReferencesDto): dto is UnavailableReferencesDto {
  return dto.status === "unavailable"
}
