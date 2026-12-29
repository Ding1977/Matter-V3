/**
 * Client-side data source for the sidebar Bots group and Bots detail block.
 *
 * Bot and WorkerRun read models come from the Host `dshBots` Remote namespace;
 * task/board/Timeline facts live in Matter (ui-matter), not in this store.
 * The store keeps the latest successful read model, never mutates business
 * state, and degrades to explicit loading/empty/error/unavailable states.
 */
import type {
  AnswerAskRequestDto,
  AnswerAskResultDto,
  BotDetailDto,
  BotsChangedEvent,
  BotSummaryDto,
  BotsSnapshotDto,
  ChannelLinkDto,
  CreateBotRequestDto,
  ListWorkerRunsOptionsDto,
  ArchiveBotRequestDto,
  RestoreBotRequestDto,
  IssueSecondaryStateDto,
  UpdateBotRequestDto,
  WorkerRunDto,
} from '../shared/remote-types.ts'
import { buildBotsView, needsYouCountOf, type BotsView } from './model.ts'
import {
  createFixtureLayer,
  fixtureActive,
  fixtureAged,
  fixtureSnapshot,
  type FixtureStorage,
} from './ui-fixture.ts'

/** Structural subset of DSH `RemoteResult` needed by the sidebar reads. */
export type RemoteOutcome<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: { readonly code?: string; readonly message?: string; readonly details?: unknown } }

/** The `dshBots` Remote methods consumed by the sidebar. */
export interface BotsRemoteApi {
  getBotsSnapshot(): Promise<RemoteOutcome<BotsSnapshotDto>>
  listWorkerRuns(options?: ListWorkerRunsOptionsDto): Promise<RemoteOutcome<readonly WorkerRunDto[]>>
  createBot(request: CreateBotRequestDto): Promise<RemoteOutcome<BotSummaryDto>>
  ensureHomeSession(botId: string): Promise<RemoteOutcome<BotDetailDto>>
  getBot?(botId: string): Promise<RemoteOutcome<BotDetailDto>>
  updateBot?(request: UpdateBotRequestDto): Promise<RemoteOutcome<BotDetailDto>>
  archiveBot?(request: ArchiveBotRequestDto): Promise<RemoteOutcome<BotDetailDto>>
  restoreBot?(request: RestoreBotRequestDto): Promise<RemoteOutcome<BotDetailDto>>
  /** R5 channel mapping read model for `ChannelLinkTab` (room ↔ Agent Channel channel). */
  listChannelLinks?(): Promise<RemoteOutcome<readonly ChannelLinkDto[]>>
  /** Task 164 §2.1: issue secondary states (needs-you / running / waiting / reviewing). */
  listIssueStates?(): Promise<RemoteOutcome<readonly IssueSecondaryStateDto[]>>
  /** Task 164 §2.2: owner-only answer write for a pending ask. */
  answerAsk?(request: AnswerAskRequestDto): Promise<RemoteOutcome<AnswerAskResultDto>>
  /**
   * Optional owner-only change stream. The first frame is the current revision
   * baseline, followed by every Host `dshBots/changed` notification.
   */
  subscribeChanges?(signal?: AbortSignal): AsyncIterable<BotsChangedEvent>
}

/** One transient notification raised from Host-derived read models. */
export interface BotsNotice {
  readonly seq: number
  readonly kind: 'needs-you'
  readonly count: number
}

/** Observable snapshot exposed to slot components as the `bots` hook source. */
export interface BotsStoreState {
  readonly status: 'idle' | 'loading' | 'ready' | 'error' | 'unavailable'
  readonly snapshot?: BotsSnapshotDto
  readonly workerRuns: readonly WorkerRunDto[]
  /** R5 read-only room↔channel mapping loaded through `listChannelLinks`. */
  readonly channelLinks?: readonly ChannelLinkDto[]
  readonly channelLinksStatus?: 'idle' | 'loading' | 'ready' | 'unavailable' | 'error'
  readonly channelLinksError?: string
  /** Stable failure code such as `remote-unavailable` or the Host code. */
  readonly error?: string
  readonly refreshing: boolean
  /** Epoch ms of the latest successful snapshot read. */
  readonly updatedAt?: number
  /** Latest blocking-question notification derived from snapshot needs-you counts. */
  readonly notice?: BotsNotice
  /** Secondary issue states read through `listIssueStates` (empty before wiring). */
  readonly issueStates?: readonly IssueSecondaryStateDto[]
  readonly issueStatesStatus?: 'idle' | 'loading' | 'ready' | 'error' | 'unavailable'
  readonly issueStatesError?: string
  readonly issueStatesUpdatedAt?: number
  /** True while the deletable sample layer answers reads (review switch + unwired Remote). */
  readonly fixtureActive?: boolean
}

const INITIAL: BotsStoreState = {
  status: 'idle',
  workerRuns: [],
  channelLinks: [],
  channelLinksStatus: 'idle',
  refreshing: false,
  issueStates: [],
  issueStatesStatus: 'idle',
}

function errorCodeOf(error: { readonly code?: string; readonly message?: string } | undefined): string {
  const code = error?.code
  return typeof code === 'string' && code !== '' ? code : 'load-failed'
}

function fromThrown(error: unknown): RemoteOutcome<never> {
  const message = error instanceof Error ? error.message : String(error)
  return { ok: false, error: { code: 'load-failed', message } }
}

/** Request id helper for `createBot` idempotency. */
export function newRequestId(): string {
  const cryptoApi = globalThis.crypto as { randomUUID?: () => string } | undefined
  if (typeof cryptoApi?.randomUUID === 'function') return `req_${cryptoApi.randomUUID()}`
  return `req_${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`
}

/** Observable store behind the Bots group. */
export class BotsStore {
  private state: BotsStoreState = INITIAL
  private readonly listeners = new Set<() => void>()
  private api: BotsRemoteApi | undefined
  private requestSeq = 0
  private issueStatesSeq = 0
  private noticeSeq = 0
  private disposed = false

  /**
   * @param options.clock - injectable wall clock for deterministic tests.
   * @param options.now - alias kept as a plain function override.
   */
  constructor(private readonly options: {
    readonly now?: () => number
    /** Injectable storage faces for the deletable sample layer (tests). */
    readonly localStorage?: FixtureStorage
    readonly sessionStorage?: FixtureStorage
    /** Injectable `?fixtureAged=1` probe for the deletable sample layer (tests). */
    readonly fixtureAged?: () => boolean
  } = {}) {}

  private fixtureAgedNow(): boolean {
    return this.options.fixtureAged?.() ?? fixtureAged()
  }

  /** Whether the sample layer is active for this attached Remote. */
  private fixtureFor(api: BotsRemoteApi): boolean {
    return fixtureActive(api, this.options.localStorage)
  }

  /** Read the current immutable snapshot. */
  getSnapshot = (): BotsStoreState => this.state

  /** Subscribe to snapshot changes; returns the unsubscribe callback. */
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /** Derived view model consumed by the renderer. */
  view(): BotsView {
    return buildBotsView(this.state.snapshot, this.state.workerRuns)
  }

  private set(next: BotsStoreState): void {
    if (next === this.state) return
    this.state = next
    for (const listener of [...this.listeners]) listener()
  }

  /** The Remote namespace is mounted and ready for reads. */
  attach(api: BotsRemoteApi): void {
    if (this.disposed) return
    this.api = api
    const fixture = this.fixtureFor(api)
    if (this.state.snapshot === undefined) {
      this.set({ ...this.state, status: 'loading', error: undefined, refreshing: true, fixtureActive: fixture })
    } else if (this.state.fixtureActive !== fixture) {
      this.set({ ...this.state, fixtureActive: fixture })
    }
    void this.refresh()
  }

  /** The Remote namespace went away (disconnect, unmount, unavailable service). */
  detach(): void {
    this.api = undefined
    this.requestSeq += 1
    this.issueStatesSeq += 1
    this.set({ ...INITIAL, status: 'unavailable' })
  }

  /** Mark the Remote as unavailable without clearing a visible error reason. */
  markUnavailable(): void {
    this.api = undefined
    this.requestSeq += 1
    this.issueStatesSeq += 1
    this.set({ ...INITIAL, status: 'unavailable' })
  }

  /** Polling/effects are torn down; further reads are ignored. */
  dispose(): void {
    this.disposed = true
    this.api = undefined
    this.requestSeq += 1
    this.listeners.clear()
  }

  /**
   * Re-read the Bot snapshot and worker runs. The snapshot is required;
   * worker reads degrade independently (an empty list on failure).
   */
  async refresh(): Promise<void> {
    const api = this.api
    if (api === undefined || this.disposed) return
    const seq = ++this.requestSeq
    if (!this.state.refreshing) this.set({ ...this.state, refreshing: true })
    const stale = this.state.snapshot !== undefined
    let snapshotOutcome: RemoteOutcome<BotsSnapshotDto>
    let runsOutcome: RemoteOutcome<readonly WorkerRunDto[]> | undefined
    let linksOutcome: RemoteOutcome<readonly ChannelLinkDto[]> | undefined
    const fixture = this.fixtureFor(api)
    try {
      const [snapshot, runs, links] = await Promise.all([
        fixture
          ? api.getBotsSnapshot().catch(() => undefined).then((base) => {
            const baseBots = base?.ok === true ? base.value.bots : []
            return { ok: true as const, value: fixtureSnapshot(this.now(), baseBots) }
          })
          : api.getBotsSnapshot().catch(fromThrown),
        fixture ? Promise.resolve({ ok: true as const, value: [] as readonly WorkerRunDto[] }) : api.listWorkerRuns({}).catch(fromThrown),
        typeof api.listChannelLinks === 'function'
          ? api.listChannelLinks().catch(fromThrown)
          : Promise.resolve(undefined),
      ])
      snapshotOutcome = snapshot as RemoteOutcome<BotsSnapshotDto>
      runsOutcome = runs as RemoteOutcome<readonly WorkerRunDto[]>
      linksOutcome = links as RemoteOutcome<readonly ChannelLinkDto[]> | undefined
    } catch (error: unknown) {
      snapshotOutcome = fromThrown(error)
    }
    if (this.disposed || this.api !== api || seq !== this.requestSeq) return
    if (!snapshotOutcome.ok) {
      this.set({
        ...this.state,
        status: 'error',
        error: errorCodeOf(snapshotOutcome.error),
        refreshing: false,
        ...(stale ? {} : { snapshot: undefined }),
      })
      return
    }
    const workerRuns = runsOutcome?.ok === true ? runsOutcome.value : []
    const previousNeedsYou = needsYouCountOf(this.state.snapshot)
    const nextNeedsYou = needsYouCountOf(snapshotOutcome.value)
    const notice = nextNeedsYou > previousNeedsYou
      ? { seq: ++this.noticeSeq, kind: 'needs-you' as const, count: nextNeedsYou }
      : this.state.notice
    const channelLinks = linksOutcome?.ok === true
      ? linksOutcome.value
      : (this.state.channelLinks ?? [])
    const channelLinksStatus = linksOutcome === undefined
      ? (this.state.channelLinksStatus ?? 'idle')
      : linksOutcome.ok
        ? 'ready'
        : 'error'
    const updatedAt = this.now()
    this.set({
      status: 'ready',
      snapshot: snapshotOutcome.value,
      workerRuns,
      channelLinks,
      channelLinksStatus,
      ...(linksOutcome !== undefined && !linksOutcome.ok ? { channelLinksError: errorCodeOf(linksOutcome.error) } : {}),
      refreshing: false,
      updatedAt,
      fixtureActive: fixture,
      ...(notice === undefined ? {} : { notice }),
    })
    await this.refreshIssueStates()
  }

  private now(): number {
    return this.options.now?.() ?? Date.now()
  }

  /**
   * Read secondary issue states (`dshBots/listIssueStates`). When the Remote
   * lacks the method this never errors: the sample layer answers only when
   * its review switch is on, otherwise the list stays empty.
   */
  async refreshIssueStates(): Promise<void> {
    const api = this.api
    if (api === undefined || this.disposed) return
    const fixture = this.fixtureFor(api)
    if (fixture) {
      const layer = createFixtureLayer({
        ...(this.options.sessionStorage === undefined ? {} : { session: this.options.sessionStorage }),
        aged: this.fixtureAgedNow(),
      })
      this.set({
        ...this.state,
        issueStates: layer.listIssueStates(this.now()),
        issueStatesStatus: 'ready',
        issueStatesError: undefined,
        issueStatesUpdatedAt: this.now(),
        fixtureActive: true,
      })
      return
    }
    if (typeof api.listIssueStates !== 'function') {
      this.set({
        ...this.state,
        issueStates: [],
        issueStatesStatus: 'idle',
        issueStatesError: undefined,
        issueStatesUpdatedAt: this.now(),
        fixtureActive: false,
      })
      return
    }
    const seq = ++this.issueStatesSeq
    this.set({ ...this.state, issueStatesStatus: 'loading' })
    let outcome: RemoteOutcome<readonly IssueSecondaryStateDto[]>
    try {
      outcome = await api.listIssueStates().catch(fromThrown)
    } catch (error: unknown) {
      outcome = fromThrown(error)
    }
    if (this.disposed || this.api !== api || seq !== this.issueStatesSeq) return
    if (outcome.ok) {
      this.set({
        ...this.state,
        issueStates: outcome.value,
        issueStatesStatus: 'ready',
        issueStatesError: undefined,
        issueStatesUpdatedAt: this.now(),
        fixtureActive: false,
      })
      return
    }
    this.set({
      ...this.state,
      issueStatesStatus: 'error',
      issueStatesError: errorCodeOf(outcome.error),
      issueStatesUpdatedAt: this.now(),
      fixtureActive: false,
    })
  }

  /** Answer a pending ask through the Remote or the deletable sample layer. */
  async answerAsk(request: AnswerAskRequestDto): Promise<RemoteOutcome<AnswerAskResultDto>> {
    const api = this.api
    if (api === undefined || this.disposed) return { ok: false, error: { code: 'remote-unavailable' } }
    if (this.fixtureFor(api)) {
      const layer = createFixtureLayer({
        ...(this.options.sessionStorage === undefined ? {} : { session: this.options.sessionStorage }),
        aged: this.fixtureAgedNow(),
      })
      const value = layer.answerAsk(request, this.now())
      if (value.ok) await this.refreshIssueStates()
      return { ok: true, value }
    }
    if (typeof api.answerAsk !== 'function') {
      return { ok: false, error: { code: 'remote-unavailable' } }
    }
    const outcome = await this.invoke(api => api.answerAsk?.(request))
    if (outcome.ok && outcome.value.ok) await this.refreshIssueStates()
    return outcome
  }

  private unavailable<T>(): RemoteOutcome<T> {
    return { ok: false, error: { code: 'remote-unavailable' } }
  }

  private async invoke<T>(
    operation: (api: BotsRemoteApi) => Promise<RemoteOutcome<T>> | undefined,
  ): Promise<RemoteOutcome<T>> {
    const api = this.api
    if (api === undefined || this.disposed) return this.unavailable()
    try {
      const call = operation(api)
      if (call === undefined) return this.unavailable()
      return await call.catch(fromThrown)
    } catch (error: unknown) {
      return fromThrown(error)
    }
  }

  /** Read one Bot detail through the Host Remote. */
  async fetchBotDetail(botId: string): Promise<RemoteOutcome<BotDetailDto>> {
    return await this.invoke(api => typeof api.getBot === 'function' ? api.getBot(botId) : undefined)
  }

  /** Read WorkerRuns filtered by Bot, Matter issue, or WorkerRun. */
  async listWorkerRuns(options?: ListWorkerRunsOptionsDto): Promise<RemoteOutcome<readonly WorkerRunDto[]>> {
    return await this.invoke(api => api.listWorkerRuns(options ?? {}))
  }

  /** Update one Bot's editable settings; refresh snapshots after a successful write. */
  async updateBot(request: UpdateBotRequestDto): Promise<RemoteOutcome<BotDetailDto>> {
    const outcome = await this.invoke(api => typeof api.updateBot === 'function' ? api.updateBot(request) : undefined)
    if (outcome.ok) await this.refresh()
    return outcome
  }

  /** Create a Bot through the Host Remote, then refresh the snapshot. */
  async createBot(name: string, folder?: string): Promise<RemoteOutcome<BotSummaryDto>> {
    const api = this.api
    if (api === undefined) return { ok: false, error: { code: 'remote-unavailable' } }
    const trimmedFolder = typeof folder === 'string' ? folder.trim() : ''
    const request: CreateBotRequestDto = {
      requestId: newRequestId(),
      name,
      ...(trimmedFolder === '' ? {} : { folder: trimmedFolder }),
    }
    let outcome: RemoteOutcome<BotSummaryDto>
    try {
      outcome = await api.createBot(request).catch(fromThrown)
    } catch (error: unknown) {
      outcome = fromThrown(error)
    }
    if (outcome.ok) await this.refresh()
    return outcome
  }

  /** Archive one Bot (owner-only, expectedRev); refresh snapshots after success. */
  async archiveBot(request: ArchiveBotRequestDto): Promise<RemoteOutcome<BotDetailDto>> {
    const outcome = await this.invoke(api => typeof api.archiveBot === 'function' ? api.archiveBot(request) : undefined)
    if (outcome.ok) await this.refresh()
    return outcome
  }

  /** Restore one archived Bot (owner-only, expectedRev); refresh snapshots after success. */
  async restoreBot(request: RestoreBotRequestDto): Promise<RemoteOutcome<BotDetailDto>> {
    const outcome = await this.invoke(api => typeof api.restoreBot === 'function' ? api.restoreBot(request) : undefined)
    if (outcome.ok) await this.refresh()
    return outcome
  }

  /** Repair/read the Bot Home Session before opening it. */
  async ensureHomeSession(botId: string): Promise<RemoteOutcome<BotDetailDto>> {
    const api = this.api
    if (api === undefined) return { ok: false, error: { code: 'remote-unavailable' } }
    try {
      return await api.ensureHomeSession(botId).catch(fromThrown)
    } catch (error: unknown) {
      return fromThrown(error)
    }
  }
}

/** Minimal DOM faces for the refresh listeners so tests can use plain event targets. */
export interface RefreshLoopEnv {
  readonly window: Pick<Window, 'addEventListener' | 'removeEventListener'>
  readonly document: Pick<Document, 'addEventListener' | 'removeEventListener'> & { readonly visibilityState?: DocumentVisibilityState }
  readonly setTimeout?: typeof setTimeout
  readonly clearTimeout?: typeof clearTimeout
}

/**
 * Refresh on focus, visibility, and online events only — R2 removed the 30s
 * `setInterval` poll; change streams (`subscribeChanges`) carry live updates.
 * @param store - live Bots store.
 * @param env - window/document and timer sources (defaults to globals).
 * @returns disposer removing all listeners and pending debounce.
 */
export function startRefreshLoop(
  store: Pick<BotsStore, 'refresh'>,
  env: RefreshLoopEnv,
): () => void {
  const setT = env.setTimeout ?? setTimeout
  const clearT = env.clearTimeout ?? clearTimeout
  let disposed = false
  let debounce: ReturnType<typeof setTimeout> | undefined

  const schedule = (delay: number): void => {
    if (disposed) return
    if (debounce !== undefined) clearT(debounce)
    debounce = setT(() => {
      debounce = undefined
      if (disposed) return
      if (env.document.visibilityState === 'hidden') return
      void store.refresh()
    }, delay)
  }
  const onFocus = (): void => { schedule(0) }
  const onVisible = (): void => { if (env.document.visibilityState !== 'hidden') schedule(0) }
  const onOnline = (): void => { schedule(0) }

  env.window.addEventListener('focus', onFocus)
  env.window.addEventListener('online', onOnline)
  env.document.addEventListener('visibilitychange', onVisible)

  return () => {
    disposed = true
    if (debounce !== undefined) clearT(debounce)
    debounce = undefined
    env.window.removeEventListener('focus', onFocus)
    env.window.removeEventListener('online', onOnline)
    env.document.removeEventListener('visibilitychange', onVisible)
  }
}
