/**
 * Unified related-references dialog for one document. Level one chooses the
 * target kind (document / work item / project, data-driven and extensible);
 * level two chooses the relation type or work-item role. Existing document
 * relations and work-item links can be removed; project and repository source
 * are shown as read-only relation entries.
 *
 * @module @matter/ui-matter/client/views/DocumentRelationsDialog
 */

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react"
import { createPortal } from "react-dom"
import { DOCUMENT_LINK_ROLES } from "@matter/vocab"
import type {
  DocumentDto,
  DocumentRelationsDto,
  IssueDto,
  MatterIssueSource,
} from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import { roleLabelKey, statusLabelKey } from "../domain/index.ts"
import { DOCUMENT_RELATION_TARGET_KINDS, DOCUMENT_RELATION_TYPE_OPTIONS } from "../domain/document-relations.ts"
import { CloseIcon } from "./icons.tsx"
import dialogCss from "./issue-links-dialog.module.css"
import formCss from "./form-dialog.module.css"
import css from "./document-relations.module.css"
import deleteCss from "./delete-issue.module.css"

/** Props of the related-references dialog. */
export interface DocumentRelationsDialogProps {
  /** Source exposing relation reads/writes and target lists. */
  readonly source: MatterIssueSource
  /** Current document. */
  readonly document: DocumentDto
  /** Dictionary lookup. */
  readonly t: Translate
  /** Close the dialog. */
  readonly onClose: () => void
  /** Notify the owner after a relation changed so summaries can refresh. */
  readonly onChanged?: () => void
  /** Open another document from a relation row. */
  readonly onOpenDocument?: (document: DocumentDto) => void
  /** Open the owning project when the host supports navigation. */
  readonly onOpenProject?: (projectId: string) => void
}

type TargetKind = "document" | "issue" | "project"

type Load =
  | { readonly status: "loading" }
  | { readonly status: "unavailable" }
  | { readonly status: "error"; readonly message: string }
  | { readonly status: "ready"; readonly relations: DocumentRelationsDto }

const CUSTOM_TYPE = "__custom__"

/**
 * Render the related-references modal.
 * @param props - source, document, dictionary and callbacks.
 * @returns the portal element, or null when no dialog is needed.
 */
export function DocumentRelationsDialog(props: DocumentRelationsDialogProps): ReactNode {
  const { source, document: doc, t, onClose, onChanged, onOpenDocument, onOpenProject } = props
  const [load, setLoad] = useState<Load>({ status: "loading" })
  const [reload, setReload] = useState(0)
  const [documents, setDocuments] = useState<readonly DocumentDto[]>([])
  const [issues, setIssues] = useState<readonly IssueDto[]>([])
  const [kind, setKind] = useState<TargetKind>("document")
  const [targetId, setTargetId] = useState("")
  const [relationType, setRelationType] = useState(DOCUMENT_RELATION_TYPE_OPTIONS[0]?.id ?? "related")
  const [customType, setCustomType] = useState("")
  const [issueRole, setIssueRole] = useState<string>(DOCUMENT_LINK_ROLES[0])
  const [description, setDescription] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const dialogRef = useRef<HTMLDivElement>(null)

  const canListRelations = typeof source.listDocumentRelations === "function"
  const canLinkIssue = typeof source.linkDocument === "function"

  useEffect(() => {
    dialogRef.current?.focus({ preventScroll: true })
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape" || busy) return
      event.stopPropagation()
      onClose()
    }
    document.addEventListener("keydown", onKeyDown)
    return () => { document.removeEventListener("keydown", onKeyDown) }
  }, [busy, onClose])

  useEffect(() => {
    if (!canListRelations) {
      setLoad({ status: "unavailable" })
      return
    }
    let alive = true
    setLoad({ status: "loading" })
    source.listDocumentRelations!(doc.id).then((relations) => {
      if (alive) setLoad({ status: "ready", relations })
    }).catch((caught: unknown) => {
      if (alive) setLoad({ status: "error", message: caught instanceof Error ? caught.message : String(caught) })
    })
    return () => { alive = false }
  }, [source, doc.id, reload, canListRelations])

  useEffect(() => {
    let alive = true
    const allDocs = source.listDocuments
    if (allDocs !== undefined) {
      allDocs.call(source).then((rows) => { if (alive) setDocuments(rows.filter((entry) => entry.kind === "doc")) }).catch(() => undefined)
    } else {
      setDocuments([doc])
    }
    source.list().then((rows) => { if (alive) setIssues(rows) }).catch(() => undefined)
    return () => { alive = false }
  }, [source, doc])

  const refresh = useCallback((): void => {
    setReload((value) => value + 1)
    onChanged?.()
  }, [onChanged])

  const relations = load.status === "ready" ? load.relations : undefined
  const relatedDocumentIds = new Set((relations?.documents ?? []).map(item => item.targetDocumentId))
  const linkedIssueRoles = new Set((relations?.workItems ?? []).map(item => `${item.issueId}:${item.role}`))
  const documentTargets = documents.filter(entry => entry.id !== doc.id && !relatedDocumentIds.has(entry.id))
  const issueTargets = issues.filter(entry => entry.id !== undefined)
  const selectedKind = DOCUMENT_RELATION_TARGET_KINDS.find(entry => entry.id === kind)
  const availableIssueRoles = issueTargets.filter(entry => !linkedIssueRoles.has(`${entry.id}:${issueRole}`))

  const run = (action: () => Promise<void>): void => {
    if (busy) return
    setBusy(true)
    setError(null)
    action().then(() => {
      setBusy(false)
      setTargetId("")
      setDescription("")
      setCustomType("")
      refresh()
    }).catch((caught: unknown) => {
      setBusy(false)
      setError(caught instanceof Error ? caught.message : String(caught))
    })
  }

  const addDocumentRelation = (): void => {
    if (source.addDocumentRelation === undefined) return
    if (targetId === "") {
      setError(t("docRelatePickTarget"))
      return
    }
    const resolvedType = relationType === CUSTOM_TYPE ? customType.trim() : relationType
    if (resolvedType === "") {
      setError(t("docRelatePickTarget"))
      return
    }
    const request = {
      documentId: doc.id,
      targetDocumentId: targetId,
      relationType: resolvedType,
      ...(description.trim() === "" ? {} : { description: description.trim() }),
    }
    run(async () => {
      await source.addDocumentRelation!(request)
    })
  }

  const addWorkItemLink = (): void => {
    if (source.linkDocument === undefined) return
    if (targetId === "") {
      setError(t("docRelatePickTarget"))
      return
    }
    run(async () => {
      await source.linkDocument!({ issueId: targetId, documentId: doc.id, role: issueRole as never })
    })
  }

  const removeDocumentRelation = (relationId: string): void => {
    if (source.removeDocumentRelation === undefined) return
    run(async () => {
      await source.removeDocumentRelation!({ relationId, documentId: doc.id })
    })
  }

  const removeWorkItemLink = (issueId: string, role: string): void => {
    if (source.unlinkDocument === undefined) return
    run(async () => {
      await source.unlinkDocument!({ issueId, documentId: doc.id, role: role as never })
    })
  }

  const relationTypeLabel = (value: string): string => {
    const known = DOCUMENT_RELATION_TYPE_OPTIONS.find(entry => entry.id === value)
    return known === undefined ? value : t(known.labelKey)
  }

  const project = relations?.project
  const sourceInfo = relations?.source

  return createPortal(
    <div className={dialogCss.root} data-matter-document-relations-dialog="">
      <div className={dialogCss.mask} aria-hidden="true" onClick={() => { if (!busy) onClose() }} />
      <div
        ref={dialogRef}
        className={dialogCss.dialog}
        role="dialog"
        aria-modal="true"
        aria-label={t("docRelationsTitle")}
        tabIndex={-1}
      >
        <div className={dialogCss.head}>
          <h2 className={dialogCss.title}>{t("docRelationsTitle")}</h2>
          <button type="button" className={dialogCss.close} aria-label={t("close")} title={t("close")} disabled={busy} onClick={onClose}>
            <CloseIcon />
          </button>
        </div>
        <div className={dialogCss.body}>
          <p className={deleteCss.message}>{doc.id} · {doc.title}</p>
          {error === null ? null : <p className={css.error} role="alert">{error}</p>}
          {load.status === "unavailable" ? <p className={css.empty}>{t("docRelationsUnavailable")}</p> : null}
          {load.status === "loading" ? <p className={css.empty} role="status">{t("loading")}</p> : null}
          {load.status === "error" ? <p className={css.error} role="alert">{t("docRelationsLoadFailed")}: {load.message}</p> : null}
          {load.status === "ready"
            ? (
              <>
                <div className={css.section} data-doc-relation-group="documents">
                  <h3 className={css.sectionTitle}>{t("docRelationsDocuments")}</h3>
                  {relations!.documents.length === 0
                    ? <p className={css.empty}>{t("docRelationsEmpty")}</p>
                    : (
                      <ul className={css.list}>
                        {relations!.documents.map((relation) => (
                          <li key={relation.id} className={css.row} data-doc-relation={relation.id}>
                            <span className={css.rowMain}>
                              <button
                                type="button"
                                className={css.linkBtn}
                                disabled={onOpenDocument === undefined}
                                onClick={() => {
                                  const target = documents.find(entry => entry.id === relation.targetDocumentId)
                                  if (target !== undefined) onOpenDocument?.(target)
                                }}
                              >
                                {relation.targetTitle ?? relation.targetDocumentId}
                              </button>
                              <span className={css.rowMeta}>{relationTypeLabel(relation.relationType)}</span>
                              {relation.description === undefined ? null : <span className={css.rowDesc}>{relation.description}</span>}
                            </span>
                            {source.removeDocumentRelation === undefined || busy
                              ? null
                              : (
                                <button
                                  type="button"
                                  className={css.linkBtn}
                                  aria-label={t("docRelateRemove")}
                                  onClick={() => { removeDocumentRelation(relation.id) }}
                                >
                                  {t("docRelateRemove")}
                                </button>
                              )}
                          </li>
                        ))}
                      </ul>
                    )}
                </div>
                <div className={css.section} data-doc-relation-group="work-items">
                  <h3 className={css.sectionTitle}>{t("docRelationsWorkItems")}</h3>
                  {relations!.workItems.length === 0
                    ? <p className={css.empty}>{t("docRelationsEmpty")}</p>
                    : (
                      <ul className={css.list}>
                        {relations!.workItems.map((link) => (
                          <li key={`${link.issueId}:${link.role}`} className={css.row} data-doc-work-item-link={`${link.issueId}:${link.role}`}>
                            <span className={css.rowMain}>
                              <span className={css.rowTitle}>{link.issueId} · {link.title ?? link.issueId}</span>
                              <span className={css.rowMeta}>{t(roleLabelKey(link.role))}</span>
                              {link.status === undefined ? null : <span className={css.rowMeta}>{t(statusLabelKey(link.status))}</span>}
                            </span>
                            {source.unlinkDocument === undefined || busy
                              ? null
                              : (
                                <button
                                  type="button"
                                  className={css.linkBtn}
                                  aria-label={t("docRelateRemove")}
                                  onClick={() => { removeWorkItemLink(link.issueId, link.role) }}
                                >
                                  {t("docRelateRemove")}
                                </button>
                              )}
                          </li>
                        ))}
                      </ul>
                    )}
                </div>
                {project === undefined && sourceInfo === undefined
                  ? null
                  : (
                    <div className={css.section} data-doc-relation-group="readonly">
                      <h3 className={css.sectionTitle}>{t("docRelationsReadonly")}</h3>
                      <ul className={css.list}>
                        {project === undefined
                          ? null
                          : (
                            <li className={css.row} data-doc-relation-project={project.id}>
                              <span className={css.rowMain}>
                                <span className={css.rowMeta}>{t("docRelationsProject")}</span>
                                {onOpenProject === undefined
                                  ? <span className={css.rowTitle}>{project.title ?? project.id}</span>
                                  : (
                                    <button type="button" className={css.linkBtn} onClick={() => { onOpenProject(project.id) }}>
                                      {project.title ?? project.id}
                                    </button>
                                  )}
                              </span>
                            </li>
                          )}
                        {sourceInfo === undefined
                          ? null
                          : (
                            <li className={css.row} data-doc-relation-source={sourceInfo.repoId}>
                              <span className={css.rowMain}>
                                <span className={css.rowMeta}>{t("docRelationsSource")}</span>
                                <span className={css.rowTitle}>{sourceInfo.repoId} · {sourceInfo.repoPath}</span>
                              </span>
                            </li>
                          )}
                      </ul>
                    </div>
                  )}
                {source.addDocumentRelation === undefined && source.linkDocument === undefined
                  ? null
                  : (
                    <div className={css.form} data-doc-relation-add="">
                      <div className={css.formRow}>
                        <span className={css.formLabel}>{t("docRelateTargetKind")}</span>
                        <select
                          className={css.formSelect}
                          aria-label={t("docRelateTargetKind")}
                          value={kind}
                          disabled={busy}
                          onChange={(event) => {
                            const next = event.target.value as TargetKind
                            setKind(next)
                            setTargetId("")
                            setError(null)
                          }}
                        >
                          {DOCUMENT_RELATION_TARGET_KINDS.map(option => (
                            <option
                              key={option.id}
                              value={option.id}
                              disabled={option.readOnly === true || (option.id === "issue" && source.linkDocument === undefined)}
                            >
                              {t(option.labelKey)}
                            </option>
                          ))}
                        </select>
                      </div>
                      {selectedKind?.readOnly === true
                        ? <p className={css.empty}>{t("docRelateNoTarget")}</p>
                        : (
                          <>
                            <div className={css.formRow}>
                              <span className={css.formLabel}>{kind === "issue" ? t("docRelateTarget") : t("docRelateTarget")}</span>
                              <select
                                className={css.formSelect}
                                aria-label={t("docRelateTarget")}
                                value={targetId}
                                disabled={busy}
                                onChange={(event) => { setTargetId(event.target.value) }}
                              >
                                <option value="">{t("docRelateTargetPlaceholder")}</option>
                                {(kind === "issue" ? availableIssueRoles : documentTargets).map((entry) => (
                                  <option key={entry.id} value={entry.id}>
                                    {kind === "issue" ? `${entry.id} · ${(entry as IssueDto).title}` : `${entry.id} · ${(entry as DocumentDto).title}`}
                                  </option>
                                ))}
                              </select>
                              {(kind === "issue" ? issueTargets.length : documentTargets.length) === 0
                                ? <span className={css.empty}>{t("docRelateNoTarget")}</span>
                                : null}
                            </div>
                            {kind === "issue"
                              ? (
                                <div className={css.formRow}>
                                  <span className={css.formLabel}>{t("docRelateRole")}</span>
                                  <select
                                    className={css.formSelect}
                                    aria-label={t("docRelateRole")}
                                    value={issueRole}
                                    disabled={busy}
                                    onChange={(event) => { setIssueRole(event.target.value as typeof issueRole) }}
                                  >
                                    {DOCUMENT_LINK_ROLES.map(role => (
                                      <option key={role} value={role}>{t(roleLabelKey(role))}</option>
                                    ))}
                                  </select>
                                </div>
                              )
                              : (
                                <>
                                  <div className={css.formRow}>
                                    <span className={css.formLabel}>{t("docRelateType")}</span>
                                    <select
                                      className={css.formSelect}
                                      aria-label={t("docRelateType")}
                                      value={relationType}
                                      disabled={busy}
                                      onChange={(event) => { setRelationType(event.target.value) }}
                                    >
                                      {DOCUMENT_RELATION_TYPE_OPTIONS.map(option => (
                                        <option key={option.id} value={option.id}>{t(option.labelKey)}</option>
                                      ))}
                                      <option value={CUSTOM_TYPE}>{t("docRelateType_custom")}</option>
                                    </select>
                                  </div>
                                  {relationType === CUSTOM_TYPE
                                    ? (
                                      <div className={css.formRow}>
                                        <span className={css.formLabel}>{t("docRelateType")}</span>
                                        <input
                                          className={css.formInput}
                                          aria-label={t("docRelateTypeCustomPlaceholder")}
                                          placeholder={t("docRelateTypeCustomPlaceholder")}
                                          value={customType}
                                          disabled={busy}
                                          onChange={(event) => { setCustomType(event.target.value) }}
                                        />
                                      </div>
                                    )
                                    : null}
                                  <div className={css.formRow}>
                                    <span className={css.formLabel}>{t("docRelateDescription")}</span>
                                    <input
                                      className={css.formInput}
                                      aria-label={t("docRelateDescription")}
                                      placeholder={t("docRelateDescription")}
                                      maxLength={120}
                                      value={description}
                                      disabled={busy}
                                      onChange={(event) => { setDescription(event.target.value) }}
                                    />
                                  </div>
                                </>
                              )}
                            <div className={css.formActions}>
                              <button
                                type="button"
                                className={formCss.primaryBtn}
                                disabled={busy || (kind === "document" && source.addDocumentRelation === undefined) || (kind === "issue" && !canLinkIssue)}
                                onClick={kind === "issue" ? addWorkItemLink : addDocumentRelation}
                              >
                                {busy ? t("saving") : t("docRelateSave")}
                              </button>
                            </div>
                          </>
                        )}
                    </div>
                  )}
              </>
            )
            : null}
          <div className={deleteCss.actions}>
            <button type="button" className={deleteCss.secondary} disabled={busy} onClick={onClose}>
              {t("close")}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  )
}
