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
import { discoverHomeSkillFiles, parseSkillFrontmatter, renderBotPromptSync, BOT_HOME_SKILL_SOURCE } from './home-dir.ts'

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
  /** Agent inbox injection without waking the driver (read-only context). */
  readonly inject?: (message: unknown) => void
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

/** Minimal structural view of one DSH Workspace entity (`ctx.workspaceRegistry.create/resolveByPath`). */
interface WorkspaceLike {
  readonly id: string
  readonly title?: string
  readonly sessionIds?: readonly string[]
  attachSession?(sessionId: string): Promise<void> | void
}

/** Minimal structural view of the installed workspace registry service. */
export interface WorkspaceRegistryLike {
  readonly archivedSessionIds?: readonly string[] | Set<string>
  isSessionArchived?(sessionId: string): boolean
  resolveByPath?(path: string): Promise<WorkspaceLike | undefined> | WorkspaceLike | undefined
  resolveBySession?(sessionId: string): WorkspaceLike | undefined
  create?(path: string, title?: string): Promise<WorkspaceLike> | WorkspaceLike
}

/** Title used when this plugin creates the shared Bots Workspace. */
export const BOTS_WORKSPACE_TITLE = 'Bots'

/** Outcome of attaching one Bot Home session to the shared Bots Workspace. */
export interface HomeWorkspaceAttachment {
  /** Workspace that accounts the Home session after the operation, when known. */
  readonly workspaceId?: string
  /** True when this call attached the session; false when it was already accounted. */
  readonly attached: boolean
  /** Set when the session belongs to another Workspace and was left untouched. */
  readonly ownedByWorkspaceId?: string
  /** Stable failure reason when no Workspace accounts the session. */
  readonly error?: 'workspace-unavailable' | 'create-failed' | 'attach-failed' | 'owned-by-other-workspace'
}

/**
 * Find or create the shared `Bots` Workspace rooted at `botsRoot`, then make
 * `sessionId` a member of it so the official Conversation views a Workspace
 * for the Home session (the composer stays usable only for workspace members).
 * Idempotent: an already-accounted session is left as is, a session another
 * Workspace accounts is never taken over, and a missing registry degrades.
 * @param ctx - plugin context carrying the optional workspaceRegistry service.
 * @param botsRoot - canonical bots root directory (already ensured on disk).
 * @param sessionId - existing Bot Home session id.
 * @returns attachment outcome; `workspaceId` is the Bots Workspace when known.
 */
export async function attachHomeSessionToBotsWorkspace(
  ctx: Context,
  botsRoot: string,
  sessionId: string,
): Promise<HomeWorkspaceAttachment> {
  const registry = getHostService<WorkspaceRegistryLike>(ctx, 'workspaceRegistry')
  if (registry === undefined) {
    return { attached: false, error: 'workspace-unavailable' }
  }
  if (typeof registry.resolveByPath !== 'function' && typeof registry.create !== 'function') {
    // A registry stub without Workspace creation/listing cannot manage membership.
    return { attached: false, error: 'workspace-unavailable' }
  }
  try {
    const existingOwner = typeof registry.resolveBySession === 'function' ? registry.resolveBySession(sessionId) : undefined
    if (existingOwner !== undefined && typeof existingOwner.id === 'string' && existingOwner.id.length > 0) {
      const ownerId = existingOwner.id
      const botsWorkspace = await findBotsWorkspace(registry, botsRoot)
      if (botsWorkspace === undefined || botsWorkspace.id !== ownerId) {
        return { workspaceId: ownerId, attached: false, ownedByWorkspaceId: ownerId, error: 'owned-by-other-workspace' }
      }
      return { workspaceId: ownerId, attached: false }
    }
    const workspace = await resolveOrCreateBotsWorkspace(registry, botsRoot)
    if (workspace === undefined) return { attached: false, error: 'create-failed' }
    if (typeof workspace.attachSession !== 'function') {
      return { workspaceId: workspace.id, attached: false, error: 'attach-failed' }
    }
    try {
      await workspace.attachSession(sessionId)
      return { workspaceId: workspace.id, attached: true }
    } catch (error) {
      if (errorCodeOf(error) === 'WORKSPACE_SESSION_OWNED') {
        const ownerId = (error as { readonly ownerId?: unknown }).ownerId
        return {
          ...(typeof ownerId === 'string' ? { workspaceId: ownerId, ownedByWorkspaceId: ownerId } : { workspaceId: workspace.id }),
          attached: false,
          error: 'owned-by-other-workspace',
        }
      }
      return { workspaceId: workspace.id, attached: false, error: 'attach-failed' }
    }
  } catch {
    return { attached: false, error: 'workspace-unavailable' }
  }
}

/** Look up an existing Workspace rooted at `botsRoot` without creating one. */
async function findBotsWorkspace(
  registry: WorkspaceRegistryLike,
  botsRoot: string,
): Promise<WorkspaceLike | undefined> {
  if (typeof registry.resolveByPath !== 'function') return undefined
  try {
    const existing = await registry.resolveByPath(botsRoot)
    return existing !== undefined && typeof existing.id === 'string' && existing.id.length > 0 ? existing : undefined
  } catch {
    return undefined
  }
}

/** Return the Workspace rooted at `botsRoot`, creating the titled `Bots` Workspace when none exists. */
async function resolveOrCreateBotsWorkspace(
  registry: WorkspaceRegistryLike,
  botsRoot: string,
): Promise<WorkspaceLike | undefined> {
  const existing = await findBotsWorkspace(registry, botsRoot)
  if (existing !== undefined) return existing
  if (typeof registry.create !== 'function') return undefined
  try {
    const created = await registry.create(botsRoot, BOTS_WORKSPACE_TITLE)
    return created !== undefined && typeof created.id === 'string' && created.id.length > 0 ? created : undefined
  } catch {
    return await findBotsWorkspace(registry, botsRoot)
  }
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
  sessionCwd?: string,
): Promise<CreatedHomeSession> {
  const cwd = sessionCwd ?? bot.homeDir
  if (controller !== undefined) {
    if (typeof controller.create === 'function') {
      const result = await controller.create({
        cwd,
        agentPreset: bot.agentPreset,
        sessionId: desiredSessionId,
      })
      const sessionId = sessionIdFromResult(result, desiredSessionId)
      const agent = agentFromResult(result) ?? findLiveAgent(ctx, sessionId, controller)
      return { sessionId, ...(agent === undefined ? {} : { agent }) }
    }
    if (typeof controller.createSession === 'function') {
      const result = await controller.createSession({
        cwd,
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
      meta: { cwd, agentPreset: bot.agentPreset },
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

/** Remove one agent-scoped prompt section or context through the agent context effect. */
export interface BotPromptInstallation {
  dispose(): void
}

/** Simulated native context text length bound for Bots Home context. */
export const BOT_CONTEXT_CONTEXT_ORDER = 150

/**
 * Install the bounded read-only Bot context (SOUL summary + MEMORY index) on one
 * Bot agent as dynamic `systemPrompt.context` in the agent's own scope. Full
 * SOUL.md / MEMORY.md text never enters the system-prompt prefix or this context.
 * @param ctx - plugin context for logging.
 * @param agent - live Bot Home agent.
 * @param root - canonical bots root for path containment.
 * @param homeDir - Bot home directory.
 * @param botId - Bot id used for the context name.
 * @param promptText - optional bounded context override (remote hosts).
 * @returns installation handle, or undefined when the agent has no context scope.
 */
export function installBotPromptSection(
  ctx: Context,
  agent: AgentLike,
  root: string,
  homeDir: string,
  botId: string,
  promptText?: string | (() => string),
): BotPromptInstallation | undefined {
  const agentCtx = agent.ctx as (Context & { readonly effect?: unknown }) | undefined
  if (agentCtx === undefined || agentCtx === null) return undefined
  const systemPrompt = getHostService<{
    context?(context: {
      readonly name: string
      readonly order: number
      readonly text: string | ((context: unknown) => string)
      readonly required?: boolean
    }): () => void
  }>(agentCtx, 'systemPrompt')
  let disposer: (() => void) | undefined
  let disposed = false
  let contextDisposed = false
  const disposeContext = (): void => {
    if (contextDisposed) return
    contextDisposed = true
    try {
      disposer?.()
    } catch (error) {
      ctx.logger?.warn?.(`dsh-bots: failed to dispose prompt context for bot ${botId}: ${error instanceof Error ? error.message : 'unknown'}`)
    }
  }
  const install = (): (() => void) => {
    if (systemPrompt === undefined || typeof systemPrompt.context !== 'function') return disposeContext
    try {
      disposer = systemPrompt.context({
        name: `dsh-bots:bot:${botId}:context`,
        order: BOT_CONTEXT_CONTEXT_ORDER,
        text: typeof promptText === 'function' ? promptText : () => promptText ?? renderBotPromptSync(root, homeDir),
        required: false,
      })
    } catch (error) {
      ctx.logger?.warn?.(`dsh-bots: failed to register prompt context for bot ${botId}: ${error instanceof Error ? error.message : 'unknown'}`)
      disposer = undefined
    }
    return disposeContext
  }
  const effect = (agentCtx as { readonly effect?: (callback: () => () => void, label?: string) => unknown }).effect
  let effectDisposer: unknown
  if (typeof effect === 'function') {
    effectDisposer = effect.call(agentCtx, install, 'dsh-bots: bot prompt context')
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
      disposeContext()
    },
  }
}

/**
 * Inject the bounded Bot context once as a non-waking model-facing message via
 * `agent.inject()`. Used when a caller wants the read-only context delivered
 * without waiting for a system-prompt assembly (e.g. resumed legacy sessions).
 * @param agent - live Bot Home agent exposing `inject`.
 * @param text - bounded context text (empty text is a no-op).
 */
export function injectBotContextMessage(agent: AgentLike, text: string): void {
  if (text.length === 0 || typeof agent.inject !== 'function') return
  try {
    agent.inject({
      role: 'user',
      content: [{ type: 'text', text }],
      source: { kind: 'dsh-bots-context' },
    })
  } catch {
    // Best-effort context injection; the next step simply lacks the context.
  }
}


/** Provider name registered in the Bot agent scope for its home `skills/` directory. */
export const BOT_HOME_SKILL_PROVIDER = 'dsh-bots-home'

/** Minimal structural view of DSH `ctx.skills` used for the Bot-home provider. */
interface SkillsRegistryLike {
  registerProvider?(create: (control: { readonly signal: AbortSignal; readonly invalidate: () => void }) => unknown): (() => void) | void
}

/**
 * Register a native-format skill provider on one Bot agent's scoped `ctx.skills`
 * so the model-visible skill catalog and `skill` tool can load the Bot's
 * `skills/` files (directories with `SKILL.md` or flat `.md` with frontmatter).
 * @param ctx - plugin context for logging.
 * @param agent - live Bot Home agent.
 * @param root - canonical bots root for containment.
 * @param homeDir - Bot home directory.
 * @param botId - Bot id used in logs.
 * @returns disposer, or undefined when the agent has no `skills` service.
 */
export function installBotSkillProvider(
  ctx: Context,
  agent: AgentLike,
  root: string,
  homeDir: string,
  botId: string,
): BotPromptInstallation | undefined {
  const agentCtx = agent.ctx as (Context & { readonly effect?: unknown }) | undefined
  if (agentCtx === undefined || agentCtx === null) return undefined
  const skills = getHostService<SkillsRegistryLike>(agentCtx, 'skills')
  if (skills === undefined || typeof skills.registerProvider !== 'function') return undefined
  let disposed = false
  let providerDisposer: (() => void) | undefined
  const install = (): (() => void) => {
    try {
      const off = skills.registerProvider?.(({ signal }) => ({
        name: BOT_HOME_SKILL_PROVIDER,
        async list() {
          if (signal.aborted) return []
          const files = await discoverHomeSkillFiles(root, homeDir)
          return files.map(skill => ({
            name: skill.name,
            description: skill.description,
            invocation: { modelInvocable: true, userInvocable: true },
            source: BOT_HOME_SKILL_SOURCE,
            provider: BOT_HOME_SKILL_PROVIDER,
            rank: 250,
            path: skill.filePath,
            locator: { filePath: skill.filePath, directory: skill.directory },
            resourceBase: { kind: 'directory' as const, path: skill.directory },
          }))
        },
        async get(candidate: { readonly name?: string; readonly locator?: unknown }) {
          const locator = candidate.locator as { readonly filePath?: string; readonly directory?: string } | undefined
          if (locator?.filePath === undefined) return undefined
          let content: string
          try {
            const { readFile } = await import('node:fs/promises')
            content = await readFile(locator.filePath, 'utf8')
          } catch {
            return undefined
          }
          const parsed = parseSkillFrontmatter(content)
          if (parsed.name === undefined || parsed.description === undefined) return undefined
          if (candidate.name !== undefined && parsed.name !== candidate.name) return undefined
          return {
            name: parsed.name,
            description: parsed.description,
            invocation: { modelInvocable: true, userInvocable: true },
            source: BOT_HOME_SKILL_SOURCE,
            provider: BOT_HOME_SKILL_PROVIDER,
            path: locator.filePath,
            resourceBase: { kind: 'directory' as const, path: locator.directory ?? '' },
            content: parsed.body,
          }
        },
      }))
      if (typeof off === 'function') providerDisposer = off
    } catch (error) {
      ctx.logger?.warn?.(`dsh-bots: failed to register skill provider for bot ${botId}: ${error instanceof Error ? error.message : 'unknown'}`)
      providerDisposer = undefined
    }
    return dispose
  }
  const dispose = (): void => {
    if (disposed) return
    disposed = true
    try {
      providerDisposer?.()
    } catch (error) {
      ctx.logger?.warn?.(`dsh-bots: failed to dispose skill provider for bot ${botId}: ${error instanceof Error ? error.message : 'unknown'}`)
    }
    providerDisposer = undefined
  }
  const effect = (agentCtx as { readonly effect?: (callback: () => () => void, label?: string) => unknown }).effect
  let effectDisposer: unknown
  if (typeof effect === 'function') {
    effectDisposer = effect.call(agentCtx, install, 'dsh-bots: bot skill provider')
  } else {
    install()
  }
  return {
    dispose(): void {
      if (disposed) return
      if (typeof effectDisposer === 'function') {
        try {
          ;(effectDisposer as () => void)()
        } catch {
          // Effect release is best-effort during agent teardown.
        }
      }
      dispose()
    },
  }
}
