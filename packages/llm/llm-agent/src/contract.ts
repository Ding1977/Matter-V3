/**
 * Vendor-neutral contract for one subscription agent upstream.
 *
 * The contract deliberately reuses the DSH request, tool, usage, and replay
 * vocabulary. A vendor package translates only its private protocol; the
 * shared adapter owns the DSH stream and failure semantics.
 *
 * @module @matter/llm-agent/contract
 */

import type {
  GenerateOptions,
  ImageBlock,
  LlmImageRequestPrice,
  ModelModality,
  ReplayEnvelope,
  RetryPolicyConfig,
  TokenUsage,
} from "@deepseek-ai/dsh-llm"

/** One request a vendor upstream understands, minus the registered route id. */
export type AgentChatRequest = Omit<GenerateOptions, "provider">

/**
 * One request plus the image bytes this route may send for it.
 *
 * The adapter reads the referenced attachments once, before the vendor call,
 * so a vendor package only decides where the parts go on its own wire. A
 * reference that could not be read is absent from `images`; the vendor
 * projects it to visible placeholder text.
 */
export interface AgentChatCall {
  /** Request as the caller sent it. */
  readonly request: AgentChatRequest
  /** Data URLs keyed by attachment id; empty when nothing was readable. */
  readonly images: ReadonlyMap<string, string>
}

/** Final outcome a vendor upstream reports for one response. */
export type AgentFinishReason = "stop" | "tool-calls" | "max-tokens"

/** Visible text delta owned by one response block. */
export interface AgentTextDelta {
  readonly kind: "text"
  /** Block index; deltas sharing one index form one text block. */
  readonly index: number
  readonly text: string
}

/** Reasoning delta owned by one response block. */
export interface AgentThinkingDelta {
  readonly kind: "thinking"
  /** Block index; deltas sharing one index form one reasoning block. */
  readonly index: number
  readonly text: string
}

/** One partial tool call, correlated by block index and vendor call id. */
export interface AgentToolDelta {
  readonly kind: "tool"
  /** Block index; deltas sharing one index form one tool-call block. */
  readonly index: number
  /** Vendor-issued call id; must stay stable for the whole block. */
  readonly id: string
  /** Tool name; required on the first delta of the block. */
  readonly name?: string
  /** Raw JSON argument fragment exactly as the vendor sent it. */
  readonly argumentsDelta: string
}

/** Token accounting reported before the terminal end delta. */
export interface AgentUsageDelta {
  readonly kind: "usage"
  readonly usage: TokenUsage
}

/** Terminal delta describing why the vendor stopped. */
export interface AgentEndDelta {
  readonly kind: "end"
  readonly reason: AgentFinishReason
  /** Adapter-private replay state when the vendor response can be replayed. */
  readonly replayState?: ReplayEnvelope
}

/** One vendor-neutral response delta. */
export type AgentDelta = AgentTextDelta | AgentThinkingDelta | AgentToolDelta | AgentUsageDelta | AgentEndDelta

/** Serializable failure facts a vendor upstream reports. */
export interface AgentFailure {
  /** Stable DSH failure code, or a provider HTTP status code. */
  readonly code: string
  /** Human-readable diagnostic summary; never contains a credential. */
  readonly message: string
  /** Vendor HTTP status when one was observed. */
  readonly status?: number
  /** Vendor-native error code used only for failure-table matching. */
  readonly providerCode?: string
  /** Positive provider-requested retry delay in milliseconds. */
  readonly retryAfterMs?: number
  /** Opaque vendor request id retained for diagnostics. */
  readonly requestId?: string
}

/** One failure-table rule mapping one vendor signal to one DSH failure code. */
export interface FailureRule {
  /** Vendor-native error code, matched exactly. */
  readonly providerCode?: string
  /** Vendor HTTP status, matched exactly. */
  readonly status?: number
  /** DSH failure code the signal maps to. */
  readonly code: string
  /** Whether the retry policy may retry this failure. */
  readonly retryable: boolean
  /** Account-level consequence carried to diagnostics and account selection. */
  readonly accountFault?: "quota" | "auth" | "rate-limit"
}

/** Ordered failure classification table owned by one vendor upstream. */
export interface FailureTable {
  /** Vendor protocol id the table describes. */
  readonly provider: string
  /** Rules in match order; every rule needs at least one matcher. */
  readonly rules: readonly FailureRule[]
  /** Code used when no rule matches; must be `UNKNOWN` and non-retryable. */
  readonly fallbackCode: string
}

/** One selectable reasoning level and the vendor wire value it sends. */
export interface AgentEffort {
  /** Stable request-side level id. */
  readonly id: string
  /** Human-readable label. */
  readonly name: string
  /** Vendor wire value; `null` means the vendor receives no effort field. */
  readonly wire: string | null
}

/** Reasoning levels one upstream or one model exposes. */
export interface EffortMapping {
  /** Levels from weakest to strongest. */
  readonly efforts: readonly AgentEffort[]
  /** Default level used when the request names none. */
  readonly defaultEffort?: string
}

/** Modalities a vendor upstream can accept on the wire. */
export interface AgentCapabilities {
  /** Whether the upstream accepts tool declarations. */
  readonly tools: boolean
  /** Whether the upstream may emit parallel tool calls. */
  readonly parallelToolCalls: boolean
  /** Whether the upstream accepts image content. */
  readonly images: boolean
  /** Whether the upstream exposes selectable reasoning levels. */
  readonly reasoning: boolean
  /** Whether tools execute upstream or come back to the host loop. */
  readonly toolExecution: "upstream" | "host"
}

/** Transport a vendor upstream uses to reach its service. */
export type AgentTransport = "in-process" | "spawn-stdio" | "local-http" | "file-bridge"

/** Health state reported by one optional upstream probe. */
export type AgentHealthStatus = "ok" | "degraded" | "unavailable"

/** Optional health probe an upstream exposes for diagnostics. */
export interface AgentHealthProbe {
  /**
   * Probe the upstream without changing durable state.
   * @param signal - cancellation supplied by the caller.
   * @returns the observed health state.
   */
  probe(signal?: AbortSignal): Promise<AgentHealthStatus>
}

/** One model fact a vendor upstream advertises. */
export interface AgentModel {
  /** Model id accepted by the vendor protocol. */
  readonly id: string
  /** Human-readable model name. */
  readonly name: string
  /** Optional user-facing description. */
  readonly description?: string
  /** Combined request and response capacity in tokens. */
  readonly contextWindow?: number
  /** Maximum output tokens the vendor accepts. */
  readonly maxTokens?: number
  /** Accepted request modalities; absent means unknown. */
  readonly inputModalities?: readonly ModelModality[]
  /** Whether this model accepts tool declarations. */
  readonly toolCall: boolean
  /** Whether this model may emit parallel tool calls. */
  readonly parallelToolCalls?: boolean
  /** Whether this model accepts image content. */
  readonly images?: boolean
  /** Model-specific reasoning levels, overriding the upstream default. */
  readonly reasoning?: EffortMapping
  /**
   * Relative billing multiplier for one unit of plan credits, as the vendor
   * publishes it (`1` is the vendor's own baseline). Absent when the vendor
   * discloses no per-model rate; the value is never a currency amount.
   */
  readonly creditMultiplier?: number
  /** Published per-million-token rates, when the vendor lists a token price. */
  readonly cost?: AgentTokenCost
}

/** One vendor's published per-million-token rates. */
export interface AgentTokenCost {
  /** Input price per million tokens. */
  readonly input: number
  /** Output price per million tokens. */
  readonly output: number
  /** Cache-read price per million tokens. */
  readonly cacheRead?: number
  /** Currency the rates are quoted in. */
  readonly currency: string
}

/** One credential value resolved for an upstream call. */
export interface AgentCredential {
  /** Secret value; implementations must not log it. */
  readonly value: string
  /** ISO timestamp after which the credential is known to fail. */
  readonly expiresAt?: string
  /** Account identity the credential belongs to, when the source knows it. */
  readonly accountId?: string
}

/** Where an upstream credential comes from. */
export type AgentCredentialKind = "local-client-state" | "bridge" | "env" | "engine-seam"

/** Whether a credential source is read for every call or cached internally. */
export type AgentCredentialFreshness = "per-call" | "cached"

/** Credential policy owned by one vendor upstream. */
export interface AgentCredentialSource {
  /** Source family, used by diagnostics and settings copy. */
  readonly kind: AgentCredentialKind
  /** Whether the source is read on every call. */
  readonly freshness: AgentCredentialFreshness
  /** Deployment artifact the source depends on, such as a bridge extension. */
  readonly deployment?: string
  /**
   * Resolve the current credential.
   * @param signal - cancellation for local reads.
   * @returns the credential, or undefined when none is available.
   */
  resolve(signal?: AbortSignal): Promise<AgentCredential | undefined>
  /** Derive the known expiry without network I/O. */
  readonly expiry?: (credential: AgentCredential) => Date | undefined
  /** Refresh an expired credential; omitted when the vendor has no refresh path. */
  readonly refresh?: (credential: AgentCredential) => Promise<AgentCredential>
}

/** One vendor account an upstream can dispatch with. */
export interface AgentAccount {
  /** Stable account id inside one upstream. */
  readonly id: string
  /** Human-readable label for diagnostics. */
  readonly label?: string
  /** Credential reference when the host stores the secret elsewhere. */
  readonly credentialRef?: string
  /** Non-secret account facts such as a region or subscription tier. */
  readonly metadata?: Readonly<Record<string, string>>
}

/** Outcome reported back to an account pool after one attempt. */
export interface AgentAttemptOutcome {
  /** Whether the attempt produced a usable response. */
  readonly ok: boolean
  /** Classified failure when the attempt failed. */
  readonly failure?: AgentFailure
}

/** Account selection contract; M0 ships the single-account implementation. */
export interface AgentAccountPool {
  /** Number of accounts the pool can dispatch. */
  readonly size: number
  /** Every account the pool knows, in selection order. */
  readonly accounts: () => readonly AgentAccount[]
  /**
   * Select an account for one request.
   * @param request - request being dispatched.
   * @returns the selected account.
   */
  acquire(request: AgentChatRequest): Promise<AgentAccount>
  /**
   * Record one attempt outcome for cooldown and health tracking.
   * @param account - account the attempt used.
   * @param outcome - classified attempt result.
   */
  report(account: AgentAccount, outcome: AgentAttemptOutcome): void
  /**
   * Release a selected account after the stream settles.
   * @param account - account the attempt used.
   */
  release(account: AgentAccount): void
}

/** Unit of one quota window. */
export type AgentQuotaUnit = "requests" | "tokens" | "credits" | "percent"

/** One vendor quota window exposed beside the model catalog. */
export interface AgentQuotaWindow {
  /** Stable window id inside one upstream. */
  readonly id: string
  /** Human-readable window label. */
  readonly label: string
  /** Unit of `used` and `limit`. */
  readonly unit: AgentQuotaUnit
  /** Consumed amount in `unit`. */
  readonly used: number
  /** Window capacity in `unit`; absent when the vendor reports consumption only. */
  readonly limit?: number
  /** ISO timestamp when the window resets, when the vendor reports it. */
  readonly resetsAt?: string
  /** Account the window belongs to. */
  readonly accountId?: string
}

/** Request-image policy owned by one upstream. */
export interface AgentImagePolicy {
  /** Whether the upstream accepts image content. */
  readonly supportsImages: boolean
  /** Maximum request width in pixels. */
  readonly maxWidth?: number
  /** Maximum request height in pixels. */
  readonly maxHeight?: number
  /** Hard encoded-byte limit one image may use. */
  readonly maxBytes?: number
  /** Maximum image occurrences one request may carry. */
  readonly maxImages?: number
  /** Whether the byte budget counts raw bytes or base64 length. */
  readonly representation?: "raw" | "base64"
  /** Provider-side visual-token pricing; omitted when the upstream declares none. */
  readonly price?: (images: readonly ImageBlock[]) => readonly LlmImageRequestPrice[]
}

/** Display identity of one vendor protocol. */
export interface ProviderIdentity {
  /** Stable vendor id. */
  readonly id: string
  /** Human-readable vendor name. */
  readonly displayName: string
  /** Vendor family used by diagnostics. */
  readonly vendor: string
  /** Wire version the adapter targets, when the vendor exposes one. */
  readonly wireVersion?: string
}

/** One subscription agent upstream. */
export interface AgentUpstream {
  /** Stable vendor protocol id. */
  readonly id: string
  /** Human-readable vendor name. */
  readonly displayName: string
  /** Vendor identity table row. */
  readonly identity: ProviderIdentity
  /** Static capabilities of the vendor protocol. */
  readonly capabilities: AgentCapabilities
  /** Transport used to reach the vendor. */
  readonly transport: AgentTransport
  /** Optional health probe. */
  readonly health?: AgentHealthProbe
  /** Credential policy. */
  readonly credentials: AgentCredentialSource
  /** Account selection policy. */
  readonly pool: AgentAccountPool
  /** Failure classification table. */
  readonly failures: FailureTable
  /** Vendor-owned retry policy. */
  readonly retryPolicy: RetryPolicyConfig
  /** Request-image policy. */
  readonly images: AgentImagePolicy
  /** Default reasoning levels; models may override them. */
  readonly efforts: EffortMapping
  /**
   * List models the vendor currently advertises for one account.
   * @param account - account the catalog read uses.
   * @param signal - cancellation for the vendor request.
   * @returns vendor models in the vendor's preferred order.
   */
  listModels(account: AgentAccount, signal?: AbortSignal): Promise<readonly AgentModel[]>
  /**
   * Cheap fingerprint of the vendor's catalog source, such as the local file
   * modification time. A changed value forces the next read past the TTL.
   * @returns the revision, or `undefined` when the source cannot be fingerprinted.
   */
  catalogRevision?(): string | undefined
  /**
   * Stream one vendor-neutral request.
   * @param call - request plus the image bytes read for this attempt.
   * @param account - account the attempt uses.
   * @param signal - cancellation that the implementation must honor.
   * @returns vendor-neutral deltas ending in exactly one `end`.
   */
  stream(call: AgentChatCall, account: AgentAccount, signal?: AbortSignal): AsyncIterable<AgentDelta>
  /**
   * Read quota windows for one account.
   * @param account - account the read uses.
   * @param signal - cancellation for the vendor request.
   * @returns quota windows in display order.
   */
  quota(account: AgentAccount, signal?: AbortSignal): Promise<readonly AgentQuotaWindow[]>
}

export type { RetryPolicyConfig } from "@deepseek-ai/dsh-llm"

export type { TokenUsage } from "@deepseek-ai/dsh-llm"
