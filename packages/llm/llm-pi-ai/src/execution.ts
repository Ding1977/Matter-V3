/**
 * Real pi-ai route adapter over the catalog directory. The module surface is
 * structural so the installed `@earendil-works/pi-ai/providers/all` can be
 * passed directly; no second copy of its model type is maintained.
 *
 * @module @dsh/llm-pi-ai/execution
 */

import type { LlmModelDirectory, ModelModality } from "@dsh/llm-catalog-kit"
import { materializeRoute, type MaterializedModel, type RouteIntent } from "./materialize.ts"

/** Structural model shape used by pi-ai execution. */
export interface PiAiExecutionModel {
  /** Model id. */
  readonly id: string
  /** Display name. */
  readonly name: string
  /** Wire protocol. */
  readonly api: string
  /** Endpoint. */
  readonly baseUrl?: string
  /** Provider id. */
  readonly provider?: string
  /** Accepted input modalities. */
  readonly input?: readonly ModelModality[]
  /** Reference cost. */
  readonly cost?: {
    readonly input: number
    readonly output: number
    readonly cacheRead?: number
    readonly cacheWrite?: number
  }
  /** Context capacity. */
  readonly contextWindow?: number
  /** Output cap. */
  readonly maxTokens?: number
  /** Whether the model reasons. */
  readonly reasoning?: boolean
  /** Thinking-level map. */
  readonly thinkingLevelMap?: Readonly<Record<string, string | null | undefined>>
  /** Compatibility switches. */
  readonly compat?: Readonly<Record<string, unknown>>
}

/** Structural provider shape used by pi-ai execution. */
export interface PiAiExecutionProvider {
  /** Provider id. */
  readonly id: string
  /** Display name. */
  readonly name: string
  /** Default endpoint. */
  readonly baseUrl?: string
  /** Models the provider can dispatch. */
  getModels(): readonly PiAiExecutionModel[]
  /** Stream one model request. */
  stream(
    model: PiAiExecutionModel,
    context: unknown,
    options: unknown,
  ): AsyncIterable<unknown>
}

/** Structural module surface of `@earendil-works/pi-ai/providers/all`. */
export interface PiAiExecutionModule {
  /** Installed providers. */
  builtinProviders(): readonly PiAiExecutionProvider[]
}

/** Adapter over one materialized route. */
export class PiAiRouteAdapter {
  /** Provider with the materialized model list. */
  readonly provider: PiAiExecutionProvider
  /** Materialized models by id. */
  readonly models: readonly PiAiExecutionModel[]
  /** Non-fatal materialization diagnostics. */
  readonly diagnostics: readonly string[]

  /**
   * @param provider - wrapped pi-ai provider.
   * @param models - materialized models.
   * @param diagnostics - materialization diagnostics.
   */
  constructor(provider: PiAiExecutionProvider, models: readonly PiAiExecutionModel[], diagnostics: readonly string[]) {
    this.provider = provider
    this.models = models
    this.diagnostics = diagnostics
  }

  /** Stream one model id through the wrapped provider. */
  stream(modelId: string, context: unknown, options: unknown): AsyncIterable<unknown> {
    const model = this.models.find((item) => item.id === modelId)
    if (model === undefined) throw new Error(`route ${this.provider.id} has no model "${modelId}"`)
    return this.provider.stream(model, context, options)
  }
}

/** Build pi-ai's thinking-level map from catalog reasoning facts. */
function thinkingLevelMapOf(
  reasoning: MaterializedModel["reasoning"],
): Readonly<Record<string, string | null>> | undefined {
  if (reasoning === undefined || !reasoning.supported || reasoning.efforts.length === 0) return undefined
  const map: Record<string, string | null> = {}
  for (const effort of reasoning.efforts) {
    map[effort.id] = effort.wire === undefined
      ? (effort.id === "off" ? null : effort.id)
      : effort.wire
  }
  return map
}

/** Build one execution model from catalog facts and installed defaults. */
function executionModelOf(materialized: MaterializedModel, base: PiAiExecutionModel | undefined): PiAiExecutionModel {
  const api = materialized.api ?? base?.api ?? "openai-completions"
  const baseUrl = materialized.baseUrl ?? base?.baseUrl
  const cost = materialized.cost
  const thinkingLevelMap = thinkingLevelMapOf(materialized.reasoning)
  return {
    ...base,
    id: materialized.id,
    name: base?.name ?? materialized.id,
    api,
    ...(baseUrl === undefined ? {} : { baseUrl }),
    ...(materialized.contextWindow === undefined ? {} : { contextWindow: materialized.contextWindow }),
    ...(materialized.maxTokens === undefined ? {} : { maxTokens: materialized.maxTokens }),
    ...(materialized.input === undefined ? {} : { input: materialized.input }),
    ...(materialized.reasoning === undefined ? {} : { reasoning: materialized.reasoning.supported }),
    ...(thinkingLevelMap === undefined ? {} : { thinkingLevelMap }),
    ...(materialized.compat === undefined ? {} : { compat: materialized.compat }),
    ...(cost === undefined
      ? {}
      : {
          cost: {
            input: cost.input,
            output: cost.output,
            ...(cost.cacheRead === undefined ? {} : { cacheRead: cost.cacheRead }),
            ...(cost.cacheWrite === undefined ? {} : { cacheWrite: cost.cacheWrite }),
          },
        }),
  }
}

/**
 * Materialize a route and wrap the matching installed provider.
 * @param intent - provider route intent.
 * @param directory - catalog directory.
 * @param module - imported pi-ai providers module.
 * @returns an adapter whose `provider.getModels()` reflects the route.
 */
export function createPiAiRouteAdapter(
  intent: RouteIntent,
  directory: LlmModelDirectory,
  module: PiAiExecutionModule,
): PiAiRouteAdapter {
  const route = materializeRoute(intent, directory)
  const base = module.builtinProviders().find((provider) => provider.id === intent.provider)
  if (base === undefined) throw new Error(`pi-ai has no installed provider "${intent.provider}"`)
  const baseModels = new Map(base.getModels().map((model) => [model.id, model]))
  const models = route.models.map((model) =>
    executionModelOf(model, baseModels.get(model.upstreamId) ?? baseModels.get(model.id)))
  const displayName = intent.displayName ?? directory.providerFacts(intent.provider)?.displayName ?? intent.provider
  const provider: PiAiExecutionProvider = {
    ...base,
    id: intent.provider,
    name: displayName,
    ...(intent.baseURL === undefined ? {} : { baseUrl: intent.baseURL }),
    getModels: () => models,
    stream: (model, context, options) => base.stream(model, context, options),
  }
  return new PiAiRouteAdapter(provider, models, route.diagnostics)
}

/**
 * Import the installed pi-ai providers module. The specifier is held in a
 * variable so this package typechecks without pi-ai installed; assembly can
 * also pass the module directly to `createPiAiRouteAdapter`.
 * @returns the installed providers module.
 */
export async function loadPiAiExecutionModule(): Promise<PiAiExecutionModule> {
  const specifier = "@earendil-works/pi-ai/providers/all"
  const module = await import(specifier) as PiAiExecutionModule
  return module
}
