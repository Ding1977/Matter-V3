/**
 * DSH LLM adapter for the mail AI provider seam.
 *
 * The plugin talks to the host LLM runtime structurally instead of importing its
 * runtime classes, so the mail bundle remains a standalone terminal package while
 * still using the host's configured default provider/model and credentials.
 */
import type {} from '@deepseek-ai/dsh-llm/types'
import { MailError } from '../domain/errors.ts'
import type { AiCompletionRequest, AiCompletionResult, AiProvider, AiProviderStatus } from './provider.ts'

declare module '@deepseek-ai/dsh-llm/types' {
  interface LlmRequestPurposeMap {
    'mail-ai': true
  }
}

type JsonRecord = Record<string, unknown>

interface LlmChunkLike {
  type?: unknown
  text?: unknown
  blockType?: unknown
  block?: { type?: unknown }
  reason?: { kind?: unknown; failure?: { code?: unknown; message?: unknown } }
}

interface LlmPreparedCallLike {
  readonly config?: JsonRecord
  stream(options: JsonRecord): AsyncIterable<LlmChunkLike>
}

interface LlmModelMetadataLike {
  reasoning?: { efforts?: ReadonlyArray<{ id?: unknown }> }
}

type ConfigureCallLike = (controls: JsonRecord, model: LlmModelMetadataLike) => JsonRecord

interface LlmRuntimeLike {
  listProviders(): readonly { id?: unknown; name?: unknown }[]
  listModels(provider: string): Promise<readonly { id?: unknown; name?: unknown }[]>
  resolveModelInfo?(provider: string, model: string, signal?: AbortSignal): Promise<unknown>
  prepareCall(config: JsonRecord, signal?: AbortSignal, configure?: ConfigureCallLike): Promise<LlmPreparedCallLike>
}

interface DefaultModelLike {
  currentSelection(): { provider?: unknown; model?: unknown; reasoningEffort?: unknown }
}

export interface LlmServiceAccess {
  llm?: unknown
  defaultModel?: unknown
}

interface ResolvedRoute {
  provider: string
  model: string
  reasoningEffort?: unknown
}

const DEFAULT_TIMEOUT_MS = 60_000
const DEFAULT_MAX_RESPONSE_BYTES = 200_000

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null
}

function asRuntime(access: LlmServiceAccess): { llm: LlmRuntimeLike; defaultModel?: DefaultModelLike } {
  const llm = access.llm as Partial<LlmRuntimeLike> | undefined
  if (!llm || typeof llm.listProviders !== 'function' || typeof llm.listModels !== 'function' || typeof llm.prepareCall !== 'function') {
    throw new MailError('capability_unavailable', 'DSH LLM service is not available.')
  }
  const defaultModel = access.defaultModel as Partial<DefaultModelLike> | undefined
  return {
    llm: llm as LlmRuntimeLike,
    ...(typeof defaultModel?.currentSelection === 'function' ? { defaultModel: defaultModel as DefaultModelLike } : {}),
  }
}

function defaultSelection(defaultModel: DefaultModelLike | undefined): ResolvedRoute | undefined {
  if (!defaultModel) return undefined
  try {
    const selection = defaultModel.currentSelection()
    if (!isRecord(selection)) return undefined
    if (typeof selection.provider !== 'string' || selection.provider.length === 0 || selection.provider.length > 200) return undefined
    if (typeof selection.model !== 'string' || selection.model.length === 0 || selection.model.length > 300) return undefined
    return {
      provider: selection.provider,
      model: selection.model,
      ...(selection.reasoningEffort === undefined ? {} : { reasoningEffort: selection.reasoningEffort }),
    }
  } catch {
    return undefined
  }
}

async function resolveRoute(access: LlmServiceAccess): Promise<ResolvedRoute> {
  const { llm, defaultModel } = asRuntime(access)
  let providers: Array<{ id: string; name?: string }>
  try {
    providers = llm.listProviders()
      .filter((row): row is { id: string; name?: unknown } => isRecord(row) && typeof row.id === 'string' && row.id.length > 0)
      .slice(0, 50)
      .map(row => ({ id: row.id, ...(typeof row.name === 'string' ? { name: row.name } : {}) }))
  } catch {
    throw new MailError('capability_unavailable', 'The DSH model registry could not be read.')
  }
  if (providers.length === 0) {
    throw new MailError('capability_unavailable', 'No AI model provider is configured in DSH.', { reason: 'no_model' })
  }
  const preferred = defaultSelection(defaultModel)
  if (preferred && providers.some(provider => provider.id === preferred.provider)) return preferred
  for (const provider of providers) {
    try {
      const models = await llm.listModels(provider.id)
      const model = models.find(row => isRecord(row) && typeof row.id === 'string' && row.id.length > 0 && row.id.length <= 300)
      if (model && typeof model.id === 'string') return { provider: provider.id, model: model.id }
    } catch {
      // A failing provider catalog must not hide another working provider route.
    }
  }
  throw new MailError('capability_unavailable', 'No AI model is available from the configured DSH providers.', { reason: 'no_model' })
}

function failureCode(error: unknown): string {
  if (!isRecord(error)) return ''
  if (typeof error.code === 'string') return error.code
  const failure = error.failure
  if (isRecord(failure) && typeof failure.code === 'string') return failure.code
  return ''
}

function mapLlmFailure(code: string): MailError {
  if (code === 'RATE_LIMIT' || code === 'QUOTA' || code === 'ACCOUNT_QUOTA') {
    return new MailError('rate_limited', 'The AI provider is busy or out of quota. Try again later.')
  }
  if (code === 'CONTEXT_WINDOW_EXCEEDED') {
    return new MailError('invalid_request', 'This mail content is too long for the selected AI model.', { reason: 'too_long' })
  }
  if (code === 'AUTH' || code === 'INVALID_CREDENTIAL' || code === 'ACCOUNT_SIGN_IN_REQUIRED'
    || code === 'ACCOUNT_TOKEN_INVALID' || code === 'MISSING_CREDENTIAL' || code === 'NO_CREDENTIAL_STORE') {
    return new MailError('capability_unavailable', 'The AI provider is not configured. Check DSH model settings.', { reason: 'no_model' })
  }
  if (code === 'NO_ADAPTER' || code === 'UNKNOWN_MODEL' || code === 'NO_DISCOVERY' || code === 'DISCOVERY_FAILED'
    || code.startsWith('INVALID_MODEL') || code === 'MODEL_UNSUPPORTED') {
    return new MailError('capability_unavailable', 'The selected AI model is not available in DSH.', { reason: 'no_model' })
  }
  if (code === 'ABORTED' || code === 'TIMEOUT') {
    return new MailError('unavailable', 'The AI request timed out. Try again.')
  }
  return new MailError('unavailable', 'The AI provider could not complete the request.')
}

function toMailError(error: unknown, signal: AbortSignal, timedOut: () => boolean): MailError {
  if (error instanceof MailError) return error
  if (signal.aborted) {
    return new MailError('unavailable', timedOut() ? 'The AI request timed out. Try again.' : 'The AI request was cancelled.')
  }
  const code = failureCode(error)
  if (code) return mapLlmFailure(code)
  return new MailError('unavailable', 'The AI provider could not complete the request.')
}

function combineSignals(timeout: AbortSignal, external: AbortSignal | undefined): AbortSignal {
  return external ? AbortSignal.any([external, timeout]) : timeout
}

export function createLlmAiProvider(
  getServices: () => LlmServiceAccess,
  options: { timeoutMs?: number; maxResponseBytes?: number } = {},
): AiProvider {
  const timeoutMs = typeof options.timeoutMs === 'number' && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
    ? Math.min(options.timeoutMs, 300_000)
    : DEFAULT_TIMEOUT_MS
  const maxResponseBytes = typeof options.maxResponseBytes === 'number' && Number.isFinite(options.maxResponseBytes) && options.maxResponseBytes > 0
    ? Math.min(options.maxResponseBytes, 2_000_000)
    : DEFAULT_MAX_RESPONSE_BYTES

  async function complete(request: AiCompletionRequest): Promise<AiCompletionResult> {
    if (!request || typeof request.system !== 'string' || typeof request.prompt !== 'string' || request.prompt.length === 0) {
      throw new MailError('invalid_request', 'AI request is invalid.')
    }
    let route: ResolvedRoute
    try { route = await resolveRoute(getServices()) } catch (error) {
      throw error instanceof MailError ? error : new MailError('capability_unavailable', 'AI assistance is not available in this DSH environment.')
    }
    const limit = request.timeoutMs === undefined || !Number.isFinite(request.timeoutMs) || request.timeoutMs <= 0
      ? timeoutMs
      : Math.min(request.timeoutMs, timeoutMs)
    const timeout = AbortSignal.timeout(limit)
    const signal = combineSignals(timeout, request.signal)
    const timedOut = () => timeout.aborted
    let prepareError: unknown
    let prepared: LlmPreparedCallLike | null = null
    try {
      const access = asRuntime(getServices())
      const config: JsonRecord = {
        provider: route.provider,
        model: route.model,
        ...(route.reasoningEffort === undefined ? {} : { reasoningEffort: route.reasoningEffort }),
        maxTokens: Math.max(64, Math.min(Math.trunc(request.maxTokens) || 1024, 8192)),
      }
      // Quick mail tasks use the least reasoning effort the captured model advertises.
      const leastReasoning: ConfigureCallLike = (controls, model) => {
        const efforts = model?.reasoning?.efforts
        const effort = Array.isArray(efforts)
          ? efforts.find(entry => entry?.id === 'off') ?? efforts[0]
          : undefined
        return typeof effort?.id === 'string' && effort.id.length > 0
          ? { ...controls, reasoningEffort: effort.id }
          : controls
      }
      prepared = await access.llm.prepareCall(config, signal, leastReasoning)
    } catch (error) {
      prepareError = error
    }
    if (!prepared) throw toMailError(prepareError, signal, timedOut)

    const messages = [{ role: 'user', content: [{ type: 'text', text: request.prompt }] }]
    const optionsOut: JsonRecord = {
      ...(isRecord(prepared.config) ? prepared.config : {}),
      provider: route.provider,
      model: route.model,
      system: request.system,
      messages,
      signal,
      purpose: 'mail-ai',
    }
    let text = ''
    let terminal: { kind?: unknown; failure?: { code?: unknown; message?: unknown } } | undefined
    let streamError: unknown
    try {
      for await (const incoming of prepared.stream(optionsOut) as AsyncIterable<unknown>) {
        if (!isRecord(incoming)) continue
        const chunk = incoming as LlmChunkLike
        if (chunk.type === 'text-delta') {
          if (typeof chunk.text !== 'string') throw new MailError('unavailable', 'The AI provider sent an invalid text response.')
          text += chunk.text
          if (Buffer.byteLength(text, 'utf8') > maxResponseBytes) {
            throw new MailError('unavailable', 'The AI response exceeded the size limit.')
          }
        } else if (chunk.type === 'block-start') {
          if (chunk.blockType !== 'text' && chunk.blockType !== 'reasoning') {
            throw new MailError('unavailable', 'The AI provider returned unsupported output.')
          }
        } else if (chunk.type === 'block-end') {
          if (chunk.block?.type === 'tool-call') {
            throw new MailError('unavailable', 'The AI provider returned an unsupported tool call.')
          }
        } else if (chunk.type === 'tool-call-delta') {
          throw new MailError('unavailable', 'The AI provider returned an unsupported tool call.')
        } else if (chunk.type === 'finish') {
          terminal = chunk.reason
        }
      }
    } catch (error) {
      streamError = error
    }
    if (streamError !== undefined) throw toMailError(streamError, signal, timedOut)
    if (!terminal) throw new MailError('unavailable', 'The AI response did not finish.')
    if (terminal.kind === 'error' || terminal.kind === 'aborted') {
      const code = typeof terminal.failure?.code === 'string' ? terminal.failure.code : ''
      if (code) throw mapLlmFailure(code)
      throw new MailError('unavailable', terminal.kind === 'aborted'
        ? (timedOut() ? 'The AI request timed out. Try again.' : 'The AI request was cancelled.')
        : 'The AI provider could not complete the request.')
    }
    if (terminal.kind === 'tool-calls') throw new MailError('unavailable', 'The AI provider returned an unsupported tool call.')
    if (terminal.kind === 'max-tokens') throw new MailError('unavailable', 'The AI response was truncated.')
    if (terminal.kind !== 'stop') throw new MailError('unavailable', 'The AI provider did not complete normally.')
    if (text.trim() === '') throw new MailError('unavailable', 'The AI provider returned an empty response.')
    return { text, provider: route.provider, model: route.model }
  }

  async function status(): Promise<AiProviderStatus> {
    try {
      const services = getServices()
      const route = await resolveRoute(services)
      const { llm } = asRuntime(services)
      if (typeof llm.resolveModelInfo === 'function') await llm.resolveModelInfo(route.provider, route.model)
      return { available: true, provider: route.provider, model: route.model }
    } catch {
      return { available: false }
    }
  }

  return { complete, status }
}
