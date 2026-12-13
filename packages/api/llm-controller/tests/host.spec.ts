import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { writeOfficialModels } from "../src/host.ts"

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
