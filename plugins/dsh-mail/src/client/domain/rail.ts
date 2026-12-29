/**
 * Two-column sidebar rail list <-> main mailbox coordination.
 *
 * The two-column sidebar fork renders the mail folder tree in its list column
 * (`sidebar.rail.list` keyed `dsh-mail`). The mailbox and that list are separate
 * slot instances, so the selected folder / drafts view, the active account and
 * refresh requests travel over this tiny in-memory channel. When the fork is
 * absent (official one-column sidebar) nothing mounts the list, `active` stays
 * false, and the mailbox keeps its own folder pane.
 *
 * @module dsh-mail/client/domain/rail
 */

/** Folder-like target shared by the rail list and the mailbox. */
export interface RailSelection {
  /** Folder id or the drafts list. */
  readonly kind: 'folder' | 'drafts'
  readonly folderId?: string
  readonly folderPath?: string
  readonly label: string
}

export interface RailState {
  /** Whether a rail list for `dsh-mail` is mounted right now. */
  readonly active: boolean
  /** Latest selection; `null` until the mailbox or rail list picks one. */
  readonly selection: RailSelection | null
  /** Account chosen in the rail list; `null` means the mailbox default. */
  readonly accountId: string | null
  /** Bumped after mailbox mutations so the rail list reloads folders, drafts and counts. */
  readonly refresh: number
  /** Bumped by the rail "send review" entry; the mailbox opens the review overlay. */
  readonly review: number
  /** Generation of the mailbox instance currently owning the state. */
  readonly generation: number
}

const initialState = (): RailState => ({ active: false, selection: null, accountId: null, refresh: 0, review: 0, generation: 0 })
let state: RailState = initialState()
const listeners = new Set<() => void>()

function emit(next: RailState): void {
  state = next
  for (const listener of [...listeners]) listener()
}

/** Subscribe to rail state changes (both slot instances). */
export function subscribeRail(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** Current immutable snapshot, suitable for `useSyncExternalStore`. */
export function railSnapshot(): RailState {
  return state
}

/** Server snapshot for SSR / tests without a live store. */
export const railServerSnapshot = (): RailState => state

/** Called by the rail list on mount/unmount; controls the mailbox's folder pane fallback. */
export function setRailListMounted(mounted: boolean): void {
  if (state.active === mounted) return
  emit({ ...state, active: mounted })
}

/** Publish the selected folder/drafts view (from either the rail list or the mailbox). */
export function publishRailSelection(selection: RailSelection): void {
  const current = state.selection
  if (current !== null && current.kind === selection.kind && current.folderId === selection.folderId && current.label === selection.label) return
  emit({ ...state, selection })
}

/** Publish the account the mailbox should show (rail account picker or mailbox picker). */
export function publishRailAccount(accountId: string | null): void {
  if (state.accountId === accountId) return
  emit({ ...state, accountId })
}

/** Mailbox asks any mounted rail list to reload folders, drafts and counts. */
export function bumpRailRefresh(): void {
  emit({ ...state, refresh: state.refresh + 1 })
}

/** Rail "send review" entry asks the mailbox to open the review overlay. */
export function requestRailReview(): void {
  emit({ ...state, review: state.review + 1 })
}

/** A new mailbox instance takes over: keep the mounted flag, drop account/selection from the previous one. */
export function claimRailGeneration(): number {
  const generation = state.generation + 1
  emit({ ...initialState(), active: state.active, refresh: state.refresh + 1, review: state.review, generation })
  return generation
}

/** Test helper: clear all rail state between cases. */
export function resetRailForTests(): void {
  state = initialState()
  listeners.clear()
}
