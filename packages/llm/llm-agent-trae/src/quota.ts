/**
 * Trae credits endpoint.
 *
 * The usage endpoint is separate from the inference host and authenticates
 * with the same IDE token in `Authorization` and `x-ide-token`.
 *
 * @module @matter/llm-agent-trae/quota
 */

import type { AgentQuotaWindow } from "@matter/llm-agent"
import type { TraeCredential } from "./credential.ts"
import { httpFailure } from "./errors.ts"
import { signalWithTimeout } from "./http.ts"

/** Options for one Trae quota read. */
export interface TraeQuotaOptions {
  /** Base URL, without the endpoint path. */
  readonly baseUrl: string
  /** Fetch implementation. */
  readonly fetch: typeof fetch
  /** Caller cancellation. */
  readonly signal?: AbortSignal
  /** Request timeout in milliseconds. */
  readonly timeoutMs: number
}

/** Read the Trae subscription balance. */
export async function fetchTraeQuota(
  credential: TraeCredential,
  options: TraeQuotaOptions,
): Promise<readonly AgentQuotaWindow[]> {
  const url = `${options.baseUrl}/trae/api/v2/pay/ide_user_ent_usage`
  const response = await options.fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${credential.token}`,
      "x-ide-token": credential.token,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: "",
    signal: signalWithTimeout(options.signal, options.timeoutMs),
  })
  if (!response.ok) throw httpFailure(response.status, await response.text().catch(() => ""), "quota")
  return windowsOf(await response.json().catch(() => undefined))
}

/** Normalize one Trae usage response. */
export function windowsOf(body: unknown): readonly AgentQuotaWindow[] {
  if (body === null || typeof body !== "object") return []
  const summary = Reflect.get(body, "usage_summary")
  if (summary === null || typeof summary !== "object") return []
  const total = numberOf(Reflect.get(summary, "total_amount"))
  if (total === undefined || total <= 0) return []
  const used = Math.min(Math.max(numberOf(Reflect.get(summary, "consumed_amount")) ?? 0, 0), total)
  const pack = mainPackOf(Reflect.get(body, "user_entitlement_pack_list"))
  return [{
    id: "credits",
    label: pack?.name ?? "套餐额度",
    unit: "credits",
    used,
    limit: total,
    ...(pack?.resetsAt === undefined ? {} : { resetsAt: pack.resetsAt }),
  }]
}

function mainPackOf(packs: unknown): { readonly name?: string; readonly resetsAt?: string } | undefined {
  if (!Array.isArray(packs)) return undefined
  let best: { limit: number; name?: string; resetsAt?: string } | undefined
  for (const pack of packs) {
    if (pack === null || typeof pack !== "object") continue
    const info = Reflect.get(pack, "entitlement_base_info")
    const quota = info !== null && typeof info === "object" ? Reflect.get(info, "quota") : undefined
    const limit = numberOf(quota !== null && typeof quota === "object" ? Reflect.get(quota, "credits_limit") : undefined)
    if (limit === undefined || limit <= 0) continue
    if (best !== undefined && limit <= best.limit) continue
    const display = Reflect.get(pack, "display_desc")
    const end = info !== null && typeof info === "object" ? Reflect.get(info, "end_time") : undefined
    best = {
      limit,
      ...(typeof display === "string" && display !== "" ? { name: display } : {}),
      ...(isoOf(end) === undefined ? {} : { resetsAt: isoOf(end) }),
    }
  }
  return best
}

function numberOf(value: unknown): number | undefined {
  const number = Number(value)
  return Number.isFinite(number) ? number : undefined
}

function isoOf(value: unknown): string | undefined {
  if (typeof value === "string" && value !== "") return value
  const number = Number(value)
  if (!Number.isFinite(number) || number <= 0) return undefined
  return new Date(number).toISOString()
}
