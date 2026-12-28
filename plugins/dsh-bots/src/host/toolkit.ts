/**
 * Scoped Bot tool toolkit: ownership index, ownership guard, and the tool
 * definitions handed to the `matter-bot` preset plugin row.
 *
 * The plugin root registers no Bot tools globally and masks none per preset
 * name. Tool visibility is assembled by scope: `preset-tools.ts` (mounted
 * inside the `matter-bot` preset) registers the Bot Home tools on each
 * qualifying agent's `agent.ctx`; `Toolkit.guard()` only verifies real
 * ownership (Bot Home session, WorkerRun, Matter issue link, or room
 * membership) and never inspects preset ids. R3 removed Activity ownership.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { DshBotsDomain } from './domain.ts'
import { getHostService } from './home-session.ts'
import type { BotToolDefinition } from './tool-types.ts'

/** Tool result identity used in guard denials (matches tool-thrown Bot errors). */
export interface BotGuardDenial {
  readonly reason: string
  readonly info: { readonly name: string; readonly code: string; readonly reason?: string }
}

/** Structural view of one guarded tool execution (matches dsh-tools ToolExecution subset). */
export interface BotGuardExecution {
  readonly agent?: unknown
  readonly name?: string
  readonly arguments?: unknown
}

/** Synchronous ownership lookup surface consumed by the ownership guard. */
export interface BotOwnershipIndex {
  /** Resolve the Bot that owns a Bot Home session, synchronously. */
  botIdForHomeSession(sessionId: string): string | undefined
  /** Owner Bot id of a Matter issue binding, when indexed. */
  issueOwner(issueId: string): string | undefined
  /** Owner Bot id of a WorkerRun, when indexed. */
  workerRunOwner(workerRunId: string): string | undefined
}

/** Host toolkit service consumed by the preset plugin row and the root guard. */
export interface BotToolkit extends BotOwnershipIndex {
  /** Bot Home tools registered per qualifying Home agent via `agent.ctx.tools.register()`. */
  readonly homeTools: readonly BotToolDefinition[]
  /** Preset-wide Bot layer tools (R4 adds the single `dispatch_worker` entry here). */
  readonly presetTools: readonly BotToolDefinition[]
  /** Every model tool name this plugin owns (for the ownership guard filter). */
  readonly guardedToolNames: ReadonlySet<string>
  /** Whether a session id is a Bot Home (settled or pending Home creation). */
  isBotHomeSession(sessionId: string): boolean
  /** Record a Home session id that is being created before the Bot row is committed. */
  notePendingHome(sessionId: string, botId: string): void
  /** Forget a pending Home session id that failed before commitment. */
  forgetPendingHome(sessionId: string): void
  /** Evaluate the monotonic ownership guard for one execution. */
  guard(exec: BotGuardExecution): BotGuardDenial | string | undefined
  /** Release the toolkit's domain listener and synchronously owned state. */
  dispose(): void
}

/** Dependencies of one BotToolkit instance. */
export interface BotToolkitDeps {
  readonly ctx: Context
  readonly ready: Promise<DshBotsDomain>
  readonly homeTools: readonly BotToolDefinition[]
  readonly presetTools?: readonly BotToolDefinition[]
}

interface DomainChangeLike {
  readonly domain?: string
  readonly table?: string
  readonly key?: string
  readonly operation?: string
  readonly value?: unknown
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function stringField(value: unknown, key: string): string | undefined {
  return isRecord(value) && typeof value[key] === 'string' ? value[key] as string : undefined
}

function sessionIdOfAgent(agent: unknown): string | undefined {
  if (!isRecord(agent)) return undefined
  const session = agent.session
  if (isRecord(session) && typeof session.id === 'string' && session.id.length > 0) return session.id
  return typeof agent.id === 'string' && agent.id.length > 0 ? agent.id : undefined
}

function denied(reason: string, detail: string): BotGuardDenial {
  return {
    reason,
    info: { name: 'BotToolError', code: 'bots/forbidden', reason: detail },
  }
}

/**
 * Build the Bot tool toolkit and its synchronous ownership index.
 * @param deps - plugin context, domain readiness, and scoped tool definitions.
 * @returns the toolkit service value.
 */
export function createBotToolkit(deps: BotToolkitDeps): BotToolkit {
  const { ctx, ready, homeTools } = deps
  const presetTools = deps.presetTools ?? []
  const guardedToolNames = new Set<string>([...homeTools, ...presetTools].map(definition => definition.name))

  const homeByBot = new Map<string, string>()
  const botByHome = new Map<string, string>()
  const pendingHome = new Map<string, string>()
  const issueOwners = new Map<string, string>()
  const runOwners = new Map<string, string>()
  let disposed = false

  const clearBot = (botId: string): void => {
    const previous = homeByBot.get(botId)
    if (previous !== undefined) {
      homeByBot.delete(botId)
      if (botByHome.get(previous) === botId) botByHome.delete(previous)
    }
  }

  const applyBots = (botId: string, value: Record<string, unknown> | undefined): void => {
    if (value === undefined) {
      clearBot(botId)
      return
    }
    const next = typeof value.homeSessionId === 'string' && value.homeSessionId.length > 0
      ? value.homeSessionId
      : undefined
    const previous = homeByBot.get(botId)
    if (previous !== undefined && previous !== next) {
      if (botByHome.get(previous) === botId) botByHome.delete(previous)
    }
    if (next === undefined) {
      homeByBot.delete(botId)
      return
    }
    homeByBot.set(botId, next)
    botByHome.set(next, botId)
    pendingHome.delete(next)
  }

  const applyBotLink = (linkId: string, value: Record<string, unknown> | undefined): void => {
    if (value === undefined) {
      issueOwners.delete(linkId)
      return
    }
    const botId = typeof value.botId === 'string' ? value.botId : undefined
    const issueId = typeof value.issueId === 'string' && value.issueId.length > 0 ? value.issueId : undefined
    if (botId === undefined || issueId === undefined) {
      issueOwners.delete(linkId)
      return
    }
    issueOwners.set(issueId, botId)
  }

  const applyRun = (workerRunId: string, value: Record<string, unknown> | undefined): void => {
    if (value === undefined) {
      runOwners.delete(workerRunId)
      return
    }
    const botId = typeof value.botId === 'string' ? value.botId : undefined
    if (botId === undefined) runOwners.delete(workerRunId)
    else runOwners.set(workerRunId, botId)
    const issueId = typeof value.issueId === 'string' && value.issueId.length > 0 ? value.issueId : undefined
    if (issueId !== undefined && botId !== undefined) {
      issueOwners.set(issueId, botId)
    }
  }

  const applyChange = (change: DomainChangeLike): void => {
    if (change.domain !== 'dsh_bots' || typeof change.table !== 'string' || change.table.length === 0) return
    const key = typeof change.key === 'string' ? change.key : ''
    if (key.length === 0) return
    const value = change.operation === 'put' && isRecord(change.value) ? change.value : undefined
    switch (change.table) {
      case 'bots':
        applyBots(key, value)
        break
      case 'bot_links':
        applyBotLink(key, value)
        break
      case 'worker_runs':
        applyRun(key, value)
        break
      default:
        break
    }
  }

  const seed = (domain: DshBotsDomain): void => {
    for (const [key, row] of domain.table('bots').entries()) {
      if (isRecord(row)) applyBots(String(key), row as Record<string, unknown>)
    }
    for (const [key, row] of domain.table('bot_links').entries()) {
      if (isRecord(row)) applyBotLink(String(key), row as Record<string, unknown>)
    }
    for (const [key, row] of domain.table('worker_runs').entries()) {
      if (isRecord(row)) applyRun(String(key), row as Record<string, unknown>)
    }
  }

  ready.then((domain) => {
    if (disposed) return
    try {
      seed(domain)
    } catch (error) {
      ctx.logger?.warn?.(`dsh-bots: toolkit ownership seed failed: ${error instanceof Error ? error.message : 'unknown'}`)
    }
  }, () => undefined)

  const on = (ctx as unknown as { on?: (name: string, listener: (change: DomainChangeLike) => void) => (() => boolean) | undefined }).on
  const offChange = typeof on === 'function'
    ? on.call(ctx, 'domain/changed', (change) => {
      if (disposed) return
      try {
        applyChange(change)
      } catch {
        // Index maintenance never fails a durable domain write.
      }
    })
    : undefined

  const toolkit: BotToolkit = {
    homeTools,
    presetTools,
    guardedToolNames,
    botIdForHomeSession(sessionId: string): string | undefined {
      return botByHome.get(sessionId) ?? pendingHome.get(sessionId)
    },
    issueOwner(issueId: string): string | undefined {
      return issueOwners.get(issueId)
    },
    workerRunOwner(workerRunId: string): string | undefined {
      return runOwners.get(workerRunId)
    },
    isBotHomeSession(sessionId: string): boolean {
      return botByHome.has(sessionId) || pendingHome.has(sessionId)
    },
    notePendingHome(sessionId: string, botId: string): void {
      if (sessionId.length > 0 && botId.length > 0) pendingHome.set(sessionId, botId)
    },
    forgetPendingHome(sessionId: string): void {
      pendingHome.delete(sessionId)
    },
    guard(exec: BotGuardExecution): BotGuardDenial | string | undefined {
      if (exec.agent === undefined || typeof exec.name !== 'string') return undefined
      if (!guardedToolNames.has(exec.name)) return undefined
      const sessionId = sessionIdOfAgent(exec.agent)
      const botId = sessionId === undefined ? undefined : (botByHome.get(sessionId) ?? pendingHome.get(sessionId))
      if (botId === undefined) {
        return denied('Bot tools are available only in a Bot Home session.', 'not-a-bot-session')
      }
      const args = exec.arguments
      if (!isRecord(args)) return undefined
      const issueId = stringField(args, 'issueId')
      if (issueId !== undefined) {
        const owner = issueOwners.get(issueId)
        if (owner !== undefined && owner !== botId) {
          return denied('Bot tool targets a Matter issue bound to another Bot.', 'issue-bound-to-other-bot')
        }
      }
      const workerRunId = stringField(args, 'workerRunId')
      if (workerRunId !== undefined) {
        const owner = runOwners.get(workerRunId)
        if (owner !== undefined && owner !== botId) {
          return denied('Bot tool targets a WorkerRun owned by another Bot.', 'worker-owned-by-other-bot')
        }
      }
      return undefined
    },
    dispose(): void {
      if (disposed) return
      disposed = true
      try {
        offChange?.()
      } catch {
        // Disposal continues.
      }
      homeByBot.clear()
      botByHome.clear()
      pendingHome.clear()
      issueOwners.clear()
      runOwners.clear()
    },
  }

  ctx.effect?.(() => () => toolkit.dispose(), 'dsh-bots: Bot tool toolkit')
  return toolkit
}

/** Structural view of the tools service guard registration point. */
interface ToolsGuardSurface {
  guard?(guard: (exec: BotGuardExecution) => BotGuardDenial | string | undefined): (() => void) | void
}

/**
 * Install the monotonic ownership guard at the plugin root. The guard filters
 * by this plugin's tool names and denies only on real ownership violations.
 * @param ctx - host plugin context.
 * @param toolkit - toolkit whose ownership index the guard reads.
 */
export function installBotToolGuard(ctx: Context, toolkit: BotToolkit): void {
  const tools = getHostService<ToolsGuardSurface>(ctx, 'tools')
  if (tools === undefined || typeof tools.guard !== 'function') return
  try {
    const offGuard = tools.guard((exec) => toolkit.guard(exec))
    if (typeof offGuard === 'function') {
      if (typeof ctx.effect === 'function') {
        ctx.effect(() => offGuard, 'dsh-bots: Bot tool ownership guard')
      }
    }
  } catch (error) {
    ctx.logger?.warn?.(`dsh-bots: failed to install Bot tool ownership guard: ${error instanceof Error ? error.message : 'unknown'}`)
  }
}
