import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { afterEach, describe, expect, it } from "vitest"
import type { LlmAgentService } from "@matter/llm-agent"
import { FakeAgentRuntime } from "@matter/llm-agent/testing"
import { apply } from "../src/plugin.ts"

const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function jwt(): string {
  const header = Buffer.from(JSON.stringify({ alg: "none" })).toString("base64url")
  const payload = Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })).toString("base64url")
  return `${header}.${payload}.signature`
}

function fixture(): { home: string; db: string } {
  const dir = mkdtempSync(join(tmpdir(), "trae-plugin-"))
  dirs.push(dir)
  writeFileSync(join(dir, "trae-ide-token.json"), JSON.stringify({ token: jwt() }))
  const db = join(dir, "state.vscdb")
  const database = new DatabaseSync(db)
  database.exec("CREATE TABLE ItemTable (key TEXT PRIMARY KEY, value TEXT)")
  database.prepare("INSERT INTO ItemTable (key, value) VALUES (?, ?)").run(
    "user_AI.agent.model.model_list_map",
    JSON.stringify({ chat_v3: [{ name: "doubao-seed", display_name: "Seed", fee_model_level: 2 }] }),
  )
  database.close()
  return { home: dir, db }
}

const fetchImpl = (async () => new Response(JSON.stringify({
  usage_summary: { total_amount: 10, consumed_amount: 2 },
}), { status: 200 })) as typeof fetch

describe("Trae host plugin", () => {
  it("registers the route and disposes it with the effect", async () => {
    const runtime = new FakeAgentRuntime()
    const provided = new Map<string, LlmAgentService>()
    const disposers: (() => void)[] = []
    const { home, db } = fixture()

    await apply({
      llm: runtime,
      provide: (key, value) => provided.set(key, value),
      effect: (effect) => disposers.push(effect()),
    }, { home, stateDbPath: db, fetch: fetchImpl, mode: "live" })

    expect(runtime.registered()).toEqual(["trae-agent"])
    expect(provided.get("llmAgent")?.listUpstreams()[0]).toMatchObject({ provider: "trae-agent", registered: true })
    disposers[0]()
    expect(runtime.registered()).toEqual([])
  })

  it("observes without registering in shadow mode", async () => {
    const runtime = new FakeAgentRuntime()
    const provided = new Map<string, LlmAgentService>()
    const { home, db } = fixture()

    await apply({
      llm: runtime,
      provide: (key, value) => provided.set(key, value),
    }, { home, stateDbPath: db, fetch: fetchImpl, mode: "shadow" })

    expect(runtime.registered()).toEqual([])
    expect(provided.get("llmAgent")?.listUpstreams()[0]).toMatchObject({ registered: false, catalog: "ready" })
  })
})
