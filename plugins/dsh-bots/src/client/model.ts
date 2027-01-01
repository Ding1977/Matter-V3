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

/** Auto-dismiss delay shared by the Bots rail and main-panel toasts (ms). */
export const BOTS_TOAST_AUTO_DISMISS_MS = 3200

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

/** Parsed sRGB triplet used for avatar contrast decisions. */
type Rgb = readonly [number, number, number]

const AVATAR_LIGHT_TEXT = 'var(--dsw-static-neutral-bluish-00)'
const AVATAR_DARK_TEXT = 'var(--dsw-static-neutral-bluish-1000)'
const AVATAR_INK: Rgb = [15, 17, 21]
const AVATAR_WHITE: Rgb = [255, 255, 255]

function clampChannel(value: number): number {
  return Math.max(0, Math.min(255, Math.round(value)))
}

function relativeLuminance(rgb: Rgb): number {
  const linear = (channel: number): number => {
    const value = channel / 255
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * linear(rgb[0]) + 0.7152 * linear(rgb[1]) + 0.0722 * linear(rgb[2])
}

function contrastRatio(left: Rgb, right: Rgb): number {
  const a = relativeLuminance(left)
  const b = relativeLuminance(right)
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}

function mixRgb(from: Rgb, to: Rgb, ratio: number): Rgb {
  return [
    clampChannel(from[0] + (to[0] - from[0]) * ratio),
    clampChannel(from[1] + (to[1] - from[1]) * ratio),
    clampChannel(from[2] + (to[2] - from[2]) * ratio),
  ]
}

function hslToRgb(hue: number, saturation: number, lightness: number): Rgb {
  const channel = (offset: number): number => {
    const k = (offset + hue / 30) % 12
    const a = saturation * Math.min(lightness, 1 - lightness)
    return clampChannel((lightness - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))) * 255)
  }
  return [channel(0), channel(8), channel(4)]
}

function parseCssRgb(value: string): Rgb | undefined {
  const hex = /^#([0-9a-f]{3,8})$/i.exec(value.trim())?.[1]
  if (hex !== undefined) {
    const expanded = hex.length <= 4
      ? Array.from(hex).map(char => `${char}${char}`).join('')
      : hex
    return [
      parseInt(expanded.slice(0, 2), 16),
      parseInt(expanded.slice(2, 4), 16),
      parseInt(expanded.slice(4, 6), 16),
    ]
  }
  const rgb = /^rgba?\(\s*([\d.]+%?)[\s,]+([\d.]+%?)[\s,]+([\d.]+%?)/i.exec(value.trim())
  if (rgb !== null) {
    const channel = (part: string | undefined): number => {
      if (part === undefined) return 0
      return part.endsWith('%') ? (Number(part.slice(0, -1)) * 255) / 100 : Number(part)
    }
    const parsed: Rgb = [clampChannel(channel(rgb[1])), clampChannel(channel(rgb[2])), clampChannel(channel(rgb[3]))]
    return parsed.some(Number.isNaN) ? undefined : parsed
  }
  const hsl = /^hsla?\(\s*([\d.]+)(?:deg)?[\s,]+([\d.]+)%[\s,]+([\d.]+)%/i.exec(value.trim())
  if (hsl !== null) {
    const hue = Number(hsl[1])
    const saturation = Number(hsl[2]) / 100
    const lightness = Number(hsl[3]) / 100
    if ([hue, saturation, lightness].some(Number.isNaN)) return undefined
    return hslToRgb(hue, saturation, lightness)
  }
  return undefined
}

/** Inline paint for an explicit Bot avatar color: legible foreground plus an adjusted fill. */
export interface AvatarPaint {
  readonly backgroundColor: string
  readonly color: string
}

/**
 * Pick a readable foreground for an explicit avatar color and nudge the fill when
 * neither white nor ink reaches the 4.5:1 contrast floor (light and dark themes
 * share these static tokens, so the choice does not flip with the theme).
 * @param avatarColor - Host-supplied CSS color (validated through `safeCssColor`).
 * @returns inline style values, or undefined when the color cannot be parsed.
 */
export function avatarPaint(avatarColor: string | undefined): AvatarPaint | undefined {
  const safe = safeCssColor(avatarColor)
  if (safe === undefined) return undefined
  const parsed = parseCssRgb(safe)
  if (parsed === undefined) return undefined
  const useLightText = relativeLuminance(parsed) <= 0.179
  const foreground: Rgb = useLightText ? AVATAR_WHITE : AVATAR_INK
  let background = parsed
  if (contrastRatio(foreground, background) < 4.5) {
    const target: Rgb = useLightText ? [0, 0, 0] : [255, 255, 255]
    for (let step = 1; step <= 100; step += 1) {
      background = mixRgb(parsed, target, step / 100)
      if (contrastRatio(foreground, background) >= 4.5) break
    }
  }
  return {
    backgroundColor: `rgb(${background[0]}, ${background[1]}, ${background[2]})`,
    color: useLightText ? AVATAR_LIGHT_TEXT : AVATAR_DARK_TEXT,
  }
}

/** One lightweight read-only block rendered from a SOUL.md preview. */
export type SoulBlock =
  | { readonly kind: 'heading'; readonly level: 1 | 2 | 3; readonly text: string }
  | { readonly kind: 'paragraph'; readonly text: string }
  | { readonly kind: 'list'; readonly ordered: boolean; readonly items: readonly string[] }

const SOUL_PLACEHOLDER_HEADINGS = new Set(['soul', '灵魂'])

/**
 * Parse a SOUL.md preview into headings, paragraphs, and lists without exposing
 * raw Markdown. Template placeholders (`# Soul`, `# 灵魂`, separators) yield
 * undefined so the page shows its empty state.
 * @param raw - bounded SOUL.md preview from the Host DTO.
 * @returns display blocks, or undefined when the soul is only a template placeholder.
 */
export function parseSoulPreview(raw: string | undefined): readonly SoulBlock[] | undefined {
  if (typeof raw !== 'string') return undefined
  const lines = raw.replace(/\r\n/g, '\n').split('\n')
  const blocks: SoulBlock[] = []
  let paragraph: string[] = []
  let list: { ordered: boolean; items: string[] } | undefined
  const flushParagraph = (): void => {
    if (paragraph.length === 0) return
    blocks.push({ kind: 'paragraph', text: paragraph.join(' ') })
    paragraph = []
  }
  const flushList = (): void => {
    if (list === undefined || list.items.length === 0) {
      list = undefined
      return
    }
    blocks.push({ kind: 'list', ordered: list.ordered, items: list.items })
    list = undefined
  }
  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (line === '') {
      flushParagraph()
      flushList()
      continue
    }
    if (/^(?:[-*_]\s*){3,}$/.test(line) || /^[—–-]+$/.test(line)) {
      flushParagraph()
      flushList()
      continue
    }
    const heading = /^(#{1,6})\s+(.+)$/.exec(line)
    if (heading !== null) {
      flushParagraph()
      flushList()
      const level = Math.min(3, Math.max(1, heading[1]?.length ?? 1)) as 1 | 2 | 3
      blocks.push({ kind: 'heading', level, text: heading[2]?.trim() ?? '' })
      continue
    }
    const bullet = /^[-*•]\s+(.+)$/.exec(line)
    const numbered = /^\d+[.)]\s+(.+)$/.exec(line)
    if (bullet !== null || numbered !== null) {
      flushParagraph()
      const ordered = numbered !== null
      if (list === undefined || list.ordered !== ordered) {
        flushList()
        list = { ordered, items: [] }
      }
      list.items.push((ordered ? numbered?.[1] : bullet?.[1])?.trim() ?? '')
      continue
    }
    flushList()
    paragraph.push(line)
  }
  flushParagraph()
  flushList()
  const meaningful = blocks.filter(block => block.kind === 'list' ? block.items.length > 0 : block.text !== '')
  if (meaningful.length === 0) return undefined
  const onlyPlaceholder = meaningful.every(block =>
    block.kind === 'heading' && SOUL_PLACEHOLDER_HEADINGS.has(block.text.trim().toLowerCase()),
  )
  return onlyPlaceholder ? undefined : meaningful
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
