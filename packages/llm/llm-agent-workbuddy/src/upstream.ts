/**
 * WorkBuddy implementation of the agent upstream contract.
 *
 * This is a best-effort upstream: the App catalog and the OpenAI-compatible
 * chat endpoint are stable enough to implement, but the channel check may
 * change without notice. The default instruction rewrite is the compatibility
 * boundary; callers can turn it off when the upstream stops rejecting DSH.
 *
 * @module @matter/llm-agent-workbuddy/upstream
 */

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
import { readWorkBuddyCatalog, workbuddyCatalogRevision, workbuddyModels, type WorkBuddyCatalogOptions } from "./catalog.ts"
import { WorkBuddyCredentialStore, type WorkBuddyCredentialOptions } from "./credential.ts"
import { httpFailure } from "./errors.ts"
import { buildWorkBuddyBody, toolRoundTripViolations } from "./messages.ts"
import { translateWorkBuddyStream } from "./stream.ts"

/** Options for one WorkBuddy upstream. */
export interface WorkBuddyOptions {
  /** Explicit key; normally injected from the host credential seam. */
  readonly apiKey?: string
  /** Lazy key resolver. */
  readonly resolveCredential?: () => Promise<string | undefined> | string | undefined
  /** Account pool override; defaults to one account. */
  readonly pool?: AgentAccountPool
  /** Environment override. */
  readonly env?: Readonly<Record<string, string | undefined>>
  /** Catalog cache directory or file. */
  readonly cacheDir?: string
  /** Explicit catalog file. */
  readonly cacheFile?: string
  /** Inference host override. */
  readonly baseUrl?: string
  /** Fetch implementation. */
  readonly fetch?: typeof fetch
  /** One-shot request timeout for catalog reads, in milliseconds. */
  readonly timeoutMs?: number
  /** Connect deadline and stream idle bound for chat requests. */
  readonly timeouts?: AgentTimeoutOptions
  /** Rewrite only the outbound instruction copy for the channel check; defaults to on. */
  readonly rewriteProductName?: boolean
}

/** Route descriptor for the default WorkBuddy route. */
export const WORKBUDDY_ROUTE: AgentRouteDescriptor = {
  kind: "agent",
  provider: "workbuddy-agent",
  upstream: "workbuddy",
  displayName: "WorkBuddy",
  settingsNs: "llm-agent",
}

/** WorkBuddy upstream. */
export class WorkBuddyUpstream implements AgentUpstream {
  /** Vendor protocol id. */
  readonly id = "workbuddy"
  /** Human-readable vendor name. */
  readonly displayName = "WorkBuddy"
  /** Vendor identity table row. */
  readonly identity = { id: "workbuddy", displayName: "WorkBuddy", vendor: "tencent" }
  /** Tools are declared by the host; images are text-placeholdered in M3. */
  readonly capabilities = {
    tools: true,
    parallelToolCalls: true,
    images: true,
    reasoning: true,
    toolExecution: "host" as const,
  }
  /** Local HTTP transport. */
  readonly transport = "local-http" as const
  /** Engine-seam credential. */
  readonly credentials
  /** Account pool; defaults to one account. */
  readonly pool: AgentAccountPool
  /** Failure table. */
  readonly failures: FailureTable = {
    provider: "workbuddy",
    rules: failureRules(),
    fallbackCode: "UNKNOWN",
  }
  /** Explicit retry policy for transient failures only. */
  readonly retryPolicy: RetryPolicyConfig = {
    mode: "normal",
    maxRetries: 2,
    retryableCodes: ["RATE_LIMIT", "TRANSPORT", "TIMEOUT", "HTTP_500", "HTTP_502", "HTTP_503", "HTTP_504"],
  }
  /** Request images are re-encoded to the endpoint's pixel and byte budget. */
  readonly images = {
    supportsImages: true,
    maxWidth: DEFAULT_IMAGE_MAX_DIMENSION,
    maxHeight: DEFAULT_IMAGE_MAX_DIMENSION,
    maxBytes: DEFAULT_IMAGE_MAX_BYTES,
  }
  /** Model-specific reasoning levels override this empty default. */
  readonly efforts = { efforts: [] }
  private readonly store: WorkBuddyCredentialStore
  private readonly catalog: WorkBuddyCatalogOptions
  private readonly baseUrl: string
  private readonly fetchImpl: typeof fetch
  private readonly timeoutMs: number
  private readonly chatTimeouts: ResolvedAgentTimeouts
  private readonly rewriteProductName: boolean

  /**
   * @param options - credential, catalog, endpoint, fetch, and compatibility options.
   */
  constructor(options: WorkBuddyOptions = {}) {
    const credentialOptions: WorkBuddyCredentialOptions = {
      ...(options.apiKey === undefined ? {} : { apiKey: options.apiKey }),
      ...(options.resolveCredential === undefined ? {} : { resolveCredential: options.resolveCredential }),
      ...(options.env === undefined ? {} : { env: options.env }),
    }
    this.store = new WorkBuddyCredentialStore(credentialOptions)
    this.credentials = this.store.source()
    this.catalog = {
      ...(options.cacheDir === undefined ? {} : { cacheDir: options.cacheDir }),
      ...(options.cacheFile === undefined ? {} : { cacheFile: options.cacheFile }),
    }
    this.baseUrl = trimSlash(options.baseUrl ?? "https://copilot.tencent.com")
    this.fetchImpl = options.fetch ?? fetch
    this.timeoutMs = options.timeoutMs ?? 30_000
    this.chatTimeouts = resolveAgentTimeouts(options.timeouts)
    this.rewriteProductName = options.rewriteProductName !== false
    this.pool = options.pool ?? new SingleAccountPool({ account: { id: "workbuddy", label: "WorkBuddy" } })
  }

  /** Read the App catalog. */
  async listModels(_account: AgentAccount, _signal?: AbortSignal): Promise<readonly AgentModel[]> {
    return workbuddyModels(readWorkBuddyCatalog(this.catalog))
  }

  /** Fingerprint the App catalog cache file. */
  catalogRevision(): string | undefined {
    return workbuddyCatalogRevision(this.catalog)
  }

  /** Stream one chat request, retrying only before the first delta. */
  async *stream(
    call: AgentChatCall,
    _account: AgentAccount,
    signal?: AbortSignal,
  ): AsyncIterable<AgentDelta> {
    const { request, images } = call
    const apiKey = await this.requireCredential()
    const { body } = buildWorkBuddyBody(request.model, request, {
      rewriteProductName: this.rewriteProductName,
      images,
    })
    if (body.messages.length === 0) {
      throw new AgentFailureError({ code: "INVALID_REQUEST", message: "WorkBuddy request has no messages" })
    }
    const violations = toolRoundTripViolations(body.messages)
    if (violations.length > 0) {
      throw new AgentFailureError({
        code: "INVALID_REQUEST",
        message: `WorkBuddy tool round-trip is incomplete: ${violations.join("; ")}`,
      })
    }
    const url = `${this.baseUrl}/v2/chat/completions`
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      const connect = connectGuard(signal, this.chatTimeouts.connectTimeoutMs)
      let response: Response
      try {
        response = await this.fetchImpl(url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "text/event-stream",
            Authorization: `Bearer ${apiKey}`,
            "User-Agent": "CLI/2.63.2 CodeBuddy/2.63.2",
          },
          body: JSON.stringify(body),
          signal: connect.signal,
        })
      } catch (error) {
        if (signal?.aborted === true || (error instanceof Error && error.name === "AbortError")) {
          throw new AgentFailureError({ code: "ABORTED", message: "WorkBuddy request aborted" })
        }
        const timedOut = isTimeoutError(error)
        const failure = new AgentFailureError({
          code: timedOut ? "TIMEOUT" : "TRANSPORT",
          message: timedOut
            ? `WorkBuddy did not answer within ${this.chatTimeouts.connectTimeoutMs}ms`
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
        throw new AgentFailureError({ code: "INVALID_RESPONSE", message: "WorkBuddy response has no body" })
      }
      let emitted = false
      try {
        const guarded = idleGuardedBody(response.body, this.chatTimeouts.streamIdleTimeoutMs)
        for await (const delta of translateWorkBuddyStream(guarded, request.model)) {
          emitted = true
          yield delta
        }
        return
      } catch (error) {
        const idle = asStreamIdleFailure(error, "WorkBuddy", this.chatTimeouts.streamIdleTimeoutMs)
        if (idle !== undefined) {
          if (!emitted && attempt < 2) continue
          throw idle
        }
        if (!emitted && attempt < 2 && retryable(error, signal)) continue
        throw error
      }
    }
  }

  /** WorkBuddy does not expose a quota window in this milestone. */
  async quota(_account: AgentAccount, _signal?: AbortSignal): Promise<readonly AgentQuotaWindow[]> {
    return []
  }

  private async requireCredential(): Promise<string> {
    const key = await this.store.load()
    if (key === undefined) {
      throw new AgentFailureError({
        code: "MISSING_CREDENTIAL",
        message: "WorkBuddy key not found; set CODEBUDDY_API_KEY or WORKBUDDY_API_KEY",
      })
    }
    return key
  }
}

/** Build one WorkBuddy upstream with host defaults. */
export function createWorkBuddyUpstream(options: WorkBuddyOptions = {}): WorkBuddyUpstream {
  return new WorkBuddyUpstream(options)
}

function failureRules(): readonly FailureRule[] {
  const rules: FailureRule[] = [
    { status: 401, code: "AUTH", retryable: false, accountFault: "auth" },
    { status: 403, code: "AUTH", retryable: false, accountFault: "auth" },
    { status: 429, code: "RATE_LIMIT", retryable: true, accountFault: "rate-limit" },
    { providerCode: "WB_11128", code: "INVALID_REQUEST", retryable: false },
    { providerCode: "WB_1001", code: "AUTH", retryable: false, accountFault: "auth" },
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
  const failure = error !== null && typeof error === "object" ? Reflect.get(error, "failure") : undefined
  const code = failure !== null && typeof failure === "object" ? Reflect.get(failure, "code") : undefined
  return code === "RATE_LIMIT" || code === "TRANSPORT" || code === "TIMEOUT"
    || (typeof code === "string" && code.startsWith("HTTP_5"))
}

function trimSlash(url: string): string {
  return url.endsWith("/") ? url.slice(0, -1) : url
}
