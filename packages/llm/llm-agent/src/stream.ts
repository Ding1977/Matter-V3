/**
 * Delta assembly from vendor-neutral deltas into the DSH chunk protocol.
 *
 * The assembler owns block indexes, block starts and ends, tool-call
 * correlation, usage ordering, and the single terminal finish. A vendor
 * package never emits a DSH chunk directly.
 *
 * @module @matter/llm-agent/stream
 */

import { ToolCallId } from "@deepseek-ai/dsh-llm"
import type { ContentBlock, LlmFailure, ReplayEnvelope, StreamChunk } from "@deepseek-ai/dsh-llm"
import type { AgentDelta, AgentFinishReason } from "./contract.ts"
import { AgentFailureError } from "./failure.ts"

type TextState = {
  readonly kind: "text"
  text: string
}

type ReasoningState = {
  readonly kind: "reasoning"
  text: string
}

type ToolState = {
  readonly kind: "tool"
  id: string
  name: string
  arguments: string
}

type BlockState = TextState | ReasoningState | ToolState

/** Stateful assembler for one response stream. */
export class AgentDeltaAssembler {
  private readonly blocks = new Map<number, BlockState>()
  private usageSeen = false
  private ended = false

  /** Number of content blocks observed so far. */
  get blockCount(): number {
    return this.blocks.size
  }

  /** Whether the terminal finish has been emitted. */
  get finished(): boolean {
    return this.ended
  }

  /**
   * Consume one vendor delta.
   * @param delta - vendor-neutral delta.
   * @returns DSH chunks produced by the delta, in order.
   */
  push(delta: AgentDelta): readonly StreamChunk[] {
    if (this.ended) throw invalid("delta after finish")
    switch (delta.kind) {
      case "text":
        return this.pushText(delta.index, "text", delta.text)
      case "thinking":
        return this.pushText(delta.index, "reasoning", delta.text)
      case "tool":
        return this.pushTool(delta.index, delta.id, delta.name, delta.argumentsDelta)
      case "usage":
        if (this.usageSeen) throw invalid("duplicate usage")
        this.usageSeen = true
        return [{ type: "usage", usage: delta.usage }]
      case "end":
        return this.end(delta.reason, delta.replayState)
    }
  }

  /**
   * Close every open block and emit the terminal finish.
   * @param reason - vendor finish reason.
   * @param replayState - optional adapter-private replay state.
   * @returns closing chunks followed by one finish.
   */
  end(reason: AgentFinishReason, replayState?: ReplayEnvelope): readonly StreamChunk[] {
    if (this.ended) throw invalid("duplicate finish")
    this.ended = true
    if (reason === "tool-calls" && !this.hasToolBlock()) throw invalid("tool-calls finish without a tool block")
    const chunks: StreamChunk[] = []
    for (const index of [...this.blocks.keys()].sort((left, right) => left - right)) {
      const state = this.blocks.get(index)
      if (state === undefined) continue
      chunks.push({ type: "block-end", index, block: blockOf(state) })
    }
    chunks.push({
      type: "finish",
      reason: reason === "stop"
        ? { kind: "stop" }
        : reason === "tool-calls"
          ? { kind: "tool-calls" }
          : { kind: "max-tokens" },
      ...(replayState === undefined ? {} : { replayState }),
    })
    return chunks
  }

  private pushText(index: number, kind: "text" | "reasoning", text: string): readonly StreamChunk[] {
    const chunks: StreamChunk[] = []
    const existing = this.blocks.get(index)
    let state: BlockState
    if (existing === undefined) {
      chunks.push({ type: "block-start", index, blockType: kind })
      state = kind === "text" ? { kind: "text", text: "" } : { kind: "reasoning", text: "" }
      this.blocks.set(index, state)
    } else {
      state = existing
    }
    if (state.kind !== kind) throw invalid(`block ${index} changed from ${state.kind} to ${kind}`)
    state.text += text
    chunks.push({ type: kind === "text" ? "text-delta" : "reasoning-delta", index, text })
    return chunks
  }

  private pushTool(index: number, id: string, name: string | undefined, argumentsDelta: string): readonly StreamChunk[] {
    if (id.trim() === "") throw invalid(`tool block ${index} has no call id`)
    const chunks: StreamChunk[] = []
    const existing = this.blocks.get(index)
    let state: BlockState
    if (existing === undefined) {
      if (name === undefined || name.trim() === "") throw invalid(`tool block ${index} has no name`)
      state = { kind: "tool", id, name, arguments: "" }
      this.blocks.set(index, state)
      chunks.push({ type: "block-start", index, blockType: "tool-call" })
    } else {
      state = existing
    }
    if (state.kind !== "tool") throw invalid(`block ${index} changed from ${state.kind} to tool-call`)
    if (state.id !== id) throw invalid(`tool block ${index} changed call id`)
    if (name !== undefined && name !== "" && state.name !== name) throw invalid(`tool block ${index} changed name`)
    state.arguments += argumentsDelta
    chunks.push({
      type: "tool-call-delta",
      index,
      id: ToolCallId(state.id),
      ...(name === undefined ? {} : { name }),
      argumentsDelta,
    })
    return chunks
  }

  private hasToolBlock(): boolean {
    for (const state of this.blocks.values()) {
      if (state.kind === "tool") return true
    }
    return false
  }
}

/** Build one terminal failure finish. */
export function failureChunk(failure: LlmFailure, aborted: boolean): StreamChunk {
  return {
    type: "finish",
    reason: aborted ? { kind: "aborted", failure } : { kind: "error", failure },
  }
}

function blockOf(state: BlockState): ContentBlock {
  if (state.kind === "text") return { type: "text", text: state.text }
  if (state.kind === "reasoning") return { type: "reasoning", text: state.text }
  if (state.name.trim() === "") throw invalid(`tool block ${state.id} has no name`)
  return { type: "tool-call", id: ToolCallId(state.id), name: state.name, arguments: state.arguments }
}

function invalid(message: string): AgentFailureError {
  return new AgentFailureError({ code: "INVALID_RESPONSE", message })
}
