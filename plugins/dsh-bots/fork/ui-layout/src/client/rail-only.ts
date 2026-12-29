/**
 * Pure rail-only predicates shared by the layout fork's registration and tests.
 * Rail-only applies only to the expanded, non-drawer sidebar: a collapsed rail
 * already renders 56px, and a narrow drawer keeps the ordinary two-column drawer.
 */

/** Keyed child slot declared by the sidebar fork for secondary lists. */
export const RAIL_LIST_SLOT = 'sidebar.rail.list'

/** Minimal keyed slot entry shape read from `sidebar.rail.list`. */
export interface RailListEntry {
  readonly options: { readonly key?: unknown }
}

/**
 * Whether the active `main` entry has a secondary sidebar list: the Conversation
 * (`activePanelId === null`) or a live keyed `sidebar.rail.list` entry whose key
 * equals the active panel id. Driven by runtime slot registrations, not a fixed list.
 * @param activePanelId - selected main panel id, or null for the Conversation.
 * @param entries - live entries registered in `sidebar.rail.list`.
 * @returns true when the sidebar should show the two-column list for this entry.
 */
export function hasRailListFor(activePanelId: string | null, entries: readonly RailListEntry[]): boolean {
  return activePanelId === null || entries.some(entry => entry.options.key === activePanelId)
}

/** Sidebar state inputs that decide the rail-only layout. */
export interface RailOnlyState {
  /** Whether a plugin occupies the `sidebar` slot. */
  readonly sidebarOccupied: boolean
  /** True when the sidebar is collapsed to the rail (`sidebar === 0` or narrow auto-collapse). */
  readonly sidebarCollapsed: boolean
  /** True when the frame renders the narrow overlay drawer. */
  readonly drawer: boolean
  /** Whether the active entry has a secondary list. */
  readonly hasRailList: boolean
}

/**
 * Whether the frame should render the sidebar at the fixed 56px rail width only.
 * @param state - occupancy, collapse, drawer and list-presence inputs.
 * @returns true when the expanded sidebar has no secondary list and is not a drawer.
 */
export function isRailOnly(state: RailOnlyState): boolean {
  return state.sidebarOccupied && !state.sidebarCollapsed && !state.drawer && !state.hasRailList
}

/** Minimal observable shape shared by a HostObservable. */
export interface RailListObservable<T> {
  getSnapshot(): T
  subscribe(listener: () => void): () => void
}

/**
 * Build the `hasRailList` host observable: snapshot = {@link hasRailListFor} of the
 * current panel id and live `sidebar.rail.list` entries; it notifies on either
 * the panel selection or the slot registry changing.
 * @param panelInfo - panel selection observable (`activePanelId` snapshot).
 * @param entries - current `sidebar.rail.list` entries.
 * @param subscribeEntries - subscribe to `sidebar.rail.list` registration changes.
 * @returns the boolean observable plus its unsubscribe combine.
 */
export function createHasRailListSource(
  panelInfo: RailListObservable<{ readonly activePanelId: string | null }>,
  entries: () => readonly RailListEntry[],
  subscribeEntries: (listener: () => void) => () => void,
): RailListObservable<boolean> {
  return {
    getSnapshot: () => hasRailListFor(panelInfo.getSnapshot().activePanelId, entries()),
    subscribe: (listener) => {
      const offPanel = panelInfo.subscribe(listener)
      const offEntries = subscribeEntries(listener)
      return () => {
        offPanel()
        offEntries()
      }
    },
  }
}
