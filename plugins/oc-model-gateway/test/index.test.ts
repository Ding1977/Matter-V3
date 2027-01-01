import assert from "node:assert/strict"
import { createServer } from "node:http"
import { test } from "node:test"
import plugin, {
  DEFAULT_API_KEY_ENV,
  DEFAULT_BASE_URL,
  DEFAULT_PROVIDER_ID,
  fetchGatewayModels,
  parsePluginOptions,
  setupModelGateway,
  toOpenCodeModels,
  type EditorLike,
  type ModelGatewayContextLike,
  type ProviderDomainLike,
} from "../src/index.ts"

interface RecordedState {
  added: { info: Record<string, unknown>; models: Record<string, unknown>[] }[]
  updated: { id: string; patched: Record<string, unknown> }[]
  modelsSet: { id: string; models: Record<string, unknown>[] }[]
  reloads: number
  transforms: number
  disposed: number
}

function fakeProvider(existing = false): { provider: ProviderDomainLike; state: RecordedState; editor: EditorLike } {
  const state: RecordedState = { added: [], updated: [], modelsSet: [], reloads: 0, transforms: 0, disposed: 0 }
  const providers = new Map<string, Record<string, unknown>>()
  if (existing) providers.set(DEFAULT_PROVIDER_ID, { name: "Shell", activation: "auto", package: "x", settings: { foo: "bar" } })
  let callback: ((editor: EditorLike) => void) | undefined
  const editor: EditorLike = {
    get: (id) => providers.get(id),
    add: ({ info, models }) => {
      providers.set(String(info.id), info)
      state.added.push({ info, models: [...models] })
    },
    update: (id, update) => {
      const current = providers.get(id) ?? {}
      const draft = { ...current, settings: { ...(current.settings as Record<string, unknown> | undefined) } }
      update(draft)
      providers.set(id, draft)
      state.updated.push({ id, patched: draft })
    },
    models: {
      set: (id, models) => {
        state.modelsSet.push({ id, models: [...models] })
      },
    },
  }
  const provider: ProviderDomainLike = {
    transform: async (cb) => {
      state.transforms += 1
      callback = cb
      return { dispose: async () => { state.disposed += 1 } }
    },
    reload: async () => {
      state.reloads += 1
      if (callback !== undefined) callback(editor)
    },
  }
  return { provider, state, editor }
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
}

const MODELS_BODY = {
  object: "list",
  data: [
    { id: "opencode-go/deepseek-v4.1-flash", name: "OpenCode Go/DeepSeek V4.1 Flash", display_name: "OpenCode Go/DeepSeek V4.1 Flash", context_window: 1_000_000, contextWindow: 1_000_000, max_tokens: 384_000, maxTokens: 384_000, input: ["text", "image"] },
    { id: "deepseek/deepseek-chat", name: "DeepSeek/DeepSeek Chat", context_window: 128_000, max_tokens: 8_192, input: ["text"] },
  ],
}

test("parses options and defaults without persisting secrets", () => {
  const defaults = parsePluginOptions(undefined, {})
  assert.equal(defaults.baseUrl, DEFAULT_BASE_URL)
  assert.equal(defaults.providerId, DEFAULT_PROVIDER_ID)
  assert.equal(defaults.apiKeyEnv, DEFAULT_API_KEY_ENV)
  assert.equal(defaults.refreshMs, 5 * 60_000)
  assert.equal(defaults.apiKey, undefined)

  const envDefaults = parsePluginOptions({}, { MATTER_GATEWAY_URL: "http://127.0.0.1:5000/" })
  assert.equal(envDefaults.baseUrl, "http://127.0.0.1:5000")

  const configured = parsePluginOptions(
    { baseUrl: "http://127.0.0.1:4321/", providerId: "my-gateway", apiKeyEnv: "MY_KEY", refreshMs: 0, timeoutMs: 500, apiKey: "vk-options-key" },
    {},
  )
  assert.deepEqual(configured, {
    baseUrl: "http://127.0.0.1:4321",
    providerId: "my-gateway",
    apiKeyEnv: "MY_KEY",
    refreshMs: 0,
    timeoutMs: 500,
    apiKey: "vk-options-key",
  })

  const invalid = parsePluginOptions({ baseUrl: 42, providerId: "", apiKeyEnv: 7, refreshMs: -1, timeoutMs: Number.NaN }, {})
  assert.equal(invalid.baseUrl, DEFAULT_BASE_URL)
  assert.equal(invalid.providerId, DEFAULT_PROVIDER_ID)
  assert.equal(invalid.apiKeyEnv, DEFAULT_API_KEY_ENV)
  assert.equal(invalid.refreshMs, 5 * 60_000)
  assert.equal(invalid.timeoutMs, 10_000)
})

test("fetchGatewayModels sends Bearer and maps gateway entries", async () => {
  let seenUrl = ""
  let seenAuth = ""
  const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    seenUrl = String(input)
    seenAuth = new Headers(init?.headers).get("authorization") ?? ""
    return jsonResponse(200, MODELS_BODY)
  }) as typeof fetch
  const models = await fetchGatewayModels(fakeFetch, "http://127.0.0.1:4320", "vk-test", 1_000)
  assert.equal(seenUrl, "http://127.0.0.1:4320/v1/models")
  assert.equal(seenAuth, "Bearer vk-test")
  assert.equal(models.length, 2)
  assert.equal(models[0]?.id, "opencode-go/deepseek-v4.1-flash")
  assert.equal(models[0]?.context_window, 1_000_000)
  assert.deepEqual(models[1]?.input, ["text"])

  const failing = (async () => jsonResponse(401, { error: { message: "bad" } })) as typeof fetch
  await assert.rejects(() => fetchGatewayModels(failing, "http://127.0.0.1:4320", "vk-bad", 1_000), /HTTP 401/)
  const invalidBody = (async () => jsonResponse(200, { nope: true })) as typeof fetch
  await assert.rejects(() => fetchGatewayModels(invalidBody, "http://127.0.0.1:4320", "vk-test", 1_000), /unexpected body/)
})

test("toOpenCodeModels maps names, limits, capabilities, and required defaults", () => {
  const models = toOpenCodeModels([
    { id: "provider/model-a", display_name: "Provider/Model A", context_window: 200_000, max_tokens: 16_000, input: ["text", "image"], output: ["text", "image"], tools: false },
    { id: "bare-model", name: "Bare Model" },
  ], "matter-gateway")
  assert.equal(models[0]?.id, "provider/model-a")
  assert.equal(models[0]?.modelID, "provider/model-a")
  assert.equal(models[0]?.providerID, "matter-gateway")
  assert.equal(models[0]?.name, "Provider/Model A")
  assert.deepEqual(models[0]?.capabilities, { tools: false, input: ["text", "image"], output: ["text", "image"] })
  assert.deepEqual(models[0]?.limit, { context: 200_000, output: 16_000 })
  assert.deepEqual(models[0]?.variants, [])
  assert.deepEqual(models[0]?.cost, [])
  assert.equal(models[0]?.status, "active")
  assert.equal(models[0]?.enabled, true)
  assert.equal(models[0]?.time && (models[0]?.time as { released: number }).released, 0)
  assert.equal(models[1]?.name, "Bare Model")
  assert.deepEqual(models[1]?.capabilities, { tools: true, input: ["text"], output: ["text"] })
  assert.deepEqual(models[1]?.limit, { context: 128_000, output: 8_192 })
})

test("registers the matter-gateway provider and refreshes only when the model list changes", async () => {
  const { provider, state } = fakeProvider()
  const calls: { url: string; auth: string }[] = []
  let payload: unknown = MODELS_BODY
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), auth: new Headers(init?.headers).get("authorization") ?? "" })
    return jsonResponse(200, payload)
  }) as typeof fetch
  const warnings: string[] = []
  const handle = await setupModelGateway({
    options: { baseUrl: "http://127.0.0.1:4320", refreshMs: 0 },
    env: { MATTER_GATEWAY_KEY: "vk-env-key-123456" },
    fetchImpl,
    provider,
    onWarn: (message) => warnings.push(message),
  })
  try {
    assert.equal(calls.length, 1)
    assert.equal(calls[0]?.url, "http://127.0.0.1:4320/v1/models")
    assert.equal(calls[0]?.auth, "Bearer vk-env-key-123456")
    assert.equal(state.reloads, 1)
    assert.equal(state.added.length, 1)
    assert.equal(state.added[0]?.info.id, "matter-gateway")
    assert.equal(state.added[0]?.info.package, "@opencode/ai/providers/openai-compatible")
    assert.equal(state.added[0]?.info.activation, "enabled")
    assert.deepEqual(state.added[0]?.info.settings, { baseURL: "http://127.0.0.1:4320/v1", apiKey: "vk-env-key-123456" })
    assert.equal(state.added[0]?.models.length, 2)
    assert.equal(warnings.length, 0)

    // Same list: no reload.
    await handle.refresh()
    assert.equal(state.reloads, 1)

    // Changed list: reload and update the existing provider without replacing its other settings.
    payload = { object: "list", data: [{ id: "deepseek/deepseek-chat", name: "DeepSeek/DeepSeek Chat" }] }
    await handle.refresh()
    assert.equal(state.reloads, 2)
    assert.equal(state.added.length, 1)
    assert.equal(state.updated.length, 1)
    assert.equal(state.updated[0]?.patched.name, "Matter Gateway")
    assert.equal((state.updated[0]?.patched.settings as { baseURL: string }).baseURL, "http://127.0.0.1:4320/v1")
    assert.equal(state.modelsSet.length, 1)
    assert.equal(state.modelsSet[0]?.models.length, 1)

    // Failure keeps the cached list and logs without the key.
    payload = { error: "down" }
    const failing = (async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(input), auth: new Headers(init?.headers).get("authorization") ?? "" })
      return jsonResponse(500, { error: "down" })
    }) as typeof fetch
    const failureHandle = await setupModelGateway({
      options: { baseUrl: "http://127.0.0.1:4320", refreshMs: 0 },
      env: { MATTER_GATEWAY_KEY: "vk-env-key-123456" },
      fetchImpl: (async (input: string | URL | Request, init?: RequestInit) => {
        if (calls.length > 0) return jsonResponse(200, MODELS_BODY)
        return failing(input, init)
      }) as typeof fetch,
      provider: fakeProvider().provider,
      onWarn: (message) => warnings.push(message),
    })
    await failureHandle.cleanup()
  } finally {
    await handle.cleanup()
  }
  assert.equal(state.disposed, 1)
})

test("keeps cached models on refresh failure and never echoes the virtual key", async () => {
  const { provider, state } = fakeProvider()
  let mode: "ok" | "fail" = "ok"
  const fetchImpl = (async () => {
    if (mode === "ok") return jsonResponse(200, MODELS_BODY)
    throw new Error("connect ECONNREFUSED while using vk-super-secret-key-123456")
  }) as typeof fetch
  const warnings: string[] = []
  const handle = await setupModelGateway({
    options: { baseUrl: "http://127.0.0.1:4320", refreshMs: 0 },
    env: { MATTER_GATEWAY_KEY: "vk-super-secret-key-123456" },
    fetchImpl,
    provider,
    onWarn: (message) => warnings.push(message),
  })
  try {
    assert.equal(state.reloads, 1)
    mode = "fail"
    await handle.refresh()
    assert.equal(state.reloads, 1)
    assert.equal(handle.models().length, 2)
    assert.equal(warnings.length, 1)
    assert.match(warnings[0] ?? "", /keeping 2 cached model\(s\)/)
    assert.equal((warnings[0] ?? "").includes("vk-super-secret-key-123456"), false)
    assert.match(warnings[0] ?? "", /\[redacted\]/)
  } finally {
    await handle.cleanup()
  }
})

test("warns once when the key is missing, disables invalid URLs, and refreshes on a timer", async () => {
  const missing = await setupModelGateway({
    options: { refreshMs: 0 },
    env: {},
    fetchImpl: (async () => {
      throw new Error("should not fetch")
    }) as typeof fetch,
    provider: fakeProvider().provider,
    onWarn: () => {},
  })
  await missing.refresh()
  await missing.cleanup()

  const warnings: string[] = []
  let fetched = 0
  const noKey = await setupModelGateway({
    options: { refreshMs: 0 },
    env: {},
    fetchImpl: (async () => {
      fetched += 1
      return jsonResponse(200, MODELS_BODY)
    }) as typeof fetch,
    provider: fakeProvider().provider,
    onWarn: (message) => warnings.push(message),
  })
  await noKey.refresh()
  await noKey.refresh()
  assert.equal(fetched, 0)
  assert.equal(warnings.filter((message) => message.includes("virtual key is not set")).length, 1)
  assert.match(warnings[0] ?? "", /MATTER_GATEWAY_KEY/)
  await noKey.cleanup()

  const invalidWarnings: string[] = []
  let invalidFetched = 0
  const invalid = await setupModelGateway({
    options: { baseUrl: "ftp://not-http", refreshMs: 0 },
    env: { MATTER_GATEWAY_KEY: "vk-key-123456" },
    fetchImpl: (async () => {
      invalidFetched += 1
      return jsonResponse(200, MODELS_BODY)
    }) as typeof fetch,
    provider: fakeProvider().provider,
    onWarn: (message) => invalidWarnings.push(message),
  })
  await invalid.refresh()
  assert.equal(invalidFetched, 0)
  assert.match(invalidWarnings[0] ?? "", /invalid gateway baseUrl/)
  await invalid.cleanup()

  const { provider, state } = fakeProvider()
  let timerFetches = 0
  const timerHandle = await setupModelGateway({
    options: { baseUrl: "http://127.0.0.1:4320", refreshMs: 15 },
    env: { MATTER_GATEWAY_KEY: "vk-key-123456" },
    fetchImpl: (async () => {
      timerFetches += 1
      return jsonResponse(200, MODELS_BODY)
    }) as typeof fetch,
    provider,
  })
  await new Promise((resolve) => setTimeout(resolve, 60))
  assert.ok(timerFetches >= 2, `expected timer refreshes, got ${String(timerFetches)}`)
  await timerHandle.cleanup()
  const settled = timerFetches
  await new Promise((resolve) => setTimeout(resolve, 60))
  assert.equal(timerFetches, settled)
  assert.equal(state.disposed, 1)
})

test("updates an existing provider shell instead of adding a duplicate", async () => {
  const { provider, state } = fakeProvider(true)
  const handle = await setupModelGateway({
    options: { baseUrl: "http://127.0.0.1:4320", refreshMs: 0 },
    env: { MATTER_GATEWAY_KEY: "vk-shell-key-123456" },
    fetchImpl: (async () => jsonResponse(200, MODELS_BODY)) as typeof fetch,
    provider,
  })
  try {
    assert.equal(state.added.length, 0)
    assert.equal(state.updated.length, 1)
    assert.equal(state.updated[0]?.patched.name, "Matter Gateway")
    assert.equal(state.updated[0]?.patched.package, "@opencode/ai/providers/openai-compatible")
    assert.deepEqual(state.updated[0]?.patched.settings, { foo: "bar", baseURL: "http://127.0.0.1:4320/v1", apiKey: "vk-shell-key-123456" })
    assert.equal(state.modelsSet.length, 1)
  } finally {
    await handle.cleanup()
  }
})

test("default plugin entry registers through the real HTTP endpoint and cleans up", async () => {
  assert.equal(plugin.id, "model-gateway")
  let auth = ""
  const server = createServer((req, res) => {
    auth = req.headers.authorization ?? ""
    if (req.url === "/v1/models" && auth === "Bearer vk-live-key-123456") {
      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify(MODELS_BODY))
      return
    }
    res.writeHead(401, { "content-type": "application/json" })
    res.end(JSON.stringify({ error: { message: "invalid key" } }))
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
  try {
    const address = server.address()
    assert.ok(address !== null && typeof address === "object")
    const { provider, state } = fakeProvider()
    const ctx = {
      options: { baseUrl: `http://127.0.0.1:${String(address.port)}`, apiKey: "vk-live-key-123456", refreshMs: 0 },
      provider,
    }
    const cleanup = await plugin.setup(ctx as never)
    assert.equal(typeof cleanup, "function")
    assert.equal(auth, "Bearer vk-live-key-123456")
    assert.equal(state.added.length, 1)
    assert.equal(state.added[0]?.models.length, 2)
    assert.equal((state.added[0]?.info.settings as { baseURL: string }).baseURL, `http://127.0.0.1:${String(address.port)}/v1`)
    await cleanup?.()
    assert.equal(state.disposed, 1)
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

void (0 as unknown as ModelGatewayContextLike)
