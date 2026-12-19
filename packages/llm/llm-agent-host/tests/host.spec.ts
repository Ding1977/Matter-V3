import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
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

  it("resolves the WorkBuddy key from the credentials seam in reference order", async () => {
    const runtime = new FakeAgentRuntime()
    const refs: string[] = []
    const credentials = {
      resolve: vi.fn(async (ref: string) => {
        refs.push(ref)
        if (ref === "CODEBUDDY_API_KEY") throw new Error("not stored")
        if (ref === "WORKBUDDY_API_KEY") return { value: "  seam-key  " }
        return undefined
      }),
    }
    const ctx = {
      llm: runtime,
      provide: () => undefined,
      get: (name: string) => name === "credentials" ? credentials : undefined,
    }

    await apply(ctx, {
      qoder: false,
      trae: false,
      workbuddy: { cacheFile: cacheFile(), env: {}, fetch: fetchImpl },
    })

    expect(refs).toEqual(["CODEBUDDY_API_KEY", "WORKBUDDY_API_KEY"])
    expect(runtime.registered()).toEqual(["workbuddy-agent"])
  })

  it("keeps explicit WorkBuddy credentials ahead of the credentials seam", async () => {
    const runtime = new FakeAgentRuntime()
    const resolve = vi.fn()
    const ctx = {
      llm: runtime,
      provide: () => undefined,
      get: (name: string) => name === "credentials" ? { resolve } : undefined,
    }

    await apply(ctx, {
      qoder: false,
      trae: false,
      workbuddy: { cacheFile: cacheFile(), env: {}, fetch: fetchImpl, resolveCredential: () => "explicit-resolver" },
    })

    expect(resolve).not.toHaveBeenCalled()
    expect(runtime.registered()).toEqual(["workbuddy-agent"])
  })

  it("leaves the WorkBuddy route unregistered when the seam and environment have no key", async () => {
    const runtime = new FakeAgentRuntime()
    const provided = new Map<string, LlmAgentService>()
    const ctx = {
      llm: runtime,
      provide: (key: string, value: LlmAgentService) => provided.set(key, value),
      get: (name: string) => name === "credentials" ? { resolve: async () => undefined } : undefined,
    }

    await apply(ctx, {
      qoder: false,
      trae: false,
      workbuddy: { cacheFile: cacheFile(), env: {}, fetch: fetchImpl },
    })

    expect(runtime.registered()).toEqual([])
    expect(provided.get("llmAgent")?.listUpstreams()[0]).toMatchObject({
      provider: "workbuddy-agent",
      registered: false,
      credential: "missing",
    })
  })
})
