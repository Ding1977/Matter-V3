import { describe, expect, it, vi } from "vitest"
import { createRemoteModelsSource, type LlmAdminRemote } from "../src/client/apply/remote-source.ts"

const snapshot = {
  providers: [{
    provider: "opencode-go",
    displayName: "OpenCode Go",
    enabled: true,
    inCatalog: true,
    billingMode: "plan",
    planId: "opencode-go",
    modelCount: 1,
    selectableCount: 1,
    month: { bucket: "2026-12", input: 0, output: 0, cacheRead: 0, cacheWrite: 0, requests: 0, currency: "CNY" },
    balances: [{ windowId: "5h", unit: "percent", quotaRemaining: 95, stale: false }],
  }],
  models: [{
    provider: "opencode-go",
    model: "deepseek-v4.1-flash",
    displayName: "DeepSeek V4.1 Flash",
    badge: { text: "Free", tone: "success" },
    status: "known",
    served: true,
    selectable: true,
    hidden: false,
    blocked: false,
  }],
  dashboard: {
    month: { bucket: "2026-12", input: 0, output: 0, cacheRead: 0, cacheWrite: 0, requests: 0, currency: "CNY" },
    heatmap: [],
    providers: [],
    priceStates: [],
  },
}

function remoteWith(overrides: Partial<LlmAdminRemote> = {}): LlmAdminRemote {
  return {
    snapshot: async () => ({ ok: true, value: snapshot }),
    setProviderEnabled: async () => ({ ok: true, value: undefined }),
    setModelsEnabled: async () => ({ ok: true, value: undefined }),
    refreshCatalog: async () => ({ ok: true, value: undefined }),
    patchOverlay: async () => ({ ok: true, value: undefined }),
    applyServing: async () => ({ ok: true, value: undefined }),
    refreshBalances: async () => ({ ok: true, value: undefined }),
    ...overrides,
  } as unknown as LlmAdminRemote
}

describe("createRemoteModelsSource", () => {
  it("loads after the contribution mounts and maps wire rows", async () => {
    const remote = remoteWith()
    const load = vi.fn(remote.snapshot)
    remote.snapshot = load
    const source = createRemoteModelsSource(() => remote, Promise.resolve())

    const data = await source.load()
    expect(load).toHaveBeenCalledOnce()
    expect(data.providers[0]).toMatchObject({
      provider: "opencode-go",
      billingMode: "plan",
      selectableCount: 1,
      currency: "CNY",
      balances: [{ windowId: "5h", unit: "percent", quotaRemaining: 95 }],
    })
    expect(data.models[0]).toMatchObject({
      model: "deepseek-v4.1-flash",
      displayName: "DeepSeek V4.1 Flash",
      badge: { text: "Free", tone: "success" },
      served: true,
      selectable: true,
    })
    expect(data.dashboard?.priceStates).toEqual([])
  })

  it("forwards writes through the Remote namespace", async () => {
    const calls: unknown[] = []
    const remote = remoteWith({
      setProviderEnabled: async (provider, enabled) => { calls.push(["enable", provider, enabled]); return { ok: true, value: undefined } },
      patchOverlay: async (provider, model, edit) => { calls.push(["patch", provider, model, edit]); return { ok: true, value: undefined } },
      applyServing: async (provider) => { calls.push(["serving", provider]); return { ok: true, value: undefined } },
      refreshCatalog: async (provider) => { calls.push(["catalog", provider]); return { ok: true, value: undefined } },
      refreshBalances: async () => { calls.push(["balance"]); return { ok: true, value: undefined } },
    })
    const source = createRemoteModelsSource(() => remote, Promise.resolve())

    await source.actions?.setProviderEnabled("opencode-go", false)
    await source.actions?.setModelsEnabled?.("opencode-go", false)
    await source.actions?.patchOverlay("opencode-go", "deepseek-v4.1-flash", { hidden: true })
    await source.actions?.applyServing("opencode-go")
    await source.actions?.refreshCatalog?.("opencode-go")
    await source.actions?.refreshBalances()
    expect(calls).toEqual([
      ["enable", "opencode-go", false],
      ["patch", "opencode-go", "deepseek-v4.1-flash", { hidden: true }],
      ["serving", "opencode-go"],
      ["catalog", "opencode-go"],
      ["balance"],
    ])
  })

  it("throws the Remote error instead of returning an empty page", async () => {
    const failure = new Error("unavailable")
    const remote = remoteWith({ snapshot: async () => ({ ok: false, error: failure }) })
    const source = createRemoteModelsSource(() => remote, Promise.resolve())
    await expect(source.load()).rejects.toThrow("unavailable")
  })
})
