/**
 * Document related-references block: replaces the old subdocument and
 * work-item link blocks. It shows document-to-document relations, linked work
 * items, the owning project and repository source, and opens the unified
 * relation dialog for add/remove management.
 *
 * @module @matter/ui-matter/client/detail/DocumentRelationsBlock
 */

import { useEffect, useState, type ReactNode } from "react"
import type { DocumentDto, DocumentLinkSummaryDto, DocumentRelationsDto, MatterIssueSource } from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import { roleLabelKey, statusLabelKey } from "../domain/index.ts"
import { Capsule } from "../components/Capsule.tsx"
import { DocumentRelationsDialog } from "../views/DocumentRelationsDialog.tsx"
import css from "./document-detail.module.css"

/** Props of the related-references block. */
export interface DocumentRelationsBlockProps {
  readonly source: MatterIssueSource
  readonly document: DocumentDto
  readonly documents: readonly DocumentDto[]
  readonly t: Translate
  readonly onOpenDocument?: (document: DocumentDto) => void
  readonly onOpenProject?: (projectId: string) => void
}

type Load =
  | { readonly status: "loading" }
  | { readonly status: "unavailable" }
  | { readonly status: "error"; readonly message: string }
  | { readonly status: "ready"; readonly relations: DocumentRelationsDto }

/**
 * Render the related-references block.
 * @param props - source, document, dictionary and navigation callbacks.
 * @returns the relations block.
 */
export function DocumentRelationsBlock(props: DocumentRelationsBlockProps): ReactNode {
  const { source, document: doc, documents, t, onOpenDocument, onOpenProject } = props
  const [load, setLoad] = useState<Load>({ status: "loading" })
  const [reload, setReload] = useState(0)
  const [dialogOpen, setDialogOpen] = useState(false)
  const hasRelationsPort = typeof source.listDocumentRelations === "function"
  const hasLinksPort = typeof source.listDocumentLinks === "function"

  useEffect(() => {
    let alive = true
    const loadRelations = async (): Promise<DocumentRelationsDto> => {
      if (source.listDocumentRelations !== undefined) return source.listDocumentRelations.call(source, doc.id)
      if (source.listDocumentLinks !== undefined) {
        const workItems: readonly DocumentLinkSummaryDto[] = await source.listDocumentLinks.call(source, doc.id)
        return {
          documentId: doc.id,
          documents: [],
          workItems,
          ...(doc.projectId === undefined ? {} : { project: { id: doc.projectId } }),
          ...(doc.source === "repo" && doc.repoId !== undefined && doc.repoPath !== undefined
            ? { source: { repoId: doc.repoId, repoPath: doc.repoPath } }
            : {}),
        }
      }
      throw new Error("relations unavailable")
    }
    if (!hasRelationsPort && !hasLinksPort) {
      setLoad({ status: "unavailable" })
      return
    }
    setLoad({ status: "loading" })
    loadRelations().then((relations) => {
      if (alive) setLoad({ status: "ready", relations })
    }).catch((caught: unknown) => {
      if (alive) setLoad({ status: "error", message: caught instanceof Error ? caught.message : String(caught) })
    })
    return () => { alive = false }
  }, [source, doc.id, doc.projectId, doc.source, doc.repoId, doc.repoPath, reload, hasRelationsPort, hasLinksPort])

  useEffect(() => {
    const subscribe = source.subscribeChanges
    if (subscribe === undefined) return
    return subscribe((change) => {
      if (change.kind === "reset" || change.kind === "document" || change.kind === "issue") {
        setReload(value => value + 1)
      }
    })
  }, [source])

  if (load.status === "unavailable") return <p className={css.subdocsEmpty}>{t("docRelationsUnavailable")}</p>
  if (load.status === "loading") return <p className={css.subdocsEmpty} role="status">{t("loading")}</p>
  if (load.status === "error") {
    return (
      <div className={css.relationError} role="alert">
        <span>{t("docRelationsLoadFailed")}: {load.message}</span>
        <button type="button" className={css.relationRetry} onClick={() => { setReload(value => value + 1) }}>{t("retry")}</button>
      </div>
    )
  }
  const relations = load.relations
  const empty = relations.documents.length === 0 && relations.workItems.length === 0
    && relations.project === undefined && relations.source === undefined
  const canAdd = typeof source.addDocumentRelation === "function" || typeof source.linkDocument === "function"
  const relationTypeLabel = (value: string): string => {
    const key = `docRelateType_${value}`
    const translated = t(key)
    return translated === key ? value : translated
  }
  return (
    <div className={css.relations} data-doc-relations-block="">
      {empty ? <p className={css.subdocsEmpty}>{t("docRelationsEmpty")}</p> : null}
      {relations.documents.length === 0
        ? null
        : (
          <section className={css.relationSection} data-doc-relation-group="documents">
            <h3 className={css.relationSectionTitle}>{t("docRelationsDocuments")}</h3>
            <ul className={css.subdocList}>
              {relations.documents.map(relation => (
                <li key={relation.id} data-doc-relation={relation.id}>
                  <button
                    type="button"
                    className={css.subdocLink}
                    disabled={onOpenDocument === undefined}
                    onClick={() => {
                      const target = documents.find(entry => entry.id === relation.targetDocumentId)
                      if (target !== undefined) onOpenDocument?.(target)
                    }}
                  >
                    <span className={css.subdocTitle}>{relation.targetTitle ?? relation.targetDocumentId}</span>
                    <Capsule label={relationTypeLabel(relation.relationType)} dot={false} />
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
      {relations.workItems.length === 0
        ? null
        : (
          <section className={css.relationSection} data-doc-relation-group="work-items">
            <h3 className={css.relationSectionTitle}>{t("docRelationsWorkItems")}</h3>
            <ul className={css.subdocList}>
              {relations.workItems.map(link => (
                <li key={`${link.issueId}:${link.role}`} className={css.relationRow} data-doc-link={link.issueId}>
                  <span className={css.linkHead}>
                    <span className={css.linkId}>{link.issueId}</span>
                    <span className={css.linkTitle}>{link.title ?? link.issueId}</span>
                    <Capsule label={t(roleLabelKey(link.role))} dot={false} />
                    {link.status === undefined ? null : <Capsule label={t(statusLabelKey(link.status))} dot={false} />}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}
      {relations.project === undefined && relations.source === undefined
        ? null
        : (
          <section className={css.relationSection} data-doc-relation-group="readonly">
            <h3 className={css.relationSectionTitle}>{t("docRelationsReadonly")}</h3>
            <ul className={css.subdocList}>
              {relations.project === undefined
                ? null
                : (
                  <li className={css.relationRow} data-doc-relation-project={relations.project.id}>
                    <span className={css.linkHead}>
                      <span className={css.linkTitle}>{relations.project.title ?? relations.project.id}</span>
                      {onOpenProject === undefined
                        ? null
                        : (
                          <button type="button" className={css.relationRetry} onClick={() => { onOpenProject(relations.project!.id) }}>
                            {t("docRelationsOpen", { title: relations.project.title ?? relations.project.id })}
                          </button>
                        )}
                    </span>
                  </li>
                )}
              {relations.source === undefined
                ? null
                : (
                  <li className={css.relationRow} data-doc-relation-source={relations.source.repoId}>
                    <span className={css.linkHead}>
                      <span className={css.linkMeta}>{t("docRelationsSource")}</span>
                      <span className={css.linkTitle}>{relations.source.repoId} · {relations.source.repoPath}</span>
                    </span>
                  </li>
                )}
            </ul>
          </section>
        )}
      {canAdd
        ? (
          <button type="button" className={css.addSubdoc} data-matter-action="open-relations" onClick={() => { setDialogOpen(true) }}>
            {t("docAddRelation")}
          </button>
        )
        : null}
      {dialogOpen
        ? (
          <DocumentRelationsDialog
            source={source}
            document={doc}
            t={t}
            onClose={() => { setDialogOpen(false) }}
            onChanged={() => { setReload(value => value + 1) }}
            {...(onOpenDocument === undefined ? {} : { onOpenDocument })}
            {...(onOpenProject === undefined ? {} : { onOpenProject })}
          />
        )
        : null}
    </div>
  )
}
