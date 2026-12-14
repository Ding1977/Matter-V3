/**
 * Qoder implementation of the agent upstream contract.
 *
 * This file is wiring only: credential, catalog, signing, payload, SSE, and
 * quota each have one owner. Failure classification and stream assembly stay
 * in `@matter/llm-agent`.
 *
 * @module @matter/llm-agent-qoder/upstream
 */

import {
  AgentFailureError,
  DEFAULT_IMAGE_MAX_BYTES,
  DEFAULT_IMAGE_MAX_DIMENSION,
  SingleAccountPool,
  connectGuard,
  idleGuardedBody,
  isTimeoutError,
  resolveAgentTimeouts,
  type AgentAccount,
  type AgentAccountPool,
  type AgentChatRequest,
  type AgentChatCall,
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
import { homedir } from "node:os"
import { fetchQoderCatalog } from "./catalog.ts"
import { resolveQoderPat, type QoderPatResult } from "./pat.ts"
import { QoderCredentialStore, type QoderCredential } from "./credential.ts"
import { httpFailure } from "./errors.ts"
import { buildQoderPayload } from "./messages.ts"
import { fetchQoderQuota } from "./quota.ts"
import { authHeaders, encodeBody } from "./signing.ts"
import { translateQoderStream } from "./stream.ts"

/** Qoder site whose login state and endpoints this upstream uses. */
export type QoderRegion = "cn" | "global"

/** Options for one Qoder upstream. */
export interface QoderOptions {
  /** Site to use; defaults to the domestic site. */
  readonly region?: QoderRegion
  /** CLI config directory override. */
  readonly configDir?: string
  /** Gateway base URL override. */
  readonly baseUrl?: string
  /** OpenAPI base URL override. */
  readonly openApiBaseUrl?: string
  /** Fetch implementation. */
  readonly fetch?: typeof fetch
  /** Epoch-millisecond clock override. */
  readonly now?: () => number
  /** One-shot request timeout for catalog, quota, and token exchange, in milliseconds. */
  readonly timeoutMs?: number
  /** Connect deadline and stream idle bound for chat requests. */
  readonly timeouts?: AgentTimeoutOptions
  /** PAT or direct token; defaults to the Qoder CLI environment variables. */
  readonly personalAccessToken?: string
  /** Account pool override; defaults to one account. */
  readonly pool?: AgentAccountPool
}

/** Route descriptor for the default Qoder route. */
export const QODER_ROUTE: AgentRouteDescriptor = {
  kind: "agent",
  provider: "qoder-agent",
  upstream: "qoder",
  displayName: "Qoder",
  settingsNs: "llm-agent",
}

/** Qoder subscription upstream. */
export class QoderUpstream implements AgentUpstream {
  /** Vendor protocol id. */
  readonly id = "qoder"
  /** Human-readable vendor name. */
  readonly displayName = "Qoder"
  /** Vendor identity table row. */
  readonly identity = { id: "qoder", displayName: "Qoder", vendor: "qoder" }
  /** Tools are declared by the host; image parts reach the gateway as `image_url` data URLs. */
  readonly capabilities = {
    tools: true,
    parallelToolCalls: true,
    images: true,
    reasoning: true,
    toolExecution: "host" as const,
  }
  /** Local HTTP transport. */
  readonly transport = "local-http" as const
  /** Local CLI login state. */
  readonly credentials
  /** Account pool; defaults to one account. */
  readonly pool: AgentAccountPool
  /** Failure table for Qoder HTTP and in-band errors. */
  readonly failures: FailureTable = {
    provider: "qoder",
    rules: failureRules(),
    fallbackCode: "UNKNOWN",
  }
  /** Explicit retry policy; only transient transport and rate-limit failures retry. */
  readonly retryPolicy: RetryPolicyConfig = {
    mode: "normal",
    maxRetries: 2,
    retryableCodes: ["RATE_LIMIT", "TRANSPORT", "TIMEOUT", "HTTP_500", "HTTP_502", "HTTP_503", "HTTP_504"],
  }
  /** Request images are re-encoded to the gateway's pixel and byte budget. */
  readonly images = {
    supportsImages: true,
    maxWidth: DEFAULT_IMAGE_MAX_DIMENSION,
    maxHeight: DEFAULT_IMAGE_MAX_DIMENSION,
    maxBytes: DEFAULT_IMAGE_MAX_BYTES,
  }
  /** Model-specific reasoning levels override this empty default. */
  readonly efforts = { efforts: [] }
  private readonly store: QoderCredentialStore
  private readonly baseUrl: string
  private readonly openApiBaseUrl: string
  private readonly fetchImpl: typeof fetch
  private readonly now: () => number
  private readonly timeoutMs: number
  private readonly chatTimeouts: ResolvedAgentTimeouts
  private readonly pat?: string
  private patResult?: QoderPatResult

  /**
   * @param options - site, endpoints, fetch, clock, and timeout overrides.
   */
  constructor(options: QoderOptions = {}) {
    const region = REGIONS[options.region ?? "cn"]
    this.store = new QoderCredentialStore({
      configDir: options.configDir ?? `${homeDirectory()}/${region.configDir}`,
    })
    this.credentials = this.store.source()
    this.baseUrl = trimSlash(options.baseUrl ?? region.gateway)
    this.openApiBaseUrl = trimSlash(options.openApiBaseUrl ?? region.openapi)
    this.fetchImpl = options.fetch ?? fetch
    this.now = options.now ?? Date.now
    this.timeoutMs = options.timeoutMs ?? 30_000
    this.chatTimeouts = resolveAgentTimeouts(options.timeouts)
    const pat = options.personalAccessToken
      ?? process.env.QODERCN_PERSONAL_ACCESS_TOKEN
      ?? process.env.QODER_PERSONAL_ACCESS_TOKEN
      ?? process.env.QODER_PAT
    this.pat = pat === undefined || pat.trim() === "" ? undefined : pat.trim()
    this.pool = options.pool ?? new SingleAccountPool({ account: { id: "qoder", label: "Qoder" } })
  }

  /** Observe the Qoder catalog for the one account. */
  async listModels(_account: AgentAccount, signal?: AbortSignal): Promise<readonly AgentModel[]> {
    return fetchQoderCatalog(await this.requireCredential(signal), {
      baseUrl: this.baseUrl,
      fetch: this.fetchImpl,
      ...(signal === undefined ? {} : { signal }),
      timeoutMs: this.timeoutMs,
      now: this.now,
    })
  }

  /** Stream one Qoder chat response. */
  async *stream(
    call: AgentChatCall,
    _account: AgentAccount,
    signal?: AbortSignal,
  ): AsyncIterable<AgentDelta> {
    const { request, images } = call
    const credential = await this.requireCredential(signal)
    const payload = buildQoderPayload(request.model, request, { now: this.now, images })
    if (payload.messages.length === 0) {
      throw new AgentFailureError({ code: "INVALID_REQUEST", message: "Qoder request has no messages" })
    }
    const url = `${this.baseUrl}/algo/api/v2/service/pro/sse/agent_chat_generation?FetchKeys=llm_model_result&AgentId=agent_common&Encode=1`
    const body = encodeBody(JSON.stringify(payload))
    const connect = connectGuard(signal, this.chatTimeouts.connectTimeoutMs)
    let response: Response
    try {
      response = await this.fetchImpl(url, {
        method: "POST",
        headers: {
          ...authHeaders(body, url, credential, this.now),
          "Content-Type": "application/json",
          Accept: "text/event-stream",
          "X-Model-Key": request.model,
          "X-Model-Source": "system",
        },
        body: new Uint8Array(body),
        signal: connect.signal,
      })
    } catch (error) {
      if (signal?.aborted === true || (error instanceof Error && error.name === "AbortError")) {
        throw new AgentFailureError({ code: "ABORTED", message: "Qoder request aborted" })
      }
      if (isTimeoutError(error)) {
        throw new AgentFailureError({
          code: "TIMEOUT",
          message: `Qoder did not answer within ${this.chatTimeouts.connectTimeoutMs}ms`,
          providerCode: "timeout",
        })
      }
      throw new AgentFailureError({
        code: "TRANSPORT",
        message: error instanceof Error ? error.message : String(error),
        providerCode: "transport",
      })
    } finally {
      connect.release()
    }
    if (!response.ok) throw httpFailure(response.status, await response.text().catch(() => ""), "chat")
    if (response.body === null) {
      throw new AgentFailureError({ code: "INVALID_RESPONSE", message: "Qoder response has no body" })
    }
    yield* translateQoderStream(idleGuardedBody(response.body, this.chatTimeouts.streamIdleTimeoutMs), request.model)
  }

  /** Read quota windows through the OpenAPI Bearer endpoint. */
  async quota(_account: AgentAccount, signal?: AbortSignal): Promise<readonly AgentQuotaWindow[]> {
    return fetchQoderQuota(await this.requireCredential(signal), {
      baseUrl: this.openApiBaseUrl,
      fetch: this.fetchImpl,
      ...(signal === undefined ? {} : { signal }),
      timeoutMs: this.timeoutMs,
    })
  }

  private async requireCredential(signal?: AbortSignal): Promise<QoderCredential> {
    const cli = this.store.load()
    if (cli !== undefined) return cli
    if (this.pat === undefined) {
      throw new AgentFailureError({
        code: "MISSING_CREDENTIAL",
        message: "Qoder CLI login not found; run `qoderclicn login` or set QODERCN_PERSONAL_ACCESS_TOKEN",
      })
    }
    const now = this.now()
    if (this.patResult !== undefined
      && (this.patResult.expiresAt === undefined || this.patResult.expiresAt - 60_000 > now)) {
      return this.patResult.credential
    }
    this.patResult = await resolveQoderPat(this.pat, {
      baseUrl: this.openApiBaseUrl,
      fetch: this.fetchImpl,
      timeoutMs: this.timeoutMs,
      ...(signal === undefined ? {} : { signal }),
    })
    return this.patResult.credential
  }
}

/** Build one Qoder upstream with host defaults. */
export function createQoderUpstream(options: QoderOptions = {}): QoderUpstream {
  return new QoderUpstream(options)
}

const REGIONS = {
  cn: {
    configDir: ".qoder-cn",
    gateway: "https://gateway.qoder.com.cn",
    openapi: "https://openapi.qoder.com.cn",
  },
  global: {
    configDir: ".qoder",
    gateway: "https://api1.qoder.sh",
    openapi: "https://openapi.qoder.sh",
  },
} as const

function failureRules(): readonly FailureRule[] {
  const rules: FailureRule[] = [
    { status: 401, code: "AUTH", retryable: false, accountFault: "auth" },
    { status: 403, code: "AUTH", retryable: false, accountFault: "auth" },
    { status: 402, code: "ACCOUNT_QUOTA", retryable: false, accountFault: "quota" },
    { status: 429, code: "RATE_LIMIT", retryable: true, accountFault: "rate-limit" },
    { providerCode: "agent_router", code: "ACCOUNT_QUOTA", retryable: false, accountFault: "quota" },
    { providerCode: "transport", code: "TRANSPORT", retryable: true },
    { providerCode: "timeout", code: "TIMEOUT", retryable: true },
  ]
  for (let status = 500; status <= 599; status += 1) {
    rules.push({ status, code: `HTTP_${status}`, retryable: true })
  }
  return rules
}

function homeDirectory(): string {
  return homedir()
}

function trimSlash(url: string): string {
  return url.endsWith("/") ? url.slice(0, -1) : url
}
