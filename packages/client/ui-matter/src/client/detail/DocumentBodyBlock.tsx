/**
 * Document body block. Matter documents reuse the inline block editor with the
 * document content-revision channel; repository documents stay read-only and
 * render the host references projection (or the cached Markdown projection
 * when no projection is available).
 *
 * @module @matter/ui-matter/client/detail/DocumentBodyBlock
 */

import { useEffect, useState, type ReactNode } from "react"
import type { DocumentDto, MatterIssueSource } from "../contract/index.ts"
import type { DocumentReferencesDto } from "@matter/references-controller/types"
import type { Translate } from "../locale.ts"
import { IssueBodyEditor } from "../editor/IssueBodyEditor.tsx"
import { ProjectedBody } from "../views/ProjectedBody.tsx"
import { IssueBodyProjection } from "../views/IssueBodyProjection.tsx"
import css from "../views/detail.module.css"

/** Props of the document body block. */
export interface DocumentBodyBlockProps {
  /** Source exposing editor and references reads/writes. */
  readonly source: MatterIssueSource
  /** Document whose body is rendered. */
  readonly document: DocumentDto
  /** Dictionary lookup. */
  readonly t: Translate
  /** Propagate a saved content write back to the detail view. */
  readonly onDocumentUpdated: (document: DocumentDto) => void
}

/** Load state of the repository references projection. */
type ProjectionState =
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly message: string }
  | { readonly status: "ready"; readonly dto: DocumentReferencesDto }

/**
 * Reading projection for a repository document body.
 * @param props - source, document, dictionary.
 * @returns read-only body element.
 */
function RepositoryBody({ source, document: doc, t }: {
  readonly source: MatterIssueSource
  readonly document: DocumentDto
  readonly t: Translate
}): ReactNode {
  const read = source.getDocumentReferences
  const [state, setState] = useState<ProjectionState>({ status: "loading" })
  const [reload, setReload] = useState(0)

  useEffect(() => {
    if (read === undefined) return
    let alive = true
    setState({ status: "loading" })
    read.call(source, doc.id).then((dto) => {
      if (alive) setState({ status: "ready", dto })
    }).catch((error: unknown) => {
      if (alive) setState({ status: "error", message: error instanceof Error ? error.message : String(error) })
    })
    return () => { alive = false }
  }, [source, doc.id, read, reload])

  const badge = doc.source === "repo"
    ? <p className={css.linkStatus} data-doc-body-source="repo">{t("docBodyReadonly")}</p>
    : <p className={css.linkStatus} data-doc-body-source="readonly">{t("docBodyReadonlyProjection")}</p>
  if (read === undefined) {
    return (
      <>
        {badge}
        {doc.md === undefined || doc.md.trim() === ""
          ? <p className={css.linkStatus}>{t("docEmptyBody")}</p>
          : <IssueBodyProjection md={doc.md} t={t} />}
      </>
    )
  }
  if (state.status === "loading") return <p className={css.linkStatus} role="status">{t("loading")}</p>
  if (state.status === "error") {
    return (
      <div className={css.linkError} role="alert">
        <span>{t("projectionUnavailable")}: {state.message}</span>
        <button type="button" className={css.linkRetry} onClick={() => { setReload((value) => value + 1) }}>{t("retry")}</button>
      </div>
    )
  }
  const { dto } = state
  if (dto.status === "unavailable") {
    return (
      <>
        {badge}
        {doc.md === undefined || doc.md.trim() === ""
          ? <p className={css.linkStatus}>{t("docEmptyBody")}</p>
          : <IssueBodyProjection md={doc.md} t={t} />}
      </>
    )
  }
  if (dto.contentStatus === "source-unavailable") {
    return (
      <div className={css.linkError} role="alert">
        <span>{t("projectionSourceUnavailable")} · {doc.title}</span>
        <button type="button" className={css.linkRetry} onClick={() => { setReload((value) => value + 1) }}>{t("retry")}</button>
      </div>
    )
  }
  return (
    <>
      {badge}
      {dto.nodes.length === 0
        ? <p className={css.linkStatus}>{t("docEmptyBody")}</p>
        : <ProjectedBody nodes={dto.nodes} contentStatus={dto.contentStatus} t={t} />}
    </>
  )
}

/**
 * Render the document body block.
 * @param props - source, document, dictionary and saved callback.
 * @returns the body element.
 */
export function DocumentBodyBlock({ source, document: doc, t, onDocumentUpdated }: DocumentBodyBlockProps): ReactNode {
  if (doc.kind === "folder") return <p className={css.linkStatus}>{t("docFolder")}</p>
  const editable = doc.source === "matter"
    && source.getDocumentForEditor !== undefined
    && source.updateDocumentContent !== undefined
  if (!editable) return <RepositoryBody source={source} document={doc} t={t} />
  return (
    <IssueBodyEditor
      key={doc.id}
      heading={false}
      documentId={doc.id}
      source={source}
      md={doc.md}
      t={t}
      onDocumentSaved={onDocumentUpdated}
      annotationContext={`${doc.id} ${doc.title}`}
    />
  )
}
