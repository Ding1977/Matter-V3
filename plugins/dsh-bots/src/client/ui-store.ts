/**
 * In-panel raw UI state for the Bots workspace (item 164 ②): selected Bot,
 * search query, create dialog, main view (chat / needs-you / running),
 * settings drawer target, channel-mapping overlay, and remembered selection.
 * Only raw inputs live here; visible lists and counts are derived by pure
 * functions so no derived fact is persisted or duplicated from Host DTOs.
 */
import type { BotSummaryDto, IssueSecondaryStateDto } from '../shared/remote-types.ts'

/** Main-column view of the Bots panel: the Bot chat is the default. */
export type BotsPanelView = 'chat' | 'needsYou' | 'running'

/** localStorage key remembering the last selected Bot across reloads. */
export const LAST_SELECTED_KEY = 'matter.bots.lastSelected.v1'

/** Minimal storage face for the remembered selection. */
export interface SelectionStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

/** One Bot Home chat open inside the Bots panel (never the Session area). */
export interface BotsPanelChat {
  readonly botId: string
  readonly sessionId: string
}

/** Raw panel state; all fields are user inputs, never derived read models. */
export interface BotsUiState {
  readonly selectedBotId?: string
  readonly query: string
  readonly createOpen: boolean
  readonly view: BotsPanelView
  /** Bot whose settings drawer is open (undefined = closed). */
  readonly settingsBotId?: string
  /** Channel-mapping overlay is open. */
  readonly channelLinksOpen: boolean
  /** Embedded Bot Home conversation shown in the main column, when open (item 161). */
  readonly chat?: BotsPanelChat
}

/** Initial panel state. */
export const BOTS_UI_INITIAL: BotsUiState = {
  query: '',
  createOpen: false,
  view: 'chat',
  channelLinksOpen: false,
}

/** Read the remembered selected Bot id (best-effort; storage may be absent). */
export function readLastSelected(storage: SelectionStorage | undefined): string | undefined {
  try {
    const value = storage?.getItem(LAST_SELECTED_KEY)
    return typeof value === 'string' && value !== '' ? value : undefined
  } catch {
    return undefined
  }
}

/** Persist the selected Bot id so a reload stays on the same Bot. */
export function writeLastSelected(botId: string, storage: SelectionStorage | undefined): void {
  try {
    storage?.setItem(LAST_SELECTED_KEY, botId)
  } catch {
    // Persistence is best-effort; the selection still holds in memory.
  }
}

/** Browser localStorage when available; the index passes it so tests stay hermetic. */
export function browserSelectionStorage(): SelectionStorage | undefined {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage
  } catch {
    return undefined
  }
}

/** Observable panel store with immutable snapshots. */
export class BotsUiStore {
  private state: BotsUiState = BOTS_UI_INITIAL
  private readonly listeners = new Set<() => void>()

  constructor(private readonly storage?: SelectionStorage | undefined) {
    const last = readLastSelected(storage)
    if (last !== undefined) this.state = { ...BOTS_UI_INITIAL, selectedBotId: last }
  }

  getSnapshot = (): BotsUiState => this.state

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private set(next: BotsUiState): void {
    if (next === this.state) return
    this.state = next
    for (const listener of [...this.listeners]) listener()
  }

  /** Select one Bot and remember it for the next visit. */
  selectBot(botId: string | undefined): void {
    if (botId !== undefined && botId !== '') writeLastSelected(botId, this.storage)
    if (botId === this.state.selectedBotId) return
    this.set({ ...this.state, selectedBotId: botId })
  }

  /** Update the list search query. */
  setQuery(query: string): void {
    if (query === this.state.query) return
    this.set({ ...this.state, query })
  }

  /** Open or close the create-Bot dialog. */
  setCreateOpen(open: boolean): void {
    if (open === this.state.createOpen) return
    this.set({ ...this.state, createOpen: open })
  }

  /** Switch the main view (chat is the default; needsYou/running are panels). */
  setView(view: BotsPanelView): void {
    if (view === this.state.view) return
    this.set({ ...this.state, view })
  }

  /** Open the settings drawer for one Bot, or close it with `undefined`. */
  openSettings(botId: string | undefined): void {
    if (botId === this.state.settingsBotId) return
    this.set({ ...this.state, settingsBotId: botId })
  }

  /** Open or close the channel-mapping overlay. */
  setChannelLinksOpen(open: boolean): void {
    if (open === this.state.channelLinksOpen) return
    this.set({ ...this.state, channelLinksOpen: open })
  }

  /** Open the embedded Home conversation for one Bot inside the Bots panel (item 161). */
  openChat(botId: string, sessionId: string): void {
    const current = this.state.chat
    if (current !== undefined && current.botId === botId && current.sessionId === sessionId) return
    this.set({ ...this.state, chat: { botId, sessionId } })
  }

  /** Close the embedded conversation (returns to the view without a chat). */
  closeChat(): void {
    if (this.state.chat === undefined) return
    const { chat: _chat, ...rest } = this.state
    this.set(rest)
  }

  /** Reset raw state after the owning panel unmounts. */
  reset(): void {
    this.set(BOTS_UI_INITIAL)
  }
}

/** Derived view of the Bot list for one raw query; preserves Host snapshot order. */
export function deriveVisibleBots(bots: readonly BotSummaryDto[], query: string): readonly BotSummaryDto[] {
  const needle = query.trim().toLowerCase()
  if (needle === '') return bots
  return bots.filter((bot) => {
    const fields = [bot.name, bot.purpose ?? '', bot.folder ?? '', bot.agentPreset ?? '']
    return fields.some(value => value.toLowerCase().includes(needle))
  })
}

/** Resolve the selected Bot, falling back to the first visible Bot when the remembered one is gone. */
export function deriveSelectedBot(bots: readonly BotSummaryDto[], selectedBotId: string | undefined): BotSummaryDto | undefined {
  if (bots.length === 0) return undefined
  if (selectedBotId === undefined) return bots[0]
  return bots.find(bot => bot.id === selectedBotId) ?? bots[0]
}

/** Derived needs-you count across the visible Bot rows. */
export function deriveNeedsYouTotal(bots: readonly BotSummaryDto[]): number {
  let total = 0
  for (const bot of bots) total += bot.counts?.needsYou ?? 0
  return total
}

/** Non-terminal worker statuses (contract §2.1). */
export const NON_TERMINAL_WORKER_STATUSES: readonly string[] = ['queued', 'starting', 'running', 'waiting']

/** Counts derived from the secondary-state read model for the summary bar. */
export interface IssueStateCounts {
  readonly needsYou: number
  readonly running: number
}

/**
 * Derive the summary counts: 「等我拍板」 counts `needs_you` rows with a pending
 * ask; 「在跑」 counts `working` rows or rows whose worker is non-terminal.
 */
export function deriveIssueStateCounts(items: readonly IssueSecondaryStateDto[]): IssueStateCounts {
  let needsYou = 0
  let running = 0
  for (const item of items) {
    if (item.state === 'needs_you' && item.ask !== undefined) needsYou += 1
    if (item.state === 'working' || (item.worker !== undefined && NON_TERMINAL_WORKER_STATUSES.includes(item.worker.status))) {
      running += 1
    }
  }
  return { needsYou, running }
}

/** Rows listed in the 「等我拍板」 panel: any `needs_you` item, ask or not. */
export function deriveNeedsYouItems(items: readonly IssueSecondaryStateDto[]): readonly IssueSecondaryStateDto[] {
  return [...items]
    .filter(item => item.state === 'needs_you')
    .sort((left, right) => right.since - left.since || (right.ask?.askedAt ?? 0) - (left.ask?.askedAt ?? 0))
}

/**
 * Rows listed in the 「在跑」 panel: `working`, `reviewing` (acceptance W3 shows
 * the reviewing row with its chip), or a non-terminal worker. The summary
 * counter stays narrower (contract §2.1): `working` or non-terminal worker.
 */
export function deriveRunningItems(items: readonly IssueSecondaryStateDto[]): readonly IssueSecondaryStateDto[] {
  return [...items]
    .filter(item => item.state === 'working' || item.state === 'reviewing'
      || (item.worker !== undefined && NON_TERMINAL_WORKER_STATUSES.includes(item.worker.status)))
    .sort((left, right) => right.since - left.since)
}
