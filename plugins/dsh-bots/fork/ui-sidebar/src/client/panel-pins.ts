/**
 * User-pinned panel launchers for the two-column rail, persisted in the fork's own
 * localStorage key (`matter.ui-sidebar-two-column.pinnedPanels.v1`) as a JSON array
 * of panel ids in pin order. Legacy official pin values are neither read nor written.
 */

/** Panel whose launcher always stays and never enters the customization list. */
export const FIXED_PANEL_ID = 'plugins'

/** Fork-owned localStorage key holding pinned panel ids in pin order. */
export const PINNED_PANELS_STORAGE_KEY = 'matter.ui-sidebar-two-column.pinnedPanels.v1'

const NO_PANELS: readonly string[] = []

/** Minimal storage surface the pin list reads and writes. */
export type PanelPinStorage = Pick<Storage, 'getItem' | 'setItem'>

/** Pinned panel ids and their only mutation. */
export interface PanelPins {
  /** Pinned panel ids in pin order; unregistered ids stay listed until registered or unpinned. */
  readonly pinned: { getSnapshot(): readonly string[]; subscribe(listener: () => void): () => void }
  /**
   * Pin or unpin one panel launcher; the fixed panel is ignored.
   * @param id - Panel id.
   * @param pinned - Whether the launcher is manually pinned.
   */
  readonly setPinned: (id: string, pinned: boolean) => void
}

/** Parse the stored pinned ids; malformed JSON, non-arrays and blocked storage yield an empty list. */
function readPinned(storage: PanelPinStorage | undefined): readonly string[] {
  if (storage === undefined) return NO_PANELS
  let raw: string | null
  try {
    raw = storage.getItem(PINNED_PANELS_STORAGE_KEY)
  } catch {
    return NO_PANELS
  }
  if (raw === null) return NO_PANELS
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return NO_PANELS
  }
  if (!Array.isArray(parsed)) return NO_PANELS
  const ids = parsed.filter((entry): entry is string => typeof entry === 'string' && entry !== '' && entry !== FIXED_PANEL_ID)
  return [...new Set(ids)]
}

/** Persist the pinned ids; storage failures leave the in-memory list working. */
function writePinned(storage: PanelPinStorage | undefined, ids: readonly string[]): void {
  if (storage === undefined) return
  try {
    storage.setItem(PINNED_PANELS_STORAGE_KEY, JSON.stringify(ids))
  } catch {
    // Storage is optional; the in-memory pin list still applies for this session.
  }
}

/**
 * Create the panel pin list backed by the fork storage key; the snapshot keeps its
 * reference until the list changes.
 * @param storage - fork-owned storage key surface; omitted (SSR / tests) keeps pins in memory only.
 * @returns Pinned panel ids and the pin mutation.
 */
export function createPanelPins(storage?: PanelPinStorage): PanelPins {
  let pinned: readonly string[] = readPinned(storage)
  const listeners = new Set<() => void>()
  return {
    pinned: {
      getSnapshot: () => pinned,
      subscribe: (listener) => {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
    },
    setPinned: (id, next) => {
      if (id === FIXED_PANEL_ID || next === pinned.includes(id)) return
      pinned = next ? [...pinned, id] : pinned.filter(entry => entry !== id)
      writePinned(storage, pinned)
      for (const listener of [...listeners]) listener()
    },
  }
}
