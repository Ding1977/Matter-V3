import { describe, expect, it } from "vitest"
import { modelKeyOf, providerKeyOf } from "../src/keys.ts"

describe("catalog keys", () => {
  it("keeps simple provider ids readable", () => {
    expect(providerKeyOf("deepseek")).toBe("deepseek")
  })

  it("encodes a model id that contains a slash", () => {
    expect(modelKeyOf("openrouter", "anthropic/claude-sonnet-5.5")).toBe(
      "openrouter/anthropic%2Fclaude-sonnet-5.5",
    )
  })

  it("encodes unicode without splitting the key", () => {
    expect(modelKeyOf("zai", "模型-一")).toBe("zai/%E6%A8%A1%E5%9E%8B-%E4%B8%80")
  })

  it("rejects empty and path-traversal parts", () => {
    expect(() => providerKeyOf("")).toThrow()
    expect(() => providerKeyOf(".")).toThrow()
    expect(() => modelKeyOf("deepseek", "..")).toThrow()
    expect(() => modelKeyOf("deepseek", "a\0b")).toThrow()
  })

  it("rejects over-long parts", () => {
    expect(() => providerKeyOf("p".repeat(129))).toThrow()
    expect(() => modelKeyOf("deepseek", "m".repeat(257))).toThrow()
  })

  it("is stable for the same input", () => {
    expect(modelKeyOf("zai", "glm-5")).toBe(modelKeyOf("zai", "glm-5"))
  })
})
