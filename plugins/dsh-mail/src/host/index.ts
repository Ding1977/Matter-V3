import type { Context as RuntimeContext } from '@deepseek-ai/cordis/'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { Config } from './config.ts'
import type { Config as HostConfig } from './config.ts'
import { dispatchMail, httpRoutes, mailHttpPaths } from './http.ts'
import { createHostResources, type HostResources, type HostResourceInit } from './resources.ts'
import { createMailTools, MAIL_TOOL_NAMES } from '../tools/index.ts'
import { createLlmAiProvider } from '../ai/llm-provider.ts'
export { Config, createHostResources, dispatchMail, httpRoutes, mailHttpPaths, HostResources, createMailTools, MAIL_TOOL_NAMES }
export type { HostResourceInit }

interface FetchRegistration { path: string; methods: Array<'GET' | 'POST'>; requestBody: 'buffered'; fetch(request: Request): Promise<Response> }
interface FetchRegistry { register(route: FetchRegistration): () => void }
interface ToolRegistryLike { register(tool: ToolDefinition): () => void }

export type MailHostConfig = Partial<HostConfig>

/**
 * Create one mailbox authority for this plugin fiber. Nothing connects to mail
 * servers at activation: accounts, live SMTP, and syncing are only touched by
 * explicit owner requests or model tools routed through the same authority.
 */
export function apply(ctx: RuntimeContext, input: MailHostConfig = {}): void {
  activate(ctx, input, {})
}

/** Test-only injection point. The host plugin entry `apply` accepts only (ctx, config). */
export function activateWithResources(ctx: RuntimeContext, overrides: HostResourceInit['overrides'], input: MailHostConfig = {}): void {
  activate(ctx, input, overrides)
}

function activate(ctx: RuntimeContext, rawConfig: MailHostConfig, overrides: HostResourceInit['overrides']): void {
  ctx.effect(() => {
    let resources: HostResources | undefined
    let closed = false
    const undo: Array<() => unknown> = []
    const get = (): HostResources => {
      if (closed) throw new Error('The mail host is closed.')
      if (!resources) {
        const config = Config({ ...rawConfig } as HostConfig) as HostConfig
        const serviceOf = (name: string): unknown => (ctx as unknown as { get(key: string): unknown }).get(name)
        const aiProvider = createLlmAiProvider(() => ({ llm: serviceOf('llm'), defaultModel: serviceOf('agentDefaultModel') }))
        resources = createHostResources({ config, ...(overrides ? { overrides: { ...overrides, ...(overrides.aiProvider ? {} : { aiProvider }) } } : { overrides: { aiProvider } }), credentialsProvider: ctx.get('credentials') })
      }
      return resources
    }
    const connection = (ctx.get('connection') as { fetch?: FetchRegistry } | undefined)?.fetch
    if (connection && typeof connection.register === 'function') {
      const authority = new Proxy({} as HostResources, {
        get(_target, key): unknown {
          if (key === 'config') return get().config
          if (key === 'ownerActor') return get().ownerActor.bind(get())
          if (key === 'invoke') return get().invoke.bind(get())
          if (key === 'ai') return get().ai
          return undefined
        },
      })
      const routes = httpRoutes(authority)
      const added: Array<() => void> = []
      try {
        for (const route of routes) added.push(connection.register.call(connection, route))
      } catch (error) {
        for (const off of added.reverse()) { try { off() } catch { /* registration failed; release the rest */ } }
        throw error
      }
      undo.push(() => { for (const off of added.splice(0).reverse()) off() })
    }
    ctx.inject(['tools'], (scope) => {
      if (closed) return
      const tools = scope.get('tools') as ToolRegistryLike | undefined
      if (!tools || typeof tools.register !== 'function') return
      const service = new Proxy({} as HostResources['service'], {
        get(_target, key): unknown {
          if (key === 'then') return undefined
          return (...args: unknown[]) => get().invoke(instance => (instance as any)[key](...args))
        },
      })
      const definitions = createMailTools(service)
      scope.effect(() => {
        const registered: Array<() => void> = []
        try { for (const tool of definitions) registered.push(tools.register(tool)) }
        catch (error) {
          for (const off of registered.reverse()) { try { off() } catch { /* keep original registration error */ } }
          throw error
        }
        return () => { for (const off of registered.splice(0).reverse()) off() }
      }, 'dsh-mail: agent tools')
    })
    return async () => {
      if (closed) return
      closed = true
      // Release subscriptions before draining mail work. The Cordis child fiber owns tool registrations.
      for (const release of undo.splice(0).reverse()) { try { await release() } catch { /* resources must still close */ } }
      if (resources) await resources.dispose()
    }
  }, 'dsh-mail: mailbox authority')
}
