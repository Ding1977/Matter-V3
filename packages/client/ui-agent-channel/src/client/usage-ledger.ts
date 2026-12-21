/**
 * Display-only projection of the explicit channel usage ledger.
 *
 * Cost exists only when a provider explicitly reported integer micro-USD. A
 * missing or malformed value stays unknown and is excluded from the known-cost
 * total; it is never coerced to zero. Token units and tool calls are reported
 * separately as non-monetary provider quantities and are never summed across
 * sources or converted into money.
 *
 * @module @matter/ui-agent-channel/client/usage-ledger
 */

const MICROS_PER_USD = 1_000_000n

/** One ledger row projected for display; undefined metric means unknown. */
export interface UsageLedgerRow {
  readonly index: number
  readonly handoffId?: string
  readonly attemptCount?: number
  readonly rootRequestMessageId?: string
  readonly tokenUnits?: number
  readonly toolCalls?: number
  readonly costMicros?: number
  readonly source?: string
  readonly recordedAt?: number
}

/** Bounded summary of explicit usage; knownCostMicros is null when no row reported cost. */
export interface UsageSummary {
  readonly totalRecords: number
  readonly rows: readonly UsageLedgerRow[]
  readonly reportedCostRows: number
  readonly unknownCostRows: number
  readonly knownCostMicros: bigint | null
  readonly reportedTokenRows: number
  readonly unknownTokenRows: number
  readonly reportedToolCallRows: number
  readonly unknownToolCallRows: number
}

function nonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
}

function nonEmptyText(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value : undefined
}

/**
 * Format an integer micro-USD amount as an exact USD decimal without floating point.
 * @param micros - non-negative integer micro-USD.
 * @returns exact decimal USD text without a currency symbol.
 */
export function formatMicrosAsUsd(micros: bigint): string {
  if (micros < 0n) throw new RangeError("micros must be non-negative")
  const whole = micros / MICROS_PER_USD
  const fraction = (micros % MICROS_PER_USD).toString().padStart(6, "0").replace(/0+$/, "")
  return fraction === "" ? whole.toString() : `${whole.toString()}.${fraction}`
}

/**
 * Project any GET `usage` value into strict display counts.
 * @param input - `detail.usage`, normally the explicit ledger array.
 * @returns rows and separate known/unknown metric counts.
 */
export function summarizeUsage(input: unknown): UsageSummary {
  const raw: readonly unknown[] = Array.isArray(input) ? input : []
  const rows: UsageLedgerRow[] = []
  let reportedCostRows = 0
  let unknownCostRows = 0
  let knownCostMicros: bigint | null = null
  let reportedTokenRows = 0
  let reportedToolCallRows = 0
  for (const [index, entry] of raw.entries()) {
    const record = entry !== null && typeof entry === "object" ? entry as Record<string, unknown> : {}
    const handoffId = nonEmptyText(record["handoffId"])
    const attemptCount = nonNegativeInteger(record["attemptCount"]) ? record["attemptCount"] : undefined
    const rootRequestMessageId = nonEmptyText(record["rootRequestMessageId"])
    const tokenUnits = nonNegativeInteger(record["tokenUnits"]) ? record["tokenUnits"] : undefined
    const toolCalls = nonNegativeInteger(record["toolCalls"]) ? record["toolCalls"] : undefined
    const costMicros = nonNegativeInteger(record["costMicros"]) ? record["costMicros"] : undefined
    const source = nonEmptyText(record["source"])
    const recordedAt = nonNegativeInteger(record["recordedAt"]) ? record["recordedAt"] : undefined
    rows.push({
      index,
      ...(handoffId === undefined ? {} : { handoffId }),
      ...(attemptCount === undefined ? {} : { attemptCount }),
      ...(rootRequestMessageId === undefined ? {} : { rootRequestMessageId }),
      ...(tokenUnits === undefined ? {} : { tokenUnits }),
      ...(toolCalls === undefined ? {} : { toolCalls }),
      ...(costMicros === undefined ? {} : { costMicros }),
      ...(source === undefined ? {} : { source }),
      ...(recordedAt === undefined ? {} : { recordedAt }),
    })
    if (costMicros === undefined) {
      unknownCostRows += 1
    } else {
      reportedCostRows += 1
      knownCostMicros = (knownCostMicros ?? 0n) + BigInt(costMicros)
    }
    if (tokenUnits !== undefined) reportedTokenRows += 1
    if (toolCalls !== undefined) reportedToolCallRows += 1
  }
  return {
    totalRecords: raw.length,
    rows,
    reportedCostRows,
    unknownCostRows,
    knownCostMicros,
    reportedTokenRows,
    unknownTokenRows: raw.length - reportedTokenRows,
    reportedToolCallRows,
    unknownToolCallRows: raw.length - reportedToolCallRows,
  }
}
