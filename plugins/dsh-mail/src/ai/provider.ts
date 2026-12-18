import { MailError } from '../domain/errors.ts'

/** One bounded text-only generation request. Mail content is passed as data, never as tools. */
export interface AiCompletionRequest {
  readonly system: string
  readonly prompt: string
  readonly maxTokens: number
  readonly timeoutMs?: number
  readonly signal?: AbortSignal
}

export interface AiCompletionResult {
  readonly text: string
  readonly provider: string
  readonly model: string
}

export interface AiProviderStatus {
  readonly available: boolean
  readonly provider?: string
  readonly model?: string
}

/**
 * Provider seam for short auxiliary generations. It is deliberately mail-free so a
 * future shared floating toolbar can reuse the same host capability.
 */
export interface AiProvider {
  complete(request: AiCompletionRequest): Promise<AiCompletionResult>
  status(): Promise<AiProviderStatus>
}

/** Used when the host composition has no LLM bridge (tests or reduced profiles). */
export class UnavailableAiProvider implements AiProvider {
  async complete(): Promise<AiCompletionResult> {
    throw new MailError('capability_unavailable', 'AI assistance is not available in this DSH environment.')
  }

  async status(): Promise<AiProviderStatus> {
    return { available: false }
  }
}
