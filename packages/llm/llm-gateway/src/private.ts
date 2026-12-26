/**
 * Private agent upstream construction and failure normalization. Each route
 * reuses the existing `@matter/llm-agent-*` adapter; the gateway only supplies
 * config paths, credentials, and test injection.
 *
 * @module @matter/llm-gateway/private
 */

import { normalizeAgentFailure, type AgentUpstream } from "@matter/llm-agent"
import { createQoderUpstream } from "@matter/llm-agent-qoder"
import { createTraeUpstream } from "@matter/llm-agent-trae"
import { createWorkBuddyUpstream } from "@matter/llm-agent-workbuddy"
import type { GatewayConfig, PrivateProviderId } from "./config.ts"
import { PRIVATE_PROVIDER_IDS } from "./config.ts"
import type { CredentialPreflight, CredentialResolver } from "./credentials.ts"
import { redactSecrets, safeMessage } from "./logs.ts"
import type { UsageCode } from "./usage.ts"

/** Options for creating private agent upstreams. */
export interface PrivateUpstreamsOptions {
  readonly config: GatewayConfig
  readonly credentials: CredentialResolver
  readonly fetchImpl?: typeof fetch
  /** Test-only injected upstreams that replace real adapters. */
  readonly injected?: Partial<Record<PrivateProviderId, AgentUpstream>>
}

/** Build the three private agent upstreams (or use injected fakes). */
export function createPrivateUpstreams(options: PrivateUpstreamsOptions): Map<PrivateProviderId, AgentUpstream> {
  const { config, credentials } = options
  const out = new Map<PrivateProviderId, AgentUpstream>()
  const fetchOption = options.fetchImpl === undefined ? {} : { fetch: options.fetchImpl }

  const qoderConfig = config.providers["qoder-agent"]
  out.set("qoder-agent", options.injected?.["qoder-agent"] ?? createQoderUpstream({
    ...fetchOption,
    ...(qoderConfig.configDir === undefined ? {} : { configDir: qoderConfig.configDir }),
    ...(qoderConfig.region === undefined ? {} : { region: qoderConfig.region }),
    ...(qoderConfig.baseURL === undefined ? {} : { baseUrl: qoderConfig.baseURL }),
    ...(qoderConfig.timeoutMs === undefined ? {} : { timeoutMs: qoderConfig.timeoutMs }),
  }))

  const traeConfig = config.providers["trae-agent"]
  out.set("trae-agent", options.injected?.["trae-agent"] ?? createTraeUpstream({
    ...fetchOption,
    ...(traeConfig.home === undefined ? {} : { home: traeConfig.home }),
    ...(traeConfig.stateDbPath === undefined ? {} : { stateDbPath: traeConfig.stateDbPath }),
    ...(traeConfig.baseURL === undefined ? {} : { baseUrl: traeConfig.baseURL }),
    ...(traeConfig.timeoutMs === undefined ? {} : { timeoutMs: traeConfig.timeoutMs }),
  }))

  const workbuddyConfig = config.providers["workbuddy-agent"]
  out.set("workbuddy-agent", options.injected?.["workbuddy-agent"] ?? createWorkBuddyUpstream({
    ...fetchOption,
    ...(workbuddyConfig.cacheDir === undefined ? {} : { cacheDir: workbuddyConfig.cacheDir }),
    ...(workbuddyConfig.baseURL === undefined ? {} : { baseUrl: workbuddyConfig.baseURL }),
    ...(workbuddyConfig.rewriteProductName === undefined ? {} : { rewriteProductName: workbuddyConfig.rewriteProductName }),
    ...(workbuddyConfig.timeoutMs === undefined ? {} : { timeoutMs: workbuddyConfig.timeoutMs }),
    resolveCredential: () => credentials.resolveStandardKey("workbuddy-agent", workbuddyConfig),
  }))

  return out
}

/** All private provider ids. */
export function privateProviderIds(): readonly PrivateProviderId[] {
  return PRIVATE_PROVIDER_IDS
}

/** Normalized HTTP and usage mapping for a thrown agent failure. */
export interface AgentFailureMapping {
  readonly httpStatus: number
  readonly code: UsageCode
  readonly upstreamStatus?: number
  readonly message: string
}

/** Map an agent failure (or any thrown value) to gateway HTTP + usage codes. */
export function mapAgentFailure(error: unknown): AgentFailureMapping {
  const failure = normalizeAgentFailure(error)
  const message = safeMessage(failure.message || "upstream agent call failed", 200)
  const raw = failure.code
  const status = failure.status
  if (raw === "AUTH") {
    return { httpStatus: 502, code: "upstream_auth_failed", upstreamStatus: status ?? 401, message: redactSecrets(message) }
  }
  if (raw === "ACCOUNT_QUOTA" || raw === "RATE_LIMIT") {
    return { httpStatus: 429, code: "rate_limited", upstreamStatus: status ?? 429, message }
  }
  if (raw === "TIMEOUT") return { httpStatus: 504, code: "upstream_unreachable", message }
  if (raw === "TRANSPORT") return { httpStatus: 502, code: "upstream_unreachable", message }
  if (raw === "INVALID_REQUEST") {
    return { httpStatus: 400, code: "other", ...(status === undefined ? {} : { upstreamStatus: status }), message }
  }
  if (raw === "ABORTED") return { httpStatus: 499, code: "client_aborted", message }
  if (raw.startsWith("HTTP_")) {
    const parsed = Number(raw.slice(5))
    const upstreamStatus = Number.isFinite(parsed) && parsed >= 100 ? parsed : status
    if (upstreamStatus === 401 || upstreamStatus === 403) {
      return { httpStatus: 502, code: "upstream_auth_failed", upstreamStatus, message }
    }
    if (upstreamStatus === 429) return { httpStatus: 429, code: "rate_limited", upstreamStatus, message }
    if (upstreamStatus !== undefined && upstreamStatus >= 500) {
      return { httpStatus: 502, code: "upstream_error", upstreamStatus, message }
    }
    if (upstreamStatus !== undefined) {
      return { httpStatus: 400, code: "other", upstreamStatus, message }
    }
  }
  if (raw === "UNKNOWN") {
    return { httpStatus: 502, code: "upstream_error", ...(status === undefined ? {} : { upstreamStatus: status }), message }
  }
  return { httpStatus: 502, code: "upstream_error", ...(status === undefined ? {} : { upstreamStatus: status }), message }
}

/** Normalized failure helper used by the chat handler; treats client aborts separately. */
export function mapPrivateFailure(error: unknown, clientAborted = false): AgentFailureMapping {
  if (clientAborted) return { httpStatus: 499, code: "client_aborted", message: "client aborted" }
  return mapAgentFailure(error)
}

/** Whether a thrown value is an abort error. */
export function isAbortError(error: unknown): boolean {
  if (error instanceof DOMException && error.name === "AbortError") return true
  return error !== null && typeof error === "object" && Reflect.get(error, "name") === "AbortError"
}

/** Preflight one private upstream credential without throwing or logging it. */
export async function privateCredential(upstream: AgentUpstream | undefined): Promise<CredentialPreflight> {
  if (upstream === undefined) return { status: "missing", reason: "upstream is not configured" }
  try {
    const credential = await upstream.credentials.resolve()
    if (credential?.value !== undefined && credential.value !== "") {
      return { status: "ready", source: upstream.credentials.kind }
    }
    return { status: "missing", reason: "local credential or login state is missing" }
  } catch (error) {
    return { status: "invalid", reason: safeMessage(error, 120) }
  }
}
