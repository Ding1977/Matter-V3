import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { afterEach, describe, expect, it } from "vitest"
import type { AgentChatRequest } from "@matter/llm-agent"
import { TraeUpstream } from "../src/upstream.ts"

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
  const dir = mkdtempSync(join(tmpdir(), "trae-upstream-"))
  dirs.push(dir)
  writeFileSync(join(dir, "trae-ide-token.json"), JSON.stringify({ token: jwt(), machineId: "m" }))
  const db = join(dir, "state.vscdb")
  const database = new DatabaseSync(db)
  database.exec("CREATE TABLE ItemTable (key TEXT PRIMARY KEY, value TEXT)")
  database.prepare("INSERT INTO ItemTable (key, value) VALUES (?, ?)").run(
    "user_AI.agent.model.model_list_map",
    JSON.stringify({ chat_v3: [{ name: "doubao-seed", display_name: "Seed", fee_model_level: 2, max_tokens: 1000 }] }),
  )
  database.close()
  return { home: dir, db }
}

function request(): AgentChatRequest {
  return { model: "doubao-seed", messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }] }
}

describe("TraeUpstream", () => {
  it("lists the local catalog, streams, and reads quota", async () => {
    const { home, db } = fixture()
    let headers: Headers | undefined
    let body: Record<string, unknown> | undefined
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      if (url.includes("/pay/ide_user_ent_usage")) {
        return new Response(JSON.stringify({ usage_summary: { total_amount: 10, consumed_amount: 2 } }), { status: 200 })
      }
      headers = new Headers(init?.headers)
      body = JSON.parse(String(init?.body)) as Record<string, unknown>
      return new Response([
        `event:output\ndata:${JSON.stringify({ response: "OK" })}`,
        "event:done\ndata:{}",
      ].join("\n"), { status: 200 })
    }) as typeof fetch
    const upstream = new TraeUpstream({ home, stateDbPath: db, fetch: fetchImpl, baseUrl: "https://trae.test", quotaBaseUrl: "https://quota.test" })
    const account = upstream.pool.accounts()[0]

    await expect(upstream.listModels(account)).resolves.toMatchObject([{ id: "doubao-seed", name: "Seed" }])
    const deltas: unknown[] = []
    for await (const delta of upstream.stream(request(), account)) deltas.push(delta)
    expect(deltas).toEqual([
      { kind: "text", index: 0, text: "OK" },
      { kind: "end", reason: "stop" },
    ])
    expect(headers?.get("Authorization")).toMatch(/^Cloud-IDE-JWT /)
    expect(body).toMatchObject({
      function: "chat_v3",
      config_name: "doubao-seed",
      config_source: 1,
      access_type: 1,
      metadata: {},
      is_remote_req: false,
    })
    expect(body).not.toHaveProperty("model_name")
    expect(body?.session_id).toBe(body?.conversation_id)
    await expect(upstream.quota(account)).resolves.toHaveLength(1)
  })

  it("refuses to call the network without a live bridge token", async () => {
    const dir = mkdtempSync(join(tmpdir(), "trae-no-credential-"))
    dirs.push(dir)
    const upstream = new TraeUpstream({ home: dir, fetch: (async () => new Response("no")) as typeof fetch })

    await expect(async () => {
      for await (const _delta of upstream.stream(request(), upstream.pool.accounts()[0])) {
        // consume
      }
    }).rejects.toMatchObject({ failure: { code: "MISSING_CREDENTIAL" } })
  })
})
