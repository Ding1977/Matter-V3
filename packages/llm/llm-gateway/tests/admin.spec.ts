import { readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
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
      expect(healthBody.providers).toHaveLength(9)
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
      expect(overviewBody.providers).toHaveLength(9)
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
