/**
 * Plain Markdown projection of a body: a lightweight fallback while the block
 * editor is still loading, and the body source for a `MatterIssueSource` that
 * offers no references projection. Sources that expose `getIssueReferences` /
 * `getDocumentReferences` are rendered by `ProjectedBody` instead.
 *
 * @module @matter/ui-matter/client/views/IssueBodyProjection
 */

import type { ReactNode } from "react"
import { markdownBlocks, type MarkdownBlock } from "../domain/index.ts"
import type { Translate } from "../locale.ts"
import css from "./detail.module.css"

/** Render one simple Markdown block. */
function Block({ block }: { readonly block: MarkdownBlock }): ReactNode {
  switch (block.kind) {
    case "heading":
      return block.level <= 2
        ? <h3 className={css.heading2}>{block.text}</h3>
        : <h4 className={css.heading3}>{block.text}</h4>
    case "paragraph":
      return <p className={css.paragraph}>{block.text}</p>
    case "list":
      return block.ordered
        ? <ol className={css.list}>{block.items.map((item, index) => <li key={index}>{item}</li>)}</ol>
        : <ul className={css.list}>{block.items.map((item, index) => <li key={index}>{item}</li>)}</ul>
    case "code":
      return <pre className={css.code}><code>{block.text}</code></pre>
    default:
      return null
  }
}

/**
 * Render the Markdown projection of a body.
 * @param props - Markdown text and dictionary lookup.
 * @returns projected blocks or the empty hint.
 */
export function IssueBodyProjection(props: { readonly md?: string; readonly t: Translate }): ReactNode {
  const { md, t } = props
  const blocks = md === undefined || md.trim() === "" ? [] : markdownBlocks(md)
  if (blocks.length === 0) return <p className={css.muted}>{t("descriptionEmpty")}</p>
  return <>{blocks.map((block, index) => <Block key={index} block={block} />)}</>
}
