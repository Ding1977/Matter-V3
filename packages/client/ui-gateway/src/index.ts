/**
 * Host entry for `@matter/ui-gateway`.
 *
 * Registers the same-origin `/matter/gateway/*` proxy on the DSH webserver when
 * one is present. Compositions without a webserver (for example a plain
 * `matter-server` process) skip registration without failing.
 *
 * @module @matter/ui-gateway
 */

import z from "@deepseek-ai/schemastery"
import {
  DEFAULT_ADMIN_KEY_ENV,
  DEFAULT_GATEWAY_URL,
  DEFAULT_TIMEOUT_MS,
  registerGatewayProxy,
  type GatewayProxyOptions,
  type GatewayWebServerLike,
} from "./proxy.ts"

/** Cordis plugin name. */
export const name = "ui-gateway"

/** Validated Host config for the gateway admin proxy. */
export const Config = z.object({
  gatewayUrl: z.string().default(DEFAULT_GATEWAY_URL).description("Loopback origin serving the model gateway (for example http://127.0.0.1:4320)."),
  adminKeyEnv: z.string().default(DEFAULT_ADMIN_KEY_ENV).description("Environment variable holding the optional gateway admin key."),
  timeoutMs: z.number().min(100).max(120000).default(DEFAULT_TIMEOUT_MS).description("Upper bound for one proxied admin request in milliseconds."),
})

/** Minimal Cordis Host context used by the plugin. */
export interface GatewayHostContext {
  inject?(dependencies: readonly string[], callback: (scope: GatewayHostScope) => void): void
}

/** Scope passed to `ctx.inject(["webServer"], ...)`. */
export interface GatewayHostScope {
  readonly webServer?: GatewayWebServerLike
  get?(name: string): unknown
  effect?(execute: () => () => void, label?: string): void
}

/** Host config accepted by {@link apply}; every field is optional. */
export interface GatewayHostConfig {
  /** Loopback gateway origin. */
  readonly gatewayUrl?: string
  /** Environment variable name for the optional admin key. */
  readonly adminKeyEnv?: string
  /** Upstream timeout in milliseconds. */
  readonly timeoutMs?: number
}

/**
 * Register the admin proxy on the DSH webserver when available.
 * @param ctx - Cordis Host context.
 * @param config - optional gateway origin, admin key env and timeout overrides.
 */
export function apply(ctx: GatewayHostContext, config: GatewayHostConfig = {}): void {
  if (typeof ctx.inject !== "function") return
  const options: GatewayProxyOptions = {
    ...(config.gatewayUrl === undefined ? {} : { gatewayUrl: config.gatewayUrl }),
    ...(config.adminKeyEnv === undefined ? {} : { adminKeyEnv: config.adminKeyEnv }),
    ...(config.timeoutMs === undefined ? {} : { timeoutMs: config.timeoutMs }),
  }
  ctx.inject(["webServer"], (webCtx) => {
    const webServer = webCtx.webServer ?? (webCtx.get?.("webServer") as GatewayWebServerLike | undefined)
    if (webServer === undefined || typeof webServer.register !== "function") return
    if (typeof webCtx.effect === "function") {
      webCtx.effect(() => registerGatewayProxy(webServer, options), "ui-gateway: admin proxy route")
    } else {
      registerGatewayProxy(webServer, options)
    }
  })
}

export {
  DEFAULT_ADMIN_KEY_ENV,
  DEFAULT_GATEWAY_URL,
  DEFAULT_TIMEOUT_MS,
  MAX_REQUEST_BODY_BYTES,
  MAX_RESPONSE_BODY_BYTES,
  PROXY_PREFIX,
  createGatewayAdminProxy,
  normalizeGatewayUrl,
  proxyError,
  registerGatewayProxy,
  resolveAdminRequest,
  type GatewayProxyOptions,
  type GatewayWebServerLike,
  type ProxyRejection,
  type ResolvedAdminRequest,
  type ResolveAdminResult,
} from "./proxy.ts"
