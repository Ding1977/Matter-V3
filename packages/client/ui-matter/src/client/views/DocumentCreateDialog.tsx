/**
 * Document create dialog: folder or doc, Matter or repository source, optional
 * parent folder and project, and Markdown body. Sends one CreateDocumentRequest
 * with an idempotent request id; repository documents collect repoId/repoPath/md.
 *
 * @module @matter/ui-matter/client/views/DocumentCreateDialog
 */

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react"
import { createPortal } from "react-dom"
import { DOCUMENT_SOURCES } from "@matter/vocab"
import type { CreateDocumentRequest, DocumentDto, MatterIssueSource } from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import { LabelsPicker } from "../components/LabelsPicker.tsx"
import { useLabelCatalog } from "../components/useLabelCatalog.ts"
import { CloseIcon } from "./icons.tsx"
import css from "./form-dialog.module.css"

/** Props of the document create dialog. */
export interface DocumentCreateDialogProps {
  /** Source carrying the document write port. */
  readonly source: MatterIssueSource
  /** Dictionary lookup. */
  readonly t: Translate
  /** Folders available as parents. */
  readonly folders: readonly DocumentDto[]
  /** Parent chosen before opening (null for root, undefined for none). */
  readonly defaultParentId?: string | null
  /** Offer the folder kind choice; set false when the list only manages documents. */
  readonly allowFolder?: boolean
  /** Close without creating. */
  readonly onClose: () => void
  /** Called after a successful create. */
  readonly onCreated: (document: DocumentDto) => void
}

type DraftKind = "doc" | "folder"
type DraftSource = "matter" | "repo"

/** One client request id for create idempotency. */
function newRequestId(): string {
  const crypto = globalThis.crypto as { randomUUID?: () => string } | undefined
  if (typeof crypto?.randomUUID === "function") return crypto.randomUUID()
  return `doc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

/** Focusable elements for the Tab trap. */
const FOCUSABLE = 'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])'

/**
 * Render the document create dialog in a body portal.
 * @param props - source, dictionary, folders and callbacks.
 * @returns the portal element.
 */
export function DocumentCreateDialog({ source, t, folders, defaultParentId, allowFolder = true, onClose, onCreated }: DocumentCreateDialogProps): ReactNode {
  const [kind, setKind] = useState<DraftKind>("doc")
  const [docSource, setDocSource] = useState<DraftSource>("matter")
  const [title, setTitle] = useState("")
  const [parentId, setParentId] = useState<string>(defaultParentId ?? "")
  const [repoId, setRepoId] = useState("")
  const [repoPath, setRepoPath] = useState("")
  const [md, setMd] = useState("")
  const [labels, setLabels] = useState<readonly string[]>([])
  const [labelMenuOpen, setLabelMenuOpen] = useState(false)
  const labelCatalog = useLabelCatalog(source)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const requestIdRef = useRef(newRequestId())
  const titleRef = useRef<HTMLInputElement>(null)
  const dialogRef = useRef<HTMLDivElement>(null)
  const headingId = "matter-document-create-title"

  useEffect(() => {
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = "hidden"
    titleRef.current?.focus({ preventScroll: true })
    return () => {
      document.body.style.overflow = previousOverflow
      if (previousFocus?.isConnected === true) previousFocus.focus({ preventScroll: true })
    }
  }, [])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        event.preventDefault()
        if (!busy) onClose()
        return
      }
      if (event.key !== "Tab") return
      const dialog = dialogRef.current
      if (dialog === null) return
      const focusable = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE))
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (first === undefined || last === undefined) return
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }
    document.addEventListener("keydown", onKeyDown)
    return () => { document.removeEventListener("keydown", onKeyDown) }
  }, [busy, onClose])

  const submit = async (): Promise<void> => {
    if (busy) return
    const trimmed = title.trim()
    if (trimmed === "") {
      setError(t("docRequired"))
      titleRef.current?.focus({ preventScroll: true })
      return
    }
    const isFolder = kind === "folder"
    const isRepo = !isFolder && docSource === "repo"
    const trimmedRepoId = repoId.trim()
    const trimmedRepoPath = repoPath.trim()
    if (isRepo && (trimmedRepoId === "" || trimmedRepoPath === "" || md.trim() === "")) {
      setError(t("docRepoRequired"))
      return
    }
    const createDocument = source.createDocument
    if (createDocument === undefined) {
      setError(t("docNoPort"))
      return
    }
    const request: CreateDocumentRequest = {
      requestId: requestIdRef.current,
      kind,
      source: isRepo ? "repo" : "matter",
      title: trimmed,
      ...(parentId === "" ? {} : { parentId }),
      ...(labels.length === 0 ? {} : { labels }),
      ...(isRepo
        ? { repoId: trimmedRepoId, repoPath: trimmedRepoPath, md }
        : isFolder || md === "" ? {} : { md }),
    }
    setBusy(true)
    setError(null)
    try {
      const created = await createDocument.call(source, request)
      setBusy(false)
      onCreated(created)
      onClose()
    } catch (caught: unknown) {
      setBusy(false)
      setError(caught instanceof Error ? caught.message : String(caught))
    }
  }

  const onSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    void submit()
  }

  return createPortal(
    <div className={css.root}>
      <div className={css.mask} aria-hidden="true" onClick={() => { if (!busy) onClose() }} />
      <div ref={dialogRef} className={`${css.dialog} ${css.dialogWide}`} role="dialog" aria-modal="true" aria-labelledby={headingId}>
        <div className={css.head}>
          <h2 id={headingId} className={css.heading}>{t("newDocument")}</h2>
          <button type="button" className={css.close} aria-label={t("close")} onClick={onClose} disabled={busy}>
            <CloseIcon />
          </button>
        </div>
        <form className={css.form} onSubmit={onSubmit}>
          <div className={css.content}>
            <div className={css.row}>
              {allowFolder
                ? (
                  <label className={css.field}>
                    <span className={css.label}>{t("docKindLabel")}</span>
                    <select
                      className={css.select}
                      name="doc-kind"
                      value={kind}
                      onChange={(event) => {
                        const next = event.target.value === "folder" ? "folder" : "doc"
                        setKind(next)
                        setError(null)
                      }}
                      disabled={busy}
                    >
                      <option value="doc">{t("docKind_doc")}</option>
                      <option value="folder">{t("docKind_folder")}</option>
                    </select>
                  </label>
                )
                : null}
              {kind === "doc"
                ? (
                  <label className={css.field}>
                    <span className={css.label}>{t("docSourceLabel")}</span>
                    <select
                      className={css.select}
                      name="doc-source"
                      value={docSource}
                      onChange={(event) => {
                        setDocSource(event.target.value === "repo" ? "repo" : "matter")
                        setError(null)
                      }}
                      disabled={busy}
                    >
                      {DOCUMENT_SOURCES.map((entry) => (
                        <option key={entry} value={entry}>{t(`docSource_${entry}`)}</option>
                      ))}
                    </select>
                  </label>
                )
                : null}
            </div>
            <label className={css.field}>
              <span className={css.label}>{t("docTitle")}</span>
              <input
                ref={titleRef}
                className={css.input}
                name="doc-title"
                value={title}
                onChange={(event) => { setTitle(event.target.value) }}
                placeholder={t("docTitlePlaceholder")}
                aria-required="true"
                autoComplete="off"
                disabled={busy}
              />
            </label>
            <div className={css.row}>
              <label className={css.field}>
                <span className={css.label}>{t("docParent")}</span>
                <select className={css.select} name="doc-parent" value={parentId} onChange={(event) => { setParentId(event.target.value) }} disabled={busy}>
                  <option value="">{t("docParentRoot")}</option>
                  {folders.map((folder) => (
                    <option key={folder.id} value={folder.id}>{folder.title} · {folder.id}</option>
                  ))}
                </select>
              </label>
            </div>
            <div className={css.row}>
              <span className={css.field}>
                <span className={css.label}>{t("field_labels")}</span>
                <LabelsPicker
                  source={source}
                  value={labels}
                  onChange={setLabels}
                  customLabels={labelCatalog.labels}
                  onCustomLabelsChange={labelCatalog.setLabels}
                  t={t}
                  open={labelMenuOpen}
                  onOpenChange={setLabelMenuOpen}
                  disabled={busy}
                  placeholder={t("docLabelsAdd")}
                  triggerLabel={t("field_labels")}
                />
              </span>
            </div>
            {kind === "doc" && docSource === "repo"
              ? (
                <>
                  <div className={css.row}>
                    <label className={css.field}>
                      <span className={css.label}>{t("docRepoId")}</span>
                      <input
                        className={css.input}
                        name="doc-repo-id"
                        value={repoId}
                        onChange={(event) => { setRepoId(event.target.value) }}
                        placeholder={t("docRepoIdPlaceholder")}
                        autoComplete="off"
                        spellCheck={false}
                        disabled={busy}
                      />
                    </label>
                    <label className={css.field}>
                      <span className={css.label}>{t("docRepoPath")}</span>
                      <input
                        className={css.input}
                        name="doc-repo-path"
                        value={repoPath}
                        onChange={(event) => { setRepoPath(event.target.value) }}
                        placeholder={t("docRepoPathPlaceholder")}
                        autoComplete="off"
                        spellCheck={false}
                        disabled={busy}
                      />
                    </label>
                  </div>
                  <label className={css.field}>
                    <span className={css.label}>{t("docContent")}</span>
                    <textarea
                      className={css.textarea}
                      name="doc-md"
                      value={md}
                      onChange={(event) => { setMd(event.target.value) }}
                      placeholder={t("docContentPlaceholder")}
                      rows={6}
                      disabled={busy}
                    />
                  </label>
                </>
              )
              : kind === "doc"
                ? (
                  <label className={css.field}>
                    <span className={css.label}>{t("docContent")}</span>
                    <textarea
                      className={css.textarea}
                      name="doc-md"
                      value={md}
                      onChange={(event) => { setMd(event.target.value) }}
                      placeholder={t("docContentPlaceholder")}
                      rows={6}
                      disabled={busy}
                    />
                  </label>
                )
                : null}
          </div>
          {error !== null ? <p className={css.error} role="alert">{error}</p> : null}
          <div className={css.footer}>
            <button type="button" className={css.secondaryBtn} onClick={onClose} disabled={busy}>{t("cancel")}</button>
            <button type="submit" className={css.primaryBtn} disabled={busy}>
              {busy ? t("creatingDocument") : kind === "folder" ? t("newFolder") : t("newDocument")}
            </button>
          </div>
        </form>
      </div>
    </div>,
    document.body,
  )
}
