/**
 * Shared live-change handling for the body editors: decide whether a source
 * invalidation targets the edited body and whether the editor should read the
 * latest content.
 *
 * @module @matter/ui-matter/client/editor/editor-change
 */

import type { MatterIssueChange } from "../contract/index.ts"

/** What the editor does when a live change matches its target. */
export type ChangeFollowUp = "ignore" | "check"

/** Autosave state the follow-up decision depends on. */
export interface ChangeFollowUpState {
  /** A save request is in flight. */
  readonly saving: boolean
  /** Autosave is paused after a conflict. */
  readonly blocked: boolean
}

/**
 * Whether a live source change invalidates the edited target.
 * `reset` invalidates every target; other events must match the editor's
 * namespace (`document` or `issue`) and target id.
 * @param change - live change delivered by the source.
 * @param targetId - edited issue or document id.
 * @param documentMode - true when editing a document, false for an issue.
 * @returns true when the editor should reconsider its content.
 */
export function affectsEditorTarget(change: MatterIssueChange, targetId: string, documentMode: boolean): boolean {
  if (change.kind === "reset") return true
  if (documentMode) return change.kind === "document" && change.id === targetId
  return change.kind === "issue" && change.id === targetId
}

/**
 * Decide whether the editor reads the latest content for a matching change.
 * In-flight saves and conflict-blocked editors ignore events: the save
 * response owns the revision, and a conflict waits for an explicit reload.
 * Otherwise the editor reads the editor payload and compares `contentRev`, so
 * its own save echo never raises an update notice and unsaved local edits only
 * show the notice when the server revision is actually newer.
 * @param state - current autosave state.
 * @returns `"ignore"` or `"check"`.
 */
export function changeFollowUp(state: ChangeFollowUpState): ChangeFollowUp {
  if (state.saving || state.blocked) return "ignore"
  return "check"
}
