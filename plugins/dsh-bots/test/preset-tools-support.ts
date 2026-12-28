import { Context } from '@deepseek-ai/cordis'
import { BOTS_TOOLKIT_SERVICE } from '../src/shared/constants.ts'
import * as PresetTools from '../src/host/preset-tools.ts'
import type { BotToolkit } from '../src/host/toolkit.ts'
import type { BotToolDefinition } from '../src/host/tool-types.ts'
import { provide } from './support.ts'

/** Fake Agent shaped for preset-tools lifecycle tests. */
export interface FakeAgent {
  readonly id: string
  readonly session: { readonly id: string; readonly header: { readonly agentPreset: string } }
  readonly ctx: {
    readonly preset: string
    readonly registered: string[]
    readonly disposed: boolean
    disposeScope(): void
    get(name: string): unknown
    effect(callback: () => () => void, label?: string): () => void
  }
}

/** In-memory PresetTools harness: stub toolkit/agents/agentPresets + real Cordis events. */
export interface PresetToolsHarness {
  readonly ctx: Context
  readonly homeSessions: Set<string>
  readonly presetOf: Map<string, string>
  readonly agents: FakeAgent[]
  agent(id: string, agentPreset: string, isHome: boolean): FakeAgent
  emitCreated(agent: FakeAgent): Promise<void>
  emitDisposed(agent: FakeAgent): Promise<void>
  dispose(): Promise<void>
}

/**
 * Mount the real preset-tools row with stub services and Cordis event dispatch.
 * @param tools - tool definitions the toolkit exposes.
 * @param initial - initial Home sessions and preset assignments.
 * @returns the harness.
 */
export function createPresetToolsHarness(
  tools: readonly BotToolDefinition[],
  initial: { readonly home?: readonly string[]; readonly presets?: ReadonlyMap<string, string> } = {},
): PresetToolsHarness {
  const ctx = new Context()
  const homeSessions = new Set(initial.home ?? [])
  const presetOf = new Map(initial.presets ?? [])
  const agents: FakeAgent[] = []

  const toolkit = {
    homeTools: tools,
    presetTools: [],
    guardedToolNames: new Set(tools.map(definition => definition.name)),
    isBotHomeSession: (sessionId: string) => homeSessions.has(sessionId),
    botIdForHomeSession: () => undefined,
    issueOwner: () => undefined,
    workerRunOwner: () => undefined,
    notePendingHome: () => undefined,
    forgetPendingHome: () => undefined,
    guard: () => undefined,
    dispose: () => undefined,
  } as unknown as BotToolkit
  provide(ctx, BOTS_TOOLKIT_SERVICE, toolkit)
  provide(ctx, 'tools', {
    register() { return () => undefined },
    guard() { return () => undefined },
  })
  provide(ctx, 'agentPresets', {
    composedPreset: (agentCtx: unknown) => presetOf.get((agentCtx as { readonly agentId?: string } | undefined)?.agentId ?? ''),
  })
  provide(ctx, 'agents', { list: () => agents, get: () => undefined })

  const agent = (id: string, agentPreset: string, isHome: boolean): FakeAgent => {
    const registered: string[] = []
    if (isHome) homeSessions.add(id)
    presetOf.set(id, agentPreset)
    const cleanups: Array<() => void> = []
    let disposed = false
    const fakeCtx = {
      agentId: id,
      preset: agentPreset,
      registered,
      get disposed() { return disposed },
      disposeScope() {
        if (disposed) return
        disposed = true
        for (const fn of cleanups.splice(0)) fn()
      },
      get(name: string) {
        if (name !== 'tools') return undefined
        return {
          register(definition: BotToolDefinition) {
            registered.push(definition.name)
            return () => {
              const index = registered.indexOf(definition.name)
              if (index >= 0) registered.splice(index, 1)
            }
          },
        }
      },
      effect(callback: () => () => void) {
        const dispose = callback()
        cleanups.push(dispose)
        return () => {
          if (disposed) return
          disposed = true
          for (const fn of cleanups.splice(0)) fn()
        }
      },
    }
    const fake: FakeAgent = {
      id,
      session: { id, header: { agentPreset } },
      ctx: fakeCtx as unknown as FakeAgent['ctx'],
    }
    agents.push(fake)
    return fake
  }

  void PresetTools.apply(ctx)
  return {
    ctx,
    homeSessions,
    presetOf,
    agents,
    agent,
    async emitCreated(fake) { ctx.emit('agent/created' as never, { agent: fake } as never); await new Promise(resolve => setTimeout(resolve, 0)) },
    async emitDisposed(fake) { ctx.emit('agent/disposed' as never, { agent: fake } as never); fake.ctx.disposeScope() },
    async dispose() { await ctx.fiber.dispose?.() },
  }
}
