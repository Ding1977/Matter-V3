/**
 * OpenCode plugin that discovers models from the local Matter model gateway
 * (`GET /v1/models`) and registers them under a single `matter-gateway`
 * provider using `@opencode/ai/providers/openai-compatible`.
 *
 * The virtual key is read from the environment (or plugin options) into
 * memory only; it is never written to config, storage, or logs.
 *
 * @module @matter/oc-model-gateway
 */

import { Plugin } from "@opencode/plugin"

/** Default gateway URL. */
export const DEFAULT_BASE_URL = "http://127.0.0.1:4320"
/** Default OpenCode provider id. */
export const DEFAULT_PROVIDER_ID = "matter-gateway"
/** Default environment variable holding the virtual key. */
export const DEFAULT_API_KEY_ENV = "MATTER_GATEWAY_KEY"
/** Default refresh interval in milliseconds (5 minutes). */
export const DEFAULT_REFRESH_MS = 5 * 60_000
/** Default request timeout in milliseconds. */
export const DEFAULT_TIMEOUT_MS = 10_000

/** One `/v1/models` entry consumed by the plugin. */
export interface GatewayModel {
  readonly id: string
  readonly name?: string
  readonly display_name?: string
  readonly provider?: string
  readonly model?: string
  readonly context_window?: number
  readonly contextWindow?: number
  readonly max_tokens?: number
  readonly maxTokens?: number
  readonly input?: readonly string[]
  readonly output?: readonly string[]
  readonly tools?: boolean
  readonly tool_call?: boolean
  readonly toolCall?: boolean
  /** Effort id → vendor wire value; the gateway resolves ids to wire values itself. */
  readonly reasoning_efforts?: Readonly<Record<string, string | null>>
  readonly reasoningEfforts?: Readonly<Record<string, string | null>>
}

/** Validated plugin options. */
export interface PluginConfig {
  readonly baseUrl: string
  readonly providerId: string
  readonly apiKeyEnv: string
  readonly refreshMs: number
  readonly timeoutMs: number
}

/** The subset of an OpenCode provider editor this plugin uses. */
export interface EditorLike {
  get(providerID: string): unknown
  add(input: { info: Record<string, unknown>; models: readonly Record<string, unknown>[] }): void
  update(providerID: string, update: (provider: Record<string, unknown>) => void): void
  readonly models: {
    set(providerID: string, models: readonly Record<string, unknown>[]): void
  }
}

/** Minimal provider domain shape needed by the plugin. */
export interface ProviderDomainLike {
  transform(callback: (editor: EditorLike) => void): Promise<{ dispose(): Promise<void> | void }>
  reload(): Promise<void>
}

/** Structural context accepted by {@link setupModelGateway}. */
export interface ModelGatewayContextLike {
  readonly options?: unknown
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly fetchImpl?: typeof fetch
  readonly provider: ProviderDomainLike
  readonly onWarn?: (message: string) => void
}

/** Handle returned by {@link setupModelGateway}. */
export interface ModelGatewayHandle {
  readonly models: () => readonly Record<string, unknown>[]
  refresh(): Promise<void>
  cleanup(): Promise<void>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

/** Read a gateway reasoning-effort map, rejecting malformed entries. */
function effortsOf(value: unknown): Readonly<Record<string, string | null>> | undefined {
  if (!isRecord(value)) return undefined
  const entries = Object.entries(value).filter(
    (entry): entry is [string, string | null] =>
      entry[0].trim() !== "" && (entry[1] === null || typeof entry[1] === "string"),
  )
  return entries.length === 0 ? undefined : Object.fromEntries(entries)
}

/**
 * Resolve plugin options and defaults.
 * @param raw - `ctx.options` passed by OpenCode.
 * @param env - environment map.
 */
export function parsePluginOptions(raw: unknown, env: Readonly<Record<string, string | undefined>> = process.env): PluginConfig & { readonly apiKey?: string } {
  const options = isRecord(raw) ? raw : {}
  const envBaseUrl = env.MATTER_GATEWAY_URL
  const baseUrlRaw = typeof options.baseUrl === "string" && options.baseUrl.trim() !== ""
    ? options.baseUrl.trim()
    : typeof envBaseUrl === "string" && envBaseUrl.trim() !== ""
      ? envBaseUrl.trim()
      : DEFAULT_BASE_URL
  const baseUrl = baseUrlRaw.replace(/\/+$/, "")
  const providerId = typeof options.providerId === "string" && options.providerId.trim() !== "" ? options.providerId.trim() : DEFAULT_PROVIDER_ID
  const apiKeyEnv = typeof options.apiKeyEnv === "string" && options.apiKeyEnv.trim() !== "" ? options.apiKeyEnv.trim() : DEFAULT_API_KEY_ENV
  const refreshMs = typeof options.refreshMs === "number" && Number.isFinite(options.refreshMs) && options.refreshMs >= 0 ? options.refreshMs : DEFAULT_REFRESH_MS
  const timeoutMs = typeof options.timeoutMs === "number" && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : DEFAULT_TIMEOUT_MS
  const apiKey = typeof options.apiKey === "string" && options.apiKey.trim() !== "" ? options.apiKey.trim() : undefined
  return { baseUrl, providerId, apiKeyEnv, refreshMs, timeoutMs, ...(apiKey === undefined ? {} : { apiKey }) }
}

/** Strip a known virtual key from any diagnostic text. */
function withoutSecret(message: string, secret: string | undefined): string {
  let out = message
  if (secret !== undefined && secret.length >= 6) out = out.split(secret).join("[redacted]")
  return out.replace(/vk-[a-f0-9]{8,}/g, "vk-[redacted]").replace(/Bearer\s+\S+/gi, "Bearer [redacted]")
}

/**
 * Fetch the visible model list from the gateway.
 * @param fetchImpl - fetch implementation.
 * @param baseUrl - gateway base URL.
 * @param apiKey - virtual key.
 * @param timeoutMs - request timeout.
 */
export async function fetchGatewayModels(
  fetchImpl: typeof fetch,
  baseUrl: string,
  apiKey: string,
  timeoutMs: number,
): Promise<GatewayModel[]> {
  const response = await fetchImpl(`${baseUrl}/v1/models`, {
    method: "GET",
    headers: { authorization: `Bearer ${apiKey}`, accept: "application/json" },
    signal: AbortSignal.timeout(timeoutMs),
  })
  if (!response.ok) throw new Error(`gateway /v1/models answered HTTP ${String(response.status)}`)
  const body = await response.json() as unknown
  if (!isRecord(body) || !Array.isArray(body.data)) throw new Error("gateway /v1/models returned an unexpected body")
  const models: GatewayModel[] = []
  for (const raw of body.data) {
    if (!isRecord(raw)) continue
    const id = typeof raw.id === "string" ? raw.id.trim() : ""
    if (id === "") continue
    const reasoningEfforts = effortsOf(raw.reasoning_efforts) ?? effortsOf(raw.reasoningEfforts)
    models.push({
      id,
      ...(typeof raw.name === "string" ? { name: raw.name } : {}),
      ...(typeof raw.display_name === "string" ? { display_name: raw.display_name } : {}),
      ...(typeof raw.provider === "string" ? { provider: raw.provider } : {}),
      ...(typeof raw.model === "string" ? { model: raw.model } : {}),
      ...(typeof raw.context_window === "number" ? { context_window: raw.context_window } : {}),
      ...(typeof raw.contextWindow === "number" ? { contextWindow: raw.contextWindow } : {}),
      ...(typeof raw.max_tokens === "number" ? { max_tokens: raw.max_tokens } : {}),
      ...(typeof raw.maxTokens === "number" ? { maxTokens: raw.maxTokens } : {}),
      ...(Array.isArray(raw.input) ? { input: raw.input.filter((item): item is string => typeof item === "string") } : {}),
      ...(Array.isArray(raw.output) ? { output: raw.output.filter((item): item is string => typeof item === "string") } : {}),
      ...(typeof raw.tools === "boolean"
        ? { tools: raw.tools }
        : typeof raw.tool_call === "boolean"
          ? { tools: raw.tool_call }
          : typeof raw.toolCall === "boolean"
            ? { tools: raw.toolCall }
            : {}),
      ...(reasoningEfforts === undefined ? {} : { reasoning_efforts: reasoningEfforts }),
    })
  }
  return models
}

function positiveInt(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : fallback
}

/**
 * Map gateway reasoning efforts to OpenCode variants. The gateway takes an
 * effort id in `reasoning_effort` and resolves it to the vendor wire value
 * itself, so every variant sends its id (for example `off`), never the wire
 * value (`none`).
 * @param model - gateway model entry.
 */
function variantsOf(model: GatewayModel): Record<string, unknown>[] {
  const efforts = model.reasoning_efforts ?? model.reasoningEfforts
  if (efforts === undefined) return []
  return Object.keys(efforts)
    .filter((id) => id.trim() !== "")
    .map((id) => ({ id, settings: { reasoningEffort: id } }))
}

/**
 * Map gateway entries into OpenCode `Model.Info` objects.
 * @param models - gateway model entries.
 * @param providerId - OpenCode provider id.
 */
export function toOpenCodeModels(models: readonly GatewayModel[], providerId: string): Record<string, unknown>[] {
  return models.map((model) => {
    const name = model.display_name ?? model.name ?? model.id
    const input = model.input !== undefined && model.input.length > 0 ? [...model.input] : ["text"]
    const output = model.output !== undefined && model.output.length > 0 ? [...model.output] : ["text"]
    return {
      id: model.id,
      modelID: model.id,
      providerID: providerId,
      name,
      capabilities: { tools: model.tools ?? true, input, output },
      variants: variantsOf(model),
      time: { released: 0 },
      cost: [],
      status: "active",
      enabled: true,
      limit: {
        context: positiveInt(model.context_window ?? model.contextWindow, 128_000),
        output: positiveInt(model.max_tokens ?? model.maxTokens, 8_192),
      },
    }
  })
}

function providerInfo(providerId: string, baseUrl: string, apiKey: string): Record<string, unknown> {
  return {
    id: providerId,
    name: "Matter Gateway",
    activation: "enabled",
    package: "@opencode/ai/providers/openai-compatible",
    settings: { baseURL: `${baseUrl}/v1`, apiKey },
  }
}

function applyProvider(editor: EditorLike, config: PluginConfig, models: readonly Record<string, unknown>[], apiKey: string): void {
  if (models.length === 0) return
  const info = providerInfo(config.providerId, config.baseUrl, apiKey)
  if (editor.get(config.providerId) !== undefined) {
    editor.update(config.providerId, (provider) => {
      provider.name = info.name as string
      provider.activation = info.activation as string
      provider.package = info.package as string
      const currentSettings = isRecord(provider.settings) ? provider.settings : {}
      provider.settings = { ...currentSettings, baseURL: `${config.baseUrl}/v1`, apiKey }
    })
    editor.models.set(config.providerId, models as never)
    return
  }
  editor.add({ info: info as never, models: models as never })
}

/**
 * Create the plugin runtime. Exported for tests; `setup` wires it to OpenCode.
 * @param context - provider domain, options, environment, fetch, and warning sink.
 */
export async function setupModelGateway(context: ModelGatewayContextLike): Promise<ModelGatewayHandle> {
  const env = context.env ?? process.env
  const fetchImpl = context.fetchImpl ?? fetch
  const warn = context.onWarn ?? ((message: string) => console.warn(`[model-gateway] ${message}`))
  const config = parsePluginOptions(context.options, env)
  let currentModels: readonly Record<string, unknown>[] = []
  let currentKey: string | undefined
  let signature = ""
  let warnedMissingKey = false
  let stopped = false
  let warnedInvalidUrl = false

  try {
    const parsed = new URL(config.baseUrl)
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("unsupported protocol")
  } catch {
    warn(`invalid gateway baseUrl ${JSON.stringify(config.baseUrl)}; plugin disabled`)
    warnedInvalidUrl = true
  }

  const readKey = (): string | undefined => {
    const fromOptions = config.apiKey
    if (fromOptions !== undefined) return fromOptions
    const fromEnv = env[config.apiKeyEnv]
    return typeof fromEnv === "string" && fromEnv.trim() !== "" ? fromEnv.trim() : undefined
  }

  const registration = warnedInvalidUrl
    ? { dispose: async (): Promise<void> => {} }
    : await context.provider.transform((editor) => {
        if (stopped || currentKey === undefined || currentModels.length === 0) return
        applyProvider(editor, config, currentModels, currentKey)
      })

  const refresh = async (): Promise<void> => {
    if (stopped || warnedInvalidUrl) return
    const key = readKey()
    if (key === undefined) {
      if (!warnedMissingKey) {
        warnedMissingKey = true
        warn(`virtual key is not set (${config.apiKeyEnv}); keeping ${String(currentModels.length)} cached model(s)`)
      }
      return
    }
    try {
      const discovered = await fetchGatewayModels(fetchImpl, config.baseUrl, key, config.timeoutMs)
      const mapped = toOpenCodeModels(discovered, config.providerId)
      const nextSignature = JSON.stringify({ baseUrl: config.baseUrl, providerId: config.providerId, models: mapped })
      if (nextSignature === signature && currentKey === key) return
      signature = nextSignature
      currentModels = mapped
      currentKey = key
      await context.provider.reload()
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      warn(`gateway refresh failed, keeping ${String(currentModels.length)} cached model(s): ${withoutSecret(message, key)}`)
    }
  }

  await refresh()
  const timer = config.refreshMs > 0
    ? setInterval(() => {
        void refresh()
      }, config.refreshMs)
    : undefined
  timer?.unref?.()

  return {
    models: () => currentModels,
    refresh,
    cleanup: async () => {
      stopped = true
      if (timer !== undefined) clearInterval(timer)
      await registration.dispose()
    },
  }
}

export default Plugin.define({
  id: "model-gateway",
  async setup(ctx) {
    const context = ctx as unknown as ModelGatewayContextLike
    const handle = await setupModelGateway({
      options: context.options,
      env: process.env,
      provider: context.provider,
    })
    return () => handle.cleanup()
  },
})
