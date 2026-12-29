/**
 * Single-point, deletable UI sample layer for the Bots target-shape review.
 *
 * Active only when BOTH hold (contract §4.1):
 *   1. `localStorage['matter.bots.uiFixture.v1'] === '1'`, and
 *   2. the `dshBots` Remote exposes neither `listIssueStates` nor `answerAsk`.
 *
 * Nothing else in the client reads the switch or the sample values; wiring the
 * real Remote removes this file, the 「样例数据」 badge, and the fixture flag.
 */
import type {
  AnswerAskRequestDto,
  AnswerAskResultDto,
  BotSummaryDto,
  BotsSnapshotDto,
  IssueSecondaryStateDto,
} from '../shared/remote-types.ts'

/** localStorage switch that turns the sample layer on (dev/review only). */
export const FIXTURE_STORAGE_KEY = 'matter.bots.uiFixture.v1'
/** sessionStorage record of asks already answered in the sample layer. */
export const FIXTURE_ANSWERED_KEY = 'matter.bots.uiFixture.answered.v1'
/** sessionStorage flag that ages the first ask (fallback when the app strips the query string). */
export const FIXTURE_AGED_KEY = 'matter.bots.uiFixture.aged.v1'

const HOUR_MS = 3_600_000
const DAY_MS = 86_400_000

/** Minimal storage face shared by localStorage/sessionStorage. */
export interface FixtureStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

function defaultStorage(kind: 'local' | 'session'): FixtureStorage | undefined {
  try {
    const store = kind === 'local' ? globalThis.localStorage : globalThis.sessionStorage
    return store ?? undefined
  } catch {
    return undefined
  }
}

function readSwitch(storage: FixtureStorage | undefined): boolean {
  try {
    return storage?.getItem(FIXTURE_STORAGE_KEY) === '1'
  } catch {
    return false
  }
}

/** Whether the review switch is set in localStorage (first activation condition). */
export function fixtureSwitchOn(storage: FixtureStorage | undefined = defaultStorage('local')): boolean {
  return readSwitch(storage)
}

/** Whether the sample layer is active: switch on AND Remote missing both new methods. */
export function fixtureActive(remote: {
  readonly listIssueStates?: unknown
  readonly answerAsk?: unknown
}, storage: FixtureStorage | undefined = defaultStorage('local')): boolean {
  return readSwitch(storage) && remote.listIssueStates === undefined && remote.answerAsk === undefined
}

/**
 * Ages the first ask to three days for the 「已等 3 天」 state.
 * Reads `?fixtureAged=1` from the current URL (search or hash), then from the
 * original navigation entry (the DSH web token login rewrites `/?token=…` to
 * `/`, dropping the query), then from
 * `sessionStorage['matter.bots.uiFixture.aged.v1'] === '1'` so a reload after
 * login keeps the aged state.
 */
export function fixtureAged(
  session: FixtureStorage | undefined = defaultStorage('session'),
  locationLike: Pick<Location, 'search' | 'hash'> | undefined = typeof window === 'undefined' ? undefined : window.location,
): boolean {
  try {
    const search = locationLike?.search ?? ''
    const hash = locationLike?.hash ?? ''
    if (new URLSearchParams(search).get('fixtureAged') === '1') return true
    const hashParams = hash.startsWith('#') ? hash.slice(1) : hash
    if (new URLSearchParams(hashParams).get('fixtureAged') === '1') return true
  } catch {
    // Location access can be restricted in embedded contexts.
  }
  // The DSH web token login rewrites the URL to `/`, dropping `?fixtureAged=1`;
  // the original navigation entry still keeps the query the page was opened with.
  try {
    const entries = typeof performance === 'undefined' ? undefined : performance.getEntriesByType?.('navigation') as PerformanceNavigationTiming[] | undefined
    const initial = entries?.[0]?.name
    if (typeof initial === 'string' && initial !== '') {
      const url = new URL(initial)
      if (url.searchParams.get('fixtureAged') === '1') return true
      const hashParams = url.hash.startsWith('#') ? url.hash.slice(1) : url.hash
      if (new URLSearchParams(hashParams).get('fixtureAged') === '1') return true
    }
  } catch {
    // Navigation timing is best-effort; storage fallback still applies.
  }
  try {
    return session?.getItem(FIXTURE_AGED_KEY) === '1'
  } catch {
    return false
  }
}

/**
 * Sample Bots: vela (one pending ask + running work), linmo, 验收 Bot (paused).
 * Real Host Bots (when the sandbox has any) are kept first so their live Home
 * conversation still demonstrates the embedded chat; the sample Bots carry no
 * Home session because they do not exist on the Host.
 */
export function fixtureSnapshot(now: number, baseBots: readonly BotSummaryDto[] = []): BotsSnapshotDto {
  const bots: readonly BotSummaryDto[] = [
    ...baseBots,
    {
      id: 'vela',
      name: 'vela',
      lastMessagePreview: '发版清单整理好了，等你拍板',
      lastMessageAt: now - 2 * HOUR_MS,
      counts: { needsYou: 1, waiting: 0, inProgress: 1, total: 2, runningWorkers: 1 },
    },
    {
      id: 'linmo',
      name: 'linmo',
      lastMessagePreview: '没有待办',
      lastMessageAt: now - DAY_MS,
      counts: { needsYou: 0, waiting: 0, inProgress: 0, total: 0, runningWorkers: 0 },
    },
    {
      id: 'qa-bot',
      name: '验收 Bot',
      paused: true,
      lastMessagePreview: '已暂停',
      lastMessageAt: now - 2 * DAY_MS,
      counts: { needsYou: 0, waiting: 0, inProgress: 0, total: 0, runningWorkers: 0 },
    },
  ]
  return { revision: 1, generatedAt: now, bots }
}

/** The four contract sample rows; answered asks are dropped on later reads. */
function sampleStates(now: number, aged: boolean, answered: ReadonlySet<string>): IssueSecondaryStateDto[] {
  const askedAt = aged ? now - 3 * DAY_MS : now - 2 * HOUR_MS
  const pendingAsk = {
    askId: 'a-1',
    question: '发版日期定在周四还是周五？',
    options: [
      { key: 'thu', label: '周四' },
      { key: 'fri', label: '周五' },
    ],
    recommendedKey: 'thu',
    multi: false,
    askFreeText: true,
    askedAt,
    askedBy: 'vela',
  } as const
  const states: IssueSecondaryStateDto[] = [
    {
      issueId: 'ISS-201',
      issueTitle: '整理发版清单',
      botId: 'vela',
      botName: 'vela',
      state: answered.has('a-1') ? 'working' : 'needs_you',
      since: askedAt,
      ...(answered.has('a-1') ? {} : { ask: pendingAsk }),
    },
    {
      issueId: 'ISS-202',
      issueTitle: '修复登录超时',
      botId: 'vela',
      botName: 'vela',
      state: 'working',
      since: now - 10 * 60_000,
      worker: {
        workerRunId: 'wr-1',
        status: 'running',
        startedAt: now - 10 * 60_000,
        prUrl: 'https://github.com/Ding1977/Matter-V3/pull/999',
      },
    },
    {
      issueId: 'ISS-203',
      issueTitle: '等 CI',
      botId: 'linmo',
      botName: 'linmo',
      state: 'waiting',
      since: now - HOUR_MS,
      worker: { workerRunId: 'wr-2', status: 'waiting', startedAt: now - HOUR_MS },
    },
    {
      issueId: 'ISS-204',
      issueTitle: '评审中',
      botId: 'linmo',
      botName: 'linmo',
      state: 'reviewing',
      since: now - 2 * HOUR_MS,
    },
  ]
  return states
}

/** In-memory + sessionStorage sample store so a reload keeps answered asks answered. */
export interface FixtureLayer {
  readonly snapshot: (now: number, baseBots?: readonly BotSummaryDto[]) => BotsSnapshotDto
  readonly listIssueStates: (now: number) => readonly IssueSecondaryStateDto[]
  readonly answerAsk: (request: AnswerAskRequestDto, now: number) => AnswerAskResultDto
}

/**
 * Create the sample layer instance. Never touches the DOM; the caller injects
 * storage and the clock so tests stay deterministic.
 */
export function createFixtureLayer(options: {
  readonly session?: FixtureStorage
  readonly aged?: boolean
} = {}): FixtureLayer {
  const session = options.session ?? defaultStorage('session')
  const aged = options.aged ?? fixtureAged(session)
  const answered = new Set<string>()
  try {
    const raw = session?.getItem(FIXTURE_ANSWERED_KEY)
    if (typeof raw === 'string' && raw !== '') {
      for (const id of JSON.parse(raw) as unknown[]) {
        if (typeof id === 'string') answered.add(id)
      }
    }
  } catch {
    // A corrupt sample record just starts fresh.
  }
  const persist = (): void => {
    try {
      session?.setItem(FIXTURE_ANSWERED_KEY, JSON.stringify([...answered]))
    } catch {
      // Sample persistence is best-effort.
    }
  }
  return {
    snapshot: (now, baseBots) => fixtureSnapshot(now, baseBots),
    listIssueStates: now => sampleStates(now, aged && !answered.has('a-1'), answered),
    answerAsk: (request, now) => {
      if (request.askId !== 'a-1') return { ok: false, code: 'ask-not-found' }
      if (answered.has(request.askId)) return { ok: false, code: 'ask-already-answered' }
      answered.add(request.askId)
      persist()
      return { ok: true, answeredAt: now }
    },
  }
}

/** Direct helpers used by `BotsStore` when the sample layer is active. */
export function fixtureListIssueStates(now: number): readonly IssueSecondaryStateDto[] {
  return createFixtureLayer({ aged: fixtureAged() }).listIssueStates(now)
}
