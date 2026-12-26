/**
 * Smoke test for `@matter/llm-gateway`.
 *
 * Default mode runs an in-process offline smoke against a fake upstream.
 * `--live` (or MATTER_GATEWAY_SMOKE_LIVE=1) additionally starts an ephemeral
 * gateway from the host gateway.json (or defaults), refreshes real catalogs,
 * and sends one tiny streaming request per provider whose credential is ready.
 * Live mode only reads config/credential state and writes to a temporary data
 * directory; missing credentials skip affected providers without failing.
 */

import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  createGateway,
  defaultConfig,
  defaultDataDir,
  loadGatewayConfig,
  parseGatewayConfig,
  silentLogger,
  type GatewayConfig,
  type GatewayProviderId,
} from "../packages/llm/llm-gateway/src/index.ts"

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`smoke assertion failed: ${message}`)
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
}

function sseResponse(chunks: readonly string[]): Response {
  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
      controller.close()
    },
  })
  return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } })
}

async function offlineSmoke(): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "llm-gateway-smoke-"))
  const upstreamSse = [
    "data: {\"id\":\"smoke-1\",\"object\":\"chat.completion.chunk\",\"choices\":[{\"index\":0,\"delta\":{\"content\":\"ok\"},\"finish_reason\":null}]}\n\n",
    "data: {\"id\":\"smoke-1\",\"object\":\"chat.completion.chunk\",\"choices\":[{\"index\":0,\"delta\":{},\"finish_reason\":\"stop\"}],\"usage\":{\"prompt_tokens\":2,\"completion_tokens\":1}}\n\n",
    "data: [DONE]\n\n",
  ].join("")
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    if (url === "https://smoke.deepseek/v1/chat/completions") {
      const request = JSON.parse(String(init?.body ?? "{}")) as { stream?: boolean }
      if (request.stream === true) return sseResponse([upstreamSse])
      return jsonResponse(200, {
        id: "smoke-2",
        object: "chat.completion",
        created: 1,
        model: "deepseek-chat",
        choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 3, completion_tokens: 2 },
      })
    }
    throw new Error(`unexpected fetch ${url}`)
  }) as typeof fetch

  const config = parseGatewayConfig({
    version: 1,
    host: "127.0.0.1",
    port: 0,
    auth: "required",
    adminKeyEnv: "SMOKE_ADMIN_KEY",
    catalogRefreshIntervalMs: 0,
    providers: {
      "opencode-go": { enabled: false },
      commandcode: { enabled: false },
      zai: { enabled: false },
      minimax: { enabled: false },
      openrouter: { enabled: false },
      "qoder-agent": { enabled: false },
      "trae-agent": { enabled: false },
      "workbuddy-agent": { enabled: false },
      deepseek: { enabled: true, baseURL: "https://smoke.deepseek/v1", apiKeyEnv: ["SMOKE_DEEPSEEK_KEY"] },
    },
  })
  const adminKey = "smoke-admin-key"
  const gateway = createGateway({
    config,
    dataDir: dir,
    port: 0,
    host: "127.0.0.1",
    env: { SMOKE_ADMIN_KEY: adminKey, SMOKE_DEEPSEEK_KEY: "sk-smoke-secret" },
    useLocalCliCredentials: false,
    readKeychain: () => undefined,
    logger: silentLogger,
    fetchImpl,
  })
  try {
    const address = await gateway.listen()
    const health = await (await fetch(`${address.url}/healthz`)).json() as { ok: boolean; providers: { provider: string; credential: string }[] }
    assert(health.ok === true, "healthz ok")
    assert(health.providers.find((provider) => provider.provider === "deepseek")?.credential === "ready", "deepseek credential ready")
    const refreshed = await gateway.refreshCatalog({ force: true })
    assert(refreshed.find((result) => result.provider === "deepseek")?.ok === true, "deepseek catalog refresh")
    const issuedResponse = await fetch(`${address.url}/admin/keys`, {
      method: "POST",
      headers: { authorization: `Bearer ${adminKey}`, "content-type": "application/json" },
      body: JSON.stringify({ agent: "smoke", label: "offline", allow: ["*"] }),
    })
    assert(issuedResponse.status === 200, "key issue status")
    const issued = await issuedResponse.json() as { key: string; id: string }
    assert(/^vk-[0-9a-f]{32}$/.test(issued.key), "virtual key format")
    const models = await (await fetch(`${address.url}/v1/models`, { headers: { authorization: `Bearer ${issued.key}` } })).json() as { data: { id: string }[] }
    assert(models.data.some((entry) => entry.id === "deepseek/deepseek-chat"), "model list contains deepseek/deepseek-chat")
    assert((await fetch(`${address.url}/v1/models`)).status === 401, "models requires a virtual key")
    const streamResponse = await fetch(`${address.url}/v1/chat/completions`, {
      method: "POST",
      headers: { authorization: `Bearer ${issued.key}`, "content-type": "application/json" },
      body: JSON.stringify({ model: "deepseek/deepseek-chat", stream: true, messages: [{ role: "user", content: "smoke prompt" }] }),
    })
    assert(streamResponse.status === 200, "stream status")
    assert((await streamResponse.text()) === upstreamSse, "stream bytes passthrough")
    const nonStream = await fetch(`${address.url}/v1/chat/completions`, {
      method: "POST",
      headers: { authorization: `Bearer ${issued.key}`, "content-type": "application/json" },
      body: JSON.stringify({ model: "deepseek/deepseek-chat", messages: [{ role: "user", content: "smoke prompt" }] }),
    })
    assert(nonStream.status === 200, "non-stream status")
    assert(((await nonStream.json()) as { choices: { message: { content: string } }[] }).choices[0]?.message.content === "ok", "non-stream content")
    const usage = await (await fetch(`${address.url}/admin/usage?days=1`, { headers: { authorization: `Bearer ${adminKey}` } })).json() as { totals: { calls: number; ok: number }; byCode: Record<string, number> }
    assert(usage.totals.calls === 2, `usage calls (got ${String(usage.totals.calls)})`)
    assert(usage.totals.ok === 2, "usage ok count")
    assert(usage.byCode.ok === 2, "usage byCode ok")
    const rawUsage = readdirSync(dir)
      .filter((name) => name.startsWith("gateway-usage-"))
      .map((name) => readFileSync(join(dir, name), "utf8"))
      .join("\n")
    assert(!rawUsage.includes(issued.key), "usage log has no virtual key")
    assert(!rawUsage.includes("sk-smoke-secret"), "usage log has no provider key")
    assert(!rawUsage.includes("smoke prompt"), "usage log has no message content")
    console.log("offline smoke: OK (healthz, models, auth, SSE passthrough, non-stream, usage)")
  } finally {
    await gateway.close()
    rmSync(dir, { recursive: true, force: true })
  }
}

async function liveSmoke(): Promise<boolean> {
  const sourceDir = defaultDataDir(process.env)
  let config: GatewayConfig
  if (existsSync(join(sourceDir, "gateway.json"))) {
    config = loadGatewayConfig({ dataDir: sourceDir, createIfMissing: false }).config
  } else {
    config = parseGatewayConfig(defaultConfig())
  }
  const dir = mkdtempSync(join(tmpdir(), "llm-gateway-smoke-live-"))
  const gateway = createGateway({ config, dataDir: dir, port: 0, host: "127.0.0.1", logger: silentLogger })
  try {
    const address = await gateway.listen()
    await gateway.refreshCatalog({ force: true })
    const health = await gateway.preflight(true)
    const record = gateway.keys.issue({ agent: "smoke", label: "live", allow: ["*"] })
    const models = gateway.catalog.modelEntries({ record })
    const ready = [...new Set(models.map((entry) => entry.provider as GatewayProviderId))].filter((provider) => health.get(provider)?.status === "ready")
    if (ready.length === 0) {
      console.log("live smoke: skipped (no provider credential ready)")
      return true
    }
    let failed = 0
    for (const provider of ready) {
      const entry = models.find((candidate) => candidate.provider === provider)
      if (entry === undefined) continue
      const started = Date.now()
      try {
        const response = await fetch(`${address.url}/v1/chat/completions`, {
          method: "POST",
          headers: { authorization: `Bearer ${record.key}`, "content-type": "application/json" },
          body: JSON.stringify({ model: entry.id, stream: true, max_tokens: 8, messages: [{ role: "user", content: "Reply with OK." }] }),
          signal: AbortSignal.timeout(45_000),
        })
        const text = await response.text()
        const ok = response.status === 200 && text.includes("[DONE]")
        if (!ok) failed += 1
        console.log(`live smoke: ${provider} ${entry.id} status=${String(response.status)} ok=${String(ok)} ms=${String(Date.now() - started)}`)
      } catch (error) {
        failed += 1
        const message = error instanceof Error ? error.message : String(error)
        console.log(`live smoke: ${provider} ${entry.id} error=${message.split(record.key).join("[redacted]").slice(0, 120)}`)
      }
    }
    console.log(`live smoke: ${String(ready.length - failed)}/${String(ready.length)} providers ok`)
    return failed === 0
  } finally {
    await gateway.close()
    rmSync(dir, { recursive: true, force: true })
  }
}

async function run(): Promise<number> {
  const live = process.argv.includes("--live") || process.env.MATTER_GATEWAY_SMOKE_LIVE === "1"
  await offlineSmoke()
  if (!live) {
    console.log("live smoke: skipped (pass --live or set MATTER_GATEWAY_SMOKE_LIVE=1)")
    return 0
  }
  return (await liveSmoke()) ? 0 : 1
}

run().then((code) => {
  if (code !== 0) process.exitCode = code
}).catch((error: unknown) => {
  console.error(`smoke failed: ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
})
