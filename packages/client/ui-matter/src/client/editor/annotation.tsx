/**
 * Client-side text annotations for the Matter body editor.
 *
 * Selecting text exposes a comment action in the formatting toolbar; the
 * composer and thread cards follow Linear's anchored-card layout with DSH
 * tokens. Highlights use the CSS Custom Highlight API when available. Records
 * persist locally per editor key until a host annotation API exists.
 *
 * @module @matter/ui-matter/client/editor/annotation
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from "react"
import { createPortal } from "react-dom"
import {
  useBlockNoteEditor,
  useComponentsContext,
  useEditorState,
} from "@blocknote/react"
import { ArrowUp, ArrowUpRight, Check, MessageSquare, RotateCw, Trash2, User, X } from "lucide-react"
import type { BnEditor } from "./mapping/schema.ts"
import {
  getAnnotationSessionBridge,
  type AnnotationSessionResult,
} from "./annotation-session.ts"
import css from "./annotation.module.css"

/** Viewport rectangle of an annotated range. */
export interface AnnotationRect {
  readonly left: number
  readonly top: number
  readonly right: number
  readonly bottom: number
  readonly width: number
  readonly height: number
}

/** Selection anchor captured when the composer opens. */
export interface AnnotationAnchor {
  readonly from: number
  readonly to: number
  readonly quote: string
  readonly rect: AnnotationRect
}

/** One stored annotation. */
export interface AnnotationRecord extends AnnotationAnchor {
  readonly id: string
  readonly comment: string
  readonly createdAt: number
  readonly resolved: boolean
  /** Session that received the annotation prompt, when delivered. */
  readonly sentSessionId?: string
  /** Delivery instant, when delivered. */
  readonly sentAt?: number
}

/** Dictionary fields the annotation UI reads. */
interface AnnotationDictionary {
  readonly formatting_toolbar: {
    readonly comment: { readonly tooltip: string }
  }
  readonly annotation: {
    readonly placeholder: string
    readonly send: string
    readonly resolve: string
    readonly delete: string
    readonly close: string
    readonly promptLabel: string
    readonly sessionSending: string
    readonly sessionSent: string
    readonly sessionFailed: string
    readonly sessionUnavailable: string
    readonly openSession: string
    readonly retrySend: string
  }
}

/** In-flight or failed delivery to the Conversation window. */
type AnnotationDelivery =
  | { readonly status: "sending" }
  | {
    readonly status: "failed"
    readonly reason: Extract<AnnotationSessionResult, { readonly ok: false }>["reason"]
    readonly message?: string
  }

/** Operations exposed to toolbar and cards. */
interface AnnotationContextValue {
  readonly openComposer: (anchor: AnnotationAnchor) => void
  readonly cancelComposer: () => void
  readonly submitComposer: (comment: string) => void
  readonly closeThread: () => void
  readonly resolveAnnotation: (id: string) => void
  readonly deleteAnnotation: (id: string) => void
}

const AnnotationContext = createContext<AnnotationContextValue | null>(null)

/**
 * Access the annotation controls from a descendant test or tool component.
 * @returns the current controls, or null outside a provider.
 */
export function useAnnotationControls(): AnnotationContextValue | null {
  return useContext(AnnotationContext)
}

/** CSS Highlights API surface (Chromium). */
interface HighlightRegistryLike {
  set: (name: string, highlight: unknown) => void
  delete: (name: string) => void
}

interface HighlightWindow extends Window {
  readonly CSS?: { readonly highlights?: HighlightRegistryLike }
  readonly Highlight?: new (...ranges: Range[]) => unknown
}

const ACTIVE_HIGHLIGHT = "matter-annotation"
const RESOLVED_HIGHLIGHT = "matter-annotation-resolved"

/**
 * Read the localized annotation labels from the editor dictionary.
 * @param editor - BlockNote editor.
 * @returns labels.
 */
function labelsOf(editor: unknown): AnnotationDictionary {
  return (editor as { readonly dictionary: AnnotationDictionary }).dictionary
}

/**
 * Compute the live viewport rectangle of an editor range, falling back to the
 * captured rectangle when geometry is unavailable (for example in jsdom).
 * @param editor - BlockNote editor.
 * @param anchor - stored range anchor.
 * @returns viewport rectangle.
 */
function liveRect(editor: BnEditor, anchor: AnnotationAnchor): AnnotationRect {
  try {
    const view = editor.prosemirrorView
    const start = view.coordsAtPos(anchor.from)
    const end = view.coordsAtPos(anchor.to)
    const left = Math.min(start.left, end.left)
    const right = Math.max(start.right, end.right)
    const top = Math.min(start.top, end.top)
    const bottom = Math.max(start.bottom, end.bottom)
    return { left, right, top, bottom, width: Math.max(0, right - left), height: Math.max(0, bottom - top) }
  } catch {
    return anchor.rect
  }
}

/**
 * Position an anchored card below the selection, flipping above when needed.
 * @param rect - selection rectangle in viewport coordinates.
 * @param width - card width.
 * @param estimatedHeight - conservative height for flip decisions.
 * @returns fixed top/left coordinates.
 */
function cardPosition(rect: AnnotationRect, width: number, estimatedHeight: number): { readonly left: number; readonly top: number } {
  const margin = 12
  const viewportWidth = typeof window === "undefined" ? 1024 : window.innerWidth
  const viewportHeight = typeof window === "undefined" ? 768 : window.innerHeight
  const left = Math.min(Math.max(rect.left, margin), Math.max(margin, viewportWidth - width - margin))
  const below = rect.bottom + 10
  const top = below + estimatedHeight > viewportHeight - margin
    ? Math.max(margin, rect.top - estimatedHeight - 10)
    : below
  return { left, top }
}

/**
 * Text between two positions with the editor's block separator, matching
 * BlockNote's `getSelectedText()` so multi-block quotes still match.
 * @param doc - ProseMirror document.
 * @param anchor - range endpoints.
 * @returns text between the endpoints.
 */
export function anchorText(
  doc: { textBetween(from: number, to: number, blockSeparator?: string): string },
  anchor: Pick<AnnotationAnchor, "from" | "to">,
): string {
  return doc.textBetween(anchor.from, anchor.to, "\n")
}

/** Build a DOM Range for one anchor when the document still matches its quote. */
function rangeForAnchor(view: BnEditor["prosemirrorView"], anchor: AnnotationAnchor): Range | null {
  try {
    if (anchorText(view.state.doc, anchor) !== anchor.quote) return null
    const start = view.domAtPos(anchor.from)
    const end = view.domAtPos(anchor.to)
    const range = document.createRange()
    range.setStart(start.node, start.offset)
    range.setEnd(end.node, end.offset)
    return range
  } catch {
    return null
  }
}

/**
 * Update custom highlights for all annotations plus an optional pending anchor.
 * @param editor - BlockNote editor.
 * @param annotations - stored annotations.
 * @param pending - open composer anchor.
 */
function syncHighlights(editor: BnEditor, annotations: readonly AnnotationRecord[], pending: AnnotationAnchor | null): void {
  const win = window as HighlightWindow
  const registry = win.CSS?.highlights
  const HighlightCtor = win.Highlight
  if (registry === undefined || HighlightCtor === undefined) return
  let view: BnEditor["prosemirrorView"]
  try {
    view = editor.prosemirrorView
  } catch {
    return
  }
  const active: Range[] = []
  const resolved: Range[] = []
  if (pending !== null) {
    const range = rangeForAnchor(view, pending)
    if (range !== null) active.push(range)
  }
  for (const annotation of annotations) {
    const range = rangeForAnchor(view, annotation)
    if (range === null) continue
    if (annotation.resolved) resolved.push(range)
    else active.push(range)
  }
  registry.set(ACTIVE_HIGHLIGHT, new HighlightCtor(...active))
  registry.set(RESOLVED_HIGHLIGHT, new HighlightCtor(...resolved))
}

/** Clear editor-created highlights. */
function clearHighlights(): void {
  const win = window as HighlightWindow
  win.CSS?.highlights?.delete(ACTIVE_HIGHLIGHT)
  win.CSS?.highlights?.delete(RESOLVED_HIGHLIGHT)
}

/** Load annotations from optional local storage. */
function loadAnnotations(storageKey: string | undefined): AnnotationRecord[] {
  if (storageKey === undefined) return []
  try {
    const raw = window.localStorage.getItem(storageKey)
    if (raw === null) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.flatMap((entry): AnnotationRecord[] => {
      if (typeof entry !== "object" || entry === null) return []
      const record = entry as Partial<AnnotationRecord>
      if (typeof record.id !== "string" || typeof record.comment !== "string") return []
      if (typeof record.from !== "number" || typeof record.to !== "number" || typeof record.quote !== "string") return []
      if (typeof record.createdAt !== "number") return []
      const rect = record.rect
      if (typeof rect !== "object" || rect === null) return []
      return [{
        id: record.id,
        from: record.from,
        to: record.to,
        quote: record.quote,
        comment: record.comment,
        createdAt: record.createdAt,
        resolved: record.resolved === true,
        ...(typeof record.sentSessionId === "string"
          ? {
            sentSessionId: record.sentSessionId,
            ...(typeof record.sentAt === "number" ? { sentAt: record.sentAt } : {}),
          }
          : {}),
        rect: { left: rect.left ?? 0, top: rect.top ?? 0, right: rect.right ?? 0, bottom: rect.bottom ?? 0, width: rect.width ?? 0, height: rect.height ?? 0 },
      }]
    })
  } catch {
    return []
  }
}

/** Persist annotations to optional local storage. */
function saveAnnotations(storageKey: string | undefined, annotations: readonly AnnotationRecord[]): void {
  if (storageKey === undefined) return
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(annotations))
  } catch {
    // Storage can be unavailable in restricted embeddings.
  }
}

/** Generate one annotation id. */
function annotationId(): string {
  return `ann-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

/** Props of the annotation provider. */
export interface AnnotationProviderProps {
  /** Live editor instance. */
  readonly editor: BnEditor
  /** Optional localStorage key for local persistence. */
  readonly storageKey?: string
  /** Optional host context included in prompts sent to the Conversation window. */
  readonly contextLabel?: string
  readonly children?: ReactNode
}

/**
 * Provide annotation state and render the anchored composer/thread cards.
 * @param props - editor, optional storage key, host context and subtree.
 * @returns the subtree plus portaled cards.
 */
export function AnnotationProvider({
  editor,
  storageKey,
  contextLabel,
  children,
}: AnnotationProviderProps): ReactElement {
  const labels = labelsOf(editor)
  const [annotations, setAnnotations] = useState<readonly AnnotationRecord[]>(() => loadAnnotations(storageKey))
  const [deliveries, setDeliveries] = useState<Readonly<Record<string, AnnotationDelivery>>>({})
  const [pending, setPending] = useState<AnnotationAnchor | null>(null)
  const [activeId, setActiveId] = useState<string | null>(null)
  const [, setTick] = useState(0)

  useEffect(() => { saveAnnotations(storageKey, annotations) }, [annotations, storageKey])

  useEffect(() => {
    const update = (): void => { syncHighlights(editor, annotations, pending) }
    update()
    const timer = window.setTimeout(update, 0)
    const bump = (): void => { setTick((value) => value + 1) }
    window.addEventListener("resize", bump)
    window.addEventListener("scroll", bump, true)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener("resize", bump)
      window.removeEventListener("scroll", bump, true)
    }
  }, [editor, annotations, pending])

  useEffect(() => () => { clearHighlights() }, [])

  useEffect(() => {
    if (typeof editor.onChange !== "function") return
    let timer: number | undefined
    const unsubscribe = editor.onChange(() => {
      if (timer !== undefined) window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        timer = undefined
        syncHighlights(editor, annotations, pending)
      }, 0)
    })
    return () => {
      if (timer !== undefined) window.clearTimeout(timer)
      if (typeof unsubscribe === "function") unsubscribe()
    }
  }, [editor, annotations, pending])

  useEffect(() => {
    if (typeof editor.onSelectionChange !== "function") return
    const unsubscribe = editor.onSelectionChange((current) => {
      if (pending !== null) return
      const selection = current.prosemirrorState.selection
      if (!selection.empty) return
      const hit = annotations.find((entry) =>
        !entry.resolved && selection.from >= entry.from && selection.from <= entry.to)
      if (hit !== undefined) setActiveId(hit.id)
    })
    return unsubscribe
  }, [editor, annotations, pending])

  const deliver = useCallback((record: AnnotationRecord): void => {
    const bridge = getAnnotationSessionBridge()
    if (bridge === null) {
      setDeliveries((current) => ({
        ...current,
        [record.id]: { status: "failed", reason: "unavailable" },
      }))
      return
    }
    setDeliveries((current) => ({ ...current, [record.id]: { status: "sending" } }))
    const input = {
      label: labels.annotation.promptLabel,
      ...(contextLabel === undefined ? {} : { context: contextLabel }),
      quote: record.quote,
      comment: record.comment,
    }
    void bridge.enqueue(input).then((result) => {
      if (result.ok) {
        setAnnotations((current) => current.map((entry) => (entry.id === record.id
          ? { ...entry, sentSessionId: result.sessionId, sentAt: Date.now() }
          : entry)))
        setDeliveries((current) => {
          const next = { ...current }
          delete next[record.id]
          return next
        })
        return
      }
      setDeliveries((current) => ({
        ...current,
        [record.id]: {
          status: "failed",
          reason: result.reason,
          ...(result.message === undefined ? {} : { message: result.message }),
        },
      }))
    }, (error: unknown) => {
      setDeliveries((current) => ({
        ...current,
        [record.id]: {
          status: "failed",
          reason: "failed",
          message: error instanceof Error ? error.message : String(error),
        },
      }))
    })
  }, [contextLabel, labels])

  const openComposer = useCallback((anchor: AnnotationAnchor): void => {
    setPending(anchor)
    setActiveId(null)
  }, [])
  const cancelComposer = useCallback((): void => { setPending(null) }, [])
  const submitComposer = useCallback((comment: string): void => {
    if (pending === null) return
    const trimmed = comment.trim()
    if (trimmed === "") return
    const record: AnnotationRecord = {
      ...pending,
      id: annotationId(),
      comment: trimmed,
      createdAt: Date.now(),
      resolved: false,
    }
    setAnnotations((current) => [...current, record])
    setPending(null)
    setActiveId(record.id)
    deliver(record)
  }, [pending, deliver])
  const closeThread = useCallback((): void => { setActiveId(null) }, [])
  const resolveAnnotation = useCallback((id: string): void => {
    setAnnotations((current) => current.map((entry) => (entry.id === id ? { ...entry, resolved: true } : entry)))
    setActiveId((current) => (current === id ? null : current))
  }, [])
  const deleteAnnotation = useCallback((id: string): void => {
    setAnnotations((current) => current.filter((entry) => entry.id !== id))
    setDeliveries((current) => {
      if (!(id in current)) return current
      const next = { ...current }
      delete next[id]
      return next
    })
    setActiveId((current) => (current === id ? null : current))
  }, [])
  const retryDelivery = useCallback((id: string): void => {
    const record = annotations.find((entry) => entry.id === id)
    if (record !== undefined) deliver(record)
  }, [annotations, deliver])
  const openSession = useCallback((sessionId: string): void => {
    getAnnotationSessionBridge()?.open(sessionId)
  }, [])

  const controls = useMemo<AnnotationContextValue>(() => ({
    openComposer,
    cancelComposer,
    submitComposer,
    closeThread,
    resolveAnnotation,
    deleteAnnotation,
  }), [openComposer, cancelComposer, submitComposer, closeThread, resolveAnnotation, deleteAnnotation])

  const active = activeId === null ? undefined : annotations.find((entry) => entry.id === activeId)

  return (
    <AnnotationContext.Provider value={controls}>
      {children}
      {pending !== null
        ? (
          <AnnotationComposer
            editor={editor}
            anchor={pending}
            labels={labels.annotation}
            onCancel={cancelComposer}
            onSubmit={submitComposer}
          />
        )
        : active === undefined
          ? null
          : (
            <AnnotationThread
              editor={editor}
              annotation={active}
              labels={labels.annotation}
              delivery={deliveries[active.id]}
              sentSessionId={active.sentSessionId}
              onClose={closeThread}
              onResolve={resolveAnnotation}
              onDelete={deleteAnnotation}
              onRetry={retryDelivery}
              onOpenSession={openSession}
            />
          )}
    </AnnotationContext.Provider>
  )
}

/** Composer card anchored below the selected text. */
function AnnotationComposer(props: {
  readonly editor: BnEditor
  readonly anchor: AnnotationAnchor
  readonly labels: AnnotationDictionary["annotation"]
  readonly onCancel: () => void
  readonly onSubmit: (comment: string) => void
}): ReactElement {
  const { editor, anchor, labels, onCancel, onSubmit } = props
  const [comment, setComment] = useState("")
  const inputRef = useRef<HTMLTextAreaElement>(null)
  useEffect(() => { inputRef.current?.focus({ preventScroll: true }) }, [])
  const rect = liveRect(editor, anchor)
  const position = cardPosition(rect, 360, 86)
  const submit = (): void => { onSubmit(comment) }
  return createPortal(
    <div
      className={css.card}
      data-annotation-composer=""
      role="dialog"
      aria-label={labels.placeholder}
      style={{ left: position.left, top: position.top }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault()
          event.stopPropagation()
          onCancel()
        }
      }}
    >
      <div className={css.composerRow}>
        <span className={css.avatar} aria-hidden="true"><User size={14} strokeWidth={1.8} /></span>
        <textarea
          ref={inputRef}
          className={css.composerInput}
          rows={1}
          value={comment}
          placeholder={labels.placeholder}
          aria-label={labels.placeholder}
          onChange={(event) => { setComment(event.currentTarget.value) }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault()
              submit()
            }
          }}
        />
        <button
          type="button"
          className={css.sendButton}
          aria-label={labels.send}
          title={labels.send}
          disabled={comment.trim() === ""}
          onClick={submit}
        >
          <ArrowUp size={16} strokeWidth={1.8} aria-hidden="true" />
        </button>
      </div>
    </div>,
    document.body,
  )
}

/** Thread card showing a saved annotation. */
function AnnotationThread(props: {
  readonly editor: BnEditor
  readonly annotation: AnnotationRecord
  readonly labels: AnnotationDictionary["annotation"]
  readonly delivery: AnnotationDelivery | undefined
  readonly sentSessionId: string | undefined
  readonly onClose: () => void
  readonly onResolve: (id: string) => void
  readonly onDelete: (id: string) => void
  readonly onRetry: (id: string) => void
  readonly onOpenSession: (sessionId: string) => void
}): ReactElement {
  const {
    editor,
    annotation,
    labels,
    delivery,
    sentSessionId,
    onClose,
    onResolve,
    onDelete,
    onRetry,
    onOpenSession,
  } = props
  const rect = liveRect(editor, annotation)
  const position = cardPosition(rect, 360, 140)
  const deliveryState = delivery?.status ?? (sentSessionId === undefined ? undefined : "sent")
  return createPortal(
    <article
      className={css.card}
      data-annotation-thread={annotation.id}
      aria-label={annotation.comment}
      style={{ left: position.left, top: position.top }}
    >
      <div className={css.threadRow}>
        <span className={css.avatar} aria-hidden="true"><User size={14} strokeWidth={1.8} /></span>
        <div className={css.threadMain}>
          <p className={css.commentText}>{annotation.comment}</p>
          <p className={css.quoteText} title={annotation.quote}>{annotation.quote}</p>
        </div>
        <button
          type="button"
          className={css.iconButton}
          aria-label={labels.close}
          title={labels.close}
          onClick={onClose}
        >
          <X size={14} strokeWidth={1.8} aria-hidden="true" />
        </button>
      </div>
      <div className={css.threadFooter}>
        <span className={css.deliveryRow}>
          {deliveryState === "sending"
            ? (
              <span className={css.deliveryStatus} data-annotation-delivery="sending" role="status">
                {labels.sessionSending}
              </span>
            )
            : null}
          {deliveryState === "sent" && sentSessionId !== undefined
            ? (
              <button
                type="button"
                className={css.deliveryButton}
                data-annotation-delivery="sent"
                title={labels.openSession}
                onClick={() => { onOpenSession(sentSessionId) }}
              >
                <ArrowUpRight size={12} strokeWidth={1.8} aria-hidden="true" />
                {labels.sessionSent}
              </button>
            )
            : null}
          {delivery?.status === "failed"
            ? (
              <span
                className={css.deliveryError}
                data-annotation-delivery="failed"
                title={delivery.message}
                role="status"
              >
                {delivery.reason === "unavailable" ? labels.sessionUnavailable : labels.sessionFailed}
                <button
                  type="button"
                  className={css.deliveryLink}
                  onClick={() => { onRetry(annotation.id) }}
                >
                  <RotateCw size={11} strokeWidth={1.8} aria-hidden="true" />
                  {labels.retrySend}
                </button>
              </span>
            )
            : null}
        </span>
        <div className={css.threadActions}>
          <button
            type="button"
            className={css.ghostButton}
            onClick={() => { onResolve(annotation.id) }}
          >
            <Check size={14} strokeWidth={1.8} aria-hidden="true" />
            {labels.resolve}
          </button>
          <button
            type="button"
            className={css.iconButton}
            aria-label={labels.delete}
            title={labels.delete}
            onClick={() => { onDelete(annotation.id) }}
          >
            <Trash2 size={14} strokeWidth={1.8} aria-hidden="true" />
          </button>
        </div>
      </div>
    </article>,
    document.body,
  )
}

/**
 * Toolbar action that opens the annotation composer for the current selection.
 * @returns the toolbar button, or null when no text is selected.
 */
export function AnnotationButton(): ReactElement | null {
  const editor = useBlockNoteEditor()
  const Components = useComponentsContext()!
  const controls = useContext(AnnotationContext)
  const state = useEditorState({
    editor,
    selector: ({ editor }) => {
      if (!editor.isEditable) return undefined
      const selection = editor.prosemirrorState.selection
      if (selection.empty) return undefined
      const quote = editor.getSelectedText()
      if (quote.trim() === "") return undefined
      let rect: AnnotationRect
      try {
        const view = editor.prosemirrorView
        const start = view.coordsAtPos(selection.from)
        const end = view.coordsAtPos(selection.to)
        const left = Math.min(start.left, end.left)
        const right = Math.max(start.right, end.right)
        const top = Math.min(start.top, end.top)
        const bottom = Math.max(start.bottom, end.bottom)
        rect = { left, right, top, bottom, width: Math.max(0, right - left), height: Math.max(0, bottom - top) }
      } catch {
        rect = { left: 24, top: 24, right: 24, bottom: 24, width: 0, height: 0 }
      }
      return { from: selection.from, to: selection.to, quote, rect }
    },
  })
  if (controls === null || state === undefined) return null
  const label = labelsOf(editor).formatting_toolbar.comment.tooltip
  return (
    <Components.FormattingToolbar.Button
      className="bn-button"
      label={label}
      mainTooltip={label}
      icon={<MessageSquare size={16} strokeWidth={1.5} aria-hidden="true" />}
      onClick={() => { controls.openComposer(state) }}
    />
  )
}
