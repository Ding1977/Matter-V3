/** Shared rendering of plugin-owned panel icons and trailing content in the Matter rail. */
import type { PanelIconProps, PanelTrailingProps } from './types.ts'

/**
 * Render the icon registered for one panel at the caller's size and selection state.
 * @param props - panel id, icon presentation, and the authorized child renderer.
 */
export function PanelIcon({ id, size, active, renderSlot }: PanelIconProps) {
  return renderSlot('sidebar.panellist', { size, active }, { only: id })
}

/**
 * Render the trailing content registered for one panel in its navigation row.
 * @param props - panel id, row state, and the authorized child renderer.
 */
export function PanelTrailing({ id, wide, active, renderSlot }: PanelTrailingProps) {
  return renderSlot('sidebar.panellist.trailing', { wide, active }, { only: id })
}
