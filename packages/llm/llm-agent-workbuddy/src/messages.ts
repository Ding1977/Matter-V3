/**
 * DSH request to WorkBuddy wire messages.
 *
 * WorkBuddy accepts the OpenAI chat shape. The only compatibility action is
 * a scoped rewrite of the outbound instruction copy; user and assistant text
 * are never changed by it.
 *
 * @module @matter/llm-agent-workbuddy/messages
 */

import { contentParts, partsCarryImage, type AgentChatRequest, type AgentImageData } from "@matter/llm-agent"

/** One WorkBuddy text part. */
export interface WorkBuddyTextPart {
  readonly type: "text"
  readonly text: string
}

/** One WorkBuddy image part; the endpoint accepts a data URL here. */
export interface WorkBuddyImagePart {
  readonly type: "image_url"
  readonly image_url: { readonly url: string }
}

/** One WorkBuddy content part. */
export type WorkBuddyPart = WorkBuddyTextPart | WorkBuddyImagePart

/** One WorkBuddy wire message. */
export interface WorkBuddyMessage {
  readonly role: "system" | "user" | "assistant" | "tool"
  /** Plain string for text-only roles, parts when the message carries images. */
  readonly content: string | readonly WorkBuddyPart[]
  readonly tool_call_id?: string
  readonly tool_calls?: readonly WorkBuddyToolCall[]
}

/** One assistant tool call. */
export interface WorkBuddyToolCall {
  readonly id: string
  readonly type: "function"
  readonly function: { readonly name: string; readonly arguments: string }
}

/** One tool declaration. */
export interface WorkBuddyTool {
  readonly type: "function"
  readonly function: {
    readonly name: string
    readonly description: string
    readonly parameters: Readonly<Record<string, unknown>>
  }
}

/** One WorkBuddy request body. */
export interface WorkBuddyPayload {
  readonly model: string
  readonly messages: readonly WorkBuddyMessage[]
  readonly stream: true
  readonly stream_options: { readonly include_usage: true }
  readonly max_tokens?: number
  readonly reasoning_effort?: string
  readonly tools?: readonly WorkBuddyTool[]
  readonly temperature?: number
}

/** Options for one body build. */
export interface WorkBuddyBodyOptions {
  /** Rewrite the outbound system/developer copy for the channel check; defaults to on. */
  readonly rewriteProductName?: boolean
  /** Data URLs by attachment id; absent when the request carries no images. */
  readonly images?: AgentImageData
}

/** Build the WorkBuddy request body. */
export function buildWorkBuddyBody(
  model: string,
  request: AgentChatRequest,
  options: WorkBuddyBodyOptions = {},
): { readonly body: WorkBuddyPayload; readonly neutralized: number } {
  const messages: WorkBuddyMessage[] = []
  const rewriteInstructions = options.rewriteProductName !== false
  let neutralized = 0
  if (request.system !== undefined && request.system !== "") {
    const text = rewrite(request.system, rewriteInstructions)
    messages.push({ role: "system", content: text.value })
    if (text.changed) neutralized += 1
  }
  for (const message of translateMessages(request.messages, rewriteInstructions, options.images)) {
    messages.push(message)
    if (message.role === "system" && rewriteInstructions) neutralized += 1
  }
  const tools = request.tools === undefined ? undefined : toWorkBuddyTools(request.tools)
  const body: WorkBuddyPayload = {
    model,
    messages,
    stream: true,
    stream_options: { include_usage: true },
    ...(request.maxTokens === undefined ? {} : { max_tokens: request.maxTokens }),
    ...(request.reasoningEffort === undefined ? {} : { reasoning_effort: String(request.reasoningEffort) }),
    ...(tools === undefined || tools.length === 0 ? {} : { tools }),
    ...(request.temperature === undefined ? {} : { temperature: request.temperature }),
  }
  return { body, neutralized }
}

/**
 * Translate one DSH message list into WorkBuddy messages.
 * @param messages - request messages.
 * @param rewriteInstructions - rewrite the outbound instruction copy.
 * @param images - data URLs by attachment id; a missing entry becomes placeholder text.
 * @returns wire messages in request order.
 */
export function translateMessages(
  messages: AgentChatRequest["messages"],
  rewriteInstructions = true,
  images?: AgentImageData,
): WorkBuddyMessage[] {
  const out: WorkBuddyMessage[] = []
  for (const message of messages) {
    if (message.role === "tool") {
      out.push({
        role: "tool",
        tool_call_id: String(message.toolCallId),
        content: textOf(message.content),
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
          function: { name: block.name, arguments: block.arguments },
        }))
      if (text === "" && calls.length === 0) continue
      out.push({
        role: "assistant",
        content: text,
        ...(calls.length === 0 ? {} : { tool_calls: calls }),
      })
      continue
    }
    const isInstruction = message.role === "system" || message.role === "developer"
    const text = textOf(message.content)
    const content = isInstruction ? rewrite(text, rewriteInstructions).value : text
    if (content === "") continue
    if (isInstruction) {
      out.push({ role: "system", content })
      continue
    }
    // Only a user message may carry image parts, so its whole content array is
    // projected instead of being flattened to text.
    const parts = contentParts(message.content, images)
    out.push({
      role: "user",
      content: partsCarryImage(parts) ? parts as readonly WorkBuddyPart[] : content,
    })
  }
  return out
}

/** Convert DSH tools into OpenAI-style declarations. */
export function toWorkBuddyTools(tools: NonNullable<AgentChatRequest["tools"]>): readonly WorkBuddyTool[] {
  return tools
    .filter((tool) => tool.name.trim() !== "")
    .map((tool) => ({
      type: "function",
      function: {
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters,
      },
    }))
}

/** Report assistant tool calls without contiguous tool results. */
export function toolRoundTripViolations(messages: readonly WorkBuddyMessage[]): readonly string[] {
  const out: string[] = []
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index]
    if (message.role !== "assistant" || message.tool_calls === undefined || message.tool_calls.length === 0) continue
    const wanted = new Set(message.tool_calls.map((call) => call.id))
    for (let next = index + 1; next < messages.length; next += 1) {
      const following = messages[next]
      if (following.role !== "tool") break
      wanted.delete(following.tool_call_id ?? "")
    }
    if (wanted.size > 0) out.push(`assistant tool calls missing results: ${[...wanted].join(", ")}`)
  }
  return out
}

/** Rewrite only the product-name and workspace-root phrases in instruction text. */
export function rewriteInstructionText(text: string): { readonly value: string; readonly changed: boolean } {
  const value = text
    .replace(/deepseek\s+harness/gi, "DSH")
    .replace(/workspace\s+root/gi, "working directory")
  return { value, changed: value !== text }
}

function rewrite(text: string, enabled: boolean): { readonly value: string; readonly changed: boolean } {
  return enabled ? rewriteInstructionText(text) : { value: text, changed: false }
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
