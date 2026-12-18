/**
 * Linked documents block content: each linked document shows its title when
 * the host projects it, the stable document id and its role chip. When the
 * source exposes document links, the block also lets the reader link another
 * workspace document and remove non-deliverable links; both refresh the owning
 * issue detail so revisions stay in sync. When the source exposes the
 * read-only references projection, a row can also expand the target document's
 * projected body in place: the body is read on demand from the source, never
 * copied into the issue, and re-read on refresh or on every expand.
 *
 * @module @matter/ui-matter/client/views/IssueLinks
 */

import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react"
import { DOCUMENT_LINK_ROLES } from "@matter/vocab"
import type { DocumentReferencesDto } from "@matter/references-controller/types"
import type { DocumentDto, IssueDetailDto, MatterIssueSource } from "../contract/index.ts"
import { roleLabelKey } from "../domain/index.ts"
import type { Translate } from "../locale.ts"
import { ChevronIcon, CloseIcon, PlusIcon, RefreshIcon } from "./icons.tsx"
import { Popover } from "./Popover.tsx"
import { ProjectedBody } from "./ProjectedBody.tsx"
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

/** Load state of one expanded linked document body. */
type BodyState =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly dto: DocumentReferencesDto }
  | { readonly status: "error"; readonly message: string }

/** Props of one linked-document row. */
interface LinkedDocumentRowProps {
  readonly link: IssueDetailDto["links"][number]
  readonly t: Translate
  readonly source?: MatterIssueSource
  readonly canRemove: boolean
  readonly busy: boolean
  readonly onRemove: () => void
}

/**
 * Render one linked document: title, id, role chip, optional remove control
 * and, when the source offers the references projection, an expandable
 * read-only body that always comes from a fresh source read.
 *
 * @param props - link row, dictionary, source and removal wiring.
 * @returns the list item.
 */
function LinkedDocumentRow({ link, t, source, canRemove, busy, onRemove }: LinkedDocumentRowProps): ReactNode {
  const readReferences = source?.getDocumentReferences
  const expandable = readReferences !== undefined && source !== undefined
  const [title, setTitle] = useState<string | null>(null)
  const [expanded, setExpanded] = useState(false)
  const [body, setBody] = useState<BodyState | null>(null)
  const alive = useRef(true)
  const request = useRef(0)
  const bodyId = useId()
  const { documentId, role } = link

  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

  // Titles come from the same reader-filtered projection; a failed title read
  // stays quiet here because expanding surfaces the error with a retry.
  useEffect(() => {
    if (readReferences === undefined || source === undefined) return
    let current = true
    readReferences.call(source, documentId).then((dto) => {
      if (current && dto.status === "ok") setTitle(dto.title)
    }).catch(() => undefined)
    return () => { current = false }
  }, [readReferences, source, documentId])

  const load = useCallback(async (): Promise<void> => {
    if (readReferences === undefined || source === undefined) return
    const seq = ++request.current
    setBody({ status: "loading" })
    try {
      const dto = await readReferences.call(source, documentId)
      if (!alive.current || seq !== request.current) return
      if (dto.status === "ok") setTitle(dto.title)
      setBody({ status: "ready", dto })
    } catch (caught: unknown) {
      if (!alive.current || seq !== request.current) return
      setBody({ status: "error", message: caught instanceof Error ? caught.message : String(caught) })
    }
  }, [readReferences, source, documentId])

  const toggle = (): void => {
    if (expanded) {
      // Invalidate any in-flight read so a late answer cannot reopen content.
      request.current += 1
      setExpanded(false)
      setBody(null)
      return
    }
    setExpanded(true)
    void load()
  }

  const renderBody = (): ReactNode => {
    if (body === null || body.status === "loading") {
      return <p className={css.linkStatus} role="status" data-link-body-status="loading">{t("refsLoading")}</p>
    }
    if (body.status === "error") {
      return (
        <div className={css.linkError} role="alert" data-link-body-status="error">
          <span>{t("refsLoadFailed")}：{body.message}</span>
          <button type="button" className={css.linkRetry} onClick={() => { void load() }}>{t("refsRetry")}</button>
        </div>
      )
    }
    const dto = body.dto
    if (dto.status === "unavailable") {
      return <p className={css.linkStatus} role="status" data-link-body-status="unavailable">{t("projectionUnavailable")}</p>
    }
    if (dto.contentStatus === "source-unavailable") {
      return (
        <div className={css.linkError} role="alert" data-link-body-status="source-unavailable">
          <span>{t("projectionSourceUnavailable")}</span>
          <button type="button" className={css.linkRetry} onClick={() => { void load() }}>{t("refsRetry")}</button>
        </div>
      )
    }
    if (dto.nodes.length === 0) {
      return <p className={css.linkStatus} data-link-body-status="empty">{t("docEmptyBody")}</p>
    }
    return (
      <div data-link-body-status="ready">
        <ProjectedBody nodes={dto.nodes} contentStatus={dto.contentStatus} t={t} />
      </div>
    )
  }

  // Refresh belongs to a readable body; an unavailable one is retried by reopening the row.
  const ready = expanded && body !== null && body.status === "ready" && body.dto.status === "ok"

  return (
    <li className={css.linkRow} data-link-document={documentId} data-link-role={role}>
      <div className={css.linkHead}>
        {title !== null ? <span className={css.linkTitle}>{title}</span> : null}
        <span className={css.linkId}>{documentId}</span>
        <span className={css.roleChip}>{t(roleLabelKey(role))}</span>
        {expandable
          ? (
            <button
              type="button"
              className={css.linkToggle}
              aria-expanded={expanded}
              aria-controls={bodyId}
              data-link-toggle
              onClick={toggle}
            >
              <ChevronIcon expanded={expanded} />
              <span>{expanded ? t("refsCollapse") : t("refsExpand")}</span>
            </button>
          )
          : null}
        {canRemove
          ? (
            <button
              type="button"
              className={css.linkRemove}
              aria-label={t("linkDocumentRemoveRole", { role: t(roleLabelKey(role)), id: documentId })}
              title={t("linkDocumentRemove", { id: documentId })}
              disabled={busy}
              onClick={onRemove}
            >
              <CloseIcon />
            </button>
          )
          : null}
      </div>
      {expanded
        ? (
          <div id={bodyId} className={css.linkBody} data-link-body>
            {ready
              ? (
                <div className={css.linkBodyBar}>
                  <button
                    type="button"
                    className={css.linkRefresh}
                    data-link-refresh
                    disabled={busy}
                    onClick={() => { void load() }}
                  >
                    <RefreshIcon />
                    <span>{t("refresh")}</span>
                  </button>
                </div>
              )
              : null}
            {renderBody()}
          </div>
        )
        : null}
    </li>
  )
}

/**
 * Render linked documents with optional in-place read-only bodies and optional
 * link/unlink controls.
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
                <LinkedDocumentRow
                  key={`${link.documentId}:${link.role}`}
                  link={link}
                  t={t}
                  source={source}
                  canRemove={removable}
                  busy={busy !== null}
                  onRemove={() => { void removeLink(link.documentId, link.role) }}
                />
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
