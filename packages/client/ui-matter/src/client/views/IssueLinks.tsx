/**
 * Linked documents block content: stable document ids with their role chip.
 * When the source exposes document links, the block also lets the reader link
 * another workspace document and remove non-deliverable links; both refresh
 * the owning issue detail so revisions stay in sync.
 *
 * @module @matter/ui-matter/client/views/IssueLinks
 */

import { useCallback, useEffect, useState, type ReactNode } from "react"
import { DOCUMENT_LINK_ROLES } from "@matter/vocab"
import type { DocumentDto, IssueDetailDto, MatterIssueSource } from "../contract/index.ts"
import { roleLabelKey } from "../domain/index.ts"
import type { Translate } from "../locale.ts"
import { CloseIcon, PlusIcon } from "./icons.tsx"
import { Popover } from "./Popover.tsx"
import css from "./detail.module.css"

/** Props of the linked-documents block. */
export interface IssueLinksProps {
  /** Links currently on the issue. */
  readonly links: IssueDetailDto["links"]
  /** Dictionary lookup. */
  readonly t: Translate
  /** Source used to read documents and write links; omit for a read-only list. */
  readonly source?: MatterIssueSource
  /** Owning issue id, required for link writes. */
  readonly issueId?: string
  /** Receives the refreshed detail after link or unlink. */
  readonly onDetailUpdated?: (detail: IssueDetailDto) => void
}

/** Default role for a newly added link. */
const DEFAULT_ROLE = "reference"

/** Role choices that can be linked from the block. */
const LINK_ROLES: readonly string[] = DOCUMENT_LINK_ROLES

/** Pick the first role not already linked to the document, or the default. */
function nextRole(documentId: string, links: IssueDetailDto["links"]): string {
  const used = new Set(links.filter((link) => link.documentId === documentId).map((link) => link.role))
  if (!used.has(DEFAULT_ROLE)) return DEFAULT_ROLE
  return LINK_ROLES.find((role) => !used.has(role)) ?? DEFAULT_ROLE
}

/** True when the document already carries this role. */
function hasLink(links: IssueDetailDto["links"], documentId: string, role: string): boolean {
  return links.some((link) => link.documentId === documentId && link.role === role)
}

/**
 * Render linked documents and optional link/unlink controls.
 * @param props - links, dictionary, source, issue id and detail callback.
 * @returns the links block.
 */
export function IssueLinks({ links, t, source, issueId, onDetailUpdated }: IssueLinksProps): ReactNode {
  const [open, setOpen] = useState(false)
  const [documents, setDocuments] = useState<readonly DocumentDto[] | null>(null)
  const [docsLoading, setDocsLoading] = useState(false)
  const [docsError, setDocsError] = useState<string | null>(null)
  const [docId, setDocId] = useState("")
  const [role, setRole] = useState<string>(DEFAULT_ROLE)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const canLink = source?.linkDocument !== undefined && source.listDocuments !== undefined && issueId !== undefined
  const canUnlink = source?.unlinkDocument !== undefined && issueId !== undefined

  const loadDocuments = useCallback(async (): Promise<void> => {
    if (source?.listDocuments === undefined) return
    setDocsLoading(true)
    setDocsError(null)
    try {
      const list = await source.listDocuments()
      const usable = list.filter((entry) => entry.kind === "doc")
      setDocuments(usable)
      setDocId((previous) => {
        if (previous !== "" && usable.some((entry) => entry.id === previous)) return previous
        return usable[0]?.id ?? ""
      })
    } catch (caught: unknown) {
      setDocsError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      setDocsLoading(false)
    }
  }, [source])

  useEffect(() => {
    if (!open) return
    setError(null)
    void loadDocuments()
  }, [open, loadDocuments])

  useEffect(() => {
    if (docId === "") return
    setRole(nextRole(docId, links))
  }, [docId, links])

  const refreshDetail = async (): Promise<void> => {
    if (source === undefined || issueId === undefined) return
    const detail = await source.get(issueId)
    onDetailUpdated?.(detail)
  }

  const addLink = async (): Promise<void> => {
    if (busy !== null || source?.linkDocument === undefined || issueId === undefined) return
    if (docId === "") {
      setError(t("linkDocumentPickFirst"))
      return
    }
    if (hasLink(links, docId, role)) {
      setError(t("linkDocumentAll"))
      return
    }
    setBusy("add")
    setError(null)
    try {
      await source.linkDocument({ issueId, documentId: docId, role })
      await refreshDetail()
      setOpen(false)
    } catch (caught: unknown) {
      setError(caught instanceof Error ? caught.message : t("linkDocumentFailed"))
    } finally {
      setBusy(null)
    }
  }

  const removeLink = async (documentId: string, linkRole: string): Promise<void> => {
    if (busy !== null || source?.unlinkDocument === undefined || issueId === undefined) return
    setBusy(`unlink:${documentId}:${linkRole}`)
    setError(null)
    try {
      const removed = await source.unlinkDocument({ issueId, documentId, role: linkRole })
      if (!removed) setError(t("linkDocumentFailed"))
      await refreshDetail()
    } catch (caught: unknown) {
      setError(caught instanceof Error ? caught.message : t("linkDocumentFailed"))
    } finally {
      setBusy(null)
    }
  }

  const linkButton = canLink
    ? (
      <button
        type="button"
        className={css.linkAdd}
        onClick={() => { setOpen((value) => !value) }}
        aria-expanded={open}
        aria-haspopup="dialog"
      >
        <PlusIcon />
        <span>{t("linkDocumentAdd")}</span>
      </button>
    )
    : null

  const form = (
    <div className={css.linkForm}>
      <label className={css.linkField}>
        <span className={css.linkLabel}>{t("linkDocumentPick")}</span>
        <select
          className={css.linkSelect}
          value={docId}
          onChange={(event) => { setDocId(event.target.value) }}
          disabled={docsLoading || busy !== null || documents === null || documents.length === 0}
          aria-label={t("linkDocumentPick")}
        >
          {documents === null || documents.length === 0
            ? <option value="">{docsLoading ? t("loading") : t("linkDocumentNone")}</option>
            : documents.map((entry) => (
              <option key={entry.id} value={entry.id}>{entry.title} · {entry.id}</option>
            ))}
        </select>
      </label>
      <label className={css.linkField}>
        <span className={css.linkLabel}>{t("linkDocumentRole")}</span>
        <select
          className={css.linkSelect}
          value={role}
          onChange={(event) => { setRole(event.target.value) }}
          disabled={busy !== null}
          aria-label={t("linkDocumentRole")}
        >
          {LINK_ROLES.map((entry) => (
            <option key={entry} value={entry}>{t(roleLabelKey(entry))}</option>
          ))}
        </select>
      </label>
      {error !== null ? <p className={css.linkError} role="alert">{error}</p> : null}
      {docsError !== null
        ? (
          <div className={css.linkError} role="alert">
            <span>{docsError}</span>
            <button type="button" className={css.linkRetry} onClick={() => { void loadDocuments() }}>{t("retry")}</button>
          </div>
        )
        : null}
      <button
        type="button"
        className={css.linkSave}
        onClick={() => { void addLink() }}
        disabled={busy !== null || docsLoading || docsError !== null || documents === null || documents.length === 0}
      >
        {busy === "add" ? t("linkDocumentSaving") : t("linkDocumentSave")}
      </button>
    </div>
  )

  return (
    <div className={css.linksBlock} data-matter-block="links">
      {links.length === 0
        ? <p className={css.muted}>{t("linksEmpty")}</p>
        : (
          <ul className={css.links}>
            {links.map((link) => {
              const removable = canUnlink && link.role !== "deliverable"
              return (
                <li key={`${link.documentId}:${link.role}`} className={css.linkRow} data-link-document={link.documentId} data-link-role={link.role}>
                  <span className={css.linkId}>{link.documentId}</span>
                  <span className={css.roleChip}>{t(roleLabelKey(link.role))}</span>
                  {removable
                    ? (
                      <button
                        type="button"
                        className={css.linkRemove}
                        aria-label={t("linkDocumentRemoveRole", { role: t(roleLabelKey(link.role)), id: link.documentId })}
                        title={t("linkDocumentRemove", { id: link.documentId })}
                        disabled={busy !== null}
                        onClick={() => { void removeLink(link.documentId, link.role) }}
                      >
                        <CloseIcon />
                      </button>
                    )
                    : null}
                </li>
              )
            })}
          </ul>
        )}
      {error !== null && !open ? <p className={css.linkBlockError} role="alert">{error}</p> : null}
      {canLink
        ? (
          <Popover
            open={open}
            onOpenChange={(next) => { setOpen(next) }}
            label={t("linkDocumentAdd")}
            width={280}
            align="start"
            trigger={() => linkButton}
          >
            {form}
          </Popover>
        )
        : null}
    </div>
  )
}
