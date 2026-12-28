/**
 * Inline issue body editor: mounts BlockNote directly in the detail page,
 * autosaves block-tree changes through updateContent, and falls back to the
 * Markdown projection when a source cannot edit or a body has unsupported blocks.
 *
 * Conflict handling: a save that fails with a stale `contentRev` pauses
 * autosave (`blocked`) and makes the editor read-only until the user reloads.
 * Reload discards the unsaved local draft and loads the latest revision; no
 * retry path exists for a stale revision. Live `subscribeChanges` events for
 * the edited target are compared by `contentRev`: a newer revision while clean
 * reloads silently, while dirty shows a notice with a reload action; the
 * editor's own save echo carries the same revision and is ignored.
 *
 * @module @matter/ui-matter/client/editor/IssueBodyEditor
 */

import { createElement, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { BlockNoteView } from "@blocknote/mantine"
import { FormattingToolbarController, SideMenuController } from "@blocknote/react"
import type { Block } from "@matter/blocks"
import type { DocumentDto, IssueDetailDto, IssueDto, MatterIssueSource } from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import { FileText } from "lucide-react"
import { IssueBodyProjection } from "../views/IssueBodyProjection.tsx"
import { IssueLinksDialog } from "../views/IssueLinksDialog.tsx"
import { IssueReferenceBody } from "../views/IssueReferenceBody.tsx"
import { AnnotationProvider } from "./annotation.tsx"
import { BlockSideMenu } from "./BlockSideMenu.tsx"
import { CompactFormattingToolbar } from "./CompactFormattingToolbar.tsx"
import { MatterSlashMenuController, type MatterSlashCommand } from "./slash-menu.tsx"
import { bootBodyEditor, readBodyEditor } from "./editor.ts"
import { installEditorStyles } from "./editor-styles.ts"
import { hasBlockDrift, hostBlocksToOur, isEditableHostBlocks, ourBlocksToHost, parseHostBlocks, parseHostBlocksWithReport } from "./host-bridge.ts"
import { saveErrorOf, type SaveError } from "./save-error.ts"
import { EditorErrorAlert, EditorRemoteUpdateNotice } from "./EditorNotices.tsx"
import { useEditorLiveChange, type LiveEditorPayload } from "./editor-live.ts"
import { useDocumentTheme } from "./document-theme.ts"
import type { OurABlock } from "./contract/types.ts"
import type { BnEditor } from "./mapping/schema.ts"
import { zh } from "./zh-locale.ts"
import { en as enDictionary } from "./en-locale.ts"
import css from "./body-editor.module.css"

/** Props the body editor receives. */
export interface IssueBodyEditorProps {
  /** Source exposing getForEditor / updateContent. */
  readonly source: MatterIssueSource
  /** Work item whose body is edited. Omit when editing a document body. */
  readonly issueId?: string
  /** Document whose body is edited; switches reads and writes to the document namespace. */
  readonly documentId?: string
  /** Markdown projection used while loading and for read-only fallbacks. */
  readonly md?: string
  /** Dictionary lookup. */
  readonly t: Translate
  /** Called with the updated issue after an autosave succeeds. */
  readonly onSaved?: (issue: IssueDto) => void
  /** Called with the updated document after a document autosave succeeds. */
  readonly onDocumentSaved?: (document: DocumentDto) => void
  /** Current document links; shown by the slash menu's linked-documents dialog. */
  readonly links?: IssueDetailDto["links"]
  /** Replace the loaded detail after the linked-documents dialog writes a link. */
  readonly onDetailUpdated?: (detail: IssueDetailDto) => void
  /** Render the "描述" title; detail blocks hide it because the tab/section owns the title. */
  readonly heading?: boolean
  /** Optional host context included in prompts sent to the Conversation window. */
  readonly annotationContext?: string
  /** Local draft mode for unsaved documents: no read/write port is called. */
  readonly draft?: {
    /** Serialized host blocks to seed the editor; empty starts a blank document. */
    readonly blocksJson?: string
    /** Receive serialized host blocks after every edit. */
    readonly onChange: (blocksJson: string) => void
  }
}

/** Editor load state. */
type EditorLoad =
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly message: string }
  | { readonly status: "unsupported" }
  | {
    readonly status: "ready"
    readonly blocks: readonly OurABlock[]
    readonly host: readonly Block[]
    readonly contentRev: number
  }

/** Autosave lifecycle shown in the section header. */
type SaveState = "idle" | "saving" | "saved" | "error"

/** Debounce before writing a changed body. */
const AUTOSAVE_DELAY_MS = 800

/** Human-readable message for an unknown failure. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Validated payload ready to render in place. */
type ReadyPayload = Extract<EditorLoad, { readonly status: "ready" }>

/**
 * Validate one editor payload with schema-drift and editability checks.
 * @param payload - blocksJson/md/contentRev read from the source.
 * @returns ready load state, or `unsupported` when the tree cannot be written back.
 */
function readyPayloadOf(payload: LiveEditorPayload): ReadyPayload | undefined {
  const parsed = parseHostBlocksWithReport(payload.blocksJson)
  const host = parsed.blocks
  // Schema drift (dropped unknown block or stripped unknown field) means
  // the stored tree holds content this editor cannot write back: degrade
  // to read-only instead of silently replacing it on the next save.
  if (hasBlockDrift(parsed.diagnostics)) {
    console.warn("[ui-matter] stored blocks drifted from the current schema:", parsed.diagnostics)
    return undefined
  }
  if (!isEditableHostBlocks(host)) return undefined
  return {
    status: "ready",
    blocks: hostBlocksToOur(host),
    host,
    contentRev: payload.contentRev,
  }
}

/**
 * Render the inline body section.
 * @param props - source, issue id, Markdown fallback, dictionary and save callback.
 * @returns the body section.
 */
export function IssueBodyEditor(props: IssueBodyEditorProps): ReactNode {
  const { source, issueId, documentId, md, t, onSaved, onDocumentSaved, links = [], onDetailUpdated, heading = true, annotationContext, draft } = props
  const targetId = documentId ?? issueId ?? ""
  const documentMode = documentId !== undefined
  const draftMode = draft !== undefined
  const draftBlocksJson = draft?.blocksJson
  const draftChangeRef = useRef(draft?.onChange)
  draftChangeRef.current = draft?.onChange
  const canEdit = draftMode
    ? true
    : documentMode
      ? source.getDocumentForEditor !== undefined && source.updateDocumentContent !== undefined
      : source.getForEditor !== undefined && source.updateContent !== undefined
  const [load, setLoad] = useState<EditorLoad>({ status: "loading" })
  const [reloadKey, setReloadKey] = useState(0)
  const [saveState, setSaveState] = useState<SaveState>("idle")
  const [error, setError] = useState<SaveError | null>(null)
  const [remoteUpdate, setRemoteUpdate] = useState(false)
  const [blocked, setBlocked] = useState(false)
  const [linksOpen, setLinksOpen] = useState(false)
  const closeLinks = useCallback((): void => { setLinksOpen(false) }, [])
  const slashCommands = useMemo<readonly MatterSlashCommand[]>(() => documentMode
    ? []
    : [
      {
        key: "link_documents",
        title: t("linkDocumentAdd"),
        aliases: ["document", "doc", "link", "文档", "关联"],
        icon: <FileText size={16} strokeWidth={1.5} aria-hidden="true" />,
        onItemClick: () => { setLinksOpen(true) },
      },
    ], [documentMode, t])
  const theme = useDocumentTheme()

  useEffect(() => installEditorStyles(), [])

  const stateRef = useRef({
    host: [] as readonly Block[],
    contentRev: 0,
    dirty: false,
    saving: false,
    blocked: false,
    changeSeq: 0,
    timer: null as ReturnType<typeof setTimeout> | null,
  })
  const editorRef = useRef<BnEditor | null>(null)
  const sessionRef = useRef(0)
  const disposedRef = useRef(false)
  const saveNowRef = useRef<() => Promise<void>>(async () => undefined)
  const loadedTargetRef = useRef<string | undefined>(undefined)

  useEffect(() => {
    const state = stateRef.current
    sessionRef.current += 1
    state.dirty = false
    state.saving = false
    state.blocked = false
    state.changeSeq += 1
    if (state.timer !== null) {
      clearTimeout(state.timer)
      state.timer = null
    }
    setSaveState("idle")
    setError(null)
    setRemoteUpdate(false)
    setBlocked(false)
    if (!canEdit) return
    let alive = true
    if (draftMode) {
      try {
        const host = parseHostBlocks(draftBlocksJson ?? "[]")
        setLoad({ status: "ready", blocks: hostBlocksToOur(host), host, contentRev: 0 })
      } catch (caught: unknown) {
        setLoad({ status: "error", message: `${t("editorLoadFailed")}: ${messageOf(caught)}` })
      }
      return () => { alive = false }
    }
    // Keep the current ready content on screen while reloading the same target
    // so a reload does not flash the Markdown projection; a target switch
    // starts from the loading projection.
    if (loadedTargetRef.current !== targetId) setLoad({ status: "loading" })
    const readDocument = source.getDocumentForEditor
    const readIssue = source.getForEditor
    if (documentMode ? readDocument === undefined : readIssue === undefined) return
    const request = documentMode
      ? readDocument!.call(source, targetId)
      : readIssue!.call(source, targetId)
    request.then((editor) => {
      if (!alive) return
      try {
        const next = readyPayloadOf(editor)
        if (next === undefined) {
          loadedTargetRef.current = targetId
          setLoad({ status: "unsupported" })
          return
        }
        loadedTargetRef.current = targetId
        setLoad(next)
      } catch (caught: unknown) {
        setLoad({ status: "error", message: `${t("editorLoadFailed")}: ${messageOf(caught)}` })
      }
    }).catch((caught: unknown) => {
      if (alive) setLoad({ status: "error", message: `${t("editorLoadFailed")}: ${messageOf(caught)}` })
    })
    return () => { alive = false }
  }, [source, targetId, documentMode, reloadKey, t, canEdit, draftMode, draftBlocksJson])

  const editorLocale = t("editorLocale")
  const editor = useMemo(() => {
    if (load.status !== "ready") return null
    const dictionary = editorLocale === "en" ? enDictionary : zh
    return bootBodyEditor(load.blocks, dictionary as unknown as Record<string, unknown>)
  }, [load, editorLocale])

  useEffect(() => { editorRef.current = editor }, [editor])

  useEffect(() => {
    // Adopting a newer revision from a live change replaces the baseline the
    // next save writes against; the initial load effect owns it otherwise.
    if (load.status !== "ready") return
    stateRef.current.host = load.host
    stateRef.current.contentRev = load.contentRev
  }, [load])

  const scheduleSave = useCallback((delay: number = AUTOSAVE_DELAY_MS): void => {
    const state = stateRef.current
    if (state.timer !== null) clearTimeout(state.timer)
    state.timer = setTimeout(() => {
      state.timer = null
      void saveNowRef.current()
    }, delay)
  }, [])

  const emitDraft = useCallback((): void => {
    const state = stateRef.current
    const liveEditor = editorRef.current
    if (liveEditor === null) return
    const host = ourBlocksToHost(readBodyEditor(liveEditor), state.host)
    state.host = host
    draftChangeRef.current?.(JSON.stringify(host))
  }, [])

  const saveNow = useCallback(async (): Promise<void> => {
    const state = stateRef.current
    if (state.timer !== null) {
      clearTimeout(state.timer)
      state.timer = null
    }
    const liveEditor = editorRef.current
    if (draftMode) {
      if (liveEditor !== null) emitDraft()
      return
    }
    const updateDocument = source.updateDocumentContent
    const updateIssue = source.updateContent
    const update = documentMode ? updateDocument : updateIssue
    if (liveEditor === null || update === undefined || state.saving || state.blocked || !state.dirty) return
    const session = sessionRef.current
    const seq = state.changeSeq
    state.saving = true
    state.dirty = false
    if (!disposedRef.current) {
      setSaveState("saving")
      setError(null)
      setRemoteUpdate(false)
    }
    try {
      const host = ourBlocksToHost(readBodyEditor(liveEditor), state.host)
      const updated = documentMode
        ? await (update as NonNullable<typeof updateDocument>).call(source, {
          documentId: targetId,
          baseContentRev: state.contentRev,
          blocksJson: JSON.stringify(host),
        })
        : await (update as NonNullable<typeof updateIssue>).call(source, {
          issueId: targetId,
          baseContentRev: state.contentRev,
          blocksJson: JSON.stringify(host),
        })
      if (session !== sessionRef.current) return
      state.host = host
      state.contentRev = updated.contentRev
      state.saving = false
      if (disposedRef.current) {
        // Keep flushing edits typed while the previous save was in flight, but
        // do not notify the unmounted owner or schedule UI timers.
        if (state.dirty || state.changeSeq !== seq) {
          state.dirty = true
          void saveNowRef.current()
        }
        return
      }
      if (documentMode) onDocumentSaved?.(updated as DocumentDto)
      else onSaved?.(updated as IssueDto)
      if (state.changeSeq !== seq) {
        state.dirty = true
        setSaveState("saving")
        scheduleSave(300)
      } else {
        setSaveState("saved")
      }
    } catch (caught: unknown) {
      if (session !== sessionRef.current) return
      state.saving = false
      state.dirty = true
      if (disposedRef.current) return
      const failure = saveErrorOf(caught, t)
      if (failure.kind === "conflict") {
        state.blocked = true
        setBlocked(true)
      }
      setSaveState("error")
      setError(failure)
    }
  }, [targetId, documentMode, onSaved, onDocumentSaved, scheduleSave, source, t])
  saveNowRef.current = saveNow

  const handleChange = useCallback((): void => {
    const state = stateRef.current
    state.dirty = true
    state.changeSeq += 1
    if (state.blocked) return
    setError(null)
    if (draftMode) {
      emitDraft()
      return
    }
    setSaveState("saving")
    scheduleSave()
  }, [draftMode, emitDraft, scheduleSave])

  // Reload from the error/notice path: clear the failure UI and re-read the
  // latest revision; the load effect also resets dirty/blocked/error.
  const reload = useCallback((): void => {
    setError(null)
    setRemoteUpdate(false)
    setReloadKey((value) => value + 1)
  }, [])

  const readEditorPayload = useCallback(async (): Promise<LiveEditorPayload> => {
    const readDocument = source.getDocumentForEditor
    const readIssue = source.getForEditor
    if (documentMode) {
      if (readDocument === undefined) throw new Error("document editor read unavailable")
      return readDocument.call(source, targetId)
    }
    if (readIssue === undefined) throw new Error("issue editor read unavailable")
    return readIssue.call(source, targetId)
  }, [source, targetId, documentMode])

  const adoptLatest = useCallback((payload: LiveEditorPayload): void => {
    if (draftMode || !canEdit) return
    try {
      const next = readyPayloadOf(payload)
      if (next === undefined) {
        loadedTargetRef.current = targetId
        setLoad({ status: "unsupported" })
        return
      }
      const state = stateRef.current
      state.host = next.host
      state.contentRev = next.contentRev
      loadedTargetRef.current = targetId
      setLoad(next)
    } catch (caught: unknown) {
      setError({ kind: "error", message: `${t("editorLoadFailed")}: ${messageOf(caught)}` })
    }
  }, [draftMode, canEdit, t, targetId])

  const liveReady = canEdit && !draftMode && load.status === "ready"
  useEditorLiveChange({
    subscribe: source.subscribeChanges,
    targetId,
    documentMode,
    ready: liveReady,
    read: readEditorPayload,
    state: () => {
      const state = stateRef.current
      return {
        dirty: state.dirty,
        saving: state.saving,
        blocked: state.blocked,
        contentRev: state.contentRev,
      }
    },
    onLatest: adoptLatest,
    onNotice: () => { setRemoteUpdate(true) },
  })

  useEffect(() => {
    disposedRef.current = false
    return () => {
      const state = stateRef.current
      // Invalidate in-flight save responses and suppress UI callbacks after
      // unmount; a dirty body is still flushed once to the host.
      disposedRef.current = true
      if (state.timer !== null) {
        clearTimeout(state.timer)
        state.timer = null
        // An in-flight save owns the flush; its response chains the edits
        // that arrived while it was pending.
        void saveNowRef.current()
      }
    }
  }, [])

  const editorLocked = blocked && !draftMode

  // BlockNote's Mantine view carries deeply inferred schema generics; keep the
  // rendering boundary loosely typed like the official shared view factory.
  const viewProps: any = {
    editor,
    editable: !editorLocked,
    theme,
    sideMenu: false,
    formattingToolbar: false,
    slashMenu: false,
    onChange: () => { handleChange() },
  }

  return (
    <section
      className={css.section}
      data-matter-detail-section="description"
      data-matter-body-editor="inline"
      onBlur={(event) => {
        const next = event.relatedTarget
        if (next instanceof Node && event.currentTarget.contains(next)) return
        void saveNowRef.current()
      }}
    >
      {heading || (!draftMode && canEdit && load.status === "ready" && (saveState === "saving" || saveState === "saved" || blocked))
        ? (
          <div className={heading ? css.head : css.headCompact}>
            {heading ? <h2 className={css.title}>{t("descriptionTitle")}</h2> : null}
            {!draftMode && canEdit && load.status === "ready" && saveState === "saving"
              ? <span className={css.status} role="status">{t("saving")}</span>
              : null}
            {!draftMode && canEdit && load.status === "ready" && saveState === "saved" && !blocked
              ? <span className={css.status} role="status">{t("saved")}</span>
              : null}
            {editorLocked
              ? <span className={css.pausedStatus} role="status" data-editor-paused="">{t("editorConflictPaused")}</span>
              : null}
          </div>
        )
        : null}
      {!canEdit
        ? (documentMode
          ? <IssueBodyProjection md={md} t={t} />
          : <IssueReferenceBody source={source} issueId={targetId} md={md} t={t} />)
        : null}
      {canEdit && load.status === "loading" ? <IssueBodyProjection md={md} t={t} /> : null}
      {canEdit && load.status === "error"
        ? (
          <>
            <IssueBodyProjection md={md} t={t} />
            <div className={css.errorBox} role="alert">
              <span>{load.message}</span>
              <button type="button" className={css.textBtn} onClick={reload}>
                {t("editorReload")}
              </button>
            </div>
          </>
        )
        : null}
      {canEdit && load.status === "unsupported"
        ? (
          <>
            {documentMode
              ? <IssueBodyProjection md={md} t={t} />
              : <IssueReferenceBody source={source} issueId={targetId} md={md} t={t} />}
            <p className={css.notice} role="status">{t("editorUnsupportedBlocks")}</p>
          </>
        )
        : null}
      {canEdit && load.status === "ready" && editor !== null
        ? (
          <>
            <div
              id={`matter-${documentMode ? "document" : "issue"}-body-editor`}
              data-matter-body-editor={documentMode ? "document" : "issue"}
              data-editor-locked={editorLocked ? "true" : undefined}
              className={css.editorShell}
              aria-busy={saveState === "saving"}
              aria-disabled={editorLocked ? true : undefined}
            >
              {createElement(
                AnnotationProvider,
                {
                  editor,
                  storageKey: `matter.ui-matter.annotations.${documentMode ? "document" : "issue"}.${targetId}`,
                  contextLabel: annotationContext ?? targetId,
                },
                createElement(
                  BlockNoteView,
                  viewProps,
                  createElement(FormattingToolbarController, {
                    formattingToolbar: CompactFormattingToolbar,
                  }),
                  createElement(SideMenuController, { sideMenu: BlockSideMenu as never }),
                  createElement(MatterSlashMenuController, { commands: slashCommands }),
                ),
              )}
            </div>
            {!documentMode && linksOpen
              ? (
                <IssueLinksDialog
                  links={links}
                  t={t}
                  source={source}
                  issueId={targetId}
                  {...(onDetailUpdated === undefined ? {} : { onDetailUpdated })}
                  onClose={closeLinks}
                />
              )
              : null}
            {remoteUpdate && error === null && !blocked
              ? <EditorRemoteUpdateNotice t={t} onReload={reload} />
              : null}
            {error === null
              ? null
              : (
                <EditorErrorAlert
                  error={error}
                  t={t}
                  onRetry={() => { setError(null); void saveNowRef.current() }}
                  onReload={reload}
                />
              )}
          </>
        )
        : null}
    </section>
  )
}
