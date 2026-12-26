/** Window-chrome controls for the fully hidden sidebar (`shell.leading` seat). */
import { IconNewChat, IconPanelLeft } from '../primitives/icons.tsx'
import { Tooltip } from '../primitives/Tooltip.tsx'
import type { HeaderLeadingProps } from './types.ts'

/**
 * Sidebar-open and New Session controls hosted by the frame's leading seat.
 * Web shows only the sidebar opener; Desktop also retains New Session while
 * the access snapshot allows `session/create`.
 */
export function HeaderLeadingControls({
  toggleSidebar, startSession, trackEntryClick, useRemoteAccess, useShortcuts, t,
}: HeaderLeadingProps) {
  const canStartSession = useRemoteAccess('session/create')
  const desktop = typeof document !== 'undefined' && document.documentElement.hasAttribute('data-platform')
  const shortcut = useShortcuts(rows => rows.find(row => row.id === 'sidebar.left.toggle'))
  const newShortcut = useShortcuts(rows => rows.find(row => row.id === 'session.new'))
  const toggleLabel = t('toggle.open')
  const newLabel = t('session.new.label')
  return (
    <div className="dsh-bots-leading">
      <Tooltip label={toggleLabel} shortcutKeys={shortcut?.keys} delayMs={500}>
        <button
          data-sidebar-opener
          type="button"
          className="dsh-bots-leading-button"
          aria-label={toggleLabel}
          aria-keyshortcuts={shortcut?.aria}
          onClick={() => { toggleSidebar() }}
        >
          <IconPanelLeft size={16} />
        </button>
      </Tooltip>
      {desktop && canStartSession && (
        <Tooltip label={newLabel} shortcutKeys={newShortcut?.keys} delayMs={500}>
          <button
            type="button"
            className="dsh-bots-leading-button"
            aria-label={newLabel}
            aria-keyshortcuts={newShortcut?.aria}
            onClick={() => {
              trackEntryClick({ menu_name: 'new_session', position: 'titlebar' })
              startSession()
            }}
          >
            <IconNewChat size={16} />
          </button>
        </Tooltip>
      )}
    </div>
  )
}
