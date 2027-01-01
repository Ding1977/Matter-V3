/**
 * Per-day JSONL usage log and read-time aggregation.
 *
 * Rows carry metadata, token counts, latency, and a fixed failure code. They
 * never carry the virtual key, Authorization, prompt, or response content.
 * Writes are best-effort and never throw into the request path.
 *
 * @module @matter/llm-gateway/usage
 */

import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { join } from "node:path"

/** Fixed usage failure codes. */
export const USAGE_CODES = [
  "ok",
  "invalid_key",
  "model_not_allowed",
  "model_not_routed",
  "ambiguous_model",
  "not_configured",
  "upstream_unreachable",
  "upstream_auth_failed",
  "rate_limited",
  "upstream_error",
  "client_aborted",
  "other",
] as const

/** One fixed usage failure code. */
export type UsageCode = (typeof USAGE_CODES)[number]

/** Usage log retention in days. */
export const USAGE_RETENTION_DAYS = 30

/** Estimated cost of one call in integer micros (1/1,000,000) of a currency. */
export interface UsageCost {
  readonly currency: string
  readonly amountMicros: number
}

/** One recorded call row. */
export interface UsageRow {
  readonly t: number
  readonly kid: string | null
  readonly agent: string | null
  readonly provider: string | null
  readonly model: string | null
  readonly stream: boolean
  readonly status: number
  readonly code: UsageCode
  readonly detail?: string
  readonly ms: number
  readonly firstByteMs: number | null
  readonly inTok: number | null
  readonly outTok: number | null
  /** Prompt-cache-read tokens included in `inTok`; legacy rows omit it. */
  readonly cacheTok?: number | null
  /** Plan allowance consumed by this call in USD micros, when upstream reports it. */
  readonly allowanceMicros?: number | null
  /** Present only when a configured price book priced the call; legacy rows omit it. */
  readonly cost?: UsageCost
}

/** Input for recording one call. */
export interface UsageRecordInput {
  readonly kid?: string | null
  readonly agent?: string | null
  readonly provider?: string | null
  readonly model?: string | null
  readonly stream?: boolean
  readonly status?: number
  readonly upstreamStatus?: number | null
  /** Explicit failure code chosen by the gateway branch. */
  readonly code?: UsageCode
  readonly detail?: string | null
  readonly errorText?: string | null
  readonly ms?: number
  readonly firstByteMs?: number | null
  readonly inTok?: number | null
  readonly outTok?: number | null
  /** Prompt-cache-read tokens included in `inTok`; null when upstream did not report. */
  readonly cacheTok?: number | null
  /** Plan allowance consumed by this call in USD micros, when upstream reports it. */
  readonly allowanceMicros?: number | null
  /** Cost estimate computed from the configured price book; omitted when unpriced. */
  readonly cost?: UsageCost | null
}

/**
 * Extract prompt-cache-read tokens from OpenAI- or Anthropic-shaped usage.
 * @param usage - upstream usage object.
 * @returns cached token count, or undefined when not reported.
 */
export function cachedTokensOf(usage: unknown): number | undefined {
  if (usage === null || typeof usage !== "object") return undefined
  const record = usage as Record<string, unknown>
  const details = record.prompt_tokens_details ?? record.input_tokens_details
  if (details !== null && typeof details === "object") {
    const cached = (details as Record<string, unknown>).cached_tokens
    if (typeof cached === "number" && Number.isFinite(cached) && cached >= 0) return cached
  }
  const cacheRead = record.cache_read_input_tokens
  if (typeof cacheRead === "number" && Number.isFinite(cacheRead) && cacheRead >= 0) return cacheRead
  return undefined
}

/**
 * Extract plan allowance consumed by one call (OpenCode Go reports it as
 * `usage.opencode.allowance` in USD) and convert it to integer micros.
 * @param usage - upstream usage object.
 * @returns allowance in USD micros, or undefined when not reported.
 */
export function allowanceUsdMicrosOf(usage: unknown): number | undefined {
  if (usage === null || typeof usage !== "object") return undefined
  const opencode = (usage as Record<string, unknown>).opencode
  if (opencode === null || typeof opencode !== "object") return undefined
  const allowance = (opencode as Record<string, unknown>).allowance
  if (typeof allowance !== "number" || !Number.isFinite(allowance) || allowance < 0) return undefined
  return Math.round(allowance * 1_000_000)
}

function normalizeCost(value: UsageCost | null | undefined): UsageCost | undefined {
  if (value === null || value === undefined) return undefined
  if (typeof value.currency !== "string" || value.currency.trim() === "") return undefined
  if (typeof value.amountMicros !== "number" || !Number.isFinite(value.amountMicros) || value.amountMicros < 0) return undefined
  return { currency: value.currency, amountMicros: Math.round(value.amountMicros) }
}

/** Per-aggregate cost totals in micros; `unpriced` counts rows without a usable cost. */
export interface UsageCostTotals {
  readonly costCny: number
  readonly costUsd: number
  readonly unpriced: number
}

interface CostAccumulator {
  costCny: number
  costUsd: number
  unpriced: number
}

function addRowCost(target: CostAccumulator, row: UsageRow): void {
  const raw: unknown = (row as { readonly cost?: unknown }).cost
  if (raw !== null && typeof raw === "object" && !Array.isArray(raw)) {
    const entry = raw as { readonly currency?: unknown; readonly amountMicros?: unknown }
    if (typeof entry.amountMicros === "number" && Number.isFinite(entry.amountMicros) && entry.amountMicros >= 0) {
      if (entry.currency === "CNY") {
        target.costCny += Math.round(entry.amountMicros)
        return
      }
      if (entry.currency === "USD") {
        target.costUsd += Math.round(entry.amountMicros)
        return
      }
    }
  }
  target.unpriced += 1
}

/** Local-timezone `YYYY-MM-DD` day key. */
export function dayKey(ts: number = Date.now()): string {
  const date = new Date(ts)
  const pad = (value: number): string => String(value).padStart(2, "0")
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

function hourKey(ts: number): string {
  const date = new Date(ts)
  const pad = (value: number): string => String(value).padStart(2, "0")
  return `${dayKey(ts)}T${pad(date.getHours())}:00`
}

/** Usage file path for one day. */
export function usagePathForDay(dir: string, day: string): string {
  return join(dir, `gateway-usage-${day}.jsonl`)
}

/**
 * Classify a status/upstream status when the branch did not set an explicit code.
 * @param status - HTTP status written to the client.
 * @param upstreamStatus - upstream HTTP status when one was observed.
 */
export function classifyStatus(status: number, upstreamStatus?: number | null): UsageCode {
  if (upstreamStatus !== undefined && upstreamStatus !== null && upstreamStatus !== 0) {
    if (upstreamStatus === 401 || upstreamStatus === 403) return "upstream_auth_failed"
    if (upstreamStatus === 429) return "rate_limited"
    if (upstreamStatus >= 500) return "upstream_error"
    if (upstreamStatus >= 400) return "upstream_error"
  }
  if (status === 401) return "invalid_key"
  if (status === 403) return "model_not_allowed"
  if (status === 404) return "model_not_routed"
  if (status === 409) return "ambiguous_model"
  if (status === 429) return "rate_limited"
  if (status === 502 || status === 504) return "upstream_unreachable"
  if (status === 503) return "not_configured"
  if (status >= 400) return "other"
  return "ok"
}

function truncateDetail(text: string | null | undefined): string | undefined {
  if (typeof text !== "string") return undefined
  const clean = text.replace(/\s+/g, " ").trim()
  return clean === "" ? undefined : clean.slice(0, 120)
}

/** Delete usage files older than the retention window. Best effort. */
export function pruneOldUsage(dir: string, now: number = Date.now()): void {
  try {
    const cutoff = dayKey(now - USAGE_RETENTION_DAYS * 86_400_000)
    for (const name of readdirSync(dir)) {
      const match = /^gateway-usage-(\d{4}-\d{2}-\d{2})\.jsonl$/.exec(name)
      if (match !== null && match[1] !== undefined && match[1] < cutoff) rmSync(join(dir, name), { force: true })
    }
  } catch {
    // Pruning is best effort.
  }
}

/**
 * Append one call row. Never throws: logging failures must not change a response.
 * @param dir - gateway data directory.
 * @param input - call facts.
 * @param options - clock and sampling override for tests.
 */
export function recordGatewayCall(
  dir: string,
  input: UsageRecordInput,
  options: { readonly now?: () => number; readonly pruneSample?: number } = {},
): void {
  try {
    const ts = (options.now ?? Date.now)()
    const status = Number(input.status ?? 0)
    const code = input.code ?? classifyStatus(status, input.upstreamStatus)
    const detail = truncateDetail(input.detail ?? input.errorText)
    const cost = normalizeCost(input.cost)
    const row: UsageRow = {
      t: ts,
      kid: input.kid ?? null,
      agent: input.agent ?? null,
      provider: input.provider ?? null,
      model: input.model ?? null,
      stream: input.stream === true,
      status,
      code,
      ...(detail === undefined || code === "ok" ? {} : { detail }),
      ms: Math.max(0, Math.round(Number(input.ms ?? 0))),
      firstByteMs: typeof input.firstByteMs === "number" ? Math.max(0, Math.round(input.firstByteMs)) : null,
      inTok: typeof input.inTok === "number" ? input.inTok : null,
      outTok: typeof input.outTok === "number" ? input.outTok : null,
      cacheTok: typeof input.cacheTok === "number" ? input.cacheTok : null,
      allowanceMicros: typeof input.allowanceMicros === "number" ? input.allowanceMicros : null,
      ...(cost === undefined ? {} : { cost }),
    }
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 })
    appendFileSync(usagePathForDay(dir, dayKey(ts)), `${JSON.stringify(row)}\n`, { mode: 0o600 })
    const sample = options.pruneSample ?? 0.02
    if (Math.random() < sample) pruneOldUsage(dir, ts)
  } catch {
    // Usage logging is best effort.
  }
}

/** One day's raw rows; malformed lines are skipped. */
export function readUsageDay(dir: string, day: string): UsageRow[] {
  const path = usagePathForDay(dir, day)
  if (!existsSync(path)) return []
  const rows: UsageRow[] = []
  let text: string
  try {
    text = readFileSync(path, "utf8")
  } catch {
    return []
  }
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue
    try {
      const parsed = JSON.parse(line) as Partial<UsageRow>
      if (parsed !== null && typeof parsed === "object") rows.push(parsed as UsageRow)
    } catch {
      // A torn tail line is skipped.
    }
  }
  return rows
}

/**
 * Sum plan allowance consumption per `provider/model` for the current local month.
 * @param dir - gateway data directory.
 * @param now - current clock milliseconds.
 * @returns map keyed by `provider/model` with USD micros consumed this month.
 */
export function readModelAllowanceUsage(dir: string, now: number): ReadonlyMap<string, number> {
  const totals = new Map<string, number>()
  const cursor = new Date(now)
  cursor.setHours(0, 0, 0, 0)
  cursor.setDate(1)
  const today = new Date(now)
  today.setHours(0, 0, 0, 0)
  while (cursor.getTime() <= today.getTime()) {
    for (const row of readUsageDay(dir, dayKey(cursor.getTime()))) {
      if (row.provider === null || row.model === null || typeof row.allowanceMicros !== "number") continue
      const key = `${row.provider}/${row.model}`
      totals.set(key, (totals.get(key) ?? 0) + row.allowanceMicros)
    }
    cursor.setDate(cursor.getDate() + 1)
  }
  return totals
}

function percentile(sorted: readonly number[], p: number): number | null {
  if (sorted.length === 0) return null
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return sorted[index] ?? null
}

/** Aggregated usage result returned by `/admin/usage`. */
export interface GatewayUsageSummary {
  readonly fromDay: string
  readonly toDay: string
  readonly days: number
  readonly totals: {
    readonly calls: number
    readonly ok: number
    readonly failed: number
    readonly stream: number
    readonly inputTokens: number
    readonly outputTokens: number
    readonly msSum: number
    readonly avgMs: number | null
    readonly p95Ms: number | null
    /** Sum of estimated CNY cost in integer micros; rows without a cost are not counted as zero. */
    readonly costCny: number
    /** Sum of estimated USD cost in integer micros. */
    readonly costUsd: number
    /** Rows without a usable cost (unpriced provider/model, missing tokens, or legacy rows). */
    readonly unpriced: number
  }
  readonly firstByte: { readonly avgMs: number | null; readonly p95Ms: number | null }
  readonly byCode: Readonly<Record<string, number>>
  readonly byProvider: readonly UsageBucket[]
  readonly byModel: readonly UsageBucket[]
  readonly byAgent: readonly UsageBucket[]
  readonly byDay: readonly { readonly day: string; readonly calls: number; readonly ok: number; readonly failed: number }[]
  readonly byHour: readonly { readonly hour: string; readonly calls: number; readonly ok: number; readonly failed: number }[]
}

/** One grouped usage bucket. */
export interface UsageBucket {
  readonly key: string
  readonly calls: number
  readonly ok: number
  readonly failed: number
  readonly inputTokens: number
  readonly outputTokens: number
  readonly avgMs: number | null
  readonly costCny: number
  readonly costUsd: number
  readonly unpriced: number
}

function clampDays(raw: unknown, fallback = 7): number {
  const parsed = Number(raw)
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback
  return Math.max(1, Math.min(90, Math.trunc(parsed)))
}

/**
 * Aggregate recent usage from the daily JSONL files.
 * @param dir - gateway data directory.
 * @param options - day window and clock.
 */
export function readGatewayUsage(
  dir: string,
  options: {
    readonly days?: number
    readonly now?: number
    /** Re-price rows that were recorded without a cost, using the current price books. */
    readonly costOf?: (row: UsageRow) => UsageCost | undefined
  } = {},
): GatewayUsageSummary {
  const days = clampDays(options.days ?? 7)
  const now = options.now ?? Date.now()
  const perDay: { day: string; calls: number; ok: number; failed: number }[] = []
  const rows: UsageRow[] = []
  for (let offset = days - 1; offset >= 0; offset -= 1) {
    const day = dayKey(now - offset * 86_400_000)
    const dayRows = readUsageDay(dir, day)
    perDay.push({
      day,
      calls: dayRows.length,
      ok: dayRows.filter((row) => row.code === "ok").length,
      failed: dayRows.filter((row) => row.code !== "ok").length,
    })
    for (const row of dayRows) {
      if (row.cost !== undefined || options.costOf === undefined) {
        rows.push(row)
        continue
      }
      const cost = options.costOf(row)
      rows.push(cost === undefined ? row : { ...row, cost })
    }
  }
  const hourStart = new Date(now)
  hourStart.setMinutes(0, 0, 0)
  const hourStarts: number[] = []
  for (let offset = 23; offset >= 0; offset -= 1) hourStarts.push(hourStart.getTime() - offset * 3_600_000)
  const hourBuckets = new Map<string, { hour: string; calls: number; ok: number; failed: number }>()
  for (const start of hourStarts) {
    const key = hourKey(start)
    hourBuckets.set(key, { hour: key, calls: 0, ok: 0, failed: 0 })
  }
  const hourDays = new Set(hourStarts.map(start => dayKey(start)))
  for (const day of hourDays) {
    for (const row of readUsageDay(dir, day)) {
      if (typeof row.t !== "number" || !Number.isFinite(row.t)) continue
      const bucket = hourBuckets.get(hourKey(row.t))
      if (bucket === undefined) continue
      bucket.calls += 1
      if (row.code === "ok") bucket.ok += 1
      else bucket.failed += 1
    }
  }
  let ok = 0
  let failed = 0
  let stream = 0
  let inputTokens = 0
  let outputTokens = 0
  let msSum = 0
  const byCode: Record<string, number> = {}
  interface BucketAccumulator {
    calls: number
    ok: number
    failed: number
    inputTokens: number
    outputTokens: number
    msSum: number
    costCny: number
    costUsd: number
    unpriced: number
  }
  const maps: Record<"provider" | "model" | "agent", Map<string, BucketAccumulator>> = {
    provider: new Map(),
    model: new Map(),
    agent: new Map(),
  }
  const bump = (map: Map<string, BucketAccumulator>, key: string | null, row: UsageRow): void => {
    const name = key ?? "(unknown)"
    const entry = map.get(name) ?? { calls: 0, ok: 0, failed: 0, inputTokens: 0, outputTokens: 0, msSum: 0, costCny: 0, costUsd: 0, unpriced: 0 }
    entry.calls += 1
    if (row.code === "ok") entry.ok += 1
    else entry.failed += 1
    entry.inputTokens += typeof row.inTok === "number" ? row.inTok : 0
    entry.outputTokens += typeof row.outTok === "number" ? row.outTok : 0
    entry.msSum += typeof row.ms === "number" ? row.ms : 0
    addRowCost(entry, row)
    map.set(name, entry)
  }
  const latencies: number[] = []
  const firstBytes: number[] = []
  const costTotals: CostAccumulator = { costCny: 0, costUsd: 0, unpriced: 0 }
  for (const row of rows) {
    const rawCode: unknown = (row as { readonly code?: unknown }).code
    const code = typeof rawCode === "string" && rawCode !== "" ? rawCode : "ok"
    if (row.stream === true) stream += 1
    inputTokens += typeof row.inTok === "number" ? row.inTok : 0
    outputTokens += typeof row.outTok === "number" ? row.outTok : 0
    msSum += typeof row.ms === "number" ? row.ms : 0
    if (code === "ok") ok += 1
    else failed += 1
    byCode[code] = (byCode[code] ?? 0) + 1
    addRowCost(costTotals, row)
    bump(maps.provider, row.provider ?? null, row)
    bump(maps.model, row.model ?? null, row)
    bump(maps.agent, row.agent ?? null, row)
    if (typeof row.ms === "number") latencies.push(row.ms)
    if (typeof row.firstByteMs === "number") firstBytes.push(row.firstByteMs)
  }
  const sortedMs = [...latencies].sort((a, b) => a - b)
  const sortedFirst = [...firstBytes].sort((a, b) => a - b)
  const buckets = (map: Map<string, BucketAccumulator>): UsageBucket[] =>
    [...map.entries()]
      .map(([key, value]) => ({
        key,
        calls: value.calls,
        ok: value.ok,
        failed: value.failed,
        inputTokens: value.inputTokens,
        outputTokens: value.outputTokens,
        avgMs: value.calls > 0 ? Math.round(value.msSum / value.calls) : null,
        costCny: value.costCny,
        costUsd: value.costUsd,
        unpriced: value.unpriced,
      }))
      .sort((left, right) => right.calls - left.calls)
  return {
    fromDay: perDay[0]?.day ?? dayKey(now),
    toDay: perDay.at(-1)?.day ?? dayKey(now),
    days,
    totals: {
      calls: rows.length,
      ok,
      failed,
      stream,
      inputTokens,
      outputTokens,
      msSum,
      avgMs: rows.length > 0 ? Math.round(msSum / rows.length) : null,
      p95Ms: percentile(sortedMs, 95),
      costCny: costTotals.costCny,
      costUsd: costTotals.costUsd,
      unpriced: costTotals.unpriced,
    },
    firstByte: {
      avgMs: sortedFirst.length > 0 ? Math.round(sortedFirst.reduce((sum, value) => sum + value, 0) / sortedFirst.length) : null,
      p95Ms: percentile(sortedFirst, 95),
    },
    byCode,
    byProvider: buckets(maps.provider),
    byModel: buckets(maps.model).slice(0, 50),
    byAgent: buckets(maps.agent),
    byDay: perDay,
    byHour: [...hourBuckets.values()],
  }
}

/** Read-only SSE usage tap. Never mutates output and never throws. */
export interface UsageTap {
  push(chunkText: string): void
  result(): {
    readonly inputTokens: number | null
    readonly outputTokens: number | null
    readonly cacheTokens: number | null
    readonly allowanceMicros: number | null
  }
}

/** Create a usage tap for an OpenAI-compatible SSE byte stream. */
export function createUsageTap(): UsageTap {
  let buffer = ""
  const out: { inputTokens: number | null; outputTokens: number | null; cacheTokens: number | null; allowanceMicros: number | null } = {
    inputTokens: null,
    outputTokens: null,
    cacheTokens: null,
    allowanceMicros: null,
  }
  const applyUsage = (raw: unknown): void => {
    if (raw === null || typeof raw !== "object") return
    const usage = raw as Record<string, unknown>
    if (typeof usage.prompt_tokens === "number") out.inputTokens = usage.prompt_tokens
    if (typeof usage.completion_tokens === "number") out.outputTokens = usage.completion_tokens
    const cache = cachedTokensOf(usage)
    if (cache !== undefined) out.cacheTokens = cache
    const allowance = allowanceUsdMicrosOf(usage)
    if (allowance !== undefined) out.allowanceMicros = allowance
  }
  return {
    push(chunkText: string): void {
      try {
        buffer += chunkText
        const lines = buffer.split("\n")
        buffer = lines.pop() ?? ""
        if (buffer.length > 1_000_000) buffer = ""
        for (const line of lines) {
          if (!line.startsWith("data:") || !line.includes('"usage"')) continue
          const payload = line.slice(5).trim()
          if (payload === "" || payload === "[DONE]") continue
          const parsed = JSON.parse(payload) as { usage?: unknown; choices?: { usage?: unknown }[] }
          applyUsage(parsed.usage ?? parsed.choices?.[0]?.usage)
        }
      } catch {
        // Usage extraction never affects forwarding.
      }
    },
    result: () => out,
  }
}
