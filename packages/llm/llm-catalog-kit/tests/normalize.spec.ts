import { describe, expect, it } from "vitest"
import { displayNameOf, factsHashOf, modelBadgeOf, stableStringify, withFactsHash } from "../src/normalize.ts"
import type { CatalogModel } from "../src/types.ts"

const base: Omit<CatalogModel, "factsHash"> = {
  provider: "deepseek",
  id: "deepseek-v4-pro",
  name: "DeepSeek V4 Pro",
  displayName: "DeepSeek V4 Pro",
  type: "chat",
  api: "openai-completions",
  contextWindow: 1_000_000,
  maxTokens: 384_000,
  inputModalities: ["text"],
  source: "pi-ai",
}

describe("catalog normalization", () => {
  it("strips a vendor prefix from the display name", () => {
    expect(displayNameOf("Anthropic: Claude Sonnet 4.5", "claude-sonnet-4.5")).toBe("Claude Sonnet 4.5")
  })

  it("strips a lowercase vendor path prefix", () => {
    expect(displayNameOf("openai/gpt-5", "gpt-5")).toBe("gpt-5")
  })

  it("falls back to the id for an empty name", () => {
    expect(displayNameOf("   ", "fallback")).toBe("fallback")
  })

  it("keeps a name that only contains a slash inside the model id", () => {
    expect(displayNameOf("Claude/Sonnet", "x")).toBe("Claude/Sonnet")
  })

  it("derives a tier badge from the upstream name", () => {
    expect(modelBadgeOf({ name: "Muse Ember 1.1 Free" })).toEqual({ text: "Free", tone: "success" })
    expect(modelBadgeOf({ name: "Muse Spark 1.2 Contributor" })).toEqual({ text: "Contributor", tone: "info" })
    expect(modelBadgeOf({ name: "Hy4 Preview" })).toEqual({ text: "Preview", tone: "neutral" })
    expect(modelBadgeOf({ name: "DeepSeek V4 Pro" })).toBeUndefined()
  })

  it("prefers an explicit badge and capitalizes its text", () => {
    expect(modelBadgeOf({ name: "Muse Ember 1.1", badge: { text: "free", tone: "success" } }))
      .toEqual({ text: "Free", tone: "success" })
  })

  it("hashes the same facts identically", () => {
    expect(factsHashOf(base)).toBe(factsHashOf({ ...base }))
  })

  it("changes the hash when a fact changes", () => {
    expect(factsHashOf({ ...base, contextWindow: 200_000 })).not.toBe(factsHashOf(base))
  })

  it("attaches the hash without changing the facts", () => {
    const model = withFactsHash(base)
    expect(model.factsHash).toBe(factsHashOf(base))
    expect(model.id).toBe(base.id)
  })

  it("serializes object keys deterministically", () => {
    expect(stableStringify({ b: 1, a: { d: 2, c: 3 } })).toBe('{"a":{"c":3,"d":2},"b":1}')
  })
})
