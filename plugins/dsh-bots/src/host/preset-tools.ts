/**
 * `@matter/dsh-bots/preset-tools`: the preset-scoped plugin row mounted inside
 * the `matter-bot` preset (`cordis.patch.yml`).
 *
 * The row registers Bot Home tools on each qualifying agent's `agent.ctx`
 * (`agent.ctx.tools.register()`) when the agent becomes a Bot Home session,
 * and also acquires them through the plugin's own effect so either teardown
 * removes them. Only `ctx.tools.guard()` ownership checks apply; there is no
 * root registration, no per-preset `restrict` mask, and no preset-id check.
 */
import type { Context } from '@deepseek-ai/cordis'
import { BOTS_TOOLKIT_SERVICE, BOTS_PLUGIN_NAME } from '../shared/constants.ts'
import type { BotToolDefinition } from './tool-types.ts'
import type { BotToolkit } from './toolkit.ts'
import { getHostService } from './home-session.ts'

/** Cordis plugin name for preset-scoped Bot tool assembly. */
export const name = 'dsh-bots-preset-tools'

/** Services required by the preset-scoped plugin row. */
export const inject = ['tools'] as const

/**
 * Own preset id, used only to route existing agents/selection events to this
 * preset row's install path. It is never a permission boundary: authorization
 * is `toolkit.isBotHomeSession()` plus the ownership guard.
 */
const PRESET_ID = 'matter-bot'
const BOTS_DOMAIN = 'dsh_bots'

interface AgentLike {
  readonly id?: string
  readonly session?: {
    readonly id?: string
    readonly header?: { readonly agentPreset?: string }
  }
  readonly ctx?: Context
}

interface ToolsSurface {
  register?(definition: BotToolDefinition): (() => void) | void
}

interface DomainChangeLike {
  readonly domain?: string
  readonly table?: string
  readonly operation?: string
  readonly value?: unknown
}

interface AgentPresetsLike {
  composedPreset?(agentCtx: unknown): string | undefined
}

interface AgentsServiceLike {
  list?(): readonly AgentLike[]
}

function agentOfPayload(payload: unknown): AgentLike | undefined {
  if (typeof payload !== 'object' || payload === null) return undefined
  const direct = payload as AgentLike & { readonly agent?: unknown }
  if (typeof direct.id === 'string') return direct
  if (typeof direct.agent === 'object' && direct.agent !== null) return direct.agent as AgentLike
  return undefined
}

function sessionIdOf(agent: AgentLike): string | undefined {
  const fromAgent = agent.id
  const fromSession = agent.session?.id
  if (typeof fromSession === 'string' && fromSession.length > 0) return fromSession
  return typeof fromAgent === 'string' && fromAgent.length > 0 ? fromAgent : undefined
}

/**
 * Mount the preset-scoped Bot Home tool assembly.
 * @param ctx - the preset row's plugin context (its scope is the preset scope).
 */
export function apply(ctx: Context): void {
  const toolkit = getHostService<BotToolkit>(ctx, BOTS_TOOLKIT_SERVICE)
  if (toolkit === undefined) {
    ctx.logger?.warn?.(`${BOTS_PLUGIN_NAME}: preset-tools row is mounted but ${BOTS_TOOLKIT_SERVICE} is not provided; no Bot tools registered`)
    return
  }
  const definitions = [...toolkit.presetTools, ...toolkit.homeTools]
  if (definitions.length === 0) return

  const presets = getHostService<AgentPresetsLike>(ctx, 'agentPresets')
  const installs = new Map<string, () => void>()

  const presetMatches = (agent: AgentLike): boolean => {
    try {
      const composed = presets?.composedPreset?.(agent.ctx)
      if (composed !== undefined) return composed === PRESET_ID
    } catch {
      // Fall through to the recorded header.
    }
    return agent.session?.header?.agentPreset === PRESET_ID
  }

  const registerOnAgent = (agent: AgentLike): void => {
    const sessionId = sessionIdOf(agent)
    if (sessionId === undefined || installs.has(sessionId)) return
    if (!toolkit.isBotHomeSession(sessionId)) return
    if (agent.ctx === undefined) return
    const agentTools = getHostService<ToolsSurface>(agent.ctx, 'tools')
    if (agentTools === undefined || typeof agentTools.register !== 'function') return
    const disposers: Array<() => void> = []
    const disposeAll = (): void => {
      if (installs.get(sessionId) !== disposeAll) return
      installs.delete(sessionId)
      for (const dispose of disposers.reverse()) {
        try {
          dispose()
        } catch (error) {
          ctx.logger?.warn?.(`${BOTS_PLUGIN_NAME}: failed to release Bot tool for ${sessionId}: ${error instanceof Error ? error.message : 'unknown'}`)
        }
      }
      disposers.length = 0
    }
    const install = (): (() => void) => {
      for (const definition of definitions) {
        try {
          const off = agentTools.register?.(definition)
          if (typeof off === 'function') disposers.push(off)
        } catch (error) {
          ctx.logger?.warn?.(`${BOTS_PLUGIN_NAME}: failed to register tool ${definition.name} for ${sessionId}: ${error instanceof Error ? error.message : 'unknown'}`)
        }
      }
      return disposeAll
    }
    try {
      const agentEffect = (agent.ctx as unknown as {
        effect?: (body: () => () => void, label?: string) => unknown
      }).effect
      if (typeof agentEffect === 'function') agentEffect.call(agent.ctx, install, `${BOTS_PLUGIN_NAME}: bot tools`)
      else install()
      installs.set(sessionId, disposeAll)
    } catch (error) {
      ctx.logger?.warn?.(`${BOTS_PLUGIN_NAME}: failed to install Bot tools for ${sessionId}: ${error instanceof Error ? error.message : 'unknown'}`)
    }
  }

  const maybeInstall = (agent: AgentLike | undefined): void => {
    if (agent === undefined) return
    if (!presetMatches(agent)) return
    registerOnAgent(agent)
  }

  const refreshAll = (): void => {
    const agents = getHostService<AgentsServiceLike>(ctx, 'agents')
    if (agents === undefined || typeof agents.list !== 'function') return
    try {
      for (const agent of agents.list()) maybeInstall(agent)
    } catch {
      // Registry listing is best effort; later lifecycle events reconcile.
    }
  }

  const on = (ctx as unknown as {
    on?: (name: string, listener: (payload: unknown) => unknown) => (() => void) | undefined
  }).on
  if (typeof on === 'function') {
    try {
      on.call(ctx, 'agent/created', (payload) => {
        maybeInstall(agentOfPayload(payload))
      })
      on.call(ctx, 'agent/disposed', (payload) => {
        const agent = agentOfPayload(payload)
        const sessionId = agent === undefined ? undefined : sessionIdOf(agent)
        if (sessionId === undefined) return
        installs.get(sessionId)?.()
      })
      on.call(ctx, 'agent-preset/selected', () => {
        refreshAll()
      })
      on.call(ctx, 'domain/changed', (payload) => {
        const change = payload as DomainChangeLike | undefined
        if (change?.domain !== BOTS_DOMAIN || change.table !== 'bots' || change.operation !== 'put') return
        const value = change.value as { readonly homeSessionId?: unknown } | undefined
        const homeSessionId = typeof value?.homeSessionId === 'string' ? value.homeSessionId : undefined
        if (homeSessionId === undefined) return
        const agents = getHostService<AgentsServiceLike>(ctx, 'agents')
        let live: AgentLike | undefined
        try {
          live = agents?.list?.().find(agent => sessionIdOf(agent) === homeSessionId)
        } catch {
          live = undefined
        }
        if (live !== undefined) maybeInstall(live)
      })
    } catch (error) {
      ctx.logger?.warn?.(`${BOTS_PLUGIN_NAME}: failed to subscribe agent lifecycle in preset-tools: ${error instanceof Error ? error.message : 'unknown'}`)
    }
  }
  refreshAll()
  ctx.effect?.(() => () => {
    for (const dispose of [...installs.values()]) {
      try {
        dispose()
      } catch {
        // Disposal continues.
      }
    }
    installs.clear()
  }, `${BOTS_PLUGIN_NAME}: preset-tools cleanup`)
}

export default { name, inject, apply }
