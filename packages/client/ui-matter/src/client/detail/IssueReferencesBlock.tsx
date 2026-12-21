/**
 * Work-item references block: reads the reader-filtered references projection
 * for the owning work item and lists what it cites, what cites it, and which
 * documents are linked to it through `document_link`. The block reads on
 * mount, when the work item changes and on retry; a late or stale answer never
 * overwrites a newer read. It lists relations only and never draws a graph and
 * does not repeat the body, which the detail page renders in its own block.
 *
 * @module @matter/ui-matter/client/detail/IssueReferencesBlock
 */

import { useEffect, useRef, useState, type ReactNode } from "react"
import type { DocumentReferencesDto, IssueReferencesDto } from "@matter/references-controller/types"
import type { MatterIssueSource } from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import { hasReferenceRows, ReferenceLists } from "../views/ReferenceLists.tsx"
import css from "../views/detail.module.css"

/** Props of the work-item references block. */
export interface IssueReferencesBlockProps {
  /** Source that serves the read-only references projection. */
  readonly source: MatterIssueSource
  /** Owning work-item id; omit when reading a document. */
  readonly issueId?: string
  /** Owning document id; switches to the document references projection. */
  readonly documentId?: string
  /** Dictionary lookup. */
  readonly t: Translate
}

/** Load state of the work-item references projection. */
type LoadState =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly dto: IssueReferencesDto | DocumentReferencesDto }
  | { readonly status: "error"; readonly message: string }

/**
 * Render reference lists for one work item.
 * @param props - source, work-item id and dictionary.
 * @returns a visible loading, error or unavailable state, or the reference groups.
 */
export function IssueReferencesBlock({ source, issueId, documentId, t }: IssueReferencesBlockProps): ReactNode {
  const entityId = documentId ?? issueId ?? ""
  const documentMode = documentId !== undefined
  const [state, setState] = useState<LoadState>({ status: "loading" })
  const [reload, setReload] = useState(0)
  const alive = useRef(true)
  const request = useRef(0)

  useEffect(() => {
    const subscribe = source.subscribeChanges
    if (subscribe === undefined) return
    return subscribe((change) => {
      if (change.kind === "reset" || change.kind === "issue" || change.kind === "document") {
        setReload((value) => value + 1)
      }
    })
  }, [source])

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      request.current += 1
    }
  }, [])

  useEffect(() => {
    const readDocument = source.getDocumentReferences
    const readIssue = source.getIssueReferences
    if (documentMode ? readDocument === undefined : readIssue === undefined) return
    const seq = ++request.current
    setState({ status: "loading" })
    void (async () => {
      try {
        const dto: IssueReferencesDto | DocumentReferencesDto = documentMode
          ? await readDocument!.call(source, entityId)
          : await readIssue!.call(source, entityId)
        if (!alive.current || seq !== request.current) return
        setState({ status: "ready", dto })
      } catch (caught: unknown) {
        if (!alive.current || seq !== request.current) return
        setState({ status: "error", message: caught instanceof Error ? caught.message : String(caught) })
      }
    })()
  }, [source, entityId, documentMode, reload])

  if (state.status === "loading") {
    return <p className={css.linkStatus} role="status" data-issue-references-block="loading">{t("refsLoading")}</p>
  }
  if (state.status === "error") {
    return (
      <div className={css.linkError} role="alert" data-issue-references-block="error">
        <span>{t("refsLoadFailed")}：{state.message}</span>
        <button
          type="button"
          className={css.linkRetry}
          data-issue-references-retry
          onClick={() => { setReload((value) => value + 1) }}
        >
          {t("refsRetry")}
        </button>
      </div>
    )
  }
  const dto = state.dto
  if (dto.status === "unavailable") {
    return <p className={css.linkStatus} role="status" data-issue-references-block="unavailable">{t("projectionUnavailable")}</p>
  }
  return (
    <div className={css.referenceBlock} data-issue-references-block="ready" data-references-content-status={dto.contentStatus}>
      {dto.contentStatus === "source-unavailable"
        ? <p className={css.linkStatus} role="alert" data-issue-references-content="source-unavailable">{t("projectionSourceUnavailable")}</p>
        : null}
      {hasReferenceRows(dto)
        ? <ReferenceLists dto={dto as never} source={source} t={t} />
        : <p className={css.linkStatus} role="status" data-reference-lists-empty="true">{t("refsNone")}</p>}
    </div>
  )
}
