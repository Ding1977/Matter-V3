/**
 * Lightweight same-page events shared by the two-column right-column rail lists
 * and the central panels they steer:
 *
 * - `matter:open-issue` / `matter:open-project` tell an already-mounted central
 *   panel to show one issue or project detail when the rail row is clicked.
 * - `matter:issue-views-changed` keeps the saved-view state of the rail and the
 *   mounted issues panel in sync; its `detail.source` names the emitter so a
 *   panel never echoes a change back to its origin.
 *
 * Events dispatch on `window` when present (falling back to `globalThis`) and are
 * best-effort: no event target simply means no listener to notify.
 *
 * @module @matter/ui-matter/client/views/rail-sync
 */

import type { IssueViewState } from "../views.ts"

/** Browser event asking the mounted issues panel to open one issue detail. */
export const OPEN_ISSUE_EVENT = "matter:open-issue"
/** Browser event asking the mounted projects panel to open one project detail. */
export const OPEN_PROJECT_EVENT = "matter:open-project"
/** Browser event carrying the current saved-view state between rail and issues panel. */
export const ISSUE_VIEWS_CHANGED_EVENT = "matter:issue-views-changed"

/** Who produced a saved-view state change. */
export type IssueViewsChangeSource = "main" | "rail"

/** Detail payload of {@link ISSUE_VIEWS_CHANGED_EVENT}. */
export interface IssueViewsChange {
  readonly source: IssueViewsChangeSource
  readonly state: IssueViewState
}

/** Browser event carrying the open issue id (or null when the list is shown). */
export const ISSUE_SELECTION_EVENT = "matter:issue-selection"
/** Browser event carrying the open project id (or null when the list is shown). */
export const PROJECT_SELECTION_EVENT = "matter:project-selection"

/** Event target used for same-page notifications; undefined outside a browser/jsdom host. */
function eventTarget(): EventTarget | undefined {
  try {
    if (typeof window !== "undefined" && typeof window.addEventListener === "function") return window
    if (typeof globalThis.addEventListener === "function") return globalThis
  } catch {
    // Event access can be restricted in embedded contexts.
  }
  return undefined
}

/** Dispatch one detail-carrying event without ever throwing. */
function emit(name: string, detail: unknown): void {
  const target = eventTarget()
  if (target === undefined) return
  try {
    const event = typeof CustomEvent === "function"
      ? new CustomEvent(name, { detail })
      : Object.assign(new Event(name), { detail })
    target.dispatchEvent(event)
  } catch {
    // Notification is best-effort; the URL/store side effect remains.
  }
}

/** Subscribe to one detail-carrying event; returns the unsubscribe callback. */
function subscribe<T>(name: string, handler: (detail: T) => void): () => void {
  const target = eventTarget()
  if (target === undefined) return () => undefined
  const listener = (event: Event): void => {
    handler((event as CustomEvent<T>).detail)
  }
  target.addEventListener(name, listener)
  return () => { target.removeEventListener(name, listener) }
}

/**
 * Tell the mounted issues panel to show one issue detail.
 * @param issueId - issue id to open.
 */
export function emitOpenIssue(issueId: string): void {
  emit(OPEN_ISSUE_EVENT, issueId)
}

/**
 * Write the detail deep-link parameter (`issue` or `project`) and drop the other
 * detail parameters, so a freshly mounted central panel opens the same detail.
 * Best-effort: URL updates never throw.
 * @param param - detail parameter name.
 * @param id - issue or project id.
 */
export function writeDetailParam(param: "issue" | "project", id: string): void {
  try {
    const url = new URL(window.location.href)
    url.searchParams.delete("doc")
    url.searchParams.delete(param === "issue" ? "project" : "issue")
    url.searchParams.set(param, id)
    window.history.replaceState(null, "", url.toString())
  } catch {
    // URL sync is best-effort; the detail event still opens the requested row.
  }
}

/**
 * Subscribe to "open this issue" requests from a rail list.
 * @param handler - receives the issue id.
 * @returns unsubscribe callback.
 */
export function subscribeOpenIssue(handler: (issueId: string) => void): () => void {
  return subscribe<string>(OPEN_ISSUE_EVENT, (detail) => {
    if (typeof detail === "string" && detail !== "") handler(detail)
  })
}

/**
 * Tell the mounted projects panel to show one project detail.
 * @param projectId - project id to open.
 */
export function emitOpenProject(projectId: string): void {
  emit(OPEN_PROJECT_EVENT, projectId)
}

/**
 * Subscribe to "open this project" requests from a rail list.
 * @param handler - receives the project id.
 * @returns unsubscribe callback.
 */
export function subscribeOpenProject(handler: (projectId: string) => void): () => void {
  return subscribe<string>(OPEN_PROJECT_EVENT, (detail) => {
    if (typeof detail === "string" && detail !== "") handler(detail)
  })
}

/**
 * Publish the current saved-view state to the other surface.
 * @param change - emitting surface and the full view state.
 */
export function emitIssueViewsChange(change: IssueViewsChange): void {
  emit(ISSUE_VIEWS_CHANGED_EVENT, change)
}

/**
 * Subscribe to saved-view state changes emitted by the other surface.
 * @param handler - receives the emitting surface and the full view state.
 * @returns unsubscribe callback.
 */
export function subscribeIssueViewsChange(handler: (change: IssueViewsChange) => void): () => void {
  return subscribe<IssueViewsChange>(ISSUE_VIEWS_CHANGED_EVENT, (detail) => {
    if (detail === null || typeof detail !== "object") return
    if (detail.source !== "main" && detail.source !== "rail") return
    if (detail.state === null || typeof detail.state !== "object") return
    handler(detail)
  })
}

/**
 * Announce which issue detail is open (null when the list is shown).
 * @param issueId - open issue id, or null.
 */
export function emitIssueSelection(issueId: string | null): void {
  emit(ISSUE_SELECTION_EVENT, issueId)
}

/**
 * Subscribe to issue selection changes emitted by the central issues panel.
 * @param handler - receives the open issue id or null.
 * @returns unsubscribe callback.
 */
export function subscribeIssueSelection(handler: (issueId: string | null) => void): () => void {
  return subscribe<string | null>(ISSUE_SELECTION_EVENT, (detail) => {
    handler(typeof detail === "string" && detail !== "" ? detail : null)
  })
}

/**
 * Announce which project detail is open (null when the list is shown).
 * @param projectId - open project id, or null.
 */
export function emitProjectSelection(projectId: string | null): void {
  emit(PROJECT_SELECTION_EVENT, projectId)
}

/**
 * Subscribe to project selection changes.
 * @param handler - receives the open project id or null.
 * @returns unsubscribe callback.
 */
export function subscribeProjectSelection(handler: (projectId: string | null) => void): () => void {
  return subscribe<string | null>(PROJECT_SELECTION_EVENT, (detail) => {
    handler(typeof detail === "string" && detail !== "" ? detail : null)
  })
}
