/** Shared structural client types (formerly `shell/types.ts`, R6 removed the self-built shell). */
import type { ReactNode } from 'react'
import type {
  AnswerAskRequestDto,
  AnswerAskResultDto,
  BotDetailDto, BotSummaryDto,
  ListWorkerRunsOptionsDto, UpdateBotRequestDto, WorkerRunDto,
} from '../shared/remote-types.ts'
import type { BotsStoreState, RemoteOutcome } from './bots-store.ts'
import type { BotsUiStore, BotsPanelView } from './ui-store.ts'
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

/** Result of archiving a Bot from the ⋯ menu. */
export type ArchiveBotResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly code: string }

/** Answer one pending ask; wraps the store outcome for component callbacks. */
export type AnswerAskOutcome = RemoteOutcome<AnswerAskResultDto>

/** Product analytics attributes forwarded by navigation controls (subset). */
export interface EntryClickAttributes {
  readonly menu_name: 'new_session' | 'plugin' | 'cron' | 'more'
  readonly position: 'sidebar' | 'sidebar_more' | 'titlebar'
}

/** Callbacks and private observables injected into the optional rail-list registration. */
export interface RailListInjected {
  /** Open a Bot's chat in the main column: select it, switch to the view, show the panel. */
  openBotChat: (bot: BotSummaryDto, view?: BotsPanelView) => Promise<ChatOpenResult>
  openWorker: (worker: WorkerRow) => WorkerOpenResult
  createBot: (name: string, folder?: string) => Promise<CreateBotResult>
  refreshBots: () => void
  /** Open the Bots panel with this Bot's settings drawer. */
  openBotSettings: (botId: string) => void
  /** Archive one Bot through the owner-only Remote. */
  archiveBot?: (botId: string) => Promise<ArchiveBotResult>
  /** Switch the main column to a panel view (needsYou / running). */
  openPanel?: (view: BotsPanelView) => void
  /** Open the channel-mapping overlay. */
  onOpenChannelLinks?: () => void
  /** Answer one pending ask (needs-you panel). */
  onAnswerAsk?: (request: AnswerAskRequestDto) => Promise<AnswerAskOutcome>
  /** Deep-link into the Matter issues panel for one issue. */
  onOpenIssue?: (issueId: string) => void
  /** Shared UI store (selection + view), so rail list and main panel agree. */
  ui?: BotsUiStore
  /** Currently selected Bot id (mirrors `ui.selectedBotId`). */
  selectedBotId?: string
  /** Whether the deletable sample layer is answering reads. */
  fixture?: boolean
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
