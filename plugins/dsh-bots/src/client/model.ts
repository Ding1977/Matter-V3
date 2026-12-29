/**
 * Pure presentation helpers for the sidebar Bots group.
 *
 * Everything here is framework-free so the rendering layer stays a thin
 * projection of Host DTOs: no fabricated Bot data, no local copies of Host
 * business state, and deterministic formatting for tests.
 */
import type {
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
  /** Matter issue this run executes, when bound. */
  readonly issueId?: string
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

/** Join worker runs into per-Bot worker rows. */
export function buildWorkersByBot(
  bots: readonly BotSummaryDto[],
  runs: readonly WorkerRunDto[],
): ReadonlyMap<string, readonly WorkerRow[]> {
  const knownBots = new Set(bots.map(bot => bot.id))
  const grouped = new Map<string, WorkerRow[]>()
  for (const run of runs) {
    if (!knownBots.has(run.botId)) continue
    const title = truncateText(run.summary, 400) ?? run.issueId ?? run.workerRunId
    const timeAt = validTimestamp(run.finishedAt)
      ? run.finishedAt
      : validTimestamp(run.startedAt)
        ? run.startedAt
        : validTimestamp(run.updatedAt)
          ? run.updatedAt
          : undefined
    const row: WorkerRow = {
      workerRunId: run.workerRunId,
      ...(run.issueId === undefined ? {} : { issueId: run.issueId }),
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

/** Build the view model from the Host snapshot and worker runs. */
export function buildBotsView(
  snapshot: BotsSnapshotDto | undefined,
  runs: readonly WorkerRunDto[] | undefined,
): BotsView {
  const bots = snapshot?.bots ?? []
  return {
    bots,
    workersByBot: buildWorkersByBot(bots, runs ?? []),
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
      if (row.issueId !== undefined) haystack.push(row.issueId)
    }
    return haystack.some(value => value.toLowerCase().includes(needle))
  })
}

/** Stable React key for a Bot row; ids are Host generated but may be absent in damaged fixtures. */
export function botKey(bot: BotSummaryDto, index: number): string {
  return bot.id !== '' ? bot.id : `bot-${index}`
}

/** Localization key for a worker run status. */
export function workerStatusLabelKey(status: WorkerRunDto['status']): string {
  return `worker.status.${status}`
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

/** Worker runs belonging to one Matter issue, newest first. */
export function workerRunsForIssue(
  runs: readonly WorkerRunDto[] | undefined,
  issueId: string,
): readonly WorkerRunDto[] {
  return (runs ?? []).filter(run => run.issueId === issueId)
}

/** Latest worker run status for one Matter issue, when any run exists. */
export function latestWorkerRun(
  runs: readonly WorkerRunDto[] | undefined,
  issueId: string,
): WorkerRunDto | undefined {
  const matching = workerRunsForIssue(runs, issueId)
  if (matching.length === 0) return undefined
  return matching.reduce((latest, run) => {
    const left = latest.updatedAt ?? latest.finishedAt ?? latest.startedAt ?? Number.NEGATIVE_INFINITY
    const right = run.updatedAt ?? run.finishedAt ?? run.startedAt ?? Number.NEGATIVE_INFINITY
    return right > left ? run : latest
  })
}

/** Known permission-mode preset names → locale keys; unknown values show verbatim. */
const PERMISSION_MODE_KEYS: Readonly<Record<string, string>> = {
  'full-access': 'bots.settings.permission.fullAccess',
  ask: 'bots.settings.permission.ask',
  'accept-edits': 'bots.settings.permission.acceptEdits',
  auto: 'bots.settings.permission.auto',
  'workspace-write': 'bots.settings.permission.workspaceWrite',
  'read-only': 'bots.settings.permission.readOnly',
}

/** Human-readable label for a permission mode; unknown or empty modes return the raw value. */
export function permissionModeLabel(mode: string | undefined, t: Translate): string | undefined {
  if (mode === undefined) return undefined
  const trimmed = mode.trim()
  if (trimmed === '') return undefined
  const key = PERMISSION_MODE_KEYS[trimmed]
  return key === undefined ? trimmed : t(key)
}

/** Whether a host id names the local computer (the DTO omits it or sends `local`). */
export function isLocalHostId(hostId: string | undefined): boolean {
  return hostId === undefined || hostId.trim() === '' || hostId === 'local'
}

/** Row value for the bot's computer: local label or the raw host id. */
export function computerLabel(hostId: string | undefined, t: Translate): string {
  return isLocalHostId(hostId) ? t('bots.settings.computerLocal') : hostId!.trim()
}

/** Combined `agent · model` row value, falling back to whichever part exists or 「默认」. */
export function agentModelLabel(detail: Pick<BotSummaryDto, 'agent' | 'agentPreset' | 'model'> & { readonly launch?: { readonly model?: string } }, t: Translate): string {
  const agent = detail.agent ?? detail.agentPreset
  const model = detail.launch?.model ?? detail.model
  const parts = [agent, model].filter((part): part is string => part !== undefined && part.trim() !== '')
  return parts.length === 0 ? t('bots.settings.default') : parts.join(' · ')
}
