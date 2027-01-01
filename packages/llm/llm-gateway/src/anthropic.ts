/**
 * MiniMax Anthropic Messages ↔ OpenAI Chat Completions translation.
 *
 * Requests: system/developer text → `system`, user/assistant/tool turns →
 * alternating `messages` content blocks (text, base64 images, tool_use,
 * tool_result), function tools → `input_schema`, OpenAI stop → `stop_sequences`.
 * Responses: both non-stream JSON and SSE events translate back to OpenAI
 * chunks/completions. `reasoning_effort` (OpenAI dialect) maps to Anthropic
 * extended thinking through a fixed budget ladder; thinking blocks and deltas
 * surface as `reasoning_content`.
 *
 * @module @matter/llm-gateway/anthropic
 */

import type { AgentTokenUsage, OpenAiChatRequest, OpenAiUsage } from "./openai.ts"
import { openAiChunk, openAiSseError, openAiUsage, openAiUsageChunk, sseFrame } from "./openai.ts"

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function textOfContent(content: unknown, imagePlaceholder = "[image omitted]"): string {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return content === null || content === undefined ? "" : String(content)
  const parts: string[] = []
  for (const raw of content) {
    if (typeof raw === "string") {
      parts.push(raw)
      continue
    }
    if (!isRecord(raw)) continue
    if ((raw.type === "text" || raw.type === "input_text") && typeof raw.text === "string") parts.push(raw.text)
    else if (raw.type === "image_url" || raw.type === "input_image") parts.push(imagePlaceholder)
  }
  return parts.join("")
}

function imageUrlOf(part: Record<string, unknown>): string | undefined {
  const image = part.image_url ?? part.image
  if (typeof image === "string") return image
  if (isRecord(image) && typeof image.url === "string") return image.url
  return undefined
}

function contentBlocksFor(content: unknown): unknown[] {
  if (typeof content === "string") return content === "" ? [] : [{ type: "text", text: content }]
  if (!Array.isArray(content)) return []
  const blocks: unknown[] = []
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
      const url = imageUrlOf(raw)
      const match = typeof url === "string" ? /^data:([^;,]+);base64,(.+)$/s.exec(url) : null
      if (match !== null && match[1] !== undefined && match[2] !== undefined) {
        blocks.push({ type: "image", source: { type: "base64", media_type: match[1], data: match[2] } })
      } else {
        // Remote URLs are not downloaded by the gateway in phase 1.
        blocks.push({ type: "text", text: "[image omitted: remote image URL]" })
      }
    }
  }
  return blocks
}

function parseJsonObject(raw: unknown): Record<string, unknown> {
  if (isRecord(raw)) return raw
  if (typeof raw !== "string") return {}
  try {
    const parsed = JSON.parse(raw) as unknown
    return isRecord(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

function positiveInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined
}

function toolsFor(value: unknown): unknown[] | undefined {
  if (!Array.isArray(value)) return undefined
  const tools: unknown[] = []
  for (const raw of value) {
    if (!isRecord(raw)) continue
    const fn = isRecord(raw.function) ? raw.function : raw
    const name = typeof fn.name === "string" ? fn.name.trim() : ""
    if (name === "") continue
    const description = typeof fn.description === "string" ? fn.description : ""
    const schema = isRecord(fn.parameters)
      ? fn.parameters
      : isRecord(fn.input_schema)
        ? fn.input_schema
        : { type: "object", properties: {} }
    tools.push({ name, description, input_schema: schema })
  }
  return tools.length === 0 ? undefined : tools
}

function toolChoiceFor(value: unknown): { readonly choice?: Record<string, unknown>; readonly disableTools?: boolean } {
  if (value === "none") return { disableTools: true }
  if (value === "auto") return { choice: { type: "auto" } }
  if (value === "required" || value === "any") return { choice: { type: "any" } }
  if (isRecord(value)) {
    const fn = isRecord(value.function) ? value.function : value
    const name = typeof fn.name === "string" ? fn.name : undefined
    if (name !== undefined && name !== "") return { choice: { type: "tool", name } }
  }
  return {}
}

/**
 * OpenAI-dialect `reasoning_effort` → Anthropic extended-thinking budget.
 * The ladder follows the gateway's fixed effort tiers (`minimal` is Anthropic's
 * 1024-token minimum; each higher tier doubles up to `max` = 32000) because
 * MiniMax exposes no per-model thinking-budget metadata; unknown values are
 * ignored for backward compatibility. Anthropic requires
 * `budget_tokens < max_tokens`.
 */
export const ANTHROPIC_THINKING_BUDGETS: Readonly<Record<string, number>> = {
  minimal: 1_024,
  low: 2_048,
  medium: 4_096,
  high: 8_192,
  xhigh: 16_384,
  max: 32_000,
}

/** Visible-answer tokens reserved when reasoning raises `max_tokens`. */
const THINKING_ANSWER_RESERVE_TOKENS = 1_024

function thinkingBudgetFor(value: unknown): number | undefined {
  if (typeof value !== "string") return undefined
  const level = value.trim().toLowerCase()
  return Object.hasOwn(ANTHROPIC_THINKING_BUDGETS, level) ? ANTHROPIC_THINKING_BUDGETS[level] : undefined
}

/**
 * Translate one OpenAI chat request into an Anthropic Messages body.
 * @param input - parsed OpenAI request.
 * @param upstreamModel - bare MiniMax model id.
 */
export function toAnthropicRequest(input: OpenAiChatRequest, upstreamModel: string): Record<string, unknown> {
  const systemParts: string[] = []
  const messages: { role: "user" | "assistant"; content: unknown[] }[] = []
  const push = (role: "user" | "assistant", blocks: unknown[]): void => {
    if (blocks.length === 0) return
    const last = messages.at(-1)
    if (last !== undefined && last.role === role) last.content.push(...blocks)
    else messages.push({ role, content: [...blocks] })
  }
  for (const raw of input.messages) {
    if (!isRecord(raw)) continue
    const role = raw.role
    if (role === "system" || role === "developer") {
      const text = textOfContent(raw.content)
      if (text !== "") systemParts.push(text)
      continue
    }
    if (role === "user") {
      push("user", contentBlocksFor(raw.content))
      continue
    }
    if (role === "assistant") {
      const blocks: unknown[] = []
      const text = textOfContent(raw.content)
      if (text !== "") blocks.push({ type: "text", text })
      const calls = Array.isArray(raw.tool_calls) ? raw.tool_calls : []
      for (const [index, call] of calls.entries()) {
        if (!isRecord(call)) continue
        const fn = isRecord(call.function) ? call.function : {}
        const name = typeof fn.name === "string" ? fn.name : ""
        if (name === "") continue
        const id = typeof call.id === "string" && call.id !== "" ? call.id : `call_${String(index)}`
        blocks.push({ type: "tool_use", id, name, input: parseJsonObject(fn.arguments) })
      }
      push("assistant", blocks)
      continue
    }
    if (role === "tool") {
      const callId = typeof raw.tool_call_id === "string" ? raw.tool_call_id : ""
      push("user", [{ type: "tool_result", tool_use_id: callId, content: textOfContent(raw.content) }])
    }
  }
  const choice = toolChoiceFor(input.tool_choice)
  const tools = choice.disableTools === true ? undefined : toolsFor(input.tools)
  const thinkingBudget = thinkingBudgetFor(input.reasoning_effort)
  let maxTokens = positiveInt(input.max_completion_tokens) ?? positiveInt(input.max_tokens) ?? 8_192
  if (thinkingBudget !== undefined && maxTokens <= thinkingBudget) {
    // Anthropic requires budget_tokens < max_tokens; keep a small reserve for text.
    maxTokens = thinkingBudget + THINKING_ANSWER_RESERVE_TOKENS
  }
  const body: Record<string, unknown> = {
    model: upstreamModel,
    max_tokens: maxTokens,
    messages,
  }
  if (systemParts.length > 0) body.system = systemParts.join("\n\n")
  if (thinkingBudget !== undefined) {
    // Anthropic extended thinking rejects temperature and top_p (temperature
    // must be 1, top_p > 0.95 or unset); drop them while thinking is enabled.
    body.thinking = { type: "enabled", budget_tokens: thinkingBudget }
  } else {
    if (typeof input.temperature === "number") body.temperature = input.temperature
    if (typeof input.top_p === "number") body.top_p = input.top_p
  }
  const stop = typeof input.stop === "string" ? [input.stop] : Array.isArray(input.stop) ? input.stop.filter((item): item is string => typeof item === "string") : undefined
  if (stop !== undefined && stop.length > 0) body.stop_sequences = stop
  if (tools !== undefined) body.tools = tools
  if (tools !== undefined && choice.choice !== undefined) {
    // Extended thinking only accepts tool_choice auto/none; drop a forced choice
    // so the upstream falls back to automatic tool selection.
    const forced = choice.choice.type === "any" || choice.choice.type === "tool"
    if (thinkingBudget === undefined || !forced) body.tool_choice = choice.choice
  }
  if (input.stream === true) body.stream = true
  return body
}

/** MiniMax Anthropic Messages endpoint for one base URL. */
export function anthropicMessagesUrl(baseURL: string): string {
  const base = baseURL.replace(/\/+$/, "")
  return base.endsWith("/v1") ? `${base}/messages` : `${base}/v1/messages`
}

/** MiniMax Anthropic-compatible model listing endpoint for one base URL. */
export function anthropicModelsUrl(baseURL: string): string {
  const base = baseURL.replace(/\/+$/, "")
  return base.endsWith("/v1") ? `${base}/models` : `${base}/v1/models`
}

function usageParts(raw: unknown): { inputTokens?: number; outputTokens?: number; cacheReadTokens?: number } {
  if (!isRecord(raw)) return {}
  const inputTokens = typeof raw.input_tokens === "number" ? raw.input_tokens : undefined
  const outputTokens = typeof raw.output_tokens === "number" ? raw.output_tokens : undefined
  const cacheReadTokens = typeof raw.cache_read_input_tokens === "number" ? raw.cache_read_input_tokens : undefined
  return {
    ...(inputTokens === undefined ? {} : { inputTokens }),
    ...(outputTokens === undefined ? {} : { outputTokens }),
    ...(cacheReadTokens === undefined ? {} : { cacheReadTokens }),
  }
}

function openAiUsageOf(parts: { inputTokens?: number; outputTokens?: number; cacheReadTokens?: number }): OpenAiUsage | undefined {
  if (parts.inputTokens === undefined && parts.outputTokens === undefined && parts.cacheReadTokens === undefined) return undefined
  const inputTokens = (parts.inputTokens ?? 0) + (parts.cacheReadTokens ?? 0)
  const outputTokens = parts.outputTokens ?? 0
  const usage: AgentTokenUsage = {
    inputTokens,
    outputTokens,
    totalTokens: inputTokens + outputTokens,
    ...(parts.cacheReadTokens === undefined ? {} : { cacheReadTokens: parts.cacheReadTokens }),
  }
  return openAiUsage(usage)
}

function mapStopReason(raw: unknown): "stop" | "tool_calls" | "length" {
  if (raw === "tool_use") return "tool_calls"
  if (raw === "max_tokens") return "length"
  return "stop"
}

/** Convert an Anthropic Messages JSON response into an OpenAI completion. */
export function fromAnthropicResponse(
  data: unknown,
  options: { readonly model: string; readonly id?: string; readonly created?: number },
): {
  readonly completion: Record<string, unknown>
  readonly usage: {
    readonly inputTokens: number | null
    readonly outputTokens: number | null
    readonly cacheReadTokens: number | null
  }
} {
  if (!isRecord(data)) throw new Error("Anthropic response is not an object")
  const content = Array.isArray(data.content) ? data.content : []
  let text = ""
  let reasoning = ""
  const toolCalls: { id: string; type: "function"; function: { name: string; arguments: string } }[] = []
  for (const raw of content) {
    if (!isRecord(raw)) continue
    if (raw.type === "text" && typeof raw.text === "string") {
      text += raw.text
    } else if (raw.type === "thinking") {
      const thinking = typeof raw.thinking === "string" ? raw.thinking : typeof raw.text === "string" ? raw.text : ""
      reasoning += thinking
    } else if (raw.type === "tool_use") {
      const name = typeof raw.name === "string" ? raw.name : ""
      if (name === "") continue
      const id = typeof raw.id === "string" && raw.id !== "" ? raw.id : `tool_${String(toolCalls.length)}`
      toolCalls.push({
        id,
        type: "function",
        function: { name, arguments: JSON.stringify(isRecord(raw.input) ? raw.input : (raw.input ?? {})) },
      })
    }
  }
  const usage = usageParts(data.usage)
  const usageOpenAi = openAiUsageOf(usage)
  const id = typeof data.id === "string" && data.id !== "" ? data.id : `chatcmpl-mm-${String(Date.now())}`
  const created = options.created ?? Math.floor(Date.now() / 1000)
  const completion: Record<string, unknown> = {
    id,
    object: "chat.completion",
    created,
    model: options.model,
    choices: [{
      index: 0,
      message: {
        role: "assistant",
        content: text !== "" ? text : toolCalls.length > 0 ? null : "",
        ...(reasoning === "" ? {} : { reasoning_content: reasoning }),
        ...(toolCalls.length === 0 ? {} : { tool_calls: toolCalls }),
      },
      finish_reason: mapStopReason(data.stop_reason),
    }],
    ...(usageOpenAi === undefined ? {} : { usage: usageOpenAi }),
  }
  const inputTokens = usage.inputTokens === undefined && usage.cacheReadTokens === undefined
    ? null
    : (usage.inputTokens ?? 0) + (usage.cacheReadTokens ?? 0)
  return {
    completion,
    usage: {
      inputTokens,
      outputTokens: usage.outputTokens ?? null,
      cacheReadTokens: usage.cacheReadTokens ?? null,
    },
  }
}

/** Streaming Anthropic SSE → OpenAI SSE translator. */
export class AnthropicStreamTranslator {
  private readonly model: string
  private id: string
  private readonly created: number
  private buffer = ""
  private dataLines: string[] = []
  private started = false
  private done = false
  private failed = false
  private finishReason: "stop" | "tool_calls" | "length" | undefined
  private inputTokens: number | undefined
  private outputTokens: number | undefined
  private cacheReadTokens: number | undefined
  private readonly toolIndexByBlock = new Map<number, number>()
  private nextToolIndex = 0

  constructor(options: { readonly model: string; readonly id?: string; readonly created?: number }) {
    this.model = options.model
    this.id = options.id ?? `chatcmpl-mm-${String(Date.now())}`
    this.created = options.created ?? Math.floor(Date.now() / 1000)
  }

  /** Whether the terminal chunk and `[DONE]` were emitted. */
  get finished(): boolean {
    return this.done
  }

  /** Whether an upstream error event was observed. */
  get errorSeen(): boolean {
    return this.failed
  }

  /** Token counts observed so far; input tokens include cache reads. */
  get usageOut(): { readonly inputTokens: number | null; readonly outputTokens: number | null; readonly cacheReadTokens: number | null } {
    const inputTokens = this.inputTokens === undefined && this.cacheReadTokens === undefined
      ? null
      : (this.inputTokens ?? 0) + (this.cacheReadTokens ?? 0)
    return {
      inputTokens,
      outputTokens: this.outputTokens ?? null,
      cacheReadTokens: this.cacheReadTokens ?? null,
    }
  }

  /** Last observed OpenAI finish reason. */
  get finishReasonValue(): string | undefined {
    return this.finishReason
  }

  private frame(delta: Record<string, unknown>, finishReason: string | null = null): string {
    this.started = true
    return sseFrame(openAiChunk(this.id, this.created, this.model, delta, finishReason))
  }

  private contentDelta(delta: Record<string, unknown>): string {
    if (!this.started) return this.frame({ role: "assistant", ...delta })
    return this.frame(delta)
  }

  private usageFrame(): string | undefined {
    const openAi = openAiUsageOf({
      ...(this.inputTokens === undefined ? {} : { inputTokens: this.inputTokens }),
      ...(this.outputTokens === undefined ? {} : { outputTokens: this.outputTokens }),
      ...(this.cacheReadTokens === undefined ? {} : { cacheReadTokens: this.cacheReadTokens }),
    })
    if (openAi === undefined) return undefined
    const usage: AgentTokenUsage = {
      inputTokens: openAi.prompt_tokens,
      outputTokens: openAi.completion_tokens,
      totalTokens: openAi.total_tokens,
      ...(this.cacheReadTokens === undefined ? {} : { cacheReadTokens: this.cacheReadTokens }),
    }
    return sseFrame(openAiUsageChunk(this.id, this.created, this.model, usage))
  }

  private finishFrames(): string[] {
    if (this.done) return []
    this.done = true
    const finish = this.finishReason ?? "stop"
    const frames: string[] = []
    if (this.started) frames.push(this.frame({}, finish))
    else {
      this.started = true
      frames.push(this.frame({ role: "assistant" }, finish))
    }
    const usage = this.usageFrame()
    if (usage !== undefined) frames.push(usage)
    frames.push("data: [DONE]\n\n")
    return frames
  }

  private updateUsage(raw: unknown): void {
    const parts = usageParts(raw)
    if (parts.inputTokens !== undefined) this.inputTokens = parts.inputTokens
    if (parts.outputTokens !== undefined) this.outputTokens = parts.outputTokens
    if (parts.cacheReadTokens !== undefined) this.cacheReadTokens = parts.cacheReadTokens
  }

  private handleEvent(event: Record<string, unknown>): string[] {
    const type = event.type
    if (type === "message_start") {
      const message = isRecord(event.message) ? event.message : {}
      if (typeof message.id === "string" && message.id !== "") this.id = message.id
      this.updateUsage(message.usage)
      if (!this.started) return [this.frame({ role: "assistant" })]
      return []
    }
    if (type === "content_block_start") {
      const block = isRecord(event.content_block) ? event.content_block : {}
      const blockIndex = typeof event.index === "number" ? event.index : 0
      if (block.type === "tool_use") {
        const toolIndex = this.nextToolIndex
        this.nextToolIndex += 1
        this.toolIndexByBlock.set(blockIndex, toolIndex)
        const id = typeof block.id === "string" && block.id !== "" ? block.id : `tool_${String(toolIndex)}`
        const name = typeof block.name === "string" ? block.name : ""
        return [this.contentDelta({ tool_calls: [{ index: toolIndex, id, type: "function", function: { name, arguments: "" } }] })]
      }
      if (block.type === "text" && typeof block.text === "string" && block.text !== "") {
        return [this.contentDelta({ content: block.text })]
      }
      if (block.type === "thinking") {
        const thinking = typeof block.thinking === "string" ? block.thinking : typeof block.text === "string" ? block.text : ""
        if (thinking !== "") return [this.contentDelta({ reasoning_content: thinking })]
      }
      return []
    }
    if (type === "content_block_delta") {
      const delta = isRecord(event.delta) ? event.delta : {}
      const blockIndex = typeof event.index === "number" ? event.index : 0
      if (delta.type === "text_delta" && typeof delta.text === "string" && delta.text !== "") {
        return [this.contentDelta({ content: delta.text })]
      }
      if (delta.type === "thinking_delta") {
        const thinking = typeof delta.thinking === "string" ? delta.thinking : typeof delta.text === "string" ? delta.text : ""
        return thinking === "" ? [] : [this.contentDelta({ reasoning_content: thinking })]
      }
      if (delta.type === "input_json_delta") {
        const partial = typeof delta.partial_json === "string" ? delta.partial_json : ""
        if (partial === "") return []
        let toolIndex = this.toolIndexByBlock.get(blockIndex)
        if (toolIndex === undefined) {
          toolIndex = this.nextToolIndex
          this.nextToolIndex += 1
          this.toolIndexByBlock.set(blockIndex, toolIndex)
        }
        return [this.contentDelta({ tool_calls: [{ index: toolIndex, function: { arguments: partial } }] })]
      }
      return []
    }
    if (type === "message_delta") {
      const delta = isRecord(event.delta) ? event.delta : {}
      if (typeof delta.stop_reason === "string") this.finishReason = mapStopReason(delta.stop_reason)
      this.updateUsage(event.usage)
      return []
    }
    if (type === "message_stop") {
      return this.finishFrames()
    }
    if (type === "error") {
      this.failed = true
      this.done = true
      const error = isRecord(event.error) ? event.error : {}
      const message = typeof error.message === "string" ? error.message : "Anthropic stream error"
      return [openAiSseError("upstream_error", message.slice(0, 200))]
    }
    return []
  }

  private processLine(line: string, frames: string[]): void {
    const clean = line.endsWith("\r") ? line.slice(0, -1) : line
    if (clean === "") {
      if (this.dataLines.length === 0) return
      const payload = this.dataLines.join("\n")
      this.dataLines = []
      if (payload.trim() === "" || payload.trim() === "[DONE]") return
      try {
        const parsed = JSON.parse(payload) as unknown
        if (isRecord(parsed)) frames.push(...this.handleEvent(parsed))
      } catch {
        // Ignore malformed frames; the stream continues.
      }
      return
    }
    if (clean.startsWith("data:")) {
      this.dataLines.push(clean.slice(5).trimStart())
    }
  }

  /** Push decoded text from the upstream body; returns OpenAI SSE frames. */
  push(chunkText: string): string[] {
    if (this.done) return []
    this.buffer += chunkText
    const lines = this.buffer.split("\n")
    this.buffer = lines.pop() ?? ""
    const frames: string[] = []
    for (const line of lines) this.processLine(line, frames)
    return frames
  }

  /** Flush buffered frames and emit a terminal finish when the stream ended. */
  end(): string[] {
    const frames: string[] = []
    if (this.buffer !== "") {
      const rest = this.buffer
      this.buffer = ""
      this.processLine(rest, frames)
    }
    if (!this.done && this.dataLines.length > 0) {
      const payload = this.dataLines.join("\n")
      this.dataLines = []
      try {
        const parsed = JSON.parse(payload) as unknown
        if (isRecord(parsed)) frames.push(...this.handleEvent(parsed))
      } catch {
        // Ignore a torn trailing payload.
      }
    }
    if (!this.done && !this.failed) frames.push(...this.finishFrames())
    return frames
  }
}

/** Validate a MiniMax request body has at least one message (for clear 400s). */
export function anthropicRequestHasMessages(body: Record<string, unknown>): boolean {
  return Array.isArray(body.messages) && body.messages.length > 0
}
