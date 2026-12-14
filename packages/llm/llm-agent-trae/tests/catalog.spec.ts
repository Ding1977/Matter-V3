import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { afterEach, describe, expect, it } from "vitest"
import { isSystemModel, readTraeCatalog, traeModels } from "../src/catalog.ts"

const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function database(entries: readonly unknown[]): string {
  const dir = mkdtempSync(join(tmpdir(), "trae-catalog-"))
  dirs.push(dir)
  const path = join(dir, "state.vscdb")
  const db = new DatabaseSync(path)
  db.exec("CREATE TABLE ItemTable (key TEXT PRIMARY KEY, value TEXT)")
  db.prepare("INSERT INTO ItemTable (key, value) VALUES (?, ?)").run(
    "user_AI.agent.model.model_list_map",
    JSON.stringify({ chat_v3: entries }),
  )
  db.close()
  return path
}

function databaseWith(groups: Readonly<Record<string, readonly unknown[]>>): string {
  const dir = mkdtempSync(join(tmpdir(), "trae-catalog-"))
  dirs.push(dir)
  const path = join(dir, "state.vscdb")
  const db = new DatabaseSync(path)
  db.exec("CREATE TABLE ItemTable (key TEXT PRIMARY KEY, value TEXT)")
  db.prepare("INSERT INTO ItemTable (key, value) VALUES (?, ?)").run(
    "user_AI.agent.model.model_list_map",
    JSON.stringify(groups),
  )
  db.close()
  return path
}

const ENTRY = {
  name: "doubao-seed",
  display_name: "Seed",
  fee_model_level: 2,
  context_window_size: { max: [128_000], default: 64_000 },
  max_tokens: 16_000,
  multimodal: true,
  reasoning_effort_config: {
    support_thinking: true,
    options: ["light", "high", "extra_high"],
    default_level: "high",
  },
}

describe("Trae catalog", () => {
  it("reads the chat_v3 group read-only", () => {
    const path = database([ENTRY])
    expect(readTraeCatalog(path)).toHaveLength(1)
  })

  it("falls back to the solo-agent group when the App drops chat_v3", () => {
    const path = databaseWith({ solo_agent: [ENTRY] })
    expect(readTraeCatalog(path)).toHaveLength(1)
    expect(readTraeCatalog(path, "solo_agent")).toHaveLength(1)
    expect(readTraeCatalog(path, "chat_v3")).toHaveLength(0)
  })

  it("prefers the solo-agent group over the legacy chat_v3 list", () => {
    const path = databaseWith({
      chat_v3: [{ ...ENTRY, name: "legacy-only" }],
      solo_agent: [ENTRY],
    })
    expect(readTraeCatalog(path).map((entry) => entry.name)).toEqual(["doubao-seed"])
  })

  it("attaches the published token price to a priced model", () => {
    const models = traeModels([
      { ...ENTRY, name: "glm-5.4", display_name: "GLM-5.4" },
      { ...ENTRY, name: "Kuka-T", display_name: "Kuka-T" },
    ])
    expect(models[0].cost).toEqual({ input: 8, output: 28, cacheRead: 2, currency: "CNY" })
    expect(models[1].cost).toBeUndefined()
  })

  it("excludes BYOK and unbilled rows", () => {
    expect(isSystemModel(ENTRY)).toBe(true)
    expect(isSystemModel({ ...ENTRY, name: "vendor//model" })).toBe(false)
    expect(isSystemModel({ ...ENTRY, fee_model_level: null })).toBe(false)
  })

  it("maps context, effort wire ids, and duplicate labels", () => {
    const models = traeModels([
      ENTRY,
      { ...ENTRY, name: "doubao-seed-2", display_name: "Seed" },
    ])

    expect(models[0]).toMatchObject({
      id: "doubao-seed",
      name: "doubao-seed",
      contextWindow: 128_000,
      maxTokens: 16_000,
      inputModalities: ["text", "image"],
      toolCall: true,
    })
    expect(models[0].reasoning).toEqual({
      efforts: [
        { id: "low", name: "low", wire: "light" },
        { id: "high", name: "high", wire: "high" },
        { id: "max", name: "max", wire: "extra_high" },
      ],
      defaultEffort: "high",
    })
  })

  it("does not advertise reasoning when the model disables thinking", () => {
    expect(traeModels([{ ...ENTRY, reasoning_effort_config: { support_thinking: false } }])[0].reasoning)
      .toBeUndefined()
  })

  it("advertises image input only for multimodal rows", () => {
    const models = traeModels([
      { ...ENTRY, name: "visual", display_name: "Visual", multimodal: true },
      { ...ENTRY, name: "plain", display_name: "Plain", multimodal: false },
      { ...ENTRY, name: "unmarked", display_name: "Unmarked", multimodal: undefined },
    ])

    expect(models.map((model) => model.inputModalities)).toEqual([
      ["text", "image"],
      ["text"],
      ["text"],
    ])
  })
})
