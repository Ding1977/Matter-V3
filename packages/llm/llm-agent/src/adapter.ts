/**
 * DSH `LlmAdapter` implementation shared by every agent upstream.
 *
 * The adapter owns request projection, account selection, catalog lookup,
 * stream assembly, and terminal failure chunks. A vendor package implements
 * only `AgentUpstream`.
 *
 * @module @matter/llm-agent/adapter
 */

import { LlmAdapter } from "@deepseek-ai/dsh-llm"
import type {
  GenerateOptions,
  LlmFailure,
  LlmImageRequestPricing,
  LlmModelInfo,
  LlmProviderInfo,
  LlmResolvedModelInfo,
  PreparedAdapterCall,
  ResolvedRetryPolicy,
  StreamChunk,
} from "@deepseek-ai/dsh-llm"
import type { ImageAttachmentRef, ImageRequestTarget } from "@deepseek-ai/dsh-attachment"
import type { AgentAccount, AgentChatRequest, AgentFailure, AgentModel, AgentUpstream } from "./contract.ts"
import { AgentCatalogCache, findAgentModel, toLlmModelInfo, toResolvedModelInfo } from "./catalog.ts"
import { effortForModel, resolveEffort } from "./effort.ts"
import { AgentFailureError, classifyAgentFailure, normalizeAgentFailure } from "./failure.ts"
import { resolveAgentRetryPolicy } from "./retry.ts"
import { AgentDeltaAssembler, failureChunk } from "./stream.ts"
import { validateAgentUpstream } from "./validate.ts"

/** Options for one adapter instance. */
export interface AgentAdapterOptions {
  /** Vendor protocol this adapter dispatches. */
  readonly upstream: AgentUpstream
  /** Registered route id; must not collide with another adapter. */
  readonly provider: string
  /** Catalog cache override, mainly for tests and host tuning. */
  readonly catalog?: AgentCatalogCache
  /** Route-specific selector label; defaults to the upstream display name. */
  readonly displayName?: string
}

interface ResolvedAgentModel {
  readonly model: AgentModel
  readonly info: LlmResolvedModelInfo
}

/** One adapter per registered agent route. */
export class AgentAdapter extends LlmAdapter {
  private readonly upstream: AgentUpstream
  private readonly provider: string
  private readonly displayName: string
  private readonly catalog: AgentCatalogCache
  private readonly retryPolicy: ResolvedRetryPolicy

  /**
   * @param options - upstream, route id, and optional catalog cache.
   */
  constructor(options: AgentAdapterOptions) {
    super()
    if (options.provider.trim() === "") throw new Error("agent adapter provider must be non-empty")
    const errors = validateAgentUpstream(options.upstream)
    if (errors.length > 0) throw new Error(errors.join("; "))
    this.upstream = options.upstream
    this.provider = options.provider
    this.displayName = options.displayName ?? options.upstream.displayName
    this.catalog = options.catalog ?? new AgentCatalogCache(options.upstream)
    this.retryPolicy = resolveAgentRetryPolicy(options.upstream)
  }

  /** Provider display metadata for one owned route. */
  override providerInfo(provider: string): LlmProviderInfo {
    this.assertProvider(provider)
    return { id: this.provider, name: this.displayName }
  }

  /** Retry policy captured for this route. */
  override providerRetryPolicy(provider: string): ResolvedRetryPolicy | undefined {
    return provider === this.provider ? this.retryPolicy : undefined
  }

  /** Vendor image pricing, when the upstream declares one. */
  override imageRequestPricing(provider: string, _model: string): LlmImageRequestPricing | undefined {
    if (provider !== this.provider) return undefined
    const price = this.upstream.images.price
    if (price === undefined) return undefined
    return { priceImages: (images) => price(images) }
  }

  /** Preserve the normalized image unless the vendor policy caps it. */
  override imageRequestTarget(provider: string, _model: string, image: ImageAttachmentRef): ImageRequestTarget {
    this.assertProvider(provider)
    const policy = this.upstream.images
    const maxImageBytes = Math.max(1, policy.maxBytes ?? image.bytes)
    return {
      width: Math.min(image.width, policy.maxWidth ?? image.width),
      height: Math.min(image.height, policy.maxHeight ?? image.height),
      maxImageBytes,
      imageTargetBytes: Math.min(image.bytes, maxImageBytes),
    }
  }

  /** Models the upstream currently advertises for its primary account. */
  override async listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    this.assertProvider(provider)
    const account = this.primaryAccount()
    const models = await this.catalog.models(account)
    return models.map((model) => toLlmModelInfo(this.provider, model))
  }

  /** Exact-model metadata resolved from the current catalog. */
  override async resolveModel(
    provider: string,
    model: string,
    signal?: AbortSignal,
  ): Promise<LlmResolvedModelInfo> {
    this.assertProvider(provider)
    return (await this.resolveAgentModel(model, this.primaryAccount(), signal)).info
  }

  /** Bind one model, account, and catalog generation to the next stream. */
  override async prepareCall(
    provider: string,
    model: string,
    signal?: AbortSignal,
  ): Promise<PreparedAdapterCall> {
    this.assertProvider(provider)
    const account = this.primaryAccount()
    const resolved = await this.resolveAgentModel(model, account, signal)
    return {
      model: resolved.info,
      stream: (options: GenerateOptions) => this.preparedStream(options, account, resolved),
    }
  }

  /** Stream one model call as DSH chunks. */
  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const request = requestOf(options)
    let account: AgentAccount | undefined
    let finished = false
    try {
      account = await this.upstream.pool.acquire(request)
      const resolved = await this.resolveAgentModel(options.model, account, options.signal)
      for await (const chunk of this.streamWithAccount(options, account, resolved, request)) {
        if (chunk.type === "finish") finished = true
        yield chunk
      }
      this.upstream.pool.report(account, { ok: true })
    } catch (error) {
      if (account !== undefined) {
        this.upstream.pool.report(account, { ok: false, failure: attemptFailure(error, options.signal) })
      }
      if (!finished) yield this.failureChunkFor(error, options.signal)
    } finally {
      if (account !== undefined) this.upstream.pool.release(account)
    }
  }

  private async *preparedStream(
    options: GenerateOptions,
    account: AgentAccount,
    resolved: ResolvedAgentModel,
  ): AsyncIterable<StreamChunk> {
    const request = requestOf(options)
    let finished = false
    try {
      for await (const chunk of this.streamWithAccount(options, account, resolved, request)) {
        if (chunk.type === "finish") finished = true
        yield chunk
      }
      this.upstream.pool.report(account, { ok: true })
    } catch (error) {
      this.upstream.pool.report(account, { ok: false, failure: attemptFailure(error, options.signal) })
      if (!finished) yield this.failureChunkFor(error, options.signal)
    } finally {
      this.upstream.pool.release(account)
    }
  }

  private async *streamWithAccount(
    options: GenerateOptions,
    account: AgentAccount,
    resolved: ResolvedAgentModel,
    request: AgentChatRequest,
  ): AsyncIterable<StreamChunk> {
    this.assertRoute(options)
    if (options.model !== resolved.model.id) {
      throw new AgentFailureError({
        code: "INVALID_REQUEST",
        message: `prepared model ${resolved.model.id} cannot stream ${options.model}`,
      })
    }
    const mapping = effortForModel(this.upstream, resolved.model)
    resolveEffort(mapping, options.reasoningEffort)
    const assembler = new AgentDeltaAssembler()
    for await (const delta of this.upstream.stream(request, account, options.signal)) {
      if (delta.kind === "end" && assembler.blockCount === 0) {
        throw new AgentFailureError({
          code: "EMPTY_RESPONSE",
          message: `agent upstream ${this.upstream.id} produced no content`,
        })
      }
      for (const chunk of assembler.push(delta)) yield chunk
    }
    if (!assembler.finished) {
      throw new AgentFailureError({
        code: "INVALID_RESPONSE",
        message: `agent upstream ${this.upstream.id} ended without an end delta`,
      })
    }
  }

  private async resolveAgentModel(
    model: string,
    account: AgentAccount,
    signal?: AbortSignal,
  ): Promise<ResolvedAgentModel> {
    const models = await this.catalog.models(account, signal)
    const found = findAgentModel(models, model)
    if (found === undefined) {
      throw new AgentFailureError({
        code: "UNKNOWN_MODEL",
        message: `agent upstream ${this.upstream.id} does not advertise ${JSON.stringify(model)}`,
      })
    }
    return { model: found, info: toResolvedModelInfo(this.provider, found) }
  }

  private primaryAccount(): AgentAccount {
    const account = this.upstream.pool.accounts()[0]
    if (account === undefined) {
      throw new AgentFailureError({
        code: "MISSING_CREDENTIAL",
        message: `agent upstream ${this.upstream.id} has no account`,
      })
    }
    return account
  }

  private assertProvider(provider: string): void {
    if (provider !== this.provider) {
      throw new AgentFailureError({
        code: "NO_ADAPTER",
        message: `agent adapter owns ${this.provider}, not ${JSON.stringify(provider)}`,
      })
    }
  }

  private assertRoute(options: GenerateOptions): void {
    this.assertProvider(options.provider)
    if (options.model.trim() === "") {
      throw new AgentFailureError({ code: "INVALID_REQUEST", message: "model must be non-empty" })
    }
  }

  private failureChunkFor(error: unknown, signal?: AbortSignal): StreamChunk {
    if (isAbort(error, signal)) {
      return failureChunk({ code: "ABORTED", message: "agent stream aborted" }, true)
    }
    const classified = classifyAgentFailure(this.upstream.failures, error)
    return failureChunk(classified.failure, false)
  }
}

function isAbort(error: unknown, signal?: AbortSignal): boolean {
  return signal?.aborted === true
    || (error instanceof Error && error.name === "AbortError")
    || (error instanceof AgentFailureError && error.failure.code === "ABORTED")
}

function attemptFailure(error: unknown, signal?: AbortSignal): AgentFailure {
  if (isAbort(error, signal)) return { code: "ABORTED", message: "agent stream aborted" }
  return normalizeAgentFailure(error)
}

function requestOf(options: GenerateOptions): AgentChatRequest {
  const { provider: _provider, ...request } = options
  return request
}
