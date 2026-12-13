import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import type { LlmAgentService } from "@matter/llm-agent"
import { FakeAgentRuntime } from "@matter/llm-agent/testing"
import { apply } from "../src/index.ts"

const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function cacheFile(): string {
  const dir = mkdtempSync(join(tmpdir(), "agent-host-"))
  dirs.push(dir)
  const path = join(dir, "acc-product-config-v3.json")
  writeFileSync(path, JSON.stringify({
    models: [{ id: "fast-model", name: "Fast", credits: "x1", supportsToolCall: true }],
  }))
  return path
}

const fetchImpl = (async () => new Response(JSON.stringify({ usage_summary: { total_amount: 1, consumed_amount: 0 } }), { status: 200 })) as typeof fetch

describe("agent host composition", () => {
  it("publishes one service for the selected upstream", async () => {
    const runtime = new FakeAgentRuntime()
    const provided = new Map<string, LlmAgentService>()

    await apply({
      llm: runtime,
      provide: (key, value) => provided.set(key, value),
    }, {
      qoder: false,
      trae: false,
      workbuddy: { apiKey: "key", cacheFile: cacheFile(), fetch: fetchImpl },
    })

    expect(runtime.registered()).toEqual(["workbuddy-agent"])
    expect(provided.get("llmAgent")?.listUpstreams().map((status) => status.provider)).toEqual(["workbuddy-agent"])
  })

  it("does nothing when every vendor is disabled", async () => {
    const runtime = new FakeAgentRuntime()
    const provided = new Map<string, LlmAgentService>()

    await apply({ llm: runtime, provide: (key, value) => provided.set(key, value) }, {
      qoder: false,
      trae: false,
      workbuddy: false,
    })

    expect(runtime.registered()).toEqual([])
    expect(provided.size).toBe(0)
  })
})
