/**
 * Full-page document detail: loads one document plus the workspace document
 * list, resolves document-scope detail blocks and renders them through the
 * shared detail template and display controller. Matter documents reuse the
 * block editor and revision-checked metadata writes; repository documents stay
 * read-only with their Git-path/system tags visible.
 *
 * @module @matter/ui-matter/client/views/DocumentDetailView
 */

import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react"
import type { DocumentDto, MatterIssueSource } from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import type { DocumentDetailBlockContext } from "../detail/contract.ts"
import { DetailDisplayController } from "../detail/DetailDisplayController.tsx"
import { documentDetailBuiltinBlocks } from "../detail/document-blocks.tsx"
import { IssueTitle } from "../detail/IssueTitle.tsx"
import { snapshotDocumentDetailBlocks, subscribeDocumentDetailBlocks } from "../detail/registry.ts"
import { resolveDocumentDetailBlocks } from "../detail/resolve.ts"
import { IssueDetailTemplate } from "../templates/index.ts"
import { WidthHandle } from "./WidthHandle.tsx"
import css from "./detail.module.css"
import { useDetailWidth } from "./useDetailWidth.ts"

/** Props of the document detail view. */
export interface DocumentDetailViewProps {
  /** Source exposing document reads/writes, references, activity and links. */
  readonly source: MatterIssueSource
  /** Dictionary lookup. */
  readonly t: Translate
  /** Document to show. */
  readonly documentId: string
  /** Render inside a rail without the width handles. */
  readonly embedded?: boolean
  /** Increment to re-read the detail from the source. */
  readonly refreshKey?: number
  /** Notify the owning page after a write changes the document summary. */
  readonly onDocumentUpdated?: (document: DocumentDto) => void
  /** Open another document from a parent/subdocument link. */
  readonly onOpenDocument?: (document: DocumentDto) => void
  /** Start creating a direct subdocument. */
  readonly onAddSubdocument?: (document: DocumentDto) => void
}

type DetailLoad =
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly message: string }
  | { readonly status: "ready"; readonly document: DocumentDto; readonly documents: readonly DocumentDto[] }

/** Human-readable failure message. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Render one document's detail.
 * @param props - source, dictionary, document id and callbacks.
 * @returns the detail element.
 */
export function DocumentDetailView(props: DocumentDetailViewProps): ReactNode {
  const {
    source, t, documentId, embedded = false, refreshKey = 0,
    onDocumentUpdated: externalDocumentUpdated, onOpenDocument, onAddSubdocument,
  } = props
  const [load, setLoad] = useState<DetailLoad>({ status: "loading" })
  const [reload, setReload] = useState(0)
  const registered = useSyncExternalStore(subscribeDocumentDetailBlocks, snapshotDocumentDetailBlocks, snapshotDocumentDetailBlocks)
  const width = useDetailWidth()

  useEffect(() => {
    const subscribe = source.subscribeChanges
    if (subscribe === undefined) return
    return subscribe((change) => {
      if (change.kind === "reset" || change.kind === "document" || change.kind === "issue") {
        setReload((value) => value + 1)
      }
    })
  }, [source, documentId])

  useEffect(() => {
    let alive = true
    setLoad((current) => current.status === "ready" && current.document.id === documentId ? current : { status: "loading" })
    const readDocument = async (): Promise<DocumentDto> => {
      if (source.getDocument !== undefined) return source.getDocument(documentId)
      if (source.listDocuments !== undefined) {
        const found = (await source.listDocuments()).find((entry) => entry.id === documentId)
        if (found !== undefined) return found
      }
      throw new Error(`no document ${documentId}`)
    }
    const readAll = async (): Promise<readonly DocumentDto[]> => {
      if (source.listDocuments === undefined) return []
      return source.listDocuments()
    }
    Promise.all([readDocument(), readAll().catch(() => [])]).then(([document, documents]) => {
      if (!alive) return
      const merged = documents.some((entry) => entry.id === document.id)
        ? documents.map((entry) => entry.id === document.id ? document : entry)
        : [document, ...documents]
      setLoad({ status: "ready", document, documents: merged })
    }).catch((error: unknown) => {
      if (alive) setLoad({ status: "error", message: messageOf(error) })
    })
    return () => { alive = false }
  }, [source, documentId, reload, refreshKey])

  if (load.status === "loading") {
    return <div className={css.root} data-matter-detail="loading"><div className={css.state}><span>{t("loading")}</span></div></div>
  }
  if (load.status === "error") {
    return (
      <div className={css.root} data-matter-detail="error">
        <div className={css.state}>
          <span>{t("loadFailed")}</span>
          <span className={css.muted}>{load.message}</span>
          <button type="button" className={css.retry} onClick={() => { setReload((value) => value + 1) }}>{t("retry")}</button>
        </div>
      </div>
    )
  }

  const { document: doc } = load
  const onDocumentUpdated = (updated: DocumentDto): void => {
    setLoad((current) => current.status === "ready" && current.document.id === updated.id
      ? { ...current, document: updated, documents: current.documents.map((entry) => entry.id === updated.id ? updated : entry) }
      : current)
    externalDocumentUpdated?.(updated)
  }
  const onDocumentsUpdated = (documents: readonly DocumentDto[]): void => {
    setLoad((current) => current.status === "ready"
      ? { status: "ready", documents, document: documents.find((entry) => entry.id === documentId) ?? current.document }
      : current)
  }
  const builtinIds = new Set(documentDetailBuiltinBlocks.map((block) => block.id))
  const contributions = [
    ...documentDetailBuiltinBlocks,
    ...registered.filter((block) => block.scope === "document" && !builtinIds.has(block.id)),
  ]
  const context: DocumentDetailBlockContext = {
    detail: { document: doc, documents: load.documents },
    source,
    t,
    onDocumentUpdated,
    onDocumentsUpdated,
    ...(onOpenDocument === undefined ? {} : { onOpenDocument }),
    ...(onAddSubdocument === undefined ? {} : { onAddSubdocument }),
  }
  const blocks = resolveDocumentDetailBlocks(contributions, context)
  const canEditTitle = doc.source === "matter" && source.updateDocument !== undefined
  const saveTitle = async (title: string): Promise<void> => {
    const update = source.updateDocument
    if (update === undefined) throw new Error("document update is unavailable")
    const updated = await update.call(source, { documentId: doc.id, baseRev: doc.rev, patch: { title } })
    onDocumentUpdated(updated)
  }

  return (
    <div className={css.root} data-matter-detail={doc.id} data-matter-detail-kind="document" data-matter-detail-embedded={embedded ? "true" : undefined}>
      <div className={css.scroll} ref={width.scrollRef}>
        <div className={css.column} style={embedded ? undefined : width.columnStyle} data-matter-detail-column="">
          <IssueDetailTemplate
            title={canEditTitle ? <IssueTitle value={doc.title} t={t} onSave={saveTitle} /> : doc.title}
            meta={<span data-doc-meta>{doc.id}</span>}
            body={<DetailDisplayController blocks={blocks} t={t} storageKey="matter.ui-matter.doc-detail-views.v1" />}
            containerProps={{ "data-matter-detail": "document" }}
          />
          {!embedded && width.geometry.max > width.geometry.min
            ? (
              <>
                <WidthHandle
                  side="left"
                  min={width.geometry.min}
                  max={width.geometry.max}
                  value={width.geometry.width}
                  label={t("detailWidthLabelLeft")}
                  onChange={width.setWidth}
                />
                <WidthHandle
                  side="right"
                  min={width.geometry.min}
                  max={width.geometry.max}
                  value={width.geometry.width}
                  label={t("detailWidthLabelRight")}
                  onChange={width.setWidth}
                />
              </>
            )
            : null}
        </div>
      </div>
    </div>
  )
}
