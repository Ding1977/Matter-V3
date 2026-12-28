/** In-memory pin choices for the global panel launchers. */

/** Panel whose launcher always stays and never enters the customization list. */
export const FIXED_PANEL_ID = 'plugins'

const NO_PANELS: readonly string[] = []

/** Unpinned panel ids and their only mutation. */
export interface PanelPins {
  /** Unpinned panel ids; ids of panels that are not registered stay listed. */
  readonly unpinned: { getSnapshot(): readonly string[]; subscribe(listener: () => void): () => void }
  /**
   * Pin or unpin one panel launcher; the fixed panel is ignored.
   * @param id - Panel id.
   * @param pinned - Whether the launcher is manually pinned.
   */
  readonly setPinned: (id: string, pinned: boolean) => void
}

/**
 * Create the in-memory panel pin list; the snapshot keeps its reference until the list changes.
 * @returns Unpinned panel ids and the pin mutation.
 */
export function createPanelPins(): PanelPins {
  let unpinned: readonly string[] = NO_PANELS
  const listeners = new Set<() => void>()
  return {
    unpinned: {
      getSnapshot: () => unpinned,
      subscribe: (listener) => {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
    },
    setPinned: (id, pinned) => {
      if (id === FIXED_PANEL_ID || pinned !== unpinned.includes(id)) return
      unpinned = pinned ? unpinned.filter(entry => entry !== id) : [...unpinned, id]
      for (const listener of [...listeners]) listener()
    },
  }
}
