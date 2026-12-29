import type { BrowserAnnotation, AnnotationAnchor } from './annotations.ts'
export type { BrowserAnnotation, AnnotationAnchor } from './annotations.ts'
import type { BrowserSearchEngine } from './url.ts'

/** DSH custom RPC channel prefix (same naming convention as `/timeline` and `/dsh-calendar`). */
export const BROWSER_RPC_CHANNEL = '/dsh-browser'

/** Desktop BrowserHost protocol version this plugin speaks. */
export const BROWSER_HOST_PROTOCOL = 1

export const BROWSER_CAPABILITIES = {
  pageLease: 'browser.page-lease.v1',
  persistentProfiles: 'browser.profiles.persistent.v1',
  cdpProxy: 'browser.cdp-proxy.v1',
  prompts: 'browser.prompts.v1',
  downloads: 'browser.downloads.v1',
  uploads: 'browser.uploads.v1',
  clipboard: 'browser.clipboard.v1',
  certificates: 'browser.certificates.v1',
  passkeys: 'browser.passkeys.v1',
  extensions: 'browser.extensions.v1',
  passwords: 'browser.passwords.v1',
  cookieImport: 'browser.cookie-import.v1',
  dataImport: 'browser.data-import.v1',
  memorySaver: 'browser.memory-saver.v1',
} as const

export type BrowserCapability = (typeof BROWSER_CAPABILITIES)[keyof typeof BROWSER_CAPABILITIES]

export const BROWSER_IDENTITY_MODES = ['native', 'clean'] as const
export type BrowserIdentityMode = (typeof BROWSER_IDENTITY_MODES)[number]

export type BrowserGrantLevel = 'observe' | 'interact'

export interface BrowserGrant {
  readonly sessionId: string
  readonly pageId: string
  readonly level: BrowserGrantLevel
  readonly origin: string
  readonly createdAt: number
}

export interface BrowserProfileInfo {
  readonly id: string
  readonly label: string
  readonly scope: 'default' | 'isolated'
  readonly partition: string
  readonly source?: {
    readonly browserFamily: string
    readonly profileName?: string
    readonly importedAt: number
  }
}

export interface BrowserSettings {
  readonly defaultSearchEngine: BrowserSearchEngine
  readonly defaultZoom: number
  readonly memorySaverHours: number
  readonly historyEnabled: boolean
  readonly browserIdentity: BrowserIdentityMode
  readonly extensionsEnabled: boolean
  readonly passwordManagerEnabled: boolean
  readonly webStoreEnabled: boolean
}

export const DEFAULT_BROWSER_SETTINGS: BrowserSettings = {
  defaultSearchEngine: 'google',
  defaultZoom: 0,
  memorySaverHours: 4,
  historyEnabled: true,
  browserIdentity: 'native',
  extensionsEnabled: false,
  passwordManagerEnabled: false,
  webStoreEnabled: false,
}

export interface BrowserStatusView {
  readonly state: 'ready' | 'unavailable'
  readonly protocolVersion: number | null
  readonly capabilities: readonly string[]
  readonly reason: string | null
  readonly profiles: readonly BrowserProfileInfo[]
  readonly defaultProfileId: string
  readonly config: BrowserConfigView
}

export interface BrowserConfigView extends BrowserSettings {
  readonly agentTools: boolean
  readonly requireConsent: boolean
  readonly ownShortcut: boolean
  readonly defaultProfileId: string
}

export interface BrowserPageInfo {
  readonly pageId: string
  readonly scope: string
  readonly profileId: string
  readonly url: string
  readonly title: string
  readonly faviconUrl: string | null
  readonly loading: boolean
  readonly canGoBack: boolean
  readonly canGoForward: boolean
  readonly ownerSessionId: string | null
  readonly agentOwned: boolean
  readonly suspended?: boolean
}

export interface BrowserHostStatus {
  readonly state: 'ready' | 'unavailable'
  readonly protocolVersion?: number
  readonly capabilities?: readonly string[]
  readonly reason?: string
  readonly profiles?: readonly BrowserProfileInfo[]
  readonly defaultProfileId?: string | null
}

export type BrowserNavigateAction = {
  readonly kind: 'goto' | 'back' | 'forward' | 'reload' | 'stop'
  readonly url?: string
  readonly ignoreCache?: boolean
}

export interface BrowserActionEffects {
  readonly url?: string
  readonly title?: string
  readonly newTabs?: readonly { readonly pageId: string; readonly url: string }[]
  readonly popups?: readonly string[]
  readonly downloads?: readonly string[]
  readonly consoleErrors?: readonly string[]
  readonly authNotice?: string
  readonly page?: string
}

export interface BrowserActionResult {
  readonly pageId: string
  readonly revision: number
  readonly url: string
  readonly title: string
  readonly httpStatus: number | null
  readonly effects?: BrowserActionEffects
}

export interface BrowserSnapshotOptions {
  readonly interactive?: boolean
  readonly selector?: string
  readonly depth?: number
  readonly compact?: boolean
  readonly urls?: boolean
  readonly delta?: boolean
}

export interface BrowserSnapshotResult {
  readonly pageId: string
  readonly revision: number
  readonly url: string
  readonly title: string
  readonly snapshot: string
  readonly truncated: boolean
}

export interface BrowserReadRequest {
  readonly action: 'snapshot' | 'find' | 'get' | 'is' | 'console' | 'network' | 'screenshot' | 'fullScreenshot' | 'pdf'
  readonly options?: BrowserSnapshotOptions
  readonly locator?: 'role' | 'text' | 'label'
  readonly value?: string
  readonly what?: 'text' | 'html' | 'value' | 'url' | 'title' | 'visible' | 'enabled' | 'checked'
  readonly element?: string
  readonly selector?: string
  readonly limit?: number
  readonly format?: 'png' | 'jpeg'
  readonly path?: string
}

export interface BrowserActRequest {
  readonly action: 'click' | 'dblclick' | 'hover' | 'fill' | 'type' | 'select' | 'check' | 'uncheck' | 'focus' | 'clear' | 'selectAll' | 'scroll' | 'scrollIntoView' | 'keypress' | 'drag' | 'insertText' | 'mouseMove' | 'mouseClick' | 'mouseDown' | 'mouseUp' | 'mouseWheel'
  readonly element?: string
  readonly selector?: string
  readonly value?: string
  readonly text?: string
  readonly key?: string
  readonly from?: string
  readonly to?: string
  readonly x?: number
  readonly y?: number
  readonly deltaX?: number
  readonly deltaY?: number
  readonly direction?: 'up' | 'down'
  readonly amount?: number
}

export interface BrowserWaitRequest {
  readonly condition: 'text' | 'textGone' | 'url' | 'selector' | 'load'
  readonly value: string
  readonly timeoutMs?: number
}

export interface BrowserWaitResult {
  readonly pageId: string
  readonly met: boolean
  readonly timedOut: boolean
  readonly url: string
  readonly title: string
  readonly snapshot?: string
}

export interface BrowserDialogRequest {
  readonly action: 'read' | 'accept' | 'dismiss'
  readonly text?: string
}

export interface BrowserEnvRequest {
  readonly action: 'setViewport' | 'setDevice' | 'setOffline' | 'setMedia' | 'setGeolocation'
  readonly width?: number
  readonly height?: number
  readonly scale?: number
  readonly mobile?: boolean
  readonly reset?: boolean
  readonly name?: string
  readonly state?: 'on' | 'off'
  readonly colorScheme?: 'dark' | 'light'
  readonly reducedMotion?: 'reduce' | 'no-preference'
  readonly latitude?: number
  readonly longitude?: number
}

export interface BrowserPrivilegedRequest {
  readonly action: 'evaluate' | 'upload' | 'download' | 'cookieGet' | 'cookieSet' | 'cookieDelete' | 'cookieImport' | 'cookieRefresh' | 'storageGet' | 'storageSet' | 'storageClear' | 'setHeaders' | 'setCredentials' | 'interceptEnable' | 'interceptDisable' | 'interceptList' | 'clipboardRead' | 'clipboardWrite' | 'clearData' | 'proceedCertificate' | 'highlight'
  readonly expression?: string
  readonly files?: readonly string[]
  readonly element?: string
  readonly selector?: string
  readonly path?: string
  readonly url?: string
  readonly cookie?: Record<string, unknown>
  readonly name?: string
  readonly domain?: string
  readonly payload?: Record<string, unknown>
  readonly storage?: 'local' | 'session'
  readonly key?: string
  readonly value?: string
  readonly headers?: Readonly<Record<string, string>>
  readonly username?: string
  readonly password?: string
  readonly patterns?: readonly string[]
  readonly text?: string
  readonly scope?: 'cookies' | 'storage' | 'cache' | 'all'
}

export interface BrowserHostEvent {
  readonly type: 'page-created' | 'page-closed' | 'page-updated' | 'dialog' | 'prompt' | 'download' | 'agent-activity'
  readonly pageId: string
  readonly page?: BrowserPageInfo
}

/** Memory Saver host API. */
export interface BrowserMemoryHostApi {
  setPolicy(input: { readonly idleHours: number }): Promise<void>
  getPolicy(): Promise<{ readonly idleHours: number }>
  hold(pageId: string): Promise<void>
  release(pageId: string): Promise<void>
  reclaim(input?: { readonly pageId?: string; readonly force?: boolean }): Promise<{ readonly reclaimed: number }>
}

export interface BrowserProfileHostApi {
  list(): Promise<readonly BrowserProfileInfo[]>
  create(input: { readonly label: string; readonly scope: 'default' | 'isolated' }): Promise<BrowserProfileInfo>
  delete(profileId: string): Promise<void>
  setDefault(profileId: string | null): Promise<void>
}

export interface BrowserIdentityHostApi {
  get(): Promise<BrowserIdentityMode>
  set(mode: BrowserIdentityMode): Promise<void>
}

export interface BrowserCookieHostApi {
  sources(): Promise<unknown>
  import(input: Record<string, unknown>): Promise<unknown>
  refresh(input: Record<string, unknown>): Promise<unknown>
  clear(input: Record<string, unknown>): Promise<unknown>
}

export interface BrowserDataImportHostApi {
  detect(): Promise<unknown>
  run(input: Record<string, unknown>): Promise<unknown>
}

export interface BrowserExtensionHostApi {
  list(): Promise<unknown>
  add?(input: { readonly path: string }): Promise<unknown>
  reload(input: { readonly id: string }): Promise<unknown>
  setEnabled(input: { readonly id: string; readonly enabled: boolean }): Promise<unknown>
  remove?(input: { readonly id: string }): Promise<unknown>
}

export interface BrowserPasswordHostApi {
  status(): Promise<unknown>
  list(): Promise<unknown>
  import(input: Record<string, unknown>): Promise<unknown>
  remove(input: { readonly id: string }): Promise<unknown>
}

/**
 * The upstream `ctx.desktopBrowserHost` service contract.
 * Electron main owns pages, partitions and CDP; the Host-side bridge implements
 * this interface and plugin code only calls it. A method absent from an older
 * bridge is treated as `browser_capability_unavailable`.
 */
export interface DesktopBrowserHost {
  readonly protocolVersion: number
  capabilities(): readonly string[]
  getStatus(): Promise<BrowserHostStatus>
  listPages(scope: string): Promise<readonly BrowserPageInfo[]>
  getPage(pageId: string): Promise<BrowserPageInfo | null>
  createPage(input: {
    readonly scope: string
    readonly profileId: string
    readonly url: string
    readonly ownerSessionId: string | null
    readonly agentOwned: boolean
  }): Promise<BrowserPageInfo>
  closePage(pageId: string): Promise<void>
  navigate(pageId: string, action: BrowserNavigateAction): Promise<BrowserActionResult>
  read(pageId: string, request: BrowserReadRequest): Promise<unknown>
  act(pageId: string, request: BrowserActRequest): Promise<BrowserActionResult>
  wait(pageId: string, request: BrowserWaitRequest): Promise<BrowserWaitResult>
  dialog(pageId: string, request: BrowserDialogRequest): Promise<unknown>
  env(pageId: string, request: BrowserEnvRequest): Promise<unknown>
  privileged(pageId: string, request: BrowserPrivilegedRequest): Promise<unknown>
  subscribe(listener: (event: BrowserHostEvent) => void): () => void
  readonly profiles?: BrowserProfileHostApi | undefined
  readonly identity?: BrowserIdentityHostApi | undefined
  readonly cookies?: BrowserCookieHostApi | undefined
  readonly dataImport?: BrowserDataImportHostApi | undefined
  readonly extensions?: BrowserExtensionHostApi | undefined
  readonly passwords?: BrowserPasswordHostApi | undefined
  readonly memory?: BrowserMemoryHostApi | undefined
}

export type BrowserApprovalOutcome = 'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'

export interface BrowserApprovalRequest {
  readonly agent: unknown
  readonly callId: unknown
  readonly signal: AbortSignal
  readonly toolName: string
  readonly reason: string
}

/** Host-side abstraction over `ctx.approval`; tests inject a deterministic fake. */
export interface BrowserApprovalPort {
  request(request: BrowserApprovalRequest): Promise<BrowserApprovalOutcome>
}

export interface BrowserAnnotationDelivery {
  readonly sessionId: string
  readonly annotations: readonly BrowserAnnotation[]
  readonly signal: AbortSignal
}

export interface BrowserDrawingDelivery {
  readonly sessionId: string
  readonly pageUrl: string
  readonly pageTitle: string
  readonly screenshotPath: string
  readonly signal: AbortSignal
}

export interface BrowserToolCallContext {
  readonly sessionId: string
  readonly signal: AbortSignal
  readonly toolName: string
  readonly requestApproval: (reason: string) => Promise<BrowserApprovalOutcome>
}

export interface BrowserRpcSuccess<T = unknown> {
  readonly ok: true
  readonly value: T
}

export interface BrowserRpcFailure {
  readonly ok: false
  readonly error: {
    readonly code: string
    readonly message: string
    readonly details: Readonly<Record<string, unknown>>
  }
}

export type BrowserRpcResult<T = unknown> = BrowserRpcSuccess<T> | BrowserRpcFailure

export interface BrowserAnnotationPatch {
  readonly note?: string
  readonly anchor?: AnnotationAnchor | null
  readonly screenshotPath?: string | null
  readonly styleEvidence?: unknown | null
  readonly state?: 'live' | 'stale' | 'detached'
}
