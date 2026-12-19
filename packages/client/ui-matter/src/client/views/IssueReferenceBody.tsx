/**
 * Read-only body of a work item when the inline editor is not available.
 * A source that exposes `getIssueReferences` is read through the host's
 * visibility-filtered projection; a source without it keeps the plain Markdown
 * projection so local and sample sources still read.
 *
 * @module @matter/ui-matter/client/views/IssueReferenceBody
 */

import { useEffect, useState, type ReactNode } from "react"
import type { IssueReferencesDto } from "@matter/references-controller/types"
import type { MatterIssueSource } from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import { IssueBodyProjection } from "./IssueBodyProjection.tsx"
import { ProjectedBody } from "./ProjectedBody.tsx"
import css from "./detail.module.css"

/** Load state of the host-projected issue body. */
type BodyState =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly dto: IssueReferencesDto }
  | { readonly status: "error"; readonly message: string }

/** Props of the read-only issue body. */
export interface IssueReferenceBodyProps {
  /** Source that may expose `getIssueReferences`. */
  readonly source: MatterIssueSource
  /** Work item whose body is shown. */
  readonly issueId: string
  /** Plain Markdown projection used when the source has no references surface. */
  readonly md?: string
  /** Dictionary lookup. */
  readonly t: Translate
}

/**
 * Render a work item body without editing controls.
 * @param props - source, issue id, fallback Markdown and dictionary.
 * @returns the projected body or a visible load failure with retry.
 */
export function IssueReferenceBody({ source, issueId, md, t }: IssueReferenceBodyProps): ReactNode {
  const read = typeof source.getIssueReferences === "function" ? source.getIssueReferences : undefined
  const [state, setState] = useState<BodyState>({ status: "loading" })
  const [reload, setReload] = useState(0)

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
    if (read === undefined) return
    let alive = true
    setState({ status: "loading" })
    read.call(source, issueId).then((dto) => {
      if (alive) setState({ status: "ready", dto })
    }).catch((error: unknown) => {
      if (alive) setState({ status: "error", message: error instanceof Error ? error.message : String(error) })
    })
    return () => { alive = false }
  }, [source, issueId, read, reload])

  if (read === undefined) return <IssueBodyProjection md={md} t={t} />
  if (state.status === "loading") return <p className={css.muted} role="status">{t("loading")}</p>
  if (state.status === "error") {
    return (
      <div className={css.errorBox} role="alert" data-issue-references-status="error">
        <span>{t("projectionUnavailable")}：{state.message}</span>
        <button type="button" className={css.textBtn} onClick={() => { setReload((value) => value + 1) }}>{t("retry")}</button>
      </div>
    )
  }
  if (state.dto.status === "unavailable") {
    return <p className={css.muted} role="status" data-issue-references-status="unavailable">{t("projectionUnavailable")}</p>
  }
  return <ProjectedBody nodes={state.dto.nodes} contentStatus={state.dto.contentStatus} t={t} />
}
