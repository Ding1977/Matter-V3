/**
 * Observable board state for the Bots Board main panel.
 *
 * The store invalidates from the Host `getBoard` Remote only: it tracks the
 * selected Bot filter, cursor pagination, stale refresh errors, and explicit
 * loading/error/unavailable states without fabricating columns or cards.
 */
import type { BotsRemoteApi, RemoteOutcome } from './bots-store.ts'
import {
  appendBoardColumns, boardActivityCount, normalizeBoardColumns,
  type BoardColumnView,
} from './model.ts'
import type { ActivityBoardDto, GetBoardOptionsDto } from '../shared/remote-types.ts'

/** Board page size requested from `getBoard` (bounded 1–200 by the Host). */
export const BOARD_PAGE_SIZE = 50

/** Total activities loaded through pagination before asking the user to filter. */
export const BOARD_LOADED_CAP = 200

/** State exposed to the Bots Board panel. */
export interface BoardState {
  readonly status: 'idle' | 'loading' | 'ready' | 'error' | 'unavailable'
  readonly botId?: string
  readonly columns?: readonly BoardColumnView[]
  readonly total: number
  readonly loaded: number
  readonly nextCursor?: string
  readonly revision?: number
  readonly generatedAt?: number
  /** Initial load failure code when no columns are available. */
  readonly error?: string
  /** Refresh failure code while previous columns remain visible. */
  readonly staleError?: string
  /** Load-more failure code while previous pages remain visible. */
  readonly moreError?: string
  readonly refreshing: boolean
  readonly loadingMore: boolean
}

const INITIAL: BoardState = {
  status: 'idle',
  total: 0,
  loaded: 0,
  refreshing: false,
  loadingMore: false,
}

function codeOf(error: { readonly code?: string } | undefined): string {
  return typeof error?.code === 'string' && error.code !== '' ? error.code : 'load-failed'
}

function fromThrown(error: unknown): RemoteOutcome<never> {
  return { ok: false, error: { code: 'load-failed', message: error instanceof Error ? error.message : String(error) } }
}

/** Observable store for the Bots Board panel. */
export class BoardStore {
  private state: BoardState = INITIAL
  private readonly listeners = new Set<() => void>()
  private api: BotsRemoteApi | undefined
  private requestSeq = 0
  private moreSeq = 0

  /** Read the current immutable board snapshot. */
  getSnapshot = (): BoardState => this.state

  /** Subscribe to board state changes. */
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private set(next: BoardState): void {
    if (next === this.state) return
    this.state = next
    for (const listener of [...this.listeners]) listener()
  }

  /** Attach the live Remote namespace; keeps the current filter when reconnecting. */
  attach(api: BotsRemoteApi): void {
    this.api = api
    if (this.state.status === 'unavailable') {
      const botId = this.state.botId
      this.set({ ...INITIAL, ...(botId === undefined ? {} : { botId }) })
    }
  }

  /** Detach the Remote namespace and clear board data. */
  detach(): void {
    this.api = undefined
    this.requestSeq += 1
    this.moreSeq += 1
    this.set({ ...INITIAL, status: 'unavailable' })
  }

  /** Mark the Remote unavailable while keeping the selected filter. */
  markUnavailable(): void {
    this.api = undefined
    this.requestSeq += 1
    this.moreSeq += 1
    const botId = this.state.botId
    this.set({ ...INITIAL, status: 'unavailable', ...(botId === undefined ? {} : { botId }) })
  }

  private options(cursor?: string): GetBoardOptionsDto {
    const botId = this.state.botId
    return {
      ...(botId === undefined ? {} : { botId }),
      ...(cursor === undefined ? {} : { cursor }),
      limit: BOARD_PAGE_SIZE,
    }
  }

  /**
   * Load the first page for the current filter, or refresh an already loaded
   * board. A refresh failure keeps the last columns and sets `staleError`.
   */
  async refresh(): Promise<void> {
    const api = this.api
    if (api === undefined) {
      this.set({ ...this.state, status: 'unavailable', refreshing: false, loadingMore: false })
      return
    }
    const seq = ++this.requestSeq
    this.moreSeq += 1
    const hasColumns = this.state.columns !== undefined
    this.set({
      ...this.state,
      status: hasColumns ? 'ready' : 'loading',
      refreshing: true,
      loadingMore: false,
      ...(hasColumns ? { staleError: undefined, moreError: undefined } : { error: undefined, staleError: undefined, moreError: undefined }),
    })
    let outcome: RemoteOutcome<ActivityBoardDto>
    try {
      outcome = await api.getBoard(this.options()).catch(fromThrown)
    } catch (error: unknown) {
      outcome = fromThrown(error)
    }
    if (seq !== this.requestSeq) return
    if (!outcome.ok) {
      const code = codeOf(outcome.error)
      if (hasColumns) {
        this.set({ ...this.state, status: 'ready', refreshing: false, staleError: code })
      } else {
        const botId = this.state.botId
        this.set({
          ...INITIAL,
          status: 'error',
          error: code,
          ...(botId === undefined ? {} : { botId }),
        })
      }
      return
    }
    const value = outcome.value
    const columns = normalizeBoardColumns(value.columns)
    const loaded = boardActivityCount(columns)
    this.set({
      status: 'ready',
      ...(this.state.botId === undefined ? {} : { botId: this.state.botId }),
      columns,
      total: value.total,
      loaded,
      ...(value.nextCursor === undefined ? {} : { nextCursor: value.nextCursor }),
      revision: value.revision,
      generatedAt: value.generatedAt,
      refreshing: false,
      loadingMore: false,
    })
  }

  /** Change the Bot filter, clearing old columns and loading the first page. */
  async setBotFilter(botId: string | undefined): Promise<void> {
    const normalized = botId === undefined || botId === '' ? undefined : botId
    if (normalized === this.state.botId) return
    this.requestSeq += 1
    this.moreSeq += 1
    this.set({
      ...INITIAL,
      status: 'loading',
      ...(normalized === undefined ? {} : { botId: normalized }),
      refreshing: true,
    })
    await this.refresh()
  }

  /** Load the next cursor page and append it to the current columns. */
  async loadMore(): Promise<void> {
    const api = this.api
    const cursor = this.state.nextCursor
    if (api === undefined || cursor === undefined || this.state.loadingMore || this.state.loaded >= BOARD_LOADED_CAP) return
    if (this.state.status !== 'ready') return
    const seq = this.requestSeq
    const moreSeq = ++this.moreSeq
    this.set({ ...this.state, loadingMore: true, moreError: undefined })
    let outcome: RemoteOutcome<ActivityBoardDto>
    try {
      outcome = await api.getBoard(this.options(cursor)).catch(fromThrown)
    } catch (error: unknown) {
      outcome = fromThrown(error)
    }
    if (seq !== this.requestSeq || moreSeq !== this.moreSeq) return
    if (!outcome.ok) {
      this.set({ ...this.state, loadingMore: false, moreError: codeOf(outcome.error) })
      return
    }
    const value = outcome.value
    const nextColumns = normalizeBoardColumns(value.columns)
    const merged = appendBoardColumns(this.state.columns ?? [], nextColumns)
    const loaded = boardActivityCount(merged)
    this.set({
      ...this.state,
      status: 'ready',
      columns: merged,
      total: value.total,
      loaded,
      ...(value.nextCursor === undefined ? { nextCursor: undefined } : { nextCursor: value.nextCursor }),
      revision: value.revision,
      generatedAt: value.generatedAt,
      loadingMore: false,
    })
  }
}
