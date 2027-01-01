import { readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import type { BalanceAdapter } from "@matter/llm-balance"
import { describe, expect, it } from "vitest"
import { defaultBalanceAdapters, type BalanceSummary } from "../src/balance.ts"
import { readGatewayUsage } from "../src/usage.ts"
import { adminHeaders, authHeaders, chat, jsonResponse, startGateway, testConfig, waitFor } from "./helpers.ts"

const DEEPSEEK_KEY = "sk-real-deepseek-secret"
const ZAI_KEY = "sk-real-zai-secret"
const ADMIN = "test-admin-secret"

function fakeFetch() {
  return (async () => jsonResponse(200, {
    id: "x",
    object: "chat.completion",
    created: 1,
    model: "m",
    choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
    usage: { prompt_tokens: 4, completion_tokens: 2 },
  })) as typeof fetch
}

async function setup() {
  return startGateway({
    config: testConfig({
      enabled: ["deepseek", "zai"],
      providers: {
        deepseek: { baseURL: "https://fake.deepseek/v1", apiKeyEnv: ["TEST_DEEPSEEK_KEY"] },
        zai: { baseURL: "https://fake.zai/v4", apiKeyEnv: ["TEST_ZAI_KEY"] },
      },
    }),
    env: { TEST_GATEWAY_ADMIN_KEY: ADMIN, TEST_DEEPSEEK_KEY: DEEPSEEK_KEY, TEST_ZAI_KEY: ZAI_KEY },
    fetchImpl: fakeFetch(),
  })
}

describe("admin API", () => {
  it("enforces admin key, loopback origin, and exposes healthz without secrets", async () => {
    const gateway = await setup()
    try {
      await gateway.gateway.refreshCatalog({ force: true })
      const noAuth = await fetch(`${gateway.address.url}/admin/keys`)
      expect(noAuth.status).toBe(401)
      expect(await noAuth.json()).toMatchObject({ error: { code: "invalid_admin_key" } })
      const wrong = await fetch(`${gateway.address.url}/admin/keys`, { headers: { authorization: "Bearer wrong" } })
      expect(wrong.status).toBe(401)
      const bearer = await fetch(`${gateway.address.url}/admin/keys`, { headers: adminHeaders(gateway.env) })
      expect(bearer.status).toBe(200)
      const xHeader = await fetch(`${gateway.address.url}/admin/keys`, { headers: { "x-admin-key": ADMIN } })
      expect(xHeader.status).toBe(200)
      const badOrigin = await fetch(`${gateway.address.url}/admin/keys`, { headers: { ...adminHeaders(gateway.env), origin: "https://evil.example" } })
      expect(badOrigin.status).toBe(403)
      expect(await badOrigin.json()).toMatchObject({ error: { code: "admin_forbidden_origin" } })
      const goodOrigin = await fetch(`${gateway.address.url}/admin/keys`, { headers: { ...adminHeaders(gateway.env), origin: gateway.address.url } })
      expect(goodOrigin.status).toBe(200)

      const health = await fetch(`${gateway.address.url}/healthz`)
      expect(health.status).toBe(200)
      const healthText = await health.text()
      expect(healthText).not.toContain(ADMIN)
      expect(healthText).not.toContain(DEEPSEEK_KEY)
      const healthBody = JSON.parse(healthText) as { ok: boolean; version: string; providers: { provider: string; credential: string }[]; keys: Record<string, number> }
      expect(healthBody.ok).toBe(true)
      expect(healthBody.version).toBe("0.1.0")
      expect(healthBody.providers).toHaveLength(12)
      expect(healthBody.providers.find((provider) => provider.provider === "deepseek")?.credential).toBe("ready")
      expect(healthBody.providers.find((provider) => provider.provider === "minimax")?.credential).toBe("missing")
      expect(healthBody.keys).toMatchObject({ total: 0, active: 0, revoked: 0 })
    } finally {
      await gateway.close()
    }
  })

  it("issues keys with an explicit allowlist and shows plaintext only once", async () => {
    const gateway = await setup()
    try {
      await gateway.gateway.refreshCatalog({ force: true })
      const missingAllow = await fetch(`${gateway.address.url}/admin/keys`, {
        method: "POST",
        headers: adminHeaders(gateway.env),
        body: JSON.stringify({ agent: "ci" }),
      })
      expect(missingAllow.status).toBe(400)
      expect(await missingAllow.json()).toMatchObject({ error: { code: "invalid_allow" } })

      const issued = await fetch(`${gateway.address.url}/admin/keys`, {
        method: "POST",
        headers: adminHeaders(gateway.env),
        body: JSON.stringify({ agent: "narrow", label: "ci", allow: ["zai/*"] }),
      })
      expect(issued.status).toBe(200)
      const created = await issued.json() as { ok: boolean; id: string; key: string; agent: string; label: string; allow: string[] }
      expect(created.ok).toBe(true)
      expect(created.id).toMatch(/^GK-/)
      expect(created.key).toMatch(/^vk-[0-9a-f]{32}$/)
      expect(created.allow).toEqual(["zai/*"])
      expect(await (await fetch(`${gateway.address.url}/v1/models`, { headers: authHeaders(created.key) })).json()).toMatchObject({ object: "list" })
      const listed = await (await fetch(`${gateway.address.url}/admin/keys`, { headers: adminHeaders(gateway.env) })).text()
      expect(listed).not.toContain(created.key)
      const parsed = JSON.parse(listed) as { keys: { id: string; keyHint: string; allow: string[] }[] }
      expect(parsed.keys.find((key) => key.id === created.id)).toMatchObject({ allow: ["zai/*"], keyHint: `${created.key.slice(0, 8)}…` })

      const deleted = await fetch(`${gateway.address.url}/admin/keys?id=${encodeURIComponent(created.id)}`, { method: "DELETE", headers: adminHeaders(gateway.env) })
      expect(deleted.status).toBe(200)
      expect((await fetch(`${gateway.address.url}/v1/models`, { headers: authHeaders(created.key) })).status).toBe(401)
      const again = await fetch(`${gateway.address.url}/admin/keys?id=${encodeURIComponent(created.id)}`, { method: "DELETE", headers: adminHeaders(gateway.env) })
      expect(again.status).toBe(404)
      const noId = await fetch(`${gateway.address.url}/admin/keys`, { method: "DELETE", headers: adminHeaders(gateway.env) })
      expect(noId.status).toBe(400)
      const state = await (await fetch(`${gateway.address.url}/admin/keys`, { headers: adminHeaders(gateway.env) })).json() as { keys: { revokedAt?: string }[] }
      expect(state.keys[0]?.revokedAt).toBeTypeOf("string")

      const empty = await fetch(`${gateway.address.url}/admin/keys`, {
        method: "POST",
        headers: adminHeaders(gateway.env),
        body: JSON.stringify({ allow: [] }),
      })
      expect(empty.status).toBe(200)
      const emptyKey = (await empty.json() as { key: string }).key
      const emptyModels = await (await fetch(`${gateway.address.url}/v1/models`, { headers: authHeaders(emptyKey) })).json() as { data: unknown[] }
      expect(emptyModels.data).toHaveLength(0)
    } finally {
      await gateway.close()
    }
  })

  it("governs providers, model overlays, catalog refresh, overview, and usage", async () => {
    const gateway = await setup()
    try {
      await gateway.gateway.refreshCatalog({ force: true })
      const wide = (await (await fetch(`${gateway.address.url}/admin/keys`, {
        method: "POST",
        headers: adminHeaders(gateway.env),
        body: JSON.stringify({ agent: "wide", allow: ["*"] }),
      })).json() as { key: string }).key
      const listIds = async (): Promise<string[]> => {
        const body = await (await fetch(`${gateway.address.url}/v1/models`, { headers: authHeaders(wide) })).json() as { data: { id: string; name: string }[] }
        return body.data.map((entry) => entry.id)
      }
      expect(await listIds()).toContain("deepseek/deepseek-chat")
      expect(await listIds()).toContain("zai/glm-5.4")
      expect(await chat(gateway.address, wide, {
        model: "deepseek/deepseek-chat",
        messages: [{ role: "user", content: "do not log this prompt" }],
      })).toHaveProperty("status", 200)

      const providers = await (await fetch(`${gateway.address.url}/admin/providers`, { headers: adminHeaders(gateway.env) })).json() as { providers: { provider: string; credential: string; models: number; modelCount: number; availableCount: number; enabled: boolean }[] }
      expect(providers.providers.find((provider) => provider.provider === "deepseek")).toMatchObject({ credential: "ready", enabled: true })
      expect(providers.providers.find((provider) => provider.provider === "deepseek")?.models ?? providers.providers.find((provider) => provider.provider === "deepseek")?.modelCount).toBeGreaterThan(0)

      const disable = await fetch(`${gateway.address.url}/admin/providers`, {
        method: "POST",
        headers: adminHeaders(gateway.env),
        body: JSON.stringify({ provider: "deepseek", enabled: false }),
      })
      expect(disable.status).toBe(200)
      expect(await listIds()).not.toContain("deepseek/deepseek-chat")
      const disabledChat = await chat(gateway.address, wide, { model: "deepseek/deepseek-chat", messages: [{ role: "user", content: "hi" }] })
      expect(disabledChat.status).toBe(404)
      await fetch(`${gateway.address.url}/admin/providers`, {
        method: "POST",
        headers: adminHeaders(gateway.env),
        body: JSON.stringify({ provider: "deepseek", enabled: true }),
      })
      expect(await listIds()).toContain("deepseek/deepseek-chat")
      expect((await fetch(`${gateway.address.url}/admin/providers`, { method: "POST", headers: adminHeaders(gateway.env), body: JSON.stringify({ provider: "nope", enabled: true }) })).status).toBe(400)
      expect((await fetch(`${gateway.address.url}/admin/providers`, { method: "POST", headers: adminHeaders(gateway.env), body: JSON.stringify({ provider: "zai", enabled: "yes" }) })).status).toBe(400)

      const adminModels = await (await fetch(`${gateway.address.url}/admin/models`, { headers: adminHeaders(gateway.env) })).json() as { models: { id: string; hidden: boolean; blocked: boolean; displayName: string }[] }
      expect(adminModels.models.find((model) => model.id === "zai/glm-5.4")).toMatchObject({ hidden: false, blocked: false })

      const hide = await fetch(`${gateway.address.url}/admin/models`, {
        method: "POST",
        headers: adminHeaders(gateway.env),
        body: JSON.stringify({ provider: "zai", model: "glm-5.4", hidden: true }),
      })
      expect(hide.status).toBe(200)
      expect(await listIds()).not.toContain("zai/glm-5.4")
      expect((await chat(gateway.address, wide, { model: "zai/glm-5.4", messages: [{ role: "user", content: "hi" }] })).status).toBe(200)

      await fetch(`${gateway.address.url}/admin/models`, {
        method: "POST",
        headers: adminHeaders(gateway.env),
        body: JSON.stringify({ provider: "zai", model: "glm-5.4", hidden: false, blocked: true }),
      })
      const blocked = await chat(gateway.address, wide, { model: "zai/glm-5.4", messages: [{ role: "user", content: "hi" }] })
      expect(blocked.status).toBe(403)
      expect(await blocked.json()).toMatchObject({ error: { code: "model_not_allowed" } })

      const aliased = await fetch(`${gateway.address.url}/admin/models`, {
        method: "POST",
        headers: adminHeaders(gateway.env),
        body: JSON.stringify({ provider: "zai", model: "glm-5.4", blocked: false, alias: "My GLM" }),
      })
      expect(aliased.status).toBe(200)
      const list = await (await fetch(`${gateway.address.url}/v1/models`, { headers: authHeaders(wide) })).json() as { data: { id: string; name: string }[] }
      expect(list.data.find((entry) => entry.id === "zai/glm-5.4")?.name).toBe("智谱 GLM/My GLM")
      const afterAlias = await (await fetch(`${gateway.address.url}/admin/models`, { headers: adminHeaders(gateway.env) })).json() as { models: { id: string; alias?: string; displayName: string }[] }
      expect(afterAlias.models.find((model) => model.id === "zai/glm-5.4")).toMatchObject({ alias: "My GLM", displayName: "My GLM" })
      expect((await fetch(`${gateway.address.url}/admin/models`, { method: "POST", headers: adminHeaders(gateway.env), body: JSON.stringify({ provider: "zai", model: "missing", hidden: true }) })).status).toBe(404)
      expect((await fetch(`${gateway.address.url}/admin/models`, { method: "POST", headers: adminHeaders(gateway.env), body: JSON.stringify({ provider: "nope", model: "x", hidden: true }) })).status).toBe(400)

      const refresh = await fetch(`${gateway.address.url}/admin/catalog/refresh`, {
        method: "POST",
        headers: adminHeaders(gateway.env),
        body: JSON.stringify({ provider: "deepseek" }),
      })
      expect(refresh.status).toBe(200)
      const refreshBody = await refresh.json() as { ok: boolean; results: { provider: string; ok: boolean }[] }
      expect(refreshBody.ok).toBe(true)
      expect(refreshBody.results.map((result) => result.provider)).toEqual(["deepseek"])
      expect((await fetch(`${gateway.address.url}/admin/catalog/refresh`, { method: "POST", headers: adminHeaders(gateway.env), body: JSON.stringify({ provider: "nope" }) })).status).toBe(400)
      expect((await fetch(`${gateway.address.url}/admin/catalog/refresh`, { method: "GET", headers: adminHeaders(gateway.env) })).status).toBe(405)

      const overview = await fetch(`${gateway.address.url}/admin/overview?days=7`, { headers: adminHeaders(gateway.env) })
      expect(overview.status).toBe(200)
      const overviewText = await overview.text()
      expect(overviewText).not.toContain(wide)
      const overviewBody = JSON.parse(overviewText) as { models: { id: string }[]; providers: unknown[]; keys: { keyHint: string }[]; usage: { totals: { calls: number } }; generatedAt: string }
      expect(overviewBody.models.map((entry) => entry.id)).toContain("zai/glm-5.4")
      expect(overviewBody.providers).toHaveLength(12)
      expect(overviewBody.keys.length).toBeGreaterThan(0)
      expect(overviewBody.keys[0]).not.toHaveProperty("key")
      expect(overviewBody.usage.totals.calls).toBeGreaterThan(0)

      // Usage endpoint matches the JSONL aggregation and carries no secrets/content.
      await waitFor(() => readdirSync(gateway.dir).some((name) => name.startsWith("gateway-usage-")) && readGatewayUsage(gateway.dir, { days: 1 }).totals.calls >= 4)
      const usage = await (await fetch(`${gateway.address.url}/admin/usage?days=7`, { headers: adminHeaders(gateway.env) })).json() as { totals: { calls: number }; byCode: Record<string, number> }
      const direct = readGatewayUsage(gateway.dir, { days: 7 })
      expect(usage.totals.calls).toBe(direct.totals.calls)
      expect(usage.byCode).toEqual(direct.byCode)
      expect(usage.byCode).toMatchObject({ ok: 2, model_not_routed: 1, model_not_allowed: 1 })
      const raw = readdirSync(gateway.dir)
        .filter((name) => name.startsWith("gateway-usage-"))
        .map((name) => readFileSync(join(gateway.dir, name), "utf8"))
        .join("\n")
      expect(raw).not.toContain(wide)
      expect(raw).not.toContain(DEEPSEEK_KEY)
      expect(raw).not.toContain("do not log this prompt")
      expect(raw).not.toContain("Authorization")
      expect(statSync(join(gateway.dir, "gateway-keys.json")).mode & 0o777).toBe(0o600)
      expect(statSync(join(gateway.dir, "gateway-catalog.json")).mode & 0o777).toBe(0o600)
      expect(statSync(gateway.dir).mode & 0o777).toBe(0o700)
    } finally {
      await gateway.close()
    }
  })

  it("records priced call cost from configured price books and summarizes unpriced calls", async () => {
    let clock = new Date("2026-12-24T04:00:00.000Z")
    const gateway = await startGateway({
      config: testConfig({
        enabled: ["deepseek", "zai", "minimax"],
        providers: {
          deepseek: { baseURL: "https://fake.deepseek/v1", apiKeyEnv: ["TEST_DEEPSEEK_KEY"] },
          zai: { baseURL: "https://fake.zai/v4", apiKeyEnv: ["TEST_ZAI_KEY"] },
          minimax: { baseURL: "https://fake.minimax/anthropic", apiKeyEnv: ["TEST_MINIMAX_KEY"] },
        },
        pricing: {
          version: 1,
          fx: { from: "USD", to: "CNY", rate: 7, asOf: "2026-12-20T00:00:00.000Z", source: "manual" },
          books: [
            {
              provider: "deepseek",
              model: "deepseek-chat",
              currency: "CNY",
              unit: "per_million_tokens",
              base: { input: 2, output: 8 },
              windows: [],
              promotions: [],
              source: "manual",
              verifiedAt: "2026-12-24T00:00:00.000Z",
              version: "deepseek-chat@1",
            },
            {
              provider: "zai",
              model: "glm-5.4",
              currency: "USD",
              unit: "per_million_tokens",
              base: { input: 1, output: 3 },
              windows: [],
              promotions: [],
              source: "manual",
              verifiedAt: "2026-12-24T00:00:00.000Z",
              version: "glm-5.4@1",
            },
          ],
        },
      }),
      env: {
        TEST_GATEWAY_ADMIN_KEY: ADMIN,
        TEST_DEEPSEEK_KEY: DEEPSEEK_KEY,
        TEST_ZAI_KEY: ZAI_KEY,
        TEST_MINIMAX_KEY: "sk-real-minimax-secret",
      },
      fetchImpl: fakeFetch(),
      now: () => new Date(clock),
    })
    try {
      await gateway.gateway.refreshCatalog({ force: true })
      const key = (await (await fetch(`${gateway.address.url}/admin/keys`, {
        method: "POST",
        headers: adminHeaders(gateway.env),
        body: JSON.stringify({ agent: "cost", allow: ["*"] }),
      })).json() as { key: string }).key
      for (const model of ["deepseek/deepseek-chat", "zai/glm-5.4", "deepseek/deepseek-reasoner"]) {
        expect((await chat(gateway.address, key, { model, messages: [{ role: "user", content: "hi" }] })).status).toBe(200)
      }
      expect((await chat(gateway.address, key, { model: "deepseek/not-a-model", messages: [{ role: "user", content: "hi" }] })).status).toBe(404)
      await waitFor(() => readGatewayUsage(gateway.dir, { days: 1, now: clock.getTime() }).totals.calls === 4)

      const usage = await (await fetch(`${gateway.address.url}/admin/usage?days=1`, { headers: adminHeaders(gateway.env) })).json() as {
        totals: { calls: number; ok: number; failed: number; costCny: number; costUsd: number; unpriced: number }
        byProvider: { key: string; calls: number; costCny: number; costUsd: number; unpriced: number }[]
        byModel: { key: string; calls: number; costCny: number; costUsd: number; unpriced: number }[]
      }
      // deepseek-chat: 4 in * 2 + 2 out * 8 = 24 micros CNY.
      // glm-5.4: USD 1/3 → CNY 7/21 → 4 * 7 + 2 * 21 = 70 micros CNY.
      expect(usage.totals).toMatchObject({ calls: 4, ok: 3, failed: 1, costCny: 94, costUsd: 0, unpriced: 2 })
      expect(usage.byProvider.find((bucket) => bucket.key === "deepseek")).toMatchObject({ calls: 2, costCny: 24, costUsd: 0, unpriced: 1 })
      expect(usage.byProvider.find((bucket) => bucket.key === "(unknown)")).toMatchObject({ calls: 1, costCny: 0, costUsd: 0, unpriced: 1 })
      expect(usage.byProvider.find((bucket) => bucket.key === "zai")).toMatchObject({ calls: 1, costCny: 70, costUsd: 0, unpriced: 0 })
      expect(usage.byModel.find((bucket) => bucket.key === "deepseek-chat")).toMatchObject({ calls: 1, costCny: 24, unpriced: 0 })
      expect(usage.byModel.find((bucket) => bucket.key === "glm-5.4")).toMatchObject({ calls: 1, costCny: 70, unpriced: 0 })
      expect(usage.byModel.find((bucket) => bucket.key === "deepseek-reasoner")).toMatchObject({ calls: 1, costCny: 0, costUsd: 0, unpriced: 1 })

      const rows = readdirSync(gateway.dir)
        .filter((name) => name.startsWith("gateway-usage-"))
        .flatMap((name) => readFileSync(join(gateway.dir, name), "utf8").trim().split("\n"))
        .map((line) => JSON.parse(line) as { model?: string; cost?: { currency: string; amountMicros: number } })
      expect(rows.find((row) => row.model === "deepseek-chat")?.cost).toEqual({ currency: "CNY", amountMicros: 24 })
      expect(rows.find((row) => row.model === "glm-5.4")?.cost).toEqual({ currency: "CNY", amountMicros: 70 })
      expect(rows.find((row) => row.model === "deepseek-reasoner")).not.toHaveProperty("cost")
      expect(rows.find((row) => row.model === "deepseek/not-a-model")).not.toHaveProperty("cost")

      const overview = await (await fetch(`${gateway.address.url}/admin/overview?days=1`, { headers: adminHeaders(gateway.env) })).json() as {
        cost: { days: number; costCny: number; costUsd: number; unpriced: number }
        balance: BalanceSummary
        usage: { totals: { costCny: number; costUsd: number; unpriced: number } }
      }
      expect(overview.cost).toMatchObject({ days: 1, costCny: 94, costUsd: 0, unpriced: 2 })
      expect(overview.usage.totals).toMatchObject({ costCny: 94, costUsd: 0, unpriced: 2 })
      expect(overview.balance.checkedAt).toBe("2026-12-24T04:00:00.000Z")
      expect(overview.balance.providers).toHaveLength(12)
    } finally {
      await gateway.close()
    }
  })

  it("aggregates provider balances with fake adapters, failure isolation, timeout, and a 60-second cache", async () => {
    const OPENCODE_KEY = "sk-real-opencode-secret"
    const COMMANDCODE_KEY = "sk-real-commandcode-secret"
    const MINIMAX_KEY = "sk-real-minimax-secret"
    const OPENROUTER_KEY = "sk-real-openrouter-secret"
    let clock = new Date("2026-12-24T00:00:00.000Z")
    let fetches = 0
    const authorizationHeaders: (string | null)[] = []
    const fakeFetchImpl = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      fetches += 1
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
      authorizationHeaders.push(new Headers(init?.headers).get("authorization"))
      if (url.includes("api.deepseek.com")) return jsonResponse(200, { balance_infos: [{ currency: "CNY", total_balance: "88.5" }] })
      if (url.includes("fake.balance/opencode-go")) return jsonResponse(200, { ok: true })
      if (url.includes("api.commandcode.ai")) {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")))
        })
      }
      if (url.includes("open.bigmodel.cn")) throw new TypeError("connect ECONNREFUSED")
      if (url.includes("api.minimaxi.com")) return jsonResponse(401, { error: "unauthorized" })
      if (url.includes("openrouter.ai/api/v1/credits")) return jsonResponse(200, { data: { total_credits: 10, total_usage: 6.5 } })
      throw new Error(`unexpected balance url ${url}`)
    }) as typeof fetch
    const fakeOpencodeAdapter: BalanceAdapter = {
      id: "opencode-go-test",
      provider: "opencode-go",
      credentialRef: "OPENCODE_GO_API_KEY",
      url: "https://fake.balance/opencode-go",
      headers: (apiKey) => ({ accept: "application/json", ...(apiKey === undefined ? {} : { authorization: `Bearer ${apiKey}` }) }),
      parse: () => [
        { id: "5h", label: "5h", unit: "percent", quotaRemaining: 42, resetAt: "2026-12-24T05:00:00.000Z" },
        { id: "week", label: "week", unit: "percent", quotaRemaining: 80, resetAt: "2026-12-30T00:00:00.000Z" },
      ],
    }
    const gateway = await startGateway({
      config: testConfig({
        enabled: ["deepseek", "opencode-go", "commandcode", "zai", "minimax", "openrouter"],
        upstreamTimeoutMs: 1500,
        providers: {
          deepseek: { baseURL: "https://fake.deepseek/v1", apiKeyEnv: ["TEST_DEEPSEEK_KEY"] },
          "opencode-go": { baseURL: "https://fake.opencode/v1", apiKeyEnv: ["TEST_OPENCODE_KEY"] },
          commandcode: { baseURL: "https://fake.commandcode/v1", apiKeyEnv: ["TEST_COMMANDCODE_KEY"] },
          zai: { baseURL: "https://fake.zai/v4", apiKeyEnv: ["TEST_ZAI_KEY"] },
          minimax: { baseURL: "https://fake.minimax/anthropic", apiKeyEnv: ["TEST_MINIMAX_KEY"] },
          openrouter: { baseURL: "https://fake.openrouter/api/v1", apiKeyEnv: ["TEST_OPENROUTER_KEY"] },
        },
      }),
      env: {
        TEST_GATEWAY_ADMIN_KEY: ADMIN,
        TEST_DEEPSEEK_KEY: DEEPSEEK_KEY,
        TEST_OPENCODE_KEY: OPENCODE_KEY,
        TEST_COMMANDCODE_KEY: COMMANDCODE_KEY,
        TEST_ZAI_KEY: ZAI_KEY,
        TEST_MINIMAX_KEY: MINIMAX_KEY,
        TEST_OPENROUTER_KEY: OPENROUTER_KEY,
      },
      fetchImpl: fakeFetchImpl,
      balanceAdapters: [...defaultBalanceAdapters(), fakeOpencodeAdapter],
      now: () => new Date(clock),
    })
    try {
      expect((await fetch(`${gateway.address.url}/admin/balance`)).status).toBe(401)
      const wrongMethod = await fetch(`${gateway.address.url}/admin/balance`, { method: "POST", headers: adminHeaders(gateway.env) })
      expect(wrongMethod.status).toBe(405)
      expect(fetches).toBe(0)

      const response = await fetch(`${gateway.address.url}/admin/balance`, { headers: adminHeaders(gateway.env) })
      expect(response.status).toBe(200)
      const text = await response.text()
      for (const secret of [ADMIN, DEEPSEEK_KEY, OPENCODE_KEY, COMMANDCODE_KEY, ZAI_KEY, MINIMAX_KEY, OPENROUTER_KEY]) {
        expect(text).not.toContain(secret)
      }
      const body = JSON.parse(text) as BalanceSummary
      expect(body.checkedAt).toBe("2026-12-24T00:00:00.000Z")
      expect(body.providers).toHaveLength(12)
      const row = (provider: string) => body.providers.find((entry) => entry.provider === provider)
      // Real adapter + fake fetch success.
      expect(row("deepseek")).toMatchObject({ available: true, currency: "CNY", remaining: 88.5 })
      expect(row("openrouter")).toMatchObject({
        available: true,
        currency: "USD",
        total: 10,
        used: 6.5,
        remaining: 3.5,
      })
      expect(row("openrouter")?.windows).toHaveLength(1)
      expect(row("openrouter")?.windows[0]).toMatchObject({
        id: "USD",
        label: "Balance USD",
        unit: "money",
        currency: "USD",
        total: 10,
        used: 6.5,
        remaining: 3.5,
      })
      expect(authorizationHeaders).toContain(`Bearer ${OPENROUTER_KEY}`)
      // Injected fake adapter success; the provider credential is passed to its headers.
      expect(row("opencode-go")).toMatchObject({ available: true, remaining: 42, resetsAt: "2026-12-24T05:00:00.000Z" })
      expect(row("opencode-go")?.windows).toHaveLength(2)
      expect(authorizationHeaders).toContain(`Bearer ${OPENCODE_KEY}`)
      // Never-resolving upstream times out without blocking other providers.
      expect(row("commandcode")).toMatchObject({ available: false, reason: "timeout" })
      expect(row("commandcode")?.error).toMatch(/timed out/)
      // Network failure and upstream auth failure stay isolated.
      expect(row("zai")).toMatchObject({ available: false, reason: "network" })
      expect(row("minimax")).toMatchObject({ available: false, reason: "auth" })
      expect(row("minimax")?.error).toMatch(/401/)
      // Providers without a balance adapter are listed as unavailable with a reason.
      for (const provider of ["qoder-agent", "trae-agent", "workbuddy-agent"]) {
        expect(row(provider)).toMatchObject({ available: false, reason: "no_adapter" })
        expect(row(provider)?.error).toMatch(/no balance adapter/)
      }
      expect(fetches).toBeGreaterThan(0)
      const firstFetches = fetches

      // Same summary inside the 60-second cache window: no new upstream reads.
      clock = new Date("2026-12-24T00:00:30.000Z")
      const cached = await (await fetch(`${gateway.address.url}/admin/balance`, { headers: adminHeaders(gateway.env) })).json() as BalanceSummary
      expect(cached.checkedAt).toBe(body.checkedAt)
      expect(fetches).toBe(firstFetches)

      // After 60 seconds the stale summary is served immediately and refreshed in the background.
      clock = new Date("2026-12-24T00:01:01.000Z")
      const stale = await (await fetch(`${gateway.address.url}/admin/balance`, { headers: adminHeaders(gateway.env) })).json() as BalanceSummary & { refreshing?: boolean }
      expect(stale.checkedAt).toBe(body.checkedAt)
      expect(stale.refreshing).toBe(true)
      await new Promise(resolve => setTimeout(resolve, 1_600))
      const refreshed = await (await fetch(`${gateway.address.url}/admin/balance`, { headers: adminHeaders(gateway.env) })).json() as BalanceSummary & { refreshing?: boolean }
      expect(refreshed.checkedAt).toBe("2026-12-24T00:01:01.000Z")
      expect(refreshed.refreshing).toBe(false)
      expect(fetches).toBe(firstFetches * 2)

      // Balance reads never write usage JSONL.
      expect(readdirSync(gateway.dir).some((name) => name.startsWith("gateway-usage-"))).toBe(false)
    } finally {
      await gateway.close()
    }
  })

  it("persists overlays and provider gates across restart", async () => {
    const dir = `${process.env.TMPDIR ?? "/tmp"}/llm-gateway-admin-restart-${Date.now()}-${Math.random().toString(16).slice(2)}`
    const first = await startGateway({
      dir,
      config: testConfig({ enabled: ["deepseek", "zai"] }),
      env: { TEST_GATEWAY_ADMIN_KEY: ADMIN },
      fetchImpl: fakeFetch(),
    })
    let key: string
    try {
      await first.gateway.refreshCatalog({ force: true })
      key = (await (await fetch(`${first.address.url}/admin/keys`, {
        method: "POST",
        headers: adminHeaders(first.env),
        body: JSON.stringify({ agent: "persist", allow: ["*"] }),
      })).json() as { key: string }).key
      await fetch(`${first.address.url}/admin/models`, {
        method: "POST",
        headers: adminHeaders(first.env),
        body: JSON.stringify({ provider: "zai", model: "glm-5.4", alias: "Persisted GLM" }),
      })
      await fetch(`${first.address.url}/admin/providers`, {
        method: "POST",
        headers: adminHeaders(first.env),
        body: JSON.stringify({ provider: "deepseek", enabled: false }),
      })
    } finally {
      await first.gateway.close()
    }
    const second = await startGateway({
      dir,
      config: testConfig({ enabled: ["deepseek", "zai"] }),
      env: { TEST_GATEWAY_ADMIN_KEY: ADMIN },
      fetchImpl: fakeFetch(),
    })
    try {
      expect(second.gateway.catalog.providerState("deepseek")?.enabled).toBe(false)
      const entries = second.gateway.catalog.modelEntries()
      expect(entries.find((entry) => entry.id === "zai/glm-5.4")?.name).toBe("智谱 GLM/Persisted GLM")
      expect(entries.some((entry) => entry.id.startsWith("deepseek/"))).toBe(false)
      expect(second.gateway.keys.verify({ authorization: `Bearer ${key}` }).ok).toBe(true)
    } finally {
      await second.gateway.close()
    }
  })
})
