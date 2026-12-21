/**
 * React seam between the detail display controller's per-view property layout
 * and the properties blocks rendered inside it. Blocks read the active view's
 * hidden/order keys and call the controller-owned mutations; standalone block
 * renders outside a controller receive null and keep default order.
 *
 * @module @matter/ui-matter/client/detail/property-layout
 */

import { createContext, useContext, type ReactNode } from "react"
import type { DetailPropertyLayoutConfig, PropertyDropPosition } from "./layout.ts"

/** Per-view property layout controls exposed to properties blocks. */
export interface DetailPropertyLayoutValue {
  /** Active view's stored property layout; absent uses registration defaults. */
  readonly properties: DetailPropertyLayoutConfig | undefined
  /** Whether the active view stores any property order or hidden key. */
  readonly hasCustom: boolean
  /** Move one visible property one visible step; `allKeys` is registration order. */
  readonly move: (key: string, delta: -1 | 1, allKeys: readonly string[]) => void
  /** Move one visible property next to another by drag-drop; `allKeys` is registration order. */
  readonly reorder: (
    sourceKey: string,
    targetKey: string,
    allKeys: readonly string[],
    position?: PropertyDropPosition,
  ) => void
  /** Toggle one property's visibility in the active view. */
  readonly toggle: (key: string) => void
  /** Restore registration order and visibility for the active view. */
  readonly reset: () => void
  /** Open the detail display panel for block-level layout controls. */
  readonly openLayoutPanel: () => void
}

const DetailPropertyLayoutContext = createContext<DetailPropertyLayoutValue | null>(null)

/**
 * Read the active property layout controls.
 * @returns controller controls, or null outside a detail display controller.
 */
export function useDetailPropertyLayout(): DetailPropertyLayoutValue | null {
  return useContext(DetailPropertyLayoutContext)
}

/**
 * Provide property layout controls to rendered detail blocks.
 * @param props - controller value and block subtree.
 * @returns context provider element.
 */
export function DetailPropertyLayoutProvider(props: {
  readonly value: DetailPropertyLayoutValue
  readonly children: ReactNode
}): ReactNode {
  return (
    <DetailPropertyLayoutContext.Provider value={props.value}>
      {props.children}
    </DetailPropertyLayoutContext.Provider>
  )
}
