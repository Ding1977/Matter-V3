/**
 * HTTP gateway: `/v1/models`, `/v1/chat/completions` (standard OpenAI
 * passthrough, MiniMax Anthropic conversion, and private agent routes),
 * virtual key enforcement, `/healthz`, and the authenticated `/admin/*` API.
 * Binds a single loopback address only.
 *
 * @module @matter/llm-gateway/server
 */

import { createHash, randomUUID, timingSafeEqual } from "node:crypto"
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http"
import { homedir } from "node:os"
import { join } from "node:path"
import type { AgentAccount, AgentChatCall, AgentDelta, AgentUpstream } from "@matter/llm-agent"
import type { BalanceAdapter } from "@matter/llm-balance"
import type { CatalogSyncResult } from "@matter/llm-catalog"
import {
  AnthropicStreamTranslator,
  anthropicMessagesUrl,
  fromAnthropicResponse,
  toAnthropicRequest,
} from "./anthropic.ts"
import { handleAnthropicCountTokens, handleAnthropicMessages } from "./anthropic-messages.ts"
import { applyCommandCodeSessionHeader } from "./commandcode-session.ts"
import { ensurePrivateDir } from "./atomic.ts"
import { handleResponses } from "./responses.ts"
import { BalanceAggregator } from "./balance.ts"
import { GatewayCatalog, type ModelResolution } from "./catalog.ts"
import {
  GATEWAY_PROVIDER_IDS,
  GATEWAY_VERSION,
  GatewayConfigError,
  PROVIDER_LABELS,
  PRIVATE_PROVIDER_IDS,
  assertLoopbackHost,
  defaultDataDir,
  isGatewayProviderId,
  loadGatewayConfig,
  parseGatewayConfig,
  providerKind,
  type GatewayConfig,
  type GatewayProviderId,
  type PrivateProviderId,
  type ProviderConfig,
} from "./config.ts"
import { CredentialResolver, type CredentialPreflight } from "./credentials.ts"
import { KeyStore, bearerOf, isModelAllowed, validateAllow } from "./keys.ts"
import { createLogger, safeMessage, type Logger } from "./logs.ts"
import {
  AgentResponseAggregator,
  AgentStreamTranslator,
  agentCompletionOf,
  buildUpstreamCompletionsBody,
  openAiError,
  openAiSseError,
  openAiToAgentCall,
  parseChatRequest,
  type OpenAiChatRequest,
} from "./openai.ts"
import { modelCommercialOf } from "./commercial.ts"
import { PriceCatalog } from "./pricing.ts"
import { createPrivateUpstreams, isAbortError, mapPrivateFailure } from "./private.ts"
import {
  allowanceUsdMicrosOf,
  cachedTokensOf,
  classifyStatus,
  createUsageTap,
  readGatewayUsage,
  readModelAllowanceUsage,
  recordGatewayCall,
  type UsageCode,
  type UsageTap,
} from "./usage.ts"


const MAX_BODY_BYTES = 32 * 1024 * 1024
const JSON_HEADERS: Readonly<Record<string, string>> = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
}
const SSE_HEADERS: Readonly<Record<string, string>> = {
  "Content-Type": "text/event-stream; charset=utf-8",
  "Cache-Control": "no-cache",
  "Connection": "keep-alive",
  "X-Accel-Buffering": "no",
}

/** Address a running gateway is bound to. */
export interface GatewayAddress {
  readonly host: string
  readonly port: number
  readonly url: string
}

/** Options for {@link createGateway}. */
export interface GatewayOptions {
  /** Validated config object or raw JSON value (validated again). */
  readonly config?: GatewayConfig | unknown
  /** Explicit gateway.json path; missing explicit files fail fast. */
  readonly configPath?: string
  /** Data directory; defaults to `MATTER_GATEWAY_HOME` or `~/.matter-llm-gateway`. */
  readonly dataDir?: string
  /** Listen host override (must be loopback). */
  readonly host?: string
  /** Listen port override; 0 selects an ephemeral port. */
  readonly port?: number
  /** Environment map; defaults to `process.env`. */
  readonly env?: Readonly<Record<string, string | undefined>>
  /** Home directory override for local credential paths. */
  readonly home?: string
  /** Fetch implementation override for tests and smoke runs. */
  readonly fetchImpl?: typeof fetch
  /** Clock override. */
  readonly now?: () => Date
  /** Injected private upstreams (tests only). */
  readonly upstreams?: Partial<Record<PrivateProviderId, AgentUpstream>>
  /** Logger override. */
  readonly logger?: Logger
  /** Whether local CLI login state may be read as a credential fallback. */
  readonly useLocalCliCredentials?: boolean
  /** Keychain reader override. */
  readonly readKeychain?: (service: string, account: string) => string | undefined
  /** Balance adapter override (tests only); defaults to @matter/llm-balance adapters. */
  readonly balanceAdapters?: readonly BalanceAdapter[]
}

/** Running gateway handle returned by {@link createGateway}. */
export interface Gateway {
  readonly config: GatewayConfig
  readonly dataDir: string
  readonly catalog: GatewayCatalog
  readonly keys: KeyStore
  readonly credentials: CredentialResolver
  readonly pricing: PriceCatalog
  readonly balance: BalanceAggregator
  readonly upstreams: ReadonlyMap<PrivateProviderId, AgentUpstream>
  readonly server: Server
  /** Bind the server, preflight credentials, and refresh the catalog. */
  start(): Promise<GatewayAddress>
  /** Alias of start(). */
  listen(): Promise<GatewayAddress>
  /** Stop the refresh timer and close the listener. */
  stop(): Promise<void>
  /** Alias of stop(). */
  close(): Promise<void>
  /** Current bound address, when listening. */
  address(): GatewayAddress | undefined
  /** Refresh one provider or all providers. Defaults to force=true. */
  refreshCatalog(options?: { readonly provider?: GatewayProviderId; readonly force?: boolean; readonly signal?: AbortSignal }): Promise<readonly CatalogSyncResult[]>
  /** Credential preflight status per provider. */
  preflight(force?: boolean): Promise<ReadonlyMap<GatewayProviderId, CredentialPreflight>>
}

interface HttpError extends Error {
  readonly status: number
  readonly code: string
  readonly type: string
}

function httpError(status: number, code: string, message: string, type = "invalid_request_error"): HttpError {
  return Object.assign(new Error(message), { status, code, type })
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function getHeader(req: IncomingMessage, name: string): string | undefined {
  const raw = req.headers[name.toLowerCase()]
  return Array.isArray(raw) ? raw[0] : raw
}

function safeEqual(left: string, right: string): boolean {
  const a = createHash("sha256").update(left).digest()
  const b = createHash("sha256").update(right).digest()
  return timingSafeEqual(a, b)
}

interface Runtime {
  readonly config: GatewayConfig
  readonly dataDir: string
  readonly env: Readonly<Record<string, string | undefined>>
  readonly now: () => Date
  readonly logger: Logger
  readonly fetchImpl: typeof fetch
  readonly keys: KeyStore
  readonly credentials: CredentialResolver
  readonly pricing: PriceCatalog
  readonly balance: BalanceAggregator
  readonly catalog: GatewayCatalog
  readonly upstreams: ReadonlyMap<PrivateProviderId, AgentUpstream>
  boundPort(): number | undefined
  preflightAll(force?: boolean): Promise<ReadonlyMap<GatewayProviderId, CredentialPreflight>>
  providersSummary(health: ReadonlyMap<GatewayProviderId, CredentialPreflight>): readonly Record<string, unknown>[]
}

function sendJson(res: ServerResponse, status: number, body: unknown, headers: Readonly<Record<string, string>> = {}): void {
  if (res.headersSent || res.destroyed) return
  let text: string
  try {
    text = JSON.stringify(body ?? null)
  } catch {
    text = JSON.stringify(openAiError("response could not be serialized", "api_error", "other"))
  }
  res.writeHead(status, { ...JSON_HEADERS, ...headers })
  res.end(text)
}

async function readRawBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = []
  let total = 0
  try {
    for await (const chunk of req) {
      const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk as Buffer
      total += buf.length
      if (total > MAX_BODY_BYTES) throw httpError(413, "request_too_large", "request body is too large")
      chunks.push(buf)
    }
  } catch (error) {
    if (error instanceof Error && "status" in error && "code" in error) throw error
    throw httpError(400, "request_aborted", "request body could not be read")
  }
  return Buffer.concat(chunks)
}

async function readJsonBody(req: IncomingMessage, optional = false): Promise<unknown> {
  const raw = await readRawBody(req)
  if (raw.length === 0) {
    if (optional) return undefined
    throw httpError(400, "invalid_json", "request body is required")
  }
  try {
    return JSON.parse(raw.toString("utf8")) as unknown
  } catch {
    throw httpError(400, "invalid_json", "request body is not valid JSON")
  }
}

async function relayRawStream(
  body: ReadableStream<Uint8Array>,
  write: (chunk: Uint8Array) => void,
  onText?: (text: string) => void,
): Promise<void> {
  const reader = body.getReader()
  const decoder = onText === undefined ? undefined : new TextDecoder()
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (value !== undefined && value.length > 0) {
        if (onText !== undefined && decoder !== undefined) {
          try {
            onText(decoder.decode(value, { stream: true }))
          } catch {
            // Usage extraction must never interfere with passthrough.
          }
        }
        write(value)
      }
    }
  } finally {
    try {
      reader.releaseLock()
    } catch {
      // ignore
    }
  }
}

function daysOf(url: URL): number | undefined {
  const raw = url.searchParams.get("days")
  if (raw === null) return undefined
  const value = Number(raw)
  return Number.isFinite(value) ? value : undefined
}

function reasoningEffortsOf(row: { readonly reasoning?: { readonly supported: boolean; readonly efforts: readonly { readonly id: string; readonly wire?: string | null }[] } }): Record<string, string | null> | undefined {
  const reasoning = row.reasoning
  if (reasoning === undefined || !reasoning.supported || reasoning.efforts.length === 0) return undefined
  const out: Record<string, string | null> = {}
  for (const effort of reasoning.efforts) {
    out[effort.id] = effort.wire === undefined ? (effort.id === "off" ? null : effort.id) : effort.wire
  }
  return out
}

// ---------------------------------------------------------------------------
// Health and models
// ---------------------------------------------------------------------------

async function handleHealth(runtime: Runtime, res: ServerResponse): Promise<void> {
  const health = await runtime.preflightAll()
  const rows = runtime.catalog.rows()
  const providers = GATEWAY_PROVIDER_IDS.map((id) => {
    const state = runtime.catalog.providerState(id)
    const models = rows.filter((row) => row.provider === id && row.inCatalog && row.status !== "gone")
    const credential = health.get(id)
    return {
      provider: id,
      enabled: state?.enabled ?? true,
      models: models.length,
      credential: credential?.status ?? "missing",
      ...(state?.lastSyncedAt === undefined ? {} : { lastSyncedAt: state.lastSyncedAt }),
      ...(state?.lastError === undefined ? { stale: false } : { stale: true, lastError: safeMessage(state.lastError, 200) }),
    }
  })
  sendJson(res, 200, {
    ok: true,
    name: "@matter/llm-gateway",
    version: GATEWAY_VERSION,
    providers,
    keys: runtime.keys.counts(),
  })
}

function handleV1Models(runtime: Runtime, req: IncomingMessage, res: ServerResponse): void {
  const verdict = runtime.keys.verify(req.headers as Record<string, string | string[] | undefined>)
  if (!verdict.ok) {
    sendJson(res, verdict.status, openAiError("虚拟 key 无效或缺失", "invalid_request_error", verdict.code))
    return
  }
  sendJson(res, 200, {
    object: "list",
    data: runtime.catalog.modelsFor({ record: verdict.record }),
  })
}

// ---------------------------------------------------------------------------
// Chat data plane
// ---------------------------------------------------------------------------

interface ChatState {
  kid: string | null
  agent: string | null
  provider: string | null
  model: string | null
  stream: boolean
  failure: { code: UsageCode; detail?: string } | undefined
  upstreamStatus: number | null
  firstByteMs: number | null
  inputTokens: number | null
  outputTokens: number | null
  cacheTokens: number | null
  allowanceMicros: number | null
  seenStatus: number
}

interface ChatContext {
  readonly req: IncomingMessage
  readonly res: ServerResponse
  readonly runtime: Runtime
  readonly state: ChatState
  readonly input: OpenAiChatRequest
  readonly resolution: Extract<ModelResolution, { found: true }>
  readonly providerConfig: ProviderConfig
  readonly stream: boolean
  readonly requestedModel: string
  readonly startedAt: number
  readonly clientSignal: AbortSignal
  readonly clientState: { clientGone: boolean }
  readonly tap: UsageTap
  elapsed(): number
  respond(status: number, body: unknown, headers?: Readonly<Record<string, string>>): void
  head(status: number, headers: Readonly<Record<string, string>>): void
  fail(code: UsageCode, detail?: string): void
}

function makeChatContext(
  runtime: Runtime,
  req: IncomingMessage,
  res: ServerResponse,
  state: ChatState,
  input: OpenAiChatRequest,
  resolution: Extract<ModelResolution, { found: true }>,
  requestedModel: string,
  startedAt: number,
  clientSignal: AbortSignal,
  clientState: { clientGone: boolean },
  tap: UsageTap,
): ChatContext {
  return {
    req,
    res,
    runtime,
    state,
    input,
    resolution,
    providerConfig: runtime.config.providers[resolution.provider],
    stream: state.stream,
    requestedModel,
    startedAt,
    clientSignal,
    clientState,
    tap,
    elapsed: () => Math.max(0, runtime.now().getTime() - startedAt),
    respond: (status, body, headers) => {
      state.seenStatus = status
      sendJson(res, status, body, headers)
    },
    head: (status, headers) => {
      state.seenStatus = status
      if (!res.headersSent && !res.destroyed) res.writeHead(status, headers)
    },
    fail: (code, detail) => {
      if (state.failure === undefined) {
        state.failure = { code, ...(detail === undefined ? {} : { detail: safeMessage(detail, 120) }) }
      }
    },
  }
}

function writeFrames(chat: ChatContext, frames: readonly string[]): void {
  for (const frame of frames) {
    if (chat.state.firstByteMs === null) chat.state.firstByteMs = chat.elapsed()
    if (!chat.res.writableEnded && !chat.res.destroyed) chat.res.write(frame)
  }
}

async function handleOpenAiChat(chat: ChatContext, provider: GatewayProviderId): Promise<void> {
  const cfg = chat.providerConfig
  const key = await chat.runtime.credentials.resolveStandardKey(provider, cfg)
  if (key === undefined) {
    chat.fail("not_configured", `missing credential for ${provider}`)
    chat.respond(503, openAiError(`供应商 ${provider} 未配置凭据`, "api_error", "not_configured"))
    return
  }
  const base = (cfg.baseURL ?? "").replace(/\/+$/, "")
  if (base === "") {
    chat.fail("not_configured", `missing baseURL for ${provider}`)
    chat.respond(503, openAiError(`供应商 ${provider} 未配置 baseURL`, "api_error", "not_configured"))
    return
  }
  const upstreamBody = buildUpstreamCompletionsBody(chat.input, chat.resolution.upstreamModel)
  const headers: Record<string, string> = { "Content-Type": "application/json", ...(cfg.headers ?? {}) }
  if (provider === "opencode-go" && !Object.keys(headers).some((name) => name.toLowerCase() === "x-opencode-session")) {
    const incoming = getHeader(chat.req, "x-opencode-session")
    const fallback = typeof chat.input.user === "string" && chat.input.user !== "" ? chat.input.user : undefined
    headers["x-opencode-session"] = typeof incoming === "string" && incoming !== "" ? incoming : fallback ?? randomUUID()
  }
  headers.Authorization = `Bearer ${key}`
  applyCommandCodeSessionHeader(provider, headers, chat.req.headers, chat.input)
  let upstream: Response
  try {
    upstream = await chat.runtime.fetchImpl(`${base}/chat/completions`, {
      method: "POST",
      headers,
      body: JSON.stringify(upstreamBody),
      signal: chat.clientSignal,
    })
  } catch (error) {
    if (chat.clientState.clientGone || chat.clientSignal.aborted || isAbortError(error)) {
      chat.fail("client_aborted")
      return
    }
    chat.fail("upstream_unreachable", safeMessage(error, 120, [key]))
    chat.respond(502, openAiError("上游请求失败", "upstream_error", "upstream_unreachable"))
    return
  }
  if (!upstream.ok) {
    chat.state.upstreamStatus = upstream.status
    const text = await upstream.text().catch(() => "")
    const code = classifyStatus(upstream.status, upstream.status)
    chat.fail(code, `upstream HTTP ${String(upstream.status)}: ${safeMessage(text, 100, [key])}`)
    if (text !== "" && (upstream.headers.get("content-type") ?? "").includes("json")) {
      try {
        const parsed = JSON.parse(text) as unknown
        chat.respond(upstream.status, parsed)
        return
      } catch {
        // Fall through to a wrapped error body.
      }
    }
    chat.respond(
      upstream.status,
      text === ""
        ? openAiError(`上游 HTTP ${String(upstream.status)}`, "upstream_error", code)
        : openAiError(safeMessage(text, 300, [key]), "upstream_error", code),
    )
    return
  }
  if (!chat.stream) {
    let data: unknown
    try {
      data = await upstream.json()
    } catch {
      chat.fail("upstream_error", "invalid JSON from upstream")
      chat.respond(502, openAiError("上游返回非 JSON", "upstream_error", "upstream_error"))
      return
    }
    if (isRecord(data) && isRecord(data.usage)) {
      const usage = data.usage
      if (typeof usage.prompt_tokens === "number") chat.state.inputTokens = usage.prompt_tokens
      if (typeof usage.completion_tokens === "number") chat.state.outputTokens = usage.completion_tokens
      const cache = cachedTokensOf(usage)
      if (cache !== undefined) chat.state.cacheTokens = cache
      const allowance = allowanceUsdMicrosOf(usage)
      if (allowance !== undefined) chat.state.allowanceMicros = allowance
    }
    chat.state.firstByteMs ??= chat.elapsed()
    chat.respond(200, data)
    return
  }
  chat.head(200, SSE_HEADERS)
  if (upstream.body === null) {
    if (!chat.res.writableEnded && !chat.res.destroyed) chat.res.end()
    return
  }
  try {
    await relayRawStream(
      upstream.body,
      (chunk) => {
        if (chat.state.firstByteMs === null) chat.state.firstByteMs = chat.elapsed()
        if (!chat.res.writableEnded && !chat.res.destroyed) chat.res.write(chunk)
      },
      (text) => chat.tap.push(text),
    )
  } catch (error) {
    if (chat.clientState.clientGone || chat.clientSignal.aborted || isAbortError(error)) {
      chat.fail("client_aborted")
    } else {
      chat.fail("upstream_error", safeMessage(error, 120, [key]))
      if (!chat.res.writableEnded && !chat.res.destroyed) chat.res.write(openAiSseError("upstream_error", "上游流中断"))
    }
  }
  const tapped = chat.tap.result()
  if (chat.state.inputTokens === null) chat.state.inputTokens = tapped.inputTokens
  if (chat.state.outputTokens === null) chat.state.outputTokens = tapped.outputTokens
  if (chat.state.cacheTokens === null) chat.state.cacheTokens = tapped.cacheTokens
  if (chat.state.allowanceMicros === null) chat.state.allowanceMicros = tapped.allowanceMicros
  if (!chat.res.writableEnded && !chat.res.destroyed) chat.res.end()
}

async function handleAnthropicChat(chat: ChatContext, provider: GatewayProviderId): Promise<void> {
  const cfg = chat.providerConfig
  const key = await chat.runtime.credentials.resolveStandardKey(provider, cfg)
  if (key === undefined) {
    chat.fail("not_configured", `missing credential for ${provider}`)
    chat.respond(503, openAiError(`供应商 ${provider} 未配置凭据`, "api_error", "not_configured"))
    return
  }
  const base = (cfg.baseURL ?? "").replace(/\/+$/, "")
  if (base === "") {
    chat.fail("not_configured", `missing baseURL for ${provider}`)
    chat.respond(503, openAiError(`供应商 ${provider} 未配置 baseURL`, "api_error", "not_configured"))
    return
  }
  const body = toAnthropicRequest(chat.input, chat.resolution.upstreamModel)
  const headers: Record<string, string> = {
    ...(cfg.headers ?? {}),
    "content-type": "application/json",
    "anthropic-version": "2023-06-01",
    "x-api-key": key,
    "authorization": `Bearer ${key}`,
  }
  applyCommandCodeSessionHeader(provider, headers, chat.req.headers, chat.input)
  let upstream: Response
  try {
    upstream = await chat.runtime.fetchImpl(anthropicMessagesUrl(base), {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: chat.clientSignal,
    })
  } catch (error) {
    if (chat.clientState.clientGone || chat.clientSignal.aborted || isAbortError(error)) {
      chat.fail("client_aborted")
      return
    }
    chat.fail("upstream_unreachable", safeMessage(error, 120, [key]))
    chat.respond(502, openAiError("上游请求失败", "upstream_error", "upstream_unreachable"))
    return
  }
  if (!upstream.ok) {
    chat.state.upstreamStatus = upstream.status
    const text = await upstream.text().catch(() => "")
    const code = classifyStatus(upstream.status, upstream.status)
    let message = safeMessage(text, 300, [key]) || `上游 HTTP ${String(upstream.status)}`
    try {
      const parsed = JSON.parse(text) as unknown
      if (isRecord(parsed) && isRecord(parsed.error) && typeof parsed.error.message === "string") {
        message = safeMessage(parsed.error.message, 300, [key])
      }
    } catch {
      // Keep the truncated raw text.
    }
    chat.fail(code, message)
    const status = upstream.status === 401 || upstream.status === 403 ? 502 : upstream.status
    chat.respond(status, openAiError(message, "upstream_error", code))
    return
  }
  if (!chat.stream) {
    let data: unknown
    try {
      data = await upstream.json()
    } catch {
      chat.fail("upstream_error", "invalid JSON from upstream")
      chat.respond(502, openAiError("上游返回非 JSON", "upstream_error", "upstream_error"))
      return
    }
    let converted: ReturnType<typeof fromAnthropicResponse>
    try {
      converted = fromAnthropicResponse(data, { model: chat.requestedModel })
    } catch (error) {
      chat.fail("upstream_error", safeMessage(error, 120, [key]))
      chat.respond(502, openAiError("上游响应格式无法转换", "upstream_error", "upstream_error"))
      return
    }
    chat.state.inputTokens = converted.usage.inputTokens
    chat.state.outputTokens = converted.usage.outputTokens
    chat.state.cacheTokens = converted.usage.cacheReadTokens
    chat.state.firstByteMs ??= chat.elapsed()
    chat.respond(200, converted.completion)
    return
  }
  chat.head(200, SSE_HEADERS)
  const translator = new AnthropicStreamTranslator({ model: chat.requestedModel })
  if (upstream.body === null) {
    writeFrames(chat, translator.end())
  } else {
    const reader = upstream.body.getReader()
    const decoder = new TextDecoder()
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (value === undefined || value.length === 0) continue
        writeFrames(chat, translator.push(decoder.decode(value, { stream: true })))
        if (translator.finished) break
      }
      writeFrames(chat, translator.end())
    } catch (error) {
      if (chat.clientState.clientGone || chat.clientSignal.aborted || isAbortError(error)) {
        chat.fail("client_aborted")
      } else {
        chat.fail("upstream_error", safeMessage(error, 120, [key]))
        if (!chat.res.writableEnded && !chat.res.destroyed) chat.res.write(openAiSseError("upstream_error", "上游流中断"))
      }
    } finally {
      try {
        await reader.cancel()
      } catch {
        // ignore
      }
    }
  }
  const usage = translator.usageOut
  if (chat.state.inputTokens === null) chat.state.inputTokens = usage.inputTokens
  if (chat.state.outputTokens === null) chat.state.outputTokens = usage.outputTokens
  if (chat.state.cacheTokens === null) chat.state.cacheTokens = usage.cacheReadTokens
  if (translator.errorSeen) chat.fail("upstream_error", "upstream stream error event")
  if (!chat.res.writableEnded && !chat.res.destroyed) chat.res.end()
}

async function handlePrivateChat(chat: ChatContext, provider: PrivateProviderId): Promise<void> {
  const upstream = chat.runtime.upstreams.get(provider)
  if (upstream === undefined) {
    chat.fail("not_configured", `upstream ${provider} unavailable`)
    chat.respond(503, openAiError(`供应商 ${provider} 不可用`, "api_error", "not_configured"))
    return
  }
  try {
    const credential = await upstream.credentials.resolve(chat.clientSignal)
    if (credential === undefined || credential.value === "") {
      chat.fail("not_configured", `credential missing for ${provider}`)
      chat.respond(503, openAiError(`供应商 ${provider} 未登录或未配置凭据`, "api_error", "not_configured"))
      return
    }
  } catch (error) {
    chat.fail("not_configured", safeMessage(error, 100))
    chat.respond(503, openAiError(`供应商 ${provider} 凭据不可用`, "api_error", "not_configured"))
    return
  }
  const call: AgentChatCall = openAiToAgentCall(chat.input, chat.resolution.upstreamModel)
  let account: AgentAccount | undefined
  try {
    account = upstream.pool.accounts()[0] ?? await upstream.pool.acquire(call.request)
  } catch (error) {
    const mapped = mapPrivateFailure(error)
    chat.state.upstreamStatus = mapped.upstreamStatus ?? null
    chat.fail(mapped.code, mapped.message)
    chat.respond(mapped.httpStatus, openAiError(mapped.message, "upstream_error", mapped.code))
    return
  }
  if (account === undefined) {
    chat.fail("not_configured", "upstream has no account")
    chat.respond(503, openAiError("上游没有可用账号", "api_error", "not_configured"))
    return
  }
  const created = Math.floor(chat.startedAt / 1000)
  const iterator = upstream.stream(call, account, chat.clientSignal)[Symbol.asyncIterator]()
  try {
    if (chat.stream) {
      const translator = new AgentStreamTranslator(chat.requestedModel, { created })
      let headersWritten = false
      const writeManaged = (frames: readonly string[]): void => {
        if (frames.length === 0) return
        if (!headersWritten) {
          chat.head(200, SSE_HEADERS)
          headersWritten = true
        }
        writeFrames(chat, frames)
      }
      let first: IteratorResult<AgentDelta>
      try {
        first = await iterator.next()
      } catch (error) {
        if (chat.clientState.clientGone || chat.clientSignal.aborted || isAbortError(error)) {
          chat.fail("client_aborted")
          return
        }
        const mapped = mapPrivateFailure(error)
        chat.state.upstreamStatus = mapped.upstreamStatus ?? null
        chat.fail(mapped.code, mapped.message)
        chat.respond(mapped.httpStatus, openAiError(mapped.message, "upstream_error", mapped.code))
        return
      }
      if (first.done === true) {
        writeManaged(translator.flush())
      } else {
        writeManaged(translator.push(first.value))
        try {
          while (true) {
            const next = await iterator.next()
            if (next.done === true) break
            writeManaged(translator.push(next.value))
          }
          writeManaged(translator.flush())
        } catch (error) {
          if (chat.clientState.clientGone || chat.clientSignal.aborted || isAbortError(error)) {
            chat.fail("client_aborted")
          } else {
            const mapped = mapPrivateFailure(error)
            chat.state.upstreamStatus = mapped.upstreamStatus ?? null
            chat.fail(mapped.code, mapped.message)
            if (!headersWritten) writeManaged(translator.flush())
            if (!chat.res.writableEnded && !chat.res.destroyed) chat.res.write(openAiSseError(mapped.code, mapped.message))
          }
        }
      }
      const usage = translator.usageOut
      if (chat.state.inputTokens === null) chat.state.inputTokens = usage.inputTokens
      if (chat.state.outputTokens === null) chat.state.outputTokens = usage.outputTokens
      if (!chat.res.writableEnded && !chat.res.destroyed) chat.res.end()
      return
    }
    const aggregator = new AgentResponseAggregator()
    try {
      while (true) {
        const next = await iterator.next()
        if (next.done === true) break
        aggregator.push(next.value)
      }
    } catch (error) {
      if (chat.clientState.clientGone || chat.clientSignal.aborted || isAbortError(error)) {
        chat.fail("client_aborted")
        return
      }
      const mapped = mapPrivateFailure(error)
      chat.state.upstreamStatus = mapped.upstreamStatus ?? null
      chat.fail(mapped.code, mapped.message)
      chat.respond(mapped.httpStatus, openAiError(mapped.message, "upstream_error", mapped.code))
      return
    }
    const aggregated = aggregator.result()
    if (aggregated.usage !== undefined) {
      chat.state.inputTokens = aggregated.usage.inputTokens ?? null
      chat.state.outputTokens = aggregated.usage.outputTokens ?? null
    }
    chat.state.firstByteMs ??= chat.elapsed()
    chat.respond(200, agentCompletionOf(aggregated, { model: chat.requestedModel, created }))
  } finally {
    try {
      await iterator.return?.()
    } catch {
      // Upstream iterator cleanup is best effort.
    }
    try {
      upstream.pool.release(account)
    } catch {
      // Pool release is best effort.
    }
  }
}

async function handleChat(runtime: Runtime, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const startedAt = runtime.now().getTime()
  const state: ChatState = {
    kid: null,
    agent: null,
    provider: null,
    model: null,
    stream: false,
    failure: undefined,
    upstreamStatus: null,
    firstByteMs: null,
    inputTokens: null,
    outputTokens: null,
    cacheTokens: null,
    allowanceMicros: null,
    seenStatus: 0,
  }
  const tap = createUsageTap()
  let clientState: { clientGone: boolean } = { clientGone: false }
  try {
    const verdict = runtime.keys.verify(req.headers as Record<string, string | string[] | undefined>)
    if (!verdict.ok) {
      state.failure = { code: "invalid_key", detail: verdict.code }
      state.seenStatus = 401
      sendJson(res, 401, openAiError("虚拟 key 无效或缺失", "invalid_request_error", verdict.code))
      return
    }
    state.kid = verdict.record.id
    state.agent = verdict.record.agent
    let raw: unknown
    try {
      raw = await readJsonBody(req)
    } catch (error) {
      if (!(error instanceof Error) || !("status" in error) || !("code" in error)) throw error
      const err = error as HttpError
      state.failure = { code: "other", detail: err.message }
      state.seenStatus = err.status
      sendJson(res, err.status, openAiError(err.message, "invalid_request_error", err.code))
      return
    }
    if (isRecord(raw) && typeof raw.model === "string") state.model = raw.model
    let input: OpenAiChatRequest
    try {
      input = parseChatRequest(raw)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      state.failure = { code: "other", detail: message }
      state.seenStatus = 400
      sendJson(res, 400, openAiError(message, "invalid_request_error", "invalid_request"))
      return
    }
    const requestedModel = input.model
    state.model = requestedModel
    state.stream = input.stream === true
    const resolution = runtime.catalog.resolveModel(requestedModel)
    if (!resolution.found) {
      if (resolution.error === "ambiguous_model") {
        state.failure = { code: "ambiguous_model", detail: `ambiguous model ${requestedModel}` }
        state.seenStatus = 409
        sendJson(res, 409, openAiError(
          `模型 id "${requestedModel}" 在多家供应商中存在（${(resolution.candidates ?? []).join(", ")}）；请使用命名空间形式 <provider>/<model>`,
          "invalid_request_error",
          "ambiguous_model",
          resolution.candidates,
        ))
        return
      }
      state.failure = { code: "model_not_routed", detail: `unknown model ${requestedModel}` }
      state.seenStatus = 404
      sendJson(res, 404, openAiError(`未知模型: ${requestedModel}`, "invalid_request_error", "unknown_model"))
      return
    }
    state.provider = resolution.provider
    state.model = resolution.model
    if (resolution.blocked) {
      state.failure = { code: "model_not_allowed", detail: "model blocked by overlay" }
      state.seenStatus = 403
      sendJson(res, 403, openAiError(`模型 ${resolution.namespacedId} 已被阻断`, "permission_error", "model_not_allowed"))
      return
    }
    if (!isModelAllowed(verdict.record, resolution.namespacedId)) {
      state.failure = { code: "model_not_allowed", detail: `key allowlist rejects ${resolution.namespacedId}` }
      state.seenStatus = 403
      sendJson(res, 403, openAiError(
        `虚拟 key（${verdict.record.agent}）无权访问模型 ${resolution.namespacedId}`,
        "permission_error",
        "model_not_allowed",
      ))
      return
    }
    const controller = new AbortController()
    const closeState = { clientGone: false }
    clientState = closeState
    res.on("close", () => {
      if (!res.writableEnded) {
        closeState.clientGone = true
        controller.abort()
      }
    })
    const chat = makeChatContext(runtime, req, res, state, input, resolution, requestedModel, startedAt, controller.signal, closeState, tap)
    const kind = providerKind(resolution.provider)
    if (kind === "agent") await handlePrivateChat(chat, resolution.provider as PrivateProviderId)
    else if (kind === "anthropic") await handleAnthropicChat(chat, resolution.provider)
    else await handleOpenAiChat(chat, resolution.provider)
  } catch (error) {
    if (state.failure === undefined) state.failure = { code: "other", detail: safeMessage(error, 120) }
    runtime.logger.error(`chat request failed: ${safeMessage(error, 200)}`)
    if (!res.headersSent) {
      state.seenStatus = 500
      sendJson(res, 500, openAiError("gateway internal error", "api_error", "other"))
    } else if (!res.writableEnded && !res.destroyed) {
      try {
        res.end()
      } catch {
        // ignore
      }
    }
  } finally {
    const status = state.seenStatus || res.statusCode || 0
    const code: UsageCode = state.failure?.code ?? (clientState.clientGone ? "client_aborted" : classifyStatus(status, state.upstreamStatus))
    const at = runtime.now()
    const inTok = state.inputTokens ?? tap.result().inputTokens
    const outTok = state.outputTokens ?? tap.result().outputTokens
    const cacheTok = state.cacheTokens ?? tap.result().cacheTokens
    const allowanceMicros = state.allowanceMicros ?? tap.result().allowanceMicros
    const cost = state.provider !== null && state.model !== null
      ? runtime.pricing.costOf(state.provider, state.model, inTok, outTok, at, cacheTok)
      : undefined
    recordGatewayCall(runtime.dataDir, {
      kid: state.kid,
      agent: state.agent,
      provider: state.provider,
      model: state.model,
      stream: state.stream,
      status,
      code,
      ...(state.failure?.detail === undefined ? {} : { detail: state.failure.detail }),
      ...(state.upstreamStatus === null ? {} : { upstreamStatus: state.upstreamStatus }),
      ms: at.getTime() - startedAt,
      firstByteMs: state.firstByteMs,
      inTok,
      outTok,
      cacheTok,
      allowanceMicros,
      ...(cost === undefined ? {} : { cost }),
    }, { now: () => at.getTime() })
  }
}

// ---------------------------------------------------------------------------
// Admin API
// ---------------------------------------------------------------------------

function authorizeAdmin(runtime: Runtime, req: IncomingMessage, res: ServerResponse): boolean {
  const remote = req.socket.remoteAddress ?? ""
  if (remote !== "127.0.0.1" && remote !== "::1" && remote !== "::ffff:127.0.0.1") {
    sendJson(res, 403, openAiError("admin API is loopback only", "permission_error", "admin_forbidden"))
    return false
  }
  const origin = getHeader(req, "origin")
  if (origin !== undefined && origin !== "") {
    let allowed = false
    try {
      const parsed = new URL(origin)
      const port = runtime.boundPort()
      const hostOk = parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost" || parsed.hostname === "::1" || parsed.hostname === "[::1]"
      const portOk = port === undefined || parsed.port === "" || parsed.port === String(port)
      allowed = (parsed.protocol === "http:" || parsed.protocol === "https:") && hostOk && portOk
    } catch {
      allowed = false
    }
    if (!allowed) {
      sendJson(res, 403, openAiError("admin request origin rejected", "permission_error", "admin_forbidden_origin"))
      return false
    }
  }
  const configured = runtime.config.adminKey ?? runtime.env[runtime.config.adminKeyEnv]
  const adminKey = typeof configured === "string" && configured.trim() !== "" ? configured.trim() : undefined
  if (adminKey !== undefined) {
    const headerValue = bearerOf(req.headers as Record<string, string | string[] | undefined>) ?? getHeader(req, "x-admin-key")
    if (headerValue === undefined || !safeEqual(headerValue.trim(), adminKey)) {
      sendJson(res, 401, openAiError("admin key 无效或缺失", "authentication_error", "invalid_admin_key"))
      return false
    }
  }
  return true
}

async function handleAdminKeys(runtime: Runtime, req: IncomingMessage, res: ServerResponse, url: URL, method: string, pathId?: string): Promise<void> {
  if (method === "GET") {
    sendJson(res, 200, { keys: runtime.keys.list() })
    return
  }
  if (method === "POST") {
    const body = await readJsonBody(req)
    if (!isRecord(body)) throw httpError(400, "invalid_request", "request body must be a JSON object")
    if (body.agent !== undefined && typeof body.agent !== "string") throw httpError(400, "invalid_request", "agent must be a string")
    if (body.label !== undefined && typeof body.label !== "string") throw httpError(400, "invalid_request", "label must be a string")
    let allow: string[]
    try {
      allow = validateAllow(body.allow)
    } catch (error) {
      throw httpError(400, "invalid_allow", safeMessage(error, 200))
    }
    const record = runtime.keys.issue({
      ...(body.agent === undefined ? {} : { agent: body.agent }),
      ...(body.label === undefined ? {} : { label: body.label }),
      allow,
    }, runtime.now)
    sendJson(res, 200, {
      ok: true,
      id: record.id,
      key: record.key,
      agent: record.agent,
      label: record.label,
      allow: record.allow,
      createdAt: record.createdAt,
    })
    return
  }
  if (method === "DELETE") {
    let target: string | null = pathId ?? url.searchParams.get("id") ?? url.searchParams.get("key")
    if (target === null || target === "") {
      try {
        const body = await readJsonBody(req, true)
        if (isRecord(body)) {
          const raw = body.id ?? body.key
          if (typeof raw === "string" && raw !== "") target = raw
        }
      } catch {
        // A body is optional for DELETE.
      }
    }
    if (target === null || target === "") throw httpError(400, "invalid_request", "missing id or key")
    const ok = runtime.keys.revoke(target, runtime.now)
    sendJson(res, ok ? 200 : 404, ok ? { ok: true, id: target } : { ok: false, error: "not found or already revoked" })
    return
  }
  sendJson(res, 405, openAiError("method not allowed", "invalid_request_error", "method_not_allowed"))
}

async function handleAdminProviders(runtime: Runtime, req: IncomingMessage, res: ServerResponse, method: string): Promise<void> {
  if (method === "GET") {
    const health = await runtime.preflightAll()
    sendJson(res, 200, { providers: runtime.providersSummary(health) })
    return
  }
  if (method === "POST" || method === "PATCH") {
    const body = await readJsonBody(req)
    if (!isRecord(body)) throw httpError(400, "invalid_request", "request body must be a JSON object")
    if (!isGatewayProviderId(body.provider)) throw httpError(400, "invalid_provider", "provider must be a known gateway provider")
    if (typeof body.enabled !== "boolean") throw httpError(400, "invalid_request", "enabled must be a boolean")
    runtime.catalog.setProviderEnabled(body.provider, body.enabled)
    sendJson(res, 200, { ok: true, provider: body.provider, enabled: body.enabled })
    return
  }
  sendJson(res, 405, openAiError("method not allowed", "invalid_request_error", "method_not_allowed"))
}

/** Build admin model rows (with overlay and commercial summary) for one provider or all. */
function adminModelRows(runtime: Runtime, providerFilter?: string | null): readonly Record<string, unknown>[] {
  const allowanceUsage = readModelAllowanceUsage(runtime.dataDir, runtime.now().getTime())
  return runtime.catalog.rows()
    .filter((row) => providerFilter === undefined || providerFilter === null || providerFilter === "" || row.provider === providerFilter)
    .map((row) => {
      const overlay = runtime.catalog.store.getOverlay(row.provider, row.model)
      const commercial = modelCommercialOf(row, {
        pricing: runtime.pricing,
        ...(runtime.config.pricing?.fx === undefined ? {} : { fx: runtime.config.pricing.fx }),
        ...(allowanceUsage.get(`${row.provider}/${row.model}`) === undefined
          ? {}
          : { allowanceUsedMicros: allowanceUsage.get(`${row.provider}/${row.model}`) }),
        now: runtime.now(),
      })
      return {
        id: `${row.provider}/${row.model}`,
        provider: row.provider,
        model: row.model,
        name: row.name,
        displayName: row.displayName,
        hidden: row.hidden,
        blocked: row.blocked,
        ...(overlay?.alias === undefined ? {} : { alias: overlay.alias }),
        served: row.served,
        selectable: row.selectable,
        providerEnabled: row.providerEnabled,
        inCatalog: row.inCatalog,
        status: row.status,
        ...(row.contextWindow === undefined ? {} : { contextWindow: row.contextWindow }),
        ...(row.maxTokens === undefined ? {} : { maxTokens: row.maxTokens }),
        ...(row.inputModalities === undefined ? {} : { input: row.inputModalities }),
        ...(row.outputModalities === undefined ? {} : { output: row.outputModalities }),
        ...(row.toolCall === undefined ? {} : { tool_call: row.toolCall, toolCall: row.toolCall }),
        ...(row.family === undefined ? {} : { family: row.family }),
        ...(row.releaseDate === undefined ? {} : { releaseDate: row.releaseDate }),
        ...(row.description === undefined ? {} : { description: row.description }),
        ...(reasoningEffortsOf(row) === undefined ? {} : { reasoning_efforts: reasoningEffortsOf(row) }),
        ...(row.offer === undefined ? {} : { offer: row.offer }),
        ...(row.referenceCost === undefined ? {} : { cost: row.referenceCost }),
        ...(commercial === undefined ? {} : { commercial }),
      }
    })
}

async function handleAdminModels(runtime: Runtime, req: IncomingMessage, res: ServerResponse, url: URL, method: string): Promise<void> {
  if (method === "GET") {
    const providerFilter = url.searchParams.get("provider")
    if (providerFilter !== null && providerFilter !== "" && !isGatewayProviderId(providerFilter)) {
      throw httpError(400, "invalid_provider", `unknown provider ${providerFilter}`)
    }
    sendJson(res, 200, { models: adminModelRows(runtime, providerFilter) })
    return
  }
  if (method === "POST" || method === "PATCH") {
    const body = await readJsonBody(req)
    if (!isRecord(body)) throw httpError(400, "invalid_request", "request body must be a JSON object")
    if (!isGatewayProviderId(body.provider)) throw httpError(400, "invalid_provider", "provider must be a known gateway provider")
    const bulk = body.models !== undefined
    if (bulk) {
      if (!Array.isArray(body.models) || body.models.length === 0 || body.models.some(item => typeof item !== "string" || item.trim() === "")) {
        throw httpError(400, "invalid_request", "models must be a non-empty array of model ids")
      }
    } else {
      if (typeof body.model !== "string" || body.model.trim() === "") throw httpError(400, "invalid_request", "model must be a non-empty string")
      if (!runtime.catalog.hasModel(body.provider, body.model)) {
        throw httpError(404, "unknown_model", `未知模型: ${body.provider}/${body.model}`)
      }
    }
    for (const field of ["hidden", "blocked"] as const) {
      if (body[field] !== undefined && typeof body[field] !== "boolean") throw httpError(400, "invalid_request", `${field} must be a boolean`)
    }
    if (body.alias !== undefined && typeof body.alias !== "string") throw httpError(400, "invalid_request", "alias must be a string")
    if (body.pinned !== undefined && typeof body.pinned !== "boolean") throw httpError(400, "invalid_request", "pinned must be a boolean")
    if (body.note !== undefined && typeof body.note !== "string") throw httpError(400, "invalid_request", "note must be a string")
    const patch = {
      ...(body.hidden === undefined ? {} : { hidden: body.hidden as boolean }),
      ...(body.blocked === undefined ? {} : { blocked: body.blocked as boolean }),
      ...(body.alias === undefined ? {} : { alias: body.alias as string }),
      ...(body.pinned === undefined ? {} : { pinned: body.pinned as boolean }),
      ...(body.note === undefined ? {} : { note: body.note as string }),
    }
    if (Object.keys(patch).length === 0) throw httpError(400, "invalid_request", "no overlay field supplied (hidden, blocked, alias, pinned, note)")
    if (bulk) {
      const models = [...new Set((body.models as string[]).map(model => model.trim()))]
      const overlays = runtime.catalog.patchOverlays(body.provider, models, patch)
      if (overlays === undefined) throw httpError(404, "unknown_model", `未知模型: ${body.provider} 列表中有模型不存在`)
      sendJson(res, 200, { ok: true, updated: overlays.length })
      return
    }
    const overlay = runtime.catalog.patchOverlay(body.provider, body.model as string, patch)
    if (overlay === undefined) throw httpError(404, "unknown_model", `未知模型: ${body.provider}/${String(body.model)}`)
    sendJson(res, 200, { ok: true, overlay })
    return
  }
  sendJson(res, 405, openAiError("method not allowed", "invalid_request_error", "method_not_allowed"))
}

/** Fast initial payload: local catalog, keys, and usage; never waits on external balances. */
async function handleAdminBootstrap(runtime: Runtime, res: ServerResponse, url: URL): Promise<void> {
  const health = await runtime.preflightAll()
  const usage = readGatewayUsage(runtime.dataDir, {
    ...(daysOf(url) === undefined ? {} : { days: daysOf(url) }),
    now: runtime.now().getTime(),
    costOf: (row) => row.cacheTok === undefined
      ? undefined
      : row.provider !== null && row.model !== null
        ? runtime.pricing.costOf(row.provider, row.model, row.inTok, row.outTok, new Date(row.t), row.cacheTok)
        : undefined,
  })
  sendJson(res, 200, {
    generatedAt: runtime.now().toISOString(),
    providers: runtime.providersSummary(health),
    keys: runtime.keys.list(),
    usage,
    cost: {
      days: usage.days,
      fromDay: usage.fromDay,
      toDay: usage.toDay,
      costCny: usage.totals.costCny,
      costUsd: usage.totals.costUsd,
      unpriced: usage.totals.unpriced,
    },
    models: adminModelRows(runtime),
  })
}

async function handleAdminCatalogRefresh(runtime: Runtime, req: IncomingMessage, res: ServerResponse, method: string): Promise<void> {
  if (method !== "POST") {
    sendJson(res, 405, openAiError("method not allowed", "invalid_request_error", "method_not_allowed"))
    return
  }
  const body = await readJsonBody(req, true)
  if (body !== undefined && !isRecord(body)) throw httpError(400, "invalid_request", "request body must be a JSON object")
  const providerRaw = isRecord(body) ? body.provider : undefined
  if (providerRaw !== undefined && !isGatewayProviderId(providerRaw)) throw httpError(400, "invalid_provider", "provider must be a known gateway provider")
  const provider = providerRaw === undefined ? undefined : providerRaw as GatewayProviderId
  const results = await runtime.catalog.refresh({ ...(provider === undefined ? {} : { provider }), force: true })
  sendJson(res, 200, {
    ok: results.every((result) => result.ok || result.skipped === true),
    results,
    refreshedAt: runtime.now().toISOString(),
  })
}

async function handleAdminOverview(runtime: Runtime, res: ServerResponse, url: URL): Promise<void> {
  const health = await runtime.preflightAll()
  const usage = readGatewayUsage(runtime.dataDir, {
    ...(daysOf(url) === undefined ? {} : { days: daysOf(url) }),
    now: runtime.now().getTime(),
    costOf: (row) => row.cacheTok === undefined
      ? undefined
      : row.provider !== null && row.model !== null
        ? runtime.pricing.costOf(row.provider, row.model, row.inTok, row.outTok, new Date(row.t), row.cacheTok)
        : undefined,
  })
  const balance = await runtime.balance.get()
  const fx = runtime.config.pricing?.fx
  sendJson(res, 200, {
    models: runtime.catalog.modelsFor(),
    providers: runtime.providersSummary(health),
    keys: runtime.keys.list(),
    usage,
    cost: {
      days: usage.days,
      fromDay: usage.fromDay,
      toDay: usage.toDay,
      costCny: usage.totals.costCny,
      costUsd: usage.totals.costUsd,
      unpriced: usage.totals.unpriced,
    },
    balance: {
      ...balance,
      ...(fx === undefined ? {} : { fx: { from: fx.from, to: fx.to, rate: fx.rate } }),
    },
    generatedAt: runtime.now().toISOString(),
  })
}

async function handleAdminBalance(runtime: Runtime, res: ServerResponse): Promise<void> {
  const summary = await runtime.balance.get()
  const fx = runtime.config.pricing?.fx
  sendJson(res, 200, {
    ...summary,
    refreshing: runtime.balance.refreshing,
    ...(fx === undefined ? {} : { fx: { from: fx.from, to: fx.to, rate: fx.rate } }),
  })
}

async function handleAdmin(runtime: Runtime, req: IncomingMessage, res: ServerResponse, url: URL, method: string): Promise<void> {
  if (!authorizeAdmin(runtime, req, res)) return
  const path = url.pathname
  if (path === "/admin/keys") {
    await handleAdminKeys(runtime, req, res, url, method)
    return
  }
  if (path.startsWith("/admin/keys/") && method === "DELETE") {
    await handleAdminKeys(runtime, req, res, url, method, decodeURIComponent(path.slice("/admin/keys/".length)))
    return
  }
  if (path === "/admin/providers") {
    await handleAdminProviders(runtime, req, res, method)
    return
  }
  if (path === "/admin/models") {
    await handleAdminModels(runtime, req, res, url, method)
    return
  }
  if (path === "/admin/catalog/refresh") {
    await handleAdminCatalogRefresh(runtime, req, res, method)
    return
  }
  if (path === "/admin/bootstrap") {
    if (method !== "GET") {
      sendJson(res, 405, openAiError("method not allowed", "invalid_request_error", "method_not_allowed"))
      return
    }
    await handleAdminBootstrap(runtime, res, url)
    return
  }
  if (path === "/admin/overview") {
    if (method !== "GET") {
      sendJson(res, 405, openAiError("method not allowed", "invalid_request_error", "method_not_allowed"))
      return
    }
    await handleAdminOverview(runtime, res, url)
    return
  }
  if (path === "/admin/balance") {
    if (method !== "GET") {
      sendJson(res, 405, openAiError("method not allowed", "invalid_request_error", "method_not_allowed"))
      return
    }
    await handleAdminBalance(runtime, res)
    return
  }
  if (path === "/admin/usage") {
    if (method !== "GET") {
      sendJson(res, 405, openAiError("method not allowed", "invalid_request_error", "method_not_allowed"))
      return
    }
    const days = daysOf(url)
    const usage = readGatewayUsage(runtime.dataDir, {
      ...(days === undefined ? {} : { days }),
      now: runtime.now().getTime(),
      costOf: (row) => row.cacheTok === undefined
        ? undefined
        : row.provider !== null && row.model !== null
          ? runtime.pricing.costOf(row.provider, row.model, row.inTok, row.outTok, new Date(row.t), row.cacheTok)
          : undefined,
    })
    sendJson(res, 200, { ...usage, generatedAt: runtime.now().toISOString() })
    return
  }
  sendJson(res, 404, openAiError("not found", "invalid_request_error", "not_found"))
}

// ---------------------------------------------------------------------------
// Request dispatch
// ---------------------------------------------------------------------------

async function handleHttp(runtime: Runtime, req: IncomingMessage, res: ServerResponse): Promise<void> {
  let url: URL
  try {
    url = new URL(req.url ?? "/", "http://127.0.0.1")
  } catch {
    sendJson(res, 400, openAiError("invalid request URL", "invalid_request_error", "invalid_request"))
    return
  }
  const method = (req.method ?? "GET").toUpperCase()
  const path = url.pathname
  try {
    if (path === "/healthz") {
      if (method !== "GET") {
        sendJson(res, 405, openAiError("method not allowed", "invalid_request_error", "method_not_allowed"))
        return
      }
      await handleHealth(runtime, res)
      return
    }
    if (path === "/v1/models") {
      if (method !== "GET") {
        sendJson(res, 405, openAiError("method not allowed", "invalid_request_error", "method_not_allowed"))
        return
      }
      handleV1Models(runtime, req, res)
      return
    }
    if (path === "/v1/messages/count_tokens") {
      if (method !== "POST") {
        sendJson(res, 405, openAiError("method not allowed", "invalid_request_error", "method_not_allowed"))
        return
      }
      await handleAnthropicCountTokens(runtime, req, res)
      return
    }
    if (path === "/v1/messages") {
      if (method !== "POST") {
        sendJson(res, 405, openAiError("method not allowed", "invalid_request_error", "method_not_allowed"))
        return
      }
      await handleAnthropicMessages(runtime, req, res)
      return
    }
    if (path === "/v1/responses") {
      if (method !== "POST") {
        sendJson(res, 405, openAiError("method not allowed", "invalid_request_error", "method_not_allowed"))
        return
      }
      await handleResponses(runtime, req, res)
      return
    }
    if (path === "/v1/chat/completions") {
      if (method !== "POST") {
        sendJson(res, 405, openAiError("method not allowed", "invalid_request_error", "method_not_allowed"))
        return
      }
      await handleChat(runtime, req, res)
      return
    }
    if (path === "/admin" || path.startsWith("/admin/")) {
      await handleAdmin(runtime, req, res, url, method)
      return
    }
    sendJson(res, 404, openAiError("not found", "invalid_request_error", "not_found"))
  } catch (error) {
    if (error instanceof Error && "status" in error && "code" in error && "type" in error) {
      const err = error as HttpError
      sendJson(res, err.status, openAiError(err.message, err.type, err.code))
      return
    }
    runtime.logger.error(`request failed: ${safeMessage(error, 200)}`)
    if (!res.headersSent) {
      sendJson(res, 500, openAiError("gateway internal error", "api_error", "other"))
    } else if (!res.writableEnded && !res.destroyed) {
      try {
        res.end()
      } catch {
        // ignore
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Gateway construction
// ---------------------------------------------------------------------------

function loadEffectiveConfig(options: GatewayOptions, dataDir: string, env: Readonly<Record<string, string | undefined>>): GatewayConfig {
  let base: GatewayConfig
  if (typeof options.config === "string") {
    base = loadGatewayConfig({ configPath: options.config, dataDir, createIfMissing: false }).config
  } else if (options.config !== undefined) {
    base = parseGatewayConfig(options.config)
  } else {
    const loaded = loadGatewayConfig({
      ...(options.configPath === undefined ? {} : { configPath: options.configPath }),
      dataDir,
      createIfMissing: options.configPath === undefined,
    })
    base = loaded.config
  }
  const host = assertLoopbackHost(options.host ?? base.host)
  const port = options.port ?? base.port
  if (typeof port !== "number" || !Number.isInteger(port) || port < 0 || port > 65535) {
    throw new GatewayConfigError("port must be an integer between 0 and 65535")
  }
  void env
  return { ...base, host, port }
}

/**
 * Create a gateway handle. Validation and store loading happen synchronously;
 * call `listen()` to bind the loopback port.
 * @param options - config, data directory, injection seams, and overrides.
 */
export function createGateway(options: GatewayOptions = {}): Gateway {
  const env = options.env ?? process.env
  const home = options.home ?? homedir()
  const dataDir = options.dataDir ?? defaultDataDir(env, home)
  ensurePrivateDir(dataDir)
  const config = loadEffectiveConfig(options, dataDir, env)
  const logger = options.logger ?? createLogger()
  const now = options.now ?? (() => new Date())
  const fetchImpl = options.fetchImpl ?? fetch
  const credentials = new CredentialResolver({
    env,
    homeDir: home,
    dataDir,
    ...(options.useLocalCliCredentials === undefined ? {} : { useLocalCliCredentials: options.useLocalCliCredentials }),
    ...(options.readKeychain === undefined ? {} : { readKeychain: options.readKeychain }),
    logger,
  })
  const upstreams = createPrivateUpstreams({
    config,
    credentials,
    fetchImpl,
    ...(options.upstreams === undefined ? {} : { injected: options.upstreams }),
  })
  const catalog = new GatewayCatalog({ config, dataDir, credentials, fetchImpl, now, upstreams, logger })
  const keys = new KeyStore(join(dataDir, "gateway-keys.json"))
  const pricing = new PriceCatalog(config.pricing)
  const balance = new BalanceAggregator({
    config,
    credentials,
    fetchImpl,
    now,
    logger,
    ...(options.balanceAdapters === undefined ? {} : { adapters: options.balanceAdapters }),
  })

  /** Credential preflight cache lifetime; expired entries serve stale while refreshing in background. */
  const PREFLIGHT_TTL_MS = 5 * 60_000
  let preflightCache: { at: number; map: Map<GatewayProviderId, CredentialPreflight> } | undefined
  let preflightInflight: Promise<Map<GatewayProviderId, CredentialPreflight>> | undefined
  const computePreflight = async (): Promise<Map<GatewayProviderId, CredentialPreflight>> => {
    const map = new Map<GatewayProviderId, CredentialPreflight>()
    for (const provider of GATEWAY_PROVIDER_IDS) {
      const cfg = config.providers[provider]
      const kind = providerKind(provider)
      let entry: CredentialPreflight
      if (kind === "agent" && provider !== "workbuddy-agent") {
        const upstream = upstreams.get(provider as PrivateProviderId)
        if (upstream === undefined) {
          entry = { status: "missing", reason: "upstream unavailable" }
        } else {
          try {
            const credential = await upstream.credentials.resolve()
            entry = credential === undefined || credential.value === ""
              ? { status: "missing", reason: "local login state or credential is missing" }
              : { status: "ready", source: upstream.credentials.kind }
          } catch (error) {
            entry = { status: "invalid", reason: safeMessage(error, 120) }
          }
        }
      } else {
        entry = credentials.preflightStandard(provider, cfg)
      }
      map.set(provider, entry)
    }
    return map
  }
  const refreshPreflightInBackground = (): void => {
    if (preflightInflight !== undefined) return
    preflightInflight = computePreflight()
      .then((map) => {
        preflightCache = { at: now().getTime(), map }
        return map
      })
      .catch((error) => {
        logger.warn(`credential preflight refresh failed: ${safeMessage(error, 120)}`)
        return preflightCache?.map ?? new Map<GatewayProviderId, CredentialPreflight>()
      })
      .finally(() => {
        preflightInflight = undefined
      })
  }
  const preflightAll = async (force = false): Promise<Map<GatewayProviderId, CredentialPreflight>> => {
    const current = now().getTime()
    if (!force && preflightCache !== undefined) {
      if (current - preflightCache.at >= PREFLIGHT_TTL_MS) refreshPreflightInBackground()
      return preflightCache.map
    }
    if (!force && preflightInflight !== undefined) return preflightInflight
    const map = await computePreflight()
    preflightCache = { at: now().getTime(), map }
    return map
  }

  let server: Server
  const runtime: Runtime = {
    config,
    dataDir,
    env,
    now,
    logger,
    fetchImpl,
    keys,
    credentials,
    pricing,
    balance,
    catalog,
    upstreams,
    boundPort: () => {
      const address = server.address()
      return address !== null && typeof address === "object" ? address.port : undefined
    },
    preflightAll,
    providersSummary: (health) => {
      const rows = catalog.rows()
      return GATEWAY_PROVIDER_IDS.map((id) => {
        const state = catalog.providerState(id)
        const cfg = config.providers[id]
        const models = rows.filter((row) => row.provider === id && row.inCatalog && row.status !== "gone")
        const available = models.filter((row) => row.providerEnabled && row.served && !row.hidden && !row.blocked).length
        const credential = health.get(id)
        return {
          provider: id,
          displayName: PROVIDER_LABELS[id],
          kind: providerKind(id),
          enabled: state?.enabled ?? true,
          modelCount: models.length,
          availableCount: available,
          credential: credential?.status ?? "missing",
          ...(credential?.source === undefined ? {} : { credentialSource: credential.source }),
          ...(credential?.reason === undefined ? {} : { credentialReason: credential.reason }),
          ...(state?.lastSyncedAt === undefined ? {} : { lastSyncedAt: state.lastSyncedAt }),
          ...(state?.lastError === undefined ? {} : { lastError: safeMessage(state.lastError, 200), stale: true }),
          ...(state?.lastError === undefined ? { stale: false } : {}),
          baseURL: cfg.baseURL ?? null,
          apiKeyEnv: cfg.apiKeyEnv ?? [],
        }
      })
    },
  }

  server = createServer((req, res) => {
    void handleHttp(runtime, req, res).catch((error) => {
      logger.error(`unhandled request error: ${safeMessage(error, 200)}`)
      if (!res.headersSent) sendJson(res, 500, openAiError("gateway internal error", "api_error", "other"))
      else if (!res.writableEnded && !res.destroyed) {
        try {
          res.end()
        } catch {
          // ignore
        }
      }
    })
  })

  let timer: NodeJS.Timeout | undefined
  const address = (): GatewayAddress | undefined => {
    const bound = server.address()
    if (bound === null || typeof bound !== "object") return undefined
    const host = config.host === "::1" ? "[::1]" : config.host
    return { host: config.host, port: bound.port, url: `http://${host}:${String(bound.port)}` }
  }

  const listen = async (): Promise<GatewayAddress> => {
    if (!server.listening) {
      await new Promise<void>((resolve, reject) => {
        const onError = (error: Error): void => reject(error)
        server.once("error", onError)
        server.listen({ host: config.host, port: config.port }, () => {
          server.removeListener("error", onError)
          resolve()
        })
      })
    }
    if (timer === undefined && config.catalogRefreshIntervalMs > 0) {
      timer = setInterval(() => {
        void catalog.refresh({ force: false }).catch((error) => {
          logger.warn(`scheduled catalog refresh failed: ${safeMessage(error, 160)}`)
        })
      }, config.catalogRefreshIntervalMs)
      timer.unref?.()
    }
    await preflightAll(true)
    const current = address()
    if (current === undefined) throw new Error("gateway server is not bound")
    return current
  }

  const close = async (): Promise<void> => {
    if (timer !== undefined) {
      clearInterval(timer)
      timer = undefined
    }
    if (!server.listening) return
    await new Promise<void>((resolve) => {
      let settled = false
      const finish = (): void => {
        if (!settled) {
          settled = true
          resolve()
        }
      }
      server.close(() => finish())
      server.closeIdleConnections()
      const force = setTimeout(() => {
        server.closeAllConnections()
        finish()
      }, 1_500)
      force.unref?.()
    })
  }

  const refreshCatalog: Gateway["refreshCatalog"] = (refreshOptions = {}) => catalog.refresh({
    ...(refreshOptions.provider === undefined ? {} : { provider: refreshOptions.provider }),
    force: refreshOptions.force ?? true,
    ...(refreshOptions.signal === undefined ? {} : { signal: refreshOptions.signal }),
  })

  const start = async (): Promise<GatewayAddress> => {
    const current = await listen()
    const results = await refreshCatalog({ force: true })
    const failed = results.filter((result) => !result.ok).map((result) => result.provider)
    logger.info(`catalog refresh: ${String(results.filter((result) => result.ok).length)}/${String(results.length)} providers ok${failed.length === 0 ? "" : ` (failed: ${failed.join(", ")})`}`)
    logger.info(`listening on ${current.url} (data: ${dataDir})`)
    return current
  }

  return {
    config,
    dataDir,
    catalog,
    keys,
    credentials,
    pricing,
    balance,
    upstreams,
    server,
    start,
    listen,
    stop: close,
    close,
    address,
    refreshCatalog,
    preflight: (force = false) => preflightAll(force),
  }
}

/** Re-exported for tests that assert private provider ids. */
export const GATEWAY_PRIVATE_PROVIDER_IDS = PRIVATE_PROVIDER_IDS
