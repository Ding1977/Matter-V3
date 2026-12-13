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
      inputModalities: ["text"],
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
})
