/**
 * Qoder quota windows from the OpenAPI account endpoint.
 *
 * The quota endpoint authenticates with the raw CLI token, not the COSY
 * signature used by the inference gateway. The response separates the plan
 * quota, add-on quota, and dedicated packages; each block becomes one window.
 *
 * @module @matter/llm-agent-qoder/quota
 */

import type { AgentQuotaWindow } from "@matter/llm-agent"
import type { QoderCredential } from "./credential.ts"
import { httpFailure } from "./errors.ts"
import { signalWithTimeout } from "./http.ts"

/** Options for one quota read. */
export interface QoderQuotaOptions {
  /** OpenAPI base URL, without `/api/v2`. */
  readonly baseUrl: string
  /** Fetch implementation. */
  readonly fetch: typeof fetch
  /** Caller cancellation. */
  readonly signal?: AbortSignal
  /** Request timeout in milliseconds. */
  readonly timeoutMs: number
}

/**
 * Read quota windows for one Qoder account.
 * @param credential - decrypted login state.
 * @param options - endpoint, fetch, cancellation, and timeout.
 * @returns quota windows in display order.
 */
export async function fetchQoderQuota(
  credential: QoderCredential,
  options: QoderQuotaOptions,
): Promise<readonly AgentQuotaWindow[]> {
  const url = `${options.baseUrl}/api/v2/quota/usage`
  const response = await options.fetch(url, {
    method: "GET",
    headers: { Authorization: `Bearer ${credential.token}`, Accept: "application/json" },
    signal: signalWithTimeout(options.signal, options.timeoutMs),
  })
  if (!response.ok) throw httpFailure(response.status, await response.text().catch(() => ""), "quota")
  const body = await response.json().catch(() => undefined)
  return windowsOf(body)
}

/** Normalize one quota response body. */
export function windowsOf(body: unknown): readonly AgentQuotaWindow[] {
  if (body === null || typeof body !== "object") return []
  const expiresAt = isoFrom(Reflect.get(body, "expiresAt"))
  const windows: AgentQuotaWindow[] = []
  addWindow(windows, "plan", "计划额度", Reflect.get(body, "userQuota"), expiresAt)
  addWindow(windows, "addon", "加油包", Reflect.get(body, "addOnQuota"), expiresAt)
  const packages = Reflect.get(body, "dedicatedResourcePackages")
  if (Array.isArray(packages)) {
    for (const [index, item] of packages.entries()) {
      const label = labelOf(item) ?? `专属包 ${index + 1}`
      const quota = item !== null && typeof item === "object" && Reflect.get(item, "quota") !== undefined
        ? Reflect.get(item, "quota")
        : item
      addWindow(windows, `dedicated-${index + 1}`, label, quota, expiresAt)
    }
  }
  return windows
}

function addWindow(
  windows: AgentQuotaWindow[],
  id: string,
  label: string,
  raw: unknown,
  expiresAt: string | undefined,
): void {
  if (raw === null || typeof raw !== "object") return
  const total = numberOf(Reflect.get(raw, "total"))
  const used = numberOf(Reflect.get(raw, "used"))
  if (total === undefined || total <= 0) return
  const percentage = numberOf(Reflect.get(raw, "percentage"))
  const unit = unitOf(Reflect.get(raw, "unit"))
  windows.push({
    id,
    label,
    unit,
    used: used ?? (percentage === undefined ? 0 : percentage * total),
    limit: total,
    ...(expiresAt === undefined ? {} : { resetsAt: expiresAt }),
  })
}

function labelOf(raw: unknown): string | undefined {
  if (raw === null || typeof raw !== "object") return undefined
  for (const key of ["name", "label", "title", "packageName"]) {
    const value = Reflect.get(raw, key)
    if (typeof value === "string" && value.trim() !== "") return value.trim()
  }
  return undefined
}

function unitOf(raw: unknown): AgentQuotaWindow["unit"] {
  if (typeof raw !== "string") return "credits"
  const value = raw.toLowerCase()
  if (value.includes("token")) return "tokens"
  if (value.includes("percent")) return "percent"
  if (value.includes("request")) return "requests"
  return "credits"
}

function numberOf(value: unknown): number | undefined {
  const number = Number(value)
  return Number.isFinite(number) ? number : undefined
}

function isoFrom(value: unknown): string | undefined {
  const number = Number(value)
  if (!Number.isFinite(number) || number <= 0) return undefined
  return new Date(number).toISOString()
}
