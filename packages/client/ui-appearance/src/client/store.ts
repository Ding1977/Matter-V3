/**
 * Small external store for the selected theme. The Host settings subscription
 * is the only writer besides the row's own selection.
 *
 * @module @matter/ui-appearance/client/store
 */

import { DEFAULT_THEME_ID } from "../settings.ts"

/** Store shape consumed by `useSyncExternalStore`. */
export interface AppearanceStore {
  /** Current persisted theme family id. */
  getSnapshot(): string
  /** Subscribe to selection changes. */
  subscribe(listener: () => void): () => void
  /** Replace the selection. */
  set(themeId: string): void
}

/**
 * Create one appearance store.
 * @param initial - initial family id.
 * @returns the external store.
 */
export function createAppearanceStore(initial: string = DEFAULT_THEME_ID): AppearanceStore {
  let current = initial
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => current,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    set: (themeId) => {
      if (themeId === current) return
      current = themeId
      for (const listener of listeners) listener()
    },
  }
}
