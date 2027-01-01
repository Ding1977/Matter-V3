import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { effectiveContextOf, isChatModel, readWorkBuddyCatalog, workbuddyModels } from "../src/catalog.ts"

const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function entry(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "deepseek-v4.1-flash",
    name: "DeepSeek V4.1 Flash",
    credits: "x0.21",
    supportsToolCall: true,
    contextWindow: { defaultLength: 300_000, supportedLengths: [600_000, 300_000] },
    maxInputTokens: 1_000_000,
    maxOutputTokens: 32_000,
    reasoning: { supportedEfforts: ["low", "high", "max"], defaultEffort: "high" },
    ...overrides,
  }
}

function cache(files: readonly { name: string; models: readonly unknown[]; mtime: number; agents?: readonly unknown[] }[]): string {
  const dir = mkdtempSync(join(tmpdir(), "workbuddy-catalog-"))
  dirs.push(dir)
  for (const file of files) {
    const path = join(dir, file.name)
    writeFileSync(path, JSON.stringify({ models: file.models, ...(file.agents === undefined ? {} : { agents: file.agents }) }))
    utimesSync(path, file.mtime, file.mtime)
  }
  return dir
}

describe("WorkBuddy catalog", () => {
  it("filters chat models and reads the newest usable cache", () => {
    const dir = cache([
      { name: "acc-product-config-v3-a.json", models: [entry()], mtime: 100 },
      { name: "acc-product-config-v3-b.json", models: [entry({ id: "new-model", name: "New" })], mtime: 200 },
    ])

    const models = readWorkBuddyCatalog({ cacheDir: dir })
    expect(models).toHaveLength(1)
    expect(models[0].id).toBe("new-model")
  })

  it("keeps only the models the App's cli agent offers", () => {
    const dir = cache([{
      name: "acc-product-config-v3-cli.json",
      mtime: 100,
      models: [entry({ id: "offered", name: "Offered" }), entry({ id: "retired", name: "Retired" })],
      agents: [{ name: "cli", models: ["offered"] }, { name: "other", models: ["retired"] }],
    }])
    expect(readWorkBuddyCatalog({ cacheDir: dir }).map((model) => model.id)).toEqual(["offered"])
  })

  it("falls through a bad newest file", () => {
    const dir = cache([
      { name: "acc-product-config-v3-new.json", models: [], mtime: 300 },
      { name: "acc-product-config-v3-old.json", models: [entry()], mtime: 100 },
    ])
    expect(readWorkBuddyCatalog({ cacheDir: dir })[0].id).toBe("deepseek-v4.1-flash")
  })

  it("rejects completion models and rows without credits or tools", () => {
    expect(isChatModel(entry())).toBe(true)
    expect(isChatModel(entry({ id: "completion-x" }))).toBe(false)
    expect(isChatModel(entry({ credits: null }))).toBe(false)
    expect(isChatModel(entry({ supportsToolCall: false }))).toBe(false)
  })

  it("maps maximum supported context, output cap, and reasoning", () => {
    const models = workbuddyModels([entry()])
    expect(models[0]).toMatchObject({
      id: "deepseek-v4.1-flash",
      contextWindow: 600_000,
      maxTokens: 32_000,
      inputModalities: ["text", "image"],
      reasoning: {
        efforts: [
          { id: "low", name: "low", wire: "low" },
          { id: "high", name: "high", wire: "high" },
          { id: "max", name: "max", wire: "max" },
        ],
        defaultEffort: "high",
      },
    })
    expect(effectiveContextOf(entry({ contextWindow: { supportedLengths: [600_000, 300_000] } }))).toBe(600_000)
    expect(effectiveContextOf(entry({ contextWindow: { defaultLength: 300_000, supportedLengths: [300_000, 600_000, 1_000_000] }, maxInputTokens: 1_000_000 }))).toBe(1_000_000)
    expect(effectiveContextOf(entry({ contextWindow: { defaultLength: 300_000, supportedLengths: [300_000, 600_000, 960_000] }, maxInputTokens: 960_000 }))).toBe(960_000)
    expect(effectiveContextOf(entry({ contextWindow: undefined, maxInputTokens: 300_000 }))).toBe(300_000)
  })

  it("reads the credit multiplier from the credits string", () => {
    const models = workbuddyModels([
      entry({ credits: "x0.29" }),
      entry({ id: "free-model", name: "Free", credits: "x0.00" }),
      entry({ id: "plain-model", name: "Plain", credits: 1.5 }),
      entry({ id: "no-credits", name: "None", credits: "" }),
    ])
    expect(models.map((model) => model.creditMultiplier)).toEqual([0.29, 0, 1.5, undefined])
  })

  it("advertises image input only for models this channel has measured", () => {
    const models = workbuddyModels([
      entry({ id: "deepseek-v4.1-flash" }),
      entry({ id: "qwen4-max" }),
      entry({ id: "deepseek-v3-2-volc" }),
      entry({ id: "glm-5.0-turbo" }),
      entry({ id: "unlisted-model" }),
    ])

    expect(models.map((model) => model.inputModalities)).toEqual([
      ["text", "image"],
      ["text", "image"],
      ["text"],
      ["text"],
      ["text"],
    ])
  })

  it("keeps the upstream name when two models share it", () => {
    const models = workbuddyModels([
      entry({ id: "hy4.1-flash", name: "Hy4.1 flash", credits: "x0.00" }),
      entry({ id: "hy4.1-flash-paid", name: "Hy4.1 flash", credits: "x0.03" }),
    ])
    expect(models.map((model) => model.name)).toEqual(["Hy4.1 flash", "Hy4.1 flash"])
  })

  it("maps a fixed upstream reasoning effort to one level", () => {
    const models = workbuddyModels([
      entry({ reasoning: { effort: "medium", summary: "auto" } }),
      entry({ id: "listed", name: "Listed" }),
    ])
    expect(models[0].reasoning).toEqual({
      efforts: [{ id: "medium", name: "medium", wire: "medium" }],
      defaultEffort: "medium",
    })
    expect(models[1].reasoning?.defaultEffort).toBe("high")
  })
})
