/**
 * OpenAI Responses API gateway entry (`POST /v1/responses`) for Codex CLI and
 * other Responses clients. Requests translate into the gateway's OpenAI chat
 * pipeline over loopback (reusing virtual key auth, catalog routing, upstream
 * adapters, usage accounting, and pricing), then OpenAI chat responses/SSE are
 * translated back into Responses objects/events.
 *
 * @module @matter/llm-gateway/responses
 */

import { randomUUID } from "node:crypto"
import type { IncomingMessage, ServerResponse } from "node:http"
import type { GatewayCatalog } from "./catalog.ts"
import type { GatewayConfig } from "./config.ts"
import { bearerOf, type KeyStore, type KeyVerification } from "./keys.ts"
import type { OpenAiChatRequest } from "./openai.ts"
import { DEFAULT_ANTHROPIC_MODEL } from "./anthropic-messages.ts"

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

/** Gateway model id used when a Responses client sends an old/default model alias. */
export const DEFAULT_RESPONSES_MODEL = DEFAULT_ANTHROPIC_MODEL

/** Runtime slice needed by the Responses entry; `Runtime` satisfies it. */
export interface ResponsesRuntime {
  readonly config: GatewayConfig
  readonly env: Readonly<Record<string, string | undefined>>
  readonly keys: KeyStore
  readonly catalog: GatewayCatalog
  boundPort(): number | undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function openAiError(message: string, type: string, code: string): Record<string, unknown> {
  return { error: { message, type, code } }
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  if (res.headersSent || res.destroyed) return
  res.writeHead(status, { ...JSON_HEADERS })
  res.end(JSON.stringify(body ?? null))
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

function verifyRequest(runtime: ResponsesRuntime, req: IncomingMessage): { readonly token: string | undefined; readonly verdict: KeyVerification } {
  const headers: Record<string, string | string[] | undefined> = { ...(req.headers as Record<string, string | string[] | undefined>) }
  let token = bearerOf(headers)
  if (token === undefined) {
    const xApiKey = headers["x-api-key"]
    const raw = Array.isArray(xApiKey) ? xApiKey[0] : xApiKey
    if (typeof raw === "string" && raw.trim() !== "") {
      token = raw.trim()
      headers.authorization = `Bearer ${token}`
    }
  }
  return { token, verdict: runtime.keys.verify(headers) }
}

// ---------------------------------------------------------------------------
// Request translation: Responses API → OpenAI Chat Completions
// ---------------------------------------------------------------------------

function textOfContentParts(content: unknown): string {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return content === null || content === undefined ? "" : String(content)
  const parts: string[] = []
  for (const raw of content) {
    if (typeof raw === "string") {
      parts.push(raw)
      continue
    }
    if (!isRecord(raw)) continue
    if ((raw.type === "text" || raw.type === "input_text" || raw.type === "output_text") && typeof raw.text === "string") {
      parts.push(raw.text)
    }
  }
  return parts.join("\n")
}

function imageUrlOfPart(part: Record<string, unknown>): string | undefined {
  const image = part.image_url ?? part.image
  if (typeof image === "string") return image
  if (isRecord(image) && typeof image.url === "string") return image.url
  return undefined
}

function openAiContentOf(content: unknown): string | Record<string, unknown>[] {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return content === null || content === undefined ? "" : String(content)
  const parts: Record<string, unknown>[] = []
  let hasImage = false
  for (const raw of content) {
    if (typeof raw === "string") {
      if (raw !== "") parts.push({ type: "text", text: raw })
      continue
    }
    if (!isRecord(raw)) continue
    if ((raw.type === "text" || raw.type === "input_text" || raw.type === "output_text") && typeof raw.text === "string") {
      if (raw.text !== "") parts.push({ type: "text", text: raw.text })
      continue
    }
    if (raw.type === "input_image" || raw.type === "image_url") {
      const url = imageUrlOfPart(raw)
      if (typeof url === "string" && url !== "") {
        parts.push({ type: "image_url", image_url: { url } })
        hasImage = true
      }
    }
  }
  if (parts.length === 0) return ""
  if (!hasImage) return parts.map((part) => (typeof part.text === "string" ? part.text : "")).join("\n")
  return parts
}

function outputText(value: unknown): string {
  if (typeof value === "string") return value
  if (Array.isArray(value)) return textOfContentParts(value)
  if (value === null || value === undefined) return ""
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

function convertResponsesTools(value: unknown): Record<string, unknown>[] | undefined {
  if (!Array.isArray(value)) return undefined
  const tools: Record<string, unknown>[] = []
  for (const raw of value) {
    if (!isRecord(raw)) continue
    if (raw.type === "namespace") continue
    if (raw.type !== "function" && !isRecord(raw.function)) continue
    const fn = isRecord(raw.function) ? raw.function : raw
    const name = typeof fn.name === "string" ? fn.name.trim() : ""
    if (name === "") continue
    const description = typeof fn.description === "string" ? fn.description : ""
    const parameters = isRecord(fn.parameters)
      ? fn.parameters
      : isRecord(fn.input_schema)
        ? fn.input_schema
        : { type: "object", properties: {} }
    tools.push({ type: "function", function: { name, description, parameters } })
  }
  return tools.length === 0 ? undefined : tools
}

function convertResponsesToolChoice(value: unknown): unknown {
  if (typeof value === "string") {
    if (value === "auto" || value === "none" || value === "required") return value
    return undefined
  }
  if (!isRecord(value)) return undefined
  if (value.type === "function") {
    if (isRecord(value.function)) return value
    if (typeof value.name === "string" && value.name !== "") return { type: "function", function: { name: value.name } }
  }
  return undefined
}

/**
 * Translate a Responses API request body into an OpenAI chat request body.
 * Supports string/array `input`, message text/image parts, function_call,
 * function_call_output, flat function tools, tool_choice, reasoning effort,
 * max_output_tokens, sampling, and prompt_cache_key as `user`.
 */
export function toOpenAiChatRequest(body: Record<string, unknown>, model: string): OpenAiChatRequest {
  const messages: Record<string, unknown>[] = []
  if (typeof body.instructions === "string" && body.instructions !== "") {
    messages.push({ role: "system", content: body.instructions })
  }
  const input = body.input
  if (typeof input === "string") {
    messages.push({ role: "user", content: input })
  } else if (Array.isArray(input)) {
    for (const rawItem of input) {
      if (!isRecord(rawItem)) continue
      const type = rawItem.type
      if (type === "message") {
        const role = rawItem.role === "developer" ? "system" : rawItem.role
        if (role !== "system" && role !== "user" && role !== "assistant") continue
        const content = openAiContentOf(rawItem.content)
        if (content === "") continue
        messages.push({ role, content })
        continue
      }
      if (type === "function_call") {
        const name = typeof rawItem.name === "string" ? rawItem.name : ""
        if (name === "") continue
        const rawArgs = rawItem.arguments
        const args = typeof rawArgs === "string" ? rawArgs : rawArgs === undefined || rawArgs === null ? "{}" : JSON.stringify(rawArgs)
        const callId = typeof rawItem.call_id === "string" && rawItem.call_id !== ""
          ? rawItem.call_id
          : typeof rawItem.id === "string" && rawItem.id !== "" ? rawItem.id : `call_${String(messages.length)}`
        const call = { id: callId, type: "function", function: { name, arguments: args } }
        const last = messages.at(-1)
        if (last !== undefined && last.role === "assistant") {
          const existing = Array.isArray(last.tool_calls) ? last.tool_calls : []
          last.tool_calls = [...existing, call]
        } else {
          messages.push({ role: "assistant", content: null, tool_calls: [call] })
        }
        continue
      }
      if (type === "function_call_output" || type === "custom_tool_call_output") {
        const callId = typeof rawItem.call_id === "string" ? rawItem.call_id : ""
        messages.push({
          role: "tool",
          tool_call_id: callId,
          content: outputText(rawItem.output),
        })
        continue
      }
      // reasoning, web_search_call, item_reference, etc. are ignored.
    }
  }
  const tools = convertResponsesTools(body.tools)
  const toolChoice = tools === undefined ? undefined : convertResponsesToolChoice(body.tool_choice)
  const reasoning = isRecord(body.reasoning) && typeof body.reasoning.effort === "string" ? body.reasoning.effort.trim() : ""
  const effort = reasoning === "" ? undefined : reasoning.toLowerCase() === "none" ? "off" : reasoning
  const request: Record<string, unknown> = {
    model,
    messages,
  }
  if (tools !== undefined) request.tools = tools
  if (toolChoice !== undefined) request.tool_choice = toolChoice
  if (typeof body.stream === "boolean") request.stream = body.stream
  if (typeof body.temperature === "number") request.temperature = body.temperature
  if (typeof body.top_p === "number") request.top_p = body.top_p
  if (typeof body.max_output_tokens === "number" && body.max_output_tokens > 0) request.max_tokens = body.max_output_tokens
  if (typeof body.max_tokens === "number" && body.max_tokens > 0 && request.max_tokens === undefined) request.max_tokens = body.max_tokens
  if (typeof body.parallel_tool_calls === "boolean") request.parallel_tool_calls = body.parallel_tool_calls
  if (effort !== undefined) request.reasoning_effort = effort
  if (typeof body.prompt_cache_key === "string" && body.prompt_cache_key !== "" && typeof body.user !== "string") {
    request.user = body.prompt_cache_key
  } else if (typeof body.user === "string" && body.user !== "") {
    request.user = body.user
  }
  return request as unknown as OpenAiChatRequest
}

/** Resolve a Responses model id, mapping legacy/default aliases to the gateway default model. */
export function resolveResponsesModelName(
  runtime: Pick<ResponsesRuntime, "catalog" | "config" | "env">,
  raw: unknown,
): { readonly requested: string; readonly model: string } {
  const configured = runtime.env.MATTER_GATEWAY_DEFAULT_MODEL?.trim()
  const fallback = configured !== undefined && configured !== "" ? configured : DEFAULT_RESPONSES_MODEL
  let model = typeof raw === "string" ? raw.trim() : ""
  model = model.replace(/\[1m\]$/i, "").trim()
  if (model === "") return { requested: fallback, model: fallback }
  if (/^claude([-/_.].*)?$/i.test(model) || /^gpt([-/_.].*)?$/i.test(model) || /^codex([-/_.].*)?$/i.test(model) || /^o\d/i.test(model) || /^(sonnet|opus|haiku)$/i.test(model)) {
    return { requested: model, model: fallback }
  }
  if (runtime.catalog.resolveModel(model).found) return { requested: model, model }
  return { requested: model, model }
}

// ---------------------------------------------------------------------------
// Response translation: OpenAI completion/SSE → Responses API
// ---------------------------------------------------------------------------

function randomId(prefix: string): string {
  return `${prefix}_${randomUUID().replace(/-/g, "").slice(0, 24)}`
}

interface ResponsesUsage {
  readonly inputTokens: number
  readonly outputTokens: number
  readonly totalTokens: number
  readonly cachedTokens: number
  readonly reasoningTokens: number
}

function responsesUsageOf(input: {
  readonly inputTokens?: number
  readonly outputTokens?: number
  readonly cachedTokens?: number
  readonly reasoningTokens?: number
}): ResponsesUsage {
  const inputTokens = input.inputTokens ?? 0
  const outputTokens = input.outputTokens ?? 0
  return {
    inputTokens,
    outputTokens,
    totalTokens: inputTokens + outputTokens,
    cachedTokens: input.cachedTokens ?? 0,
    reasoningTokens: input.reasoningTokens ?? 0,
  }
}

function usageOfOpenAi(raw: unknown): ResponsesUsage {
  if (!isRecord(raw)) return responsesUsageOf({})
  const prompt = typeof raw.prompt_tokens === "number" ? raw.prompt_tokens : 0
  const completion = typeof raw.completion_tokens === "number" ? raw.completion_tokens : 0
  const cached = isRecord(raw.prompt_tokens_details) && typeof raw.prompt_tokens_details.cached_tokens === "number"
    ? raw.prompt_tokens_details.cached_tokens
    : 0
  const reasoning = isRecord(raw.completion_tokens_details) && typeof raw.completion_tokens_details.reasoning_tokens === "number"
    ? raw.completion_tokens_details.reasoning_tokens
    : 0
  return responsesUsageOf({ inputTokens: prompt, outputTokens: completion, cachedTokens: cached, reasoningTokens: reasoning })
}

function responsesUsageJson(usage: ResponsesUsage): Record<string, unknown> {
  return {
    input_tokens: usage.inputTokens,
    input_tokens_details: { cached_tokens: usage.cachedTokens },
    output_tokens: usage.outputTokens,
    output_tokens_details: { reasoning_tokens: usage.reasoningTokens },
    total_tokens: usage.totalTokens,
  }
}

function textItem(id: string, text: string, status: "in_progress" | "completed", content?: unknown[]): Record<string, unknown> {
  return {
    id,
    type: "message",
    status,
    role: "assistant",
    content: content ?? [{ type: "output_text", text, annotations: [] }],
  }
}

function functionItem(id: string, callId: string, name: string, args: string, status: "in_progress" | "completed"): Record<string, unknown> {
  return { id, type: "function_call", status, call_id: callId, name, arguments: args }
}

function responseObject(input: {
  readonly id: string
  readonly model: string
  readonly createdAt: number
  readonly status: "completed" | "incomplete" | "in_progress" | "failed"
  readonly output: readonly Record<string, unknown>[]
  readonly usage?: ResponsesUsage
  readonly error?: Record<string, unknown> | null
  readonly incompleteReason?: string
}): Record<string, unknown> {
  return {
    id: input.id,
    object: "response",
    created_at: input.createdAt,
    status: input.status,
    error: input.error ?? null,
    incomplete_details: input.incompleteReason === undefined ? null : { reason: input.incompleteReason },
    model: input.model,
    output: input.output,
    parallel_tool_calls: true,
    usage: input.usage === undefined ? null : responsesUsageJson(input.usage),
  }
}

/** Translate one non-stream OpenAI chat completion into a Responses object. */
export function fromOpenAiCompletion(completion: unknown, model: string): Record<string, unknown> {
  if (!isRecord(completion)) throw new Error("OpenAI completion is not an object")
  const id = randomId("resp")
  const createdAt = typeof completion.created === "number" ? completion.created : Math.floor(Date.now() / 1000)
  const choices = Array.isArray(completion.choices) ? completion.choices : []
  const choice = isRecord(choices[0]) ? choices[0] : {}
  const message = isRecord(choice.message) ? choice.message : {}
  const text = typeof message.content === "string" ? message.content : ""
  const output: Record<string, unknown>[] = []
  if (text !== "" || !Array.isArray(message.tool_calls) || message.tool_calls.length === 0) {
    output.push(textItem(randomId("msg"), text, "completed"))
  }
  const toolCalls = Array.isArray(message.tool_calls) ? message.tool_calls : []
  for (const [index, rawCall] of toolCalls.entries()) {
    if (!isRecord(rawCall)) continue
    const fn = isRecord(rawCall.function) ? rawCall.function : {}
    const name = typeof fn.name === "string" ? fn.name : ""
    if (name === "") continue
    const callId = typeof rawCall.id === "string" && rawCall.id !== "" ? rawCall.id : `call_${String(index)}`
    const args = typeof fn.arguments === "string" ? fn.arguments : "{}"
    output.push(functionItem(randomId("fc"), callId, name, args, "completed"))
  }
  const finishReason = choice.finish_reason
  const incomplete = finishReason === "length"
  return responseObject({
    id,
    model,
    createdAt,
    status: incomplete ? "incomplete" : "completed",
    output,
    usage: usageOfOpenAi(completion.usage),
    ...(incomplete ? { incompleteReason: "max_output_tokens" } : {}),
  })
}

function sseEvent(type: string, payload: Record<string, unknown>): string {
  return `event: ${type}\ndata: ${JSON.stringify({ type, ...payload })}\n\n`
}

interface StreamingToolState {
  outputIndex: number
  itemId: string
  callId: string
  name: string
  started: boolean
  argsTotal: string
  pendingArgs: string
}

/**
 * Streaming OpenAI chat SSE → Responses API SSE translator. Emits
 * response.created, output item/part events, text deltas, function call
 * argument deltas, response.completed (or response.incomplete/failed).
 */
export class ResponsesSseTranslator {
  private readonly model: string
  private readonly id: string
  private readonly createdAt: number
  private buffer = ""
  private dataLines: string[] = []
  private started = false
  private done = false
  private failed = false
  private nextOutputIndex = 0
  private message: { readonly outputIndex: number; readonly itemId: string; text: string; open: boolean } | undefined
  private readonly tools = new Map<number, StreamingToolState>()
  private finishReason: string | undefined
  private usage: ResponsesUsage = responsesUsageOf({})
  private readonly orderedItems: { readonly index: number; readonly item: Record<string, unknown> }[] = []

  constructor(options: { readonly model: string; readonly id?: string; readonly createdAt?: number }) {
    this.model = options.model
    this.id = options.id ?? randomId("resp")
    this.createdAt = options.createdAt ?? Math.floor(Date.now() / 1000)
  }

  /** Whether a terminal event (completed/incomplete/failed) was emitted. */
  get finished(): boolean {
    return this.done
  }

  /** Whether an upstream error was observed. */
  get errorSeen(): boolean {
    return this.failed
  }

  private ensureStart(frames: string[]): void {
    if (this.started) return
    this.started = true
    frames.push(sseEvent("response.created", {
      response: responseObject({
        id: this.id,
        model: this.model,
        createdAt: this.createdAt,
        status: "in_progress",
        output: [],
      }),
    }))
  }

  private closeMessage(frames: string[]): void {
    const message = this.message
    if (message === undefined || !message.open) return
    message.open = false
    const item = textItem(message.itemId, message.text, "completed")
    frames.push(sseEvent("response.output_text.done", {
      item_id: message.itemId,
      output_index: message.outputIndex,
      content_index: 0,
      text: message.text,
    }))
    frames.push(sseEvent("response.content_part.done", {
      item_id: message.itemId,
      output_index: message.outputIndex,
      content_index: 0,
      part: { type: "output_text", text: message.text, annotations: [] },
    }))
    frames.push(sseEvent("response.output_item.done", { output_index: message.outputIndex, item }))
    this.orderedItems.push({ index: message.outputIndex, item })
    this.message = undefined
  }

  private openMessage(frames: string[]): { readonly outputIndex: number; readonly itemId: string; text: string; open: boolean } {
    const outputIndex = this.nextOutputIndex
    this.nextOutputIndex += 1
    const message = { outputIndex, itemId: randomId("msg"), text: "", open: true }
    this.message = message
    frames.push(sseEvent("response.output_item.added", {
      output_index: outputIndex,
      item: textItem(message.itemId, "", "in_progress", []),
    }))
    frames.push(sseEvent("response.content_part.added", {
      item_id: message.itemId,
      output_index: outputIndex,
      content_index: 0,
      part: { type: "output_text", text: "", annotations: [] },
    }))
    return message
  }

  private emitText(text: string, frames: string[]): void {
    this.ensureStart(frames)
    const message = this.message !== undefined && this.message.open ? this.message : this.openMessage(frames)
    message.text += text
    frames.push(sseEvent("response.output_text.delta", {
      item_id: message.itemId,
      output_index: message.outputIndex,
      content_index: 0,
      delta: text,
    }))
  }

  private emitToolDelta(rawCall: unknown, frames: string[]): void {
    if (!isRecord(rawCall)) return
    const oaiIndex = typeof rawCall.index === "number" ? rawCall.index : 0
    const fn = isRecord(rawCall.function) ? rawCall.function : {}
    const id = typeof rawCall.id === "string" && rawCall.id !== "" ? rawCall.id : undefined
    const name = typeof fn.name === "string" && fn.name !== "" ? fn.name : undefined
    const args = typeof fn.arguments === "string" ? fn.arguments : undefined
    let state = this.tools.get(oaiIndex)
    if (state === undefined) {
      state = {
        outputIndex: -1,
        itemId: randomId("fc"),
        callId: id ?? `call_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
        name: name ?? "",
        started: false,
        argsTotal: "",
        pendingArgs: "",
      }
      this.tools.set(oaiIndex, state)
    } else {
      if (id !== undefined) state.callId = id
      if (name !== undefined) state.name = name
    }
    if (args !== undefined && args !== "") {
      state.argsTotal += args
      state.pendingArgs += args
    }
    if (!state.started && state.name !== "") {
      this.ensureStart(frames)
      this.closeMessage(frames)
      state.outputIndex = this.nextOutputIndex
      this.nextOutputIndex += 1
      state.started = true
      frames.push(sseEvent("response.output_item.added", {
        output_index: state.outputIndex,
        item: functionItem(state.itemId, state.callId, state.name, "", "in_progress"),
      }))
    }
    if (state.started && state.pendingArgs !== "") {
      frames.push(sseEvent("response.function_call_arguments.delta", {
        item_id: state.itemId,
        output_index: state.outputIndex,
        delta: state.pendingArgs,
      }))
      state.pendingArgs = ""
    }
  }

  private handleChunk(chunk: Record<string, unknown>, frames: string[]): void {
    if (isRecord(chunk.error)) {
      this.ensureStart(frames)
      const message = typeof chunk.error.message === "string" ? chunk.error.message : "上游流错误"
      const type = typeof chunk.error.type === "string" ? chunk.error.type : "upstream_error"
      const code = typeof chunk.error.code === "string" ? chunk.error.code : "upstream_error"
      this.failed = true
      this.done = true
      frames.push(sseEvent("response.failed", {
        response: responseObject({
          id: this.id,
          model: this.model,
          createdAt: this.createdAt,
          status: "failed",
          output: this.orderedItems.map((entry) => entry.item),
          error: { message, type, code },
        }),
      }))
      return
    }
    this.ensureStart(frames)
    if (isRecord(chunk.usage)) this.usage = usageOfOpenAi(chunk.usage)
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

  /** Push decoded OpenAI SSE text; returns Responses SSE frames. */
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
    this.closeMessage(frames)
    const tools = [...this.tools.values()].filter((state) => state.started).sort((left, right) => left.outputIndex - right.outputIndex)
    for (const state of tools) {
      if (state.pendingArgs !== "") {
        frames.push(sseEvent("response.function_call_arguments.delta", {
          item_id: state.itemId,
          output_index: state.outputIndex,
          delta: state.pendingArgs,
        }))
        state.pendingArgs = ""
      }
      frames.push(sseEvent("response.function_call_arguments.done", {
        item_id: state.itemId,
        output_index: state.outputIndex,
        arguments: state.argsTotal,
      }))
      const item = functionItem(state.itemId, state.callId, state.name, state.argsTotal, "completed")
      frames.push(sseEvent("response.output_item.done", { output_index: state.outputIndex, item }))
      this.orderedItems.push({ index: state.outputIndex, item })
    }
    const orderedOutput = [...this.orderedItems]
      .sort((left, right) => left.index - right.index)
      .map((entry) => entry.item)
    const incomplete = this.finishReason === "length"
    const status = incomplete ? "incomplete" : "completed"
    const response = responseObject({
      id: this.id,
      model: this.model,
      createdAt: this.createdAt,
      status,
      output: orderedOutput,
      usage: this.usage,
      ...(incomplete ? { incompleteReason: "max_output_tokens" } : {}),
    })
    frames.push(sseEvent(incomplete ? "response.incomplete" : "response.completed", { response }))
    return frames
  }

  /** Flush buffered frames and emit a terminal event when the stream ends. */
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

function loopbackUrl(runtime: ResponsesRuntime): string | undefined {
  const port = runtime.boundPort()
  if (port === undefined) return undefined
  const host = runtime.config.host === "::1" ? "[::1]" : runtime.config.host
  return `http://${host}:${String(port)}`
}

function passthroughError(res: ServerResponse, status: number, text: string): void {
  let body: unknown
  try {
    body = JSON.parse(text) as unknown
  } catch {
    body = openAiError(text === "" ? `gateway HTTP ${String(status)}` : text.slice(0, 300), "invalid_request_error", "invalid_request")
  }
  if (!isRecord(body) || !isRecord(body.error)) {
    body = openAiError("gateway request failed", "invalid_request_error", "invalid_request")
  }
  sendJson(res, status, body)
}

/** Handle `POST /v1/responses` (OpenAI Responses API compatible for Codex). */
export async function handleResponses(runtime: ResponsesRuntime, req: IncomingMessage, res: ServerResponse): Promise<void> {
  try {
    const { token, verdict } = verifyRequest(runtime, req)
    if (!verdict.ok || token === undefined) {
      sendJson(res, 401, openAiError("虚拟 key 无效或缺失", "invalid_request_error", verdict.ok ? "missing_key" : verdict.code))
      return
    }
    let raw: unknown
    try {
      raw = await readJsonBody(req)
    } catch (error) {
      if (!(error instanceof Error) || !("status" in error) || !("code" in error)) throw error
      const err = error as HttpError
      sendJson(res, err.status, openAiError(err.message, "invalid_request_error", err.code))
      return
    }
    if (!isRecord(raw)) {
      sendJson(res, 400, openAiError("request body must be a JSON object", "invalid_request_error", "invalid_request"))
      return
    }
    if (!(typeof raw.input === "string" || Array.isArray(raw.input))) {
      sendJson(res, 400, openAiError("input is required", "invalid_request_error", "invalid_request"))
      return
    }
    const base = loopbackUrl(runtime)
    if (base === undefined) {
      sendJson(res, 503, openAiError("gateway is not bound", "api_error", "not_configured"))
      return
    }
    const { requested, model } = resolveResponsesModelName(runtime, raw.model)
    const stream = raw.stream === true
    const chatBody = toOpenAiChatRequest(raw, model)
    const controller = new AbortController()
    res.on("close", () => {
      if (!res.writableEnded) controller.abort()
    })
    const headers: Record<string, string> = {
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
    }
    const opencodeSession = req.headers["x-opencode-session"]
    if (typeof opencodeSession === "string" && opencodeSession !== "") headers["x-opencode-session"] = opencodeSession
    let chat: Response
    try {
      chat = await fetch(`${base}/v1/chat/completions`, {
        method: "POST",
        headers,
        body: JSON.stringify(chatBody),
        signal: controller.signal,
      })
    } catch (error) {
      if (controller.signal.aborted) return
      sendJson(res, 502, openAiError("gateway loopback request failed", "api_error", "upstream_unreachable"))
      return
    }
    if (!chat.ok) {
      const text = await chat.text().catch(() => "")
      passthroughError(res, chat.status, text)
      return
    }
    if (!stream) {
      let completion: unknown
      try {
        completion = await chat.json()
      } catch {
        sendJson(res, 502, openAiError("上游返回非 JSON", "api_error", "upstream_error"))
        return
      }
      let response: Record<string, unknown>
      try {
        response = fromOpenAiCompletion(completion, requested)
      } catch {
        sendJson(res, 502, openAiError("上游响应格式无法转换", "api_error", "upstream_error"))
        return
      }
      sendJson(res, 200, response)
      return
    }
    if (res.headersSent || res.destroyed) return
    res.writeHead(200, SSE_HEADERS)
    const translator = new ResponsesSseTranslator({ model: requested })
    const writeFrames = (frames: readonly string[]): void => {
      for (const frame of frames) {
        if (!res.writableEnded && !res.destroyed) res.write(frame)
      }
    }
    if (chat.body === null) {
      writeFrames(translator.end())
    } else {
      const reader = chat.body.getReader()
      const decoder = new TextDecoder()
      try {
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          if (value === undefined || value.length === 0) continue
          writeFrames(translator.push(decoder.decode(value, { stream: true })))
        }
        writeFrames(translator.end())
      } catch {
        if (!controller.signal.aborted && !res.writableEnded && !res.destroyed) {
          res.write(sseEvent("response.failed", {
            response: responseObject({
              id: randomId("resp"),
              model: requested,
              createdAt: Math.floor(Date.now() / 1000),
              status: "failed",
              output: [],
              error: { message: "gateway stream interrupted", type: "api_error", code: "upstream_error" },
            }),
          }))
        }
      } finally {
        try {
          await reader.cancel()
        } catch {
          // ignore
        }
      }
    }
    if (!res.writableEnded && !res.destroyed) res.end()
  } catch (error) {
    sendInternalError(res, error)
  }
}

function sendInternalError(res: ServerResponse, error: unknown): void {
  if (!res.headersSent) sendJson(res, 500, openAiError("gateway internal error", "api_error", "other"))
  else if (!res.writableEnded && !res.destroyed) {
    try {
      res.end()
    } catch {
      // ignore
    }
  }
  void error
}
