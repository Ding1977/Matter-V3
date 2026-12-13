/**
 * Qoder double-layer SSE decoding and delta translation.
 *
 * One HTTP response may carry several model turns; `finish_reason` is not the
 * end of the stream. The translator keeps reading until `[DONE]`, the body
 * closes, or the gateway reports an in-band failure.
 *
 * @module @matter/llm-agent-qoder/stream
 */

import { AgentFailureError, type AgentDelta } from "@matter/llm-agent"
import { streamFailure } from "./errors.ts"

/** Fixed block index for visible text. */
const TEXT_INDEX = 0
/** Fixed block index for reasoning text. */
const THINKING_INDEX = 1
/** First block index assigned to tool calls. */
const TOOL_BASE = 2

/** Async line reader for an SSE byte stream. */
export async function* sseLines(stream: ReadableStream<Uint8Array>): AsyncIterable<string> {
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  let buffer = ""
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      const lines = buffer.split("\n")
      buffer = lines.pop() ?? ""
      for (const line of lines) yield line.replace(/\r$/, "")
    }
    buffer += decoder.decode()
    if (buffer !== "") yield buffer.replace(/\r$/, "")
  } finally {
    reader.releaseLock()
  }
}

/**
 * Decode one outer envelope into its inner JSON object.
 * @param text - raw `data:` payload.
 * @returns the inner object, or undefined for keep-alives and sentinels.
 */
export function decodeEnvelope(text: string): Record<string, unknown> | undefined {
  const trimmed = text.trim()
  if (trimmed === "" || trimmed === "[DONE]") return undefined
  let outer: unknown
  try {
    outer = JSON.parse(trimmed)
  } catch {
    return undefined
  }
  if (outer === null || typeof outer !== "object") return undefined
  const body = Reflect.get(outer, "body")
  if (typeof body !== "string") return undefined
  if (body === "[DONE]" || /^\[(NOT_EXCEED_QUOTA|EXCEED_QUOTA|NOTIFICATIONS)/.test(body)) return undefined
  try {
    const inner = JSON.parse(body)
    return inner !== null && typeof inner === "object" ? inner as Record<string, unknown> : undefined
  } catch {
    return undefined
  }
}

/**
 * Translate one Qoder SSE body into vendor-neutral deltas.
 * @param body - response body.
 * @param model - model id used only for diagnostics.
 * @returns deltas ending in one `end`.
 */
export async function* translateQoderStream(
  body: ReadableStream<Uint8Array>,
  model: string,
): AsyncIterable<AgentDelta> {
  const slots = new Map<string, number>()
  const toolState = new Map<number, { id: string; name: string }>()
  let nextSlot = 0
  let pendingUsage: { inputTokens: number; outputTokens: number; totalTokens?: number; cacheReadTokens?: number; reasoningTokens?: number } | undefined
  let lastFinish: string | undefined
  let sawTool = false
  for await (const raw of sseLines(body)) {
    if (!raw.startsWith("data:")) continue
    const payload = raw.slice(5).trim()
    if (payload === "[DONE]") break
    const envelope = decodeEnvelope(payload)
    if (envelope === undefined) continue
    const failure = failureOf(envelope)
    if (failure !== undefined) throw streamFailure(failure)
    const usage = usageOf(envelope.usage)
    if (usage !== undefined) pendingUsage = usage
    const choices = envelope.choices
    const choice = Array.isArray(choices) ? choices[0] : undefined
    if (choice !== null && typeof choice === "object") {
      const finish = Reflect.get(choice, "finish_reason")
      if (typeof finish === "string") lastFinish = finish
      const delta = Reflect.get(choice, "delta")
      if (delta !== null && typeof delta === "object") {
        const reasoning = Reflect.get(delta, "reasoning_content")
        if (typeof reasoning === "string" && reasoning !== "") {
          yield { kind: "thinking", index: THINKING_INDEX, text: reasoning }
        }
        const content = Reflect.get(delta, "content")
        if (typeof content === "string" && content !== "") {
          yield { kind: "text", index: TEXT_INDEX, text: content }
        }
        const calls = Reflect.get(delta, "tool_calls")
        if (Array.isArray(calls)) {
          for (const call of calls) {
            const translated = toolDeltaOf(call, slots, toolState, () => {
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
  }
  if (pendingUsage !== undefined) yield { kind: "usage", usage: pendingUsage }
  yield {
    kind: "end",
    reason: sawTool ? "tool-calls" : lastFinish === "length" || lastFinish === "max_tokens" ? "max-tokens" : "stop",
  }
}

function toolDeltaOf(
  call: unknown,
  slots: Map<string, number>,
  state: Map<number, { id: string; name: string }>,
  allocate: () => number,
  model: string,
): AgentDelta {
  if (call === null || typeof call !== "object") {
    throw new AgentFailureError({ code: "INVALID_RESPONSE", message: `Qoder ${model} emitted a malformed tool delta` })
  }
  const upstreamIndex = Reflect.get(call, "index")
  const upstreamId = Reflect.get(call, "id")
  const key = typeof upstreamIndex === "number"
    ? `#${upstreamIndex}`
    : typeof upstreamId === "string" && upstreamId !== ""
      ? upstreamId
      : `#${slots.size}`
  let slot = slots.get(key)
  if (slot === undefined) {
    slot = allocate()
    slots.set(key, slot)
  }
  const existing = state.get(slot)
  const id = typeof upstreamId === "string" && upstreamId !== ""
    ? upstreamId
    : existing?.id ?? `qoder-call-${slot}`
  const name = functionNameOf(call) ?? existing?.name
  if (name === undefined || name === "") {
    throw new AgentFailureError({ code: "INVALID_RESPONSE", message: `Qoder ${model} tool delta has no name` })
  }
  state.set(slot, { id, name })
  const argumentsDelta = functionArgumentsOf(call)
  return {
    kind: "tool",
    index: TOOL_BASE + slot,
    id,
    name,
    argumentsDelta,
  }
}

function functionNameOf(call: unknown): string | undefined {
  if (call === null || typeof call !== "object") return undefined
  const fn = Reflect.get(call, "function")
  if (fn === null || typeof fn !== "object") return undefined
  const name = Reflect.get(fn, "name")
  return typeof name === "string" ? name : undefined
}

function functionArgumentsOf(call: unknown): string {
  if (call === null || typeof call !== "object") return ""
  const fn = Reflect.get(call, "function")
  if (fn === null || typeof fn !== "object") return ""
  const args = Reflect.get(fn, "arguments")
  return typeof args === "string" ? args : ""
}

function failureOf(envelope: Record<string, unknown>): string | undefined {
  const error = envelope.error
  const code = error !== null && typeof error === "object" ? Reflect.get(error, "code") : Reflect.get(envelope, "code")
  const message = error !== null && typeof error === "object"
    ? Reflect.get(error, "message")
    : Reflect.get(envelope, "message")
  if (typeof message === "string" && message !== "") return message
  if (typeof code === "string" && code !== "") return `upstream error ${code}`
  return undefined
}

function usageOf(raw: unknown): { inputTokens: number; outputTokens: number; totalTokens?: number; cacheReadTokens?: number; reasoningTokens?: number } | undefined {
  if (raw === null || typeof raw !== "object") return undefined
  const prompt = countOf(Reflect.get(raw, "prompt_tokens"))
  const completion = countOf(Reflect.get(raw, "completion_tokens"))
  if (prompt === 0 && completion === 0) return undefined
  const details = Reflect.get(raw, "prompt_tokens_details")
  const cached = details !== null && typeof details === "object"
    ? countOf(Reflect.get(details, "cached_tokens"))
    : 0
  const completionDetails = Reflect.get(raw, "completion_tokens_details")
  const reasoning = completionDetails !== null && typeof completionDetails === "object"
    ? countOf(Reflect.get(completionDetails, "reasoning_tokens"))
    : 0
  return {
    inputTokens: Math.max(0, prompt - cached),
    outputTokens: completion,
    totalTokens: prompt + completion,
    ...(cached > 0 ? { cacheReadTokens: cached } : {}),
    ...(reasoning > 0 ? { reasoningTokens: reasoning } : {}),
  }
}

function countOf(value: unknown): number {
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? Math.trunc(number) : 0
}
