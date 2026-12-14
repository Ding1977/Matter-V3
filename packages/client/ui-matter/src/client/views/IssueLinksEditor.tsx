/**
 * Linked-document list plus add/remove controls.
 *
 * Link writes return no new work-item value. Every successful add/unlink is
 * followed by a fresh detail read before the controls are enabled again, so
 * the next write or close uses the advanced revision.
 *
 * @module @matter/ui-matter/client/views/IssueLinksEditor
 */

import { useEffect, useState, type ReactNode } from "react"
import { DOCUMENT_LINK_ROLES } from "@matter/vocab"
import type { IssueDetailDto, IssueDto, MatterIssueSource, MatterNamedRef } from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import { roleLabelKey } from "../domain/index.ts"
import { issueFailureOf } from "./IssueForms.tsx"
import css from "./detail.module.css"

/** Props for the linked-document editor. */
export interface IssueLinksEditorProps {
  readonly source: MatterIssueSource
  readonly issue: IssueDto
  readonly links: IssueDetailDto["links"]
  readonly documents: readonly MatterNamedRef[]
  readonly t: Translate
  readonly onRefreshed: (detail: IssueDetailDto) => void
}

/** Show linked documents and, with a writable source, add or remove them. */
export function IssueLinksEditor(props: IssueLinksEditorProps): ReactNode {
  const { source, issue, links, documents, t, onRefreshed } = props
  const [documentId, setDocumentId] = useState("")
  const [role, setRole] = useState("deliverable")
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<{ readonly action: "link" | "unlink"; readonly message: string } | undefined>(undefined)
  const canEdit = source.linkDocument !== undefined && source.unlinkDocument !== undefined
  const documentTitles = new Map(documents.map((ref) => [ref.id, ref.title]))

  useEffect(() => {
    setDocumentId((current) => {
      if (current !== "" && documents.some((ref) => ref.id === current)) return current
      return documents.find((ref) => !links.some((link) => link.documentId === ref.id))?.id ?? documents[0]?.id ?? ""
    })
  }, [documents, links])

  const refreshAfterWrite = async (): Promise<IssueDetailDto> => {
    const fresh = await source.get(issue.id, { refresh: true })
    onRefreshed(fresh)
    return fresh
  }

  const addLink = async (): Promise<void> => {
    if (busy || !canEdit || documentId === "") return
    setBusy(true)
    setFailure(undefined)
    try {
      await source.linkDocument!({ issueId: issue.id, documentId, role })
      const fresh = await refreshAfterWrite()
      const next = documents.find((ref) => !fresh.links.some((link) => link.documentId === ref.id))
      setDocumentId(next?.id ?? documents[0]?.id ?? "")
    } catch (error) {
      setFailure({ action: "link", message: issueFailureOf(error).message })
    } finally {
      setBusy(false)
    }
  }

  const removeLink = async (documentIdToRemove: string, linkRole: string): Promise<void> => {
    if (busy || !canEdit) return
    setBusy(true)
    setFailure(undefined)
    try {
      await source.unlinkDocument!({ issueId: issue.id, documentId: documentIdToRemove, role: linkRole })
      await refreshAfterWrite()
    } catch (error) {
      setFailure({ action: "unlink", message: issueFailureOf(error).message })
    } finally {
      setBusy(false)
    }
  }

  const duplicate = links.some((link) => link.documentId === documentId && link.role === role)

  return (
    <div data-matter-links="">
      {links.length === 0
        ? <p className={css.muted}>{t("linksEmpty")}</p>
        : (
          <ul className={css.links}>
            {links.map((link) => {
              const title = documentTitles.get(link.documentId)
              return (
                <li key={`${link.documentId}:${link.role}`} className={css.linkRow}>
                  {title === undefined
                    ? <span className={css.linkId}>{link.documentId}</span>
                    : (
                      <>
                        <span className={css.linkTitle}>{title}</span>
                        <span className={css.linkIdMuted}>{link.documentId}</span>
                      </>
                    )}
                  <span className={css.roleChip}>{t(roleLabelKey(link.role))}</span>
                  {canEdit
                    ? (
                      <button
                        type="button"
                        className={css.linkRemove}
                        disabled={busy}
                        aria-label={`${t("unlinkDocument")} ${title ?? link.documentId}`}
                        onClick={() => { void removeLink(link.documentId, link.role) }}
                      >
                        {t("unlinkDocument")}
                      </button>
                    )
                    : null}
                </li>
              )
            })}
          </ul>
        )}
      {failure === undefined
        ? null
        : (
          <div className={css.linkError} role="alert">
            <span>{t(failure.action === "link" ? "linkFailed" : "unlinkFailed")}</span>
            <span>{failure.message}</span>
          </div>
        )}
      {canEdit
        ? (
          <div className={css.linkAdd} data-matter-link-editor="">
            <div className={css.linkFields}>
              <select
                className={css.linkSelect}
                aria-label={t("selectDocument")}
                value={documentId}
                disabled={busy || documents.length === 0}
                onChange={(event) => { setDocumentId(event.target.value) }}
              >
                {documents.length === 0
                  ? <option value="">{t("noDocuments")}</option>
                  : documents.map((document) => (
                    <option key={document.id} value={document.id}>{document.title}</option>
                  ))}
              </select>
              <select
                className={css.linkSelect}
                aria-label={t("selectRole")}
                value={role}
                disabled={busy}
                onChange={(event) => { setRole(event.target.value) }}
              >
                {DOCUMENT_LINK_ROLES.map((value) => (
                  <option key={value} value={value}>{t(roleLabelKey(value))}</option>
                ))}
              </select>
            </div>
            <button
              type="button"
              className={css.linkAddButton}
              disabled={busy || documents.length === 0 || documentId === "" || duplicate}
              onClick={() => { void addLink() }}
            >
              {t("addLink")}
            </button>
          </div>
        )
        : null}
    </div>
  )
}
