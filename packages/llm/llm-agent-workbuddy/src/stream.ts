/**
 * WorkBuddy OpenAI-compatible SSE translation.
 *
 * The stream is `data:`-only, but business failures and per-frame usage can
 * arrive on any frame. `finish_reason` is carried by the choice; `[DONE]`
 * terminates.
 *
 * @module @matter/llm-agent-workbuddy/stream
 */

import { AgentFailureError, type AgentDelta, type TokenUsage } from "@matter/llm-agent"
import { streamFailure } from "./errors.ts"

/** Fixed block index for visible text. */
const TEXT_INDEX = 0
/** Fixed block index for reasoning text. */
const REASONING_INDEX = 1
/** First block index assigned to tool calls. */
const TOOL_BASE = 2

/** Read data-only SSE payloads. */
export async function* workbuddyLines(body: ReadableStream<Uint8Array>): AsyncIterable<string> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ""
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      const lines = buffer.split("\n")
      buffer = lines.pop() ?? ""
      for (const raw of lines) {
        const line = raw.replace(/\r$/, "")
        if (line.startsWith("data:")) yield line.slice("data:".length).trim()
      }
    }
    buffer += decoder.decode()
    if (buffer !== "") {
      for (const raw of buffer.replace(/\r$/, "").split("\n")) {
        if (raw.startsWith("data:")) yield raw.slice("data:".length).trim()
      }
    }
  } finally {
    reader.releaseLock()
  }
}

/** Translate one WorkBuddy body into vendor-neutral deltas. */
export async function* translateWorkBuddyStream(
  body: ReadableStream<Uint8Array>,
  model: string,
): AsyncIterable<AgentDelta> {
  const slots = new Map<string, number>()
  const state = new Map<number, { id: string; name: string }>()
  let nextSlot = 0
  let usage: TokenUsage | undefined
  let sawTool = false
  let finish: "stop" | "tool-calls" | "max-tokens" = "stop"
  for await (const payload of workbuddyLines(body)) {
    if (payload === "") continue
    if (payload === "[DONE]") break
    let frame: unknown
    try {
      frame = JSON.parse(payload)
    } catch {
      continue
    }
    if (frame === null || typeof frame !== "object") continue
    const data = frame as Record<string, unknown>
    const failure = failureOf(data)
    if (failure !== undefined) throw streamFailure(failure, data)
    const frameUsage = usageOf(data.usage)
    if (frameUsage !== undefined) usage = frameUsage
    const choices = data.choices
    const choice = Array.isArray(choices) ? choices[0] : undefined
    if (choice === null || typeof choice !== "object") continue
    const finishReason = Reflect.get(choice, "finish_reason")
    if (finishReason === "tool_calls" || finishReason === "tool-calls") finish = "tool-calls"
    else if (finishReason === "length" || finishReason === "max_tokens") finish = "max-tokens"
    const delta = Reflect.get(choice, "delta")
    if (delta === null || typeof delta !== "object") continue
    const reasoning = Reflect.get(delta, "reasoning_content")
    if (typeof reasoning === "string" && reasoning !== "") {
      yield { kind: "thinking", index: REASONING_INDEX, text: reasoning }
    }
    const content = Reflect.get(delta, "content")
    if (typeof content === "string" && content !== "") {
      yield { kind: "text", index: TEXT_INDEX, text: content }
    }
    const calls = Reflect.get(delta, "tool_calls")
    if (Array.isArray(calls)) {
      for (const call of calls) {
        if (call === null || typeof call !== "object") continue
        const translated = toolDelta(call, slots, state, () => {
          const slot = nextSlot
          nextSlot += 1
          return slot
        }, model)
        sawTool = true
        yield translated
      }
    }
  }
  if (usage !== undefined) yield { kind: "usage", usage }
  yield { kind: "end", reason: sawTool ? "tool-calls" : finish }
}

function toolDelta(
  call: object,
  slots: Map<string, number>,
  state: Map<number, { id: string; name: string }>,
  allocate: () => number,
  model: string,
): AgentDelta {
  const index = Reflect.get(call, "index")
  const upstreamId = Reflect.get(call, "id")
  const key = typeof index === "number" ? `#${index}` : typeof upstreamId === "string" && upstreamId !== "" ? upstreamId : `#${slots.size}`
  let slot = slots.get(key)
  if (slot === undefined) {
    slot = allocate()
    slots.set(key, slot)
  }
  const existing = state.get(slot)
  const fn = Reflect.get(call, "function")
  const rawName = fn !== null && typeof fn === "object" ? Reflect.get(fn, "name") : undefined
  const name = typeof rawName === "string" && rawName !== "" ? rawName : existing?.name
  if (name === undefined || name === "") {
    throw new AgentFailureError({ code: "INVALID_RESPONSE", message: `WorkBuddy ${model} tool delta has no name` })
  }
  const id = typeof upstreamId === "string" && upstreamId !== "" ? upstreamId : existing?.id ?? `wb-call-${slot}`
  state.set(slot, { id, name })
  const args = fn !== null && typeof fn === "object" && typeof Reflect.get(fn, "arguments") === "string"
    ? Reflect.get(fn, "arguments")
    : ""
  return { kind: "tool", index: TOOL_BASE + slot, id, name, argumentsDelta: args }
}

function failureOf(data: Record<string, unknown>): string | undefined {
  const error = data.error
  if (error !== null && typeof error === "object") {
    const message = Reflect.get(error, "message")
    const code = Reflect.get(error, "code")
    return typeof message === "string" && message !== "" ? message : `upstream error ${String(code)}`
  }
  if (typeof data.code === "number" && data.code !== 0 && data.code !== 200) {
    return `${String(data.code)} ${typeof data.msg === "string" ? data.msg : "upstream error"}`
  }
  return undefined
}

function usageOf(raw: unknown): TokenUsage | undefined {
  if (raw === null || typeof raw !== "object") return undefined
  const prompt = countOf(Reflect.get(raw, "prompt_tokens"))
  const completion = countOf(Reflect.get(raw, "completion_tokens"))
  if (prompt === 0 && completion === 0) return undefined
  const details = Reflect.get(raw, "prompt_tokens_details")
  const cached = details !== null && typeof details === "object" ? countOf(Reflect.get(details, "cached_tokens")) : 0
  const cacheWrite = countOf(Reflect.get(raw, "cache_creation_input_tokens"))
  const reasoning = countOf(Reflect.get(raw, "reasoning_tokens"))
  return {
    inputTokens: Math.max(0, prompt - cached - cacheWrite),
    outputTokens: completion,
    totalTokens: prompt + completion,
    ...(cached > 0 ? { cacheReadTokens: cached } : {}),
    ...(cacheWrite > 0 ? { cacheWriteTokens: cacheWrite } : {}),
    ...(reasoning > 0 ? { reasoningTokens: reasoning } : {}),
  }
}

function countOf(value: unknown): number {
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? Math.trunc(number) : 0
}
