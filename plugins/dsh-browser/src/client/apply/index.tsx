import type { BrowserClientContext, TabDefinition } from '../contract.ts'
import { desktopBrowserBridge, supportsExtendedDesktopBridge } from '../preload.ts'
import { BrowserBody, BrowserTitle } from './BrowserBody.tsx'
import { confirmTabClose, unsentAnnotationCount } from './tabClose.ts'
import { BrowserSettingsPanel } from './SettingsPanel.tsx'
import { callBrowserRpc, type ConnectionRpcClient } from '../rpc.ts'
import { fallbackTranslate, STRINGS } from './dictionary.ts'
import { installBrowserStyles } from './styles.ts'
import { resolveBrowserWorkspaceKey, type WorkspaceSourceLike } from '../workspace.ts'

export const BROWSER_ID = '@matter/dsh-browser'
export const BROWSER_KIND = 'browser'

/** Required DSH client services; optional ones are discovered through ctx.inject/get. */
export const inject = ['slots', 'locale', 'sidebarRightTabs', 'sidebarRight']

function effect(ctx: BrowserClientContext, execute: () => unknown, label: string): void {
  if (typeof ctx.effect === 'function') ctx.effect(execute, label)
  else execute()
}

/**
 * Register the replacement browser tab type as a Sidebar `extension` over the
 * official builtin `browser` kind. Only runs on DSH Desktop with the extended
 * preload bridge; older Desktop shells and Web keep the official browser and
 * register nothing.
 */
export function apply(ctx: BrowserClientContext): void {
  const bridge = desktopBrowserBridge()
  if (!supportsExtendedDesktopBridge(bridge)) return
  const translate = (key: string, fallback?: string): string => {
    const value = ctx.locale?.bind?.('matterBrowser')?.(key, fallback)
    if (typeof value === 'string' && value.length > 0 && value !== key) return value
    return fallback ?? fallbackTranslate('en', key)
  }
  const t = (key: string, fallback: string): string => translate(key, fallback)
  effect(ctx, () => {
    if (ctx.locale?.register !== undefined) ctx.locale.register('matterBrowser', { zh: { ...STRINGS.zh }, en: { ...STRINGS.en } })
    return installBrowserStyles()
  }, 'dsh-browser: styles + locale')

  let workspacesSource: WorkspaceSourceLike | undefined
  const bindWorkspaces = (workspaces: unknown): void => {
    if (typeof workspaces !== 'object' || workspaces === null) { workspacesSource = undefined; return }
    const list = 'list' in workspaces ? (workspaces as { list?: unknown }).list : undefined
    workspacesSource = (list !== undefined ? list : workspaces) as WorkspaceSourceLike
  }
  if (typeof ctx.inject === 'function') {
    ctx.inject(['workspaces'], scope => { bindWorkspaces(scope.get?.('workspaces')) })
  } else {
    bindWorkspaces(ctx.get?.('workspaces'))
  }

  let connection: ConnectionRpcClient | undefined
  if (typeof ctx.inject === 'function') {
    ctx.inject(['connection'], scope => { connection = scope.get?.('connection') as ConnectionRpcClient | undefined })
  } else {
    connection = ctx.get?.('connection') as ConnectionRpcClient | undefined
  }
  const callRpc = <T = unknown>(endpoint: string, payload: unknown = {}, signal?: AbortSignal): Promise<T> =>
    callBrowserRpc(connection, endpoint, payload, signal) as Promise<T>

  const definition: TabDefinition = {
    id: BROWSER_ID,
    kind: BROWSER_KIND,
    priority: 'extension',
    multiple: true,
    keepMounted: true,
    title: () => t('browser', 'Browser'),
    guide: [{
      id: 'new',
      commandId: 'browser.new',
      order: 30,
      title: () => t('browser', 'Browser'),
      description: () => t('guideDescription', 'Open an HTTP(S) page in the right sidebar'),
    }],
  }
  effect(ctx, () => ctx.sidebarRightTabs?.register(definition), 'dsh-browser: browser tab type')

  const slots = ctx.slots
  if (slots === undefined) return
  const registerSlot = (name: string, component: (props: Record<string, unknown>) => unknown): void => {
    effect(ctx, () => {
      const register = (): unknown => slots.register({
        name,
        key: BROWSER_ID,
        locale: 'matterBrowser',
        inject: (sessionId?: string) => ({
          resolveWorkspace: (signal: AbortSignal) => resolveBrowserWorkspaceKey(workspacesSource, typeof sessionId === 'string' ? sessionId : '', signal),
          callRpc,
          sessionId: typeof sessionId === 'string' ? sessionId : '',
        }),
      }, component)
      if (typeof slots.inject === 'function') return slots.inject(name, register)
      return register()
    }, `dsh-browser: ${name}`)
  }
  registerSlot('sidebar.right.pane.tab', (props) => BrowserBody(props as never))
  registerSlot('sidebar.right.pane.tab.title', (props) => BrowserTitle(props as never))
  if (slots.register !== undefined) {
    effect(ctx, () => {
      const registerSettings = (): unknown => slots.register({
        name: 'plugins.bundle.config',
        key: '@matter/dsh-browser',
        locale: 'matterBrowser',
        inject: () => ({ callRpc }),
      }, (props) => BrowserSettingsPanel(props as never))
      if (typeof slots.inject === 'function') return slots.inject('plugins.bundle.config', registerSettings)
      return registerSettings()
    }, 'dsh-browser: settings panel')
  }

  if (ctx.sidebarRight?.registerCloseHandler !== undefined) {
    effect(ctx, () => ctx.sidebarRight?.registerCloseHandler?.(BROWSER_KIND, () => true), 'dsh-browser: close handler')
  }  if (ctx.sidebarRight?.registerCloseGuard !== undefined) {
    effect(ctx, () => ctx.sidebarRight?.registerCloseGuard?.(BROWSER_KIND, (_sessionId, tab) => {
      const tabId = typeof tab?.id === 'string' ? tab.id : ''
      const count = unsentAnnotationCount(tabId)
      const message = `${t('closeWithUnsentTitle', 'Unsent annotations')}: ${t('closeWithUnsentBody', 'This tab has unsent annotations that are not sent automatically when closed.')} (${String(count)})`
      return confirmTabClose(tabId, message)
    }), 'dsh-browser: close guard')
  }
}
