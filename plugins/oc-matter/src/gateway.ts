/**
 * Gateway from plugin RPC calls to the standalone Matter data service.
 *
 * Keeps the HTTP, token and SSE concerns in the server part and always returns
 * a Matter envelope so the desktop view handles one error shape.
 *
 * @module @matter/oc-matter/gateway
 */

import { normalizeBaseUrl, resolveConfig, type MatterConnectionConfig, type MatterEnv } from "./config.js"
import { MatterHttpClient } from "./client.js"
import { fail, MatterCallError, ok, PLUGIN_ERROR_CODES, type MatterResult } from "./errors.js"
import { MatterEventBridge, type EventPollResult } from "./events.js"

/** Options for {@link MatterGateway}. */
export interface MatterGatewayOptions {
  /** Plugin options from `opencode.json`. */
  readonly options: unknown
  /** Environment variables; defaults to `process.env`. */
  readonly env?: MatterEnv
  /** Fetch implementation override. */
  readonly fetchImpl?: typeof fetch
  /** HTTP timeout in milliseconds. */
  readonly timeoutMs?: number
  /** Event bridge override, mainly for tests. */
  readonly bridge?: MatterEventBridge
  /** Maximum buffered SSE frames. */
  readonly maxBuffer?: number
}

/** Namespaces backed by Matter service endpoints. */
const BACKEND_NAMESPACES = new Set(["matterIssues", "matterProjects", "matterDocuments", "matterReferences", "matterIdentity"])

/** Translate any thrown value to a plugin failure envelope. */
function failureOf(error: unknown): MatterResult<never> {
  if (error instanceof MatterCallError) {
    const code =
      error.code === PLUGIN_ERROR_CODES.unauthorized
        ? PLUGIN_ERROR_CODES.unauthorized
        : error.code === PLUGIN_ERROR_CODES.invalidResponse
          ? PLUGIN_ERROR_CODES.invalidResponse
          : PLUGIN_ERROR_CODES.unreachable
    return fail(code, error.message, error.details)
  }
  return fail(PLUGIN_ERROR_CODES.unreachable, error instanceof Error ? error.message : String(error))
}

/** Move a plain record argument object; anything else becomes `{}`. */
function recordOf(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {}
  return value as Record<string, unknown>
}

/** Server-part gateway over one plugin configuration. */
export class MatterGateway {
  private readonly env: MatterEnv
  private readonly bridge: MatterEventBridge

  constructor(private readonly options: MatterGatewayOptions) {
    this.env = options.env ?? process.env
    this.bridge =
      options.bridge ??
      new MatterEventBridge({
        resolve: () => this.config(),
        ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
        ...(options.maxBuffer === undefined ? {} : { maxBuffer: options.maxBuffer }),
      })
  }

  /** Current connection settings. */
  config(): MatterConnectionConfig {
    return resolveConfig(this.options.options, this.env)
  }

  /** Stop the SSE connection. */
  async stop(): Promise<void> {
    await this.bridge.stop()
  }

  /** Handle one RPC call by namespace and method. */
  async call(namespace: string, method: string, args: unknown): Promise<MatterResult<unknown>> {
    try {
      if (namespace === "matterEvents" && method === "poll") return await this.pollEvents(recordOf(args))
      if (namespace === "matterSystem" && method === "status") return this.status()
      if (namespace === "matterSystem" && method === "test") return await this.test()
      if (!BACKEND_NAMESPACES.has(namespace)) {
        return fail("matter/invalid-request", `unknown Matter namespace: ${namespace}`)
      }
      return await this.backendCall(`${namespace}/${method}`, recordOf(args))
    } catch (error) {
      return failureOf(error)
    }
  }

  /** Build a client for a configured connection. */
  private clientFor(config: MatterConnectionConfig): MatterHttpClient {
    if (config.baseUrl === undefined || config.token === undefined) {
      throw new MatterCallError(PLUGIN_ERROR_CODES.notConfigured, config.problem ?? "Matter connection is not configured")
    }
    return new MatterHttpClient({
      baseUrl: config.baseUrl,
      token: config.token,
      ...(this.options.fetchImpl === undefined ? {} : { fetchImpl: this.options.fetchImpl }),
      ...(this.options.timeoutMs === undefined ? {} : { timeoutMs: this.options.timeoutMs }),
    })
  }

  /** Forward one JSON endpoint and preserve the service envelope. */
  private async backendCall(endpoint: string, args: Record<string, unknown>): Promise<MatterResult<unknown>> {
    const config = this.config()
    if (!config.configured) return fail(PLUGIN_ERROR_CODES.notConfigured, config.problem ?? "Matter connection is not configured")
    const client = this.clientFor(config)
    const response = await client.callRaw(endpoint, args)
    if (response.status === 401 || (response.envelope?.ok === false && response.envelope.error.code === "identity/unauthorized")) {
      const message = response.envelope?.ok === false ? response.envelope.error.message : "Matter personal token was rejected"
      return fail(PLUGIN_ERROR_CODES.unauthorized, message)
    }
    if (response.envelope === undefined) {
      return fail(PLUGIN_ERROR_CODES.invalidResponse, `Matter service answered an invalid envelope (HTTP ${String(response.status)})`)
    }
    return response.envelope
  }

  /** Return connection diagnostics without exposing the token. */
  private status(): MatterResult<unknown> {
    const config = this.config()
    return ok({
      configured: config.configured,
      baseUrl: config.baseUrl ?? null,
      tokenEnv: config.tokenEnv,
      hasToken: Boolean(config.token),
      problem: config.problem ?? null,
      events: this.bridge.status(),
    })
  }

  /** Check health and authentication with one read call. */
  private async test(): Promise<MatterResult<unknown>> {
    const config = this.config()
    if (!config.configured) return fail(PLUGIN_ERROR_CODES.notConfigured, config.problem ?? "Matter connection is not configured")
    const client = this.clientFor(config)
    const health = await client.request("/healthz", { method: "GET" })
    if (!health.ok) {
      return fail(PLUGIN_ERROR_CODES.unreachable, `Matter service health check failed (HTTP ${String(health.status)})`)
    }
    const probe = await client.callRaw("matterIssues/list", {})
    if (probe.status === 401 || (probe.envelope?.ok === false && probe.envelope.error.code === "identity/unauthorized")) {
      return fail(PLUGIN_ERROR_CODES.unauthorized, "Matter personal token was rejected")
    }
    if (probe.envelope?.ok === false) return probe.envelope
    return ok({
      baseUrl: config.baseUrl ?? null,
      tokenEnv: config.tokenEnv,
      health: true,
      authenticated: true,
    })
  }

  /** Poll the event cursor. */
  private async pollEvents(args: Record<string, unknown>): Promise<MatterResult<EventPollResult>> {
    const config = this.config()
    if (!config.configured) return fail(PLUGIN_ERROR_CODES.notConfigured, config.problem ?? "Matter connection is not configured")
    this.bridge.ensureStarted()
    const status = this.bridge.status()
    if (status.state === "not-configured") {
      return fail(PLUGIN_ERROR_CODES.notConfigured, status.message ?? config.problem ?? "Matter connection is not configured")
    }
    if (status.state === "unauthorized") {
      return fail(PLUGIN_ERROR_CODES.unauthorized, status.message ?? "Matter personal token was rejected")
    }
    const since = typeof args["since"] === "number" && Number.isFinite(args["since"]) ? args["since"] : 0
    const limit = typeof args["limit"] === "number" && Number.isFinite(args["limit"]) ? args["limit"] : undefined
    return ok(limit === undefined ? this.bridge.poll(since) : this.bridge.poll(since, limit))
  }
}

/** Normalize a base URL for external callers (configuration diagnostics). */
export { normalizeBaseUrl }
