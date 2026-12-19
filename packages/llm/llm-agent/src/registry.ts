/**
 * Route registration and preflight for agent upstreams.
 *
 * Registration reads the credential, observes the vendor catalog, validates
 * the upstream tables, and only then calls `ctx.llm.registerAdapter`. A route
 * that fails any step is reported and left unregistered; `shadow` mode never
 * registers an adapter at all.
 *
 * @module @matter/llm-agent/registry
 */

import type {
  AdapterRegistrationHandle,
  LlmAdapter,
  LlmModelInfo,
  LlmProviderInfo,
  LlmResolvedModelInfo,
} from "@deepseek-ai/dsh-llm"
import type { AttachmentStore } from "@deepseek-ai/dsh-attachment"
import type { AgentUpstream } from "./contract.ts"
import { AgentAdapter } from "./adapter.ts"
import { AgentCatalogCache, AgentCatalogError, findAgentModel } from "./catalog.ts"
import { AgentDiagnosticSink, type AgentDiagnostic, type AgentDiagnosticCode } from "./diagnostics.ts"
import { AgentFailureError } from "./failure.ts"
import { validateAgentUpstream } from "./validate.ts"

/** Whether the registry may mount adapters. */
export type AgentMode = "shadow" | "live"

/** One route the host wants to expose through the agent registry. */
export interface AgentRouteDescriptor {
  /** Route kind discriminator; agent routes never materialize a pi-ai profile. */
  readonly kind: "agent"
  /** Registered route id. */
  readonly provider: string
  /** Vendor protocol id. */
  readonly upstream: string
  /** Optional selector label; defaults to the upstream display name. */
  readonly displayName?: string
  /** Model id used when a caller omits one, when the host supports it. */
  readonly defaultModel?: string
  /** Settings namespace that owns this route's profile. */
  readonly settingsNs: string
}

/** The subset of `LlmRuntime` the registry uses. */
export interface AgentLlm {
  /** Register one adapter for a batch of route ids. */
  registerAdapter(providers: string[], adapter: LlmAdapter): AdapterRegistrationHandle
  /** Current provider routes, used for collision checks. */
  listProviders(): LlmProviderInfo[]
}

/** Observable state of one configured route. */
export interface AgentUpstreamStatus {
  /** Registered route id. */
  readonly provider: string
  /** Vendor protocol id. */
  readonly upstream: string
  /** Registry mode. */
  readonly mode: AgentMode
  /** Whether an adapter currently owns the route. */
  readonly registered: boolean
  /** Credential preflight result. */
  readonly credential: "ready" | "missing" | "invalid"
  /** Catalog preflight result. */
  readonly catalog: "ready" | "empty" | "failed"
}

/** Construction options for one registry. */
export interface AgentRegistryOptions {
  /** LLM runtime that receives adapters. */
  readonly llm: AgentLlm
  /** Initial route set. */
  readonly routes: readonly AgentRouteDescriptor[]
  /** Vendor upstreams keyed by `id`. */
  readonly upstreams: readonly AgentUpstream[]
  /** Shadow observes; live registers. */
  readonly mode: AgentMode
  /** Clock for credential expiry. */
  readonly now?: () => Date
  /** Catalog cache lifetime in milliseconds. */
  readonly catalogTtlMs?: number
  /** Attachment service that owns request image bytes; absent when unmounted. */
  readonly attachments?: AttachmentStore
  /** Shared diagnostic sink. */
  readonly diagnostics?: AgentDiagnosticSink
}

interface InspectedRoute {
  readonly upstream?: AgentUpstream
  readonly ready: boolean
  readonly status: AgentUpstreamStatus
}

/** Route registry for one host. */
export class AgentRegistry {
  private readonly options: AgentRegistryOptions
  private readonly sink: AgentDiagnosticSink
  private readonly upstreams: Map<string, AgentUpstream>
  private readonly caches = new Map<string, AgentCatalogCache>()
  private readonly handles = new Map<string, AdapterRegistrationHandle>()
  private readonly adapters = new Map<string, AgentAdapter>()
  private readonly servedByProvider = new Map<string, readonly string[]>()
  private readonly statusByProvider = new Map<string, AgentUpstreamStatus>()
  private routes: readonly AgentRouteDescriptor[]
  private started = false

  /**
   * @param options - runtime, routes, upstreams, mode, and clock.
   */
  constructor(options: AgentRegistryOptions) {
    this.options = options
    this.routes = options.routes
    this.upstreams = new Map(options.upstreams.map((upstream) => [upstream.id, upstream]))
    this.sink = options.diagnostics ?? new AgentDiagnosticSink({ now: options.now })
  }

  /** Preflight every route and register the live ones. */
  async start(): Promise<readonly AgentUpstreamStatus[]> {
    if (this.started) return this.statuses()
    this.started = true
    this.rejectDuplicateConfiguration()
    for (const route of this.routes) await this.apply(route)
    return this.statuses()
  }

  /** Current route statuses in configuration order. */
  statuses(): readonly AgentUpstreamStatus[] {
    return this.routes.flatMap((route) => {
      const status = this.statusByProvider.get(route.provider)
      return status === undefined ? [] : [status]
    })
  }

  /** Retained diagnostics. */
  diagnostics(): readonly AgentDiagnostic[] {
    return this.sink.list()
  }

  /**
   * Apply the model-settings allowlist to one configured route.
   * @param provider - route id; unknown ids are ignored.
   * @param models - allowed model ids, or undefined to clear the restriction.
   */
  setServedModels(provider: string, models: readonly string[] | undefined): void {
    if (!this.routes.some((route) => route.provider === provider)) return
    if (models === undefined) this.servedByProvider.delete(provider)
    else this.servedByProvider.set(provider, [...new Set(models)])
    this.adapters.get(provider)?.setServedModels(models)
  }

  /**
   * Read one registered route's upstream catalog independent of the
   * model-settings allowlist.
   * @param provider - registered route id.
   * @param signal - cancellation for the vendor listing request.
   * @returns every model the adapter advertises upstream.
   */
  async catalogModels(provider: string, signal?: AbortSignal): Promise<readonly LlmModelInfo[]> {
    return this.registeredAdapter(provider).catalogModels(provider, signal)
  }

  /**
   * Resolve exact upstream model facts independent of the model-settings allowlist.
   * @param provider - registered route id.
   * @param model - exact model id.
   * @param signal - cancellation for the vendor listing request.
   * @returns resolved facts from the upstream catalog.
   */
  async resolveCatalogModel(
    provider: string,
    model: string,
    signal?: AbortSignal,
  ): Promise<LlmResolvedModelInfo> {
    return this.registeredAdapter(provider).resolveCatalogModel(provider, model, signal)
  }

  /** Record one diagnostic from a caller that owns a later operation. */
  report(level: AgentDiagnostic["level"], code: AgentDiagnosticCode, message: string, provider?: string): void {
    this.sink.add(level, code, message, provider)
  }

  /** Replace the route set, keeping adapters whose route id and upstream did not change. */
  async reload(routes: readonly AgentRouteDescriptor[]): Promise<readonly AgentUpstreamStatus[]> {
    if (!this.started) return this.start()
    this.rejectDuplicateConfiguration(routes)
    const next = new Map(routes.map((route) => [route.provider, route]))
    const previous = new Map(this.routes.map((route) => [route.provider, route]))
    for (const [provider, handle] of this.handles) {
      const route = next.get(provider)
      const before = previous.get(provider)
      if (route === undefined || (before !== undefined && before.upstream !== route.upstream)) {
        handle()
        this.handles.delete(provider)
        this.adapters.delete(provider)
        this.statusByProvider.delete(provider)
      }
    }
    for (const provider of [...this.servedByProvider.keys()]) {
      const route = next.get(provider)
      const before = previous.get(provider)
      if (route === undefined || (before !== undefined && before.upstream !== route.upstream)) {
        this.servedByProvider.delete(provider)
      }
    }
    this.routes = routes
    for (const route of routes) await this.apply(route)
    return this.statuses()
  }

  /** Release every adapter this registry registered. */
  dispose(): void {
    for (const handle of this.handles.values()) handle()
    this.handles.clear()
    this.adapters.clear()
    this.servedByProvider.clear()
    this.statusByProvider.clear()
    this.started = false
  }

  private registeredAdapter(provider: string): AgentAdapter {
    const adapter = this.adapters.get(provider)
    if (adapter !== undefined) return adapter
    throw new AgentFailureError({
      code: "NO_ADAPTER",
      message: `agent route ${provider} is not registered`,
    })
  }

  private async apply(route: AgentRouteDescriptor): Promise<void> {
    const inspected = await this.inspect(route)
    this.statusByProvider.set(route.provider, inspected.status)
    if (!inspected.ready || inspected.upstream === undefined) {
      this.disposeRoute(route.provider)
      return
    }
    if (this.options.mode === "shadow") return
    const existing = this.handles.get(route.provider)
    if (existing !== undefined) {
      this.statusByProvider.set(route.provider, { ...inspected.status, registered: true })
      return
    }
    if (this.options.llm.listProviders().some((provider) => provider.id === route.provider)) {
      this.sink.add("error", "duplicate-route", `route ${route.provider} is already registered`, route.provider)
      this.statusByProvider.set(route.provider, { ...inspected.status, registered: false })
      return
    }
    try {
      const adapter = new AgentAdapter({
        upstream: inspected.upstream,
        provider: route.provider,
        ...(route.displayName === undefined ? {} : { displayName: route.displayName }),
        ...(this.options.attachments === undefined ? {} : { attachments: this.options.attachments }),
      })
      const served = this.servedByProvider.get(route.provider)
      if (served !== undefined) adapter.setServedModels(served)
      const handle = this.options.llm.registerAdapter([route.provider], adapter)
      this.handles.set(route.provider, handle)
      this.adapters.set(route.provider, adapter)
      this.statusByProvider.set(route.provider, { ...inspected.status, registered: true })
    } catch (error) {
      this.sink.add(
        "error",
        "registration-failed",
        error instanceof Error ? error.message : String(error),
        route.provider,
      )
      this.statusByProvider.set(route.provider, { ...inspected.status, registered: false })
    }
  }

  private async inspect(route: AgentRouteDescriptor): Promise<InspectedRoute> {
    const upstream = this.upstreams.get(route.upstream)
    if (upstream === undefined) {
      this.sink.add("error", "registration-failed", `unknown upstream ${route.upstream}`, route.provider)
      return {
        ready: false,
        status: {
          provider: route.provider,
          upstream: route.upstream,
          mode: this.options.mode,
          registered: false,
          credential: "missing",
          catalog: "failed",
        },
      }
    }
    const validation = validateAgentUpstream(upstream)
    if (validation.length > 0) {
      for (const message of validation) this.sink.add("error", "registration-failed", message, route.provider)
      return {
        upstream,
        ready: false,
        status: {
          provider: route.provider,
          upstream: route.upstream,
          mode: this.options.mode,
          registered: false,
          credential: "invalid",
          catalog: "failed",
        },
      }
    }
    const account = upstream.pool.accounts()[0]
    if (account === undefined) {
      this.sink.add("error", "credential-missing", `upstream ${route.upstream} has no account`, route.provider)
      return {
        upstream,
        ready: false,
        status: {
          provider: route.provider,
          upstream: route.upstream,
          mode: this.options.mode,
          registered: false,
          credential: "missing",
          catalog: "failed",
        },
      }
    }
    const credential = await this.resolveCredential(upstream, route.provider)
    if (credential !== "ready") {
      return {
        upstream,
        ready: false,
        status: {
          provider: route.provider,
          upstream: route.upstream,
          mode: this.options.mode,
          registered: false,
          credential,
          catalog: "failed",
        },
      }
    }
    try {
      const models = await this.cacheFor(upstream).models(account)
      if (route.defaultModel !== undefined && findAgentModel(models, route.defaultModel) === undefined) {
        this.sink.add(
          "error",
          "catalog-failed",
          `default model ${route.defaultModel} is not advertised`,
          route.provider,
        )
        return {
          upstream,
          ready: false,
          status: {
            provider: route.provider,
            upstream: route.upstream,
            mode: this.options.mode,
            registered: false,
            credential: "ready",
            catalog: "failed",
          },
        }
      }
      return {
        upstream,
        ready: true,
        status: {
          provider: route.provider,
          upstream: route.upstream,
          mode: this.options.mode,
          registered: false,
          credential: "ready",
          catalog: "ready",
        },
      }
    } catch (error) {
      const empty = error instanceof AgentCatalogError && error.kind === "empty"
      this.sink.add(
        "error",
        empty ? "catalog-empty" : "catalog-failed",
        error instanceof Error ? error.message : String(error),
        route.provider,
      )
      return {
        upstream,
        ready: false,
        status: {
          provider: route.provider,
          upstream: route.upstream,
          mode: this.options.mode,
          registered: false,
          credential: "ready",
          catalog: empty ? "empty" : "failed",
        },
      }
    }
  }

  private async resolveCredential(
    upstream: AgentUpstream,
    provider: string,
  ): Promise<"ready" | "missing" | "invalid"> {
    try {
      const credential = await upstream.credentials.resolve()
      if (credential === undefined || credential.value.trim() === "") {
        this.sink.add("error", "credential-missing", `upstream ${upstream.id} has no credential`, provider)
        return "missing"
      }
      const expiry = upstream.credentials.expiry?.(credential)
      if (expiry !== undefined && expiry.getTime() <= (this.options.now?.() ?? new Date()).getTime()) {
        this.sink.add("error", "credential-invalid", `upstream ${upstream.id} credential is expired`, provider)
        return "invalid"
      }
      return "ready"
    } catch (error) {
      this.sink.add(
        "error",
        "credential-invalid",
        error instanceof Error ? error.message : String(error),
        provider,
      )
      return "invalid"
    }
  }

  private cacheFor(upstream: AgentUpstream): AgentCatalogCache {
    const cached = this.caches.get(upstream.id)
    if (cached !== undefined) return cached
    const cache = new AgentCatalogCache(upstream, {
      ...(this.options.catalogTtlMs === undefined ? {} : { ttlMs: this.options.catalogTtlMs }),
    })
    this.caches.set(upstream.id, cache)
    return cache
  }

  private rejectDuplicateConfiguration(routes: readonly AgentRouteDescriptor[] = this.routes): void {
    const seen = new Set<string>()
    for (const route of routes) {
      if (seen.has(route.provider)) {
        this.sink.add("error", "duplicate-route", `duplicate route ${route.provider}`, route.provider)
      }
      seen.add(route.provider)
    }
  }

  private disposeRoute(provider: string): void {
    const handle = this.handles.get(provider)
    if (handle === undefined) return
    handle()
    this.handles.delete(provider)
    this.adapters.delete(provider)
  }
}
