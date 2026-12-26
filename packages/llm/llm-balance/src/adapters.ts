/**
 * Built-in balance adapters for the five first-version providers. Payload
 * shapes follow the provider endpoints used by the forge accounting adapters;
 * endpoints remain configurable defaults.
 *
 * @module @matter/llm-balance/adapters
 */

import type { BalanceAdapter, BalanceWindow } from "./types.ts"

/** Read a plain object. */
function recordOf(value: unknown): Record<string, unknown> | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined
  return value as Record<string, unknown>
}

/** Read an array. */
function arrayOf(value: unknown): readonly unknown[] | undefined {
  return Array.isArray(value) ? value : undefined
}

/** Read a finite number, including numeric strings. */
function numberOf(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return undefined
}

/** Read a non-empty string. */
function stringOf(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined
}

/** Read an ISO instant from a millisecond number or a date string. */
function isoOf(value: unknown): string | undefined {
  if (typeof value === "string") {
    const parsed = Date.parse(value)
    return Number.isFinite(parsed) ? new Date(parsed).toISOString() : undefined
  }
  const millis = numberOf(value)
  return millis === undefined ? undefined : new Date(millis).toISOString()
}

/** Bearer authorization headers. */
function bearer(apiKey: string | undefined): Record<string, string> {
  return {
    accept: "application/json",
    ...(apiKey === undefined ? {} : { authorization: `Bearer ${apiKey}` }),
  }
}

/** Raw-key authorization headers (Z.ai does not use a Bearer prefix). */
function rawKey(apiKey: string | undefined): Record<string, string> {
  return {
    accept: "application/json",
    ...(apiKey === undefined ? {} : { authorization: apiKey }),
  }
}

/** DeepSeek balance adapter. */
export function deepseekBalance(url = "https://api.deepseek.com/user/balance"): BalanceAdapter {
  return {
    id: "deepseek-balance",
    provider: "deepseek",
    credentialRef: "DEEPSEEK_API_KEY",
    url,
    headers: bearer,
    parse(payload: unknown): readonly BalanceWindow[] {
      const root = recordOf(payload)
      const infos = arrayOf(root?.balance_infos)
      if (infos === undefined) throw new Error("deepseek balance: missing balance_infos")
      const windows = infos.flatMap((item): BalanceWindow[] => {
        const entry = recordOf(item)
        const currency = stringOf(entry?.currency)
        const total = numberOf(entry?.total_balance)
        if (currency === undefined || total === undefined) return []
        return [{ id: currency, label: `Balance ${currency}`, unit: "money", quotaRemaining: total, currency, raw: item }]
      })
      if (windows.length === 0) throw new Error("deepseek balance: no usable balance_infos")
      return windows
    },
  }
}

/** OpenRouter credits balance adapter: one USD money window. */
export function openrouterBalance(url = "https://openrouter.ai/api/v1/credits"): BalanceAdapter {
  return {
    id: "openrouter-balance",
    provider: "openrouter",
    credentialRef: "OPENROUTER_API_KEY",
    url,
    headers: bearer,
    parse(payload: unknown): readonly BalanceWindow[] {
      const data = recordOf(recordOf(payload)?.data)
      if (data === undefined) throw new Error("openrouter balance: missing data")
      const total = numberOf(data.total_credits)
      if (total === undefined) throw new Error("openrouter balance: missing data.total_credits")
      const used = numberOf(data.total_usage)
      if (used === undefined) throw new Error("openrouter balance: missing data.total_usage")
      return [{
        id: "USD",
        label: "Balance USD",
        unit: "money",
        currency: "USD",
        quotaTotal: total,
        quotaUsed: used,
        quotaRemaining: Math.max(0, total - used),
        raw: data,
      }]
    },
  }
}

/** OpenCode Go balance adapter: three percentage windows. */
export function opencodeBalance(url = "https://opencode.ai/zen/go/v1/usage"): BalanceAdapter {
  return {
    id: "opencode-balance",
    provider: "opencode",
    credentialRef: "OPENCODE_API_KEY",
    url,
    headers: bearer,
    parse: opencodeParser,
  }
}

/** OpenCode Go route alias (`opencode-go`). */
export function opencodeGoBalance(url = "https://opencode.ai/zen/go/v1/usage"): BalanceAdapter {
  return {
    ...opencodeBalance(url),
    id: "opencode-go-balance",
    provider: "opencode-go",
    credentialRef: "OPENCODE_GO_API_KEY",
  }
}

/** Parse the OpenCode Go usage payload. */
function opencodeParser(payload: unknown): readonly BalanceWindow[] {
  const usage = recordOf(recordOf(payload)?.usage)
  if (usage === undefined) throw new Error("opencode balance: missing usage")
  const windows: BalanceWindow[] = []
  for (const [key, id] of [["rolling", "5h"], ["weekly", "week"], ["monthly", "month"]] as const) {
    const entry = recordOf(usage[key])
    const used = numberOf(entry?.percent)
    if (used === undefined) continue
    const clampedUsed = Math.max(0, Math.min(100, used))
    const remaining = Math.max(0, Math.min(100, 100 - used))
    const resetsAt = used > 0 ? isoOf(entry?.resetsAt) : undefined
    windows.push({
      id,
      label: id,
      unit: "percent",
      quotaTotal: 100,
      quotaUsed: clampedUsed,
      quotaRemaining: remaining,
      ...(resetsAt === undefined ? {} : { resetAt: resetsAt }),
      raw: entry,
    })
  }
  if (windows.length === 0) throw new Error("opencode balance: no usage window has percent")
  return windows
}

/**
 * Monthly credit total per plan id, mirroring the official CLI's plan catalog
 * (`command-code` 1.96.1). The credits endpoint reports only what is left.
 */
const COMMANDCODE_PLAN_CREDITS: ReadonlyMap<string, number> = new Map([
  ["individual-go", 10],
  ["individual-go-v1", 10],
  ["individual-goat", 70],
  ["individual-pro", 30],
  ["individual-pro-v1", 80],
  ["individual-provider", 15],
  ["individual-max", 150],
  ["individual-ultra", 300],
  ["teams-pro", 40],
])

/**
 * CommandCode balance adapter: monthly credits plus 5h/week windows. A
 * follow-up read names the plan, whose catalog total turns the remaining
 * monthly credits into a share.
 * @param url - credits endpoint.
 * @param planUrl - subscription endpoint that names the plan.
 */
export function commandcodeBalance(
  url = "https://api.commandcode.ai/alpha/billing/credits",
  planUrl = "https://api.commandcode.ai/v1/billing/subscriptions",
): BalanceAdapter {
  return {
    id: "commandcode-balance",
    provider: "commandcode",
    credentialRef: "COMMAND_CODE_API_KEY",
    url,
    headers: bearer,
    parse(payload: unknown): readonly BalanceWindow[] {
      const root = recordOf(payload)
      const credits = recordOf(root?.credits)
      const limits = recordOf(root?.windowLimits)
      if (credits === undefined && limits === undefined) throw new Error("commandcode balance: missing credits and windowLimits")
      const windows: BalanceWindow[] = []
      const monthly = numberOf(credits?.monthlyCredits)
      if (monthly !== undefined) windows.push({ id: "month", label: "Month", unit: "credit", quotaRemaining: monthly, raw: credits })
      for (const [key, id] of [["fiveHour", "5h"], ["weekly", "week"]] as const) {
        const entry = recordOf(limits?.[key])
        const cap = numberOf(entry?.cap)
        const used = numberOf(entry?.used)
        if (cap === undefined || used === undefined) continue
        const resetsAt = isoOf(entry?.resetAt)
        windows.push({
          id,
          label: id,
          unit: "credit",
          quotaTotal: cap,
          quotaUsed: used,
          quotaRemaining: Math.max(cap - used, 0),
          ...(resetsAt === undefined ? {} : { resetAt: resetsAt }),
          raw: entry,
        })
      }
      if (windows.length === 0) throw new Error("commandcode balance: no usable window")
      return windows
    },
    refine: {
      url: planUrl,
      headers: bearer,
      merge(windows, payload) {
        const total = COMMANDCODE_PLAN_CREDITS.get(stringOf(recordOf(recordOf(payload)?.data)?.planId) ?? "")
        if (total === undefined) return windows
        return windows.map((window) => (
          // A remainder above the catalog total means the catalog is out of
          // date, so the row keeps its amount instead of a wrong share.
          window.id === "month" && window.quotaRemaining !== undefined && window.quotaRemaining <= total
            ? { ...window, quotaTotal: total }
            : window
        ))
      },
    },
  }
}

/** Z.ai coding-plan balance adapter. */
export function zaiBalance(url = "https://open.bigmodel.cn/api/monitor/usage/quota/limit"): BalanceAdapter {
  return {
    id: "zai-balance",
    provider: "zai",
    credentialRef: "ZAI_CODING_CN_API_KEY",
    url,
    headers: rawKey,
    parse(payload: unknown): readonly BalanceWindow[] {
      const root = recordOf(payload)
      const code = numberOf(root?.code)
      if (code !== undefined && code !== 200) throw new Error(`zai balance: code ${String(code)}`)
      const limits = arrayOf(recordOf(root?.data)?.limits)
      if (limits === undefined) throw new Error("zai balance: missing data.limits")
      const windows: BalanceWindow[] = []
      for (const item of limits) {
        const entry = recordOf(item)
        const unit = numberOf(entry?.unit)
        const id = unit === 3 ? "5h" : unit === 6 ? "week" : undefined
        if (id === undefined) continue
        const total = numberOf(entry?.usage)
        const used = numberOf(entry?.currentValue)
        if (total === undefined || used === undefined) continue
        const remaining = numberOf(entry?.remaining)
        const resetsAt = isoOf(entry?.nextResetTime)
        windows.push({
          id,
          label: id,
          unit: "credit",
          quotaTotal: total,
          quotaUsed: used,
          ...(remaining === undefined ? {} : { quotaRemaining: remaining }),
          ...(resetsAt === undefined ? {} : { resetAt: resetsAt }),
          raw: item,
        })
      }
      if (windows.length === 0) throw new Error("zai balance: no recognized window")
      return windows
    },
  }
}

/** MiniMax token-plan balance adapter: 5h and week percentage windows. */
export function minimaxBalance(url = "https://api.minimaxi.com/v1/token_plan/remains"): BalanceAdapter {
  return {
    id: "minimax-balance",
    provider: "minimax",
    credentialRef: "MINIMAX_TOKEN_PLAN_CN_API_KEY",
    url,
    headers: bearer,
    parse(payload: unknown): readonly BalanceWindow[] {
      const root = recordOf(payload)
      const status = numberOf(recordOf(root?.base_resp)?.status_code)
      if (status !== undefined && status !== 0) throw new Error(`minimax balance: status ${String(status)}`)
      const remains = arrayOf(root?.model_remains)
      if (remains === undefined) throw new Error("minimax balance: missing model_remains")
      const general = remains.map(recordOf).find((entry) => entry?.model_name === "general")
      if (general === undefined) throw new Error("minimax balance: missing model_name=\"general\"")
      const windows: BalanceWindow[] = []
      const five = numberOf(general.current_interval_remaining_percent)
      const week = numberOf(general.current_weekly_remaining_percent)
      const fiveReset = isoOf(general.end_time)
      const weekReset = isoOf(general.weekly_end_time)
      if (five !== undefined) {
        windows.push({
          id: "5h",
          label: "5h",
          unit: "percent",
          quotaTotal: 100,
          quotaUsed: Math.max(0, Math.min(100, 100 - five)),
          quotaRemaining: five,
          ...(fiveReset === undefined ? {} : { resetAt: fiveReset }),
        })
      }
      if (week !== undefined) {
        windows.push({
          id: "week",
          label: "Week",
          unit: "percent",
          quotaTotal: 100,
          quotaUsed: Math.max(0, Math.min(100, 100 - week)),
          quotaRemaining: week,
          ...(weekReset === undefined ? {} : { resetAt: weekReset }),
        })
      }
      if (windows.length === 0) throw new Error("minimax balance: no remaining percent")
      return windows
    },
  }
}
