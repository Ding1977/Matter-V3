/**
 * Documents section of the Matter workspace: renders the workspace document
 * tree from the document Remote namespace, creates folders and Matter or
 * repository documents, and opens a document's body for reading. A source that
 * exposes `getDocumentReferences` is read through the host's read-only
 * projection; otherwise the plain Markdown preview is used.
 *
 * @module @matter/ui-matter/client/views/DocsSection
 */

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react"
import type { DocumentDto, DocumentEditorDto, DocumentTreeNodeDto, MatterIssueSource } from "../contract/index.ts"
import type { DocumentReferencesDto } from "@matter/references-controller/types"
import type { Translate } from "../locale.ts"
import { ChevronIcon, CloseIcon, DocIcon, FolderIcon, PlusIcon, RefreshIcon } from "./icons.tsx"
import { DocumentCreateDialog } from "./DocumentCreateDialog.tsx"
import { IssueBodyProjection } from "./IssueBodyProjection.tsx"
import { ProjectedBody } from "./ProjectedBody.tsx"
import { hasReferenceRows, ReferenceLists } from "./ReferenceLists.tsx"
import css from "./knowledge.module.css"

/** Props of the documents section. */
export interface DocsSectionProps {
  /** Work-item source that also carries the document port. */
  readonly source: MatterIssueSource
  /** Dictionary lookup. */
  readonly t: Translate
}

/** Load state of the document tree. */
type TreeState =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly roots: readonly DocumentTreeNodeDto[] }
  | { readonly status: "error"; readonly message: string }

/** Load state of the opened document body. */
type BodyState =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly md?: string }
  | { readonly status: "error"; readonly message: string }
  | { readonly status: "references-available"; readonly dto: DtoFromReferences }
  | { readonly status: "references-error"; readonly message: string }

/** The host references projection for one document. */
type DtoFromReferences = DocumentReferencesDto

/** Flatten the tree into docs for counts and parent pickers. */
function flatten(nodes: readonly DocumentTreeNodeDto[]): readonly DocumentDto[] {
  const out: DocumentDto[] = []
  const visit = (list: readonly DocumentTreeNodeDto[]): void => {
    for (const node of list) {
      out.push(node.document)
      visit(node.children)
    }
  }
  visit(nodes)
  return out
}

/** Collect the ids of every folder currently expanded along the tree. */
function allFolderIds(nodes: readonly DocumentTreeNodeDto[]): ReadonlySet<string> {
  const ids = new Set<string>()
  const visit = (list: readonly DocumentTreeNodeDto[]): void => {
    for (const node of list) {
      if (node.children.length > 0) ids.add(node.document.id)
      visit(node.children)
    }
  }
  visit(nodes)
  return ids
}

/** Short source badge label. */
function sourceKey(source: string): string {
  return source === "repo" ? "docSource_repo" : "docSource_matter"
}

/**
 * Render a document body from the host references projection.
 *
 * @param doc - the document whose title stays visible even when its body cannot be read.
 * @param dto - the host outcome: unavailable, ok with a content status, or ok with nodes.
 * @param t - dictionary lookup.
 * @param retry - re-request the projection.
 * @returns the rendered body or a visible, explainable state.
 */
function renderReferenceBody(doc: DocumentDto, dto: DocumentReferencesDto, t: Translate, retry: () => void): ReactNode {
  if (dto.status === "unavailable") {
    return <p className={css.notice} role="status" data-references-status="unavailable">{t("projectionUnavailable")}</p>
  }
  if (dto.contentStatus === "source-unavailable") {
    return (
      <div className={css.notice} role="alert" data-references-status="source-unavailable">
        <span className={css.grow}>{t("projectionSourceUnavailable")} · {doc.title}</span>
        <button type="button" className={css.btn} onClick={retry}>{t("retry")}</button>
      </div>
    )
  }
  if (dto.nodes.length === 0) {
    return <p className={css.notice} data-references-status="empty">{t("docEmptyBody")}</p>
  }
  return <ProjectedBody nodes={dto.nodes} contentStatus={dto.contentStatus} t={t} />
}

/**
 * Render the documents section.
 * @param props - source and dictionary.
 * @returns the section element.
 */
export function DocsSection({ source, t }: DocsSectionProps): ReactNode {
  const [state, setState] = useState<TreeState>({ status: "loading" })
  const [reload, setReload] = useState(0)
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set())
  const [selected, setSelected] = useState<string | null>(null)
  const [body, setBody] = useState<BodyState | null>(null)
  const [createParent, setCreateParent] = useState<string | null | undefined>(undefined)
  const [notice, setNotice] = useState<string | null>(null)
  const [bodyReload, setBodyReload] = useState(0)

  const documentTree = source.documentTree
  const canCreate = typeof source.createDocument === "function"

  useEffect(() => {
    const subscribe = source.subscribeChanges
    if (subscribe === undefined) return
    return subscribe((change) => {
      if (change.kind === "reset" || change.kind === "document") {
        setReload((value) => value + 1)
        setBodyReload((value) => value + 1)
      } else if (change.kind === "issue") {
        setBodyReload((value) => value + 1)
      }
    })
  }, [source])

  useEffect(() => {
    if (documentTree === undefined) {
      setState({ status: "error", message: t("docNoPort") })
      return
    }
    let alive = true
    setState({ status: "loading" })
    documentTree.call(source).then((roots) => {
      if (!alive) return
      setState({ status: "ready", roots })
      setExpanded((previous) => {
        // First load opens every non-empty folder so documents are visible at a glance.
        const next = new Set(previous)
        for (const id of allFolderIds(roots)) next.add(id)
        return next
      })
    }).catch((error: unknown) => {
      if (alive) setState({ status: "error", message: error instanceof Error ? error.message : String(error) })
    })
    return () => { alive = false }
  }, [source, documentTree, reload, t])

  const docs = useMemo(() => state.status === "ready" ? flatten(state.roots) : [], [state])
  const folders = useMemo(() => docs.filter((entry) => entry.kind === "folder"), [docs])
  const docCount = useMemo(() => docs.filter((entry) => entry.kind === "doc").length, [docs])
  const selectedDoc = selected === null ? undefined : docs.find((entry) => entry.id === selected)

  useEffect(() => {
    if (selectedDoc === undefined) {
      setBody(null)
      return
    }
    if (selectedDoc.kind !== "doc") {
      setBody({ status: "ready", md: undefined })
      return
    }
    let alive = true
    setBody({ status: "loading" })
    // A host that exposes the references surface is the authority on what this
    // reader may see of the body: read the projection first, and fall back to
    // the editable body only when the projection itself is not offered.
    const readReferences = source.getDocumentReferences
    if (readReferences !== undefined) {
      readReferences.call(source, selectedDoc.id).then((dto) => {
        if (alive) setBody({ status: "references-available", dto })
      }).catch((error: unknown) => {
        if (alive) setBody({ status: "references-error", message: error instanceof Error ? error.message : String(error) })
      })
      return () => { alive = false }
    }
    const getForEditor = source.getDocumentForEditor
    const getDocument = source.getDocument
    const request: Promise<DocumentEditorDto | DocumentDto> = getForEditor !== undefined
      ? getForEditor.call(source, selectedDoc.id)
      : getDocument !== undefined
        ? getDocument.call(source, selectedDoc.id)
        : Promise.reject(new Error(t("docBodyUnavailable")))
    request.then((result) => {
      if (alive) setBody({ status: "ready", md: result.md })
    }).catch((error: unknown) => {
      if (alive) setBody({ status: "error", message: error instanceof Error ? error.message : String(error) })
    })
    return () => { alive = false }
  }, [source, selectedDoc, bodyReload, t])

  const retry = useCallback((): void => {
    setNotice(null)
    setReload((value) => value + 1)
  }, [])

  const toggle = (id: string): void => {
    setExpanded((previous) => {
      const next = new Set(previous)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const openCreate = (parentId: string | null): void => {
    setNotice(null)
    setCreateParent(parentId)
  }

  const renderNodes = (nodes: readonly DocumentTreeNodeDto[], depth: number): ReactNode => (
    <ul className={depth === 0 ? css.tree : css.children} role={depth === 0 ? undefined : "group"}>
      {nodes.map((node) => {
        const doc = node.document
        const isFolder = doc.kind === "folder"
        const isOpen = isFolder && expanded.has(doc.id)
        return (
          <li key={doc.id} className={css.treeItem} data-doc-id={doc.id} data-doc-kind={doc.kind}>
            <div className={css.treeRow} data-selected={selected === doc.id ? "true" : "false"}>
              {isFolder
                ? (
                  <button
                    type="button"
                    className={css.rail}
                    aria-label={t("docOpen", { title: doc.title })}
                    aria-expanded={isOpen}
                    onClick={() => { toggle(doc.id) }}
                  >
                    <ChevronIcon expanded={isOpen} />
                  </button>
                )
                : <span className={css.railSpacer} aria-hidden="true" />}
              <button
                type="button"
                className={css.treeLabel}
                aria-pressed={selected === doc.id}
                title={doc.path}
                onClick={() => { setSelected(doc.id) }}
              >
                {isFolder
                  ? <FolderIcon className={`${css.treeIcon} ${css.treeIconFolder}`} />
                  : <DocIcon className={css.treeIcon} />}
                <span className={isFolder ? `${css.treeTitle} ${css.treeTitleFolder}` : css.treeTitle}>{doc.title}</span>
                <span className={css.treeMeta}>
                  <span className={`${css.treeSource} ${doc.source === "repo" ? css.treeSourceRepo : ""}`}>{t(sourceKey(doc.source))}</span>
                </span>
              </button>
            </div>
            {isFolder && isOpen ? renderNodes(node.children, depth + 1) : null}
            {isFolder && isOpen && node.children.length === 0
              ? <div className={css.treeEmptyChildren}>{t("noDocsYet")}</div>
              : null}
          </li>
        )
      })}
    </ul>
  )

  const exactCount = state.status === "ready" ? docs.length : 0

  return (
    <div className={css.section} data-matter-section="docs">
      <div className={css.pane}>
        <div className={css.toolbar}>
          <span className={css.count}>
            {state.status === "ready" ? t("docCount", { count: docCount }) : t("docs")}
          </span>
          <span className={css.toolbarSpacer} />
          <button type="button" className={css.btn} onClick={retry} aria-label={t("refresh")} title={t("refresh")}>
            <RefreshIcon />
            <span>{t("refresh")}</span>
          </button>
          {canCreate
            ? (
              <>
                <button type="button" className={css.btn} onClick={() => { openCreate(null) }} data-matter-action="create-folder">
                  <FolderIcon />
                  <span>{t("newFolder")}</span>
                </button>
                <button
                  type="button"
                  className={`${css.btn} ${css.btnPrimary}`}
                  onClick={() => { openCreate(null) }}
                  data-matter-action="create-document"
                >
                  <PlusIcon />
                  <span>{t("newDocument")}</span>
                </button>
              </>
            )
            : null}
        </div>

        {notice !== null ? <p className={css.notice} role="status">{notice}</p> : null}

        {state.status === "loading"
          ? <p className={css.notice} role="status">{t("loading")}</p>
          : state.status === "error"
            ? (
              <div className={`${css.notice} ${css.noticeError}`} role="alert">
                <span className={css.grow}>{t("loadFailed")}：{state.message}</span>
                <button type="button" className={css.btn} onClick={retry}>{t("retry")}</button>
              </div>
            )
            : exactCount === 0
              ? (
                <div className={css.notice} data-matter-empty="docs">
                  <span className={css.grow}>{t("empty_docs_title")} · {t("empty_docs_body")}</span>
                </div>
              )
              : (
                <nav aria-label={t("docs")} data-matter-tree="documents">
                  {renderNodes(state.roots, 0)}
                </nav>
              )}

        {selectedDoc !== undefined
          ? (
            <div className={css.viewer} data-matter-viewer="document" aria-label={selectedDoc.title}>
              <div className={css.viewerHead}>
                <div className={css.viewerTitles}>
                  <h2 className={css.viewerTitle}>{selectedDoc.title}</h2>
                  <span className={css.viewerMeta}>
                    <span>{selectedDoc.id}</span> · <span>{selectedDoc.path}</span>
                    {selectedDoc.repoPath !== undefined ? <> · {t("docRepoPathLabel", { path: selectedDoc.repoPath })}</> : null}
                  </span>
                </div>
                <button
                  type="button"
                  className={css.iconBtn}
                  aria-label={t("docClose")}
                  title={t("docClose")}
                  onClick={() => { setSelected(null) }}
                >
                  <CloseIcon />
                </button>
              </div>
              <div className={css.viewerBody}>
                {selectedDoc.kind === "folder"
                  ? (
                    <div className={css.notice}>
                      <span className={css.grow}>
                        {t("docFolder")} · {t("docCount", { count: docs.filter((entry) => entry.parentId === selectedDoc.id).length })}
                      </span>
                      {canCreate
                        ? <button type="button" className={css.btn} onClick={() => { openCreate(selectedDoc.id) }}>{t("newDocument")}</button>
                        : null}
                    </div>
                  )
                  : body === null || body.status === "loading"
                    ? <p className={css.notice} role="status">{t("loading")}</p>
                    : body.status === "error" || body.status === "references-error"
                      ? (
                        <div className={`${css.notice} ${css.noticeError}`} role="alert">
                          <span className={css.grow}>{t("docBodyUnavailable")}：{body.message}</span>
                          <button type="button" className={css.btn} onClick={() => { setBodyReload((value) => value + 1) }}>{t("retry")}</button>
                        </div>
                      )
                      : body.status === "references-available"
                        ? (
                          <>
                            {renderReferenceBody(selectedDoc, body.dto, t, () => { setBodyReload((value) => value + 1) })}
                            {body.dto.status === "ok" && hasReferenceRows(body.dto)
                              ? (
                                <div className={css.referenceArea}>
                                  <ReferenceLists dto={body.dto} source={source} t={t} />
                                </div>
                              )
                              : null}
                          </>
                        )
                        : body.md === undefined || body.md.trim() === ""
                          ? <p className={css.notice}>{t("docEmptyBody")}</p>
                          : <IssueBodyProjection md={body.md} t={t} />}
              </div>
            </div>
          )
          : null}
      </div>
      {createParent !== undefined
        ? (
          <DocumentCreateDialog
            source={source}
            t={t}
            folders={folders}
            defaultParentId={createParent}
            onClose={() => { setCreateParent(undefined) }}
            onCreated={(created) => {
              setNotice(t("docCreated", { title: created.title }))
              if (created.parentId !== undefined) {
                setExpanded((previous) => new Set([...previous, created.parentId!]))
              }
              setReload((value) => value + 1)
            }}
          />
        )
        : null}
    </div>
  )
}
