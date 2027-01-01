/**
 * Built-in balance adapters for the five first-version providers. Payload
 * shapes follow the provider endpoints used by the forge accounting adapters;
 * endpoints remain configurable defaults.
 *
 * @module @matter/llm-balance/adapters
 */

import { BalanceReadError, type BalanceAdapter, type BalancePlanInfo, type BalanceSpend, type BalanceWindow } from "./types.ts"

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
    billingMode: "payg",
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

/** OpenRouter credits balance adapter: one USD money window plus reported spend. */
export function openrouterBalance(url = "https://openrouter.ai/api/v1/credits"): BalanceAdapter {
  const parseWindows = (payload: unknown): readonly BalanceWindow[] => {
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
  }
  const keyUrl = url.endsWith("/credits") ? `${url.slice(0, -"/credits".length)}/key` : undefined
  return {
    id: "openrouter-balance",
    provider: "openrouter",
    billingMode: "payg",
    credentialRef: "OPENROUTER_API_KEY",
    url,
    headers: bearer,
    parse: parseWindows,
    read: async ({ fetch, apiKey, signal }) => {
      const response = await fetch(url, {
        headers: bearer(apiKey),
        ...(signal === undefined ? {} : { signal }),
      })
      if (!response.ok) {
        const kind = response.status === 401 ? "auth" : response.status === 402 ? "quota" : "upstream-changed"
        throw new BalanceReadError(kind, `${url} answered ${String(response.status)}`)
      }
      const payload: unknown = await response.json()
      const windows = parseWindows(payload)
      const spend: BalanceSpend[] = []
      const creditsData = recordOf(recordOf(payload)?.data)
      const lifetime = numberOf(creditsData?.total_usage)
      if (lifetime !== undefined) {
        spend.push({ days: 0, currency: "USD", amount: lifetime, scope: "lifetime", source: "credits" })
      }
      if (keyUrl !== undefined) {
        try {
          const keyResponse = await fetch(keyUrl, {
            headers: bearer(apiKey),
            ...(signal === undefined ? {} : { signal }),
          })
          if (keyResponse.ok) {
            const keyData = recordOf(recordOf(await keyResponse.json())?.data)
            const daily = numberOf(keyData?.usage_daily)
            const weekly = numberOf(keyData?.usage_weekly)
            if (daily !== undefined) spend.push({ days: 1, currency: "USD", amount: daily, scope: "rolling", source: "key" })
            if (weekly !== undefined) spend.push({ days: 7, currency: "USD", amount: weekly, scope: "rolling", source: "key" })
          }
        } catch {
          // Spend windows only refine the balance row; keep credits on failure.
        }
      }
      return { windows, spend }
    },
  }
}

/** Vercel AI Gateway balance adapter: credits plus Token Pass windows in USD. */
export function vercelBalance(url = "https://ai-gateway.vercel.sh/v1/credits"): BalanceAdapter {
  return {
    id: "vercel-balance",
    provider: "vercel",
    billingMode: "plan",
    timeoutMs: 25_000,
    credentialRef: "AI_GATEWAY_API_KEY",
    url,
    headers: bearer,
    plan(payload: unknown): BalancePlanInfo | undefined {
      const pass = recordOf(recordOf(payload)?.token_pass)
      if (pass === undefined) return undefined
      const renewsAt = isoOf(pass.resets_at)
      return {
        name: "Token Pass",
        amount: 5,
        currency: "USD",
        interval: "monthly",
        status: "active",
        ...(renewsAt === undefined ? {} : { renewsAt }),
      }
    },
    parse(payload: unknown): readonly BalanceWindow[] {
      const root = recordOf(payload)
      if (root === undefined) throw new Error("vercel balance: missing payload")
      const balance = numberOf(root.balance)
      if (balance === undefined) throw new Error("vercel balance: missing balance")
      const windows: BalanceWindow[] = [{
        id: "USD",
        label: "Balance USD",
        unit: "money",
        currency: "USD",
        quotaRemaining: Math.max(0, balance),
        raw: payload,
      }]
      const pass = recordOf(root.token_pass)
      if (pass !== undefined) {
        const granted = numberOf(pass.granted)
        const remaining = numberOf(pass.remaining)
        if (granted !== undefined && remaining !== undefined) {
          const clampRemaining = Math.max(0, remaining)
          const resetsAt = isoOf(pass.resets_at)
          windows.push({
            id: "token_pass",
            label: "Token Pass USD",
            unit: "money",
            currency: "USD",
            quotaTotal: granted,
            quotaUsed: Math.max(0, granted - clampRemaining),
            quotaRemaining: clampRemaining,
            ...(resetsAt === undefined ? {} : { resetAt: resetsAt }),
            raw: pass,
          })
          const day = recordOf(pass.window)
          if (day !== undefined) {
            const limit = numberOf(day.limit)
            const used = numberOf(day.used)
            if (limit !== undefined && used !== undefined) {
              const dayResetsAt = isoOf(day.resets_at)
              windows.push({
                id: "token_pass_day",
                label: "Token Pass daily USD",
                unit: "money",
                currency: "USD",
                quotaTotal: limit,
                quotaUsed: Math.max(0, used),
                quotaRemaining: Math.max(0, limit - used),
                ...(dayResetsAt === undefined ? {} : { resetAt: dayResetsAt }),
                raw: day,
              })
            }
          }
        }
      }
      return windows
    },
  }
}

/** OpenCode Go balance adapter: three percentage windows. */
export function opencodeBalance(url = "https://opencode.ai/zen/go/v1/usage"): BalanceAdapter {
  return {
    id: "opencode-balance",
    provider: "opencode",
    billingMode: "plan",
    credentialRef: "OPENCODE_API_KEY",
    url,
    headers: bearer,
    parse: opencodeParser,
  }
}

/**
 * OpenCode Go route alias (`opencode-go`). The usage endpoint exposes only
 * window percentages, not the subscription tier; this workspace is on the
 * official Go plan ($10/month, from opencode.ai/v2/docs/console/go). The
 * subscription date is the monthly window's reset instant.
 */
export function opencodeGoBalance(url = "https://opencode.ai/zen/go/v1/usage"): BalanceAdapter {
  return {
    ...opencodeBalance(url),
    id: "opencode-go-balance",
    provider: "opencode-go",
    credentialRef: "OPENCODE_GO_API_KEY",
    plan(payload) {
      const monthly = recordOf(recordOf(recordOf(payload)?.usage)?.monthly)
      const subscribedAt = isoOf(monthly?.resetsAt)
      return {
        name: "Go",
        amount: 10,
        currency: "USD",
        interval: "monthly",
        ...(subscribedAt === undefined ? {} : { subscribedAt }),
      }
    },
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
 * CommandCode plan catalog for verified plan ids: display name and the
 * official monthly fee. Only ids verified against the pricing page are listed.
 */
const COMMANDCODE_PLAN_FEES: ReadonlyMap<string, { readonly name: string; readonly amount: number; readonly currency: string; readonly interval: string }> = new Map([
  ["individual-goat", { name: "GOAT", amount: 10, currency: "USD", interval: "monthly" }],
])

/**
 * CommandCode balance adapter: monthly credits plus 5h/week windows. A
 * follow-up read names the plan, whose catalog total turns the remaining
 * monthly credits into a share, and supplies the monthly reset at the
 * subscription period end and plan facts (amount, subscribed date, renewal).
 * The 5h/week `resetAt` is only reported while a window is in use; upstream
 * returns 0 for an unused window, which is treated as absent instead of 1970.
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
    billingMode: "plan",
    credentialRef: "COMMAND_CODE_API_KEY",
    url,
    headers: bearer,
    parse(payload: unknown): readonly BalanceWindow[] {
      const root = recordOf(payload)
      const credits = recordOf(root?.credits)
      const limits = recordOf(root?.windowLimits)
      if (credits === undefined && limits === undefined) throw new Error("commandcode balance: missing credits and windowLimits")
      const windows: BalanceWindow[] = []
      // Shortest window first (5h → week → month), matching every other
      // subscription adapter so the card never depends on provider order.
      for (const [key, id] of [["fiveHour", "5h"], ["weekly", "week"]] as const) {
        const entry = recordOf(limits?.[key])
        const cap = numberOf(entry?.cap)
        const used = numberOf(entry?.used)
        if (cap === undefined || used === undefined) continue
        const resetAtValue = numberOf(entry?.resetAt)
        const resetsAt = resetAtValue !== undefined && resetAtValue > 0 ? isoOf(resetAtValue) : undefined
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
      const monthly = numberOf(credits?.monthlyCredits)
      if (monthly !== undefined) windows.push({ id: "month", label: "Month", unit: "credit", quotaRemaining: monthly, raw: credits })
      if (windows.length === 0) throw new Error("commandcode balance: no usable window")
      return windows
    },
    refine: {
      url: planUrl,
      headers: bearer,
      merge(windows, payload) {
        const data = recordOf(recordOf(payload)?.data)
        const total = COMMANDCODE_PLAN_CREDITS.get(stringOf(data?.planId) ?? "")
        const periodEnd = isoOf(data?.currentPeriodEnd)
        return windows.map((window) => {
          if (window.id !== "month") return window
          let next = window
          // A remainder above the catalog total means the catalog is out of
          // date, so the row keeps its amount instead of a wrong share.
          if (total !== undefined && window.quotaRemaining !== undefined && window.quotaRemaining <= total) {
            next = { ...next, quotaTotal: total }
          }
          if (periodEnd !== undefined) next = { ...next, resetAt: periodEnd }
          return next
        })
      },
      plan(payload) {
        const data = recordOf(recordOf(payload)?.data)
        if (data === undefined) return undefined
        const planId = stringOf(data.planId)
        const fee = planId === undefined ? undefined : COMMANDCODE_PLAN_FEES.get(planId)
        const status = stringOf(data.status)
        const subscribedAt = isoOf(data.createdAt) ?? isoOf(data.currentPeriodStart)
        const renewsAt = isoOf(data.currentPeriodEnd)
        if (planId === undefined && status === undefined && subscribedAt === undefined && renewsAt === undefined) return undefined
        return {
          ...(fee !== undefined ? { name: fee.name, amount: fee.amount, currency: fee.currency, interval: fee.interval } : planId === undefined ? {} : { name: planId }),
          ...(status === undefined ? {} : { status }),
          ...(subscribedAt === undefined ? {} : { subscribedAt }),
          ...(renewsAt === undefined ? {} : { renewsAt }),
        }
      },
    },
  }
}

/** Official monthly CNY price per Z.ai GLM Coding Plan tier (bigmodel.cn/glm-coding, 2027-01-01). */
const ZAI_PLAN_MONTHLY_CNY: Readonly<Record<string, number>> = {
  lite: 118,
  pro: 538,
  max: 1078,
}

/** Z.ai coding-plan balance adapter. */
export function zaiBalance(url = "https://open.bigmodel.cn/api/monitor/usage/quota/limit"): BalanceAdapter {
  return {
    id: "zai-balance",
    provider: "zai",
    billingMode: "plan",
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
    plan(payload: unknown): BalancePlanInfo | undefined {
      const level = stringOf(recordOf(recordOf(payload)?.data)?.level)
      if (level === undefined) return undefined
      const amount = ZAI_PLAN_MONTHLY_CNY[level.toLowerCase()]
      return {
        name: level.charAt(0).toUpperCase() + level.slice(1),
        ...(amount === undefined ? {} : { amount, currency: "CNY", interval: "monthly" }),
      }
    },
  }
}

/** MiniMax token-plan balance adapter: 5h and week percentage windows. */
export function minimaxBalance(url = "https://api.minimaxi.com/v1/token_plan/remains"): BalanceAdapter {
  return {
    id: "minimax-balance",
    provider: "minimax",
    billingMode: "plan",
    credentialRef: "MINIMAX_TOKEN_PLAN_CN_API_KEY",
    /**
     * token_plan/remains does not name the tier or dates; the logged-in
     * platform.minimax.cn/console/plan page reports M Plan Explore (monthly,
     * ¥119), 订阅中, paid 2026-12-06 and next renewal 2027-01-04.
     */
    plan: () => ({
      name: "Explore",
      amount: 119,
      currency: "CNY",
      interval: "monthly",
      status: "active",
      subscribedAt: "2026-12-06T00:00:00.000Z",
      renewsAt: "2027-01-04T00:00:00.000Z",
    }),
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

/** AMR account API root; inference lives on a separate host (`amr-link.open-design.ai`). */
export const AMR_ACCOUNT_URL = "https://amr-api.open-design.ai"

/** Official monthly USD price per AMR coding-plan tier (Open Design pricing page, 2026-10-31). */
const AMR_PLAN_MONTHLY_USD: Readonly<Record<string, number>> = {
  go: 10,
  plus: 20,
  pro: 100,
  max: 200,
}

/** Compact label for one policy-driven window length in seconds. */
function amrWindowLabel(seconds: number): string {
  if (seconds % 604800 === 0) return seconds === 604800 ? "week" : `${String(seconds / 604800)}w`
  if (seconds % 86400 === 0) return `${String(seconds / 86400)}d`
  if (seconds % 3600 === 0) return `${String(seconds / 3600)}h`
  if (seconds % 60 === 0) return `${String(seconds / 60)}m`
  return `${String(seconds)}s`
}

/**
 * Parse one AMR billing preflight payload. Coding-plan windows are the main
 * quota (credits), and their label follows `durationSeconds` because window
 * lengths are policy-driven. A wallet-only account (no plan windows) reports
 * its USD balance instead. The wallet is not added alongside plan windows:
 * subscribers can have a zero wallet and still use their plan.
 */
export function parseAmrPreflight(payload: unknown): readonly BalanceWindow[] {
  const root = recordOf(payload)
  if (root === undefined) throw new Error("amr balance: missing preflight payload")
  const plan = recordOf(root.codingPlan)
  const windows: BalanceWindow[] = []
  for (const item of arrayOf(plan?.windows) ?? []) {
    const entry = recordOf(item)
    const limit = numberOf(entry?.limitCredits)
    if (limit === undefined || limit <= 0) continue
    const duration = numberOf(entry?.durationSeconds)
    const used = numberOf(entry?.usedCredits)
    const remaining = numberOf(entry?.remainingCredits)
      ?? (used === undefined ? undefined : Math.max(0, limit - used))
    const resetsAt = isoOf(entry?.resetsAt)
    windows.push({
      id: duration !== undefined && duration > 0 ? `w${String(Math.trunc(duration))}` : `window${String(windows.length)}`,
      label: duration !== undefined && duration > 0 ? amrWindowLabel(duration) : "credits",
      unit: "credit",
      quotaTotal: limit,
      ...(used === undefined ? {} : { quotaUsed: Math.max(0, used) }),
      ...(remaining === undefined ? {} : { quotaRemaining: Math.max(0, remaining) }),
      ...(resetsAt === undefined ? {} : { resetAt: resetsAt }),
      raw: item,
    })
  }
  if (windows.length > 0) return windows
  const balance = numberOf(root.balanceUsd)
  if (balance !== undefined) {
    return [{
      id: "USD",
      label: "Balance USD",
      unit: "money",
      currency: "USD",
      quotaRemaining: Math.max(0, balance),
      raw: payload,
    }]
  }
  if (plan?.eligible === false) {
    throw new Error("amr balance: account is not eligible for a coding plan and reports no wallet balance")
  }
  throw new Error("amr balance: preflight has no usable credit window or balance")
}

/** Build AMR plan facts from the billing summary (and codingPlan.tier fallback). */
function amrPlanOf(summary: unknown, preflight: unknown): BalancePlanInfo | undefined {
  const root = recordOf(summary)
  const tier = stringOf(root?.membershipTier) ?? stringOf(recordOf(recordOf(preflight)?.codingPlan)?.tier)
  const interval = stringOf(root?.billingInterval)
  const status = stringOf(root?.subscriptionStatus)
  const subscribedAt = isoOf(root?.subscriptionCurrentPeriodStart)
  const renewsAt = isoOf(root?.subscriptionCurrentPeriodEnd)
  if (tier === undefined && interval === undefined && status === undefined && subscribedAt === undefined && renewsAt === undefined) {
    return undefined
  }
  const amount = tier === undefined || interval !== "monthly" ? undefined : AMR_PLAN_MONTHLY_USD[tier]
  const name = tier === undefined ? undefined : tier.charAt(0).toUpperCase() + tier.slice(1)
  return {
    ...(name === undefined ? {} : { name }),
    ...(amount === undefined ? {} : { amount, currency: "USD" }),
    ...(interval === undefined ? {} : { interval }),
    ...(status === undefined ? {} : { status }),
    ...(subscribedAt === undefined ? {} : { subscribedAt }),
    ...(renewsAt === undefined ? {} : { renewsAt }),
  }
}

/**
 * AMR (OpenDesign / vela) balance adapter. Reads the account host, not the
 * inference host: workspaces → billing preflight → billing summary. The
 * account API only accepts a control key (`AMR_CONTROL_KEY`, `vela_ctrl_…`);
 * the runtime key used for inference is rejected there, so the adapter
 * resolves its own credential reference and never falls back to the provider key.
 */
export function amrBalance(baseUrl = AMR_ACCOUNT_URL): BalanceAdapter {
  const base = baseUrl.replace(/\/+$/, "")
  return {
    id: "amr-balance",
    provider: "amr",
    billingMode: "plan",
    credentialRef: "AMR_CONTROL_KEY",
    credentialMode: "reference",
    url: `${base}/api/v1/workspaces`,
    headers: bearer,
    parse: parseAmrPreflight,
    async read(context) {
      const headers = bearer(context.apiKey)
      const get = async (url: string): Promise<unknown> => {
        const response = await context.fetch(url, {
          headers,
          ...(context.signal === undefined ? {} : { signal: context.signal }),
        })
        if (!response.ok) {
          if (response.status === 401 || response.status === 403) {
            throw new BalanceReadError(
              "auth",
              `${url} answered ${String(response.status)}; AMR account API needs AMR_CONTROL_KEY, not the runtime key`,
            )
          }
          throw new BalanceReadError(response.status === 402 ? "quota" : "upstream-changed", `${url} answered ${String(response.status)}`)
        }
        try {
          return await response.json()
        } catch (error) {
          throw new BalanceReadError("upstream-changed", error instanceof Error ? error.message : String(error))
        }
      }
      const workspaces = await get(`${base}/api/v1/workspaces`)
      const first = recordOf(arrayOf(recordOf(workspaces)?.items)?.[0])
      const workspaceId = stringOf(first?.workspaceId)
      if (workspaceId === undefined) {
        throw new BalanceReadError("upstream-changed", "amr balance: /api/v1/workspaces returned no workspaceId")
      }
      const preflight = await get(`${base}/api/v1/workspaces/${encodeURIComponent(workspaceId)}/billing/preflight`)
      let summary: unknown
      try {
        summary = await get(`${base}/api/v1/billing/summary`)
      } catch {
        summary = undefined
      }
      let windows: readonly BalanceWindow[]
      try {
        windows = parseAmrPreflight(preflight)
      } catch (error) {
        const root = recordOf(preflight)
        const planWindows = arrayOf(recordOf(root?.codingPlan)?.windows) ?? []
        const message = error instanceof Error ? error.message : String(error)
        if (root === undefined || root.balanceUsd !== undefined || planWindows.length > 0) {
          throw new BalanceReadError("upstream-changed", message)
        }
        // A wallet-only account may omit balanceUsd from preflight; summary is the authoritative wallet read.
        const balance = numberOf(recordOf(summary)?.balanceUsd)
        if (balance === undefined) throw new BalanceReadError("upstream-changed", message)
        windows = [{
          id: "USD",
          label: "Balance USD",
          unit: "money",
          currency: "USD",
          quotaRemaining: Math.max(0, balance),
          raw: summary,
        }]
      }
      const plan = amrPlanOf(summary, preflight)
      return {
        windows,
        ...(plan === undefined ? {} : { plan }),
      }
    },
  }
}
