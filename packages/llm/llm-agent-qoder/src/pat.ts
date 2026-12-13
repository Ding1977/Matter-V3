/**
 * Qoder personal-access-token exchange.
 *
 * A `pt-` token cannot be sent to the COSY gateway directly; the OpenAPI
 * exchanges it for a short-lived `jt-` job token. `dt-` and `jt-` tokens are
 * already usable as the signing token.
 *
 * @module @matter/llm-agent-qoder/pat
 */

import type { QoderCredential } from "./credential.ts"
import { httpFailure } from "./errors.ts"
import { signalWithTimeout } from "./http.ts"

/** Options for one PAT exchange. */
export interface QoderPatOptions {
  /** OpenAPI base URL that owns the exchange endpoint. */
  readonly baseUrl: string
  /** Fetch implementation. */
  readonly fetch: typeof fetch
  /** Request timeout in milliseconds. */
  readonly timeoutMs: number
  /** Caller cancellation. */
  readonly signal?: AbortSignal
}

/** One resolved PAT credential plus its known expiry. */
export interface QoderPatResult {
  /** Credential suitable for COSY signing. */
  readonly credential: QoderCredential
  /** Job-token expiry in epoch milliseconds, when reported. */
  readonly expiresAt?: number
}

/**
 * Resolve one PAT or direct token into a signing credential.
 * @param token - `pt-` PAT, or a `dt-` / `jt-` token.
 * @param options - exchange endpoint, fetch, and timeout.
 * @returns the signing credential and optional expiry.
 */
export async function resolveQoderPat(token: string, options: QoderPatOptions): Promise<QoderPatResult> {
  const value = token.trim()
  if (value === "") throw new Error("Qoder PAT is empty")
  if (!value.startsWith("pt-")) {
    return { credential: { userID: "", token: value, machineID: "" } }
  }
  const url = `${options.baseUrl}/api/v1/jobToken/exchange`
  const response = await options.fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Cosy-ClientType": "5" },
    body: JSON.stringify({ personal_token: value, machine_id: "" }),
    signal: signalWithTimeout(options.signal, options.timeoutMs),
  })
  if (!response.ok) throw httpFailure(response.status, await response.text().catch(() => ""), "PAT exchange")
  const body = await response.json().catch(() => undefined)
  const jobToken = body !== null && typeof body === "object" ? Reflect.get(body, "token") : undefined
  if (typeof jobToken !== "string" || jobToken === "") {
    throw new Error("Qoder PAT exchange returned no token")
  }
  const expires = body !== null && typeof body === "object" ? Reflect.get(body, "expires_at") : undefined
  const expiresAt = typeof expires === "string" ? Date.parse(expires) : Number.NaN
  return {
    credential: { userID: "", token: jobToken, machineID: "" },
    ...(Number.isFinite(expiresAt) ? { expiresAt } : {}),
  }
}
