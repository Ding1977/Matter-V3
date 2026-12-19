/**
 * Test-only fake upstream and chunk helpers for contract tests.
 *
 * The fake has no vendor behavior: it replays a scripted delta list or a
 * caller-supplied responder, records requests, and exposes the same contract
 * a real upstream must satisfy.
 *
 * @module @matter/llm-agent/testing
 */

import assert from "node:assert/strict"
import type {
  AdapterRegistrationHandle,
  LlmAdapter,
  LlmModelInfo,
  LlmProviderInfo,
  StreamChunk,
} from "@deepseek-ai/dsh-llm"
import type {
  AgentAccount,
  AgentAccountPool,
  AgentChatRequest,
  AgentChatCall,
  AgentCapabilities,
  AgentImagePolicy,
  AgentCredential,
  AgentDelta,
  AgentEffort,
  AgentModel,
  AgentQuotaWindow,
  AgentUpstream,
  EffortMapping,
} from "./contract.ts"
import type { FailureTable } from "./contract.ts"
import { SingleAccountPool } from "./pool.ts"

/** One scripted fake upstream response. */
export interface FakeAgentScript {
  /** Catalog returned by `listModels`; defaults to one text/tool model. */
  readonly models?: readonly AgentModel[]
  /** Deltas replayed for every stream call. */
  readonly response?: readonly AgentDelta[]
  /** Responder used instead of the replay list. */
  readonly responder?: (request: AgentChatRequest, account: AgentAccount) => AsyncIterable<AgentDelta>
  /** Whether the fake declares image support; defaults to `false`. */
  readonly images?: boolean
  /** Quota windows returned by `quota`. */
  readonly quota?: readonly AgentQuotaWindow[]
  /** Error thrown by `quota`. */
  readonly quotaError?: unknown
  /** Error thrown by `listModels`. */
  readonly catalogError?: unknown
  /** Error thrown by `stream` before any delta. */
  readonly streamError?: unknown
  /** Credential returned by the source; `null` simulates a missing credential. */
  readonly credential?: AgentCredential | null
  /** Failure table override. */
  readonly failures?: FailureTable
  /** Effort table override. */
  readonly efforts?: readonly AgentEffort[]
  /** Account id exposed by the single-account pool. */
  readonly accountId?: string
  /** Account pool override; defaults to a single fake account. */
  readonly pool?: AgentAccountPool
  /** Catalog revision reported by the fake; mutable through {@link FakeAgentUpstream.catalogRevisionOf}. */
  readonly catalogRevision?: () => string | undefined
}

/** Scriptable upstream used by contract tests and vendor package tests. */
export class FakeAgentUpstream implements AgentUpstream {
  /** Vendor protocol id. */
  readonly id = "fake-agent"
  /** Human-readable vendor name. */
  readonly displayName = "Fake Agent"
  /** Vendor identity table row. */
  readonly identity = { id: "fake-agent", displayName: "Fake Agent", vendor: "fake" }
  /** Static capabilities exercised by the fake; image support follows the script. */
  readonly capabilities: AgentCapabilities
  /** In-process transport. */
  readonly transport = "in-process"
  /** Credential source returning the scripted credential. */
  readonly credentials
  /** Single-account pool. */
  readonly pool
  /** Failure table used by classification. */
  readonly failures: FailureTable
  /** Retry policy offered to the adapter. */
  readonly retryPolicy = {
    mode: "normal" as const,
    maxRetries: 1,
    retryableCodes: ["RATE_LIMIT", "HTTP_500"],
  }
  /** Image policy; text-only unless the script declares image support. */
  readonly images: AgentImagePolicy
  /** Default reasoning levels. */
  readonly efforts: EffortMapping
  private readonly script: FakeAgentScript
  /** Requests observed by `stream`, in call order. */
  readonly requests: AgentChatRequest[] = []
  /** Full calls observed by `stream`, including the image bytes read for each. */
  readonly calls: AgentChatCall[] = []
  /** Accounts observed by `stream`, in call order. */
  readonly accounts: AgentAccount[] = []
  /** Number of `listModels` calls observed. */
  catalogCalls = 0

  /**
   * @param script - response, catalog, credential, and failure overrides.
   */
  constructor(script: FakeAgentScript = {}) {
    this.script = script
    const accountId = script.accountId ?? "fake-account"
    this.pool = script.pool ?? new SingleAccountPool({ account: { id: accountId, label: "Fake" } })
    this.credentials = {
      kind: "env" as const,
      freshness: "per-call" as const,
      resolve: async () => (script.credential === null ? undefined : script.credential ?? { value: "fake-credential" }),
    }
    this.images = script.images === true
      ? { supportsImages: true, maxBytes: 1_048_576 }
      : { supportsImages: false }
    this.capabilities = {
      tools: true,
      parallelToolCalls: true,
      images: this.images.supportsImages,
      reasoning: true,
      toolExecution: "host",
    }
    this.failures = script.failures ?? DEFAULT_FAILURES
    this.efforts = { efforts: script.efforts ?? DEFAULT_EFFORTS, defaultEffort: "low" }
  }

  /** Return the scripted catalog or throw the scripted catalog error. */
  async listModels(_account: AgentAccount, _signal?: AbortSignal): Promise<readonly AgentModel[]> {
    this.catalogCalls += 1
    if (this.script.catalogError !== undefined) throw this.script.catalogError
    return this.script.models ?? DEFAULT_MODELS
  }

  /** Fingerprint of the scripted catalog source. */
  catalogRevision(): string | undefined {
    return this.script.catalogRevision?.()
  }

  /** Replay one scripted response. */
  async *stream(
    call: AgentChatCall,
    account: AgentAccount,
    _signal?: AbortSignal,
  ): AsyncIterable<AgentDelta> {
    this.requests.push(call.request)
    this.calls.push(call)
    this.accounts.push(account)
    if (this.script.streamError !== undefined) throw this.script.streamError
    if (this.script.responder !== undefined) {
      yield* this.script.responder(call.request, account)
      return
    }
    yield* this.script.response ?? DEFAULT_RESPONSE
  }

  /** Return the scripted quota windows. */
  async quota(_account: AgentAccount, _signal?: AbortSignal): Promise<readonly AgentQuotaWindow[]> {
    if (this.script.quotaError !== undefined) throw this.script.quotaError
    return this.script.quota ?? DEFAULT_QUOTA
  }
}

/** In-memory `LlmRuntime` substitute for registry tests. */
export class FakeAgentRuntime {
  private readonly adapters = new Map<string, LlmAdapter>()

  /** List models through the registered adapter. */
  async listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    const adapter = this.adapters.get(provider)
    return adapter === undefined ? [] : [...await adapter.listModels(provider)]
  }

  /** Register one adapter batch, mimicking the runtime's all-or-nothing check. */
  registerAdapter(providers: string[], adapter: LlmAdapter): AdapterRegistrationHandle {
    for (const provider of providers) {
      if (this.adapters.has(provider)) throw new Error(`duplicate route ${provider}`)
    }
    for (const provider of providers) this.adapters.set(provider, adapter)
    const handle = (() => {
      for (const provider of providers) {
        if (this.adapters.get(provider) === adapter) this.adapters.delete(provider)
      }
    }) as AdapterRegistrationHandle
    handle.replace = (next: string[]) => {
      for (const provider of next) {
        const owner = this.adapters.get(provider)
        if (owner !== undefined && owner !== adapter) throw new Error(`duplicate route ${provider}`)
      }
      for (const [provider, owner] of this.adapters) {
        if (owner === adapter && !next.includes(provider)) this.adapters.delete(provider)
      }
      for (const provider of next) this.adapters.set(provider, adapter)
    }
    return handle
  }

  /** Current provider metadata. */
  listProviders(): LlmProviderInfo[] {
    return [...this.adapters].map(([id, adapter]) => adapter.providerInfo(id))
  }

  /** Registered route ids. */
  registered(): readonly string[] {
    return [...this.adapters.keys()]
  }
}

/** Build one fake upstream. */
export function createFakeAgentUpstream(script: FakeAgentScript = {}): FakeAgentUpstream {
  return new FakeAgentUpstream(script)
}

/** Collect one chunk stream into an array. */
export async function collectChunks(stream: AsyncIterable<StreamChunk>): Promise<StreamChunk[]> {
  const chunks: StreamChunk[] = []
  for await (const chunk of stream) chunks.push(chunk)
  return chunks
}

/** Return the terminal finish chunk, asserting exactly one exists. */
export function finishOf(chunks: readonly StreamChunk[]): StreamChunk & { type: "finish" } {
  const finishes = chunks.filter((chunk): chunk is StreamChunk & { type: "finish" } => chunk.type === "finish")
  assert.equal(finishes.length, 1, "stream must emit exactly one finish")
  return finishes[0]
}

/** Assert the chunk sequence obeys the core DSH ordering rules. */
export function assertChunkContract(chunks: readonly StreamChunk[]): void {
  const finish = finishOf(chunks)
  const finishIndex = chunks.indexOf(finish)
  assert.equal(finishIndex, chunks.length - 1, "finish must be the last chunk")
  const usageIndexes = chunks.flatMap((chunk, index) => (chunk.type === "usage" ? [index] : []))
  assert.ok(usageIndexes.length <= 1, "at most one usage chunk")
  for (const index of usageIndexes) assert.ok(index < finishIndex, "usage must precede finish")
  const started = new Set<number>()
  for (const [index, chunk] of chunks.entries()) {
    if (chunk.type === "block-start") {
      assert.ok(!started.has(chunk.index), `duplicate block-start ${chunk.index}`)
      started.add(chunk.index)
    }
    if (chunk.type === "block-end") {
      assert.ok(started.has(chunk.index), `block-end ${chunk.index} without start`)
      assert.ok(index < finishIndex, "block-end must precede finish")
    }
  }
}

const DEFAULT_MODELS: readonly AgentModel[] = [
  {
    id: "fake-large",
    name: "Fake Large",
    contextWindow: 200_000,
    maxTokens: 8_192,
    inputModalities: ["text"],
    toolCall: true,
    parallelToolCalls: true,
    reasoning: {
      efforts: [
        { id: "low", name: "Low", wire: "low" },
        { id: "high", name: "High", wire: "high" },
      ],
      defaultEffort: "low",
    },
  },
]

const DEFAULT_RESPONSE: readonly AgentDelta[] = [
  { kind: "text", index: 0, text: "hello" },
  { kind: "usage", usage: { inputTokens: 3, outputTokens: 1 } },
  { kind: "end", reason: "stop" },
]

const DEFAULT_QUOTA: readonly AgentQuotaWindow[] = [
  { id: "daily", label: "Daily", unit: "requests", used: 1, limit: 100 },
]

const DEFAULT_EFFORTS: readonly AgentEffort[] = [
  { id: "low", name: "Low", wire: "low" },
  { id: "high", name: "High", wire: "high" },
]

const DEFAULT_FAILURES: FailureTable = {
  provider: "fake-agent",
  rules: [
    { providerCode: "rate_limit", code: "RATE_LIMIT", retryable: true, accountFault: "rate-limit" },
    { providerCode: "quota", code: "ACCOUNT_QUOTA", retryable: false, accountFault: "quota" },
    { status: 401, code: "AUTH", retryable: false, accountFault: "auth" },
    { status: 500, code: "HTTP_500", retryable: true },
    { providerCode: "invalid", code: "INVALID_RESPONSE", retryable: false },
  ],
  fallbackCode: "UNKNOWN",
}
