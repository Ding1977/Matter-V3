/**
 * Full-page document create view. Shares the document detail geometry
 * (template, fields, BlockNote editor in draft mode) and owns the draft save
 * state machine: blank drafts never create, first real content creates once
 * with a stable requestId, later edits autosave under baseRev/baseContentRev,
 * and leaving flushes the save or keeps the page open with a retryable error.
 *
 * @module @matter/ui-matter/client/views/DocumentCreateView
 */

import { useEffect, useRef, useState, type ReactNode } from "react"
import type { CreateDocumentRequest, DocumentDto, MatterIssueSource } from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import { Capsule, CapsuleList } from "../components/Capsule.tsx"
import { LabelsPicker } from "../components/LabelsPicker.tsx"
import { useLabelCatalog } from "../components/useLabelCatalog.ts"
import { LABEL_COLOR_HEX, labelColorHex } from "../domain/labels.ts"
import { documentSourceLabel, documentSourceMeta } from "../domain/document-labels.ts"
import { hasDocumentDraftContent, isBlankDocumentBlocks } from "../domain/document-draft.ts"
import { DetailFields, IssueDetailTemplate, type TemplateField } from "../templates/index.ts"
import { IssueBodyEditor } from "../editor/IssueBodyEditor.tsx"
import { DocumentCreateTopBar } from "./DocumentCreateTopBar.tsx"
import css from "./detail.module.css"
import workspaceCss from "./workspace.module.css"
import createCss from "./document-create.module.css"
import { useDetailWidth } from "./useDetailWidth.ts"

/** Props of the full-page document create view. */
export interface DocumentCreateViewProps {
  /** Source exposing document writes and the label catalog. */
  readonly source: MatterIssueSource
  /** Dictionary lookup. */
  readonly t: Translate
  /** Parent document selected from the context, omitted for a root document. */
  readonly parentId?: string
  /** Called once after the first successful create (id/URL/list refresh). */
  readonly onCreated: (document: DocumentDto) => void
  /** Called after any subsequent save so the list can refresh. */
  readonly onSaved?: (document: DocumentDto) => void
  /** Leave the create page after a successful flush (or a blank draft). */
  readonly onBack: () => void
}

/** Autosave debounce after a draft edit. */
const AUTOSAVE_DELAY_MS = 800

/** Serialized empty block tree used to seed the draft editor once. */
const INITIAL_BLOCKS = "[]"

/** Human-readable failure message. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** One client request id for create idempotency. */
function newRequestId(): string {
  const crypto = globalThis.crypto as { randomUUID?: () => string } | undefined
  if (typeof crypto?.randomUUID === "function") return crypto.randomUUID()
  return `doc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

/** Whether two label lists contain the same names in order. */
function sameLabels(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index])
}

/** Whether two serialized block trees are equivalent for saving. */
function sameBlocks(a: string, b: string): boolean {
  if (a === b) return true
  if (isBlankDocumentBlocks(a) && isBlankDocumentBlocks(b)) return true
  return false
}

/** Save lifecycle shown under the draft body. */
type SavePhase = "idle" | "saving" | "saved" | "error"

/**
 * Render the full-page document create view.
 * @param props - source, dictionary, parent context and navigation callbacks.
 * @returns the create page element.
 */
export function DocumentCreateView(props: DocumentCreateViewProps): ReactNode {
  const { source, t, parentId, onCreated, onSaved, onBack } = props
  const [title, setTitle] = useState("")
  const [labels, setLabels] = useState<readonly string[]>([])
  const [doc, setDoc] = useState<DocumentDto | undefined>(undefined)
  const [parentTitle, setParentTitle] = useState<string | undefined>(undefined)
  const [phase, setPhase] = useState<SavePhase>("idle")
  const [error, setError] = useState<string | null>(null)
  const [labelMenuOpen, setLabelMenuOpen] = useState(false)
  const catalog = useLabelCatalog(source)
  const width = useDetailWidth()

  const latestRef = useRef<{ title: string; labels: readonly string[]; blocksJson: string }>({
    title: "", labels: [], blocksJson: INITIAL_BLOCKS,
  })
  const docRef = useRef<DocumentDto | undefined>(undefined)
  const savedBlocksRef = useRef(INITIAL_BLOCKS)
  const dirtyRef = useRef(false)
  const savingRef = useRef<Promise<boolean> | null>(null)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const requestIdRef = useRef(newRequestId())
  const disposedRef = useRef(false)
  const callbacksRef = useRef({ onCreated, onSaved, onBack })
  callbacksRef.current = { onCreated, onSaved, onBack }
  const tRef = useRef(t)
  tRef.current = t
  const saveNowRef = useRef<() => Promise<boolean>>(() => Promise.resolve(true))

  const clearTimer = (): void => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }
  }

  useEffect(() => {
    disposedRef.current = false
    return () => {
      disposedRef.current = true
      clearTimer()
      const latest = latestRef.current
      if (dirtyRef.current && hasDocumentDraftContent(latest.title, latest.blocksJson)) {
        void saveNowRef.current()
      }
    }
  }, [])

  useEffect(() => {
    if (parentId === undefined) {
      setParentTitle(undefined)
      return
    }
    let alive = true
    const readParent = async (): Promise<DocumentDto | undefined> => {
      if (source.getDocument !== undefined) return source.getDocument(parentId)
      if (source.listDocuments !== undefined) {
        return (await source.listDocuments()).find((entry) => entry.id === parentId)
      }
      return undefined
    }
    readParent().then((parent) => {
      if (alive && parent !== undefined) setParentTitle(parent.title)
    }).catch(() => undefined)
    return () => { alive = false }
  }, [source, parentId])

  const saveOnce = async (): Promise<void> => {
    const latest = latestRef.current
    const current = docRef.current
    if (current === undefined) {
      if (!hasDocumentDraftContent(latest.title, latest.blocksJson)) return
      const create = source.createDocument
      if (create === undefined) throw new Error(tRef.current("docNoPort"))
      const trimmed = latest.title.trim()
      const hasBody = !isBlankDocumentBlocks(latest.blocksJson)
      const request: CreateDocumentRequest = {
        requestId: requestIdRef.current,
        kind: "doc",
        source: "matter",
        title: trimmed === "" ? tRef.current("docUntitledTitle") : trimmed,
        ...(parentId === undefined ? {} : { parentId }),
        ...(latest.labels.length === 0 ? {} : { labels: latest.labels }),
        ...(hasBody ? { blocksJson: latest.blocksJson } : {}),
      }
      const created = await create.call(source, request)
      docRef.current = created
      savedBlocksRef.current = hasBody ? latest.blocksJson : INITIAL_BLOCKS
      if (!disposedRef.current) setDoc(created)
      callbacksRef.current.onCreated(created)
      callbacksRef.current.onSaved?.(created)
      return
    }
    let next = current
    const patch: { title?: string; labels?: readonly string[] } = {}
    const trimmed = latest.title.trim()
    if (trimmed !== "" && trimmed !== current.title) patch.title = trimmed
    if (!sameLabels(latest.labels, current.labels ?? [])) patch.labels = latest.labels
    if (patch.title !== undefined || patch.labels !== undefined) {
      const update = source.updateDocument
      if (update === undefined) throw new Error(tRef.current("docNoPort"))
      next = await update.call(source, { documentId: current.id, baseRev: current.rev, patch })
      docRef.current = next
      if (!disposedRef.current) setDoc(next)
      callbacksRef.current.onSaved?.(next)
    }
    if (!sameBlocks(latest.blocksJson, savedBlocksRef.current)) {
      const updateContent = source.updateDocumentContent
      if (updateContent === undefined) throw new Error(tRef.current("docNoPort"))
      const blocksToSave = latest.blocksJson
      next = await updateContent.call(source, { documentId: next.id, baseContentRev: next.contentRev, blocksJson: blocksToSave })
      savedBlocksRef.current = blocksToSave
      docRef.current = next
      if (!disposedRef.current) setDoc(next)
      callbacksRef.current.onSaved?.(next)
    }
  }

  const saveNow = async (): Promise<boolean> => {
    clearTimer()
    if (savingRef.current !== null) return savingRef.current
    const run = (async (): Promise<boolean> => {
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const latest = latestRef.current
        if (docRef.current === undefined && !hasDocumentDraftContent(latest.title, latest.blocksJson)) {
          dirtyRef.current = false
          if (!disposedRef.current) {
            setPhase("idle")
            setError(null)
          }
          return true
        }
        const snapshot = latest.title
        const snapshotLabels = latest.labels
        const snapshotBlocks = latest.blocksJson
        if (!disposedRef.current) {
          setPhase("saving")
          setError(null)
        }
        try {
          await saveOnce()
        } catch (caught: unknown) {
          dirtyRef.current = true
          if (!disposedRef.current) {
            setPhase("error")
            setError(messageOf(caught))
          }
          return false
        }
        const after = latestRef.current
        if (after.title === snapshot && sameLabels(after.labels, snapshotLabels) && after.blocksJson === snapshotBlocks) {
          dirtyRef.current = false
          if (!disposedRef.current) {
            setPhase("saved")
            setError(null)
          }
          return true
        }
      }
      dirtyRef.current = true
      return true
    })()
    const tracked: Promise<boolean> = run.finally(() => {
      if (savingRef.current === tracked) savingRef.current = null
    })
    savingRef.current = tracked
    return tracked
  }
  saveNowRef.current = saveNow

  const flushAll = async (): Promise<boolean> => {
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const ok = await saveNow()
      if (!ok) return false
      if (!dirtyRef.current) return true
    }
    return !dirtyRef.current
  }

  const scheduleSave = (): void => {
    dirtyRef.current = true
    const latest = latestRef.current
    if (docRef.current === undefined && !hasDocumentDraftContent(latest.title, latest.blocksJson)) {
      clearTimer()
      dirtyRef.current = false
      setPhase("idle")
      setError(null)
      return
    }
    setPhase("saving")
    setError(null)
    clearTimer()
    timerRef.current = setTimeout(() => {
      timerRef.current = null
      void saveNowRef.current()
    }, AUTOSAVE_DELAY_MS)
  }

  const onTitleChange = (value: string): void => {
    setTitle(value)
    latestRef.current = { ...latestRef.current, title: value }
    scheduleSave()
  }

  const onBodyChange = (blocksJson: string): void => {
    latestRef.current = { ...latestRef.current, blocksJson }
    scheduleSave()
  }

  const onLabelsChange = (next: readonly string[]): void => {
    setLabels(next)
    latestRef.current = { ...latestRef.current, labels: next }
    scheduleSave()
  }

  const retry = (): void => {
    clearTimer()
    void saveNowRef.current()
  }

  const back = async (): Promise<void> => {
    clearTimer()
    const latest = latestRef.current
    if (docRef.current === undefined && !hasDocumentDraftContent(latest.title, latest.blocksJson)) {
      callbacksRef.current.onBack()
      return
    }
    const ok = await flushAll()
    if (ok) callbacksRef.current.onBack()
  }

  const sourceMeta = documentSourceMeta("matter")
  const paletteHex = (color: string): string => LABEL_COLOR_HEX[color as keyof typeof LABEL_COLOR_HEX] ?? LABEL_COLOR_HEX.gray
  const fields: TemplateField[] = [
    {
      key: "labels",
      label: t("field_labels"),
      interactive: true,
      value: (
        <span className={createCss.labelsRow} data-doc-labels="">
          <CapsuleList>
            {labels.length === 0
              ? <Capsule label={t("docNoLabel")} empty dot={false} />
              : labels.map((label) => {
                const custom = catalog.labels.find((entry) => entry.name === label)
                return <Capsule key={label} label={label} dotColor={custom === undefined ? undefined : labelColorHex(custom.color as never)} />
              })}
          </CapsuleList>
          <LabelsPicker
            source={source}
            value={labels}
            onChange={onLabelsChange}
            customLabels={catalog.labels}
            onCustomLabelsChange={catalog.setLabels}
            t={t}
            open={labelMenuOpen}
            onOpenChange={setLabelMenuOpen}
            triggerVariant="ghost"
            placeholder={t("docLabelsAdd")}
            triggerLabel={t("docLabelsQuick")}
          />
        </span>
      ),
    },
    {
      key: "source",
      label: t("docSourceLabel"),
      value: (
        <CapsuleList>
          <Capsule label={documentSourceLabel("matter", t)} dotColor={paletteHex(sourceMeta.color)} />
        </CapsuleList>
      ),
    },
    { key: "kind", label: t("docKindLabel"), value: <Capsule label={t("docKind_doc")} dot={false} /> },
    {
      key: "parent",
      label: t("docParentDoc"),
      value: parentId === undefined ? <span>{t("docParentNone")}</span> : <span>{parentTitle ?? parentId}</span>,
    },
    { key: "visibility", label: t("docVisibilityLabel"), value: <Capsule label={t("docVisibility_inherit")} dot={false} /> },
    { key: "createdBy", label: t("docCreatedBy"), value: <span>{doc?.createdBy ?? "—"}</span> },
    {
      key: "createdAt",
      label: t("docCreatedAt"),
      value: <span>{doc === undefined ? "—" : new Date(doc.createdAt).toISOString().slice(0, 10)}</span>,
    },
    {
      key: "updatedAt",
      label: t("docUpdatedAt"),
      value: <span>{doc === undefined ? "—" : new Date(doc.updatedAt).toISOString().slice(0, 10)}</span>,
    },
  ]

  return (
    <>
      <DocumentCreateTopBar t={t} onBack={() => { void back() }} document={doc} title={title} />
      <div className={workspaceCss.detailBody}>
        <div className={css.root} data-matter-document-create="" data-matter-detail-kind="document-create">
          <div className={css.scroll} ref={width.scrollRef}>
        <div className={css.column} style={width.columnStyle} data-matter-detail-column="">
          <IssueDetailTemplate
            title={(
              <input
                className={createCss.titleInput}
                value={title}
                onChange={(event) => { onTitleChange(event.target.value) }}
                placeholder={t("docUntitledTitle")}
                aria-label={t("docTitle")}
                autoComplete="off"
                data-doc-create-title=""
              />
            )}
            meta={<span data-doc-meta="">{doc === undefined ? t("newDocument") : doc.id}</span>}
            fields={fields}
            body={(
              <>
                <IssueBodyEditor
                  source={source}
                  t={t}
                  heading={false}
                  annotationContext={title.trim() || t("docUntitledTitle")}
                  draft={{ blocksJson: INITIAL_BLOCKS, onChange: onBodyChange }}
                />
                <div className={createCss.saveRow} data-doc-create-status={phase}>
                  {phase === "saving" ? <span role="status">{t("saving")}</span> : null}
                  {phase === "saved" ? <span role="status">{t("saved")}</span> : null}
                  {phase === "error" && error !== null
                    ? (
                      <div className={createCss.errorBox} role="alert" data-doc-create-error="">
                        <span>{t("editorSaveFailed")}: {error}</span>
                        <button type="button" className={createCss.retry} onClick={retry}>{t("retry")}</button>
                      </div>
                    )
                    : null}
                </div>
              </>
            )}
            containerProps={{ "data-matter-document-create": "page" }}
          />
          </div>
        </div>
      </div>
    </div>
    </>
  )
}
