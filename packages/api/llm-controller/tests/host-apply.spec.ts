import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { Context } from "@deepseek-ai/cordis"
import { afterEach, describe, expect, it, vi } from "vitest"
import { COMMANDCODE_MODELS_URL } from "../src/commandcode.ts"
import { apply } from "../src/host.ts"
import { OPENCODE_MODELS_URL } from "../src/opencode.ts"
import type { LlmAdminService, LlmAdminSnapshot } from "../src/remote.ts"

const AGENT = "agent-route"
const AGENT_MODEL_IDS = ["alpha", "beta", "gamma"] as const
const AGENT_MODELS = [
  { id: "alpha", name: "Alpha" },
  { id: "beta", name: "Beta" },
  { id: "gamma", name: "Gamma" },
] as const
const USAGE_URL = "https://opencode.ai/console/api/usage/cost-by-day"
const OPENCODE_BALANCE_URL = "https://opencode.ai/zen/go/v1/usage"
const ALLOWED_FETCH_URLS = new Set([
  OPENCODE_MODELS_URL,
  COMMANDCODE_MODELS_URL,
  USAGE_URL,
  OPENCODE_BALANCE_URL,
])

interface ServedCall {
  readonly provider: string
  readonly models: readonly string[] | undefined
}

interface AgentDetail {
  readonly provider: string
  readonly id: string
  readonly name: string
  readonly description: string
  readonly inputModalities: readonly ["text", "image"]
  readonly context: { readonly contextWindow: number }
  readonly defaultMaxTokens: number
  readonly reasoning: {
    readonly efforts: readonly { readonly id: string; readonly name: string }[]
    readonly defaultEffort: string
  }
}

interface FakeAgentService {
  readonly listUpstreams: () => readonly {
    readonly provider: string
    readonly credential: "ready" | "missing" | "invalid"
    readonly catalog: "ready" | "empty" | "failed"
    readonly registered: boolean
  }[]
  readonly setServedModels: (provider: string, models: readonly string[] | undefined) => void
  readonly catalogModels: (provider: string, signal?: AbortSignal) => Promise<readonly {
    readonly provider: string
    readonly id: string
    readonly name: string
    readonly description: string
    readonly inputModalities: readonly ["text", "image"]
  }[]>
  readonly resolveCatalogModel: (provider: string, model: string, signal?: AbortSignal) => Promise<AgentDetail>
  readonly quota: (provider: string, signal?: AbortSignal) => Promise<readonly {
    readonly id: string
    readonly label: string
    readonly unit: "requests" | "tokens" | "credits" | "percent"
    readonly used: number
    readonly limit?: number
  }[]>
  readonly billingFacts: (provider: string, signal?: AbortSignal) => Promise<{
    readonly multipliers: Readonly<Record<string, number>>
    readonly costs: Readonly<Record<string, {
      readonly input: number
      readonly output: number
      readonly cacheRead?: number
      readonly currency: string
    }>>
  }>
  readonly servedCalls: readonly ServedCall[]
  readonly catalogModelsCalls: readonly string[]
  readonly resolveCalls: readonly { readonly provider: string; readonly model: string }[]
  readonly billingCalls: readonly string[]
  readonly servedIds: () => readonly string[] | undefined
}

function createFakeAgentService(): FakeAgentService {
  const servedCalls: ServedCall[] = []
  const catalogModelsCalls: string[] = []
  const resolveCalls: { provider: string; model: string }[] = []
  const billingCalls: string[] = []
  let servedIds: readonly string[] | undefined
  const details = new Map<string, AgentDetail>(AGENT_MODELS.map((model) => [model.id, {
    provider: AGENT,
    id: model.id,
    name: model.name,
    description: `${model.name} agent model`,
    inputModalities: ["text", "image"] as const,
    context: { contextWindow: 200_000 },
    defaultMaxTokens: 8_192,
    reasoning: {
      efforts: [{ id: "low", name: "Low" }, { id: "high", name: "High" }],
      defaultEffort: "low",
    },
  }]))
  return {
    listUpstreams: () => [{
      provider: AGENT,
      credential: "ready",
      catalog: "ready",
      registered: true,
    }],
    setServedModels: (provider, models) => {
      servedCalls.push({ provider, models: models === undefined ? undefined : [...models] })
      if (provider !== AGENT) return
      servedIds = models === undefined ? undefined : [...models]
    },
    catalogModels: async (provider) => {
      catalogModelsCalls.push(provider)
      if (provider !== AGENT) throw new Error(`unknown agent route ${provider}`)
      return AGENT_MODELS.map((model) => ({
        provider: AGENT,
        id: model.id,
        name: model.name,
        description: `${model.name} agent model`,
        inputModalities: ["text", "image"] as const,
      }))
    },
    resolveCatalogModel: async (provider, model) => {
      resolveCalls.push({ provider, model })
      if (provider !== AGENT) throw new Error(`unknown agent route ${provider}`)
      const detail = details.get(model)
      if (detail === undefined) throw new Error(`unknown agent model ${model}`)
      return detail
    },
    quota: async (provider) => {
      if (provider !== AGENT) return []
      return [{ id: "plan", label: "Plan", unit: "credits", used: 25, limit: 100 }]
    },
    billingFacts: async (provider) => {
      billingCalls.push(provider)
      if (provider !== AGENT) return { multipliers: {}, costs: {} }
      const multipliers: Record<string, number> = { alpha: 0.5 }
      return { multipliers, costs: {} }
    },
    servedCalls,
    catalogModelsCalls,
    resolveCalls,
    billingCalls,
    servedIds: () => servedIds,
  }
}

interface SettingsUpdateCall {
  readonly ns: string
  readonly patch: Record<string, unknown>
  readonly revision?: number
}

interface SettingsMutateCall {
  readonly ns: string
  readonly ops: readonly { readonly op: "unset"; readonly path: readonly string[] }[]
  readonly revision?: number
}

interface FakeSettings {
  readonly describe: (options?: { readonly redactSecrets?: boolean }) => readonly {
    readonly ns: string
    readonly revision: number
    readonly value: unknown
  }[]
  readonly update: (ns: string, patch: object, expectedRevision?: number) => Promise<void>
  readonly mutate: (
    ns: string,
    ops: readonly { readonly op: "unset"; readonly path: readonly string[] }[],
    expectedRevision?: number,
  ) => Promise<void>
  readonly updateCalls: readonly SettingsUpdateCall[]
  readonly mutateCalls: readonly SettingsMutateCall[]
  readonly providerProfiles: () => Readonly<Record<string, unknown>>
}

function createFakeSettings(): FakeSettings {
  let revision = 1
  let providers: Record<string, unknown> = {}
  const updateCalls: SettingsUpdateCall[] = []
  const mutateCalls: SettingsMutateCall[] = []
  const assertRevision = (expected: number | undefined): void => {
    if (expected !== undefined && expected !== revision) {
      throw new Error(`stale settings revision: expected ${String(expected)}, current ${String(revision)}`)
    }
  }
  return {
    describe: () => [{
      ns: "llm-pi-ai",
      revision,
      value: { providers: structuredClone(providers) },
    }],
    update: async (ns, patch, expectedRevision) => {
      assertRevision(expectedRevision)
      const record = patch as Record<string, unknown>
      updateCalls.push({ ns, patch: structuredClone(record), ...(expectedRevision === undefined ? {} : { revision: expectedRevision }) })
      const next = record.providers
      if (next !== undefined) {
        if (next === null || typeof next !== "object" || Array.isArray(next)) throw new Error("providers patch must be an object")
        for (const [provider, profile] of Object.entries(next)) providers[provider] = structuredClone(profile)
      }
      revision += 1
    },
    mutate: async (ns, ops, expectedRevision) => {
      assertRevision(expectedRevision)
      mutateCalls.push({ ns, ops: structuredClone(ops), ...(expectedRevision === undefined ? {} : { revision: expectedRevision }) })
      for (const op of ops) {
        if (op.op !== "unset") continue
        if (op.path[0] === "providers" && typeof op.path[1] === "string") delete providers[op.path[1]]
      }
      revision += 1
    },
    updateCalls,
    mutateCalls,
    providerProfiles: () => structuredClone(providers),
  }
}

interface FakeRuntime {
  readonly listProviders: () => readonly { readonly id: string }[]
  readonly listModels: (provider: string) => Promise<readonly {
    readonly provider: string
    readonly id: string
    readonly name: string
  }[]>
  readonly resolveModelInfo: (provider: string, model: string) => Promise<{
    readonly provider: string
    readonly id: string
    readonly name: string
  }>
}

function createFakeRuntime(agent: FakeAgentService): FakeRuntime {
  return {
    listProviders: () => [],
    listModels: async (provider) => {
      if (provider !== AGENT) return []
      const allowed = agent.servedIds()
      return AGENT_MODELS
        .filter((model) => allowed === undefined || allowed.includes(model.id))
        .map((model) => ({ provider: AGENT, id: model.id, name: model.name }))
    },
    resolveModelInfo: async (provider, model) => ({ provider, id: model, name: model }),
  }
}

function seedOpenCodeSession(home: string): void {
  const dir = join(home, ".local", "share", "opencode")
  mkdirSync(dir, { recursive: true })
  const db = new DatabaseSync(join(dir, "opencode.db"))
  try {
    db.exec("CREATE TABLE credential (integration_id TEXT, active INTEGER, value TEXT)")
    db.prepare("INSERT INTO credential (integration_id, active, value) VALUES (?, 1, ?)").run(
      "opencode",
      JSON.stringify({ type: "oauth", access: "test-opencode-session", expires: Date.now() + 86_400_000 }),
    )
  } finally {
    db.close()
  }
}

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  })
}

interface HostWorld {
  readonly home: string
  readonly ctx: Context
  readonly remote: LlmAdminService
  readonly agent: FakeAgentService
  readonly settings: FakeSettings
  readonly events: string[]
  readonly fetchCalls: readonly string[]
  readonly ready: () => Promise<LlmAdminSnapshot>
  readonly dispose: () => Promise<void>
  readonly cleanup: () => Promise<void>
}

const worlds: HostWorld[] = []
const liveHomes: string[] = []

async function createHostWorld(): Promise<HostWorld> {
  const home = mkdtempSync(join(tmpdir(), "matter-llm-host-apply-"))
  liveHomes.push(home)
  seedOpenCodeSession(home)
  vi.stubEnv("HOME", home)
  vi.stubEnv("OPENCODE_GO_API_KEY", "test-opencode-key")
  for (const name of [
    "COMMAND_CODE_API_KEY",
    "COMMANDCODE_API_KEY",
    "ZAI_CODING_CN_API_KEY",
    "ZAI_API_KEY",
    "MINIMAX_TOKEN_PLAN_CN_API_KEY",
    "MINIMAX_CN_API_KEY",
    "MINIMAX_API_KEY",
  ]) {
    vi.stubEnv(name, "")
  }

  const fetchCalls: string[] = []
  const fetchMock = vi.fn(async (input: string | URL | Request): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
    fetchCalls.push(url)
    if (url === OPENCODE_MODELS_URL) {
      return jsonResponse({
        data: [{
          id: "opencode-model",
          name: "OpenCode Model",
          type: "chat",
          limit: { context: 128_000, output: 8_192 },
          input: ["text"],
        }],
      })
    }
    if (url === COMMANDCODE_MODELS_URL) {
      return jsonResponse({
        data: [{
          id: "commandcode-model",
          name: "Command Code Model",
          context_length: 128_000,
          supported_endpoints: ["/chat/completions"],
        }],
      })
    }
    if (url === USAGE_URL) {
      return jsonResponse([{
        date: "2026-12-18",
        totalCostMicroCents: "0",
        totalTokens: 10,
        totalRequests: 1,
      }])
    }
    if (url === OPENCODE_BALANCE_URL) {
      return jsonResponse({
        usage: {
          rolling: { percent: 10 },
          weekly: { percent: 20 },
          monthly: { percent: 30 },
        },
      })
    }
    return new Response(JSON.stringify({ error: `unexpected fetch ${url}` }), { status: 500 })
  })
  vi.stubGlobal("fetch", fetchMock)

  const agent = createFakeAgentService()
  const runtime = createFakeRuntime(agent)
  const settings = createFakeSettings()
  const credentials = {
    resolve: async () => undefined,
    set: async () => undefined,
  }
  const ctx = new Context()
  const events: string[] = []
  const eventCtx = ctx as unknown as {
    on(event: string, listener: (...args: unknown[]) => void): () => boolean
  }
  eventCtx.on("llm/adapters-updated", () => { events.push("llm/adapters-updated") })
  ctx.provide("dshHomePath", home)
  ctx.provide("llm", runtime)
  ctx.provide("llmAgent", agent)
  ctx.provide("settings", settings)
  ctx.provide("credentials", credentials)
  apply(ctx)
  const remote = ctx.get("llmModelsAdmin") as LlmAdminService | undefined
  if (remote === undefined) throw new Error("host did not publish llmModelsAdmin")
  let disposed = false
  const dispose = async (): Promise<void> => {
    if (disposed) return
    disposed = true
    await ctx.fiber.dispose()
  }
  const world: HostWorld = {
    home,
    ctx,
    remote,
    agent,
    settings,
    events,
    fetchCalls,
    ready: () => remote.snapshot(),
    dispose,
    cleanup: async () => {
      await dispose()
      const index = liveHomes.indexOf(home)
      if (index >= 0) liveHomes.splice(index, 1)
      rmSync(home, { recursive: true, force: true })
    },
  }
  worlds.push(world)
  return world
}

afterEach(async () => {
  for (const world of worlds.splice(0).reverse()) await world.cleanup()
  for (const home of liveHomes.splice(0)) rmSync(home, { recursive: true, force: true })
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

function agentModelsOf(snapshot: LlmAdminSnapshot): readonly LlmAdminSnapshot["models"][number][] {
  return snapshot.models.filter((model) => model.provider === AGENT)
}

function expectLastServed(world: HostWorld, models: readonly string[]): void {
  expect(world.agent.servedCalls.at(-1)).toEqual({ provider: AGENT, models: [...models] })
}

function agentModelOf(snapshot: LlmAdminSnapshot, model: string) {
  const row = agentModelsOf(snapshot).find((candidate) => candidate.model === model)
  if (row === undefined) throw new Error(`expected agent model ${model} in snapshot`)
  return row
}

describe("llm-controller Host apply", () => {
  it("mounts the unfiltered agent catalog source, projects model settings, and emits adapters-updated at startup", async () => {
    const world = await createHostWorld()
    const snapshot = await world.ready()

    expect([...new Set(world.fetchCalls)].every((url) => ALLOWED_FETCH_URLS.has(url))).toBe(true)
    expect(world.agent.catalogModelsCalls).toEqual([AGENT])
    expect(world.agent.resolveCalls.map((call) => call.model)).toEqual([...AGENT_MODEL_IDS])
    expect(world.agent.servedCalls).toEqual([{ provider: AGENT, models: [...AGENT_MODEL_IDS] }])

    const models = agentModelsOf(snapshot)
    expect(models.map((model) => model.model)).toEqual([...AGENT_MODEL_IDS])
    expect(models.every((model) => (
      model.status === "known"
      && model.served
      && model.selectable
      && !model.hidden
      && !model.blocked
    ))).toBe(true)
    expect(agentModelOf(snapshot, "alpha")).toMatchObject({
      displayName: "Alpha",
      contextWindow: 200_000,
      maxTokens: 8_192,
      inputModalities: ["text", "image"],
    })

    expect(snapshot.providers.find((provider) => provider.provider === AGENT)).toMatchObject({
      enabled: true,
      inCatalog: true,
      modelCount: 3,
      selectableCount: 3,
    })
    expect(world.events.length).toBeGreaterThan(0)

    const writtenProviders = [...new Set(world.settings.updateCalls.flatMap((call) => (
      Object.keys((call.patch.providers ?? {}) as Record<string, unknown>)
    )))].sort()
    expect(writtenProviders).toEqual(["commandcode", "minimax", "opencode-go", "zai"])
    expect(world.settings.providerProfiles()).not.toHaveProperty(AGENT)

    const stored = JSON.parse(readFileSync(join(world.home, "llm-catalog.json"), "utf8")) as {
      readonly sources: readonly { readonly provider: string; readonly source: string }[]
      readonly models: readonly { readonly provider: string; readonly model: string }[]
    }
    expect(stored.sources).toContainEqual(expect.objectContaining({ provider: AGENT, source: "registry" }))
    expect(stored.models.filter((model) => model.provider === AGENT).map((model) => model.model))
      .toEqual([...AGENT_MODEL_IDS])
  })

  it("mirrors hide, block, and full model disable through setServedModels and events without losing the catalog on refreshCatalog", async () => {
    const world = await createHostWorld()
    await world.ready()
    const initialEvents = world.events.length
    const initialSettingsWrites = world.settings.updateCalls.length
    const initialCatalogs = world.agent.catalogModelsCalls.length

    await world.remote.patchOverlay(AGENT, "beta", { hidden: true })
    expectLastServed(world, ["alpha", "gamma"])
    expect(world.events).toHaveLength(initialEvents + 1)

    await world.remote.refreshCatalog(AGENT)
    await world.remote.refreshCatalog(AGENT)
    expect(world.agent.catalogModelsCalls.length).toBeGreaterThan(initialCatalogs)
    expect(world.events).toHaveLength(initialEvents + 3)
    let snapshot = await world.ready()
    expect(agentModelOf(snapshot, "beta")).toMatchObject({
      status: "known",
      hidden: true,
      selectable: false,
    })
    expect(snapshot.providers.find((provider) => provider.provider === AGENT)).toMatchObject({
      modelCount: 3,
      selectableCount: 2,
    })
    expectLastServed(world, ["alpha", "gamma"])

    await world.remote.patchOverlay(AGENT, "beta", { hidden: false })
    expectLastServed(world, ["alpha", "beta", "gamma"])
    snapshot = await world.ready()
    expect(agentModelOf(snapshot, "beta")).toMatchObject({
      status: "known",
      hidden: false,
      served: true,
      selectable: true,
    })

    await world.remote.patchOverlay(AGENT, "beta", { blocked: true })
    expectLastServed(world, ["alpha", "gamma"])
    await world.remote.refreshCatalog(AGENT)
    await world.remote.refreshCatalog(AGENT)
    snapshot = await world.ready()
    expect(agentModelOf(snapshot, "beta")).toMatchObject({
      status: "known",
      blocked: true,
      served: false,
      selectable: false,
    })
    expect(snapshot.providers.find((provider) => provider.provider === AGENT)).toMatchObject({
      modelCount: 3,
      selectableCount: 2,
    })
    expectLastServed(world, ["alpha", "gamma"])

    await world.remote.patchOverlay(AGENT, "beta", { blocked: false })
    expectLastServed(world, ["alpha", "beta", "gamma"])
    const beforeApplyServing = world.events.length
    await world.remote.applyServing(AGENT)
    expect(world.events).toHaveLength(beforeApplyServing + 1)
    expectLastServed(world, ["alpha", "beta", "gamma"])
    snapshot = await world.ready()
    expect(agentModelOf(snapshot, "beta")).toMatchObject({
      status: "known",
      blocked: false,
      served: true,
      selectable: true,
    })

    const beforeDisable = world.events.length
    await world.remote.setModelsEnabled(AGENT, false)
    expect(world.events).toHaveLength(beforeDisable + 1)
    expectLastServed(world, [])
    await world.remote.refreshCatalog(AGENT)
    await world.remote.refreshCatalog(AGENT)
    snapshot = await world.ready()
    expect(snapshot.providers.find((provider) => provider.provider === AGENT)).toMatchObject({
      enabled: false,
      modelCount: 3,
      selectableCount: 0,
    })
    for (const model of AGENT_MODEL_IDS) {
      expect(agentModelOf(snapshot, model)).toMatchObject({
        status: "known",
        hidden: false,
        blocked: true,
        selectable: false,
      })
    }
    expectLastServed(world, [])

    const beforeEnable = world.events.length
    await world.remote.setModelsEnabled(AGENT, true)
    expect(world.events).toHaveLength(beforeEnable + 1)
    expectLastServed(world, ["alpha", "beta", "gamma"])
    await world.remote.refreshCatalog(AGENT)
    snapshot = await world.ready()
    expect(snapshot.providers.find((provider) => provider.provider === AGENT)).toMatchObject({
      enabled: true,
      modelCount: 3,
      selectableCount: 3,
    })
    for (const model of AGENT_MODEL_IDS) {
      expect(agentModelOf(snapshot, model)).toMatchObject({
        status: "known",
        hidden: false,
        blocked: false,
        served: true,
        selectable: true,
      })
    }
    expect(world.settings.updateCalls).toHaveLength(initialSettingsWrites)
    expect(world.fetchCalls.every((url) => ALLOWED_FETCH_URLS.has(url))).toBe(true)
  })

  it("clears the sampling interval and aborts work without unhandled rejections on dispose", async () => {
    const setIntervalSpy = vi.spyOn(globalThis, "setInterval")
    const clearIntervalSpy = vi.spyOn(globalThis, "clearInterval")
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown): void => { unhandled.push(reason) }
    process.on("unhandledRejection", onUnhandled)
    try {
      const world = await createHostWorld()
      await world.ready()
      expect(setIntervalSpy).toHaveBeenCalledTimes(1)
      const timer = setIntervalSpy.mock.results[0]?.value
      expect(timer).toBeDefined()

      const fetchesBeforeDispose = world.fetchCalls.length
      const catalogsBeforeDispose = world.agent.catalogModelsCalls.length
      await world.dispose()

      expect(clearIntervalSpy).toHaveBeenCalledWith(timer)
      expect(world.ctx.get("llmModelsAdmin")).toBeUndefined()
      await expect(world.remote.refreshCatalog(AGENT)).rejects.toThrow("llm-controller disposed")
      await expect(world.remote.refreshBalances()).resolves.toBeUndefined()
      expect(world.fetchCalls).toHaveLength(fetchesBeforeDispose)
      expect(world.agent.catalogModelsCalls).toHaveLength(catalogsBeforeDispose)

      await new Promise<void>((resolve) => { setImmediate(resolve) })
      expect(unhandled).toEqual([])
    } finally {
      process.off("unhandledRejection", onUnhandled)
      setIntervalSpy.mockRestore()
      clearIntervalSpy.mockRestore()
    }
  })
})
