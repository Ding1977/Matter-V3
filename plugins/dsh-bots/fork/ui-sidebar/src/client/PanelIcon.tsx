/** Shared rendering of plugin-owned panel icons in navigation rows and menus. */
import type { RenderSlot } from './types.ts'

/** Factory props of `sidebar.panel.icon` (supplied by the slot renderer). */
export interface PanelIconFactoryProps {
  readonly id: string
  readonly size: number
  readonly active: boolean
  readonly renderSlot: RenderSlot
}

/** Factory props of `sidebar.panel.trailing`. */
export interface PanelTrailingFactoryProps {
  readonly id: string
  readonly wide: boolean
  readonly active: boolean
  readonly renderSlot: RenderSlot
}

/**
 * Render the icon registered for one panel at the caller's size and selection state.
 * @param props - Panel identity, icon presentation, and the authorized child renderer.
 * @returns The matching panel icon.
 */
export function PanelIcon({ id, size, active, renderSlot }: PanelIconFactoryProps) {
  return renderSlot('sidebar.panellist', { size, active }, { only: id })
}

/**
 * Render the trailing content registered for one panel in its navigation row.
 * @param props - Panel identity, row state, and the authorized child renderer.
 * @returns The matching trailing content, or nothing without a registration.
 */
export function PanelTrailing({ id, wide, active, renderSlot }: PanelTrailingFactoryProps) {
  return renderSlot('sidebar.panellist.trailing', { wide, active }, { only: id })
}
