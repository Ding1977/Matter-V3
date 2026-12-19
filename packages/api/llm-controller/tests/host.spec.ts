import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { AgentCatalogRead } from "@matter/llm-catalog"
import { describe, expect, it } from "vitest"
import { agentCatalogReadOf, writeOfficialModels, type LlmAgentLike } from "../src/host.ts"

interface SettingsCall {
  readonly ns: string
  readonly patch: Record<string, unknown>
  readonly revision?: number
}

interface MutateCall {
  readonly ns: string
  readonly ops: readonly { readonly op: "unset"; readonly path: readonly string[] }[]
  readonly revision?: number
}

function harness(home: string): {
  readonly ctx: Parameters<typeof writeOfficialModels>[0]
  readonly settings: Parameters<typeof writeOfficialModels>[1]
  readonly writes: SettingsCall[]
  readonly mutates: MutateCall[]
} {
  const writes: SettingsCall[] = []
  const mutates: MutateCall[] = []
  const settings = {
    describe: () => [{
      ns: "llm-pi-ai",
      revision: 3,
      value: { providers: { commandcode: { models: [] } } },
    }],
    update: async (ns: string, patch: object, revision?: number) => {
      writes.push({ ns, patch: patch as Record<string, unknown>, ...(revision === undefined ? {} : { revision }) })
    },
    mutate: async (
      ns: string,
      ops: readonly { readonly op: "unset"; readonly path: readonly string[] }[],
      revision?: number,
    ) => {
      mutates.push({ ns, ops, ...(revision === undefined ? {} : { revision }) })
    },
  }
  const ctx = {
    get: (key: string) => key === "dshHomePath" ? home : undefined,
    emit: () => undefined,
  } as unknown as Parameters<typeof writeOfficialModels>[0]
  return { ctx, settings, writes, mutates }
}

describe("agent catalog read", () => {
  const runtime: AgentCatalogRead = {
    listModels: async () => [{ provider: "fake-agent", id: "runtime-model", name: "Runtime Model" }],
    resolveModelInfo: async () => ({
      provider: "fake-agent",
      id: "runtime-model",
      name: "Runtime Model",
      context: { contextWindow: 1_000 },
    }),
  }

  it("prefers full catalog reads from the agent service over the filtered runtime", async () => {
    const agentService: LlmAgentLike = {
      listUpstreams: () => [],
      catalogModels: async () => [
        { provider: "fake-agent", id: "blocked-model", name: "Blocked Model" },
        { provider: "fake-agent", id: "enabled-model", name: "Enabled Model" },
      ],
      resolveCatalogModel: async (_provider, model) => ({
        provider: "fake-agent",
        id: model,
        name: "Blocked Model",
        context: { contextWindow: 2_000 },
      }),
      quota: async () => [],
    }
    const read = agentCatalogReadOf(agentService, runtime)

    expect((await read.listModels("fake-agent")).map((model) => model.id)).toEqual(["blocked-model", "enabled-model"])
    await expect(read.resolveModelInfo("fake-agent", "blocked-model")).resolves.toMatchObject({
      id: "blocked-model",
      context: { contextWindow: 2_000 },
    })
  })

  it("falls back to the runtime for an older agent service", async () => {
    const read = agentCatalogReadOf({
      listUpstreams: () => [],
      quota: async () => [],
    }, runtime)

    expect((await read.listModels("fake-agent")).map((model) => model.id)).toEqual(["runtime-model"])
    await expect(read.resolveModelInfo("fake-agent", "runtime-model")).resolves.toMatchObject({
      id: "runtime-model",
    })
  })
})

describe("host route projection", () => {
  it("writes reasoning and multimodal facts into the official route", async () => {
    const home = mkdtempSync(join(tmpdir(), "dsh-host-"))
    try {
      const { ctx, settings, writes } = harness(home)
      await writeOfficialModels(ctx, settings, "commandcode", [{
        id: "m",
        name: "Model M",
        contextWindow: 1_000_000,
        input: ["text", "image"],
        reasoningEfforts: { off: null, low: "low", high: "high" },
      }], { api: "openai-completions", baseURL: "https://api.commandcode.ai/provider/v1" }, false)
      const patch = writes[0]?.patch as {
        providers?: { commandcode?: { api?: string; baseURL?: string; models?: readonly Record<string, unknown>[] } }
      }
      expect(patch.providers?.commandcode?.api).toBe("openai-completions")
      expect(patch.providers?.commandcode?.baseURL).toBe("https://api.commandcode.ai/provider/v1")
      expect(patch.providers?.commandcode?.models?.[0]).toMatchObject({
        id: "m",
        contextWindow: 1_000_000,
        input: ["text", "image"],
        reasoningEfforts: { off: null, low: "low", high: "high" },
      })
      expect(writes[0]?.revision).toBe(3)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })

  it("removes the route only when the caller allows an empty result", async () => {
    const home = mkdtempSync(join(tmpdir(), "dsh-host-"))
    try {
      const { ctx, settings, mutates } = harness(home)
      const route = { api: "openai-completions", baseURL: "https://api.commandcode.ai/provider/v1" }
      await writeOfficialModels(ctx, settings, "commandcode", [], route, false)
      expect(mutates).toHaveLength(0)
      await writeOfficialModels(ctx, settings, "commandcode", [], route, true)
      expect(mutates[0]?.ops).toEqual([{ op: "unset", path: ["providers", "commandcode"] }])
      expect(mutates[0]?.revision).toBe(3)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })

  it("drops an empty wire value that is not off", async () => {
    const home = mkdtempSync(join(tmpdir(), "dsh-host-"))
    try {
      const { ctx, settings, writes } = harness(home)
      await writeOfficialModels(ctx, settings, "commandcode", [{
        id: "m",
        name: "Model M",
        reasoningEfforts: { off: null, minimal: null, low: "low" },
      }], { api: "openai-completions", baseURL: "https://api.commandcode.ai/provider/v1" }, false)
      const patch = writes[0]?.patch as {
        providers?: { commandcode?: { models?: readonly Record<string, unknown>[] } }
      }
      // Only `off` may leave the wire value empty; `minimal` would be a level
      // the adapter cannot dispatch, so it stays undeclared.
      expect(patch.providers?.commandcode?.models?.[0]).toMatchObject({
        reasoningEfforts: { off: null, low: "low" },
      })
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
})
