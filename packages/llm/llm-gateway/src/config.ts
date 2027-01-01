/**
 * gateway.json schema, defaults, loopback host rules, and validation.
 * Configuration errors fail fast with a readable message; secrets are
 * references (`apiKeyEnv`, `keychain`) rather than values.
 *
 * @module @matter/llm-gateway/config
 */

import { existsSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { writeJsonAtomic } from "./atomic.ts"
import { parsePricingConfig, type GatewayPricingConfig } from "./pricing.ts"

/** Gateway package version reported by `/healthz`. */
export const GATEWAY_VERSION = "0.1.0"
/** Anthropic protocol version header for MiniMax. */
export const DEFAULT_ANTHROPIC_VERSION = "2023-06-01"
/** Default listen host. */
export const DEFAULT_HOST = "127.0.0.1"
/** Default listen port. */
export const DEFAULT_PORT = 4320
/** Default refresh cadence (15 minutes). */
export const DEFAULT_REFRESH_INTERVAL_MS = 15 * 60_000
/** Default one-shot timeout for catalog/credential reads. */
export const DEFAULT_UPSTREAM_TIMEOUT_MS = 15_000
/** Default admin key environment variable. */
export const DEFAULT_ADMIN_KEY_ENV = "MATTER_GATEWAY_ADMIN_KEY"
/** Environment variable overriding the default data directory. */
export const GATEWAY_HOME_ENV = "MATTER_GATEWAY_HOME"

/** Standard OpenAI-compatible providers. */
export const OPENAI_PROVIDER_IDS = [
  "opencode-go",
  "commandcode",
  "zai",
  "deepseek",
  "openrouter",
  "vercel",
  "amr",
  "gemini",
] as const

/** Standard providers needing Anthropic to OpenAI conversion. */
export const ANTHROPIC_PROVIDER_IDS = ["minimax"] as const

/** Private subscription agent routes backed by `@matter/llm-agent-*`. */
export const PRIVATE_PROVIDER_IDS = ["qoder-agent", "trae-agent", "workbuddy-agent"] as const

/** Every provider the gateway knows. */
export const GATEWAY_PROVIDER_IDS = [
  ...OPENAI_PROVIDER_IDS,
  ...ANTHROPIC_PROVIDER_IDS,
  ...PRIVATE_PROVIDER_IDS,
] as const

/** One known provider id. */
export type GatewayProviderId = (typeof GATEWAY_PROVIDER_IDS)[number]

/** One private agent route id. */
export type PrivateProviderId = (typeof PRIVATE_PROVIDER_IDS)[number]

/** Dispatch protocol family. */
export type ProviderKind = "openai" | "anthropic" | "agent"

/** Human-readable provider labels. */
export const PROVIDER_LABELS: Readonly<Record<GatewayProviderId, string>> = {
  "opencode-go": "OpenCode Go",
  commandcode: "Command Code",
  zai: "智谱 GLM",
  minimax: "MiniMax",
  deepseek: "DeepSeek",
  openrouter: "OpenRouter",
  vercel: "Vercel AI Gateway",
  amr: "AMR",
  gemini: "Gemini",
  "qoder-agent": "Qoder",
  "trae-agent": "Trae CN",
  "workbuddy-agent": "WorkBuddy",
}

/** Optional macOS Keychain reference. */
export interface KeychainConfig {
  /** Keychain service name; defaults to `matter-llm-gateway`. */
  readonly service?: string
  /** Keychain account name; defaults to the first apiKeyEnv name. */
  readonly account?: string
}

/** Supported input modality names. */
export type InputModality = "text" | "image" | "audio" | "video" | "file"

/** One static manual model entry in gateway.json. */
export interface ManualModelConfig {
  readonly id: string
  readonly name?: string
  readonly displayName?: string
  readonly contextWindow?: number
  readonly maxTokens?: number
  readonly input?: readonly InputModality[]
  readonly reasoningEfforts?: Readonly<Record<string, string | null>> | readonly string[]
  readonly cost?: {
    readonly input: number
    readonly output: number
    readonly cacheRead?: number
    readonly cacheWrite?: number
    readonly currency: string
  }
}

/** Per-provider configuration. */
export interface ProviderConfig {
  /** Whether the provider is offered. Admin changes persist in the catalog store. */
  readonly enabled: boolean
  /** Upstream API root. */
  readonly baseURL?: string
  /** Ordered environment variables holding the API key. */
  readonly apiKeyEnv?: readonly string[]
  /** Optional macOS Keychain reference. */
  readonly keychain?: KeychainConfig
  /** Extra request headers for standard passthrough. */
  readonly headers?: Readonly<Record<string, string>>
  /** Manual static model overrides for standard providers. */
  readonly models?: readonly ManualModelConfig[]
  /** Optional local credential file (Command Code auth.json). */
  readonly authFile?: string
  /** Qoder CLI config directory. */
  readonly configDir?: string
  /** Trae home directory. */
  readonly home?: string
  /** Trae state.vscdb path. */
  readonly stateDbPath?: string
  /** WorkBuddy catalog cache directory. */
  readonly cacheDir?: string
  /** Qoder region. */
  readonly region?: "cn" | "global"
  /** WorkBuddy outbound instruction rewrite; defaults to on. */
  readonly rewriteProductName?: boolean
  /** Agent upstream timeout override in milliseconds. */
  readonly timeoutMs?: number
}

/** Validated gateway configuration. */
export interface GatewayConfig {
  readonly version: 1
  readonly host: string
  readonly port: number
  readonly auth: "required"
  readonly adminKeyEnv: string
  readonly adminKey?: string
  readonly catalogRefreshIntervalMs: number
  readonly upstreamTimeoutMs: number
  /** Optional price books and FX rate for per-call cost estimates. */
  readonly pricing?: GatewayPricingConfig
  readonly providers: Readonly<Record<GatewayProviderId, ProviderConfig>>
}

/** Configuration validation failure. */
export class GatewayConfigError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "GatewayConfigError"
  }
}

/** Default provider declarations. No secret values are present. */
const DEFAULT_PROVIDERS: Readonly<Record<GatewayProviderId, Omit<ProviderConfig, "enabled">>> = {
  "opencode-go": {
    baseURL: "https://opencode.ai/inference/go/openai/v1",
    apiKeyEnv: ["OPENCODE_GO_API_KEY"],
  },
  commandcode: {
    baseURL: "https://api.commandcode.ai/provider/v1",
    apiKeyEnv: ["COMMAND_CODE_API_KEY", "COMMANDCODE_API_KEY"],
  },
  zai: {
    baseURL: "https://open.bigmodel.cn/api/coding/paas/v4",
    apiKeyEnv: ["ZAI_CODING_CN_API_KEY", "ZAI_API_KEY"],
  },
  minimax: {
    baseURL: "https://api.minimaxi.com/anthropic",
    apiKeyEnv: ["MINIMAX_TOKEN_PLAN_CN_API_KEY", "MINIMAX_CN_API_KEY", "MINIMAX_API_KEY"],
  },
  deepseek: {
    baseURL: "https://api.deepseek.com/v1",
    apiKeyEnv: ["DEEPSEEK_API_KEY"],
  },
  openrouter: {
    baseURL: "https://openrouter.ai/api/v1",
    apiKeyEnv: ["OPENROUTER_API_KEY"],
  },
  vercel: {
    baseURL: "https://ai-gateway.vercel.sh/v1",
    apiKeyEnv: ["AI_GATEWAY_API_KEY"],
  },
  amr: {
    baseURL: "https://amr-link.open-design.ai/v1",
    apiKeyEnv: ["AMR_API_KEY"],
  },
  gemini: {
    baseURL: "https://generativelanguage.googleapis.com/v1beta/openai",
    apiKeyEnv: ["GEMINI_API_KEY", "GOOGLE_API_KEY"],
  },
  "qoder-agent": {},
  "trae-agent": {},
  "workbuddy-agent": {
    apiKeyEnv: ["CODEBUDDY_API_KEY", "WORKBUDDY_API_KEY"],
  },
}

/** Dispatch family of one provider. */
export function providerKind(provider: GatewayProviderId): ProviderKind {
  if ((PRIVATE_PROVIDER_IDS as readonly string[]).includes(provider)) return "agent"
  if ((ANTHROPIC_PROVIDER_IDS as readonly string[]).includes(provider)) return "anthropic"
  return "openai"
}

/** Whether a value names a known provider. */
export function isGatewayProviderId(value: unknown): value is GatewayProviderId {
  return typeof value === "string" && (GATEWAY_PROVIDER_IDS as readonly string[]).includes(value)
}

/** Default data directory (`MATTER_GATEWAY_HOME` or `~/.matter-llm-gateway`). */
export function defaultDataDir(env: Readonly<Record<string, string | undefined>> = process.env, home: string = homedir()): string {
  const override = env[GATEWAY_HOME_ENV]
  if (override !== undefined && override.trim() !== "") return override
  return join(home, ".matter-llm-gateway")
}

/** Build a fresh default configuration. */
export function defaultConfig(): GatewayConfig {
  const providers = {} as Record<GatewayProviderId, ProviderConfig>
  for (const id of GATEWAY_PROVIDER_IDS) {
    providers[id] = { enabled: true, ...DEFAULT_PROVIDERS[id] }
  }
  return {
    version: 1,
    host: DEFAULT_HOST,
    port: DEFAULT_PORT,
    auth: "required",
    adminKeyEnv: DEFAULT_ADMIN_KEY_ENV,
    catalogRefreshIntervalMs: DEFAULT_REFRESH_INTERVAL_MS,
    upstreamTimeoutMs: DEFAULT_UPSTREAM_TIMEOUT_MS,
    providers,
  }
}

/**
 * Reject wildcard and non-loopback bind addresses. The gateway is a local
 * service; a concrete loopback host is the only allowed bind target.
 * @param host - requested bind host.
 */
export function assertLoopbackHost(host: unknown): string {
  if (typeof host !== "string" || host.trim() === "") {
    throw new GatewayConfigError("gateway host must be a non-empty loopback address (127.0.0.1, ::1, or localhost)")
  }
  const value = host.trim()
  if (value === "127.0.0.1" || value === "::1" || value === "localhost") return value
  if (value === "0.0.0.0" || value === "::" || value === "*") {
    throw new GatewayConfigError(`gateway host ${JSON.stringify(value)} is a wildcard address; bind 127.0.0.1 only`)
  }
  throw new GatewayConfigError(`gateway host ${JSON.stringify(value)} is not loopback; bind 127.0.0.1 only`)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function optionalString(record: Record<string, unknown>, key: string, label: string): string | undefined {
  const value = record[key]
  if (value === undefined) return undefined
  if (typeof value !== "string" || value.trim() === "") throw new GatewayConfigError(`${label}.${key} must be a non-empty string`)
  return value
}

function optionalBoolean(record: Record<string, unknown>, key: string, label: string): boolean | undefined {
  const value = record[key]
  if (value === undefined) return undefined
  if (typeof value !== "boolean") throw new GatewayConfigError(`${label}.${key} must be a boolean`)
  return value
}

function positiveNumber(record: Record<string, unknown>, key: string, label: string, integer: boolean): number | undefined {
  const value = record[key]
  if (value === undefined) return undefined
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0 || (integer && !Number.isInteger(value))) {
    throw new GatewayConfigError(`${label}.${key} must be a positive ${integer ? "integer" : "number"}`)
  }
  return value
}

function parseUrl(value: string, label: string): string {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new GatewayConfigError(`${label} must be a valid URL`)
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new GatewayConfigError(`${label} must use http or https`)
  return value.replace(/\/+$/, "")
}

function parseApiKeyEnv(value: unknown, label: string): readonly string[] | undefined {
  if (value === undefined) return undefined
  const list = typeof value === "string" ? [value] : value
  if (!Array.isArray(list) || list.length === 0 || list.some((item) => typeof item !== "string" || item.trim() === "")) {
    throw new GatewayConfigError(`${label}.apiKeyEnv must be a non-empty environment variable name or a non-empty array of names`)
  }
  return list.map((item) => (item as string).trim())
}

const PROVIDER_FIELDS = new Set([
  "enabled",
  "baseURL",
  "apiKeyEnv",
  "keychain",
  "headers",
  "models",
  "authFile",
  "configDir",
  "home",
  "stateDbPath",
  "cacheDir",
  "region",
  "rewriteProductName",
  "timeoutMs",
])

function parseKeychain(value: unknown, label: string): KeychainConfig | undefined {
  if (value === undefined) return undefined
  if (!isRecord(value)) throw new GatewayConfigError(`${label}.keychain must be an object`)
  for (const key of Object.keys(value)) {
    if (key !== "service" && key !== "account") throw new GatewayConfigError(`${label}.keychain has unknown field ${key}`)
  }
  const service = optionalString(value, "service", `${label}.keychain`)
  const account = optionalString(value, "account", `${label}.keychain`)
  return { ...(service === undefined ? {} : { service }), ...(account === undefined ? {} : { account }) }
}

function parseCost(value: unknown, label: string): NonNullable<ManualModelConfig["cost"]> {
  if (!isRecord(value)) throw new GatewayConfigError(`${label}.cost must be an object`)
  const input = value.input
  const output = value.output
  if (typeof input !== "number" || !Number.isFinite(input) || input < 0) throw new GatewayConfigError(`${label}.cost.input must be a non-negative number`)
  if (typeof output !== "number" || !Number.isFinite(output) || output < 0) throw new GatewayConfigError(`${label}.cost.output must be a non-negative number`)
  const readNumber = (key: "cacheRead" | "cacheWrite"): number | undefined => {
    const raw = value[key]
    if (raw === undefined) return undefined
    if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0) throw new GatewayConfigError(`${label}.cost.${key} must be a non-negative number`)
    return raw
  }
  const cacheRead = readNumber("cacheRead")
  const cacheWrite = readNumber("cacheWrite")
  const currency = value.currency
  if (typeof currency !== "string" || currency.trim() === "") throw new GatewayConfigError(`${label}.cost.currency must be a non-empty string`)
  return {
    input,
    output,
    ...(cacheRead === undefined ? {} : { cacheRead }),
    ...(cacheWrite === undefined ? {} : { cacheWrite }),
    currency,
  }
}

const MODALITIES = new Set(["text", "image", "audio", "video", "file"])

function parseManualModels(value: unknown, label: string): readonly ManualModelConfig[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) throw new GatewayConfigError(`${label}.models must be an array`)
  const out: ManualModelConfig[] = []
  const ids = new Set<string>()
  for (const [index, raw] of value.entries()) {
    const at = `${label}.models[${String(index)}]`
    if (!isRecord(raw)) throw new GatewayConfigError(`${at} must be an object`)
    for (const key of Object.keys(raw)) {
      if (!["id", "name", "displayName", "contextWindow", "maxTokens", "input", "reasoningEfforts", "cost"].includes(key)) {
        throw new GatewayConfigError(`${at} has unknown field ${key}`)
      }
    }
    const id = raw.id
    if (typeof id !== "string" || id.trim() === "" || id !== id.trim() || /\s/.test(id)) throw new GatewayConfigError(`${at}.id must be a non-empty string without whitespace`)
    if (ids.has(id)) throw new GatewayConfigError(`${label}.models has duplicate id ${JSON.stringify(id)}`)
    ids.add(id)
    const name = optionalString(raw, "name", at)
    const displayName = optionalString(raw, "displayName", at)
    const contextWindow = positiveNumber(raw, "contextWindow", at, true)
    const maxTokens = positiveNumber(raw, "maxTokens", at, true)
    let input: readonly InputModality[] | undefined
    if (raw.input !== undefined) {
      if (!Array.isArray(raw.input) || raw.input.length === 0 || raw.input.some((item) => typeof item !== "string" || !MODALITIES.has(item))) {
        throw new GatewayConfigError(`${at}.input must be a non-empty array of known modalities`)
      }
      input = raw.input as readonly InputModality[]
    }
    let reasoningEfforts: ManualModelConfig["reasoningEfforts"]
    if (raw.reasoningEfforts !== undefined) {
      if (Array.isArray(raw.reasoningEfforts)) {
        if (raw.reasoningEfforts.some((item) => typeof item !== "string" || item.trim() === "")) {
          throw new GatewayConfigError(`${at}.reasoningEfforts must contain non-empty strings`)
        }
        reasoningEfforts = raw.reasoningEfforts as readonly string[]
      } else if (isRecord(raw.reasoningEfforts)) {
        const efforts: Record<string, string | null> = {}
        for (const [level, wire] of Object.entries(raw.reasoningEfforts)) {
          if (level.trim() === "" || (wire !== null && typeof wire !== "string")) {
            throw new GatewayConfigError(`${at}.reasoningEfforts must map a level to a wire string or null`)
          }
          efforts[level] = wire
        }
        reasoningEfforts = efforts
      } else {
        throw new GatewayConfigError(`${at}.reasoningEfforts must be an array or object`)
      }
    }
    const cost = raw.cost === undefined ? undefined : parseCost(raw.cost, at)
    out.push({
      id,
      ...(name === undefined ? {} : { name }),
      ...(displayName === undefined ? {} : { displayName }),
      ...(contextWindow === undefined ? {} : { contextWindow }),
      ...(maxTokens === undefined ? {} : { maxTokens }),
      ...(input === undefined ? {} : { input }),
      ...(reasoningEfforts === undefined ? {} : { reasoningEfforts }),
      ...(cost === undefined ? {} : { cost }),
    })
  }
  return out
}

function parseProvider(id: GatewayProviderId, raw: unknown): ProviderConfig {
  const label = `providers.${id}`
  if (raw === undefined) return { enabled: true, ...DEFAULT_PROVIDERS[id] }
  if (!isRecord(raw)) throw new GatewayConfigError(`${label} must be an object`)
  if (raw.apiKey !== undefined || raw.api_key !== undefined) {
    throw new GatewayConfigError(`${label} must not contain a plaintext apiKey; use apiKeyEnv, keychain, or credentials.json`)
  }
  for (const key of Object.keys(raw)) {
    if (!PROVIDER_FIELDS.has(key)) throw new GatewayConfigError(`${label} has unknown field ${key}`)
  }
  const enabled = optionalBoolean(raw, "enabled", label)
  const baseURL = optionalString(raw, "baseURL", label)
  if (baseURL !== undefined) parseUrl(baseURL, `${label}.baseURL`)
  const apiKeyEnv = parseApiKeyEnv(raw.apiKeyEnv, label)
  const keychain = parseKeychain(raw.keychain, label)
  let headers: Record<string, string> | undefined
  if (raw.headers !== undefined) {
    if (!isRecord(raw.headers) || Object.values(raw.headers).some((item) => typeof item !== "string")) {
      throw new GatewayConfigError(`${label}.headers must map strings to strings`)
    }
    headers = raw.headers as Record<string, string>
  }
  const models = parseManualModels(raw.models, label)
  const authFile = optionalString(raw, "authFile", label)
  const configDir = optionalString(raw, "configDir", label)
  const home = optionalString(raw, "home", label)
  const stateDbPath = optionalString(raw, "stateDbPath", label)
  const cacheDir = optionalString(raw, "cacheDir", label)
  const regionRaw = raw.region
  if (regionRaw !== undefined && regionRaw !== "cn" && regionRaw !== "global") {
    throw new GatewayConfigError(`${label}.region must be "cn" or "global"`)
  }
  const rewriteProductName = optionalBoolean(raw, "rewriteProductName", label)
  const timeoutMs = positiveNumber(raw, "timeoutMs", label, true)
  const defaults = DEFAULT_PROVIDERS[id]
  return {
    enabled: enabled ?? true,
    ...defaults,
    ...(baseURL === undefined ? {} : { baseURL: baseURL.replace(/\/+$/, "") }),
    ...(apiKeyEnv === undefined ? {} : { apiKeyEnv }),
    ...(keychain === undefined ? {} : { keychain }),
    ...(headers === undefined ? {} : { headers }),
    ...(models.length === 0 ? {} : { models }),
    ...(authFile === undefined ? {} : { authFile }),
    ...(configDir === undefined ? {} : { configDir }),
    ...(home === undefined ? {} : { home }),
    ...(stateDbPath === undefined ? {} : { stateDbPath }),
    ...(cacheDir === undefined ? {} : { cacheDir }),
    ...(regionRaw === undefined ? {} : { region: regionRaw }),
    ...(rewriteProductName === undefined ? {} : { rewriteProductName }),
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  }
}

const TOP_LEVEL_FIELDS = new Set([
  "version",
  "host",
  "port",
  "auth",
  "adminKeyEnv",
  "adminKey",
  "catalogRefreshIntervalMs",
  "upstreamTimeoutMs",
  "pricing",
  "providers",
])

/**
 * Validate a parsed JSON value into a gateway configuration. Unknown fields
 * are errors so typos cannot silently disable protection.
 * @param raw - parsed configuration value.
 */
export function parseGatewayConfig(raw: unknown): GatewayConfig {
  if (!isRecord(raw)) throw new GatewayConfigError("gateway config must be a JSON object")
  for (const key of Object.keys(raw)) {
    if (!TOP_LEVEL_FIELDS.has(key)) throw new GatewayConfigError(`gateway config has unknown field ${key}`)
  }
  if (raw.version !== 1) throw new GatewayConfigError("gateway config version must be 1")
  const host = raw.host === undefined ? DEFAULT_HOST : assertLoopbackHost(raw.host)
  const portRaw = raw.port === undefined ? DEFAULT_PORT : raw.port
  if (typeof portRaw !== "number" || !Number.isInteger(portRaw) || portRaw < 0 || portRaw > 65535) {
    throw new GatewayConfigError("gateway config port must be an integer between 0 and 65535")
  }
  const auth = raw.auth === undefined ? "required" : raw.auth
  if (auth !== "required") throw new GatewayConfigError('gateway config auth must be "required"')
  const adminKeyEnv = raw.adminKeyEnv === undefined ? DEFAULT_ADMIN_KEY_ENV : raw.adminKeyEnv
  if (typeof adminKeyEnv !== "string" || adminKeyEnv.trim() === "") {
    throw new GatewayConfigError("gateway config adminKeyEnv must be a non-empty string")
  }
  const adminKey = optionalString(raw, "adminKey", "gateway config")
  const refreshRaw = raw.catalogRefreshIntervalMs === undefined ? DEFAULT_REFRESH_INTERVAL_MS : raw.catalogRefreshIntervalMs
  if (typeof refreshRaw !== "number" || !Number.isFinite(refreshRaw) || refreshRaw < 0) {
    throw new GatewayConfigError("gateway config catalogRefreshIntervalMs must be a non-negative number")
  }
  const timeoutRaw = raw.upstreamTimeoutMs === undefined ? DEFAULT_UPSTREAM_TIMEOUT_MS : raw.upstreamTimeoutMs
  if (typeof timeoutRaw !== "number" || !Number.isFinite(timeoutRaw) || timeoutRaw <= 0) {
    throw new GatewayConfigError("gateway config upstreamTimeoutMs must be a positive number")
  }
  let pricing: GatewayPricingConfig | undefined
  if (raw.pricing !== undefined) {
    try {
      pricing = parsePricingConfig(raw.pricing)
    } catch (error) {
      throw new GatewayConfigError(error instanceof Error ? error.message : String(error))
    }
  }
  let providersRaw: Record<string, unknown> = {}
  if (raw.providers !== undefined) {
    if (!isRecord(raw.providers)) throw new GatewayConfigError("gateway config providers must be an object")
    providersRaw = raw.providers
  }
  const providers = {} as Record<GatewayProviderId, ProviderConfig>
  for (const id of GATEWAY_PROVIDER_IDS) {
    providers[id] = parseProvider(id, providersRaw[id])
  }
  for (const key of Object.keys(providersRaw)) {
    if (!isGatewayProviderId(key)) throw new GatewayConfigError(`gateway config has unknown provider ${JSON.stringify(key)}`)
  }
  return {
    version: 1,
    host,
    port: portRaw,
    auth: "required",
    adminKeyEnv: adminKeyEnv.trim(),
    ...(adminKey === undefined ? {} : { adminKey }),
    catalogRefreshIntervalMs: refreshRaw,
    upstreamTimeoutMs: timeoutRaw,
    ...(pricing === undefined ? {} : { pricing }),
    providers,
  }
}

/** Options for loading gateway.json. */
export interface LoadConfigOptions {
  /** Explicit config path from `--config`. */
  readonly configPath?: string
  /** Default data directory; owns gateway.json when no path is given. */
  readonly dataDir: string
  /** Create the default gateway.json when the implicit default path is missing. */
  readonly createIfMissing?: boolean
}

/**
 * Load and validate gateway.json.
 * @param options - path resolution options.
 * @returns the validated config and the resolved file path.
 */
export function loadGatewayConfig(options: LoadConfigOptions): { readonly config: GatewayConfig; readonly path: string; readonly created: boolean } {
  const explicit = options.configPath !== undefined
  const path = explicit ? options.configPath as string : join(options.dataDir, "gateway.json")
  if (!existsSync(path)) {
    if (!explicit && options.createIfMissing !== false) {
      const config = defaultConfig()
      writeJsonAtomic(path, config)
      return { config, path, created: true }
    }
    throw new GatewayConfigError(`gateway config not found: ${path}`)
  }
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(path, "utf8")) as unknown
  } catch (error) {
    throw new GatewayConfigError(`gateway config is not valid JSON (${path}): ${error instanceof Error ? error.message : String(error)}`)
  }
  return { config: parseGatewayConfig(raw), path, created: false }
}

/** Example configuration written to disk on first start; contains no secrets. */
export function exampleConfigJson(): string {
  return `${JSON.stringify(defaultConfig(), null, 2)}\n`
}
