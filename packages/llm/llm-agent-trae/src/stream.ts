/**
 * Trae named-SSE decoding and delta translation.
 *
 * Trae sends `event:` and `data:` pairs rather than OpenAI `data:`-only
 * frames. `event:done` terminates the stream; business errors also arrive on
 * HTTP 200 as `event:error`.
 *
 * @module @matter/llm-agent-trae/stream
 */

import { AgentFailureError, type AgentDelta, type TokenUsage } from "@matter/llm-agent"
import { streamFailure } from "./errors.ts"

/** One decoded SSE frame. */
export interface TraeSseFrame {
  readonly event: string
  readonly data: unknown
}

/** Fixed block index for visible text. */
const TEXT_INDEX = 0
/** Fixed block index for reasoning text. */
const REASONING_INDEX = 1
/** First block index assigned to tool calls. */
const TOOL_BASE = 2

/** Read named SSE frames from one response body. */
export async function* traeFrames(body: ReadableStream<Uint8Array>): AsyncIterable<TraeSseFrame> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ""
  let event = ""
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      const lines = buffer.split("\n")
      buffer = lines.pop() ?? ""
      for (const raw of lines) {
        const line = raw.replace(/\r$/, "")
        if (line.startsWith("event:")) {
          event = line.slice("event:".length).trim()
          continue
        }
        if (!line.startsWith("data:")) continue
        const payload = line.slice("data:".length).trim()
        yield { event, data: parseData(payload) }
        event = ""
      }
    }
    buffer += decoder.decode()
    if (buffer !== "") {
      for (const raw of buffer.replace(/\r$/, "").split("\n")) {
        if (!raw.startsWith("data:")) continue
        yield { event, data: parseData(raw.slice("data:".length).trim()) }
      }
    }
  } finally {
    reader.releaseLock()
  }
}

/** Translate one Trae SSE body into vendor-neutral deltas. */
export async function* translateTraeStream(
  body: ReadableStream<Uint8Array>,
  model: string,
): AsyncIterable<AgentDelta> {
  const slots = new Map<string, number>()
  const state = new Map<number, { id: string; name: string }>()
  let nextSlot = 0
  let usage: TokenUsage | undefined
  let sawTool = false
  for await (const frame of traeFrames(body)) {
    if (frame.event === "error") {
      throw streamFailure(frame.data)
    }
    if (frame.event === "token_usage") {
      usage = usageOf(frame.data) ?? usage
      continue
    }
    if (frame.event === "done") break
    if (frame.event !== "output" || frame.data === null || typeof frame.data !== "object") continue
    const data = frame.data as Record<string, unknown>
    const reasoning = data.reasoning_content
    if (typeof reasoning === "string" && reasoning !== "") {
      yield { kind: "thinking", index: REASONING_INDEX, text: reasoning }
    }
    const response = data.response
    if (typeof response === "string" && response !== "") {
      yield { kind: "text", index: TEXT_INDEX, text: response }
    }
    const toolCalls = data.tool_calls
    if (Array.isArray(toolCalls)) {
      for (const group of toolCalls) {
        const deltas = Array.isArray(group) ? group : [group]
        for (const delta of deltas) {
          if (delta === null || typeof delta !== "object") continue
          const translated = toolDelta(delta, slots, state, () => {
            const slot = nextSlot
            nextSlot += 1
            return slot
          }, model)
          sawTool = true
          yield translated
        }
      }
    }
  }
  if (usage !== undefined) yield { kind: "usage", usage }
  yield { kind: "end", reason: sawTool ? "tool-calls" : "stop" }
}

function toolDelta(
  delta: object,
  slots: Map<string, number>,
  state: Map<number, { id: string; name: string }>,
  allocate: () => number,
  model: string,
): AgentDelta {
  const index = Reflect.get(delta, "index")
  const upstreamId = Reflect.get(delta, "id")
  const key = typeof index === "number"
    ? `#${index}`
    : typeof upstreamId === "string" && upstreamId !== ""
      ? upstreamId
      : `#${slots.size}`
  let slot = slots.get(key)
  if (slot === undefined) {
    slot = allocate()
    slots.set(key, slot)
  }
  const existing = state.get(slot)
  const fn = Reflect.get(delta, "function_call")
  const rawName = fn !== null && typeof fn === "object" ? Reflect.get(fn, "name") : undefined
  const name = typeof rawName === "string" && rawName !== "" ? rawName : existing?.name
  if (name === undefined || name === "") {
    throw new AgentFailureError({ code: "INVALID_RESPONSE", message: `Trae ${model} tool delta has no name` })
  }
  const id = typeof upstreamId === "string" && upstreamId !== "" ? upstreamId : existing?.id ?? `trae-call-${slot}`
  state.set(slot, { id, name })
  const args = fn !== null && typeof fn === "object"
    ? typeof Reflect.get(fn, "arguments") === "string"
      ? Reflect.get(fn, "arguments")
      : typeof Reflect.get(fn, "partial_arguments") === "string"
        ? Reflect.get(fn, "partial_arguments")
        : ""
    : ""
  return { kind: "tool", index: TOOL_BASE + slot, id, name, argumentsDelta: args }
}

function parseData(payload: string): unknown {
  if (payload === "") return undefined
  try {
    return JSON.parse(payload)
  } catch {
    return payload
  }
}

function usageOf(raw: unknown): TokenUsage | undefined {
  if (raw === null || typeof raw !== "object") return undefined
  const prompt = countOf(Reflect.get(raw, "prompt_tokens"))
  const completion = countOf(Reflect.get(raw, "completion_tokens"))
  if (prompt === 0 && completion === 0) return undefined
  const cacheRead = countOf(Reflect.get(raw, "cache_read_input_tokens"))
  const cacheWrite = countOf(Reflect.get(raw, "cache_creation_input_tokens"))
  const reasoning = countOf(Reflect.get(raw, "reasoning_tokens"))
  return {
    inputTokens: Math.max(0, prompt - cacheRead - cacheWrite),
    outputTokens: completion,
    totalTokens: prompt + completion,
    ...(cacheRead > 0 ? { cacheReadTokens: cacheRead } : {}),
    ...(cacheWrite > 0 ? { cacheWriteTokens: cacheWrite } : {}),
    ...(reasoning > 0 ? { reasoningTokens: reasoning } : {}),
  }
}

function countOf(value: unknown): number {
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? Math.trunc(number) : 0
}
