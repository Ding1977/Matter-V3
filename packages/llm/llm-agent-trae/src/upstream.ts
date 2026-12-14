/**
 * Trae CN implementation of the agent upstream contract.
 *
 * The inference host needs only request headers and the correct wire shapes;
 * no signing or token exchange happens here. Catalog, payload, SSE, and quota
 * each have one owner; the shared adapter owns failure and stream semantics.
 *
 * @module @matter/llm-agent-trae/upstream
 */

import { homedir } from "node:os"
import { statSync } from "node:fs"
import { join } from "node:path"
import {
  AgentFailureError,
  DEFAULT_IMAGE_MAX_BYTES,
  DEFAULT_IMAGE_MAX_DIMENSION,
  SingleAccountPool,
  asStreamIdleFailure,
  connectGuard,
  idleGuardedBody,
  isTimeoutError,
  resolveAgentTimeouts,
  type AgentAccount,
  type AgentAccountPool,
  type AgentChatCall,
  type AgentChatRequest,
  type AgentDelta,
  type AgentModel,
  type AgentQuotaWindow,
  type AgentRouteDescriptor,
  type AgentUpstream,
  type AgentTimeoutOptions,
  type FailureRule,
  type FailureTable,
  type RetryPolicyConfig,
  type ResolvedAgentTimeouts,
} from "@matter/llm-agent"
import { readTraeCatalog, traeModels } from "./catalog.ts"
import { TraeCredentialStore, type TraeCredential } from "./credential.ts"
import { httpFailure } from "./errors.ts"
import { buildTraePayload, toolRoundTripViolations } from "./messages.ts"
import { fetchTraeQuota } from "./quota.ts"
import { translateTraeStream } from "./stream.ts"

/** Options for one Trae upstream. */
export interface TraeOptions {
  /** Trae home; defaults to `TRAE_HOME` or `~/.trae-cn`. */
  readonly home?: string
  /** `state.vscdb` path override. */
  readonly stateDbPath?: string
  /** Catalog group; when omitted the reader walks {@link TRAE_CATALOG_GROUPS}. */
  readonly group?: string
  /** Inference host override. */
  readonly baseUrl?: string
  /** Quota host override. */
  readonly quotaBaseUrl?: string
  /** Fetch implementation. */
  readonly fetch?: typeof fetch
  /** One-shot request timeout for catalog and quota reads, in milliseconds. */
  readonly timeoutMs?: number
  /** Connect deadline and stream idle bound for chat requests. */
  readonly timeouts?: AgentTimeoutOptions
  /** Account pool override; defaults to one account. */
  readonly pool?: AgentAccountPool
  /** Environment override. */
  readonly env?: Readonly<Record<string, string | undefined>>
}

/** Route descriptor for the default Trae route. */
export const TRAE_ROUTE: AgentRouteDescriptor = {
  kind: "agent",
  provider: "trae-agent",
  upstream: "trae",
  displayName: "Trae CN",
  settingsNs: "llm-agent",
}

/** Trae CN subscription upstream. */
export class TraeUpstream implements AgentUpstream {
  /** Vendor protocol id. */
  readonly id = "trae"
  /** Human-readable vendor name. */
  readonly displayName = "Trae CN"
  /** Vendor identity table row. */
  readonly identity = { id: "trae", displayName: "Trae CN", vendor: "trae", wireVersion: "3.3.104" }
  /** Tools are declared by the host; image parts reach the host as `image_url` data URLs. */
  readonly capabilities = {
    tools: true,
    parallelToolCalls: true,
    images: true,
    reasoning: true,
    toolExecution: "host" as const,
  }
  /** Local HTTP transport. */
  readonly transport = "local-http" as const
  /** IDE bridge token. */
  readonly credentials
  /** Account pool; defaults to one account. */
  readonly pool: AgentAccountPool
  /** Failure table for HTTP and in-band errors. */
  readonly failures: FailureTable = {
    provider: "trae",
    rules: failureRules(),
    fallbackCode: "UNKNOWN",
  }
  /** Explicit retry policy for transient failures only. */
  readonly retryPolicy: RetryPolicyConfig = {
    mode: "normal",
    maxRetries: 2,
    retryableCodes: ["RATE_LIMIT", "TRANSPORT", "TIMEOUT", "HTTP_500", "HTTP_502", "HTTP_503", "HTTP_504"],
  }
  /** Request images are re-encoded to the host's pixel and byte budget. */
  readonly images = {
    supportsImages: true,
    maxWidth: DEFAULT_IMAGE_MAX_DIMENSION,
    maxHeight: DEFAULT_IMAGE_MAX_DIMENSION,
    maxBytes: DEFAULT_IMAGE_MAX_BYTES,
  }
  /** Model-specific reasoning levels override this empty default. */
  readonly efforts = { efforts: [] }
  private readonly store: TraeCredentialStore
  private readonly stateDbPath: string
  private readonly group: string | undefined
  private readonly baseUrl: string
  private readonly quotaBaseUrl: string
  private readonly fetchImpl: typeof fetch
  private readonly timeoutMs: number
  private readonly chatTimeouts: ResolvedAgentTimeouts

  /**
   * @param options - home, database, endpoints, fetch, and timeout overrides.
   */
  constructor(options: TraeOptions = {}) {
    const env = options.env ?? process.env
    this.store = new TraeCredentialStore({
      ...(options.home === undefined ? {} : { home: options.home }),
      env,
    })
    this.credentials = this.store.source()
    this.stateDbPath = options.stateDbPath ?? join(
      homedir(),
      "Library",
      "Application Support",
      "Trae CN",
      "User",
      "globalStorage",
      "state.vscdb",
    )
    this.group = options.group
    this.baseUrl = trimSlash(options.baseUrl ?? "https://trae-api-cn.mchost.guru")
    this.quotaBaseUrl = trimSlash(options.quotaBaseUrl ?? "https://api.trae.cn")
    this.fetchImpl = options.fetch ?? fetch
    this.timeoutMs = options.timeoutMs ?? 30_000
    this.chatTimeouts = resolveAgentTimeouts(options.timeouts)
    this.pool = options.pool ?? new SingleAccountPool({ account: { id: "trae", label: "Trae CN" } })
  }

  /** Read the local system-model catalog. */
  async listModels(_account: AgentAccount, _signal?: AbortSignal): Promise<readonly AgentModel[]> {
    return traeModels(readTraeCatalog(this.stateDbPath, this.group))
  }

  /** Fingerprint the App state database. */
  catalogRevision(): string | undefined {
    try {
      return String(statSync(this.stateDbPath).mtimeMs)
    } catch {
      return undefined
    }
  }

  /** Stream one chat response, retrying only before the first delta. */
  async *stream(
    call: AgentChatCall,
    _account: AgentAccount,
    signal?: AbortSignal,
  ): AsyncIterable<AgentDelta> {
    const { request, images } = call
    const credential = this.requireCredential()
    const payload = buildTraePayload(request.model, request, { images })
    if (payload.messages.length === 0) {
      throw new AgentFailureError({ code: "INVALID_REQUEST", message: "Trae request has no messages" })
    }
    const violations = toolRoundTripViolations(payload.messages)
    if (violations.length > 0) {
      throw new AgentFailureError({
        code: "INVALID_REQUEST",
        message: `Trae tool round-trip is incomplete: ${violations.join("; ")}`,
      })
    }
    const url = `${this.baseUrl}/api/agent/v3/llm_utils_chat`
    const body = JSON.stringify(payload)
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      const connect = connectGuard(signal, this.chatTimeouts.connectTimeoutMs)
      let response: Response
      try {
        response = await this.fetchImpl(url, {
          method: "POST",
          headers: traeHeaders(credential),
          body,
          signal: connect.signal,
        })
      } catch (error) {
        if (signal?.aborted === true || (error instanceof Error && error.name === "AbortError")) {
          throw new AgentFailureError({ code: "ABORTED", message: "Trae request aborted" })
        }
        const timedOut = isTimeoutError(error)
        const failure = new AgentFailureError({
          code: timedOut ? "TIMEOUT" : "TRANSPORT",
          message: timedOut
            ? `Trae did not answer within ${this.chatTimeouts.connectTimeoutMs}ms`
            : error instanceof Error ? error.message : String(error),
          providerCode: timedOut ? "timeout" : "transport",
        })
        if (attempt < 2 && retryable(failure, signal)) continue
        throw failure
      } finally {
        connect.release()
      }
      if (!response.ok) {
        const failure = httpFailure(response.status, await response.text().catch(() => ""), "chat")
        if (attempt < 2 && failure.failure.code === "RATE_LIMIT") continue
        throw failure
      }
      if (response.body === null) {
        throw new AgentFailureError({ code: "INVALID_RESPONSE", message: "Trae response has no body" })
      }
      let emitted = false
      try {
        const guarded = idleGuardedBody(response.body, this.chatTimeouts.streamIdleTimeoutMs)
        for await (const delta of translateTraeStream(guarded, request.model)) {
          emitted = true
          yield delta
        }
        return
      } catch (error) {
        const idle = asStreamIdleFailure(error, "Trae", this.chatTimeouts.streamIdleTimeoutMs)
        if (idle !== undefined) {
          if (!emitted && attempt < 2) continue
          throw idle
        }
        if (!emitted && attempt < 2 && retryable(error, signal)) continue
        throw error
      }
    }
  }

  /** Read Trae credits. */
  async quota(_account: AgentAccount, signal?: AbortSignal): Promise<readonly AgentQuotaWindow[]> {
    return fetchTraeQuota(this.requireCredential(), {
      baseUrl: this.quotaBaseUrl,
      fetch: this.fetchImpl,
      ...(signal === undefined ? {} : { signal }),
      timeoutMs: this.timeoutMs,
    })
  }

  private requireCredential(): TraeCredential {
    const credential = this.store.load()
    if (credential === undefined) {
      throw new AgentFailureError({
        code: "MISSING_CREDENTIAL",
        message: "Trae IDE token not found or expired; refresh the Trae bridge token",
      })
    }
    return credential
  }
}

/** Build one Trae upstream with host defaults. */
export function createTraeUpstream(options: TraeOptions = {}): TraeUpstream {
  return new TraeUpstream(options)
}

function traeHeaders(credential: TraeCredential): Record<string, string> {
  const token = credential.token
  return {
    "Content-Type": "application/json",
    Accept: "text/event-stream",
    "User-Agent": "Trae/0.1.52",
    Authorization: `Cloud-IDE-JWT ${token}`,
    "X-Cloudide-Token": token,
    "X-Ide-Token": token,
    "X-App-Id": "6eefa01c-1036-4c7e-9ca5-d891f63bfcd8",
    "X-App-Version": "default",
    "X-Ide-Version": "0.1.52",
    "X-Ide-Version-Code": "20260811",
    "X-App-Version-Code": "20260811",
    "X-Ide-Version-Type": "stable",
    "X-Device-Type": process.platform === "win32" ? "windows" : "macos",
    "X-OS-Version": "macOS 15.7.4",
    "X-Device-Brand": "Apple",
    "Request-Traffic-Type": "prod",
    ...(credential.machineId === undefined ? {} : { "X-Machine-Id": credential.machineId }),
    ...(credential.deviceId === undefined ? {} : { "X-Device-Id": credential.deviceId }),
  }
}

function failureRules(): readonly FailureRule[] {
  const rules: FailureRule[] = [
    { status: 401, code: "AUTH", retryable: false, accountFault: "auth" },
    { status: 403, code: "AUTH", retryable: false, accountFault: "auth" },
    { status: 429, code: "RATE_LIMIT", retryable: true, accountFault: "rate-limit" },
    { providerCode: "TRAE_1001", code: "AUTH", retryable: false, accountFault: "auth" },
    { providerCode: "TRAE_4011", code: "RATE_LIMIT", retryable: true, accountFault: "rate-limit" },
    { providerCode: "TRAE_4001", code: "INVALID_REQUEST", retryable: false },
    { providerCode: "TRAE_4023", code: "SERVER", retryable: true },
    { providerCode: "transport", code: "TRANSPORT", retryable: true },
    { providerCode: "timeout", code: "TIMEOUT", retryable: true },
  ]
  for (let status = 500; status <= 599; status += 1) {
    rules.push({ status, code: `HTTP_${status}`, retryable: true })
  }
  return rules
}

function retryable(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted === true) return false
  const code = error !== null && typeof error === "object" ? Reflect.get(error, "failure") ?? error : undefined
  const failureCode = code !== null && typeof code === "object" ? Reflect.get(code, "code") : undefined
  return failureCode === "RATE_LIMIT" || failureCode === "TRANSPORT" || failureCode === "TIMEOUT"
    || (typeof failureCode === "string" && failureCode.startsWith("HTTP_5"))
}

function trimSlash(url: string): string {
  return url.endsWith("/") ? url.slice(0, -1) : url
}
