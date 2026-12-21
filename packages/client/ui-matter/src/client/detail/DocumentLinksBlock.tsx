/**
 * Document work-item links block: reads `document_link` summaries for this
 * document and renders each linked work item with its delivery role capsule.
 *
 * @module @matter/ui-matter/client/detail/DocumentLinksBlock
 */

import { useEffect, useState, type ReactNode } from "react"
import type { DocumentLinkSummaryDto, MatterIssueSource } from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import { Capsule, statusCapsuleTone } from "../components/Capsule.tsx"
import { roleLabelKey, statusLabelKey } from "../domain/index.ts"
import css from "../views/detail.module.css"

/** Props of the document links block. */
export interface DocumentLinksBlockProps {
  /** Source exposing listDocumentLinks. */
  readonly source: MatterIssueSource
  /** Document whose links are read. */
  readonly documentId: string
  /** Dictionary lookup. */
  readonly t: Translate
}

type Load =
  | { readonly status: "loading" }
  | { readonly status: "unavailable" }
  | { readonly status: "error"; readonly message: string }
  | { readonly status: "ready"; readonly links: readonly DocumentLinkSummaryDto[] }

/**
 * Render linked work items.
 * @param props - source, document id and dictionary.
 * @returns the links block.
 */
export function DocumentLinksBlock({ source, documentId, t }: DocumentLinksBlockProps): ReactNode {
  const read = source.listDocumentLinks
  const [state, setState] = useState<Load>(() => read === undefined ? { status: "unavailable" } : { status: "loading" })
  const [reload, setReload] = useState(0)

  useEffect(() => {
    if (read === undefined) {
      setState({ status: "unavailable" })
      return
    }
    let alive = true
    setState({ status: "loading" })
    read.call(source, documentId).then((links) => {
      if (alive) setState({ status: "ready", links })
    }).catch((error: unknown) => {
      if (alive) setState({ status: "error", message: error instanceof Error ? error.message : String(error) })
    })
    return () => { alive = false }
  }, [source, documentId, read, reload])

  useEffect(() => {
    const subscribe = source.subscribeChanges
    if (subscribe === undefined) return
    return subscribe((change) => {
      if (change.kind === "reset" || change.kind === "issue" || change.kind === "document") {
        setReload((value) => value + 1)
      }
    })
  }, [source])

  if (state.status === "unavailable") return <p className={css.linkStatus}>{t("docLinksUnavailable")}</p>
  if (state.status === "loading") return <p className={css.linkStatus} role="status">{t("loading")}</p>
  if (state.status === "error") {
    return (
      <div className={css.linkError} role="alert">
        <span>{state.message}</span>
        <button type="button" className={css.linkRetry} onClick={() => { setReload((value) => value + 1) }}>{t("retry")}</button>
      </div>
    )
  }
  if (state.links.length === 0) return <p className={css.linkStatus} data-doc-links-empty="">{t("docLinksEmpty")}</p>
  return (
    <ul className={css.links} data-doc-links="">
      {state.links.map((link) => (
        <li key={`${link.issueId}:${link.role}`} className={css.linkRow} data-doc-link={link.issueId}>
          <span className={css.linkHead}>
            <span className={css.linkId}>{link.issueId}</span>
            <span className={css.linkTitle}>{link.title ?? link.issueId}</span>
            <Capsule label={t(roleLabelKey(link.role))} dot={false} />
            {link.status === undefined
              ? null
              : (
                <Capsule
                  label={t(statusLabelKey(link.status))}
                  tone={statusCapsuleTone(link.status)}
                  dot
                />
              )}
          </span>
        </li>
      ))}
    </ul>
  )
}
