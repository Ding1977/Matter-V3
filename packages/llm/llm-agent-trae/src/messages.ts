/**
 * DSH request to Trae wire-message translation.
 *
 * Trae uses content-part arrays for every role, `tool_call_id` on tool
 * results, and `function_call` (not `function`) inside assistant tool calls.
 * Tool parameters are JSON strings. These differences are wire facts, not
 * choices.
 *
 * @module @matter/llm-agent-trae/messages
 */

import { randomUUID } from "node:crypto"
import type { AgentChatRequest } from "@matter/llm-agent"
import { contentParts, type AgentImageData } from "@matter/llm-agent"
import { traeWireEffort } from "./catalog.ts"

/** One Trae text part. */
export interface TraeTextPart {
  readonly type: "text"
  readonly text: string
}

/** One Trae image part; the host accepts a data URL here. */
export interface TraeImagePart {
  readonly type: "image_url"
  readonly image_url: { readonly url: string }
}

/** One Trae content part. */
export type TraePart = TraeTextPart | TraeImagePart

/** One Trae wire message. */
export type TraeMessage =
  | { readonly role: "system"; readonly content: readonly TraeTextPart[] }
  | { readonly role: "user"; readonly content: readonly TraePart[] }
  | {
      readonly role: "assistant"
      readonly content: readonly TraeTextPart[]
      readonly tool_calls?: readonly TraeToolCall[]
    }
  | { readonly role: "tool"; readonly tool_call_id: string; readonly content: readonly TraeTextPart[] }

/** One assistant tool call in Trae's response/replay shape. */
export interface TraeToolCall {
  readonly id: string
  readonly type: "function"
  readonly function_call: { readonly name: string; readonly arguments: string }
}

/** One Trae tool declaration. */
export interface TraeTool {
  readonly type: "function"
  readonly function: {
    readonly name: string
    readonly description: string
    readonly parameters: string
  }
}

/** One Trae chat request body. */
export interface TraePayload {
  readonly function: "chat_v3"
  readonly stream: true
  readonly config_name: string
  readonly config_source: 1
  readonly session_id: string
  readonly conversation_id: string
  readonly access_type: 1
  readonly metadata: Readonly<Record<string, unknown>>
  readonly is_remote_req: false
  readonly messages: readonly TraeMessage[]
  readonly reasoning_effort_level?: string
  readonly tools?: readonly TraeTool[]
}

/** Optional identity carried by one request. */
export interface TraePayloadOptions {
  /** Session id shared by retries; a random one is used when omitted. */
  readonly sessionId?: string
  /** Data URLs by attachment id; absent when the request carries no images. */
  readonly images?: AgentImageData
}

/** Build the Trae request body for one model and request. */
export function buildTraePayload(
  model: string,
  request: AgentChatRequest,
  options: TraePayloadOptions = {},
): TraePayload {
  const messages = translateMessages(request.messages, options.images)
  if (request.system !== undefined && request.system !== "") {
    messages.unshift({ role: "system", content: [{ type: "text", text: request.system }] })
  }
  const sessionId = options.sessionId ?? randomUUID()
  const tools = request.tools === undefined ? undefined : toTraeTools(request.tools)
  return {
    function: "chat_v3",
    stream: true,
    config_name: model,
    config_source: 1,
    session_id: sessionId,
    conversation_id: sessionId,
    access_type: 1,
    metadata: {},
    is_remote_req: false,
    messages,
    ...(request.reasoningEffort === undefined
      ? {}
      : { reasoning_effort_level: traeWireEffort(String(request.reasoningEffort)) }),
    ...(tools === undefined || tools.length === 0 ? {} : { tools }),
  }
}

/**
 * Translate one DSH message list into Trae wire messages.
 * @param messages - request messages.
 * @param images - data URLs by attachment id; a missing entry becomes placeholder text.
 * @returns wire messages in request order.
 */
export function translateMessages(
  messages: AgentChatRequest["messages"],
  images?: AgentImageData,
): TraeMessage[] {
  const out: TraeMessage[] = []
  for (const message of messages) {
    if (message.role === "tool") {
      out.push({
        role: "tool",
        tool_call_id: String(message.toolCallId),
        content: [{ type: "text", text: textOf(message.content) }],
      })
      continue
    }
    if (message.role === "assistant") {
      const text = textOf(message.content)
      const calls = message.content
        .filter((block) => block.type === "tool-call")
        .map((block) => ({
          id: String(block.id),
          type: "function" as const,
          function_call: { name: block.name, arguments: block.arguments },
        }))
      if (text === "" && calls.length === 0) continue
      out.push({
        role: "assistant",
        content: text === "" ? [] : [{ type: "text", text }],
        ...(calls.length === 0 ? {} : { tool_calls: calls }),
      })
      continue
    }
    const text = textOf(message.content)
    if (text === "") continue
    if (message.role === "system" || message.role === "developer") {
      out.push({ role: "system", content: [{ type: "text", text }] })
      continue
    }
    // Trae reads image parts only from a user message, so the whole content
    // array is projected rather than flattened to text.
    out.push({ role: "user", content: contentParts(message.content, images) as readonly TraePart[] })
  }
  return out
}

/** Convert DSH tool schemas into Trae declarations. */
export function toTraeTools(tools: NonNullable<AgentChatRequest["tools"]>): readonly TraeTool[] {
  const out: TraeTool[] = []
  for (const tool of tools) {
    if (tool.name.trim() === "") continue
    out.push({
      type: "function",
      function: {
        name: tool.name,
        description: tool.description,
        parameters: JSON.stringify(tool.parameters),
      },
    })
  }
  return out
}

/** Report assistant tool calls that lack their following tool results. */
export function toolRoundTripViolations(messages: readonly TraeMessage[]): readonly string[] {
  const violations: string[] = []
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index]
    if (message.role !== "assistant" || message.tool_calls === undefined || message.tool_calls.length === 0) continue
    const wanted = new Set(message.tool_calls.map((call) => call.id))
    for (let next = index + 1; next < messages.length; next += 1) {
      const following = messages[next]
      if (following.role !== "tool") break
      wanted.delete(following.tool_call_id)
    }
    if (wanted.size > 0) violations.push(`assistant tool calls missing results: ${[...wanted].join(", ")}`)
  }
  return violations
}

function textOf(content: AgentChatRequest["messages"][number]["content"]): string {
  const parts: string[] = []
  for (const block of content) {
    switch (block.type) {
      case "text":
        parts.push(block.text)
        break
      case "image":
        parts.push("[image omitted]")
        break
      case "file":
        parts.push(`[file: ${block.attachment.name}]`)
        break
      case "reasoning":
      case "tool-call":
      case "tool-addition":
      case "tool-removal":
        break
      default:
        parts.push("[unsupported content]")
    }
  }
  return parts.join("")
}
