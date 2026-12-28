/**
 * `@matter/dsh-code-explainer` Client face.
 *
 * Registers:
 *  - `sidebar.panellist` + `main`: independent explainer panel (map/tour/file/glossary)
 *  - `sidebar.right` guide page `code-explainer`: explainer panel in the editor sidebar
 *  - `sidebar.right.tab.document` + documentPreviews: Chinese explanation beside
 *    the read-only code viewer for code files when DSH opens the file preview
 *  - `sidebar.right.tab.document.actions`: toolbar entry to open the explainer panel
 *
 * All lifecycle and listeners are owned by `ctx.effect` / `ctx.inject`.
 */
import type { ReactNode } from 'react'
import { TYPERT_REMOTE } from '../../lib/typert.remote-client.js'
import { COPY, NS, translator } from './copy.ts'
import { ClientRuntime, type CodeExplainerRemoteApi } from './runtime.ts'
import { sessionFileAddress } from './file-address.ts'
import { DocumentBody, type DocumentBodyProps } from './components/DocumentBody.tsx'
import { PanelView } from './components/PanelView.tsx'

export const name = 'dsh-code-explainer'
export const inject: readonly string[] = ['slots', 'locale']

const PANEL_KEY = 'code-explainer'
const PANEL_TAB_ID = '@matter/dsh-code-explainer/panel'
const PANEL_KIND = 'code-explainer'
const DOC_PREVIEW_ID = '@matter/dsh-code-explainer/code'
const CODE_EXTENSIONS = [
  'ts', 'tsx', 'mts', 'cts', 'js', 'jsx', 'mjs', 'cjs', 'py', 'pyi', 'rs', 'go', 'java',
  'kt', 'kts', 'swift', 'c', 'h', 'cc', 'cpp', 'cxx', 'hpp', 'hh', 'cs', 'rb', 'php',
  'sh', 'bash', 'zsh', 'fish', 'sql', 'vue', 'svelte', 'graphql', 'gql', 'proto',
  'html', 'htm', 'xml',
]

type Translator = (key: string, params?: Readonly<Record<string, string | number>>) => string

interface EffectScope {
  effect(fn: () => (() => void) | void, label?: string): void
  get?(name: string): unknown
  remote?: unknown
}

interface SlotsLike {
  inject(key: string, callback: () => unknown): () => void
  register(options: Record<string, unknown>, component: (props: Record<string, unknown>) => ReactNode): () => void
}

interface LocaleLike {
  register(ns: string, banks: Record<string, Record<string, string>>): () => void
  bind?(ns: string): Translator
}

interface RemoteLike {
  $mount(contribution: unknown): Promise<(() => void | Promise<void>) | undefined> | (() => void | Promise<void>) | undefined
  [key: string]: unknown
}

interface SidebarRightLike {
  openTab?(kind: string, options?: Record<string, unknown>): void
  openResource?(address: string, options?: Record<string, unknown>): void
}

interface ClientContext {
  effect(fn: () => (() => void) | void, label?: string): void
  inject?(deps: readonly string[], callback: (scope: EffectScope) => void): unknown
  get?(name: string): unknown
  slots?: SlotsLike
  locale?: LocaleLike
  [key: string]: unknown
}

function serviceOf(scope: unknown, name: string): unknown {
  if (typeof scope !== 'object' || scope === null) return undefined
  const get = (scope as { get?: (key: string) => unknown }).get
  if (typeof get === 'function') {
    try {
      const value = get.call(scope, name)
      if (value !== undefined) return value
    } catch { /* fall through to direct property */ }
  }
  return (scope as Record<string, unknown>)[name]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function translateProp(props: Record<string, unknown>): Translator | undefined {
  return typeof props.t === 'function' ? props.t as Translator : undefined
}

function PanelIcon(props: { size?: unknown; active?: unknown }): ReactNode {
  const size = typeof props.size === 'number' && props.size > 0 ? props.size : 18
  return (
    <span className="dsh-ce-rail-icon" style={{ width: size, height: size }} data-ce-rail-icon data-active={props.active === true ? 'true' : undefined}>
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false">
        <rect x="3.5" y="3.5" width="17" height="17" rx="3" stroke="currentColor" strokeWidth="1.7" />
        <path d="M7.5 8.5h5M7.5 12h9M7.5 15.5h6" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
        <circle cx="17.5" cy="17.5" r="3.2" fill="var(--dsw-alias-bg-layer-1, currentColor)" stroke="currentColor" strokeWidth="1.4" />
      </svg>
    </span>
  )
}

function attachRemote(ctx: ClientContext, runtime: ClientRuntime): void {
  const mountScope = (scope: EffectScope): void => {
    const remote = (serviceOf(scope, 'remote') ?? serviceOf(scope, 'remoteService')) as RemoteLike | undefined
    if (remote === undefined || remote === null || typeof remote.$mount !== 'function') {
      runtime.markUnavailable('remote-missing')
      return
    }
    let disposed = false
    let unmount: (() => void | Promise<void>) | undefined
    scope.effect(() => {
      void (async () => {
        try {
          runtime.markConnecting()
          const disposeRemote = await remote.$mount(TYPERT_REMOTE)
          if (disposed) {
            await disposeRemote?.()
            return
          }
          unmount = disposeRemote
          const namespace = (
            serviceOf(scope, 'remote.dshCodeExplainer')
            ?? serviceOf(scope, 'remote:dshCodeExplainer')
            ?? remote.dshCodeExplainer
          ) as CodeExplainerRemoteApi | undefined
          if (namespace === undefined || namespace === null || typeof namespace.getFileCard !== 'function') {
            runtime.markUnavailable('namespace-missing')
            return
          }
          runtime.attach(namespace)
        } catch (error) {
          if (!disposed) runtime.markUnavailable(error instanceof Error ? error.message : 'mount-failed')
        }
      })()
      return () => {
        disposed = true
        if (unmount !== undefined) void unmount()
        unmount = undefined
        runtime.detach()
      }
    }, 'dsh-code-explainer: dshCodeExplainer Remote')
  }
  const injectFn = (ctx as { inject?: unknown }).inject
  if (typeof injectFn === 'function') {
    ctx.inject?.(['remote'], scope => { mountScope(scope) })
    if (typeof ctx.get === 'function' && ctx.get('remote') === undefined && serviceOf(ctx, 'remote') === undefined) {
      runtime.markUnavailable('remote-missing')
    }
    return
  }
  const existing = serviceOf(ctx, 'remote')
  if (existing === undefined) {
    runtime.markUnavailable('remote-missing')
    return
  }
  mountScope({ effect: (fn, label) => ctx.effect(fn, label), get: key => ctx.get?.(key), remote: existing })
}

export function apply(ctx: ClientContext): void {
  const runtime = new ClientRuntime()
  const slots = (ctx.slots ?? serviceOf(ctx, 'slots')) as SlotsLike | undefined
  const localeService = (ctx.locale ?? serviceOf(ctx, 'locale')) as LocaleLike | undefined
  if (slots === undefined) {
    console.warn('dsh-code-explainer: slots service is unavailable')
    return
  }

  const sidebarRightGetter = (): SidebarRightLike | undefined => serviceOf(ctx, 'sidebarRight') as SidebarRightLike | undefined
  let bound: Translator | undefined
  if (localeService !== undefined && typeof localeService.bind === 'function') {
    try { bound = localeService.bind(NS) } catch { bound = undefined }
  }
  const L = translator(bound)

  if (localeService !== undefined && typeof localeService.register === 'function') {
    const banks = {
      zh: { ...COPY.zh } as unknown as Record<string, string>,
      en: { ...COPY.en } as unknown as Record<string, string>,
    }
    ctx.effect(() => localeService.register(NS, banks), 'dsh-code-explainer: dictionaries')
  }

  attachRemote(ctx, runtime)

  const MainPanelSlot = (props: Record<string, unknown>): ReactNode => (
    <PanelView
      runtime={runtime}
      {...(translateProp(props) === undefined ? {} : { t: translateProp(props)! })}
      variant="main"
      useProjection={props.useProjection as ((key: string) => unknown) | undefined}
      useSession={props.useSession as (<T>(selector: (session: { readonly cwd?: string }) => T) => T) | undefined}
    />
  )

  const SidebarPanelSlot = (props: Record<string, unknown>): ReactNode => {
    const useTabInfo = props.useTabInfo as (() => { readonly tab?: { readonly navigation?: { readonly params?: unknown } } }) | undefined
    const tabInfo = typeof useTabInfo === 'function' ? useTabInfo() : undefined
    const params = tabInfo?.tab?.navigation?.params
    const initialPath = isRecord(params) && typeof params.path === 'string' ? params.path : undefined
    const sessionId = typeof props.sessionId === 'string' ? props.sessionId : undefined
    const onOpenLocation = (targetPath: string, line?: number): boolean => {
      if (sessionId === undefined) return false
      const sidebar = sidebarRightGetter()
      if (sidebar === undefined || typeof sidebar.openResource !== 'function') return false
      try {
        sidebar.openResource(sessionFileAddress(sessionId, targetPath), {
          params: line === undefined ? {} : { line },
          revealIfOpened: true,
        })
        return true
      } catch {
        return false
      }
    }
    return (
      <PanelView
        runtime={runtime}
        {...(translateProp(props) === undefined ? {} : { t: translateProp(props)! })}
        variant="sidebar"
        {...(sessionId === undefined ? {} : { sessionId })}
        {...(initialPath === undefined ? {} : { initialPath })}
        onOpenLocation={onOpenLocation}
        useProjection={props.useProjection as ((key: string) => unknown) | undefined}
        useSession={props.useSession as (<T>(selector: (session: { readonly cwd?: string }) => T) => T) | undefined}
      />
    )
  }

  const DocumentSlot = (props: Record<string, unknown>): ReactNode => {
    const rest = props as unknown as Omit<DocumentBodyProps, 'runtime'>
    return <DocumentBody {...rest} runtime={runtime} />
  }

  const DocumentActionSlot = (props: Record<string, unknown>): ReactNode => {
    const Lp = translator(translateProp(props))
    const absolutePath = typeof props.absolutePath === 'string' ? props.absolutePath : ''
    const open = (): void => {
      const sidebar = sidebarRightGetter()
      if (sidebar === undefined || typeof sidebar.openTab !== 'function') return
      try {
        sidebar.openTab(PANEL_KIND, { params: { path: absolutePath } })
      } catch {
        // Keep silent: the action is optional wiring; the file preview itself still works.
      }
    }
    return (
      <button
        type="button"
        className="dsh-ce-action-btn"
        data-ce-document-action
        title={Lp('action.open')}
        aria-label={Lp('action.open')}
        onClick={open}
      >
        <span aria-hidden="true">文</span>
        <span>{Lp('action.title')}</span>
      </button>
    )
  }

  ctx.effect(() => slots.inject('sidebar.panellist', () => slots.register({
    name: 'sidebar.panellist', id: PANEL_KEY, order: 45, label: () => L('panel.title'), locale: NS,
  }, PanelIcon as unknown as (props: Record<string, unknown>) => ReactNode)), 'dsh-code-explainer: main entry')

  ctx.effect(() => slots.inject('main', () => slots.register({
    name: 'main', key: PANEL_KEY, locale: NS,
  }, MainPanelSlot)), 'dsh-code-explainer: main panel')

  ctx.effect(() => slots.inject('sidebar.right.pane.tab', () => slots.register({
    name: 'sidebar.right.pane.tab', key: PANEL_TAB_ID, locale: NS,
  }, SidebarPanelSlot)), 'dsh-code-explainer: right sidebar panel body')

  ctx.effect(() => slots.inject('sidebar.right.tab.document', () => slots.register({
    name: 'sidebar.right.tab.document', key: DOC_PREVIEW_ID, locale: NS,
  }, DocumentSlot)), 'dsh-code-explainer: document preview body')

  ctx.effect(() => slots.inject('sidebar.right.tab.document.actions', () => slots.register({
    name: 'sidebar.right.tab.document.actions', id: 'code-explainer', locale: NS,
  }, DocumentActionSlot)), 'dsh-code-explainer: document preview action')

  const injectFn = (ctx as { inject?: unknown }).inject
  if (typeof injectFn === 'function') {
    ctx.inject?.(['documentPreviews'], scope => {
      scope.effect(() => {
        const previews = serviceOf(scope, 'documentPreviews') as { register(definition: Record<string, unknown>): () => void } | undefined
        if (previews === undefined || typeof previews.register !== 'function') return () => {}
        return previews.register({
          id: DOC_PREVIEW_ID,
          extensions: CODE_EXTENSIONS,
          priority: 'extension',
          title: () => L('viewer.title'),
          loading: 'text-pages',
          wrap: true,
          sourceLines: true,
        })
      }, 'dsh-code-explainer: document preview renderer')
    })
    ctx.inject?.(['sidebarRightTabs'], scope => {
      scope.effect(() => {
        const tabs = serviceOf(scope, 'sidebarRightTabs') as { register(definition: Record<string, unknown>): () => void } | undefined
        if (tabs === undefined || typeof tabs.register !== 'function') return () => {}
        return tabs.register({
          id: PANEL_TAB_ID,
          kind: PANEL_KIND,
          priority: 'extension',
          title: () => L('panel.title'),
          guide: [{
            id: 'code-explainer',
            order: 35,
            title: () => L('panel.title'),
            description: () => L('panel.subtitle'),
          }],
        })
      }, 'dsh-code-explainer: right sidebar panel type')
    })
  }
}
