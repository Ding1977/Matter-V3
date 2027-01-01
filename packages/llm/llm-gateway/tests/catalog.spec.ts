import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { modelKeyOf } from "@matter/llm-catalog-kit"
import { GatewayCatalogStore } from "../src/catalog-store.ts"
import { defaultConfig } from "../src/config.ts"
import { createGateway } from "../src/server.ts"
import { silentLogger } from "../src/logs.ts"
import { parseOpenRouterModels } from "../src/sources.ts"
import { fakeAgent, issueKey, jsonResponse, startGateway, testConfig } from "./helpers.ts"

const OC_BASE = "https://fake.opencode/v1"
const CC_BASE = "https://fake.commandcode/provider/v1"
const ZAI_BASE = "https://fake.zai/v4"
const DS_BASE = "https://fake.deepseek/v1"
const MM_BASE = "https://fake.minimax/anthropic"
const OPENROUTER_BASE = "https://fake.openrouter/api/v1"

function liveFetch(state: { failCommandCode?: boolean; calls: { url: string; headers: Record<string, string> }[] }): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    const headers = Object.fromEntries(new Headers(init?.headers).entries())
    state.calls.push({ url, headers })
    if (url === `${OC_BASE}/models`) {
      return jsonResponse(200, {
        data: [
          { id: "deepseek-v4.1-flash", type: "chat", name: "DeepSeek V4.1 Flash 1214", description: "flash", family: "deepseek-flash", release_date: "2026-12-14", modalities: { input: ["text", "image/jpeg", "image/png", "video/mp4"], output: ["text"] }, capabilities: { tools: { supported: true }, reasoning: { supported: true, effort: ["none", "low", "high"] } }, limit: { context: 1_000_000, output: 384_000 }, cost: { text: { input: { price: 0.5, cache: { read: 0.1 } }, output: { price: 1.5 } }, multipliers: [{ when: { utc_days: { in: ["mon", "tue", "wed", "thu", "fri"] }, any: [{ all: [{ utc_hours: { gte: "01:00" } }, { utc_hours: { lt: "04:00" } }] }, { all: [{ utc_hours: { gte: "06:00" } }, { utc_hours: { lt: "10:00" } }] }] }, factor: 2 }] }, go: { monthly_usage: { go: 100, "go-plus": 200, "go-teams": 105 }, featured: true }, status: "beta" },
          { id: "hidden-embedding", type: "embedding", name: "Skip me" },
        ],
      })
    }
    if (url === `${CC_BASE}/models`) {
      if (state.failCommandCode === true) return jsonResponse(503, { error: "down" })
      return jsonResponse(200, {
        data: [
          { id: "deepseek/deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash", context_length: 1_000_000, supported_endpoints: ["/chat/completions"] },
          { id: "messages-only", name: "Messages Only", supported_endpoints: ["/messages"] },
        ],
      })
    }
    if (url === `${CC_BASE}/models?view=client`) {
      return jsonResponse(200, {
        catalogVersion: "cat-1",
        data: [{
          id: "deepseek/deepseek-v4.1-flash",
          aliases: ["flash-alias"],
          inputModalities: ["text", "image"],
          maxOutputTokens: 250_000,
          reasoningEfforts: ["low", "high"],
          minimumPlan: "individual-goat",
          zdr: true,
          pricing: { inputCost: 0.1, outputCost: 0.2, cacheReadCost: 0.01, cacheWriteCost: 0.02 },
          display: { description: "client view", badge: "free", notice: "shared capacity" },
        }],
      })
    }
    if (url === `${ZAI_BASE}/models`) {
      return jsonResponse(200, {
        object: "list",
        data: [
          { id: "glm-5.4", object: "model", owned_by: "z-ai" },
          { id: "glm-4.5", object: "model", owned_by: "z-ai" },
        ],
      })
    }
    if (url === `${DS_BASE}/models`) {
      return jsonResponse(200, {
        object: "list",
        data: [
          { id: "deepseek-flash", name: "DeepSeek-V4.1-Flash", context_window: 1_048_576, max_output_tokens: 393_216, input_modalities: ["text", "image"], effort: { supported_levels: ["low", "high", "max"], default_level: "high" } },
          { id: "deepseek-v4-pro", name: "DeepSeek-V4-Pro", context_window: 1_048_576, max_output_tokens: 393_216, input_modalities: ["text"], effort: { supported_levels: ["low", "high", "max"], default_level: "high" } },
        ],
      })
    }
    if (url === `${MM_BASE}/v1/models`) {
      return jsonResponse(200, {
        data: [
          { id: "MiniMax-M4", type: "model", display_name: "MiniMax-M4", created_at: "2026-12-03T05:45:20Z" },
          { id: "MiniMax-M2", type: "model", display_name: "MiniMax-M2", created_at: "2026-01-01T00:00:00Z" },
        ],
      })
    }
    if (url === `${OPENROUTER_BASE}/models`) {
      return jsonResponse(200, {
        data: [{
          id: "anthropic/claude-sonnet-5.5",
          name: "Claude Sonnet 5.5",
          context_length: 1_000_000,
          pricing: { prompt: "0.000003", completion: "0.000015" },
          top_provider: { max_completion_tokens: 128_000 },
          architecture: { input_modalities: ["text", "image"] },
          supported_parameters: ["reasoning", "tools"],
        }],
      })
    }
    throw new Error(`unexpected fetch ${url}`)
  }) as typeof fetch
}

describe("gateway catalog", () => {
  it("aggregates live standard and private agent models into namespaced entries", async () => {
    const state: { calls: { url: string; headers: Record<string, string> }[] } = { calls: [] }
    const qoder = fakeAgent()
    const trae = fakeAgent({ models: undefined, accountId: "trae-account" })
    const workbuddy = fakeAgent({ accountId: "wb-account" })
    const gateway = await startGateway({
      config: testConfig({
        enabled: ["opencode-go", "commandcode", "zai", "minimax", "deepseek", "openrouter", "qoder-agent", "trae-agent", "workbuddy-agent"],
        providers: {
          "opencode-go": { baseURL: OC_BASE, apiKeyEnv: ["TEST_OPENCODE_KEY"] },
          commandcode: { baseURL: CC_BASE, apiKeyEnv: ["TEST_COMMANDCODE_KEY"] },
          zai: { baseURL: ZAI_BASE, apiKeyEnv: ["TEST_ZAI_KEY"] },
          minimax: { baseURL: MM_BASE, apiKeyEnv: ["TEST_MINIMAX_KEY"] },
          deepseek: { baseURL: DS_BASE, apiKeyEnv: ["TEST_DEEPSEEK_KEY"] },
          openrouter: { baseURL: OPENROUTER_BASE, apiKeyEnv: ["TEST_OPENROUTER_KEY"] },
        },
      }),
      env: {
        TEST_OPENCODE_KEY: "sk-opencode-secret",
        TEST_COMMANDCODE_KEY: "sk-commandcode-secret",
        TEST_ZAI_KEY: "sk-zai-secret",
        TEST_MINIMAX_KEY: "sk-minimax-secret",
        TEST_DEEPSEEK_KEY: "sk-deepseek-secret",
        TEST_OPENROUTER_KEY: "sk-openrouter-secret",
      },
      fetchImpl: liveFetch(state),
      upstreams: { "qoder-agent": qoder, "trae-agent": trae, "workbuddy-agent": workbuddy },
    })
    try {
      const results = await gateway.gateway.refreshCatalog({ force: true })
      expect(results.every((result) => result.ok)).toBe(true)
      expect(state.calls.find((call) => call.url === `${OC_BASE}/models`)?.headers.authorization).toBe("Bearer sk-opencode-secret")
      const entries = gateway.gateway.catalog.modelEntries()
      const ids = entries.map((entry) => entry.id)
      expect(ids).toContain("opencode-go/deepseek-v4.1-flash")
      expect(ids).toContain("commandcode/deepseek/deepseek-v4.1-flash")
      expect(ids).toContain("zai/glm-5.4")
      expect(ids).toContain("zai/glm-4.5")
      expect(ids).toContain("minimax/MiniMax-M4")
      expect(ids).toContain("minimax/MiniMax-M2")
      expect(ids).toContain("deepseek/deepseek-flash")
      expect(ids).toContain("deepseek/deepseek-v4-pro")
      expect(ids).not.toContain("deepseek/deepseek-chat")
      expect(ids).toContain("openrouter/anthropic/claude-sonnet-5.5")
      expect(ids).toContain("qoder-agent/fake-large")
      expect(ids).toContain("trae-agent/fake-large")
      expect(ids).toContain("workbuddy-agent/fake-large")
      expect(ids).not.toContain("opencode-go/hidden-embedding")
      expect(ids).not.toContain("commandcode/messages-only")
      expect(new Set(ids).size).toBe(ids.length)

      const oc = entries.find((entry) => entry.id === "opencode-go/deepseek-v4.1-flash")!
      expect(oc.context_window).toBe(1_000_000)
      expect(oc.contextWindow).toBe(1_000_000)
      expect(oc.max_tokens).toBe(384_000)
      expect(oc.maxTokens).toBe(384_000)
      expect(oc.input).toEqual(["text", "image", "video"])
      expect(oc.output).toEqual(["text"])
      expect(oc.tool_call).toBe(true)
      expect(oc.reasoning_efforts).toEqual({ none: "none", low: "low", high: "high" })
      expect(oc.cost).toMatchObject({ input: 0.5, output: 1.5, cacheRead: 0.1, currency: "USD" })
      const ocRow = gateway.gateway.catalog.rowOf("opencode-go", "deepseek-v4.1-flash")
      expect(ocRow?.offer).toMatchObject({ featured: true, beta: true, planUnit: "allowance_usd", planLimits: { go: 100, "go-plus": 200, "go-teams": 105 } })
      expect(ocRow?.offer?.peakWindows).toHaveLength(2)
      expect(ocRow?.offer?.peakWindows?.[0]).toMatchObject({ multiplier: 2, startMinute: 60, endMinute: 240 })
      expect(oc.name).toBe("OpenCode Go/DeepSeek V4.1 Flash 1214")

      const cc = entries.find((entry) => entry.id === "commandcode/deepseek/deepseek-v4.1-flash")!
      expect(cc.reasoning_efforts).toEqual({ low: "low", high: "high" })
      expect(cc.reasoningEfforts).toEqual({ low: "low", high: "high" })
      expect(cc.cost).toMatchObject({ input: 0.1, output: 0.2, cacheRead: 0.01, cacheWrite: 0.02, currency: "USD" })
      expect(gateway.gateway.catalog.rowOf("commandcode", "deepseek/deepseek-v4.1-flash")?.offer).toMatchObject({
        free: true,
        notice: "shared capacity",
        minimumPlan: "individual-goat",
        zdr: true,
      })

      const zai = entries.find((entry) => entry.id === "zai/glm-5.4")!
      expect(zai.reasoning_efforts).toEqual({ low: "low", medium: "medium", high: "high", max: "max" })
      expect(zai.context_window).toBe(1_000_000)
      expect(zai.cost).toMatchObject({ input: 1.4, output: 4.4, cacheRead: 0.26, currency: "USD" })
      expect(entries.find((entry) => entry.id === "zai/glm-4.5")?.cost).toBeUndefined()
      expect(state.calls.find((call) => call.url === `${ZAI_BASE}/models`)?.headers.authorization).toBe("Bearer sk-zai-secret")

      const minimax = entries.find((entry) => entry.id === "minimax/MiniMax-M4")!
      expect(minimax.reasoning_efforts).toEqual({ low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max" })
      expect(minimax.cost).toMatchObject({ input: 0.7491, output: 2.9963, currency: "USD" })
      expect(minimax.name).toBe("MiniMax/MiniMax-M4")
      expect(entries.find((entry) => entry.id === "minimax/MiniMax-M2")?.cost).toBeUndefined()
      expect(state.calls.find((call) => call.url === `${MM_BASE}/v1/models`)?.headers.authorization).toBe("Bearer sk-minimax-secret")

      const dsFlash = entries.find((entry) => entry.id === "deepseek/deepseek-flash")!
      expect(dsFlash.context_window).toBe(1_048_576)
      expect(dsFlash.max_tokens).toBe(393_216)
      expect(dsFlash.input).toEqual(["text", "image"])
      expect(dsFlash.reasoning_efforts).toEqual({ low: "low", high: "high", max: "max" })
      const dsPro = entries.find((entry) => entry.id === "deepseek/deepseek-v4-pro")!
      expect(dsPro.max_tokens).toBe(393_216)
      expect(dsPro.reasoning_efforts).toEqual({ low: "low", high: "high", max: "max" })
      expect(state.calls.find((call) => call.url === `${DS_BASE}/models`)?.headers.authorization).toBe("Bearer sk-deepseek-secret")

      const router = entries.find((entry) => entry.id === "openrouter/anthropic/claude-sonnet-5.5")!
      expect(router.name).toBe("OpenRouter/Claude Sonnet 5.5")
      expect(router.context_window).toBe(1_000_000)
      expect(router.max_tokens).toBe(128_000)
      expect(router.input).toEqual(["text", "image"])
      expect(router.reasoning_efforts).toEqual({ low: "low", medium: "medium", high: "high", max: "max" })
      expect(router.cost).toEqual({ input: 3, output: 15, currency: "USD" })
      expect(state.calls.find((call) => call.url === `${OPENROUTER_BASE}/models`)?.headers.authorization).toBe("Bearer sk-openrouter-secret")

      const qoderEntry = entries.find((entry) => entry.id === "qoder-agent/fake-large")!
      expect(qoderEntry.reasoning_efforts).toEqual({ low: "low", high: "high" })
      expect(qoderEntry.context_window).toBe(200_000)

      const snapshotPath = join(gateway.dir, "gateway-catalog.json")
      expect(statSync(snapshotPath).mode & 0o777).toBe(0o600)
      expect(JSON.parse(readFileSync(snapshotPath, "utf8"))).toMatchObject({ version: 1 })
    } finally {
      await gateway.close()
    }
  })

  it("keeps the previous snapshot on refresh failure, marks stale, and recovers on success", async () => {
    const state: { failCommandCode?: boolean; calls: { url: string; headers: Record<string, string> }[] } = { calls: [] }
    const gateway = await startGateway({
      config: testConfig({
        enabled: ["commandcode", "deepseek"],
        providers: { commandcode: { baseURL: CC_BASE, apiKeyEnv: ["TEST_COMMANDCODE_KEY"] } },
      }),
      env: { TEST_COMMANDCODE_KEY: "sk-commandcode-secret" },
      fetchImpl: liveFetch(state),
    })
    try {
      await gateway.gateway.refreshCatalog({ force: true })
      expect(gateway.gateway.catalog.modelEntries().map((entry) => entry.id)).toContain("commandcode/deepseek/deepseek-v4.1-flash")
      state.failCommandCode = true
      const failed = await gateway.gateway.refreshCatalog({ provider: "commandcode", force: true })
      expect(failed[0]?.ok).toBe(false)
      expect(gateway.gateway.catalog.modelEntries().map((entry) => entry.id)).toContain("commandcode/deepseek/deepseek-v4.1-flash")
      expect(gateway.gateway.catalog.providerState("commandcode")?.lastError).toContain("503")
      const health = await (await fetch(`${gateway.address.url}/healthz`)).json() as { providers: { provider: string; stale: boolean; models: number }[] }
      expect(health.providers.find((provider) => provider.provider === "commandcode")?.stale).toBe(true)
      state.failCommandCode = false
      const recovered = await gateway.gateway.refreshCatalog({ provider: "commandcode", force: true })
      expect(recovered[0]?.ok).toBe(true)
      expect(gateway.gateway.catalog.providerState("commandcode")?.lastError).toBeUndefined()
    } finally {
      await gateway.close()
    }
  })

  it("falls back to static seeds when a live listing fails, marks stale, and recovers on success", async () => {
    const state: { failZai?: boolean; calls: { url: string; headers: Record<string, string> }[] } = { calls: [] }
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      state.calls.push({ url, headers: Object.fromEntries(new Headers(init?.headers).entries()) })
      if (url === `${ZAI_BASE}/models`) {
        if (state.failZai === true) return jsonResponse(503, { error: "down" })
        return jsonResponse(200, {
          object: "list",
          data: [
            { id: "glm-5.4", object: "model", owned_by: "z-ai" },
            { id: "glm-4.5", object: "model", owned_by: "z-ai" },
          ],
        })
      }
      throw new Error(`unexpected fetch ${url}`)
    }) as typeof fetch
    const gateway = await startGateway({
      config: testConfig({
        enabled: ["zai"],
        providers: { zai: { baseURL: ZAI_BASE, apiKeyEnv: ["TEST_ZAI_KEY"] } },
      }),
      env: { TEST_ZAI_KEY: "sk-zai-secret" },
      fetchImpl,
    })
    try {
      const first = await gateway.gateway.refreshCatalog({ force: true })
      expect(first.find((result) => result.provider === "zai")?.ok).toBe(true)
      expect(gateway.gateway.catalog.providerState("zai")?.lastError).toBeUndefined()
      expect(gateway.gateway.catalog.modelEntries().map((entry) => entry.id)).toContain("zai/glm-4.5")

      state.failZai = true
      const stale = await gateway.gateway.refreshCatalog({ provider: "zai", force: true })
      const zaiResult = stale.find((result) => result.provider === "zai")
      expect(zaiResult?.warning).toContain("static fallback")
      expect(gateway.gateway.catalog.providerState("zai")?.lastError).toContain("503")
      const entries = gateway.gateway.catalog.modelEntries()
      const fallback = entries.find((entry) => entry.id === "zai/glm-5.4")
      expect(fallback).toBeDefined()
      expect(fallback?.reasoning_efforts).toEqual({ low: "low", medium: "medium", high: "high", max: "max" })
      expect(fallback?.context_window).toBe(1_000_000)
      expect(fallback?.cost).toMatchObject({ input: 1.4, output: 4.4, currency: "USD" })
      expect(entries.map((entry) => entry.id)).toContain("zai/glm-5.3")
      const health = await (await fetch(`${gateway.address.url}/healthz`)).json() as { providers: { provider: string; stale: boolean; lastError?: string }[] }
      expect(health.providers.find((provider) => provider.provider === "zai")).toMatchObject({ stale: true })

      state.failZai = false
      const recovered = await gateway.gateway.refreshCatalog({ provider: "zai", force: true })
      expect(recovered.find((result) => result.provider === "zai")?.ok).toBe(true)
      expect(recovered.find((result) => result.provider === "zai")?.warning).toBeUndefined()
      expect(gateway.gateway.catalog.providerState("zai")?.lastError).toBeUndefined()
      expect(gateway.gateway.catalog.modelEntries().map((entry) => entry.id)).toContain("zai/glm-4.5")
    } finally {
      await gateway.close()
    }
  })

  it("falls back to static seeds when a live-capable provider has no credential", async () => {
    const fetchImpl = (async () => {
      throw new Error("catalog must not fetch without a credential")
    }) as typeof fetch
    const gateway = await startGateway({
      config: testConfig({
        enabled: ["minimax", "openrouter"],
        providers: { minimax: { baseURL: MM_BASE, apiKeyEnv: ["TEST_MINIMAX_KEY"] } },
      }),
      env: {},
      fetchImpl,
    })
    try {
      const results = await gateway.gateway.refreshCatalog({ force: true })
      expect(results.find((result) => result.provider === "minimax")?.warning).toContain("static fallback")
      expect(results.find((result) => result.provider === "openrouter")?.ok).toBe(false)
      expect(gateway.gateway.catalog.providerState("minimax")?.lastError).toContain("credential is missing")
      const ids = gateway.gateway.catalog.modelEntries().map((entry) => entry.id)
      expect(ids).toContain("minimax/MiniMax-M4")
      expect(ids.some((id) => id.startsWith("openrouter/"))).toBe(false)
    } finally {
      await gateway.close()
    }
  })

  it("resolves namespaced and bare ids, reports ambiguity, and hides disabled or blocked models", async () => {
    const gateway = await startGateway({
      config: testConfig({
        enabled: ["deepseek", "zai", "qoder-agent"],
        providers: {
          deepseek: { models: [{ id: "shared-model", name: "Shared DeepSeek" }, { id: "glm-5.4", name: "Dup GLM" }] },
        },
      }),
      env: { TEST_DEEPSEEK_KEY: "sk-deepseek-secret" },
      fetchImpl: async () => jsonResponse(200, { id: "x", object: "chat.completion", created: 1, model: "shared-model", choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }] }),
      upstreams: { "qoder-agent": fakeAgent(), "trae-agent": fakeAgent(), "workbuddy-agent": fakeAgent() },
    })
    try {
      await gateway.gateway.refreshCatalog({ force: true })
      const catalog = gateway.gateway.catalog
      expect(catalog.resolveModel("deepseek/shared-model")).toMatchObject({ found: true, provider: "deepseek", model: "shared-model", blocked: false })
      expect(catalog.resolveModel("deepseek/glm-5.4")).toMatchObject({ found: true, provider: "deepseek" })
      expect(catalog.resolveModel("zai/glm-5.4")).toMatchObject({ found: true, provider: "zai", model: "glm-5.4" })
      const ambiguous = catalog.resolveModel("glm-5.4")
      expect(ambiguous).toMatchObject({ found: false, error: "ambiguous_model" })
      if (!ambiguous.found) expect(ambiguous.candidates).toEqual(["deepseek/glm-5.4", "zai/glm-5.4"])
      expect(catalog.resolveModel("shared-model")).toMatchObject({ found: true, provider: "deepseek", model: "shared-model" })
      expect(catalog.resolveModel("no-such-model")).toEqual({ found: false, error: "unknown_model" })

      catalog.patchOverlay("deepseek", "shared-model", { hidden: true, alias: "Hidden Alias" })
      expect(catalog.modelEntries().map((entry) => entry.id)).not.toContain("deepseek/shared-model")
      expect(catalog.resolveModel("deepseek/shared-model")).toMatchObject({ found: true, blocked: false })
      expect(catalog.modelEntries({ includeHidden: true }).find((entry) => entry.id === "deepseek/shared-model")?.name).toBe("DeepSeek/Hidden Alias")

      catalog.patchOverlay("deepseek", "shared-model", { hidden: false, blocked: true })
      expect(catalog.modelEntries().map((entry) => entry.id)).not.toContain("deepseek/shared-model")
      expect(catalog.resolveModel("deepseek/shared-model")).toMatchObject({ found: true, blocked: true })

      catalog.setProviderEnabled("zai", false)
      expect(catalog.modelEntries().map((entry) => entry.id)).toEqual(expect.not.arrayContaining([expect.stringMatching(/^zai\//)]))
      expect(catalog.resolveModel("zai/glm-5.3")).toEqual({ found: false, error: "unknown_model" })
      expect(catalog.resolveModel("glm-5.3")).toEqual({ found: false, error: "unknown_model" })
      // Namespaced id of the disabled provider is unknown even when another provider has the same bare id.
      expect(catalog.resolveModel("zai/glm-5.4")).toEqual({ found: false, error: "unknown_model" })
      expect(catalog.resolveModel("glm-5.4")).toMatchObject({ found: true, provider: "deepseek" })
      catalog.setProviderEnabled("zai", true)
      expect(catalog.resolveModel("zai/glm-5.3")).toMatchObject({ found: true, provider: "zai" })
    } finally {
      await gateway.close()
    }
  })

  it("filters /v1/models by key allowlist and persists overlays across restart", async () => {
    const dir = mkdtempSync(join(tmpdir(), "llm-gateway-catalog-persist-"))
    const config = testConfig({ enabled: ["deepseek", "zai"] })
    const first = createGateway({ config, dataDir: dir, port: 0, host: "127.0.0.1", env: {}, useLocalCliCredentials: false, logger: silentLogger })
    try {
      const address = await first.listen()
      await first.refreshCatalog({ force: true })
      const issued = await issueKey(address, { agent: "narrow", allow: ["deepseek/*"] })
      const key = issued.body.key as string
      const models = await (await fetch(`${address.url}/v1/models`, { headers: { authorization: `Bearer ${key}` } })).json() as { data: { id: string }[] }
      expect(models.data.length).toBeGreaterThan(0)
      expect(models.data.every((entry) => entry.id.startsWith("deepseek/"))).toBe(true)
      const wide = await issueKey(address, { agent: "wide", allow: ["*"] })
      const all = await (await fetch(`${address.url}/v1/models`, { headers: { authorization: `Bearer ${wide.body.key as string}` } })).json() as { data: { id: string }[] }
      expect(all.data.some((entry) => entry.id.startsWith("zai/"))).toBe(true)
      const denied = await fetch(`${address.url}/v1/models`)
      expect(denied.status).toBe(401)

      first.catalog.patchOverlay("zai", "glm-5.4", { alias: "GLM Alias", hidden: false })
      first.catalog.setProviderEnabled("zai", false)
      first.catalog.setProviderEnabled("zai", true)
      await first.close()
      expect(statSync(join(dir, "gateway-keys.json")).mode & 0o777).toBe(0o600)

      const second = createGateway({ config, dataDir: dir, port: 0, host: "127.0.0.1", env: {}, useLocalCliCredentials: false, logger: silentLogger })
      try {
        const entries = second.catalog.modelEntries()
        expect(entries.find((entry) => entry.id === "zai/glm-5.4")?.name).toBe("智谱 GLM/GLM Alias")
        // Issued keys survive a restart.
        expect(second.keys.verify({ authorization: `Bearer ${key}` }).ok).toBe(true)
      } finally {
        await second.close()
      }
    } finally {
      try {
        await first.close()
      } catch {
        // already closed
      }
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe("OpenRouter catalog parsing", () => {
  const providerConfig = defaultConfig().providers.openrouter

  it("preserves upstream ids and maps capabilities, modalities, reasoning, and pricing", () => {
    const models = parseOpenRouterModels({
      data: [
        {
          id: "anthropic/claude-sonnet-5.5",
          name: "Claude Sonnet 5.5",
          context_length: 1_000_000,
          pricing: { prompt: "0.000003", completion: "0.000015" },
          top_provider: { max_completion_tokens: 128_000 },
          architecture: { input_modalities: ["text", "image", "audio", "video", "file", "unknown"] },
          supported_parameters: ["reasoning", "tools"],
        },
        {
          id: "google/gemini-3-pro",
          context_length: 200_000,
          pricing: { prompt: "not-a-number" },
          architecture: { input_modalities: ["unknown"] },
          supported_parameters: ["include_reasoning"],
        },
        {
          id: "minimal/model",
          pricing: { prompt: "0", completion: "0.000001" },
          top_provider: { max_completion_tokens: 0 },
        },
        {
          id: "broken/model",
          pricing: { prompt: "oops", completion: "0.000002" },
        },
      ],
    }, providerConfig)

    expect(models.map((model) => model.id)).toEqual([
      "anthropic/claude-sonnet-5.5",
      "broken/model",
      "google/gemini-3-pro",
      "minimal/model",
    ])
    const claude = models[0]!
    expect(claude).toMatchObject({
      provider: "openrouter",
      id: "anthropic/claude-sonnet-5.5",
      name: "Claude Sonnet 5.5",
      displayName: "Claude Sonnet 5.5",
      api: "openai-completions",
      contextWindow: 1_000_000,
      maxTokens: 128_000,
      inputModalities: ["text", "image", "audio", "video", "file"],
      cost: { input: 3, output: 15, currency: "USD" },
    })
    expect(claude.reasoning?.efforts).toEqual([
      { id: "low", name: "low", wire: "low" },
      { id: "medium", name: "medium", wire: "medium" },
      { id: "high", name: "high", wire: "high" },
      { id: "max", name: "max", wire: "max" },
    ])

    const gemini = models.find((model) => model.id === "google/gemini-3-pro")!
    expect(gemini.name).toBe("google/gemini-3-pro")
    expect(gemini.displayName).toBe("google/gemini-3-pro")
    expect(gemini.contextWindow).toBe(200_000)
    expect(gemini.maxTokens).toBeUndefined()
    expect(gemini.inputModalities).toEqual(["text"])
    expect(gemini.reasoning?.efforts.map((effort) => effort.id)).toEqual(["low", "medium", "high", "max"])
    expect(gemini.cost).toBeUndefined()

    const minimal = models.find((model) => model.id === "minimal/model")!
    expect(minimal.inputModalities).toEqual(["text"])
    expect(minimal.maxTokens).toBeUndefined()
    expect(minimal.contextWindow).toBeUndefined()
    expect(minimal.reasoning).toBeUndefined()
    expect(minimal.cost).toEqual({ input: 0, output: 1, currency: "USD" })

    const broken = models.find((model) => model.id === "broken/model")!
    expect(broken.cost).toBeUndefined()
    expect(broken.contextWindow).toBeUndefined()
    expect(broken.maxTokens).toBeUndefined()
  })

  it("rejects listings without a data array or usable models", () => {
    expect(() => parseOpenRouterModels({}, providerConfig)).toThrow(/no data array/)
    expect(() => parseOpenRouterModels({ data: [] }, providerConfig)).toThrow(/no models/)
  })

  it("resolves slash-bearing ids and persists hidden/blocked overlays through encoded keys", async () => {
    const dir = mkdtempSync(join(tmpdir(), "llm-gateway-openrouter-"))
    const config = testConfig({
      enabled: ["openrouter"],
      providers: { openrouter: { baseURL: OPENROUTER_BASE, apiKeyEnv: ["TEST_OPENROUTER_KEY"] } },
    })
    const fetchImpl = (async (input: string | URL | Request) => {
      const url = String(input)
      if (url === `${OPENROUTER_BASE}/models`) {
        return jsonResponse(200, {
          data: [
            {
              id: "anthropic/claude-sonnet-5.5",
              name: "Claude Sonnet 5.5",
              context_length: 1_000_000,
              pricing: { prompt: "0.000003", completion: "0.000015" },
              top_provider: { max_completion_tokens: 128_000 },
              architecture: { input_modalities: ["text", "image"] },
              supported_parameters: ["reasoning"],
            },
            { id: "google/gemini-3-pro", name: "Gemini 3 Pro", context_length: 200_000 },
          ],
        })
      }
      throw new Error(`unexpected fetch ${url}`)
    }) as typeof fetch
    const options = {
      config,
      dataDir: dir,
      port: 0,
      host: "127.0.0.1",
      env: { TEST_OPENROUTER_KEY: "sk-openrouter-secret" },
      useLocalCliCredentials: false,
      logger: silentLogger,
      fetchImpl,
    }
    const model = "anthropic/claude-sonnet-5.5"
    const namespaced = `openrouter/${model}`
    const first = createGateway(options)
    try {
      await first.listen()
      const results = await first.refreshCatalog({ force: true })
      expect(results.find((result) => result.provider === "openrouter")?.ok).toBe(true)
      expect(first.catalog.resolveModel(namespaced)).toMatchObject({
        found: true,
        provider: "openrouter",
        model,
        namespacedId: namespaced,
        upstreamModel: model,
        blocked: false,
      })
      expect(modelKeyOf("openrouter", model)).toBe("openrouter/anthropic%2Fclaude-sonnet-5.5")
      expect(modelKeyOf("openrouter", "google/gemini-3-pro")).toBe("openrouter/google%2Fgemini-3-pro")

      expect(first.catalog.patchOverlay("openrouter", model, { hidden: true })).toBeDefined()
      expect(first.catalog.modelEntries().map((entry) => entry.id)).not.toContain(namespaced)
      expect(first.catalog.resolveModel(namespaced)).toMatchObject({ found: true, provider: "openrouter", model })
      expect(first.catalog.modelEntries({ includeHidden: true }).map((entry) => entry.id)).toContain(namespaced)

      expect(first.catalog.patchOverlay("openrouter", model, { hidden: false, blocked: true })).toBeDefined()
      expect(first.catalog.modelEntries().map((entry) => entry.id)).not.toContain(namespaced)
      expect(first.catalog.resolveModel(namespaced)).toMatchObject({ found: true, blocked: true })
      await first.close()

      const store = new GatewayCatalogStore(join(dir, "gateway-catalog.json"), silentLogger)
      expect(store.getOverlay("openrouter", model)).toMatchObject({
        provider: "openrouter",
        model,
        hidden: false,
        blocked: true,
      })

      const second = createGateway(options)
      try {
        await second.listen()
        expect(second.catalog.resolveModel(namespaced)).toMatchObject({ found: true, blocked: true })
        expect(second.catalog.modelEntries({ includeBlocked: true }).map((entry) => entry.id)).toContain(namespaced)
      } finally {
        await second.close()
      }
    } finally {
      try {
        await first.close()
      } catch {
        // already closed
      }
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
