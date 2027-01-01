/**
 * Pure projections and formatters for the model gateway panel.
 *
 * Every gateway admin response is normalized here so the React view only renders
 * strings, numbers and booleans. No function in this module performs I/O or
 * touches browser storage.
 *
 * @module @matter/ui-gateway/client/view-model
 */

/** Dictionary lookup used by the panel. */
export type Translate = (key: string, vars?: Readonly<Record<string, unknown>>) => string

/** One provider row normalized from `/admin/overview` or `/admin/providers`. */
export interface ProviderView {
  readonly provider: string
  readonly displayName: string
  readonly kind: string
  readonly enabled: boolean
  readonly modelCount: number
  readonly availableCount: number
  readonly credential: "ready" | "missing"
  readonly credentialSource?: string
  readonly credentialReason?: string
  readonly stale: boolean
  readonly lastError?: string
  readonly lastSyncedAt?: string
  readonly baseURL: string | null
  readonly apiKeyEnv: readonly string[]
}

/** Price summary parsed from `/admin/models` commercial facts. */
export interface ModelPriceView {
  readonly currency: string
  readonly unit?: string
  readonly input: number
  readonly output: number
  readonly cacheRead?: number
  readonly cacheWrite?: number
  readonly source: string
  readonly verifiedAt?: string
  readonly windows?: readonly { readonly label: string; readonly multiplier?: number }[]
  readonly tiers?: readonly { readonly label: string; readonly input: number; readonly output: number; readonly cacheRead?: number }[]
}

/** Offer facts parsed from `/admin/models` commercial facts. */
export interface ModelOfferView {
  readonly featured?: boolean
  readonly beta?: boolean
  readonly free?: boolean
  readonly expiresAt?: string
  readonly tokenPass?: boolean
  readonly minimumPlan?: string
  readonly notice?: string
  readonly zdr?: boolean
  readonly planLimits?: Readonly<Record<string, number>>
  readonly planUnit?: string
  readonly peakWindows?: readonly { readonly label: string; readonly multiplier: number }[]
  readonly listPriceMultiplier?: number
}

/** Commercial summary shown next to a model. */
export interface ModelCommercialView {
  readonly price?: ModelPriceView
  readonly offer?: ModelOfferView
  readonly allowanceUsedMicros?: number
}

/** One model row normalized from `/admin/overview` or `/admin/models`. */
export interface ModelView {
  readonly id: string
  readonly provider: string
  readonly model: string
  readonly name: string
  readonly displayName: string
  readonly hidden: boolean
  readonly blocked: boolean
  readonly alias?: string
  readonly served: boolean
  readonly selectable: boolean
  readonly providerEnabled: boolean
  readonly inCatalog: boolean
  readonly status?: string
  readonly contextWindow?: number
  readonly maxTokens?: number
  readonly input?: readonly string[]
  /** Whether the model exposes reasoning depth variants. */
  readonly reasoning: boolean
  /** Reasoning effort ids in upstream order. */
  readonly reasoningEfforts?: readonly string[]
  /** Whether upstream declares tool-call support. */
  readonly toolCall?: boolean
  /** Commercial facts: price, plan limits, multipliers, promotions. */
  readonly commercial?: ModelCommercialView
}

/** One provider group of models. */
export interface ModelGroupView {
  readonly provider: string
  readonly displayName: string
  readonly models: readonly ModelView[]
}

/** One virtual key row normalized from `/admin/keys`. */
export interface KeyView {
  readonly id: string
  readonly agent: string
  readonly label: string
  readonly allow: readonly string[]
  readonly keyHint: string
  readonly createdAt: string
  readonly revokedAt?: string
  readonly revoked: boolean
}

/** One grouped usage bucket. */
export interface UsageBucketView {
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

/** One day row used by the by-day chart. */
export interface UsageDayView {
  readonly day: string
  readonly calls: number
  readonly ok: number
  readonly failed: number
}

/** One hour row used by the by-hour chart. */
export interface UsageHourView {
  readonly hour: string
  readonly calls: number
  readonly ok: number
  readonly failed: number
}

/** Aggregated usage view for one day window. */
export interface UsageView {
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
    readonly avgMs: number | null
    readonly p95Ms: number | null
    readonly costCny: number
    readonly costUsd: number
    readonly unpriced: number
  }
  readonly firstByte: { readonly avgMs: number | null; readonly p95Ms: number | null }
  readonly byCode: readonly { readonly code: string; readonly calls: number }[]
  readonly byProvider: readonly UsageBucketView[]
  readonly byModel: readonly UsageBucketView[]
  readonly byAgent: readonly UsageBucketView[]
  readonly byDay: readonly UsageDayView[]
  readonly byHour: readonly UsageHourView[]
}

/** Cost attributed to one provider, in integer CNY micros. */
export interface ActualProviderCost {
  readonly amount: number
  readonly unpriced: number
  readonly included: boolean
  /** Official provider-reported API spend (real bill). */
  readonly reported: boolean
  /** Model-price estimate; never part of the actual total. */
  readonly estimated: boolean
}

/** Actual paid cost: purchased plans prorated by day, shown in CNY micros. */
export interface ActualCostView {
  /** Prorated plan fees. */
  readonly plan: number
  /** Official provider-reported API usage; reference only, not added to totals. */
  readonly api: number
  /** Model-price estimates; reference only, never added into totals. */
  readonly estimate: number
  /** Real cost paid: prorated plan fees only. */
  readonly total: number
  readonly unpricedApi: number
  readonly byProvider: Readonly<Record<string, ActualProviderCost>>
}

/** Provider-reported spend window normalized for display. */
export interface BalanceSpendView {
  readonly days: number
  readonly currency: string
  readonly amount: number
  readonly scope: string
}

/** One balance window normalized for display. */
export interface BalanceWindowView {
  readonly id: string
  readonly label: string
  readonly unit: string
  readonly currency?: string
  readonly remaining?: number
  readonly total?: number
  readonly used?: number
  readonly resetsAt?: string
}

/** Plan/subscription facts normalized for display. */
export interface BalancePlanView {
  readonly name?: string
  readonly amount?: number
  readonly currency?: string
  readonly interval?: string
  readonly status?: string
  readonly subscribedAt?: string
  readonly renewsAt?: string
}

/** One provider balance row. */
export interface BalanceRowView {
  readonly provider: string
  readonly displayName: string
  readonly billingMode?: string
  readonly plan?: BalancePlanView
  readonly available: boolean
  readonly currency?: string
  readonly remaining?: number
  readonly total?: number
  readonly used?: number
  readonly resetsAt?: string
  readonly spend?: readonly BalanceSpendView[]
  readonly reason?: string
  readonly error?: string
  readonly windows: readonly BalanceWindowView[]
}

/** USD→CNY conversion rate supplied with the balance summary. */
export interface BalanceFxView {
  readonly from: string
  readonly to: string
  readonly rate: number
}

/** Balance summary view with its read timestamp. */
export interface BalanceView {
  readonly checkedAt: string
  readonly providers: readonly BalanceRowView[]
  readonly fx?: BalanceFxView
}

/** Cost summary inside `/admin/overview`. */
export interface CostView {
  readonly days: number
  readonly fromDay: string
  readonly toDay: string
  readonly costCny: number
  readonly costUsd: number
  readonly unpriced: number
}

/** Full overview projection used by the panel. */
export interface OverviewView {
  readonly generatedAt: string
  readonly providers: readonly ProviderView[]
  readonly models: readonly ModelView[]
  readonly modelGroups: readonly ModelGroupView[]
  readonly keys: readonly KeyView[]
  readonly enabledProviderCount: number
  readonly activeKeyCount: number
  readonly cost: CostView
  readonly usage: UsageView
  readonly balance: BalanceView
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function recordOf(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {}
}

function textOf(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback
}

function timestampTextOf(value: unknown): string {
  if (typeof value === "number" && Number.isFinite(value)) {
    const date = new Date(value)
    return Number.isNaN(date.getTime()) ? "" : date.toISOString()
  }
  return textOf(value).trim()
}

function numberOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback
}

function numberOrUndefined(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined
}

function booleanOr(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback
}

function arrayOf(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : []
}

function stringArray(value: unknown): readonly string[] {
  return arrayOf(value).filter((entry): entry is string => typeof entry === "string")
}

/**
 * Normalize one provider row.
 * @param raw - gateway provider entry.
 * @returns provider view model.
 */
export function toProviderView(raw: unknown): ProviderView {
  const row = recordOf(raw)
  const provider = textOf(row.provider, "unknown")
  const displayName = textOf(row.displayName, provider)
  const credential = row.credential === "ready" ? "ready" : "missing"
  const credentialSource = textOf(row.credentialSource).trim()
  const credentialReason = textOf(row.credentialReason).trim()
  const lastError = textOf(row.lastError).trim()
  const lastSyncedAt = textOf(row.lastSyncedAt).trim()
  const baseURL = typeof row.baseURL === "string" && row.baseURL.trim() !== "" ? row.baseURL : null
  return {
    provider,
    displayName,
    kind: textOf(row.kind, "openai"),
    enabled: booleanOr(row.enabled, true),
    modelCount: Math.max(0, Math.round(numberOr(row.modelCount, 0))),
    availableCount: Math.max(0, Math.round(numberOr(row.availableCount, 0))),
    credential,
    ...(credentialSource === "" ? {} : { credentialSource }),
    ...(credentialReason === "" ? {} : { credentialReason }),
    stale: booleanOr(row.stale, lastError !== ""),
    ...(lastError === "" ? {} : { lastError }),
    ...(lastSyncedAt === "" ? {} : { lastSyncedAt }),
    baseURL,
    apiKeyEnv: stringArray(row.apiKeyEnv),
  }
}

/**
 * Normalize one model row.
 * @param raw - gateway model entry.
 * @returns model view model.
 */
function modelPriceOf(raw: unknown): ModelPriceView | undefined {
  const row = recordOf(raw)
  const currency = textOf(row.currency).trim()
  const unit = textOf(row.unit).trim()
  const input = numberOrUndefined(row.input)
  const output = numberOrUndefined(row.output)
  if (currency === "" || input === undefined || output === undefined) return undefined
  const cacheRead = numberOrUndefined(row.cacheRead)
  const cacheWrite = numberOrUndefined(row.cacheWrite)
  const verifiedAt = textOf(row.verifiedAt).trim()
  const windows = arrayOf(row.windows)?.flatMap((entry) => {
    const window = recordOf(entry)
    const label = textOf(window.label).trim()
    if (label === "") return []
    const multiplier = numberOrUndefined(window.multiplier)
    return [{ label, ...(multiplier === undefined ? {} : { multiplier }) }]
  })
  const tiers = arrayOf(row.tiers)?.flatMap((entry) => {
    const tier = recordOf(entry)
    const label = textOf(tier.label).trim()
    const tierInput = numberOrUndefined(tier.input)
    const tierOutput = numberOrUndefined(tier.output)
    if (label === "" || tierInput === undefined || tierOutput === undefined) return []
    const tierCacheRead = numberOrUndefined(tier.cacheRead)
    return [{ label, input: tierInput, output: tierOutput, ...(tierCacheRead === undefined ? {} : { cacheRead: tierCacheRead }) }]
  })
  return {
    currency,
    ...(unit === "" ? {} : { unit }),
    input,
    output,
    ...(cacheRead === undefined ? {} : { cacheRead }),
    ...(cacheWrite === undefined ? {} : { cacheWrite }),
    source: textOf(row.source, "upstream"),
    ...(verifiedAt === "" ? {} : { verifiedAt }),
    ...(windows === undefined || windows.length === 0 ? {} : { windows }),
    ...(tiers === undefined || tiers.length === 0 ? {} : { tiers }),
  }
}

function modelOfferOf(raw: unknown): ModelOfferView | undefined {
  const row = recordOf(raw)
  const planLimitsRaw = recordOf(row.planLimits)
  const planLimits: Record<string, number> = {}
  for (const [key, value] of Object.entries(planLimitsRaw)) {
    const amount = numberOrUndefined(value)
    if (amount !== undefined) planLimits[key] = amount
  }
  const peakWindows = arrayOf(row.peakWindows)?.flatMap((entry) => {
    const window = recordOf(entry)
    const label = textOf(window.label).trim()
    const multiplier = numberOrUndefined(window.multiplier)
    return label === "" || multiplier === undefined ? [] : [{ label, multiplier }]
  })
  const expiresAt = textOf(row.expiresAt).trim()
  const planUnit = textOf(row.planUnit).trim()
  const minimumPlan = textOf(row.minimumPlan).trim()
  const notice = textOf(row.notice).trim()
  const zdrRaw = row.zdr
  const listPriceMultiplier = numberOrUndefined(row.listPriceMultiplier)
  return {
    ...(booleanOr(row.featured, false) ? { featured: true } : {}),
    ...(booleanOr(row.beta, false) ? { beta: true } : {}),
    ...(booleanOr(row.free, false) ? { free: true } : {}),
    ...(expiresAt === "" ? {} : { expiresAt }),
    ...(booleanOr(row.tokenPass, false) ? { tokenPass: true } : {}),
    ...(minimumPlan === "" ? {} : { minimumPlan }),
    ...(notice === "" ? {} : { notice }),
    ...(typeof zdrRaw === "boolean" ? { zdr: zdrRaw } : {}),
    ...(Object.keys(planLimits).length === 0 ? {} : { planLimits }),
    ...(planUnit === "" ? {} : { planUnit }),
    ...(peakWindows === undefined || peakWindows.length === 0 ? {} : { peakWindows }),
    ...(listPriceMultiplier === undefined ? {} : { listPriceMultiplier }),
  }
}

function modelCommercialOf(raw: unknown): ModelCommercialView | undefined {
  const row = recordOf(raw)
  const price = modelPriceOf(row.price)
  const offer = modelOfferOf(row.offer)
  const allowanceUsedMicros = numberOrUndefined(row.allowanceUsedMicros)
  if (price === undefined && offer === undefined && allowanceUsedMicros === undefined) return undefined
  return {
    ...(price === undefined ? {} : { price }),
    ...(offer === undefined ? {} : { offer }),
    ...(allowanceUsedMicros === undefined ? {} : { allowanceUsedMicros }),
  }
}

export function toModelView(raw: unknown): ModelView {
  const row = recordOf(raw)
  const provider = textOf(row.provider, "unknown")
  const model = textOf(row.model, textOf(row.id, "unknown"))
  const id = textOf(row.id, `${provider}/${model}`)
  const alias = textOf(row.alias).trim()
  const input = stringArray(row.input)
  const contextWindow = numberOrUndefined(row.contextWindow ?? row.context_window)
  const maxTokens = numberOrUndefined(row.maxTokens ?? row.max_tokens)
  const status = textOf(row.status).trim()
  const reasoningRaw = recordOf(row.reasoningEfforts ?? row.reasoning_efforts)
  const reasoningEfforts = Object.keys(reasoningRaw)
  const reasoning = reasoningEfforts.length > 0
  const toolsRaw = row.toolCall ?? row.tool_call ?? row.tools
  const toolCall = typeof toolsRaw === "boolean" ? toolsRaw : undefined
  const commercial = modelCommercialOf(row.commercial)
  return {
    id,
    provider,
    model,
    name: textOf(row.name, model),
    displayName: textOf(row.displayName, textOf(row.display_name, textOf(row.name, model))),
    hidden: booleanOr(row.hidden, false),
    blocked: booleanOr(row.blocked, false),
    ...(alias === "" ? {} : { alias }),
    served: booleanOr(row.served, false),
    selectable: booleanOr(row.selectable, false),
    providerEnabled: booleanOr(row.providerEnabled, true),
    inCatalog: booleanOr(row.inCatalog, true),
    ...(status === "" ? {} : { status }),
    ...(contextWindow === undefined ? {} : { contextWindow }),
    ...(maxTokens === undefined ? {} : { maxTokens }),
    ...(input.length === 0 ? {} : { input }),
    reasoning,
    ...(reasoningEfforts.length === 0 ? {} : { reasoningEfforts }),
    ...(toolCall === undefined ? {} : { toolCall }),
    ...(commercial === undefined ? {} : { commercial }),
  }
}

/**
 * Normalize one virtual key row.
 * @param raw - gateway public key entry.
 * @returns key view model.
 */
export function toKeyView(raw: unknown): KeyView {
  const row = recordOf(raw)
  const revokedAt = textOf(row.revokedAt).trim()
  return {
    id: textOf(row.id, "unknown"),
    agent: textOf(row.agent, "unnamed"),
    label: textOf(row.label),
    allow: stringArray(row.allow),
    keyHint: textOf(row.keyHint),
    createdAt: textOf(row.createdAt),
    ...(revokedAt === "" ? {} : { revokedAt }),
    revoked: revokedAt !== "",
  }
}

/**
 * Normalize one usage bucket.
 * @param raw - gateway usage bucket.
 * @returns bucket view model.
 */
export function toUsageBucket(raw: unknown): UsageBucketView {
  const row = recordOf(raw)
  return {
    key: textOf(row.key, "(unknown)"),
    calls: numberOr(row.calls, 0),
    ok: numberOr(row.ok, 0),
    failed: numberOr(row.failed, 0),
    inputTokens: numberOr(row.inputTokens, 0),
    outputTokens: numberOr(row.outputTokens, 0),
    avgMs: numberOrUndefined(row.avgMs) ?? null,
    costCny: numberOr(row.costCny, 0),
    costUsd: numberOr(row.costUsd, 0),
    unpriced: numberOr(row.unpriced, 0),
  }
}

/**
 * Normalize `/admin/usage` payload.
 * @param raw - gateway usage response.
 * @returns usage view model.
 */
export function toUsageView(raw: unknown): UsageView {
  const row = recordOf(raw)
  const totals = recordOf(row.totals)
  const firstByte = recordOf(row.firstByte)
  const byCodeEntries = Object.entries(recordOf(row.byCode))
    .map(([code, calls]) => ({ code, calls: numberOr(calls, 0) }))
    .sort((left, right) => right.calls - left.calls || left.code.localeCompare(right.code))
  return {
    fromDay: textOf(row.fromDay),
    toDay: textOf(row.toDay),
    days: Math.max(1, Math.round(numberOr(row.days, 1))),
    totals: {
      calls: numberOr(totals.calls, 0),
      ok: numberOr(totals.ok, 0),
      failed: numberOr(totals.failed, 0),
      stream: numberOr(totals.stream, 0),
      inputTokens: numberOr(totals.inputTokens, 0),
      outputTokens: numberOr(totals.outputTokens, 0),
      avgMs: numberOrUndefined(totals.avgMs) ?? null,
      p95Ms: numberOrUndefined(totals.p95Ms) ?? null,
      costCny: numberOr(totals.costCny, 0),
      costUsd: numberOr(totals.costUsd, 0),
      unpriced: numberOr(totals.unpriced, 0),
    },
    firstByte: {
      avgMs: numberOrUndefined(firstByte.avgMs) ?? null,
      p95Ms: numberOrUndefined(firstByte.p95Ms) ?? null,
    },
    byCode: byCodeEntries,
    byProvider: arrayOf(row.byProvider).map(toUsageBucket),
    byModel: arrayOf(row.byModel).map(toUsageBucket),
    byAgent: arrayOf(row.byAgent).map(toUsageBucket),
    byDay: arrayOf(row.byDay).map((entry) => {
      const day = recordOf(entry)
      return {
        day: textOf(day.day),
        calls: numberOr(day.calls, 0),
        ok: numberOr(day.ok, 0),
        failed: numberOr(day.failed, 0),
      }
    }),
    byHour: arrayOf(row.byHour).map((entry) => {
      const hour = recordOf(entry)
      return {
        hour: textOf(hour.hour),
        calls: numberOr(hour.calls, 0),
        ok: numberOr(hour.ok, 0),
        failed: numberOr(hour.failed, 0),
      }
    }),
  }
}

function balancePlanOf(raw: unknown): BalancePlanView | undefined {
  const plan = recordOf(raw)
  if (plan === undefined) return undefined
  const name = textOf(plan.name).trim()
  const amount = numberOrUndefined(plan.amount)
  const currency = textOf(plan.currency).trim()
  const interval = textOf(plan.interval).trim()
  const status = textOf(plan.status).trim()
  const subscribedAt = timestampTextOf(plan.subscribedAt)
  const renewsAt = timestampTextOf(plan.renewsAt)
  if (name === "" && amount === undefined && currency === "" && interval === "" && status === "" && subscribedAt === "" && renewsAt === "") {
    return undefined
  }
  return {
    ...(name === "" ? {} : { name }),
    ...(amount === undefined ? {} : { amount }),
    ...(currency === "" ? {} : { currency }),
    ...(interval === "" ? {} : { interval }),
    ...(status === "" ? {} : { status }),
    ...(subscribedAt === "" ? {} : { subscribedAt }),
    ...(renewsAt === "" ? {} : { renewsAt }),
  }
}

function toBalanceRow(raw: unknown): BalanceRowView {
  const row = recordOf(raw)
  const provider = textOf(row.provider, "unknown")
  const currency = textOf(row.currency).trim()
  const billingMode = textOf(row.billingMode).trim()
  const plan = balancePlanOf(row.plan)
  const reason = textOf(row.reason).trim()
  const error = textOf(row.error).trim()
  const resetsAt = timestampTextOf(row.resetsAt)
  return {
    provider,
    displayName: textOf(row.displayName, provider),
    ...(billingMode === "" ? {} : { billingMode }),
    ...(plan === undefined ? {} : { plan }),
    available: booleanOr(row.available, false),
    ...(currency === "" ? {} : { currency }),
    ...(numberOrUndefined(row.remaining) === undefined ? {} : { remaining: numberOrUndefined(row.remaining) }),
    ...(numberOrUndefined(row.total) === undefined ? {} : { total: numberOrUndefined(row.total) }),
    ...(numberOrUndefined(row.used) === undefined ? {} : { used: numberOrUndefined(row.used) }),
    ...(resetsAt === "" ? {} : { resetsAt }),
    ...(reason === "" ? {} : { reason }),
    ...(error === "" ? {} : { error }),
    ...(arrayOf(row.spend) === undefined ? {} : {
      spend: arrayOf(row.spend)?.flatMap((entry): BalanceSpendView[] => {
        const spend = recordOf(entry)
        const days = numberOrUndefined(spend.days)
        const amount = numberOrUndefined(spend.amount)
        const spendCurrency = textOf(spend.currency).trim()
        if (days === undefined || amount === undefined || spendCurrency === "") return []
        return [{
          days,
          currency: spendCurrency,
          amount,
          scope: textOf(spend.scope, "rolling"),
        }]
      }) ?? [],
    }),
    windows: arrayOf(row.windows).map((entry) => {
      const window = recordOf(entry)
      const windowCurrency = textOf(window.currency).trim()
      const windowResetsAt = timestampTextOf(window.resetsAt)
      const remaining = numberOrUndefined(window.remaining)
      const total = numberOrUndefined(window.total)
      const used = numberOrUndefined(window.used)
      return {
        id: textOf(window.id, "window"),
        label: textOf(window.label, textOf(window.id, "window")),
        unit: textOf(window.unit, "unknown"),
        ...(windowCurrency === "" ? {} : { currency: windowCurrency }),
        ...(remaining === undefined ? {} : { remaining }),
        ...(total === undefined ? {} : { total }),
        ...(used === undefined ? {} : { used }),
        ...(windowResetsAt === "" ? {} : { resetsAt: windowResetsAt }),
      }
    }),
  }
}

/**
 * Normalize `/admin/balance` payload.
 * @param raw - balance response.
 * @returns balance view model.
 */
export function toBalanceView(raw: unknown): BalanceView {
  const row = recordOf(raw)
  const fxRaw = recordOf(row.fx)
  const rate = numberOrUndefined(fxRaw.rate)
  const from = textOf(fxRaw.from).trim()
  const to = textOf(fxRaw.to).trim()
  return {
    checkedAt: textOf(row.checkedAt),
    providers: arrayOf(row.providers).map(toBalanceRow),
    ...(rate !== undefined && rate > 0 && from !== "" && to !== ""
      ? { fx: { from, to, rate } }
      : {}),
  }
}

/**
 * Actual paid cost for the selected usage window: purchased plan fees
 * prorated by day. Official API usage and token/model-price estimates are
 * reported separately and never added into the actual total.
 * @param usage - normalized usage response for the window.
 * @param balance - normalized provider balances with plan and spend metadata.
 * @returns per-currency micros plus the unpriced estimate call count.
 */
function localDayOf(date: Date): string {
  return `${String(date.getFullYear())}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`
}

/**
 * Days of the usage window during which a plan has actually been subscribed.
 * A future subscribedAt is treated as unknown (e.g. a reset date) and does
 * not reduce the active days.
 */
function activePlanDays(plan: BalancePlanView | undefined, usage: UsageView): number {
  const dayMs = 86_400_000
  const fromMs = Date.parse(`${usage.fromDay}T00:00:00Z`)
  const toMs = Date.parse(`${usage.toDay}T00:00:00Z`)
  const windowDays = Number.isFinite(fromMs) && Number.isFinite(toMs) && toMs >= fromMs
    ? Math.round((toMs - fromMs) / dayMs) + 1
    : usage.days
  const subscribedMs = plan?.subscribedAt === undefined ? Number.NaN : Date.parse(plan.subscribedAt)
  if (!Number.isFinite(subscribedMs)) return windowDays
  const subscribedDayMs = Date.parse(`${localDayOf(new Date(subscribedMs))}T00:00:00Z`)
  if (!Number.isFinite(subscribedDayMs) || subscribedDayMs > toMs) return windowDays
  if (subscribedDayMs <= fromMs) return windowDays
  return Math.round((toMs - subscribedDayMs) / dayMs) + 1
}

export function actualCostView(usage: UsageView, balance: BalanceView | null): ActualCostView {
  const fx = balance?.fx
  const usdRate = fx !== undefined && fx.from.toUpperCase() === "USD" && fx.to.toUpperCase() === "CNY" && fx.rate > 0
    ? fx.rate
    : 1
  const toCny = (amountMicros: number, currency: string): number => {
    const unit = currency.toUpperCase()
    if (unit === "CNY") return Math.round(amountMicros)
    if (unit === "USD") return Math.round(amountMicros * usdRate)
    return 0
  }
  let plan = 0
  let api = 0
  let estimate = 0
  let unpricedApi = 0
  const byProvider: Record<string, ActualProviderCost> = {}
  for (const provider of balance?.providers ?? []) {
    if (provider.billingMode === "plan") {
      let amount = 0
      if (provider.plan?.amount !== undefined) {
        const interval = provider.plan.interval ?? "monthly"
        const periodDays = interval === "yearly" ? 365 : interval === "quarterly" ? 90 : 30
        const activeDays = activePlanDays(provider.plan, usage)
        const micros = Math.round(provider.plan.amount * 1_000_000 * activeDays / periodDays)
        amount = toCny(micros, provider.plan.currency ?? "")
      }
      plan += amount
      byProvider[provider.provider] = { amount, unpriced: 0, included: true, reported: false, estimated: false }
      continue
    }
    if (provider.billingMode !== "payg") continue
    const bucket = usage.byProvider.find(entry => entry.key === provider.provider)
    const spend = provider.spend?.find(entry => entry.days === usage.days)
      ?? (usage.days >= 30 ? provider.spend?.find(entry => entry.scope === "lifetime") : undefined)
    if (spend !== undefined) {
      const amount = toCny(Math.round(spend.amount * 1_000_000), spend.currency)
      api += amount
      byProvider[provider.provider] = {
        amount,
        unpriced: 0,
        included: false,
        reported: true,
        estimated: false,
      }
      continue
    }
    if (bucket === undefined) continue
    const amount = toCny(bucket.costCny, "CNY") + toCny(bucket.costUsd, "USD")
    estimate += amount
    unpricedApi += bucket.unpriced
    byProvider[provider.provider] = {
      amount,
      unpriced: bucket.unpriced,
      included: false,
      reported: false,
      estimated: true,
    }
  }
  return {
    plan,
    api,
    estimate,
    total: plan,
    unpricedApi,
    byProvider,
  }
}

/**
 * Group models by provider in the order providers are returned, keeping any
 * provider present only in the model list.
 * @param providers - normalized providers.
 * @param models - normalized models.
 * @returns provider groups with models sorted by display name and id.
 */
export function groupModelsByProvider(
  providers: readonly ProviderView[],
  models: readonly ModelView[],
): readonly ModelGroupView[] {
  const labels = new Map(providers.map(provider => [provider.provider, provider.displayName]))
  const order: string[] = []
  for (const provider of providers) {
    if (!order.includes(provider.provider)) order.push(provider.provider)
  }
  const grouped = new Map<string, ModelView[]>()
  for (const model of models) {
    if (!grouped.has(model.provider)) {
      grouped.set(model.provider, [])
      if (!order.includes(model.provider)) order.push(model.provider)
    }
    grouped.get(model.provider)?.push(model)
  }
  return order
    .filter(provider => (grouped.get(provider)?.length ?? 0) > 0)
    .map((provider) => ({
      provider,
      displayName: labels.get(provider) ?? provider,
      models: [...(grouped.get(provider) ?? [])].sort((left, right) =>
        left.displayName.localeCompare(right.displayName) || left.id.localeCompare(right.id)),
    }))
}

/** Resolve the provider plan key used by model plan limits. */
export function planKeyOf(provider: string, planName: string | undefined): string | undefined {
  if (planName === undefined || planName.trim() === "") return undefined
  const name = planName.trim().toLowerCase()
  if (provider === "opencode-go") {
    if (name.includes("team")) return "go-teams"
    if (name.includes("plus")) return "go-plus"
    return "go"
  }
  if (provider === "vercel") {
    if (name.includes("plus")) return "token-pass-plus"
    return "token-pass"
  }
  return undefined
}

/** Resolve one model's plan allowance limit from its offer and current balance row. */
export function modelPlanAllowance(
  model: ModelView,
  balanceRow: BalanceRowView | undefined,
): { readonly planKey: string; readonly amount: number; readonly unit: string; readonly usedMicros?: number } | undefined {
  const offer = model.commercial?.offer
  const limits = offer?.planLimits
  if (limits === undefined) return undefined
  const planKey = planKeyOf(model.provider, balanceRow?.plan?.name)
  if (planKey === undefined) return undefined
  const amount = limits[planKey]
  if (amount === undefined) return undefined
  const usedMicros = model.commercial?.allowanceUsedMicros
  return {
    planKey,
    amount,
    unit: offer?.planUnit ?? "allowance_usd",
    ...(usedMicros === undefined ? {} : { usedMicros }),
  }
}

/**
 * Whether a model is effectively hidden in the panel, covering legacy rows
 * that only carry `blocked: true`.
 * @param model - normalized model row.
 * @returns true when hidden or blocked.
 */
export function isModelHidden(model: ModelView): boolean {
  return model.hidden || model.blocked
}

/** Visibility summary for one provider group's global model switch. */
export interface GroupVisibilitySummary {
  /** True when every model is listed by the gateway. */
  readonly allVisible: boolean
  /** Number of models missing from the gateway list. */
  readonly hiddenCount: number
}

/**
 * Summarize how many models in a group are missing from the gateway list.
 * @param group - grouped model view.
 * @returns whether every model is visible and the hidden count.
 */
export function groupVisibilitySummary(group: ModelGroupView): GroupVisibilitySummary {
  const hiddenCount = group.models.filter(isModelHidden).length
  return {
    allVisible: group.models.length > 0 && hiddenCount === 0,
    hiddenCount,
  }
}

/**
 * Render the model overlay and serving flags as localized `yes`/`no` lines
 * shared by the hover summary and the detail dialog.
 * @param model - normalized model row.
 * @param t - bound translator.
 * @returns four localized lines in hidden/blocked/served/selectable order.
 */
export function modelFlagLines(model: ModelView, t: Translate): readonly string[] {
  const yesNo = (value: boolean): string => (value ? t("common_yes") : t("common_no"))
  return [
    t("model_flag_hidden", { value: yesNo(model.hidden) }),
    t("model_flag_blocked", { value: yesNo(model.blocked) }),
    t("model_flag_served", { value: yesNo(model.served) }),
    t("model_flag_selectable", { value: yesNo(model.selectable) }),
  ]
}

/**
 * Filter model groups by free-text search and optional provider id.
 * @param groups - grouped model view.
 * @param query - case-insensitive search across id, names, alias and provider.
 * @param providerFilter - optional exact provider id.
 * @returns filtered groups with empty groups removed.
 */
export function filterModelGroups(
  groups: readonly ModelGroupView[],
  query: string,
  providerFilter = "",
): readonly ModelGroupView[] {
  const needle = query.trim().toLowerCase()
  return groups
    .filter(group => providerFilter === "" || group.provider === providerFilter)
    .map((group) => {
      const models = needle === ""
        ? group.models
        : group.models.filter((model) =>
          model.id.toLowerCase().includes(needle)
          || model.model.toLowerCase().includes(needle)
          || model.name.toLowerCase().includes(needle)
          || model.displayName.toLowerCase().includes(needle)
          || (model.alias ?? "").toLowerCase().includes(needle)
          || model.provider.toLowerCase().includes(needle))
      return { ...group, models }
    })
    .filter(group => group.models.length > 0)
}

/**
 * Project `/admin/models` into the panel's model list, omitting rows that are
 * no longer in the active catalog or are marked `gone`.
 * @param raw - gateway models response.
 * @returns normalized models available to the catalog tab.
 */
export function buildModelsView(raw: unknown): readonly ModelView[] {
  return arrayOf(recordOf(raw).models)
    .map(toModelView)
    .filter(model => model.inCatalog && model.status !== "gone")
}

/**
 * Project `/admin/overview` into the panel view model.
 * @param raw - gateway overview response.
 * @param modelsRaw - optional `/admin/models` response carrying overlay and serving fields.
 * @returns normalized overview view.
 */
export function buildOverviewView(raw: unknown, modelsRaw?: unknown): OverviewView {
  const row = recordOf(raw)
  const providers = arrayOf(row.providers).map(toProviderView)
  const models = modelsRaw === undefined
    ? arrayOf(row.models).map(toModelView)
    : buildModelsView(modelsRaw)
  const keys = arrayOf(row.keys).map(toKeyView)
  const usage = toUsageView(row.usage)
  const cost = recordOf(row.cost)
  const fallbackCost: CostView = {
    days: Math.max(1, Math.round(numberOr(cost.days, usage.days))),
    fromDay: textOf(cost.fromDay, usage.fromDay),
    toDay: textOf(cost.toDay, usage.toDay),
    costCny: numberOr(cost.costCny, usage.totals.costCny),
    costUsd: numberOr(cost.costUsd, usage.totals.costUsd),
    unpriced: numberOr(cost.unpriced, usage.totals.unpriced),
  }
  return {
    generatedAt: textOf(row.generatedAt),
    providers,
    models,
    modelGroups: groupModelsByProvider(providers, models),
    keys,
    enabledProviderCount: providers.filter(provider => provider.enabled).length,
    activeKeyCount: keys.filter(key => !key.revoked).length,
    cost: fallbackCost,
    usage,
    balance: toBalanceView(row.balance),
  }
}

/**
 * Parse the explicit model allowlist typed in the key issuance form.
 * Commas, whitespace and newlines separate patterns; only a trailing `*` is
 * permitted, matching the gateway's `validateAllow` contract.
 * @param raw - form text.
 * @returns normalized allow list or a failure reason key.
 */
export function parseAllowList(raw: string): { readonly ok: true; readonly allow: readonly string[] } | { readonly ok: false; readonly reason: "allow-bad-wildcard" } {
  const patterns = raw.split(/[\s,]+/).map(entry => entry.trim()).filter(entry => entry !== "")
  const out: string[] = []
  for (const pattern of patterns) {
    const star = pattern.indexOf("*")
    if (star !== -1 && (star !== pattern.length - 1 || pattern.indexOf("*", star + 1) !== -1)) {
      return { ok: false, reason: "allow-bad-wildcard" }
    }
    if (!out.includes(pattern)) out.push(pattern)
  }
  return { ok: true, allow: out }
}

/**
 * Render an allowlist for compact display.
 * @param allow - allow patterns.
 * @returns comma-separated list, or `[]` for an empty allowlist.
 */
export function formatAllowList(allow: readonly string[]): string {
  return allow.length === 0 ? "[]" : allow.join(", ")
}

/**
 * Format integer micros (1/1,000,000 of a currency) without floating point.
 * @param amountMicros - integer micros or nullish for unknown.
 * @param currency - currency code label.
 * @returns formatted amount such as `USD 0.004261`, or an em dash for unknown.
 */
export function formatMicros(amountMicros: number | null | undefined, currency: string): string {
  if (typeof amountMicros !== "number" || !Number.isFinite(amountMicros)) return "—"
  const unit = currency.trim().toUpperCase()
  if (unit === "") return "—"
  const cents = Math.round(amountMicros / 10_000)
  const sign = cents < 0 ? "-" : ""
  const absolute = Math.abs(cents)
  const whole = Math.floor(absolute / 100)
  const fraction = String(absolute % 100).padStart(2, "0")
  return `${unit} ${sign}${whole.toLocaleString("en-US")}.${fraction}`
}

/**
 * Format a duration in milliseconds.
 * @param ms - duration or nullish.
 * @returns compact duration, or an em dash for unknown.
 */
export function formatDuration(ms: number | null | undefined): string {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return "—"
  if (ms >= 1000) return `${(ms / 1000).toFixed(1)} s`
  return `${Math.round(ms)} ms`
}

/**
 * Format an ISO timestamp as `YYYY-MM-DD HH:mm:ss` in UTC for a stable display.
 * @param value - ISO string or epoch milliseconds.
 * @returns formatted timestamp, or an em dash when absent or invalid.
 */
export function formatDateTime(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === "") return "—"
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return "—"
  return date.toISOString().slice(0, 19).replace("T", " ")
}

/**
 * Whether a reset timestamp is meaningful enough to show (excludes epoch and
 * pre-1971 sentinels that upstreams use for "no reset time").
 * @param value - ISO string, epoch milliseconds, or nullish.
 * @returns true when the timestamp parses to a year after 1970.
 */
export function isDisplayableResetAt(value: string | number | null | undefined): boolean {
  if (value === null || value === undefined || value === "") return false
  const ms = typeof value === "number"
    ? value
    : (/^\s*-?\d+(?:\.\d+)?\s*$/.test(value) ? Number(value) : Date.parse(value))
  if (!Number.isFinite(ms) || ms <= 0) return false
  const date = new Date(ms)
  if (Number.isNaN(date.getTime())) return false
  return date.getUTCFullYear() > 1970
}

const COMPACT_COUNT_FORMAT = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 })

/**
 * Format a token count with compact K/M/B units, keeping integers below 1,000.
 * @param value - token count or nullish.
 * @returns compact count such as `113.1M`, or an em dash for unknown.
 */
export function formatTokenCount(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—"
  if (Math.abs(value) < 1000) return Math.round(value).toLocaleString("en-US")
  return COMPACT_COUNT_FORMAT.format(value)
}

/**
 * Format a count with thousands separators.
 * @param value - number or nullish.
 * @returns grouped integer, or an em dash for unknown.
 */
export function formatCount(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—"
  return Math.round(value).toLocaleString("en-US")
}

/**
 * Format a balance amount (major units, not micros) using up to two decimals.
 * @param value - amount or nullish.
 * @returns formatted number or an em dash.
 */
export function formatAmount(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—"
  return value.toLocaleString("en-US", { maximumFractionDigits: 2 })
}

/**
 * Format one balance/quota value by its unit.
 * @param value - numeric value or nullish.
 * @param unit - gateway window unit (`money`, `percent`, `credit`, ...).
 * @param currency - optional currency code for money windows.
 * @returns formatted value or an em dash.
 */
export function formatQuotaValue(value: number | null | undefined, unit: string, currency?: string): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—"
  const amount = formatAmount(value)
  if (unit === "money") {
    const label = (currency ?? "").trim().toUpperCase()
    return label === "" ? amount : `${label} ${amount}`
  }
  if (unit === "percent") return `${amount}%`
  return amount
}

/**
 * Remove virtual-key and bearer-token material from a diagnostic message.
 * @param message - raw server or fetch error text.
 * @returns bounded single-line text safe to render.
 */
export function redactErrorMessage(message: string): string {
  const cleaned = message
    .replace(/vk-[A-Za-z0-9_-]+/g, "vk-[redacted]")
    .replace(/Bearer\s+\S+/gi, "Bearer [redacted]")
    .replace(/authorization\s*[:=]\s*\S+/gi, "authorization=[redacted]")
    .replace(/\s+/g, " ")
    .trim()
  return cleaned.length > 240 ? `${cleaned.slice(0, 237)}...` : cleaned
}

/**
 * Compute proportional bar heights for the by-hour usage chart.
 * @param byHour - hour rows.
 * @returns rows with a `ratio` between 0 and 1.
 */
export function buildHourBars(byHour: readonly UsageHourView[]): readonly (UsageHourView & { readonly ratio: number })[] {
  const max = byHour.reduce((largest, row) => Math.max(largest, row.calls), 0)
  return byHour.map(row => ({ ...row, ratio: max > 0 ? row.calls / max : 0 }))
}

/**
 * Compute proportional bar heights for the by-day usage chart.
 * @param byDay - day rows.
 * @returns rows with a `ratio` between 0 and 1.
 */
export function buildDayBars(byDay: readonly UsageDayView[]): readonly (UsageDayView & { readonly ratio: number })[] {
  const max = byDay.reduce((largest, row) => Math.max(largest, row.calls), 0)
  return byDay.map(row => ({ ...row, ratio: max > 0 ? row.calls / max : 0 }))
}

/** One failure-reason row localized for the usage panel. */
export interface FailureReasonView {
  readonly code: string
  readonly label: string
  readonly calls: number
}

/** Map gateway usage result codes to dictionary keys; `ok` is intentionally absent. */
export const USAGE_CODE_KEYS: Readonly<Record<string, string>> = {
  upstream_auth_failed: "usage_code_upstream_auth_failed",
  upstream_error: "usage_code_upstream_error",
  upstream_unreachable: "usage_code_upstream_unreachable",
  rate_limited: "usage_code_rate_limited",
  client_aborted: "usage_code_client_aborted",
  model_not_allowed: "usage_code_model_not_allowed",
  timeout: "usage_code_timeout",
  unknown: "usage_code_unknown",
}

/**
 * Keep only failed result codes and localize their labels; unknown codes fall
 * back to the raw code.
 * @param byCode - usage buckets by result code.
 * @param t - bound translator.
 * @returns failure reasons sorted as received.
 */
export function buildFailureReasons(
  byCode: readonly { readonly code: string; readonly calls: number }[],
  t: Translate,
): readonly FailureReasonView[] {
  return byCode
    .filter(entry => entry.code !== "ok" && entry.code.trim() !== "")
    .map((entry) => {
      const key = USAGE_CODE_KEYS[entry.code]
      return {
        code: entry.code,
        label: key === undefined ? entry.code : t(key),
        calls: entry.calls,
      }
    })
}

/** Map gateway error codes to dictionary keys used by the panel. */
export const GATEWAY_ERROR_KEYS: Readonly<Record<string, string>> = {
  gateway_unreachable: "err_gateway_unreachable",
  gateway_timeout: "err_gateway_timeout",
  gateway_proxy_error: "err_gateway_proxy_error",
  gateway_response_too_large: "err_gateway_proxy_error",
  invalid_admin_key: "err_invalid_admin_key",
  admin_forbidden: "err_admin_forbidden",
  admin_forbidden_origin: "err_admin_forbidden",
  request_too_large: "err_invalid_request",
  invalid_provider: "err_invalid_provider",
  invalid_allow: "err_invalid_allow",
  invalid_request: "err_invalid_request",
  invalid_path: "err_invalid_request",
  not_found: "err_not_found",
  method_not_allowed: "err_method_not_allowed",
  unknown_model: "err_unknown_model",
  model_not_allowed: "err_model_not_allowed",
}
