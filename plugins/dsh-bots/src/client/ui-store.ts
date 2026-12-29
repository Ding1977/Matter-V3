/**
 * In-panel raw UI state for the Bots workspace (R2): selected Bot, search
 * query, open dialog, and active tab. Only raw inputs live here; every visible
 * list and count is derived by pure functions so no derived fact is persisted
 * or duplicated from Host DTOs.
 */
import type { BotSummaryDto } from '../shared/remote-types.ts'

/** Panel tabs of the Bots workspace (R5 adds the read-only channel mapping tab). */
export type BotsPanelTab = 'bots' | 'channelLinks'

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
  readonly tab: BotsPanelTab
  /** Embedded Bot Home conversation shown in the panel, when open. */
  readonly chat?: BotsPanelChat
}

/** Initial panel state. */
export const BOTS_UI_INITIAL: BotsUiState = { query: '', createOpen: false, tab: 'bots' }

/** Observable panel store with immutable snapshots. */
export class BotsUiStore {
  private state: BotsUiState = BOTS_UI_INITIAL
  private readonly listeners = new Set<() => void>()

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

  /** Select one Bot in the panel, or clear the selection. */
  selectBot(botId: string | undefined): void {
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

  /** Switch the Bots workspace tab (Bot list vs read-only channel mapping). */
  setTab(tab: BotsPanelTab): void {
    if (tab === this.state.tab) return
    this.set({ ...this.state, tab })
  }

  /** Open the embedded Home conversation for one Bot inside the Bots panel. */
  openChat(botId: string, sessionId: string): void {
    const current = this.state.chat
    if (current !== undefined && current.botId === botId && current.sessionId === sessionId) return
    this.set({ ...this.state, chat: { botId, sessionId } })
  }

  /** Close the embedded conversation and return to the Bot list/detail. */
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

/** Resolve the selected Bot from the current snapshots; missing selection returns undefined. */
export function deriveSelectedBot(bots: readonly BotSummaryDto[], selectedBotId: string | undefined): BotSummaryDto | undefined {
  if (selectedBotId === undefined) return undefined
  return bots.find(bot => bot.id === selectedBotId)
}

/** Derived needs-you count across the visible Bot rows. */
export function deriveNeedsYouTotal(bots: readonly BotSummaryDto[]): number {
  let total = 0
  for (const bot of bots) total += bot.counts?.needsYou ?? 0
  return total
}
