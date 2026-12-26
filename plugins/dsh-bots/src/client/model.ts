/**
 * Pure presentation helpers for the sidebar Bots group.
 *
 * Everything here is framework-free so the rendering layer stays a thin
 * projection of Host DTOs: no fabricated Bot data, no local copies of Host
 * business state, and deterministic formatting for tests.
 */
import type {
  ActivityBoardColumnDto,
  ActivityBoardDto,
  ActivityBlockerDto,
  ActivityExecutionDto,
  ActivityStatus,
  ActivitySummaryDto,
  BotSummaryDto,
  BotsSnapshotDto,
  WorkerRunDto,
} from '../shared/remote-types.ts'

/** Minimal translate face shared by the shell components and pure helpers. */
export type Translate = (key: string, params?: Readonly<Record<string, string | number>>) => string

/** Displayed worker rows per Bot before “show more workers”. */
export const WORKER_DISPLAY_LIMIT = 3

/** Maximum characters shown from a last-message or worker summary. */
export const PREVIEW_MAX_CHARS = 200

/** A worker row joined from `listWorkerRuns` and board activity titles. */
export interface WorkerRow {
  readonly workerRunId: string
  readonly activityId: string
  readonly displayId?: string
  readonly title: string
  readonly status: WorkerRunDto['status']
  readonly sessionId?: string
  readonly timeAt?: number
  readonly adapter: WorkerRunDto['adapter']
}

/** Bots plus the joined read models used by the sidebar group. */
export interface BotsView {
  readonly bots: readonly BotSummaryDto[]
  readonly workersByBot: ReadonlyMap<string, readonly WorkerRow[]>
  readonly activityTitles: ReadonlyMap<string, { readonly title: string; readonly displayId: string }>
}

/** Collapse whitespace and clamp to at most `limit` characters including the ellipsis. */
export function truncateText(value: string | undefined | null, limit = PREVIEW_MAX_CHARS): string | undefined {
  if (typeof value !== 'string') return undefined
  const normalized = value.replace(/\s+/g, ' ').trim()
  if (normalized === '') return undefined
  const chars = Array.from(normalized)
  if (chars.length <= limit) return normalized
  const keep = Math.max(0, limit - 1)
  return `${chars.slice(0, keep).join('')}…`
}

/** Whether a DTO timestamp is usable for relative formatting. */
function validTimestamp(value: number | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

/**
 * Format a compact Orca-style relative time (“现在”, “4分钟”, “21小时”, “2天”).
 * @param now - current clock in epoch milliseconds.
 * @param at - event timestamp, absent when the Host has no timestamp.
 * @param t - locale translator.
 * @returns localized relative label, or undefined for absent timestamps.
 */
export function formatRelativeTime(now: number, at: number | undefined, t: Translate): string | undefined {
  if (!validTimestamp(at)) return undefined
  const diff = Math.max(0, now - at)
  if (diff < 60_000) return t('time.now')
  if (diff < 3_600_000) return t('time.minutes', { count: Math.floor(diff / 60_000) })
  if (diff < 86_400_000) return t('time.hours', { count: Math.floor(diff / 3_600_000) })
  const days = Math.floor(diff / 86_400_000)
  if (days < 30) return t('time.days', { count: days })
  if (days < 365) return t('time.months', { count: Math.floor(days / 30) })
  return t('time.years', { count: Math.floor(days / 365) })
}

/** Avatar initial for a Bot name: first grapheme, uppercased for Latin names. */
export function avatarInitial(name: string): string {
  const first = Array.from(name.trim())[0]
  if (first === undefined) return '?'
  const upper = first.toUpperCase()
  return upper.length <= 2 ? upper : first
}

/** Safe avatar image source accepted from the Host DTO; only web/data/blob URLs pass. */
export function avatarImageSrc(avatar: string | null | undefined): string | undefined {
  if (typeof avatar !== 'string') return undefined
  const value = avatar.trim()
  if (value === '') return undefined
  if (/^(https?:)?\/\//i.test(value) || /^data:image\//i.test(value) || /^blob:/i.test(value)) return value
  return undefined
}

/** Validate an explicit avatar color so DTO text cannot inject CSS declarations. */
export function safeCssColor(value: string | undefined): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (/^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(trimmed)) return trimmed
  if (/^rgba?\(\s*[\d.%\s,/]+\)$/i.test(trimmed)) return trimmed
  if (/^hsla?\(\s*[\d.%\s,/deg]+\)$/i.test(trimmed)) return trimmed
  return undefined
}

/** Stable token tone index for fallback avatar fills. */
export function avatarTone(name: string): number {
  let hash = 0
  for (const char of name) hash = (hash * 31 + char.codePointAt(0)!) >>> 0
  return hash % 5
}

/** The latest message or activity timestamp for a Bot's top-level row. */
export function botRowTime(bot: BotSummaryDto): number | undefined {
  if (validTimestamp(bot.lastMessageAt)) return bot.lastMessageAt
  if (validTimestamp(bot.lastActiveAt)) return bot.lastActiveAt
  return undefined
}

/** The time shown beside the Bot's “main chat” row. */
export function botChatTime(bot: BotSummaryDto): number | undefined {
  if (validTimestamp(bot.lastMessageAt)) return bot.lastMessageAt
  if (validTimestamp(bot.lastActiveAt)) return bot.lastActiveAt
  return undefined
}

/** Join board activities and worker runs into per-Bot worker rows. */
export function buildWorkersByBot(
  bots: readonly BotSummaryDto[],
  runs: readonly WorkerRunDto[],
  activities: readonly ActivitySummaryDto[],
): ReadonlyMap<string, readonly WorkerRow[]> {
  const titles = new Map<string, { title: string; displayId: string }>()
  for (const activity of activities) {
    titles.set(activity.activityId, { title: activity.title, displayId: activity.displayId })
  }
  const knownBots = new Set(bots.map(bot => bot.id))
  const grouped = new Map<string, WorkerRow[]>()
  for (const run of runs) {
    if (!knownBots.has(run.botId)) continue
    const activity = titles.get(run.activityId)
    const title = truncateText(activity?.title, 1_000)
      ?? truncateText(run.summary, 400)
      ?? run.activityId
      ?? run.workerRunId
    const timeAt = validTimestamp(run.finishedAt)
      ? run.finishedAt
      : validTimestamp(run.startedAt)
        ? run.startedAt
        : validTimestamp(run.updatedAt)
          ? run.updatedAt
          : undefined
    const row: WorkerRow = {
      workerRunId: run.workerRunId,
      activityId: run.activityId,
      ...(activity === undefined ? {} : { displayId: activity.displayId }),
      title,
      status: run.status,
      adapter: run.adapter,
      ...(run.sessionId === undefined ? {} : { sessionId: run.sessionId }),
      ...(timeAt === undefined ? {} : { timeAt }),
    }
    const bucket = grouped.get(run.botId) ?? []
    bucket.push(row)
    grouped.set(run.botId, bucket)
  }
  for (const rows of grouped.values()) {
    rows.sort((left, right) => {
      const lt = left.timeAt ?? Number.NEGATIVE_INFINITY
      const rt = right.timeAt ?? Number.NEGATIVE_INFINITY
      if (lt !== rt) return rt - lt
      if (left.workerRunId === right.workerRunId) return 0
      return left.workerRunId < right.workerRunId ? -1 : 1
    })
  }
  return grouped
}

/** Build the view model from the three Host read models. */
export function buildBotsView(
  snapshot: BotsSnapshotDto | undefined,
  board: ActivityBoardDto | undefined,
  runs: readonly WorkerRunDto[] | undefined,
): BotsView {
  const bots = snapshot?.bots ?? []
  const activities: ActivitySummaryDto[] = []
  for (const column of board?.columns ?? []) activities.push(...column.activities)
  const activityTitles = new Map<string, { title: string; displayId: string }>()
  for (const activity of activities) {
    activityTitles.set(activity.activityId, { title: activity.title, displayId: activity.displayId })
  }
  return {
    bots,
    workersByBot: buildWorkersByBot(bots, runs ?? [], activities),
    activityTitles,
  }
}

/** Slice a Bot's worker rows for the current expand/collapse state. */
export function visibleWorkers(
  rows: readonly WorkerRow[],
  showAll: boolean,
  limit = WORKER_DISPLAY_LIMIT,
): { readonly visible: readonly WorkerRow[]; readonly hiddenCount: number } {
  if (showAll || rows.length <= limit) return { visible: rows, hiddenCount: 0 }
  return { visible: rows.slice(0, limit), hiddenCount: rows.length - limit }
}

/**
 * Filter Bots by a free-text query over names, previews, purposes, and worker titles.
 * @param view - joined sidebar view.
 * @param query - raw search text.
 * @returns Bots whose visible fields match, preserving Host snapshot order.
 */
export function filterBots(view: BotsView, query: string): readonly BotSummaryDto[] {
  const needle = query.trim().toLowerCase()
  if (needle === '') return view.bots
  return view.bots.filter((bot) => {
    const haystack: string[] = [bot.name]
    if (bot.purpose !== undefined) haystack.push(bot.purpose)
    const preview = truncateText(bot.lastMessagePreview)
    if (preview !== undefined) haystack.push(preview)
    for (const row of view.workersByBot.get(bot.id) ?? []) {
      haystack.push(row.title)
      if (row.displayId !== undefined) haystack.push(row.displayId)
    }
    return haystack.some(value => value.toLowerCase().includes(needle))
  })
}

/** Stable React key for a Bot row; ids are Host generated but may be absent in damaged fixtures. */
export function botKey(bot: BotSummaryDto, index: number): string {
  return bot.id !== '' ? bot.id : `bot-${index}`
}

/** Canonical board column keys in §8.4 display order. */
export const BOARD_COLUMN_KEYS = [
  'planned',
  'in_progress',
  'waiting',
  'needs_you',
  'in_review',
  'done',
  'archived',
] as const

/** One derived board column key. */
export type BoardColumnKey = (typeof BOARD_COLUMN_KEYS)[number]

/** One canonical board column with its display order and status/blocker descriptor. */
export interface BoardColumnDescriptor {
  readonly key: BoardColumnKey
  readonly status: ActivityStatus
  readonly blocker?: 'human' | 'external'
  readonly labelKey: string
}

/** Canonical descriptors for the seven §8.4 columns. */
export const BOARD_COLUMNS: readonly BoardColumnDescriptor[] = [
  { key: 'planned', status: 'todo', labelKey: 'board.column.planned' },
  { key: 'in_progress', status: 'in_progress', labelKey: 'board.column.in_progress' },
  { key: 'waiting', status: 'in_progress', blocker: 'external', labelKey: 'board.column.waiting' },
  { key: 'needs_you', status: 'in_progress', blocker: 'human', labelKey: 'board.column.needs_you' },
  { key: 'in_review', status: 'in_review', labelKey: 'board.column.in_review' },
  { key: 'done', status: 'done', labelKey: 'board.column.done' },
  { key: 'archived', status: 'canceled', labelKey: 'board.column.archived' },
]

/**
 * Derive the §8.4 board column from main status plus blocker; never persisted.
 * @param status - Activity main status.
 * @param blocker - blocker sub-state or null.
 * @returns canonical board column key.
 */
export function boardColumnOf(status: ActivityStatus, blocker: ActivityBlockerDto | null): BoardColumnKey {
  if (blocker?.kind === 'external') return 'waiting'
  if (blocker?.kind === 'human') return 'needs_you'
  switch (status) {
    case 'backlog':
    case 'todo':
      return 'planned'
    case 'in_progress':
      return 'in_progress'
    case 'in_review':
      return 'in_review'
    case 'done':
      return 'done'
    case 'canceled':
    case 'duplicate':
      return 'archived'
  }
}

/** One normalized board column consumed by the presentation layer. */
export interface BoardColumnView {
  readonly key: BoardColumnKey
  readonly status: ActivityStatus
  readonly blocker?: 'human' | 'external'
  readonly labelKey: string
  readonly activities: readonly ActivitySummaryDto[]
}

/** Count and flatten all activities across normalized columns. */
export function boardActivityCount(columns: readonly BoardColumnView[]): number {
  let count = 0
  for (const column of columns) count += column.activities.length
  return count
}

/**
 * Normalize a board DTO into the canonical seven-column order. Activities are
 * bucketed from their own status + blocker so a stale or malformed column key
 * cannot move an Activity into the wrong lane.
 * @param columns - raw `ActivityBoardDto.columns`.
 * @returns seven columns in §8.4 order, each with derived activities.
 */
export function normalizeBoardColumns(
  columns: readonly ActivityBoardColumnDto[] | undefined,
): readonly BoardColumnView[] {
  const buckets = new Map<BoardColumnKey, ActivitySummaryDto[]>()
  for (const key of BOARD_COLUMN_KEYS) buckets.set(key, [])
  const seen = new Set<string>()
  for (const column of columns ?? []) {
    for (const activity of column.activities ?? []) {
      const dedupeKey = activity.activityId !== '' ? activity.activityId : `${activity.botId}:${activity.displayId}:${activity.title}`
      if (seen.has(dedupeKey)) continue
      seen.add(dedupeKey)
      const key = boardColumnOf(activity.status, activity.blocker)
      buckets.get(key)?.push(activity)
    }
  }
  return BOARD_COLUMNS.map(descriptor => ({
    key: descriptor.key,
    status: descriptor.status,
    ...(descriptor.blocker === undefined ? {} : { blocker: descriptor.blocker }),
    labelKey: descriptor.labelKey,
    activities: buckets.get(descriptor.key) ?? [],
  }))
}

/**
 * Append a later board page into normalized columns; existing order is kept.
 * @param previous - columns accumulated so far.
 * @param next - columns from the next page.
 * @returns columns with both pages' unique activities in order.
 */
export function appendBoardColumns(
  previous: readonly BoardColumnView[],
  next: readonly BoardColumnView[],
): readonly BoardColumnView[] {
  const seen = new Set<string>()
  for (const column of previous) for (const activity of column.activities) seen.add(activity.activityId)
  return BOARD_COLUMNS.map(descriptor => {
    const left = previous.find(column => column.key === descriptor.key)?.activities ?? []
    const right = (next.find(column => column.key === descriptor.key)?.activities ?? [])
      .filter(activity => !seen.has(activity.activityId))
    return {
      key: descriptor.key,
      status: descriptor.status,
      ...(descriptor.blocker === undefined ? {} : { blocker: descriptor.blocker }),
      labelKey: descriptor.labelKey,
      activities: [...left, ...right],
    }
  })
}

/** Clamp execution progress (0..1) and return an integer percentage, or undefined when absent. */
export function progressPercent(progress: number | undefined): number | undefined {
  if (typeof progress !== 'number' || !Number.isFinite(progress)) return undefined
  return Math.round(Math.min(1, Math.max(0, progress)) * 100)
}

/** Localization key for an execution rollup. */
export function executionRollupKey(execution: ActivityExecutionDto | null): string | undefined {
  return execution === null ? undefined : `board.rollup.${execution.rollup}`
}

/** Localization key for a human-readable main status. */
export function activityStatusLabelKey(status: ActivityStatus): string {
  return `activity.status.${status}`
}

/** Localization key for a worker run status. */
export function workerStatusLabelKey(status: WorkerRunDto['status']): string {
  return `worker.status.${status}`
}

/** Localization key for a blocker kind badge. */
export function blockerBadgeLabelKey(blocker: ActivityBlockerDto | null): string | undefined {
  if (blocker === null || blocker === undefined) return undefined
  return blocker.kind === 'human' ? 'board.blockerHuman' : 'board.blockerExternal'
}

/** Total needs-you count across the Bot snapshot. */
export function needsYouCountOf(snapshot: BotsSnapshotDto | undefined): number {
  if (snapshot === undefined) return 0
  let total = 0
  for (const bot of snapshot.bots) total += bot.counts?.needsYou ?? 0
  return total
}

/** Bot name lookup built from the snapshot; missing Bots fall back to the id. */
export function botNameMap(bots: readonly BotSummaryDto[] | undefined): ReadonlyMap<string, string> {
  const map = new Map<string, string>()
  for (const bot of bots ?? []) map.set(bot.id, bot.name)
  return map
}

/** Display a Bot name for a card/detail row, falling back to the Bot id. */
export function botDisplayName(map: ReadonlyMap<string, string>, botId: string): string {
  const name = map.get(botId)
  return name !== undefined && name !== '' ? name : botId
}

/** Worker runs belonging to one Activity, newest first. */
export function workerRunsForActivity(
  runs: readonly WorkerRunDto[] | undefined,
  activityId: string,
): readonly WorkerRunDto[] {
  return (runs ?? []).filter(run => run.activityId === activityId)
}

/** Latest worker run status for one Activity, when any run exists. */
export function latestWorkerRun(
  runs: readonly WorkerRunDto[] | undefined,
  activityId: string,
): WorkerRunDto | undefined {
  const matching = workerRunsForActivity(runs, activityId)
  if (matching.length === 0) return undefined
  return matching.reduce((latest, run) => {
    const left = latest.updatedAt ?? latest.finishedAt ?? latest.startedAt ?? Number.NEGATIVE_INFINITY
    const right = run.updatedAt ?? run.finishedAt ?? run.startedAt ?? Number.NEGATIVE_INFINITY
    return right > left ? run : latest
  })
}
