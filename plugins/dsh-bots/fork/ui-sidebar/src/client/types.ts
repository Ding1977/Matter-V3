/** Structural types for the two-column sidebar fork (renderer contracts). */
import type { ReactNode } from 'react'

/** Observable source bound to a selector hook by the renderer. */
export interface HostObservable<T> {
  getSnapshot(): T
  subscribe(listener: () => void): () => void
}

/** Selector hook over a Host observable (renderer-provided). */
export type SelectorHook<State> = <Selected>(selector: (state: State) => Selected) => Selected

/** One command row from the official shortcut catalog (relevant subset). */
export interface ShortcutRow {
  readonly id: string
  readonly keys: readonly string[]
  readonly aria?: string
}

/** Serializable metadata for one active `sidebar.panellist` registration. */
export interface PanelMetadata {
  readonly id: string
  readonly order: number
  readonly label: string
}

/** One customizable panel launcher listed in the More menu. */
export interface PanelActionEntry {
  readonly id: string
  readonly label: string
  readonly pinned: boolean
  readonly active?: boolean
}

/** Panel selection standard hook shape. */
export interface PanelInfo {
  readonly activePanelId: string | null
}

/** Sidebar viewport capability handed to the `sidebar.workspaces` occupant. */
export interface SectionScroller {
  readonly bindScrollerRef: (element: HTMLElement | null) => void
}

/** Hook handed to the `sidebar.workspaces` occupant through the slot's hookContext. */
export type UseSectionScroller = () => SectionScroller

/** Render options passed to a slot outlet. */
export interface RenderOpts {
  readonly entryKey?: string
  readonly only?: string
  readonly fallback?: ReactNode
  readonly hookContext?: unknown
  readonly children?: ReactNode
}

/** Render callback supplied by the renderer. */
export type RenderSlot = (key: string, owner: Record<string, unknown>, opts?: RenderOpts) => ReactNode

/** Component Factory render callback supplied by the renderer. */
export type RenderFactorySlot = (name: string, owner: Record<string, unknown>) => ReactNode

/** Product analytics attributes forwarded by navigation controls (subset). */
export interface EntryClickAttributes {
  readonly menu_name: 'new_session' | 'plugin' | 'cron' | 'more'
  readonly position: 'sidebar' | 'sidebar_more' | 'titlebar'
}

/** Observable sources injected into the `sidebar` registration. */
export interface SidebarInjectedHooks {
  readonly panels: HostObservable<readonly PanelMetadata[]>
  readonly shortcuts: HostObservable<readonly ShortcutRow[]>
  readonly entryPins: HostObservable<readonly string[]>
  readonly entryActions: HostObservable<boolean>
}

/** Callbacks and private observables injected into the `sidebar` registration. */
export interface SidebarInjected {
  startSession: (workspaceId?: string) => void
  toggleSidebar: () => void
  selectPanel: (id: string | null) => void
  setPinned: (id: string, pinned: boolean) => void
  trackEntryClick: (attributes: EntryClickAttributes) => void
  hooks: SidebarInjectedHooks
}

/** Owner share supplied by ui-layout's `sidebar` slot. */
export interface SidebarOwnerProps {
  readonly collapsed: boolean
  readonly width: number
  readonly drawer: boolean
  readonly animating: boolean
  /** The active entry has no secondary list: the frame sized the column to the 56px rail only. */
  readonly railOnly?: boolean
}

/** Full props of the two-column sidebar shell occupant. */
export type SidebarRootProps = SidebarOwnerProps & {
  readonly startSession: SidebarInjected['startSession']
  readonly toggleSidebar: SidebarInjected['toggleSidebar']
  readonly selectPanel: SidebarInjected['selectPanel']
  readonly setPinned: SidebarInjected['setPinned']
  readonly trackEntryClick: SidebarInjected['trackEntryClick']
  readonly usePanels: SelectorHook<readonly PanelMetadata[]>
  readonly useEntryPins: SelectorHook<readonly string[]>
  readonly useEntryActions: SelectorHook<boolean>
  readonly useShortcuts: SelectorHook<readonly ShortcutRow[]>
  readonly usePanelInfo: SelectorHook<PanelInfo>
  readonly useRemoteAccess: (action: string) => boolean
  readonly renderSlot: RenderSlot
  readonly renderFactorySlot: RenderFactorySlot
  readonly t: (key: string, params?: Readonly<Record<string, string | number>>) => string
}

/** Full props of the shell.leading occupant. */
export interface HeaderLeadingProps {
  readonly useRemoteAccess: (action: string) => boolean
  readonly useShortcuts: SelectorHook<readonly ShortcutRow[]>
  readonly t: (key: string, params?: Readonly<Record<string, string | number>>) => string
  readonly startSession: SidebarInjected['startSession']
  readonly toggleSidebar: SidebarInjected['toggleSidebar']
  readonly trackEntryClick: SidebarInjected['trackEntryClick']
}

/** Panel icon factory props (the renderer supplies the authorized child renderer). */
export interface PanelIconProps {
  readonly id: string
  readonly size: number
  readonly active: boolean
  readonly renderSlot: RenderSlot
}

/** Panel trailing factory props. */
export interface PanelTrailingProps {
  readonly id: string
  readonly wide: boolean
  readonly active: boolean
  readonly renderSlot: RenderSlot
}
