/**
 * Activity body Markdown: the shared domain block subset at the activity card's
 * 13px / 19px density, with lightweight inline emphasis and code spans. No
 * Markdown dependency and no HTML injection are used.
 *
 * @module @matter/ui-matter/client/detail/activity/ActivityMarkdown
 */

import type { ReactNode } from "react"
import { markdownBlocks, type MarkdownBlock } from "../../domain/index.ts"
import css from "./activity.module.css"

interface InlineToken {
  readonly kind: "strong" | "em" | "code"
  readonly text: string
}

const TOKEN_START = "\uE000"
const TOKEN_END = "\uE001"

function replaceInline(line: string, tokens: InlineToken[]): string {
  return line.replace(/`([^`]+)`|\*\*([^*]+)\*\*|\*([^*\n]+)\*/g, (_match, code: string | undefined, strong: string | undefined, em: string | undefined) => {
    const index = tokens.length
    if (code !== undefined) tokens.push({ kind: "code", text: code })
    else if (strong !== undefined) tokens.push({ kind: "strong", text: strong })
    else tokens.push({ kind: "em", text: em ?? "" })
    return `${TOKEN_START}${String(index)}${TOKEN_END}`
  })
}

function prepareMarkdown(markdown: string): { readonly source: string; readonly tokens: readonly InlineToken[] } {
  const tokens: InlineToken[] = []
  let fenced = false
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n").map((line) => {
    if (line.trimStart().startsWith("```")) {
      fenced = !fenced
      return line
    }
    if (fenced) return line
    return replaceInline(line, tokens)
  })
  return { source: lines.join("\n"), tokens }
}

function renderInline(text: string, tokens: readonly InlineToken[]): readonly ReactNode[] {
  const parts = text.split(/(\uE000\d+\uE001)/g)
  return parts.map((part, partIndex) => {
    if (part === "") return null
    if (!part.startsWith(TOKEN_START) || !part.endsWith(TOKEN_END)) return part
    const index = Number(part.slice(1, -1))
    const token = tokens[index]
    if (token === undefined) return part
    if (token.kind === "code") return <code className={css.mdInlineCode} key={partIndex}>{token.text}</code>
    if (token.kind === "strong") return <strong className={css.mdStrong} key={partIndex}>{token.text}</strong>
    return <em className={css.mdEm} key={partIndex}>{token.text}</em>
  })
}

function MarkdownBlockView({ block, tokens }: { readonly block: MarkdownBlock; readonly tokens: readonly InlineToken[] }): ReactNode {
  switch (block.kind) {
    case "heading":
      return block.level <= 2
        ? <h4 className={css.mdHeading}>{renderInline(block.text, tokens)}</h4>
        : <h5 className={css.mdHeading}>{renderInline(block.text, tokens)}</h5>
    case "paragraph":
      return <p className={css.mdParagraph}>{renderInline(block.text, tokens)}</p>
    case "list":
      return block.ordered
        ? <ol className={css.mdList} data-ordered="true">{block.items.map((item, index) => <li className={css.mdListItem} key={index}>{renderInline(item, tokens)}</li>)}</ol>
        : <ul className={css.mdList} data-ordered="false">{block.items.map((item, index) => <li className={css.mdListItem} key={index}>{renderInline(item, tokens)}</li>)}</ul>
    case "code":
      return <pre className={css.mdCode}><code>{block.text}</code></pre>
    default:
      return null
  }
}

/**
 * Render one activity Markdown body.
 * @param props - Markdown text and optional muted tone for event notes.
 * @returns rendered blocks, or null for empty text.
 */
export function ActivityMarkdown(props: { readonly text: string; readonly muted?: boolean }): ReactNode {
  const { text, muted = false } = props
  if (text.trim() === "") return null
  const { source, tokens } = prepareMarkdown(text)
  const blocks = markdownBlocks(source)
  return (
    <div className={css.markdown} data-muted={muted ? "true" : undefined}>
      {blocks.map((block, index) => <MarkdownBlockView key={index} block={block} tokens={tokens} />)}
    </div>
  )
}
