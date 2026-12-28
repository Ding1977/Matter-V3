/**
 * React hook backing live-change follows for the body editors: when the
 * source reports a change to the edited target, read the editor payload and
 * compare `contentRev` against the editor's current revision.
 *
 * The comparison keeps the editor's own save echo from triggering a reload
 * (same revision) and runs the dirty/clean decision at response time, so an
 * edit typed while the probe is in flight is never overwritten. A change that
 * arrives while the editor is not ready is remembered and checked once the
 * editor becomes ready, so it is not lost during a load or reload.
 *
 * @module @matter/ui-matter/client/editor/editor-live
 */

import { useEffect, useRef } from "react"
import type { MatterIssueChange } from "../contract/index.ts"
import { affectsEditorTarget, changeFollowUp, type ChangeFollowUpState } from "./editor-change.ts"

/** Editor payload subset compared on a live change. */
export interface LiveEditorPayload {
  /** Serialized block tree. */
  readonly blocksJson: string
  /** Server content revision. */
  readonly contentRev: number
  /** Canonical Markdown, when the source provides it. */
  readonly md?: string
}

/** Autosave state the hook reads at event and response time. */
export interface LiveEditorState extends ChangeFollowUpState {
  /** Unsaved local edits exist. */
  readonly dirty: boolean
  /** Content revision the editor holds. */
  readonly contentRev: number
}

/** Options for {@link useEditorLiveChange}. */
export interface EditorLiveChangeOptions {
  /** Live invalidation subscription; undefined when the source has none. */
  readonly subscribe: ((listener: (change: MatterIssueChange) => void) => () => void) | undefined
  /** Edited issue or document id. */
  readonly targetId: string
  /** True when editing a document namespace, false for an issue. */
  readonly documentMode: boolean
  /** True once the editor holds a ready, editable payload for the target. */
  readonly ready: boolean
  /** Read the latest editor payload for the target. */
  readonly read: () => Promise<LiveEditorPayload>
  /** Read the editor's live autosave state. */
  readonly state: () => LiveEditorState
  /** Adopt the server's latest payload (called only when clean and rev differs). */
  readonly onLatest: (payload: LiveEditorPayload) => void
  /** Warn that the server changed while local edits are unsaved. */
  readonly onNotice: () => void
}

/**
 * Subscribe to source change events and refresh or warn the editor.
 * @param options - subscription, target, readiness, read and state callbacks.
 */
export function useEditorLiveChange(options: EditorLiveChangeOptions): void {
  const optionsRef = useRef(options)
  optionsRef.current = options
  const { subscribe, targetId, documentMode, ready } = options
  const seqRef = useRef(0)
  const pendingRef = useRef(false)
  const runCheck = useRef((): void => undefined)
  runCheck.current = () => {
    const current = optionsRef.current
    if (!current.ready) return
    const before = current.state()
    if (changeFollowUp(before) === "ignore") return
    const request = ++seqRef.current
    void current.read().then((payload) => {
      if (request !== seqRef.current) return
      const latest = optionsRef.current
      if (!latest.ready) return
      const now = latest.state()
      if (changeFollowUp(now) === "ignore") return
      if (payload.contentRev === now.contentRev) return
      if (now.dirty) latest.onNotice()
      else latest.onLatest(payload)
    }).catch(() => undefined)
  }

  useEffect(() => {
    if (subscribe === undefined) return
    let alive = true
    const off = subscribe((change) => {
      const current = optionsRef.current
      if (!alive || !affectsEditorTarget(change, targetId, documentMode)) return
      if (!current.ready) {
        pendingRef.current = true
        return
      }
      runCheck.current()
    })
    return () => {
      alive = false
      seqRef.current += 1
      pendingRef.current = false
      off()
    }
  }, [subscribe, targetId, documentMode])

  useEffect(() => {
    if (!ready) return
    if (!pendingRef.current) return
    pendingRef.current = false
    runCheck.current()
  }, [ready, targetId, documentMode])
}
