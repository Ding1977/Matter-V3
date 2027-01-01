/**
 * Anthropic Messages API gateway entry (`POST /v1/messages`,
 * `POST /v1/messages/count_tokens`) for Claude Code and other Anthropic
 * clients. Requests translate to the gateway's OpenAI chat pipeline, reusing
 * virtual key auth, catalog routing, provider credentials, usage recording,
 * and all three upstream kinds (OpenAI chat, Anthropic upstream, private agent).
 *
 * @module @matter/llm-gateway/anthropic-messages
 */

import { randomUUID } from "node:crypto"
import type { IncomingMessage, ServerResponse } from "node:http"
import type { AgentAccount, AgentChatCall, AgentDelta, AgentUpstream } from "@matter/llm-agent"
import {
  AnthropicStreamTranslator,
  anthropicMessagesUrl,
  fromAnthropicResponse,
  toAnthropicRequest,
} from "./anthropic.ts"
import type { GatewayCatalog, ModelResolution } from "./catalog.ts"
import type { GatewayConfig, GatewayProviderId, PrivateProviderId } from "./config.ts"
import { providerKind } from "./config.ts"
import type { CredentialResolver } from "./credentials.ts"
import { isModelAllowed, type KeyStore, type KeyVerification } from "./keys.ts"
import { applyCommandCodeSessionHeader } from "./commandcode-session.ts"
import { safeMessage, type Logger } from "./logs.ts"
import {
  AgentResponseAggregator,
  AgentStreamTranslator,
  agentCompletionOf,
  buildUpstreamCompletionsBody,
  openAiToAgentCall,
  type OpenAiChatRequest,
} from "./openai.ts"
import type { PriceCatalog } from "./pricing.ts"
import { isAbortError, mapPrivateFailure } from "./private.ts"
import { cachedTokensOf, classifyStatus, recordGatewayCall, type UsageCode } from "./usage.ts"

const JSON_HEADERS: Readonly<Record<string, string>> = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
}
const SSE_HEADERS: Readonly<Record<string, string>> = {
  "Content-Type": "text/event-stream; charset=utf-8",
  "Cache-Control": "no-cache",
  "Connection": "keep-alive",
  "X-Accel-Buffering": "no",
}
const MAX_BODY_BYTES = 32 * 1024 * 1024

/** Gateway model id used when an Anthropic client sends an empty or `claude-*` model. */
export const DEFAULT_ANTHROPIC_MODEL = "commandcode/deepseek/deepseek-v4.1-flash"

/** Runtime slice needed by the Anthropic Messages entry; `Runtime` satisfies it. */
export interface AnthropicMessagesRuntime {
  readonly config: GatewayConfig
  readonly dataDir: string
  readonly env: Readonly<Record<string, string | undefined>>
  readonly now: () => Date
  readonly logger: Logger
  readonly fetchImpl: typeof fetch
  readonly keys: KeyStore
  readonly credentials: CredentialResolver
  readonly pricing: PriceCatalog
  readonly catalog: GatewayCatalog
  readonly upstreams: ReadonlyMap<PrivateProviderId, AgentUpstream>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function getHeader(req: IncomingMessage, name: string): string | undefined {
  const raw = req.headers[name.toLowerCase()]
  return Array.isArray(raw) ? raw[0] : raw
}

/** Build the Anthropic error envelope (`type: "error"`). */
export function anthropicError(type: string, message: string): Record<string, unknown> {
  return { type: "error", error: { type, message } }
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  if (res.headersSent || res.destroyed) return
  res.writeHead(status, { ...JSON_HEADERS })
  res.end(JSON.stringify(body ?? null))
}

function sendAnthropicError(res: ServerResponse, status: number, type: string, message: string): void {
  sendJson(res, status, anthropicError(type, message))
}

function anthropicTypeForStatus(status: number): string {
  if (status === 400) return "invalid_request_error"
  if (status === 401) return "authentication_error"
  if (status === 403) return "permission_error"
  if (status === 404) return "not_found_error"
  if (status === 429) return "rate_limit_error"
  if (status === 529) return "overloaded_error"
  return "api_error"
}

function anthropicEvent(type: string, payload: Record<string, unknown>): string {
  return `event: ${type}\ndata: ${JSON.stringify({ type, ...payload })}\n\n`
}

/** Anthropic SSE error event. */
export function anthropicSseError(message: string, type = "api_error"): string {
  return anthropicEvent("error", { error: { type, message } })
}

interface HttpError extends Error {
  readonly status: number
  readonly code: string
}

function httpError(status: number, code: string, message: string): HttpError {
  return Object.assign(new Error(message), { status, code })
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  let total = 0
  try {
    for await (const chunk of req) {
      const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk as Buffer
      total += buf.length
      if (total > MAX_BODY_BYTES) throw httpError(413, "request_too_large", "request body is too large")
      chunks.push(buf)
    }
  } catch (error) {
    if (error instanceof Error && "status" in error && "code" in error) throw error
    throw httpError(400, "request_aborted", "request body could not be read")
  }
  const raw = Buffer.concat(chunks)
  if (raw.length === 0) throw httpError(400, "invalid_json", "request body is required")
  try {
    return JSON.parse(raw.toString("utf8")) as unknown
  } catch {
    throw httpError(400, "invalid_json", "request body is not valid JSON")
  }
}

// ---------------------------------------------------------------------------
// Authentication
// ---------------------------------------------------------------------------

function verifyAnthropicKey(runtime: AnthropicMessagesRuntime, req: IncomingMessage): KeyVerification {
  const headers: Record<string, string | string[] | undefined> = { ...(req.headers as Record<string, string | string[] | undefined>) }
  const authorization = headers.authorization ?? headers.Authorization
  const hasBearer = typeof authorization === "string" && /^Bearer\s+\S+/i.test(authorization.trim())
  if (!hasBearer) {
    const xApiKey = headers["x-api-key"]
    const token = Array.isArray(xApiKey) ? xApiKey[0] : xApiKey
    if (typeof token === "string" && token.trim() !== "") {
      headers.authorization = `Bearer ${token.trim()}`
    }
  }
  return runtime.keys.verify(headers)
}

// ---------------------------------------------------------------------------
// Request translation: Anthropic Messages → OpenAI Chat Completions
// ---------------------------------------------------------------------------

function systemTextOf(value: unknown): string {
  if (typeof value === "string") return value
  if (!Array.isArray(value)) return ""
  const parts: string[] = []
  for (const raw of value) {
    if (typeof raw === "string") {
      if (raw !== "") parts.push(raw)
      continue
    }
    if (isRecord(raw) && raw.type === "text" && typeof raw.text === "string" && raw.text !== "") parts.push(raw.text)
  }
  return parts.join("\n\n")
}

function anthropicImageUrl(block: Record<string, unknown>): string | undefined {
  const source = isRecord(block.source) ? block.source : undefined
  if (source === undefined) return undefined
  if (source.type === "base64" && typeof source.media_type === "string" && typeof source.data === "string") {
    return `data:${source.media_type};base64,${source.data}`
  }
  if (source.type === "url" && typeof source.url === "string" && source.url !== "") return source.url
  return undefined
}

function textOfToolResultContent(content: unknown): string {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return content === null || content === undefined ? "" : String(content)
  const parts: string[] = []
  for (const raw of content) {
    if (typeof raw === "string") {
      parts.push(raw)
      continue
    }
    if (!isRecord(raw)) continue
    if (raw.type === "text" && typeof raw.text === "string") parts.push(raw.text)
    else if (raw.type === "image") parts.push("[image]")
  }
  return parts.join("\n")
}

function openAiUserContent(blocks: readonly Record<string, unknown>[]): string | Record<string, unknown>[] {
  const parts: Record<string, unknown>[] = []
  let hasImage = false
  for (const block of blocks) {
    if (block.type === "text" && typeof block.text === "string") {
      if (block.text !== "") parts.push({ type: "text", text: block.text })
      continue
    }
    if (block.type === "image") {
      const url = anthropicImageUrl(block)
      if (url !== undefined) {
        parts.push({ type: "image_url", image_url: { url } })
        hasImage = true
      }
    }
  }
  if (parts.length === 0) return ""
  if (!hasImage) {
    return parts.map((part) => (typeof part.text === "string" ? part.text : "")).join("\n")
  }
  return parts
}

function stringifyToolInput(input: unknown): string {
  if (input === undefined || input === null) return "{}"
  try {
    return JSON.stringify(input)
  } catch {
    return "{}"
  }
}

function convertTools(value: unknown): Record<string, unknown>[] | undefined {
  if (!Array.isArray(value)) return undefined
  const tools: Record<string, unknown>[] = []
  for (const raw of value) {
    if (!isRecord(raw)) continue
    if (isRecord(raw.function)) {
      // Already OpenAI-shaped: pass through.
      const fn = raw.function
      if (typeof fn.name !== "string" || fn.name.trim() === "") continue
      tools.push({ type: "function", function: { name: fn.name.trim(), ...(typeof fn.description === "string" ? { description: fn.description } : {}), parameters: isRecord(fn.parameters) ? fn.parameters : { type: "object", properties: {} } } })
      continue
    }
    const name = typeof raw.name === "string" ? raw.name.trim() : ""
    if (name === "") continue
    const description = typeof raw.description === "string" ? raw.description : ""
    const parameters = isRecord(raw.input_schema) ? raw.input_schema : { type: "object", properties: {} }
    tools.push({ type: "function", function: { name, description, parameters } })
  }
  return tools.length === 0 ? undefined : tools
}

function convertToolChoice(value: unknown): unknown {
  if (typeof value === "string") return value
  if (!isRecord(value)) return undefined
  const type = value.type
  if (type === "auto") return "auto"
  if (type === "any") return "required"
  if (type === "none") return "none"
  if (type === "tool" && typeof value.name === "string" && value.name !== "") {
    return { type: "function", function: { name: value.name } }
  }
  if (type === "function" && isRecord(value.function)) return value
  return undefined
}

/**
 * Translate an Anthropic Messages request body into the OpenAI chat request
 * shape the gateway pipeline accepts. Unsupported Anthropic extensions such as
 * `cache_control` and `thinking` are ignored rather than rejected.
 */
export function toOpenAiRequest(body: Record<string, unknown>): OpenAiChatRequest {
  const model = typeof body.model === "string" ? body.model : ""
  const messages: Record<string, unknown>[] = []
  const system = systemTextOf(body.system)
  if (system !== "") messages.push({ role: "system", content: system })
  const rawMessages = Array.isArray(body.messages) ? body.messages : []
  for (const rawMessage of rawMessages) {
    if (!isRecord(rawMessage)) continue
    const role = rawMessage.role
    const content = rawMessage.content
    if (role === "user") {
      if (typeof content === "string") {
        messages.push({ role: "user", content })
        continue
      }
      if (!Array.isArray(content)) continue
      const toolMessages: Record<string, unknown>[] = []
      const otherBlocks: Record<string, unknown>[] = []
      for (const rawBlock of content) {
        if (!isRecord(rawBlock)) continue
        if (rawBlock.type === "tool_result") {
          const callId = typeof rawBlock.tool_use_id === "string" ? rawBlock.tool_use_id : ""
          toolMessages.push({
            role: "tool",
            tool_call_id: callId,
            content: textOfToolResultContent(rawBlock.content),
          })
          continue
        }
        otherBlocks.push(rawBlock)
      }
      messages.push(...toolMessages)
      if (otherBlocks.length > 0) {
        const converted = openAiUserContent(otherBlocks)
        if (converted !== "") messages.push({ role: "user", content: converted })
      }
      continue
    }
    if (role === "assistant") {
      if (typeof content === "string") {
        messages.push({ role: "assistant", content })
        continue
      }
      if (!Array.isArray(content)) continue
      const textParts: string[] = []
      const toolCalls: Record<string, unknown>[] = []
      for (const [index, rawBlock] of content.entries()) {
        if (!isRecord(rawBlock)) continue
        if (rawBlock.type === "text" && typeof rawBlock.text === "string") {
          if (rawBlock.text !== "") textParts.push(rawBlock.text)
          continue
        }
        if (rawBlock.type === "tool_use") {
          const name = typeof rawBlock.name === "string" ? rawBlock.name : ""
          if (name === "") continue
          const id = typeof rawBlock.id === "string" && rawBlock.id !== "" ? rawBlock.id : `toolu_${String(index)}`
          toolCalls.push({
            id,
            type: "function",
            function: { name, arguments: stringifyToolInput(rawBlock.input) },
          })
        }
      }
      const text = textParts.join("")
      if (text === "" && toolCalls.length === 0) continue
      messages.push({
        role: "assistant",
        content: text !== "" ? text : null,
        ...(toolCalls.length === 0 ? {} : { tool_calls: toolCalls }),
      })
    }
  }
  const tools = convertTools(body.tools)
  const toolChoice = tools === undefined ? undefined : convertToolChoice(body.tool_choice)
  const request: Record<string, unknown> = { model, messages }
  if (tools !== undefined) request.tools = tools
  if (toolChoice !== undefined) request.tool_choice = toolChoice
  if (typeof body.stream === "boolean") request.stream = body.stream
  if (typeof body.temperature === "number") request.temperature = body.temperature
  if (typeof body.top_p === "number") request.top_p = body.top_p
  if (typeof body.max_tokens === "number" && body.max_tokens > 0) request.max_tokens = body.max_tokens
  if (Array.isArray(body.stop_sequences)) {
    const stop = body.stop_sequences.filter((entry): entry is string => typeof entry === "string" && entry !== "")
    if (stop.length > 0) request.stop = stop
  }
  if (isRecord(body.metadata) && typeof body.metadata.user_id === "string" && body.metadata.user_id !== "") {
    request.user = body.metadata.user_id
  }
  return request as unknown as OpenAiChatRequest
}

/** Rough Anthropic `count_tokens` estimate: characters of text / 4. */
export function estimateAnthropicInputTokens(body: Record<string, unknown>): number {
  let chars = 0
  const addText = (value: unknown): void => {
    if (typeof value === "string") {
      chars += value.length
      return
    }
    if (Array.isArray(value)) {
      for (const raw of value) {
        if (typeof raw === "string") chars += raw.length
        else if (isRecord(raw)) {
          if (raw.type === "text" && typeof raw.text === "string") chars += raw.text.length
          else if (raw.type === "tool_use") {
            chars += (typeof raw.name === "string" ? raw.name.length : 0) + stringifyToolInput(raw.input).length
          } else if (raw.type === "tool_result") addText(raw.content)
          else if (raw.type === "image") chars += 32
        }
      }
    }
  }
  addText(body.system)
  if (Array.isArray(body.messages)) {
    for (const message of body.messages) {
      if (!isRecord(message)) continue
      addText(message.content)
    }
  }
  if (body.tools !== undefined) {
    try {
      chars += JSON.stringify(body.tools).length
    } catch {
      // ignore unstringifiable tools
    }
  }
  return Math.max(1, Math.ceil(chars / 4))
}

/** Map an empty or `claude-*` model request to the gateway default model. */
export function resolveAnthropicModelName(runtime: Pick<AnthropicMessagesRuntime, "env">, raw: unknown): string {
  let model = typeof raw === "string" ? raw.trim() : ""
  model = model.replace(/\[1m\]$/i, "").trim()
  if (model === "" || /^claude([-/_.].*)?$/i.test(model) || /^(sonnet|opus|haiku)$/i.test(model)) {
    const configured = runtime.env.MATTER_GATEWAY_DEFAULT_MODEL?.trim()
    return configured !== undefined && configured !== "" ? configured : DEFAULT_ANTHROPIC_MODEL
  }
  return model
}

// ---------------------------------------------------------------------------
// Response translation: OpenAI completion → Anthropic Messages
// ---------------------------------------------------------------------------

function parseToolInput(raw: unknown): Record<string, unknown> {
  if (isRecord(raw)) return raw
  if (typeof raw !== "string" || raw.trim() === "") return {}
  try {
    const parsed = JSON.parse(raw) as unknown
    return isRecord(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

function anthropicStopReason(finishReason: unknown, hasToolUse: boolean): "end_turn" | "tool_use" | "max_tokens" {
  if (finishReason === "tool_calls" || finishReason === "tool_use") return "tool_use"
  if (finishReason === "length" || finishReason === "max_tokens") return "max_tokens"
  if (hasToolUse && (finishReason === undefined || finishReason === null || finishReason === "stop")) return "tool_use"
  return "end_turn"
}

function openAiUsageNumbers(usage: unknown): { inputTokens: number; outputTokens: number } {
  if (!isRecord(usage)) return { inputTokens: 0, outputTokens: 0 }
  const inputTokens = typeof usage.prompt_tokens === "number" ? usage.prompt_tokens : 0
  const outputTokens = typeof usage.completion_tokens === "number" ? usage.completion_tokens : 0
  return { inputTokens, outputTokens }
}

/** Translate an OpenAI chat completion into an Anthropic Messages response. */
export function fromOpenAiResponse(completion: unknown, model: string): Record<string, unknown> {
  if (!isRecord(completion)) throw new Error("OpenAI completion is not an object")
  const choices = Array.isArray(completion.choices) ? completion.choices : []
  const choice = isRecord(choices[0]) ? choices[0] : {}
  const message = isRecord(choice.message) ? choice.message : {}
  const text = typeof message.content === "string" ? message.content : ""
  const blocks: Record<string, unknown>[] = []
  if (text !== "") blocks.push({ type: "text", text })
  const toolCalls = Array.isArray(message.tool_calls) ? message.tool_calls : []
  for (const [index, rawCall] of toolCalls.entries()) {
    if (!isRecord(rawCall)) continue
    const fn = isRecord(rawCall.function) ? rawCall.function : {}
    const name = typeof fn.name === "string" ? fn.name : ""
    if (name === "") continue
    const rawId = typeof rawCall.id === "string" && rawCall.id !== "" ? rawCall.id : `toolu_${String(index)}`
    blocks.push({ type: "tool_use", id: rawId, name, input: parseToolInput(fn.arguments) })
  }
  const { inputTokens, outputTokens } = openAiUsageNumbers(completion.usage)
  const cachedTokens = isRecord(completion.usage)
    && isRecord(completion.usage.prompt_tokens_details)
    && typeof completion.usage.prompt_tokens_details.cached_tokens === "number"
    ? completion.usage.prompt_tokens_details.cached_tokens
    : undefined
  const idRaw = typeof completion.id === "string" && completion.id.startsWith("msg_") ? completion.id : undefined
  const id = idRaw ?? `msg_${randomUUID().replace(/-/g, "").slice(0, 24)}`
  const stopReason = anthropicStopReason(choice.finish_reason, blocks.some((block) => block.type === "tool_use"))
  return {
    id,
    type: "message",
    role: "assistant",
    model,
    content: blocks,
    stop_reason: stopReason,
    stop_sequence: null,
    usage: {
      input_tokens: inputTokens,
      output_tokens: outputTokens,
      ...(cachedTokens === undefined ? {} : { cache_read_input_tokens: cachedTokens }),
    },
  }
}

interface ToolBlockState {
  blockIndex: number
  id: string
  name: string
  started: boolean
  pendingArgs: string
}

/**
 * Streaming OpenAI SSE → Anthropic SSE translator. Handles text deltas,
 * tool_calls increments (content_block_start + input_json_delta), block
 * lifecycle, terminal message_delta/message_stop, and error events.
 */
export class AnthropicSseTranslator {
  private readonly model: string
  private readonly id: string
  private buffer = ""
  private dataLines: string[] = []
  private started = false
  private done = false
  private failed = false
  private nextBlockIndex = 0
  private textBlockIndex: number | undefined
  private readonly toolBlocks = new Map<number, ToolBlockState>()
  private sawToolBlock = false
  private finishReason: string | undefined
  private inputTokens: number | undefined
  private outputTokens: number | undefined
  private cacheReadTokens: number | undefined

  constructor(options: { readonly model: string; readonly id?: string }) {
    this.model = options.model
    this.id = options.id ?? `msg_${randomUUID().replace(/-/g, "").slice(0, 24)}`
  }

  /** Whether message_stop (or an error event) was emitted. */
  get finished(): boolean {
    return this.done
  }

  /** Whether an upstream error event was observed. */
  get errorSeen(): boolean {
    return this.failed
  }

  /** Token counts observed so far. */
  get usageOut(): { readonly inputTokens: number | null; readonly outputTokens: number | null; readonly cacheReadTokens: number | null } {
    return {
      inputTokens: this.inputTokens ?? null,
      outputTokens: this.outputTokens ?? null,
      cacheReadTokens: this.cacheReadTokens ?? null,
    }
  }

  private ensureStart(frames: string[]): void {
    if (this.started) return
    this.started = true
    frames.push(anthropicEvent("message_start", {
      message: {
        id: this.id,
        type: "message",
        role: "assistant",
        model: this.model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 0, output_tokens: 0 },
      },
    }))
  }

  private closeTextBlock(frames: string[]): void {
    if (this.textBlockIndex === undefined) return
    frames.push(anthropicEvent("content_block_stop", { index: this.textBlockIndex }))
    this.textBlockIndex = undefined
  }

  private emitText(text: string, frames: string[]): void {
    this.ensureStart(frames)
    if (this.textBlockIndex === undefined) {
      const index = this.nextBlockIndex
      this.nextBlockIndex += 1
      this.textBlockIndex = index
      frames.push(anthropicEvent("content_block_start", { index, content_block: { type: "text", text: "" } }))
    }
    frames.push(anthropicEvent("content_block_delta", {
      index: this.textBlockIndex,
      delta: { type: "text_delta", text },
    }))
  }

  private emitToolDelta(rawCall: unknown, frames: string[]): void {
    if (!isRecord(rawCall)) return
    const oaiIndex = typeof rawCall.index === "number" ? rawCall.index : 0
    const fn = isRecord(rawCall.function) ? rawCall.function : {}
    const id = typeof rawCall.id === "string" && rawCall.id !== "" ? rawCall.id : undefined
    const name = typeof fn.name === "string" && fn.name !== "" ? fn.name : undefined
    const args = typeof fn.arguments === "string" ? fn.arguments : undefined
    let state = this.toolBlocks.get(oaiIndex)
    if (state === undefined) {
      state = {
        blockIndex: -1,
        id: id ?? `toolu_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
        name: name ?? "",
        started: false,
        pendingArgs: "",
      }
      this.toolBlocks.set(oaiIndex, state)
    } else {
      if (id !== undefined) state.id = id
      if (name !== undefined) state.name = name
    }
    if (args !== undefined && args !== "") state.pendingArgs += args
    if (!state.started && state.name !== "") {
      this.ensureStart(frames)
      this.closeTextBlock(frames)
      state.blockIndex = this.nextBlockIndex
      this.nextBlockIndex += 1
      state.started = true
      this.sawToolBlock = true
      frames.push(anthropicEvent("content_block_start", {
        index: state.blockIndex,
        content_block: { type: "tool_use", id: state.id, name: state.name, input: {} },
      }))
    }
    if (state.started && state.pendingArgs !== "") {
      frames.push(anthropicEvent("content_block_delta", {
        index: state.blockIndex,
        delta: { type: "input_json_delta", partial_json: state.pendingArgs },
      }))
      state.pendingArgs = ""
    }
  }

  private handleChunk(chunk: Record<string, unknown>, frames: string[]): void {
    if (isRecord(chunk.error)) {
      const message = typeof chunk.error.message === "string" ? chunk.error.message : "上游流错误"
      this.ensureStart(frames)
      this.failed = true
      this.done = true
      frames.push(anthropicSseError(message))
      return
    }
    this.ensureStart(frames)
    if (isRecord(chunk.usage)) {
      const usage = openAiUsageNumbers(chunk.usage)
      this.inputTokens = usage.inputTokens
      this.outputTokens = usage.outputTokens
      const cache = cachedTokensOf(chunk.usage)
      if (cache !== undefined) this.cacheReadTokens = cache
    }
    const choices = Array.isArray(chunk.choices) ? chunk.choices : []
    for (const rawChoice of choices) {
      if (!isRecord(rawChoice)) continue
      const delta = isRecord(rawChoice.delta) ? rawChoice.delta : {}
      if (typeof delta.content === "string" && delta.content !== "") this.emitText(delta.content, frames)
      if (Array.isArray(delta.tool_calls)) {
        for (const rawCall of delta.tool_calls) this.emitToolDelta(rawCall, frames)
      }
      if (typeof rawChoice.finish_reason === "string" && rawChoice.finish_reason !== "") {
        this.finishReason = rawChoice.finish_reason
      }
    }
  }

  private processLine(line: string, frames: string[]): void {
    const clean = line.endsWith("\r") ? line.slice(0, -1) : line
    if (clean === "") {
      if (this.dataLines.length === 0) return
      const payload = this.dataLines.join("\n")
      this.dataLines = []
      const trimmed = payload.trim()
      if (trimmed === "") return
      if (trimmed === "[DONE]") {
        frames.push(...this.finalize())
        return
      }
      try {
        const parsed = JSON.parse(trimmed) as unknown
        if (isRecord(parsed)) this.handleChunk(parsed, frames)
      } catch {
        // Ignore malformed frames; the stream continues.
      }
      return
    }
    if (clean.startsWith("data:")) this.dataLines.push(clean.slice(5).trimStart())
  }

  /** Push decoded upstream SSE text; returns Anthropic SSE frames. */
  push(chunkText: string): string[] {
    if (this.done) return []
    this.buffer += chunkText
    const lines = this.buffer.split("\n")
    this.buffer = lines.pop() ?? ""
    const frames: string[] = []
    for (const line of lines) this.processLine(line, frames)
    return frames
  }

  private finalize(): string[] {
    if (this.done) return []
    this.done = true
    const frames: string[] = []
    this.ensureStart(frames)
    this.closeTextBlock(frames)
    const tools = [...this.toolBlocks.values()]
      .filter((state) => state.started)
      .sort((left, right) => left.blockIndex - right.blockIndex)
    for (const tool of tools) {
      if (tool.pendingArgs !== "") {
        frames.push(anthropicEvent("content_block_delta", {
          index: tool.blockIndex,
          delta: { type: "input_json_delta", partial_json: tool.pendingArgs },
        }))
        tool.pendingArgs = ""
      }
      frames.push(anthropicEvent("content_block_stop", { index: tool.blockIndex }))
    }
    const stopReason = anthropicStopReason(this.finishReason, this.sawToolBlock)
    frames.push(anthropicEvent("message_delta", {
      delta: { stop_reason: stopReason, stop_sequence: null },
      usage: {
        input_tokens: this.inputTokens ?? 0,
        output_tokens: this.outputTokens ?? 0,
      },
    }))
    frames.push(anthropicEvent("message_stop", {}))
    return frames
  }

  /** Flush buffered frames and emit terminal events when the stream ends. */
  end(): string[] {
    const frames: string[] = []
    if (this.buffer !== "") {
      const rest = this.buffer
      this.buffer = ""
      this.processLine(rest, frames)
    }
    if (!this.done && this.dataLines.length > 0) {
      const payload = this.dataLines.join("\n").trim()
      this.dataLines = []
      if (payload !== "" && payload !== "[DONE]") {
        try {
          const parsed = JSON.parse(payload) as unknown
          if (isRecord(parsed)) this.handleChunk(parsed, frames)
        } catch {
          // Ignore torn trailing payload.
        }
      }
    }
    if (!this.done && !this.failed) frames.push(...this.finalize())
    return frames
  }
}

// ---------------------------------------------------------------------------
// HTTP handler
// ---------------------------------------------------------------------------

interface AnthropicState {
  kid: string | null
  agent: string | null
  provider: string | null
  model: string | null
  stream: boolean
  failure: { code: UsageCode; detail?: string } | undefined
  upstreamStatus: number | null
  firstByteMs: number | null
  inputTokens: number | null
  outputTokens: number | null
  cacheTokens: number | null
  seenStatus: number
}

interface AnthropicContext {
  readonly runtime: AnthropicMessagesRuntime
  readonly req: IncomingMessage
  readonly res: ServerResponse
  readonly state: AnthropicState
  readonly input: OpenAiChatRequest
  readonly resolution: Extract<ModelResolution, { found: true }>
  readonly requestedModel: string
  readonly startedAt: number
  readonly signal: AbortSignal
  readonly clientState: { clientGone: boolean }
  elapsed(): number
  fail(code: UsageCode, detail?: string): void
}

function writeFrames(ctx: AnthropicContext, frames: readonly string[]): void {
  for (const frame of frames) {
    if (ctx.state.firstByteMs === null) ctx.state.firstByteMs = ctx.elapsed()
    if (!ctx.res.writableEnded && !ctx.res.destroyed) ctx.res.write(frame)
  }
}

function relayOpenAiResponse(ctx: AnthropicContext, data: unknown): boolean {
  let message: Record<string, unknown>
  try {
    message = fromOpenAiResponse(data, ctx.requestedModel)
  } catch (error) {
    ctx.fail("upstream_error", safeMessage(error, 120))
    sendAnthropicError(ctx.res, 502, "api_error", "上游响应格式无法转换")
    return false
  }
  if (isRecord(data) && isRecord(data.usage)) {
    const usage = data.usage
    if (typeof usage.prompt_tokens === "number") ctx.state.inputTokens = usage.prompt_tokens
    if (typeof usage.completion_tokens === "number") ctx.state.outputTokens = usage.completion_tokens
    const cache = cachedTokensOf(usage)
    if (cache !== undefined) ctx.state.cacheTokens = cache
  }
  ctx.state.seenStatus = 200
  ctx.state.firstByteMs ??= ctx.elapsed()
  sendJson(ctx.res, 200, message)
  return true
}

async function readOpenAiError(upstream: Response, key: string): Promise<{ status: number; message: string }> {
  const text = await upstream.text().catch(() => "")
  let message = text === "" ? `上游 HTTP ${String(upstream.status)}` : safeMessage(text, 300, [key])
  try {
    const parsed = JSON.parse(text) as unknown
    if (isRecord(parsed) && isRecord(parsed.error) && typeof parsed.error.message === "string") {
      message = safeMessage(parsed.error.message, 300, [key])
    } else if (isRecord(parsed) && typeof parsed.message === "string") {
      message = safeMessage(parsed.message, 300, [key])
    }
  } catch {
    // Keep the truncated raw text.
  }
  return { status: upstream.status, message }
}

function clientErrorStatusForUpstream(upstreamStatus: number): number {
  if (upstreamStatus === 401 || upstreamStatus === 403) return 502
  if (upstreamStatus === 429) return 429
  if (upstreamStatus === 400) return 400
  if (upstreamStatus >= 400 && upstreamStatus < 500) return upstreamStatus
  return upstreamStatus >= 500 ? 502 : 502
}

async function proxyOpenAiChat(ctx: AnthropicContext, provider: GatewayProviderId): Promise<void> {
  const cfg = ctx.runtime.config.providers[provider]
  const key = await ctx.runtime.credentials.resolveStandardKey(provider, cfg)
  if (key === undefined) {
    ctx.fail("not_configured", `missing credential for ${provider}`)
    sendAnthropicError(ctx.res, 503, "api_error", `供应商 ${provider} 未配置凭据`)
    return
  }
  const base = (cfg.baseURL ?? "").replace(/\/+$/, "")
  if (base === "") {
    ctx.fail("not_configured", `missing baseURL for ${provider}`)
    sendAnthropicError(ctx.res, 503, "api_error", `供应商 ${provider} 未配置 baseURL`)
    return
  }
  const upstreamBody = buildUpstreamCompletionsBody(ctx.input, ctx.resolution.upstreamModel)
  const headers: Record<string, string> = { "Content-Type": "application/json", ...(cfg.headers ?? {}) }
  if (provider === "opencode-go" && !Object.keys(headers).some((name) => name.toLowerCase() === "x-opencode-session")) {
    const incoming = getHeader(ctx.req, "x-opencode-session")
    const fallback = typeof ctx.input.user === "string" && ctx.input.user !== "" ? ctx.input.user : undefined
    headers["x-opencode-session"] = typeof incoming === "string" && incoming !== "" ? incoming : fallback ?? randomUUID()
  }
  headers.Authorization = `Bearer ${key}`
  applyCommandCodeSessionHeader(provider, headers, ctx.req.headers, ctx.input)
  let upstream: Response
  try {
    upstream = await ctx.runtime.fetchImpl(`${base}/chat/completions`, {
      method: "POST",
      headers,
      body: JSON.stringify(upstreamBody),
      signal: ctx.signal,
    })
  } catch (error) {
    if (ctx.clientState.clientGone || ctx.signal.aborted || isAbortError(error)) {
      ctx.fail("client_aborted")
      return
    }
    ctx.fail("upstream_unreachable", safeMessage(error, 120, [key]))
    sendAnthropicError(ctx.res, 502, "api_error", "上游请求失败")
    return
  }
  if (!upstream.ok) {
    ctx.state.upstreamStatus = upstream.status
    const { status: upstreamStatus, message } = await readOpenAiError(upstream, key)
    ctx.fail(classifyStatus(upstreamStatus, upstreamStatus), `upstream HTTP ${String(upstreamStatus)}: ${message}`)
    const status = clientErrorStatusForUpstream(upstreamStatus)
    sendAnthropicError(ctx.res, status, anthropicTypeForStatus(upstreamStatus === 401 || upstreamStatus === 403 ? 502 : upstreamStatus), message)
    return
  }
  if (!ctx.state.stream) {
    let data: unknown
    try {
      data = await upstream.json()
    } catch {
      ctx.fail("upstream_error", "invalid JSON from upstream")
      sendAnthropicError(ctx.res, 502, "api_error", "上游返回非 JSON")
      return
    }
    relayOpenAiResponse(ctx, data)
    return
  }
  ctx.state.seenStatus = 200
  if (!ctx.res.headersSent && !ctx.res.destroyed) ctx.res.writeHead(200, SSE_HEADERS)
  const translator = new AnthropicSseTranslator({ model: ctx.requestedModel })
  if (upstream.body === null) {
    writeFrames(ctx, translator.end())
  } else {
    const reader = upstream.body.getReader()
    const decoder = new TextDecoder()
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (value === undefined || value.length === 0) continue
        writeFrames(ctx, translator.push(decoder.decode(value, { stream: true })))
        if (translator.finished) break
      }
      writeFrames(ctx, translator.end())
    } catch (error) {
      if (ctx.clientState.clientGone || ctx.signal.aborted || isAbortError(error)) {
        ctx.fail("client_aborted")
      } else {
        ctx.fail("upstream_error", safeMessage(error, 120, [key]))
        if (!ctx.res.writableEnded && !ctx.res.destroyed) ctx.res.write(anthropicSseError("上游流中断"))
      }
    } finally {
      try {
        await reader.cancel()
      } catch {
        // ignore
      }
    }
  }
  const usage = translator.usageOut
  if (ctx.state.inputTokens === null) ctx.state.inputTokens = usage.inputTokens
  if (ctx.state.outputTokens === null) ctx.state.outputTokens = usage.outputTokens
  if (ctx.state.cacheTokens === null) ctx.state.cacheTokens = usage.cacheReadTokens
  if (!ctx.res.writableEnded && !ctx.res.destroyed) ctx.res.end()
}

async function proxyAnthropicChat(ctx: AnthropicContext, provider: GatewayProviderId): Promise<void> {
  const cfg = ctx.runtime.config.providers[provider]
  const key = await ctx.runtime.credentials.resolveStandardKey(provider, cfg)
  if (key === undefined) {
    ctx.fail("not_configured", `missing credential for ${provider}`)
    sendAnthropicError(ctx.res, 503, "api_error", `供应商 ${provider} 未配置凭据`)
    return
  }
  const base = (cfg.baseURL ?? "").replace(/\/+$/, "")
  if (base === "") {
    ctx.fail("not_configured", `missing baseURL for ${provider}`)
    sendAnthropicError(ctx.res, 503, "api_error", `供应商 ${provider} 未配置 baseURL`)
    return
  }
  const body = toAnthropicRequest(ctx.input, ctx.resolution.upstreamModel)
  const headers: Record<string, string> = {
    ...(cfg.headers ?? {}),
    "content-type": "application/json",
    "anthropic-version": "2023-06-01",
    "x-api-key": key,
    "authorization": `Bearer ${key}`,
  }
  applyCommandCodeSessionHeader(provider, headers, ctx.req.headers, ctx.input)
  let upstream: Response
  try {
    upstream = await ctx.runtime.fetchImpl(anthropicMessagesUrl(base), {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: ctx.signal,
    })
  } catch (error) {
    if (ctx.clientState.clientGone || ctx.signal.aborted || isAbortError(error)) {
      ctx.fail("client_aborted")
      return
    }
    ctx.fail("upstream_unreachable", safeMessage(error, 120, [key]))
    sendAnthropicError(ctx.res, 502, "api_error", "上游请求失败")
    return
  }
  if (!upstream.ok) {
    ctx.state.upstreamStatus = upstream.status
    const { status: upstreamStatus, message } = await readOpenAiError(upstream, key)
    const code = classifyStatus(upstreamStatus, upstreamStatus)
    ctx.fail(code, message)
    const status = clientErrorStatusForUpstream(upstreamStatus)
    sendAnthropicError(ctx.res, status, anthropicTypeForStatus(upstreamStatus === 401 || upstreamStatus === 403 ? 502 : upstreamStatus), message)
    return
  }
  if (!ctx.state.stream) {
    let data: unknown
    try {
      data = await upstream.json()
    } catch {
      ctx.fail("upstream_error", "invalid JSON from upstream")
      sendAnthropicError(ctx.res, 502, "api_error", "上游返回非 JSON")
      return
    }
    let converted: ReturnType<typeof fromAnthropicResponse>
    try {
      converted = fromAnthropicResponse(data, { model: ctx.requestedModel })
    } catch (error) {
      ctx.fail("upstream_error", safeMessage(error, 120, [key]))
      sendAnthropicError(ctx.res, 502, "api_error", "上游响应格式无法转换")
      return
    }
    ctx.state.inputTokens = converted.usage.inputTokens
    ctx.state.outputTokens = converted.usage.outputTokens
    ctx.state.cacheTokens = converted.usage.cacheReadTokens
    relayOpenAiResponse(ctx, converted.completion)
    return
  }
  ctx.state.seenStatus = 200
  if (!ctx.res.headersSent && !ctx.res.destroyed) ctx.res.writeHead(200, SSE_HEADERS)
  const upstreamTranslator = new AnthropicStreamTranslator({ model: ctx.requestedModel })
  const translator = new AnthropicSseTranslator({ model: ctx.requestedModel })
  const pushOpenAiFrames = (frames: readonly string[]): void => {
    const out: string[] = []
    for (const frame of frames) out.push(...translator.push(frame))
    writeFrames(ctx, out)
  }
  if (upstream.body === null) {
    pushOpenAiFrames(upstreamTranslator.end())
  } else {
    const reader = upstream.body.getReader()
    const decoder = new TextDecoder()
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (value === undefined || value.length === 0) continue
        pushOpenAiFrames(upstreamTranslator.push(decoder.decode(value, { stream: true })))
        if (upstreamTranslator.finished) break
      }
      pushOpenAiFrames(upstreamTranslator.end())
    } catch (error) {
      if (ctx.clientState.clientGone || ctx.signal.aborted || isAbortError(error)) {
        ctx.fail("client_aborted")
      } else {
        ctx.fail("upstream_error", safeMessage(error, 120, [key]))
        if (!ctx.res.writableEnded && !ctx.res.destroyed) ctx.res.write(anthropicSseError("上游流中断"))
      }
    } finally {
      try {
        await reader.cancel()
      } catch {
        // ignore
      }
    }
  }
  writeFrames(ctx, translator.end())
  const usage = translator.usageOut
  if (ctx.state.inputTokens === null) ctx.state.inputTokens = usage.inputTokens ?? upstreamTranslator.usageOut.inputTokens
  if (ctx.state.outputTokens === null) ctx.state.outputTokens = usage.outputTokens ?? upstreamTranslator.usageOut.outputTokens
  if (ctx.state.cacheTokens === null) {
    ctx.state.cacheTokens = usage.cacheReadTokens ?? upstreamTranslator.usageOut.cacheReadTokens
  }
  if (upstreamTranslator.errorSeen) ctx.fail("upstream_error", "upstream stream error event")
  if (!ctx.res.writableEnded && !ctx.res.destroyed) ctx.res.end()
}

async function proxyPrivateAgent(ctx: AnthropicContext, provider: PrivateProviderId): Promise<void> {
  const upstream: AgentUpstream | undefined = ctx.runtime.upstreams.get(provider)
  if (upstream === undefined) {
    ctx.fail("not_configured", `upstream ${provider} unavailable`)
    sendAnthropicError(ctx.res, 503, "api_error", `供应商 ${provider} 不可用`)
    return
  }
  try {
    const credential = await upstream.credentials.resolve(ctx.signal)
    if (credential === undefined || credential.value === "") {
      ctx.fail("not_configured", `credential missing for ${provider}`)
      sendAnthropicError(ctx.res, 503, "api_error", `供应商 ${provider} 未登录或未配置凭据`)
      return
    }
  } catch (error) {
    ctx.fail("not_configured", safeMessage(error, 100))
    sendAnthropicError(ctx.res, 503, "api_error", `供应商 ${provider} 凭据不可用`)
    return
  }
  const call: AgentChatCall = openAiToAgentCall(ctx.input, ctx.resolution.upstreamModel)
  let account: AgentAccount | undefined
  try {
    account = upstream.pool.accounts()[0] ?? await upstream.pool.acquire(call.request)
  } catch (error) {
    const mapped = mapPrivateFailure(error)
    ctx.state.upstreamStatus = mapped.upstreamStatus ?? null
    ctx.fail(mapped.code, mapped.message)
    sendAnthropicError(ctx.res, mapped.httpStatus, anthropicTypeForStatus(mapped.httpStatus), mapped.message)
    return
  }
  if (account === undefined) {
    ctx.fail("not_configured", "upstream has no account")
    sendAnthropicError(ctx.res, 503, "api_error", "上游没有可用账号")
    return
  }
  const created = Math.floor(ctx.startedAt / 1000)
  const iterator = upstream.stream(call, account, ctx.signal)[Symbol.asyncIterator]()
  try {
    if (ctx.state.stream) {
      const openAiTranslator = new AgentStreamTranslator(ctx.requestedModel, { created })
      const translator = new AnthropicSseTranslator({ model: ctx.requestedModel })
      let headersWritten = false
      const writeManaged = (frames: readonly string[]): void => {
        if (frames.length === 0) return
        const out: string[] = []
        for (const frame of frames) out.push(...translator.push(frame))
        if (out.length === 0) return
        if (!headersWritten) {
          ctx.state.seenStatus = 200
          if (!ctx.res.headersSent && !ctx.res.destroyed) ctx.res.writeHead(200, SSE_HEADERS)
          headersWritten = true
        }
        writeFrames(ctx, out)
      }
      let first: IteratorResult<AgentDelta>
      try {
        first = await iterator.next()
      } catch (error) {
        if (ctx.clientState.clientGone || ctx.signal.aborted || isAbortError(error)) {
          ctx.fail("client_aborted")
          return
        }
        const mapped = mapPrivateFailure(error)
        ctx.state.upstreamStatus = mapped.upstreamStatus ?? null
        ctx.fail(mapped.code, mapped.message)
        sendAnthropicError(ctx.res, mapped.httpStatus, anthropicTypeForStatus(mapped.httpStatus), mapped.message)
        return
      }
      if (first.done === true) {
        writeManaged(openAiTranslator.flush())
      } else {
        writeManaged(openAiTranslator.push(first.value))
        try {
          while (true) {
            const next = await iterator.next()
            if (next.done === true) break
            writeManaged(openAiTranslator.push(next.value))
          }
          writeManaged(openAiTranslator.flush())
        } catch (error) {
          if (ctx.clientState.clientGone || ctx.signal.aborted || isAbortError(error)) {
            ctx.fail("client_aborted")
          } else {
            const mapped = mapPrivateFailure(error)
            ctx.state.upstreamStatus = mapped.upstreamStatus ?? null
            ctx.fail(mapped.code, mapped.message)
            if (!headersWritten) writeManaged(openAiTranslator.flush())
            if (!ctx.res.writableEnded && !ctx.res.destroyed) ctx.res.write(anthropicSseError(mapped.message))
          }
        }
      }
      if (headersWritten) writeFrames(ctx, translator.end())
      if (!headersWritten && !ctx.res.headersSent && !ctx.res.destroyed) {
        ctx.state.seenStatus = 200
        ctx.res.writeHead(200, SSE_HEADERS)
        writeFrames(ctx, translator.end())
      }
      const usage = openAiTranslator.usageOut
      if (ctx.state.inputTokens === null) ctx.state.inputTokens = usage.inputTokens
      if (ctx.state.outputTokens === null) ctx.state.outputTokens = usage.outputTokens
      if (!ctx.res.writableEnded && !ctx.res.destroyed) ctx.res.end()
      return
    }
    const aggregator = new AgentResponseAggregator()
    try {
      while (true) {
        const next = await iterator.next()
        if (next.done === true) break
        aggregator.push(next.value)
      }
    } catch (error) {
      if (ctx.clientState.clientGone || ctx.signal.aborted || isAbortError(error)) {
        ctx.fail("client_aborted")
        return
      }
      const mapped = mapPrivateFailure(error)
      ctx.state.upstreamStatus = mapped.upstreamStatus ?? null
      ctx.fail(mapped.code, mapped.message)
      sendAnthropicError(ctx.res, mapped.httpStatus, anthropicTypeForStatus(mapped.httpStatus), mapped.message)
      return
    }
    const aggregated = aggregator.result()
    if (aggregated.usage !== undefined) {
      ctx.state.inputTokens = aggregated.usage.inputTokens ?? null
      ctx.state.outputTokens = aggregated.usage.outputTokens ?? null
    }
    const completion = agentCompletionOf(aggregated, { model: ctx.requestedModel, created })
    relayOpenAiResponse(ctx, completion)
  } finally {
    try {
      await iterator.return?.()
    } catch {
      // ignore
    }
    try {
      upstream.pool.release(account)
    } catch {
      // ignore
    }
  }
}

/** Handle `POST /v1/messages` (Anthropic Messages API). */
export async function handleAnthropicMessages(runtime: AnthropicMessagesRuntime, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const startedAt = runtime.now().getTime()
  const state: AnthropicState = {
    kid: null,
    agent: null,
    provider: null,
    model: null,
    stream: false,
    failure: undefined,
    upstreamStatus: null,
    firstByteMs: null,
    inputTokens: null,
    outputTokens: null,
    cacheTokens: null,
    seenStatus: 0,
  }
  let clientState: { clientGone: boolean } = { clientGone: false }
  try {
    const verdict = verifyAnthropicKey(runtime, req)
    if (!verdict.ok) {
      state.failure = { code: "invalid_key", detail: verdict.code }
      state.seenStatus = 401
      sendAnthropicError(res, 401, "authentication_error", "虚拟 key 无效或缺失")
      return
    }
    state.kid = verdict.record.id
    state.agent = verdict.record.agent
    let raw: unknown
    try {
      raw = await readJsonBody(req)
    } catch (error) {
      if (!(error instanceof Error) || !("status" in error) || !("code" in error)) throw error
      const err = error as HttpError
      state.failure = { code: "other", detail: err.message }
      state.seenStatus = err.status
      sendAnthropicError(res, err.status, "invalid_request_error", err.message)
      return
    }
    if (!isRecord(raw)) {
      state.failure = { code: "other", detail: "request body must be a JSON object" }
      state.seenStatus = 400
      sendAnthropicError(res, 400, "invalid_request_error", "request body must be a JSON object")
      return
    }
    if (!Array.isArray(raw.messages)) {
      state.failure = { code: "other", detail: "messages must be an array" }
      state.seenStatus = 400
      sendAnthropicError(res, 400, "invalid_request_error", "messages must be an array")
      return
    }
    const requestedModel = resolveAnthropicModelName(runtime, raw.model)
    state.model = requestedModel
    state.stream = raw.stream === true
    const resolution = runtime.catalog.resolveModel(requestedModel)
    if (!resolution.found) {
      if (resolution.error === "ambiguous_model") {
        state.failure = { code: "ambiguous_model", detail: `ambiguous model ${requestedModel}` }
        state.seenStatus = 409
        sendAnthropicError(res, 409, "invalid_request_error", `模型 id "${requestedModel}" 存在多家供应商（${(resolution.candidates ?? []).join(", ")}）；请使用 <provider>/<model>`)
        return
      }
      state.failure = { code: "model_not_routed", detail: `unknown model ${requestedModel}` }
      state.seenStatus = 404
      sendAnthropicError(res, 404, "not_found_error", `未知模型: ${requestedModel}`)
      return
    }
    state.provider = resolution.provider
    state.model = resolution.model
    if (resolution.blocked) {
      state.failure = { code: "model_not_allowed", detail: "model blocked by overlay" }
      state.seenStatus = 403
      sendAnthropicError(res, 403, "permission_error", `模型 ${resolution.namespacedId} 已被阻断`)
      return
    }
    if (!isModelAllowed(verdict.record, resolution.namespacedId)) {
      state.failure = { code: "model_not_allowed", detail: `key allowlist rejects ${resolution.namespacedId}` }
      state.seenStatus = 403
      sendAnthropicError(res, 403, "permission_error", `虚拟 key（${verdict.record.agent}）无权访问模型 ${resolution.namespacedId}`)
      return
    }
    const controller = new AbortController()
    const closeState = { clientGone: false }
    clientState = closeState
    res.on("close", () => {
      if (!res.writableEnded) {
        closeState.clientGone = true
        controller.abort()
      }
    })
    const input = toOpenAiRequest({ ...raw, model: requestedModel })
    const ctx: AnthropicContext = {
      runtime,
      req,
      res,
      state,
      input,
      resolution,
      requestedModel,
      startedAt,
      signal: controller.signal,
      clientState: closeState,
      elapsed: () => Math.max(0, runtime.now().getTime() - startedAt),
      fail: (code, detail) => {
        if (state.failure === undefined) {
          state.failure = { code, ...(detail === undefined ? {} : { detail: safeMessage(detail, 120) }) }
        }
      },
    }
    const kind = providerKind(resolution.provider)
    if (kind === "agent") await proxyPrivateAgent(ctx, resolution.provider as PrivateProviderId)
    else if (kind === "anthropic") await proxyAnthropicChat(ctx, resolution.provider)
    else await proxyOpenAiChat(ctx, resolution.provider)
  } catch (error) {
    if (state.failure === undefined) state.failure = { code: "other", detail: safeMessage(error, 120) }
    runtime.logger.error(`anthropic messages request failed: ${safeMessage(error, 200)}`)
    if (!res.headersSent) {
      state.seenStatus = 500
      sendAnthropicError(res, 500, "api_error", "gateway internal error")
    } else if (!res.writableEnded && !res.destroyed) {
      try {
        res.end()
      } catch {
        // ignore
      }
    }
  } finally {
    const status = state.seenStatus || res.statusCode || 0
    const code: UsageCode = state.failure?.code ?? (clientState.clientGone ? "client_aborted" : classifyStatus(status, state.upstreamStatus))
    const at = runtime.now()
    const inTok = state.inputTokens
    const outTok = state.outputTokens
    const cacheTok = state.cacheTokens
    const cost = state.provider !== null && state.model !== null
      ? runtime.pricing.costOf(state.provider, state.model, inTok, outTok, at, cacheTok)
      : undefined
    recordGatewayCall(runtime.dataDir, {
      kid: state.kid,
      agent: state.agent,
      provider: state.provider,
      model: state.model,
      stream: state.stream,
      status,
      code,
      ...(state.failure?.detail === undefined ? {} : { detail: state.failure.detail }),
      ...(state.upstreamStatus === null ? {} : { upstreamStatus: state.upstreamStatus }),
      ms: at.getTime() - startedAt,
      firstByteMs: state.firstByteMs,
      inTok,
      outTok,
      cacheTok,
      ...(cost === undefined ? {} : { cost }),
    }, { now: () => at.getTime() })
  }
}

/** Handle `POST /v1/messages/count_tokens`. */
export async function handleAnthropicCountTokens(runtime: AnthropicMessagesRuntime, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const verdict = verifyAnthropicKey(runtime, req)
  if (!verdict.ok) {
    sendAnthropicError(res, 401, "authentication_error", "虚拟 key 无效或缺失")
    return
  }
  let raw: unknown
  try {
    raw = await readJsonBody(req)
  } catch (error) {
    if (!(error instanceof Error) || !("status" in error) || !("code" in error)) throw error
    const err = error as HttpError
    sendAnthropicError(res, err.status, "invalid_request_error", err.message)
    return
  }
  if (!isRecord(raw)) {
    sendAnthropicError(res, 400, "invalid_request_error", "request body must be a JSON object")
    return
  }
  sendJson(res, 200, { input_tokens: estimateAnthropicInputTokens(raw) })
}
