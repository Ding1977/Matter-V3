import { describe, expect, it } from "vitest"
import { AgentDeltaAssembler, failureChunk } from "../src/stream.ts"
import { assertChunkContract } from "../src/testing.ts"

describe("AgentDeltaAssembler", () => {
  it("closes blocks in index order before the finish", () => {
    const assembler = new AgentDeltaAssembler()
    const chunks = [
      ...assembler.push({ kind: "text", index: 0, text: "a" }),
      ...assembler.push({ kind: "thinking", index: 1, text: "b" }),
      ...assembler.push({ kind: "usage", usage: { inputTokens: 1, outputTokens: 2 } }),
      ...assembler.push({ kind: "end", reason: "stop" }),
    ]

    expect(chunks.map((chunk) => chunk.type)).toEqual([
      "block-start",
      "text-delta",
      "block-start",
      "reasoning-delta",
      "usage",
      "block-end",
      "block-end",
      "finish",
    ])
    assertChunkContract(chunks)
  })

  it("keeps parallel tool calls on distinct indexes", () => {
    const assembler = new AgentDeltaAssembler()
    const chunks = [
      ...assembler.push({ kind: "tool", index: 0, id: "a", name: "one", argumentsDelta: "{}" }),
      ...assembler.push({ kind: "tool", index: 1, id: "b", name: "two", argumentsDelta: "{}" }),
      ...assembler.push({ kind: "end", reason: "tool-calls" }),
    ]

    const ends = chunks.filter((chunk) => chunk.type === "block-end")
    expect(ends.map((chunk) => (chunk.type === "block-end" ? chunk.block : undefined))).toEqual([
      { type: "tool-call", id: "a", name: "one", arguments: "{}" },
      { type: "tool-call", id: "b", name: "two", arguments: "{}" },
    ])
  })

  it("rejects duplicate usage", () => {
    const assembler = new AgentDeltaAssembler()
    assembler.push({ kind: "usage", usage: { inputTokens: 1, outputTokens: 1 } })

    expect(() => assembler.push({ kind: "usage", usage: { inputTokens: 1, outputTokens: 1 } })).toThrow(
      "duplicate usage",
    )
  })

  it("rejects a delta after finish", () => {
    const assembler = new AgentDeltaAssembler()
    assembler.push({ kind: "text", index: 0, text: "a" })
    assembler.push({ kind: "end", reason: "stop" })

    expect(() => assembler.push({ kind: "text", index: 0, text: "b" })).toThrow("delta after finish")
  })

  it("rejects a tool-calls finish without a tool block", () => {
    const assembler = new AgentDeltaAssembler()
    assembler.push({ kind: "text", index: 0, text: "a" })

    expect(() => assembler.push({ kind: "end", reason: "tool-calls" })).toThrow(
      "tool-calls finish without a tool block",
    )
  })

  it("builds an aborted or error finish", () => {
    expect(failureChunk({ code: "ABORTED", message: "stop" }, true)).toEqual({
      type: "finish",
      reason: { kind: "aborted", failure: { code: "ABORTED", message: "stop" } },
    })
    expect(failureChunk({ code: "UNKNOWN", message: "bad" }, false)).toEqual({
      type: "finish",
      reason: { kind: "error", failure: { code: "UNKNOWN", message: "bad" } },
    })
  })
})
