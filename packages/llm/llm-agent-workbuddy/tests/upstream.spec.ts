import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import type { AgentChatCall, LlmAgentService } from "@matter/llm-agent"
import { FakeAgentRuntime } from "@matter/llm-agent/testing"
import { apply } from "../src/plugin.ts"
import { WorkBuddyUpstream } from "../src/upstream.ts"

const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function cacheFile(): string {
  const dir = mkdtempSync(join(tmpdir(), "workbuddy-upstream-"))
  dirs.push(dir)
  const path = join(dir, "acc-product-config-v3.json")
  writeFileSync(path, JSON.stringify({
    models: [{ id: "deepseek-v4.1-flash", name: "Flash", credits: "x1", supportsToolCall: true, maxInputTokens: 128_000 }],
  }))
  return path
}

function request(): AgentChatCall {
  return {
    request: {
      model: "deepseek-v4.1-flash",
      messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
    },
    images: new Map(),
  }
}

const fetchImpl = (async () => new Response([
  `data:${JSON.stringify({ choices: [{ delta: { content: "OK" } }] })}`,
  `data:${JSON.stringify({ choices: [{ finish_reason: "stop" }] })}`,
  "data:[DONE]",
].join("\n"), { status: 200 })) as typeof fetch

describe("WorkBuddyUpstream", () => {
  it("lists models, streams, and sends the engine credential", async () => {
    let authorization: string | null = null
    const fetchWithHeader = (async (_input: string | URL | Request, init?: RequestInit) => {
      authorization = new Headers(init?.headers).get("Authorization")
      return fetchImpl(_input, init)
    }) as typeof fetch
    const upstream = new WorkBuddyUpstream({ apiKey: "key", cacheFile: cacheFile(), fetch: fetchWithHeader, baseUrl: "https://wb.test" })
    const account = upstream.pool.accounts()[0]

    await expect(upstream.listModels(account)).resolves.toMatchObject([{ id: "deepseek-v4.1-flash" }])
    const deltas: unknown[] = []
    for await (const delta of upstream.stream(request(), account)) deltas.push(delta)
    expect(deltas).toEqual([
      { kind: "text", index: 0, text: "OK" },
      { kind: "end", reason: "stop" },
    ])
    expect(authorization).toBe("Bearer key")
    await expect(upstream.quota(account)).resolves.toEqual([])
  })

  it("refuses to stream without a key", async () => {
    const upstream = new WorkBuddyUpstream({ env: {}, cacheFile: cacheFile(), fetch: fetchImpl })
    await expect(async () => {
      for await (const _delta of upstream.stream(request(), upstream.pool.accounts()[0])) {
        // consume
      }
    }).rejects.toMatchObject({ failure: { code: "MISSING_CREDENTIAL" } })
  })

  it("registers the route through the host plugin", async () => {
    const runtime = new FakeAgentRuntime()
    const provided = new Map<string, LlmAgentService>()
    const disposers: (() => void)[] = []

    await apply({
      llm: runtime,
      provide: (key, value) => provided.set(key, value),
      effect: (effect) => disposers.push(effect()),
    }, { apiKey: "key", cacheFile: cacheFile(), fetch: fetchImpl, mode: "live" })

    expect(runtime.registered()).toEqual(["workbuddy-agent"])
    expect(provided.get("llmAgent")?.listUpstreams()[0]).toMatchObject({ provider: "workbuddy-agent", registered: true })
    disposers[0]()
    expect(runtime.registered()).toEqual([])
  })
})
