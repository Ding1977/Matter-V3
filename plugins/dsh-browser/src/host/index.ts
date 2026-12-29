import { chmodSync, mkdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { dshPath } from '@deepseek-ai/dsh-home-paths'
import type {
  BrowserAnnotation,
  BrowserApprovalOutcome,
  BrowserApprovalPort,
  BrowserApprovalRequest,
  DesktopBrowserHost,
} from '../shared/contracts.ts'
import type { BrowserHostConfig } from './config.ts'
import { BrowserError } from '../shared/errors.ts'
import { UNTRUSTED_PAGE_NOTICE } from '../shared/limits.ts'
import { Config, resolveBrowserConfig } from './config.ts'
import { registerBrowserRpc } from './rpc.ts'
import { BrowserService } from './service.ts'
import { BrowserStore } from './store.ts'
import { createBrowserTools } from './tools.ts'

export const name = 'dsh-browser'
export { Config, BrowserService, BrowserStore, createBrowserTools, registerBrowserRpc }
export type { BrowserHostConfig }

interface Disposer { (): unknown }

interface HostScope {
  get?(name: string): unknown
  effect?(execute: () => unknown, label?: string): unknown
}

interface HostContext extends HostScope {
  inject?(dependencies: readonly string[], callback: (scope: HostScope) => unknown): unknown
}

interface ApprovalServiceLike {
  request(request: Record<string, unknown>): Promise<unknown>
}

interface AgentLike {
  followup(message: unknown): unknown
}

interface ToolRegistryLike {
  register(tool: unknown): Disposer
}

const HOST_METHODS = ['getStatus', 'listPages', 'getPage', 'createPage', 'closePage', 'navigate', 'read', 'act', 'wait', 'dialog', 'env', 'privileged', 'subscribe', 'capabilities'] as const

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function getService(scope: HostScope, name: string): unknown {
  return typeof scope.get === 'function' ? scope.get(name) : undefined
}

/** Duck-type the upstream Cordis service so a partial/older bridge fails closed instead of crashing. */
export function isDesktopBrowserHost(value: unknown): value is DesktopBrowserHost {
  if (!isRecord(value)) return false
  if (typeof value.protocolVersion !== 'number') return false
  return HOST_METHODS.every(method => typeof value[method] === 'function')
}

function readDesktopBrowserHost(scope: HostScope): DesktopBrowserHost | null {
  const candidate = getService(scope, 'desktopBrowserHost')
  return isDesktopBrowserHost(candidate) ? candidate : null
}

function isAgentLike(value: unknown): value is AgentLike {
  return isRecord(value) && typeof value.followup === 'function'
}

async function resolveAgentForSession(ctx: HostScope, sessionId: string): Promise<AgentLike | undefined> {
  const agents = getService(ctx, 'agents')
  if (isRecord(agents) && typeof agents.get === 'function') {
    const direct = (agents.get as (id: string) => unknown)(sessionId)
    if (isAgentLike(direct)) return direct
  }
  const controller = getService(ctx, 'sessionController')
  if (isRecord(controller) && typeof controller.resolveAgent === 'function') {
    const restored = await (controller.resolveAgent as (id: string) => Promise<unknown>)(sessionId)
    if (isRecord(restored)) {
      if ('error' in restored && restored.error !== undefined) return undefined
      if (isAgentLike(restored.agent)) return restored.agent
    }
    if (isAgentLike(restored)) return restored
  }
  return undefined
}

function normalizedOutcome(value: unknown): BrowserApprovalOutcome {
  return value === 'allowed-once' || value === 'rejected' || value === 'cancelled' || value === 'unavailable' ? value : 'unavailable'
}

function approvalPortFrom(scope: HostScope): BrowserApprovalPort {
  return {
    async request(request: BrowserApprovalRequest): Promise<BrowserApprovalOutcome> {
      const approval = getService(scope, 'approval')
      if (!isRecord(approval) || typeof approval.request !== 'function') return 'unavailable'
      const service = approval as unknown as ApprovalServiceLike
      try {
        const payload: Record<string, unknown> = {
          agent: request.agent,
          toolName: request.toolName,
          reason: request.reason,
          signal: request.signal,
        }
        if (request.callId !== undefined) payload.callId = request.callId
        return normalizedOutcome(await service.request(payload))
      } catch {
        return 'unavailable'
      }
    },
  }
}

function annotationMessageText(annotations: readonly BrowserAnnotation[]): string {
  const blocks = annotations.map(annotation => {
    const lines = [
      `User annotation${annotation.state === 'live' ? '' : ` (${annotation.state})`} on ${annotation.pageTitle || annotation.pageUrl}`,
      annotation.pageUrl,
      '',
      annotation.note,
    ]
    if (annotation.anchor !== null) {
      lines.push('', `Element: ${annotation.anchor.role} ${JSON.stringify(annotation.anchor.name)} ${annotation.anchor.selector}`)
    }
    if (annotation.screenshotPath !== null) lines.push(`Screenshot: ${annotation.screenshotPath}`)
    lines.push('', UNTRUSTED_PAGE_NOTICE)
    return lines.join('\n')
  })
  return blocks.join('\n\n---\n\n').slice(0, 100_000)
}

function drawingMessageText(pageTitle: string, pageUrl: string): string {
  const heading = pageTitle.length > 0 ? `Page drawing screenshot from ${pageTitle}` : 'Page drawing screenshot'
  return [heading, pageUrl, '', UNTRUSTED_PAGE_NOTICE].join('\n').slice(0, 20_000)
}

function resolveDataDir(raw: BrowserHostConfig): string {
  const dir = raw.dataDir.length > 0 ? raw.dataDir : dshPath({ category: 'data' }, 'browser')
  if (dir.length === 0 || dir.length > 4_096 || /\0/.test(dir)) throw new BrowserError('browser_invalid_request', 'The browser data directory is invalid.')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  try { chmodSync(dir, 0o700) } catch { /* existing directories may belong to another policy */ }
  return dir
}

function runEffect(target: HostScope, execute: () => unknown, label: string): Disposer | undefined {
  if (typeof target.effect === 'function') {
    target.effect(execute, label)
    return undefined
  }
  const result = execute()
  return typeof result === 'function' ? result as Disposer : undefined
}

/**
 * Cordis host entry. Binds the browser store, BrowserService, optional owner RPC,
 * agent tools (only when config.agentTools is true) and the Desktop BrowserHost
 * service when DSH Desktop provides it. Activation never fails just because the
 * desktop bridge is absent (Web): status reports browser_unavailable instead.
 */
/** Resolve the browser storage scope from DSH workspace membership: cwd:<canonical> or session:<id>. */
export function resolveBrowserScope(ctx: HostScope, sessionId: string): string {
  const registry = getService(ctx, 'workspaceRegistry')
  if (isRecord(registry) && typeof registry.list === 'function') {
    const workspaces = (registry.list as () => unknown)()
    if (Array.isArray(workspaces)) {
      const workspace = workspaces.find(item => isRecord(item) && Array.isArray(item.sessionIds) && item.sessionIds.includes(sessionId))
      if (isRecord(workspace) && isRecord(registry.environments) && typeof registry.environments.mainDirectory === 'function') {
        const main = (registry.environments.mainDirectory as (id: unknown) => unknown)(workspace.defaultEnvironmentId)
        if (typeof main === 'string' && main.length > 0) {
          let canonical = main
          try { canonical = realpathSync(main) } catch { canonical = main }
          return `cwd:${canonical}`
        }
      }
    }
  }
  return `session:${sessionId}`
}

export function apply(ctx: HostContext, input: Partial<BrowserHostConfig> = {}): void {
  const resolved = resolveBrowserConfig(input)

  runEffect(ctx, () => {
    const dataDir = resolveDataDir(resolved)
    const store = new BrowserStore(join(dataDir, 'browser.sqlite'))
    const service = new BrowserService({
      config: resolved,
      host: readDesktopBrowserHost(ctx),
      store,
      resolveScope: (sessionId: string) => resolveBrowserScope(ctx, sessionId),
      deliverAnnotations: async ({ sessionId, annotations, signal }) => {
        if (signal.aborted) throw new BrowserError('browser_aborted', 'Annotation delivery was aborted.')
        const agent = await resolveAgentForSession(ctx, sessionId)
        if (agent === undefined) throw new BrowserError('browser_capability_unavailable', 'Open the conversation before delivering browser annotations to this Session.')
        const message = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: annotationMessageText(annotations) }] })
        await Promise.resolve(agent.followup(message))
      },
      deliverDrawing: async ({ sessionId, pageUrl, pageTitle, screenshotPath, signal }) => {
        if (signal.aborted) throw new BrowserError('browser_aborted', 'Screenshot delivery was aborted.')
        const agent = await resolveAgentForSession(ctx, sessionId)
        if (agent === undefined) throw new BrowserError('browser_capability_unavailable', 'Open the conversation before sending browser screenshots to this Session.')
        let data: Buffer
        try {
          if (!isAbsolute(screenshotPath) || !screenshotPath.toLowerCase().endsWith('.png')) throw new Error('invalid path')
          const info = statSync(screenshotPath)
          if (!info.isFile() || info.size <= 0 || info.size > 25 * 1024 * 1024) throw new Error('invalid file')
          data = readFileSync(screenshotPath)
        } catch {
          throw new BrowserError('browser_capture_failed', 'The page drawing screenshot could not be read.')
        }
        const text = drawingMessageText(pageTitle, pageUrl)
        const content: unknown[] = [{ type: 'text', text }]
        const attachments = getService(ctx, 'attachments')
        if (!signal.aborted && isRecord(attachments) && typeof attachments.saveImage === 'function') {
          try {
            const saved = await (attachments.saveImage as (input: unknown) => Promise<unknown>)({ data, mediaType: 'image/png', name: 'page-drawing.png' })
            if (isRecord(saved) && typeof saved.attachmentId === 'string' && saved.attachmentId.length > 0) {
              content.push({ type: 'image', attachment: saved })
            }
          } catch (error) {
            console.error('dsh-browser: drawing screenshot attachment failed', error)
          }
        }
        if (content.length === 1) content[0] = { type: 'text', text: `${text}\n\nScreenshot: ${screenshotPath}` }
        const message = createUserMessage({ source: { kind: 'user' }, content: content as never })
        await Promise.resolve(agent.followup(message))
      },
    })
    const disposers: Disposer[] = []
    const collect = (scope: HostScope, execute: () => unknown, label: string): void => {
      const off = runEffect(scope, execute, label)
      if (off !== undefined) disposers.push(off)
    }
    const bindHost = (scope: HostScope): void => {
      service.setHost(readDesktopBrowserHost(scope))
      collect(scope, () => () => { service.setHost(null) }, 'dsh-browser: desktop host release')
    }
    if (typeof ctx.inject === 'function') {
      ctx.inject(['desktopBrowserHost'], scope => {
        if (scope === ctx) return
        bindHost(scope)
      })
    } else {
      bindHost(ctx)
    }
    const bindRpc = (scope: HostScope): void => {
      const connection = getService(scope, 'connection')
      if (!isRecord(connection) || !isRecord(connection.rpc) || typeof connection.rpc.handle !== 'function') return
      collect(scope, () => {
        const off = registerBrowserRpc({ connection: connection as never }, service)
        return () => {
          try {
            const result = off()
            if (result !== undefined && typeof (result as Promise<void>).then === 'function') void (result as Promise<void>).catch(() => undefined)
          } catch { /* unload best effort */ }
        }
      }, 'dsh-browser: rpc channel')
    }
    const bindTools = (scope: HostScope): void => {
      if (!resolved.agentTools) return
      const tools = getService(scope, 'tools')
      if (!isRecord(tools) || typeof tools.register !== 'function') return
      const registry = tools as unknown as ToolRegistryLike
      const approval = approvalPortFrom(scope)
      const definitions = createBrowserTools(service, approval)
      collect(scope, () => {
        const registered: Disposer[] = []
        try {
          for (const definition of definitions) registered.push(registry.register(definition))
        } catch (error) {
          for (const dispose of registered.reverse()) { try { dispose() } catch { /* preserve the registration error */ } }
          throw error
        }
        return () => { for (const dispose of registered.reverse()) { try { dispose() } catch { /* unload best effort */ } } }
      }, 'dsh-browser: agent tools')
    }
    if (typeof ctx.inject === 'function') {
      ctx.inject(['connection', 'webServer'], bindRpc)
      if (resolved.agentTools) ctx.inject(['tools'], bindTools)
    } else {
      bindRpc(ctx)
      if (resolved.agentTools) bindTools(ctx)
    }
    return () => {
      for (const dispose of disposers.reverse()) { try { dispose() } catch { /* unload best effort */ } }
      service.dispose()
      store.close()
    }
  }, 'dsh-browser: plugin')
}
