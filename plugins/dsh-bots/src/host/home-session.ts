/**
 * Home-session creation, inspection, and per-agent configuration.
 *
 * The installed DSH 0.4 session controller exposes `create({ cwd, agentPreset,
 * sessionId })`, `resolveAgent(sessionId)`, and `selectModel(...)` rather than
 * the spec's shorthand `createSession(...)`. The helpers below use the real
 * service surface, accept structural mocks in tests, and degrade to a missing
 * Home session when optional services are absent.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { BotLaunchDto } from '../shared/remote-types.ts'
import type { Config } from './config.ts'
import type { BotRecord } from './registry.ts'
import { renderBotPromptSync } from './home-dir.ts'

/** Minimal structural view of an agent used by S1 bindings. */
export interface AgentLike {
  readonly id: string
  readonly session?: {
    readonly id?: string
    append?(type: string, data: unknown): unknown
  }
  readonly ctx?: unknown
  readonly model?: {
    select?(selection: { readonly provider: string; readonly model: string; readonly reasoningEffort?: string }): unknown
  }
}

/** Minimal structural view of the installed session controller service. */
export interface SessionControllerLike {
  create?(request: {
    readonly cwd: string
    readonly agentPreset?: string
    readonly sessionId?: string
  }): Promise<unknown> | unknown
  createSession?(request: {
    readonly cwd: string
    readonly agentPreset?: string
    readonly sessionId?: string
    readonly reusable?: (sessionId: string) => boolean
  }): Promise<unknown> | unknown
  resolveAgent?(sessionId: string): Promise<unknown> | unknown
  selectModel?(request: {
    readonly sessionId: string
    readonly provider: string
    readonly model: string
    readonly reasoningEffort?: string
  }): Promise<unknown> | unknown
}

/** Minimal structural view of the installed permission-presets service. */
interface PermissionPresetsLike {
  set?(session: unknown, name: string): unknown
  setPreset?(request: { readonly sessionId: string; readonly preset: string }): unknown
  resolve?(name: string): unknown
}

interface AgentDefaultModelLike {
  currentSelection?(): {
    readonly provider?: string
    readonly model?: string
    readonly reasoningEffort?: string
  }
}

interface LlmLike {
  listProviders?(): readonly { readonly id?: string }[]
}

interface WorkspaceRegistryLike {
  readonly archivedSessionIds?: readonly string[] | Set<string>
  isSessionArchived?(sessionId: string): boolean
}

interface SessionStoreLike {
  get?(id: string): unknown
}

interface SessionQueryLike {
  observeSession?(id: string): Promise<unknown>
}

/** Failure raised when an optional Host service required by the step is absent. */
export class HomeServiceUnavailableError extends Error {
  /**
   * @param service - missing optional service name.
   * @param reason - short reason code.
   */
  constructor(readonly service: string, readonly reason: string) {
    super(`service "${service}" unavailable: ${reason}`)
    this.name = 'HomeServiceUnavailableError'
  }
}

/** Read a service by name without declaring a compile-time dependency. */
export function getHostService<T>(ctx: Context | unknown, name: string): T | undefined {
  const getter = (ctx as { readonly get?: (serviceName: string) => unknown } | undefined)?.get
  if (typeof getter !== 'function') return undefined
  try {
    return getter.call(ctx, name) as T | undefined
  } catch {
    return undefined
  }
}

/** Type guard for an agent-like object. */
export function isAgentLike(value: unknown): value is AgentLike {
  return typeof value === 'object' && value !== null && typeof (value as { readonly id?: unknown }).id === 'string'
}

function agentFromResult(value: unknown): AgentLike | undefined {
  if (isAgentLike(value)) return value
  if (typeof value !== 'object' || value === null) return undefined
  const record = value as Record<string, unknown>
  if ('agent' in record && isAgentLike(record.agent)) return record.agent
  return undefined
}

function sessionIdFromResult(value: unknown, fallback: string): string {
  if (typeof value === 'string' && value.length > 0) return value
  if (typeof value === 'object' && value !== null) {
    const record = value as Record<string, unknown>
    if (typeof record.sessionId === 'string' && record.sessionId.length > 0) return record.sessionId
    if (typeof record.id === 'string' && record.id.length > 0) return record.id
    if (isAgentLike(record.agent) && record.agent.id.length > 0) return record.agent.id
  }
  return fallback
}

function errorCodeOf(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { readonly code?: unknown }).code
    return typeof code === 'string' ? code : undefined
  }
  return undefined
}

/** Find a live agent for one session id through any available Host service. */
export function findLiveAgent(ctx: Context, sessionId: string, controller?: SessionControllerLike): AgentLike | undefined {
  const agents = getHostService<SessionStoreLike>(ctx, 'agents')
  const fromAgents = agents?.get?.(sessionId)
  if (isAgentLike(fromAgents)) return fromAgents
  const sessions = getHostService<SessionStoreLike>(ctx, 'sessions')
  const fromSessions = sessions?.get?.(sessionId)
  if (isAgentLike(fromSessions)) return fromSessions
  void controller
  return undefined
}

/** Resolve an agent from the controller when it is not live in the registry view. */
export async function resolveAgentViaController(
  controller: SessionControllerLike,
  sessionId: string,
): Promise<AgentLike | undefined> {
  if (typeof controller.resolveAgent !== 'function') return undefined
  const result = await controller.resolveAgent(sessionId)
  if (typeof result === 'object' && result !== null && 'error' in result) {
    const error = (result as { readonly error?: unknown }).error
    if (typeof error === 'object' && error !== null && (error as { readonly code?: unknown }).code === 'session/not-found') {
      return undefined
    }
    throw error
  }
  return agentFromResult(result)
}

/** Outcome of inspecting a persisted Home session. */
export type HomeSessionInspection =
  | { readonly kind: 'present'; readonly agent?: AgentLike }
  | { readonly kind: 'missing' }
  | { readonly kind: 'archived' }
  | { readonly kind: 'unknown' }

function isArchived(ctx: Context, sessionId: string): boolean {
  const registry = getHostService<WorkspaceRegistryLike>(ctx, 'workspaceRegistry')
  if (registry === undefined) return false
  const ids = registry.archivedSessionIds
  if (Array.isArray(ids)) return ids.includes(sessionId)
  if (ids instanceof Set) return ids.has(sessionId)
  if (typeof registry.isSessionArchived === 'function') return registry.isSessionArchived(sessionId)
  return false
}

/** Inspect whether a Home session still exists and is not archived. */
export async function inspectHomeSession(
  ctx: Context,
  controller: SessionControllerLike | undefined,
  sessionId: string,
): Promise<HomeSessionInspection> {
  if (isArchived(ctx, sessionId)) return { kind: 'archived' }
  const live = findLiveAgent(ctx, sessionId, controller)
  if (live !== undefined) return { kind: 'present', agent: live }
  if (controller !== undefined && typeof controller.resolveAgent === 'function') {
    try {
      const agent = await resolveAgentViaController(controller, sessionId)
      return agent === undefined ? { kind: 'missing' } : { kind: 'present', agent }
    } catch (error) {
      if (errorCodeOf(error) === 'session/not-found') return { kind: 'missing' }
      throw error
    }
  }
  const query = getHostService<SessionQueryLike>(ctx, 'sessionQuery')
  if (query !== undefined && typeof query.observeSession === 'function') {
    try {
      const observation = await query.observeSession(sessionId)
      const disposable = observation as { readonly [Symbol.dispose]?: () => void } | undefined
      disposable?.[Symbol.dispose]?.()
      return { kind: 'present' }
    } catch (error) {
      const code = errorCodeOf(error)
      if (code === 'SESSION_QUERY_SESSION_NOT_FOUND' || code === 'session/not-found') {
        return { kind: 'missing' }
      }
      throw error
    }
  }
  if (controller !== undefined) {
    const sessions = getHostService<SessionStoreLike>(ctx, 'sessions')
    if (sessions?.get !== undefined) return { kind: 'missing' }
  }
  return { kind: 'unknown' }
}

/** Result of creating a Home session. */
export interface CreatedHomeSession {
  readonly sessionId: string
  readonly agent?: AgentLike
  /** Handle owned by the plugin when the fallback `agents.create` path was used. */
  readonly ownedHandle?: { dispose(): Promise<void> | void }
}

/** Create one Home session through the session controller or the agent registry. */
export async function createHomeSession(
  ctx: Context,
  controller: SessionControllerLike | undefined,
  bot: BotRecord,
  desiredSessionId: string,
): Promise<CreatedHomeSession> {
  if (controller !== undefined) {
    if (typeof controller.create === 'function') {
      const result = await controller.create({
        cwd: bot.homeDir,
        agentPreset: bot.agentPreset,
        sessionId: desiredSessionId,
      })
      const sessionId = sessionIdFromResult(result, desiredSessionId)
      const agent = agentFromResult(result) ?? findLiveAgent(ctx, sessionId, controller)
      return { sessionId, ...(agent === undefined ? {} : { agent }) }
    }
    if (typeof controller.createSession === 'function') {
      const result = await controller.createSession({
        cwd: bot.homeDir,
        agentPreset: bot.agentPreset,
        sessionId: desiredSessionId,
        reusable: () => false,
      })
      const sessionId = sessionIdFromResult(result, desiredSessionId)
      const agent = agentFromResult(result) ?? findLiveAgent(ctx, sessionId, controller)
      return { sessionId, ...(agent === undefined ? {} : { agent }) }
    }
  }
  const agents = getHostService<{
    create?(request: Record<string, unknown>): Promise<unknown> | unknown
  }>(ctx, 'agents')
  if (agents !== undefined && typeof agents.create === 'function') {
    const presets = getHostService<{
      mount?(agentCtx: unknown, id: string): Promise<unknown>
    }>(ctx, 'agentPresets')
    const defaults = getHostService<AgentDefaultModelLike>(ctx, 'agentDefaultModel')?.currentSelection?.()
    const created = await agents.create({
      sessionId: desiredSessionId,
      meta: { cwd: bot.homeDir, agentPreset: bot.agentPreset },
      ...(defaults === undefined ? {} : {
        agentOptions: {
          provider: defaults.provider,
          model: defaults.model,
          ...(defaults.reasoningEffort === undefined ? {} : { reasoningEffort: defaults.reasoningEffort }),
        },
      }),
      setup: async (agentCtx: unknown) => {
        if (presets !== undefined && typeof presets.mount === 'function') {
          await presets.mount(agentCtx, bot.agentPreset)
        }
      },
    })
    const sessionId = sessionIdFromResult(created, desiredSessionId)
    const agent = agentFromResult(created) ?? findLiveAgent(ctx, sessionId, controller)
    const ownedHandle = typeof created === 'object' && created !== null && typeof (created as { dispose?: unknown }).dispose === 'function'
      ? (created as { dispose(): Promise<void> | void })
      : undefined
    return { sessionId, ...(agent === undefined ? {} : { agent }), ...(ownedHandle === undefined ? {} : { ownedHandle }) }
  }
  throw new HomeServiceUnavailableError('sessionController', 'session-controller-unavailable')
}

function stringOption(options: Readonly<Record<string, unknown>> | undefined, key: string): string | undefined {
  const value = options?.[key]
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined
}

async function resolveModelSelection(
  ctx: Context,
  launch: BotLaunchDto | undefined,
): Promise<{ readonly provider: string; readonly model: string; readonly reasoningEffort?: string } | undefined> {
  if (launch === undefined) return undefined
  const options = launch.options as Readonly<Record<string, unknown>> | undefined
  const reasoningEffort = stringOption(options, 'reasoningEffort') ?? stringOption(options, 'reasoning')
  let model = launch.model
  if (model === undefined && reasoningEffort === undefined) return undefined
  const defaults = getHostService<AgentDefaultModelLike>(ctx, 'agentDefaultModel')?.currentSelection?.()
  let provider = stringOption(options, 'provider')
  if (provider === undefined && model !== undefined && model.includes('/')) {
    const llm = getHostService<LlmLike>(ctx, 'llm')
    let providerIds: string[] = []
    try {
      providerIds = (llm?.listProviders?.() ?? []).map(entry => entry.id).filter((id): id is string => typeof id === 'string')
    } catch {
      providerIds = []
    }
    const slash = model.indexOf('/')
    const head = model.slice(0, slash)
    const tail = model.slice(slash + 1)
    if (head.length > 0 && tail.length > 0 && providerIds.includes(head)) {
      provider = head
      model = tail
    }
  }
  if (provider === undefined) provider = defaults?.provider
  if (model === undefined) model = defaults?.model
  if (provider === undefined || model === undefined || provider.length === 0 || model.length === 0) {
    throw new HomeServiceUnavailableError('agentDefaultModel', 'model-route-unresolved')
  }
  return {
    provider,
    model,
    ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
  }
}

/** Apply launch model/options and permissionMode to a live Bot Home agent. */
export async function applyBotLaunchAndPermission(
  ctx: Context,
  config: Config,
  bot: BotRecord,
  agent: AgentLike,
  controller?: SessionControllerLike,
): Promise<void> {
  const selection = await resolveModelSelection(ctx, bot.launch)
  if (selection !== undefined) {
    if (agent.model !== undefined && typeof agent.model.select === 'function') {
      agent.model.select(selection)
    } else if (controller !== undefined && typeof controller.selectModel === 'function') {
      await controller.selectModel({ sessionId: agent.id, ...selection })
    } else {
      throw new HomeServiceUnavailableError('sessionController', 'model-selection-unavailable')
    }
  }
  const mode = bot.permissionMode ?? config.defaultPermissionMode
  if (mode !== undefined && mode.length > 0) {
    const presets = getHostService<PermissionPresetsLike>(ctx, 'permissionPresets')
    if (presets !== undefined && typeof presets.set === 'function') {
      await presets.set(agent.session, mode)
    } else if (presets !== undefined && typeof presets.setPreset === 'function') {
      await presets.setPreset({ sessionId: agent.id, preset: mode })
    } else {
      throw new HomeServiceUnavailableError('permissionPresets', 'permission-presets-unavailable')
    }
  }
}

/** Remove one agent-scoped prompt section through the agent context effect. */
export interface BotPromptInstallation {
  dispose(): void
}

/** Install the dynamic SOUL/MEMORY system-prompt section for one Bot agent. */
export function installBotPromptSection(
  ctx: Context,
  agent: AgentLike,
  root: string,
  homeDir: string,
  botId: string,
): BotPromptInstallation | undefined {
  const agentCtx = agent.ctx as (Context & { readonly effect?: unknown }) | undefined
  if (agentCtx === undefined || agentCtx === null) return undefined
  const systemPrompt = getHostService<{
    section?(section: {
      readonly name: string
      readonly order: number
      readonly text: string | ((context: unknown) => string)
    }): () => void
  }>(agentCtx, 'systemPrompt')
  if (systemPrompt === undefined || typeof systemPrompt.section !== 'function') return undefined
  let sectionDisposer: (() => void) | undefined
  let disposed = false
  let sectionDisposed = false
  const disposeSection = (): void => {
    if (sectionDisposed) return
    sectionDisposed = true
    try {
      sectionDisposer?.()
    } catch (error) {
      ctx.logger?.warn?.(`dsh-bots: failed to dispose prompt section for bot ${botId}: ${error instanceof Error ? error.message : 'unknown'}`)
    }
  }
  const install = (): (() => void) => {
    try {
      sectionDisposer = systemPrompt.section?.({
        name: `dsh-bots:bot:${botId}:context`,
        order: 9500,
        text: () => renderBotPromptSync(root, homeDir),
      })
    } catch (error) {
      ctx.logger?.warn?.(`dsh-bots: failed to register prompt section for bot ${botId}: ${error instanceof Error ? error.message : 'unknown'}`)
      sectionDisposer = undefined
    }
    return disposeSection
  }
  const effect = (agentCtx as { readonly effect?: (callback: () => () => void, label?: string) => unknown }).effect
  let effectDisposer: unknown
  if (typeof effect === 'function') {
    effectDisposer = effect.call(agentCtx, install, 'dsh-bots: bot prompt section')
  } else {
    install()
  }
  return {
    dispose(): void {
      if (disposed) return
      disposed = true
      if (typeof effectDisposer === 'function') {
        try {
          ;(effectDisposer as () => void)()
        } catch (error) {
          ctx.logger?.warn?.(`dsh-bots: failed to release agent prompt effect: ${error instanceof Error ? error.message : 'unknown'}`)
        }
      }
      disposeSection()
    },
  }
}
