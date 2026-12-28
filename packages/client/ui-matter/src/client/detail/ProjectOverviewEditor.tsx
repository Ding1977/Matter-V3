/**
 * Project overview editor: the project's hosted document body rendered inline
 * like the work-item description. Edits autosave through the document content
 * revision channel; the block tree is the editing truth and Markdown the
 * projection.
 *
 * Conflict handling matches IssueBodyEditor: a save that fails with a stale
 * `contentRev` pauses autosave (`blocked`), locks the editor read-only, and
 * offers reload only (never retry). Reload discards the unsaved local draft and
 * loads the latest revision. Live `subscribeChanges` events are compared by
 * `contentRev`: a newer revision while clean reloads silently, while dirty
 * shows a reload notice; the editor's own save echo is ignored.
 *
 * @module @matter/ui-matter/client/detail/ProjectOverviewEditor
 */

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react"
import { parseStoredBlocksWithReport, type Block } from "@matter/blocks"
import type { MatterIssueSource } from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import { isEditableHostBlocks } from "../editor/host-bridge.ts"
import { ReadonlyHostBlocks } from "../editor/ReadonlyHostBlocks.tsx"
import { BlockBodyEditor } from "../editor/BlockBodyEditor.tsx"
import { saveErrorOf, type SaveError } from "../editor/save-error.ts"
import { EditorErrorAlert, EditorRemoteUpdateNotice } from "../editor/EditorNotices.tsx"
import { useEditorLiveChange, type LiveEditorPayload } from "../editor/editor-live.ts"
import css from "./project-overview.module.css"

/** Props of the project overview editor. */
export interface ProjectOverviewEditorProps {
  /** Source exposing document editor reads and writes. */
  readonly source: MatterIssueSource
  /** Hosted overview document id, when the project has one. */
  readonly documentId: string | undefined
  /** Dictionary lookup. */
  readonly t: Translate
  /** Whether edits are allowed (false for archived projects and read-only sources). */
  readonly editable: boolean
  /** Increment to re-read the document after an external refresh. */
  readonly refreshKey?: number
}

/** Load state of the hosted overview document. */
type LoadState =
  | { readonly status: "none" }
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly message: string }
  | { readonly status: "ready"; readonly contentRev: number; readonly blocks: readonly Block[]; readonly editable: boolean }

/** Autosave lifecycle shown as a quiet status line. */
type SaveState = "idle" | "saving" | "saved" | "error"

/** Debounce before writing a changed overview body. */
const AUTOSAVE_DELAY_MS = 800

/**
 * Parse a serialized block tree with compatibility for schema drift.
 * @param json - serialized blocks from the editor payload.
 * @returns parsed blocks and whether the stored tree carried schema drift.
 */
function parseBlocks(json: string): { readonly blocks: readonly Block[]; readonly drifted: boolean } {
  try {
    const result = parseStoredBlocksWithReport(JSON.parse(json))
    if (result.diagnostics.length > 0) {
      console.warn("[ui-matter] stored blocks drifted from the current schema:", result.diagnostics)
    }
    return { blocks: result.blocks, drifted: result.diagnostics.length > 0 }
  } catch {
    return { blocks: [], drifted: false }
  }
}

/** Human-readable failure message. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Build the ready load state from one editor payload; `editable` is false on drift or unsupported blocks. */
function readyStateOf(payload: LiveEditorPayload): Extract<LoadState, { readonly status: "ready" }> {
  const { blocks, drifted } = parseBlocks(payload.blocksJson)
  return {
    status: "ready",
    contentRev: payload.contentRev,
    blocks,
    editable: !drifted && isEditableHostBlocks(blocks),
  }
}

/**
 * Render the autosaving project overview body.
 * @param props - source, overview document id, dictionary, editability and refresh key.
 * @returns the overview editor block.
 */
export function ProjectOverviewEditor(props: ProjectOverviewEditorProps): ReactNode {
  const { source, documentId, t, editable, refreshKey = 0 } = props
  const [load, setLoad] = useState<LoadState>({ status: "none" })
  const [reloadKey, setReloadKey] = useState(0)
  const [saveState, setSaveState] = useState<SaveState>("idle")
  const [error, setError] = useState<SaveError | null>(null)
  const [remoteUpdate, setRemoteUpdate] = useState(false)
  const [blocked, setBlocked] = useState(false)
  const canSave = editable && documentId !== undefined && source.updateDocumentContent !== undefined
  const stateRef = useRef({
    blocks: [] as readonly Block[],
    contentRev: 0,
    dirty: false,
    saving: false,
    blocked: false,
    changeSeq: 0,
    timer: null as ReturnType<typeof setTimeout> | null,
  })
  const loadedTargetRef = useRef<string | undefined>(undefined)
  const saveNowRef = useRef<() => Promise<void>>(async () => undefined)

  useEffect(() => {
    let alive = true
    const state = stateRef.current
    if (state.timer !== null) {
      clearTimeout(state.timer)
      state.timer = null
    }
    state.dirty = false
    state.saving = false
    state.blocked = false
    state.changeSeq += 1
    setSaveState("idle")
    setError(null)
    setRemoteUpdate(false)
    setBlocked(false)
    if (documentId === undefined) {
      loadedTargetRef.current = undefined
      setLoad({ status: "none" })
      return
    }
    const read = source.getDocumentForEditor
    if (read === undefined) {
      setLoad({ status: "error", message: t("projectOverviewUnavailable") })
      return
    }
    // Keep the current document on screen while reloading the same overview so
    // a reload does not flash the loading line; a document switch starts from
    // the loading line.
    if (loadedTargetRef.current !== documentId) setLoad({ status: "loading" })
    read.call(source, documentId).then((editor) => {
      if (!alive) return
      const next = readyStateOf(editor)
      loadedTargetRef.current = documentId
      state.blocks = next.blocks
      state.contentRev = next.contentRev
      setLoad(next)
    }).catch((caught: unknown) => {
      if (alive) setLoad({ status: "error", message: messageOf(caught) })
    })
    return () => { alive = false }
  }, [documentId, source, refreshKey, reloadKey, t])

  const scheduleSave = useCallback((delay: number = AUTOSAVE_DELAY_MS): void => {
    const state = stateRef.current
    if (state.timer !== null) clearTimeout(state.timer)
    state.timer = setTimeout(() => {
      state.timer = null
      void saveNowRef.current()
    }, delay)
  }, [])

  const saveNow = useCallback(async (): Promise<void> => {
    const state = stateRef.current
    if (state.timer !== null) {
      clearTimeout(state.timer)
      state.timer = null
    }
    const update = source.updateDocumentContent
    if (!canSave || update === undefined || documentId === undefined || state.saving || state.blocked || !state.dirty) return
    const seq = state.changeSeq
    const blocks = state.blocks
    state.saving = true
    state.dirty = false
    setSaveState("saving")
    setError(null)
    setRemoteUpdate(false)
    try {
      const updated = await update({ documentId, baseContentRev: state.contentRev, blocksJson: JSON.stringify(blocks) })
      state.contentRev = updated.contentRev
      state.saving = false
      if (state.changeSeq !== seq) {
        state.dirty = true
        setSaveState("saving")
        scheduleSave(300)
      } else {
        setSaveState("saved")
      }
    } catch (caught: unknown) {
      state.saving = false
      state.dirty = true
      const failure = saveErrorOf(caught, t)
      if (failure.kind === "conflict") {
        state.blocked = true
        setBlocked(true)
      }
      setSaveState("error")
      setError(failure)
    }
  }, [canSave, documentId, scheduleSave, source, t])
  saveNowRef.current = saveNow

  useEffect(() => {
    return () => {
      const state = stateRef.current
      if (state.timer !== null) {
        clearTimeout(state.timer)
        state.timer = null
      }
      const update = source.updateDocumentContent
      if (state.dirty && !state.saving && !state.blocked && documentId !== undefined && update !== undefined) {
        const blocks = state.blocks
        const contentRev = state.contentRev
        state.dirty = false
        state.saving = true
        void update({ documentId, baseContentRev: contentRev, blocksJson: JSON.stringify(blocks) }).catch(() => undefined)
      }
    }
  }, [documentId, source])

  const handleChange = useCallback((next: readonly Block[]): void => {
    const state = stateRef.current
    state.blocks = next
    state.dirty = true
    state.changeSeq += 1
    if (state.blocked) return
    if (load.status !== "ready") return
    setLoad(current => current.status === "ready" ? { ...current, blocks: next } : current)
    setSaveState("saving")
    setError(null)
    scheduleSave()
  }, [load.status, scheduleSave])

  const reload = useCallback((): void => {
    setError(null)
    setRemoteUpdate(false)
    setReloadKey(value => value + 1)
  }, [])

  const readEditorPayload = useCallback(async (): Promise<LiveEditorPayload> => {
    const read = source.getDocumentForEditor
    if (read === undefined || documentId === undefined) throw new Error("overview editor read unavailable")
    return read.call(source, documentId)
  }, [source, documentId])

  const adoptLatest = useCallback((payload: LiveEditorPayload): void => {
    if (documentId === undefined) return
    const state = stateRef.current
    const next = readyStateOf(payload)
    loadedTargetRef.current = documentId
    state.blocks = next.blocks
    state.contentRev = next.contentRev
    setLoad(next)
  }, [documentId])

  useEditorLiveChange({
    subscribe: source.subscribeChanges,
    targetId: documentId ?? "",
    documentMode: true,
    ready: canSave && load.status === "ready" && load.editable,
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

  if (load.status === "none") return <p className={css.muted}>{t("projectOverviewUnavailable")}</p>
  if (load.status === "loading") return <p className={css.muted}>{t("loading")}</p>
  if (load.status === "error") {
    return (
      <div className={css.noticeError} role="alert">
        <span>{t("projectOverviewUnavailable")}：{load.message}</span>
        <button type="button" className={css.textBtn} onClick={reload}>
          {t("retry")}
        </button>
      </div>
    )
  }
  if (!load.editable) {
    return (
      <div className={css.root} data-project-overview-editor="" data-overview-readonly="true">
        <ReadonlyHostBlocks blocks={load.blocks} ariaLabel={t("projectOverview")} locale={t("editorLocale") === "en" ? "en" : "zh"} />
        <p className={css.unsupportedNotice} role="status">{t("editorUnsupportedBlocks")}</p>
      </div>
    )
  }

  const editorLocked = blocked
  return (
    <div className={css.root} data-project-overview-editor="">
      {saveState === "saving" || (saveState === "saved" && !blocked) || editorLocked
        ? (
          <div className={css.statusRow}>
            {editorLocked
              ? <span className={css.pausedStatus} role="status" data-editor-paused="">{t("editorConflictPaused")}</span>
              : <span className={css.status} role="status">{saveState === "saving" ? t("saving") : t("saved")}</span>}
          </div>
        )
        : null}
      <BlockBodyEditor
        blocks={load.blocks}
        onChange={handleChange}
        locale={t("editorLocale") === "en" ? "en" : "zh"}
        editable={editable && canSave && !editorLocked}
        ariaLabel={t("projectOverview")}
        onBlur={() => { void saveNowRef.current() }}
      />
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
    </div>
  )
}
