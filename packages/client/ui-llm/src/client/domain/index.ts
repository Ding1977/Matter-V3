/**
 * Pure page state and selectors for the Models settings section.
 *
 * @module @matter/ui-llm/client/domain
 */

import type { ModelCard, ProviderCard } from "@matter/llm-controller"
import type { AdminProviderUsage } from "@matter/llm-controller/types"
import type { ModelsSectionData, Translate } from "../contract/index.ts"

/** Right-hand tabs. */
export type ModelsTab = "models" | "account"

/** Page state that survives provider switches. */
export interface ModelsPageState {
  /** Selected provider id. */
  readonly selectedProvider?: string
  /** Active tab. */
  readonly tab: ModelsTab
  /** Model search query. */
  readonly query: string
}

/**
 * Build the initial page state. Every provider starts collapsed; only an
 * explicit `initialProvider` opens one.
 * @param initialProvider - provider to open on mount.
 */
export function initialPageState(initialProvider?: string): ModelsPageState {
  return {
    ...(initialProvider === undefined ? {} : { selectedProvider: initialProvider }),
    tab: "models",
    query: "",
  }
}

/** Select one provider. */
export function selectProvider(state: ModelsPageState, provider: string): ModelsPageState {
  return { ...state, selectedProvider: provider }
}

/** Expand one provider, or collapse it when it is already open. */
export function toggleProvider(state: ModelsPageState, provider: string): ModelsPageState {
  return { ...state, selectedProvider: state.selectedProvider === provider ? undefined : provider }
}

/** Switch tabs. */
export function selectTab(state: ModelsPageState, tab: ModelsTab): ModelsPageState {
  return { ...state, tab }
}

/** Update the model query. */
export function setQuery(state: ModelsPageState, query: string): ModelsPageState {
  return { ...state, query }
}

/** Find one provider card. */
export function providerOf(data: ModelsSectionData, provider: string | undefined): ProviderCard | undefined {
  if (provider === undefined) return undefined
  return data.providers.find((item) => item.provider === provider)
}

/** Filter model rows by provider and query. */
export function visibleModels(data: ModelsSectionData, provider: string | undefined, query: string): readonly ModelCard[] {
  const trimmed = query.trim().toLowerCase()
  return data.models
    .filter((model) => provider === undefined || model.provider === provider)
    .filter((model) => trimmed.length === 0
      || model.displayName.toLowerCase().includes(trimmed)
      || model.model.toLowerCase().includes(trimmed))
}

/** Daily usage rows for one provider, when the host published any. */
export function usageOf(data: ModelsSectionData, provider: string | undefined): AdminProviderUsage | undefined {
  if (provider === undefined) return undefined
  return data.usage?.[provider]
}

/** Whether the model is fully on: neither hidden from the picker nor blocked. */
export function modelEnabled(model: ModelCard): boolean {
  return !model.blocked && !model.hidden
}

/** One balance row rendered as a ring ratio plus a unit-aware label. */
export interface BalanceView {
  /** Remaining share of the window, 0–100, when the row reports a total. */
  readonly percent?: number
  /** Unit-aware centre text. */
  readonly text: string
}

/** Format a balance number without trailing zeros. */
function balanceNumber(value: number): string {
  const rounded = Math.round(value * 10) / 10
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1)
}

/** Clamp one share to the ring domain. */
function clampPercent(value: number): number {
  return Math.max(0, Math.min(100, value))
}

/**
 * Remaining share of one window. A percent row already reports the share; any
 * other unit needs a positive total to divide by.
 * @param balance - provider balance row.
 * @returns the share in 0–100, or `undefined` when the row has no total.
 */
function remainingPercent(balance: ProviderCard["balances"][number]): number | undefined {
  const remaining = balance.quotaRemaining
  if (remaining === undefined) return undefined
  if (balance.unit === "percent") return clampPercent(remaining)
  const total = balance.quotaTotal
  if (total === undefined || total <= 0) return undefined
  return clampPercent((remaining / total) * 100)
}

/**
 * Render one balance row as the share of its window that is left. A row
 * without a total — an account balance, or credits reported without a cap —
 * has no share, so it keeps its absolute amount.
 * @param balance - provider balance row.
 * @returns ring percentage when a ratio exists, and the centre label.
 */
export function balanceView(balance: ProviderCard["balances"][number]): BalanceView {
  const remaining = balance.quotaRemaining
  if (remaining === undefined) return { text: "—" }
  const percent = remainingPercent(balance)
  if (percent !== undefined) return { percent, text: `${String(Math.round(percent))}%` }
  if (balance.unit === "credit") return { text: `${balanceNumber(remaining)} credits` }
  if (balance.unit === "money") {
    return {
      text: `${balanceNumber(remaining)}${balance.currency === undefined ? "" : ` ${balance.currency}`}`,
    }
  }
  return { text: balanceNumber(remaining) }
}

/** Overlay edit for the single enable switch. */
export function enablePatch(enabled: boolean): { readonly blocked: boolean; readonly hidden: boolean } {
  return { blocked: !enabled, hidden: false }
}

/** One tag on the price column. */
export interface PriceTag {
  /** Short text, at most eight characters. */
  readonly text: string
  /** Tone the renderer maps to a color role. */
  readonly tone: "neutral" | "info" | "success" | "warning"
}

/** Chinese discount digits. */
const DISCOUNT_DIGITS: Readonly<Record<string, number>> = {
  一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
}

/**
 * Compress one promotion label into a percentage tag.
 * @param label - price-book label, for example `限时五折`.
 * @returns `-NN%`, `Free`, or undefined when the label is not quantitative.
 */
function discountOf(label: string): string | undefined {
  if (/\bfree\b|免费/iu.test(label)) return "Free"
  const chinese = /([一二三四五六七八九]|\d+(?:\.\d+)?)折/u.exec(label)
  if (chinese !== null) {
    const raw = chinese[1] as string
    const value = DISCOUNT_DIGITS[raw] ?? Number(raw)
    if (!Number.isFinite(value) || value <= 0 || value > 10) return undefined
    const off = Math.round((10 - value) * 10)
    return off === 0 ? "Free" : `-${String(off)}%`
  }
  const percent = /(\d{1,3})\s*%/u.exec(label)
  if (percent !== null) {
    const off = Number(percent[1])
    if (!Number.isFinite(off) || off <= 0 || off > 100) return undefined
    return off === 100 ? "Free" : `-${String(off)}%`
  }
  return undefined
}

/**
 * Build the price column tags: promotions first, then the price state.
 * At most two tags; a promotion that repeats the model badge is dropped.
 * @param model - one catalog row.
 * @param t - translator for the state labels.
 */
export function priceTagsOf(model: ModelCard, t: Translate): readonly PriceTag[] {
  const tags: PriceTag[] = []
  for (const applied of model.quote?.applied ?? []) {
    if (applied.kind !== "promotion") continue
    const text = discountOf(applied.label) ?? "Promo"
    if (model.badge?.text === text) continue
    if (tags.some((tag) => tag.text === text)) continue
    tags.push({ text, tone: "info" })
  }
  if (model.priceState === "peak") tags.push({ text: t("peak"), tone: "warning" })
  if (model.priceState === "off-peak") tags.push({ text: t("offPeak"), tone: "success" })
  if (model.quote === undefined && model.referenceCost !== undefined) {
    tags.push({ text: t("referenceOnly"), tone: "neutral" })
  }
  return tags.slice(0, 2)
}

/** Render a multiplier without trailing zeros, keeping small values distinct from zero. */
function multiplierText(value: number): string {
  if (Number.isInteger(value)) return String(value)
  if (value > 0 && value < 0.01) return value.toFixed(3)
  return value.toFixed(2).replace(/0+$/u, "").replace(/\.$/u, "")
}

/**
 * Format the price cell. Agent routes bill in plan credits, where the only
 * upstream fact is a relative multiplier, so those rows show `×0.5` instead of
 * a currency pair.
 * @param cost - quote or reference rates.
 * @param missing - label used when the row has no price at all.
 * @returns the price cell text.
 */
export function priceText(
  cost: { readonly currency: string; readonly input: number; readonly output: number } | undefined,
  missing: string,
): string {
  if (cost === undefined) return missing
  if (cost.currency !== "credit") return `${cost.currency} ${String(cost.input)} / ${String(cost.output)}`
  return `×${multiplierText(cost.input)}`
}
