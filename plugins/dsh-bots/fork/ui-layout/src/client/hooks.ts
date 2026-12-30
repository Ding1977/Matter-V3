/**
 * Frame owner hooks built from the client context: folded-landscape posture,
 * sidebar occupancy, and the rail-only `hasRailList` source. Kept apart from
 * the registration body so the hook wiring is testable without the frame.
 */
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import { createHasRailListSource, RAIL_LIST_SLOT } from './rail-only.ts'
import type { RailListEntry } from './rail-only.ts'

type HostObservable<T> = ObservableSnapshot<T>

/** Minimal panel-info observable consumed by the rail-list source. */
export interface PanelInfoLike {
  getSnapshot(): { readonly activePanelId: string | null }
  subscribe(listener: () => void): () => void
}

/** Slot registry surface the frame hooks read. */
export interface FrameSlotsLike {
  entries(slot: string): readonly RailListEntry[]
  subscribe(slot: string, listener: () => void): () => void
}

/** Media query source for the folded-landscape posture. */
export interface FoldedQueryLike {
  matches: boolean
  addEventListener(type: 'change', listener: () => void): void
  removeEventListener(type: 'change', listener: () => void): void
}

/** Hook sources injected into the root AppFrame registration. */
export interface FrameInjectedHooks {
  foldedLandscape: HostObservable<boolean>
  sidebarOccupied: HostObservable<boolean>
  hasRailList: HostObservable<boolean>
}

/**
 * Build the frame's injected hook sources against live slot registrations.
 * @param slots - slot registry surface (entries + change subscription).
 * @param panelInfo - panel selection observable (`activePanelId`).
 * @param foldedQuery - folded-landscape media query when the environment has matchMedia.
 * @returns the three hook observables the root registration injects.
 */
export function createFrameHooks(
  slots: FrameSlotsLike,
  panelInfo: PanelInfoLike,
  foldedQuery: FoldedQueryLike | undefined,
): FrameInjectedHooks {
  const foldedLandscape: HostObservable<boolean> = {
    getSnapshot: () => foldedQuery?.matches ?? false,
    subscribe: (listener) => {
      foldedQuery?.addEventListener('change', listener)
      return () => { foldedQuery?.removeEventListener('change', listener) }
    },
  }
  const sidebarOccupied: HostObservable<boolean> = {
    getSnapshot: () => slots.entries('sidebar').length > 0,
    subscribe: listener => slots.subscribe('sidebar', listener),
  }
  const hasRailList: HostObservable<boolean> = createHasRailListSource(
    panelInfo,
    () => slots.entries(RAIL_LIST_SLOT),
    listener => slots.subscribe(RAIL_LIST_SLOT, listener),
  )
  return { foldedLandscape, sidebarOccupied, hasRailList }
}
