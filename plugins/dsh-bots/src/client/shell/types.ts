/** Contract types for the Matter sidebar shell's slots and injected surfaces. */
import type { ReactNode } from 'react'
import type {
  ActivityDetailDto, AnswerBlockerRequestDto, BotDetailDto, BotSummaryDto,
  ListWorkerRunsOptionsDto, UpdateBotRequestDto, WorkerRunDto,
} from '../../shared/remote-types.ts'
import type { BotsStoreState, RemoteOutcome } from '../bots-store.ts'
import type { Translate, WorkerRow } from '../model.ts'

/** One observable source handed to slot components as a selector hook. */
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

/** Session list minimal shape used to highlight the current main-view chat. */
export interface SessionListShape {
  readonly ids: readonly string[]
  readonly byId: Readonly<Record<string, { readonly retainedBy?: { readonly mainView?: number } }>>
}

/** Render options passed to a slot outlet. */
export interface RenderOpts {
  readonly entryKey?: string
  readonly only?: string
  readonly fallback?: ReactNode
  readonly hookContext?: unknown
  readonly children?: ReactNode
}

/** Slot render callback supplied by the renderer. */
export type RenderSlot = (key: string, owner: Record<string, unknown>, opts?: RenderOpts) => ReactNode

/** Component Factory render callback supplied by the renderer. */
export type RenderFactorySlot = (name: string, owner: Record<string, unknown>) => ReactNode

/** Result of opening a Bot's main chat from the shell. */
export type ChatOpenResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: 'missing' | 'failed' }

/** Result of opening a worker session. */
export type WorkerOpenResult = 'opened' | 'no-session' | 'failed'

/** Result of creating a Bot from the Bots group dialog. */
export type CreateBotResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly code: string }

/** Product analytics attributes forwarded by navigation controls (subset). */
export interface EntryClickAttributes {
  readonly menu_name: 'new_session' | 'plugin' | 'cron' | 'more'
  readonly position: 'sidebar' | 'sidebar_more' | 'titlebar'
}

/** Callbacks and private observables injected into the sidebar registration. */
export interface SidebarInjected {
  startSession: (workspaceId?: string) => void
  toggleSidebar: () => void
  selectPanel: (id: string | null) => void
  setPinned: (id: string, pinned: boolean) => void
  trackEntryClick: (attributes: EntryClickAttributes) => void
  openBotChat: (bot: BotSummaryDto) => Promise<ChatOpenResult>
  openWorker: (worker: WorkerRow) => WorkerOpenResult
  createBot: (name: string, folder?: string) => Promise<CreateBotResult>
  refreshBots: () => void
  /** Open the registered Bots Board main panel. */
  openBoard?: () => void
  /** Read an Activity detail from the Host Remote. */
  readActivity?: (activityId: string) => Promise<RemoteOutcome<ActivityDetailDto>>
  /** Read WorkerRuns for one Activity from the Host Remote. */
  loadWorkerRuns?: (options?: ListWorkerRunsOptionsDto) => Promise<RemoteOutcome<readonly WorkerRunDto[]>>
  /** Answer an unbound human blocker through the Host Remote. */
  answerBlocker?: (request: AnswerBlockerRequestDto) => Promise<RemoteOutcome<ActivityDetailDto>>
  /** Read one Bot detail from the Host Remote. */
  readBotDetail?: (botId: string) => Promise<RemoteOutcome<BotDetailDto>>
  /** Update Bot settings through the Host Remote. */
  saveBot?: (request: UpdateBotRequestDto) => Promise<RemoteOutcome<BotDetailDto>>
  userInitial: string
  hooks: {
    panels: HostObservable<readonly PanelMetadata[]>
    shortcuts: HostObservable<readonly ShortcutRow[]>
    entryPins: HostObservable<readonly string[]>
    entryActions: HostObservable<boolean>
    bots: HostObservable<BotsStoreState>
  }
}

/** Owner share supplied by ui-layout's `sidebar` slot. */
export interface SidebarOwnerProps {
  readonly collapsed: boolean
  readonly width: number
  readonly drawer: boolean
  readonly animating: boolean
}

/** Standard props the renderer adds to the `sidebar` and `shell.leading` entries. */
export interface SidebarStandardProps {
  readonly usePanelInfo: SelectorHook<PanelInfo>
  readonly useRemoteAccess: (action: string) => boolean
  readonly useShortcuts: SelectorHook<readonly ShortcutRow[]>
  readonly t: Translate
}

/** Full props of the sidebar shell occupant. */
export type SidebarRootProps = SidebarOwnerProps & SidebarStandardProps & SidebarInjected & {
  readonly useBots: SelectorHook<BotsStoreState>
  readonly usePanels: SelectorHook<readonly PanelMetadata[]>
  readonly useEntryPins: SelectorHook<readonly string[]>
  readonly useEntryActions: SelectorHook<boolean>
  readonly useSessions?: SelectorHook<SessionListShape>
  readonly renderSlot: RenderSlot
  readonly renderFactorySlot: RenderFactorySlot
}

/** Full props of the shell.leading occupant. */
export type HeaderLeadingProps = {
  readonly useRemoteAccess: (action: string) => boolean
  readonly useShortcuts: SelectorHook<readonly ShortcutRow[]>
  readonly t: Translate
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
