/** Shared structural client types (formerly `shell/types.ts`, R6 removed the self-built shell). */
import type { ReactNode } from 'react'
import type {
  BotDetailDto, BotSummaryDto,
  ListWorkerRunsOptionsDto, UpdateBotRequestDto, WorkerRunDto,
} from '../shared/remote-types.ts'
import type { BotsStoreState, RemoteOutcome } from './bots-store.ts'
import type { Translate, WorkerRow } from './model.ts'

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

/** Render options passed to a slot outlet. */
export interface RenderOpts {
  readonly entryKey?: string
  readonly only?: string
  readonly fallback?: ReactNode
  readonly hookContext?: unknown
  readonly children?: ReactNode
}

/** Result of opening a Bot's main chat. */
export type ChatOpenResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: 'missing' | 'failed' }

/** Result of opening a worker session. */
export type WorkerOpenResult = 'opened' | 'no-session' | 'failed'

/** Result of creating a Bot. */
export type CreateBotResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly code: string }

/** Product analytics attributes forwarded by navigation controls (subset). */
export interface EntryClickAttributes {
  readonly menu_name: 'new_session' | 'plugin' | 'cron' | 'more'
  readonly position: 'sidebar' | 'sidebar_more' | 'titlebar'
}

/** Callbacks and private observables injected into the optional rail-list registration. */
export interface RailListInjected {
  openBotChat: (bot: BotSummaryDto) => Promise<ChatOpenResult>
  openWorker: (worker: WorkerRow) => WorkerOpenResult
  createBot: (name: string, folder?: string) => Promise<CreateBotResult>
  refreshBots: () => void
  /** Open the Bots panel (`dsh-bots`) with this Bot selected. */
  openBotSettings: (botId: string) => void
  loadWorkerRuns?: (options?: ListWorkerRunsOptionsDto) => Promise<RemoteOutcome<readonly WorkerRunDto[]>>
  readBotDetail?: (botId: string) => Promise<RemoteOutcome<BotDetailDto>>
  saveBot?: (request: UpdateBotRequestDto) => Promise<RemoteOutcome<BotDetailDto>>
  openAgentChannels?: () => void
  openSession?: (sessionId: string) => void
  hooks: {
    bots: HostObservable<BotsStoreState>
  }
}

/** Full props of the Bots rail-list-column component registered into `sidebar.rail.list`. */
export type BotsRailListProps = RailListInjected & {
  readonly useBots: SelectorHook<BotsStoreState>
  readonly t: Translate
  readonly wide?: boolean
  readonly collapsed?: boolean
}
