/**
 * DSH request to Qoder wire-message translation.
 *
 * The translation is one-way and never mutates the caller's frozen messages.
 * Qoder receives the official chat shape: top-level system text, OpenAI-style
 * user/assistant/tool messages, tool schemas, and the model selector inside
 * `model_config`.
 *
 * @module @matter/llm-agent-qoder/messages
 */

import { randomUUID } from "node:crypto"
import { contentParts, partsCarryImage, type AgentChatRequest, type AgentImageData } from "@matter/llm-agent"

/** One Qoder text content part. */
export interface QoderTextPart {
  readonly type: "text"
  readonly text: string
}

/** One Qoder image content part. */
export interface QoderImagePart {
  readonly type: "image_url"
  readonly image_url: { readonly url: string }
}

/** Qoder user content. */
export type QoderContent = string | readonly (QoderTextPart | QoderImagePart)[]

/** One Qoder function tool call. */
export interface QoderToolCall {
  readonly id: string
  readonly type: "function"
  readonly function: { readonly name: string; readonly arguments: string }
}

/** One Qoder wire message. */
export type QoderMessage =
  | { readonly role: "system"; readonly content: string }
  | { readonly role: "user"; readonly content: QoderContent }
  | { readonly role: "assistant"; readonly content?: string; readonly tool_calls?: readonly QoderToolCall[] }
  | { readonly role: "tool"; readonly tool_call_id: string; readonly content: string }

/** One Qoder request body. */
export interface QoderPayload {
  readonly system: string
  readonly messages: readonly QoderMessage[]
  readonly parameters: Readonly<Record<string, string>>
  readonly stream: true
  readonly business: QoderBusiness
  readonly model_config: { readonly key: string; readonly source: "system" }
  readonly tools?: readonly QoderTool[]
  readonly max_tokens?: number
  readonly temperature?: number
}

/** Qoder's session card sent with every request. */
export interface QoderBusiness {
  readonly id: string
  readonly begin_at: number
  readonly name: string
  readonly product: "cli"
  readonly type: "agent"
  readonly stage: "start"
}

/** One Qoder function tool declaration. */
export interface QoderTool {
  readonly type: "function"
  readonly function: {
    readonly name: string
    readonly description: string
    readonly parameters: Readonly<Record<string, unknown>>
  }
}

/** Options for one payload build. */
export interface QoderPayloadOptions {
  /** Epoch-millisecond clock used by the session card. */
  readonly now?: () => number
  /** Data URLs by attachment id; absent when the request carries no images. */
  readonly images?: AgentImageData
}

/** Build the Qoder request body for one model and request. */
export function buildQoderPayload(
  model: string,
  request: AgentChatRequest,
  options: QoderPayloadOptions = {},
): QoderPayload {
  const translated = translateMessages(request.messages, options.images)
  const system = [request.system, translated.system].filter((part): part is string => part !== undefined && part !== "")
  const tools = request.tools === undefined ? undefined : toQoderTools(request.tools)
  const business = {
    id: randomUUID(),
    begin_at: (options.now ?? Date.now)(),
    name: translated.lastUserText.slice(0, 30) || "chat",
    product: "cli",
    type: "agent",
    stage: "start",
  } as const satisfies QoderBusiness
  return {
    system: system.join("\n\n"),
    messages: translated.messages,
    parameters: request.reasoningEffort === undefined
      ? {}
      : { reasoning_effort: String(request.reasoningEffort) },
    stream: true,
    business,
    model_config: { key: model, source: "system" },
    ...(tools === undefined || tools.length === 0 ? {} : { tools }),
    ...(request.maxTokens === undefined ? {} : { max_tokens: request.maxTokens }),
    ...(request.temperature === undefined ? {} : { temperature: request.temperature }),
  }
}

interface TranslatedMessages {
  readonly system?: string
  readonly messages: readonly QoderMessage[]
  readonly lastUserText: string
}

/**
 * Translate one DSH message list into Qoder messages and system text.
 * @param messages - request messages.
 * @param images - data URLs by attachment id; a missing entry becomes placeholder text.
 * @returns system text, wire messages, and the last user text.
 */
export function translateMessages(
  messages: AgentChatRequest["messages"],
  images?: AgentImageData,
): TranslatedMessages {
  const systemParts: string[] = []
  const out: QoderMessage[] = []
  let lastUserText = ""
  for (const message of messages) {
    switch (message.role) {
      case "system":
      case "developer": {
        const text = textOf(message.content)
        if (text !== "") systemParts.push(text)
        break
      }
      case "user": {
        const text = textOf(message.content)
        if (text === "") break
        lastUserText = text
        // The parts array exists only to carry image bytes; a message whose
        // image could not be read keeps the plain string shape.
        const parts = contentParts(message.content, images)
        out.push({ role: "user", content: partsCarryImage(parts) ? parts : text })
        break
      }
      case "assistant": {
        const text = textOf(message.content)
        const toolCalls = toolCallsOf(message.content)
        if (text === "" && toolCalls.length === 0) break
        out.push({
          role: "assistant",
          ...(text === "" ? {} : { content: text }),
          ...(toolCalls.length === 0 ? {} : { tool_calls: toolCalls }),
        })
        break
      }
      case "tool": {
        out.push({
          role: "tool",
          tool_call_id: String(message.toolCallId),
          content: textOf(message.content),
        })
        break
      }
    }
  }
  return {
    ...(systemParts.length === 0 ? {} : { system: systemParts.join("\n\n") }),
    messages: out,
    lastUserText,
  }
}

/** Convert DSH tool schemas into Qoder function declarations. */
export function toQoderTools(tools: NonNullable<AgentChatRequest["tools"]>): readonly QoderTool[] {
  return tools.map((tool) => ({
    type: "function",
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    },
  }))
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

function toolCallsOf(content: AgentChatRequest["messages"][number]["content"]): readonly QoderToolCall[] {
  const calls: QoderToolCall[] = []
  for (const block of content) {
    if (block.type !== "tool-call") continue
    calls.push({
      id: String(block.id),
      type: "function",
      function: { name: block.name, arguments: block.arguments },
    })
  }
  return calls
}
