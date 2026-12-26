/**
 * OpenAI Chat Completions helpers: request validation, OpenAI → `AgentChatCall`
 * request conversion (messages, tools, effort, image data URLs), and
 * `AgentDelta` → OpenAI SSE / completion aggregation.
 *
 * @module @matter/llm-gateway/openai
 */

import { randomUUID } from "node:crypto"
import type { AgentChatCall, AgentChatRequest, AgentDelta, AgentFinishReason } from "@matter/llm-agent"

/** Loose OpenAI chat request shape accepted by the gateway. */
export interface OpenAiChatRequest {
  readonly model: string
  readonly messages: readonly unknown[]
  readonly stream?: boolean
  readonly stream_options?: unknown
  readonly tools?: unknown
  readonly tool_choice?: unknown
  readonly reasoning_effort?: unknown
  readonly max_tokens?: unknown
  readonly max_completion_tokens?: unknown
  readonly temperature?: unknown
  readonly top_p?: unknown
  readonly stop?: unknown
  readonly [key: string]: unknown
}

/** Token usage shape carried by agent deltas. */
export type AgentTokenUsage = Extract<AgentDelta, { kind: "usage" }>["usage"]

/** OpenAI usage object. */
export interface OpenAiUsage {
  readonly prompt_tokens: number
  readonly completion_tokens: number
  readonly total_tokens: number
  readonly prompt_tokens_details?: { readonly cached_tokens: number }
  readonly completion_tokens_details?: { readonly reasoning_tokens: number }
}

/** One OpenAI-compatible error envelope. */
export interface OpenAiErrorBody {
  readonly error: {
    readonly message: string
    readonly type: string
    readonly code: string
    readonly candidates?: readonly string[]
  }
}

/** Build an OpenAI error envelope. */
export function openAiError(message: string, type: string, code: string, candidates?: readonly string[]): OpenAiErrorBody {
  return {
    error: {
      message,
      type,
      code,
      ...(candidates === undefined ? {} : { candidates }),
    },
  }
}

/** OpenAI finish reason for one agent finish reason. */
export function finishReasonOf(reason: AgentFinishReason | undefined): "stop" | "tool_calls" | "length" {
  if (reason === "tool-calls") return "tool_calls"
  if (reason === "max-tokens") return "length"
  return "stop"
}

/** Convert agent token usage to the OpenAI usage object. */
export function openAiUsage(usage: AgentTokenUsage): OpenAiUsage {
  const input = Number.isFinite(usage.inputTokens) ? usage.inputTokens : 0
  const output = Number.isFinite(usage.outputTokens) ? usage.outputTokens : 0
  const total = typeof usage.totalTokens === "number" && Number.isFinite(usage.totalTokens) ? usage.totalTokens : input + output
  const cacheRead = typeof usage.cacheReadTokens === "number" ? usage.cacheReadTokens : undefined
  const reasoning = typeof usage.reasoningTokens === "number" ? usage.reasoningTokens : undefined
  return {
    prompt_tokens: input,
    completion_tokens: output,
    total_tokens: total,
    ...(cacheRead === undefined ? {} : { prompt_tokens_details: { cached_tokens: cacheRead } }),
    ...(reasoning === undefined ? {} : { completion_tokens_details: { reasoning_tokens: reasoning } }),
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

/**
 * Validate and narrow a parsed request body.
 * @throws Error with a readable message on invalid shape.
 */
export function parseChatRequest(value: unknown): OpenAiChatRequest {
  if (!isRecord(value)) throw new Error("request body must be a JSON object")
  const model = value.model
  if (typeof model !== "string" || model.trim() === "") throw new Error("model is required")
  if (!Array.isArray(value.messages)) throw new Error("messages must be an array")
  return value as OpenAiChatRequest
}

function urlOfImagePart(part: Record<string, unknown>): string | undefined {
  const image = part.image_url ?? part.image
  if (typeof image === "string") return image
  if (isRecord(image) && typeof image.url === "string") return image.url
  return undefined
}

function textOfParts(content: unknown, imagePlaceholder = "[image omitted]"): string {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return content === null || content === undefined ? "" : String(content)
  const parts: string[] = []
  for (const raw of content) {
    if (typeof raw === "string") {
      parts.push(raw)
      continue
    }
    if (!isRecord(raw)) continue
    if (raw.type === "text" || raw.type === "input_text") {
      if (typeof raw.text === "string") parts.push(raw.text)
    } else if (raw.type === "image_url" || raw.type === "input_image") {
      parts.push(imagePlaceholder)
    }
  }
  return parts.join("\n")
}

function blocksOfContent(content: unknown, images: Map<string, string>, prefix: string): Record<string, unknown>[] {
  if (typeof content === "string") return content === "" ? [] : [{ type: "text", text: content }]
  if (!Array.isArray(content)) return []
  const blocks: Record<string, unknown>[] = []
  let imageIndex = 0
  for (const raw of content) {
    if (typeof raw === "string") {
      if (raw !== "") blocks.push({ type: "text", text: raw })
      continue
    }
    if (!isRecord(raw)) continue
    if (raw.type === "text" || raw.type === "input_text") {
      if (typeof raw.text === "string" && raw.text !== "") blocks.push({ type: "text", text: raw.text })
      continue
    }
    if (raw.type === "image_url" || raw.type === "input_image") {
      const url = urlOfImagePart(raw)
      const attachmentId = `${prefix}-image-${String(imageIndex)}`
      imageIndex += 1
      const match = typeof url === "string" ? /^data:([^;,]+);base64,(.+)$/s.exec(url) : null
      if (typeof url === "string" && match !== null && match[1] !== undefined && match[2] !== undefined) {
        images.set(attachmentId, url)
        blocks.push({
          type: "image",
          attachment: {
            attachmentId,
            mediaType: match[1],
            bytes: Math.floor((match[2].length * 3) / 4),
            width: 1,
            height: 1,
          },
        })
      } else {
        // Remote URLs are not downloaded by the gateway; an unmapped attachment
        // becomes the upstream adapter's visible `[image omitted]` placeholder.
        blocks.push({
          type: "image",
          attachment: { attachmentId, mediaType: "image/png", bytes: 1, width: 1, height: 1 },
        })
      }
    }
  }
  return blocks
}

function toolCallsOf(message: Record<string, unknown>): Record<string, unknown>[] {
  const calls = Array.isArray(message.tool_calls) ? message.tool_calls : []
  const blocks: Record<string, unknown>[] = []
  for (const [index, raw] of calls.entries()) {
    if (!isRecord(raw)) continue
    const fn = isRecord(raw.function) ? raw.function : raw
    const name = typeof fn.name === "string" ? fn.name : ""
    if (name === "") continue
    const rawArgs = fn.arguments
    const args = typeof rawArgs === "string" ? rawArgs : rawArgs === undefined || rawArgs === null ? "" : JSON.stringify(rawArgs)
    const id = typeof raw.id === "string" && raw.id !== "" ? raw.id : `call_gw_${String(index)}`
    blocks.push({ type: "tool-call", id, name, arguments: args })
  }
  return blocks
}

function toolsOf(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) return []
  const tools: Record<string, unknown>[] = []
  for (const raw of value) {
    if (!isRecord(raw)) continue
    const fn = isRecord(raw.function) ? raw.function : raw
    const name = typeof fn.name === "string" ? fn.name.trim() : ""
    if (name === "") continue
    const description = typeof fn.description === "string" ? fn.description : ""
    const parameters = isRecord(fn.parameters) ? fn.parameters : isRecord(fn.input_schema) ? fn.input_schema : { type: "object", properties: {} }
    tools.push({ name, description, parameters })
  }
  return tools
}

/**
 * Translate one OpenAI chat request into the private agent contract call.
 * Supported: system/developer/user/assistant/tool messages, text and image
 * data URLs, assistant tool calls, tool results, function tools, effort,
 * sampling, and stop sequences. Remote image URLs are left as placeholders.
 */
export function openAiToAgentCall(input: OpenAiChatRequest, upstreamModel: string): AgentChatCall {
  const images = new Map<string, string>()
  const messages: Record<string, unknown>[] = []
  for (const [index, raw] of input.messages.entries()) {
    if (!isRecord(raw)) continue
    const role = raw.role
    const prefix = `msg-${String(index)}`
    if (role === "system" || role === "developer") {
      const text = textOfParts(raw.content)
      if (text === "") continue
      messages.push({
        role,
        id: `gw-${prefix}`,
        content: [{ type: "text", text }],
        source: { kind: "system-prompt" },
      })
      continue
    }
    if (role === "user") {
      const blocks = blocksOfContent(raw.content, images, prefix)
      if (blocks.length === 0) continue
      messages.push({ role: "user", id: `gw-${prefix}`, content: blocks, source: { kind: "user" } })
      continue
    }
    if (role === "assistant") {
      const blocks = blocksOfContent(raw.content, images, prefix)
      if (typeof raw.reasoning_content === "string" && raw.reasoning_content !== "") {
        blocks.push({ type: "reasoning", text: raw.reasoning_content })
      }
      blocks.push(...toolCallsOf(raw))
      if (blocks.length === 0) continue
      messages.push({
        role: "assistant",
        id: `gw-${prefix}`,
        content: blocks,
        source: { kind: "model", provider: "matter-gateway", model: upstreamModel },
      })
      continue
    }
    if (role === "tool") {
      const callId = typeof raw.tool_call_id === "string" && raw.tool_call_id !== "" ? raw.tool_call_id : `call_gw_${String(index)}`
      const text = textOfParts(raw.content)
      messages.push({
        role: "tool",
        id: `gw-${prefix}`,
        toolCallId: callId,
        content: [{ type: "text", text }],
        source: { kind: "tool", callId },
      })
    }
  }
  const tools = toolsOf(input.tools)
  const maxCompletion = typeof input.max_completion_tokens === "number" && input.max_completion_tokens > 0
    ? input.max_completion_tokens
    : undefined
  const maxTokens = maxCompletion ?? (typeof input.max_tokens === "number" && input.max_tokens > 0 ? input.max_tokens : undefined)
  const stopRaw = typeof input.stop === "string" ? [input.stop] : Array.isArray(input.stop) ? input.stop.filter((item): item is string => typeof item === "string") : undefined
  const effort = typeof input.reasoning_effort === "string" && input.reasoning_effort.trim() !== "" ? input.reasoning_effort : undefined
  const request = {
    model: upstreamModel,
    messages,
    ...(tools.length > 0 ? { tools } : {}),
    ...(maxTokens === undefined ? {} : { maxTokens }),
    ...(typeof input.temperature === "number" ? { temperature: input.temperature } : {}),
    ...(stopRaw !== undefined && stopRaw.length > 0 ? { stop: stopRaw } : {}),
    ...(effort === undefined ? {} : { reasoningEffort: effort }),
  } as unknown as AgentChatRequest
  return { request, images }
}

/** One OpenAI SSE chunk with a delta. */
export function openAiChunk(id: string, created: number, model: string, delta: Record<string, unknown>, finishReason: string | null = null): Record<string, unknown> {
  return {
    id,
    object: "chat.completion.chunk",
    created,
    model,
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  }
}

/** One trailing usage chunk (`choices: []`). */
export function openAiUsageChunk(id: string, created: number, model: string, usage: AgentTokenUsage): Record<string, unknown> {
  return {
    id,
    object: "chat.completion.chunk",
    created,
    model,
    choices: [],
    usage: openAiUsage(usage),
  }
}

/** One SSE frame. */
export function sseFrame(payload: unknown): string {
  return `data: ${JSON.stringify(payload)}\n\n`
}

/** One SSE error frame; never carries a credential. */
export function openAiSseError(code: string, message: string): string {
  return sseFrame({ error: { message, type: "upstream_error", code } })
}

/** Translating state for one streaming private-agent response. */
export class AgentStreamTranslator {
  readonly id: string
  readonly created: number
  readonly model: string
  private started = false
  private done = false
  private usage: AgentTokenUsage | undefined
  private finish: AgentFinishReason | undefined

  constructor(model: string, options: { readonly id?: string; readonly created?: number } = {}) {
    this.model = model
    this.id = options.id ?? `chatcmpl-gw-${randomUUID()}`
    this.created = options.created ?? Math.floor(Date.now() / 1000)
  }

  /** Whether `[DONE]` was emitted. */
  get finished(): boolean {
    return this.done
  }

  /** Token counts seen so far. */
  get usageOut(): { readonly inputTokens: number | null; readonly outputTokens: number | null } {
    return {
      inputTokens: this.usage === undefined ? null : (this.usage.inputTokens ?? null),
      outputTokens: this.usage === undefined ? null : (this.usage.outputTokens ?? null),
    }
  }

  /** Finish reason seen so far. */
  get finishReason(): string | undefined {
    return this.finish === undefined ? undefined : finishReasonOf(this.finish)
  }

  private emitDelta(delta: Record<string, unknown>): string {
    const body = this.started ? delta : { role: "assistant", ...delta }
    this.started = true
    return sseFrame(openAiChunk(this.id, this.created, this.model, body, null))
  }

  private emitEnd(): string[] {
    if (this.done) return []
    this.done = true
    const frames: string[] = []
    const finish = finishReasonOf(this.finish)
    const delta = this.started ? {} : { role: "assistant" }
    this.started = true
    frames.push(sseFrame(openAiChunk(this.id, this.created, this.model, delta, finish)))
    if (this.usage !== undefined) frames.push(sseFrame(openAiUsageChunk(this.id, this.created, this.model, this.usage)))
    frames.push("data: [DONE]\n\n")
    return frames
  }

  /** Translate one agent delta into zero or more SSE frames. */
  push(delta: AgentDelta): string[] {
    if (this.done) return []
    switch (delta.kind) {
      case "text":
        return delta.text === "" ? [] : [this.emitDelta({ content: delta.text })]
      case "thinking":
        return delta.text === "" ? [] : [this.emitDelta({ reasoning_content: delta.text })]
      case "tool": {
        const call = delta.name === undefined || delta.name === ""
          ? { index: delta.index, function: { arguments: delta.argumentsDelta } }
          : { index: delta.index, id: delta.id, type: "function", function: { name: delta.name, arguments: delta.argumentsDelta } }
        return [this.emitDelta({ tool_calls: [call] })]
      }
      case "usage":
        this.usage = delta.usage
        return []
      case "end": {
        this.finish = delta.reason
        return this.emitEnd()
      }
      default:
        return []
    }
  }

  /** Flush finish/usage/[DONE] when the upstream iterator ends without an end delta. */
  flush(): string[] {
    return this.emitEnd()
  }
}

/** Aggregated non-streaming private-agent response. */
export interface AggregatedAgentResponse {
  readonly text: string
  readonly reasoning: string
  readonly toolCalls: readonly { readonly id: string; readonly name: string; readonly arguments: string }[]
  readonly finishReason: "stop" | "tool_calls" | "length"
  readonly usage?: AgentTokenUsage
}

/** Collect agent deltas for one non-streaming response. */
export class AgentResponseAggregator {
  private text = ""
  private reasoning = ""
  private readonly tools = new Map<number, { id: string; name: string; arguments: string }>()
  private usage: AgentTokenUsage | undefined
  private finish: AgentFinishReason | undefined

  push(delta: AgentDelta): void {
    switch (delta.kind) {
      case "text":
        this.text += delta.text
        break
      case "thinking":
        this.reasoning += delta.text
        break
      case "tool": {
        const existing = this.tools.get(delta.index) ?? { id: delta.id, name: "", arguments: "" }
        existing.id = delta.id || existing.id
        if (delta.name !== undefined && delta.name !== "") existing.name = delta.name
        existing.arguments += delta.argumentsDelta
        this.tools.set(delta.index, existing)
        break
      }
      case "usage":
        this.usage = delta.usage
        break
      case "end":
        this.finish = delta.reason
        break
    }
  }

  result(): AggregatedAgentResponse {
    const toolCalls = [...this.tools.entries()]
      .sort(([left], [right]) => left - right)
      .map(([, call]) => call)
    const finishReason = finishReasonOf(this.finish ?? (toolCalls.length > 0 ? "tool-calls" : "stop"))
    return {
      text: this.text,
      reasoning: this.reasoning,
      toolCalls,
      finishReason,
      ...(this.usage === undefined ? {} : { usage: this.usage }),
    }
  }
}

/** Build one non-streaming OpenAI chat completion from an aggregated response. */
export function agentCompletionOf(aggregated: AggregatedAgentResponse, options: { readonly id?: string; readonly created?: number; readonly model: string }): Record<string, unknown> {
  const id = options.id ?? `chatcmpl-gw-${randomUUID()}`
  const created = options.created ?? Math.floor(Date.now() / 1000)
  const toolCalls = aggregated.toolCalls.map((call) => ({
    id: call.id,
    type: "function",
    function: { name: call.name, arguments: call.arguments },
  }))
  const content = aggregated.text !== "" ? aggregated.text : toolCalls.length > 0 ? null : ""
  return {
    id,
    object: "chat.completion",
    created,
    model: options.model,
    choices: [{
      index: 0,
      message: {
        role: "assistant",
        content,
        ...(aggregated.reasoning === "" ? {} : { reasoning_content: aggregated.reasoning }),
        ...(toolCalls.length === 0 ? {} : { tool_calls: toolCalls }),
      },
      finish_reason: aggregated.finishReason,
    }],
    ...(aggregated.usage === undefined ? {} : { usage: openAiUsage(aggregated.usage) }),
  }
}

/** Standard passthrough optional fields copied verbatim when the client sent them. */
export const COMPLETIONS_PASSTHROUGH = [
  "reasoning_effort",
  "max_completion_tokens",
  "tools",
  "tool_choice",
  "parallel_tool_calls",
  "response_format",
  "top_p",
  "presence_penalty",
  "frequency_penalty",
  "seed",
  "n",
  "logit_bias",
  "logprobs",
  "top_logprobs",
  "stream_options",
  "user",
] as const

/**
 * Build the upstream OpenAI chat-completions body: bare model, original
 * messages, explicit stream flag, and a whitelist of client options.
 */
export function buildUpstreamCompletionsBody(input: OpenAiChatRequest, upstreamModel: string): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: upstreamModel,
    messages: input.messages,
    stream: input.stream === true,
  }
  for (const key of COMPLETIONS_PASSTHROUGH) {
    if (input[key] !== undefined) body[key] = input[key]
  }
  if (typeof input.temperature === "number") body.temperature = input.temperature
  if (typeof input.max_tokens === "number") body.max_tokens = input.max_tokens
  if (Array.isArray(input.stop) && input.stop.length > 0) body.stop = input.stop
  else if (typeof input.stop === "string" && input.stop !== "") body.stop = input.stop
  return body
}
