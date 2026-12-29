/** Minimal local client contracts; never import DSH private client packages. */
import type { BrowserDownloadAction, BrowserDownloadEvent } from './models/downloads.ts'
import type { BrowserPromptResponse, BrowserUiPrompt } from './models/prompts.ts'
import type { AnnotationAnchor } from '../shared/annotations.ts'

export type Translate = (key: string, fallback?: string) => string

export interface SidebarTabActions {
  readonly openTab?: (kind: string, options?: Record<string, unknown>) => void
  readonly bindCommands?: (commands: Record<string, () => void>) => () => void
  readonly close?: () => void
}

export interface SidebarTabInfo {
  readonly id: string
  readonly sessionId?: string
  readonly navigation?: { readonly params?: { readonly url?: string }; readonly revision?: number }
  readonly actions?: SidebarTabActions
  readonly signal?: AbortSignal
  readonly visible?: boolean
}

export interface BrowserBodyRuntimeProps {
  readonly useTabInfo?: () => { readonly tab: SidebarTabInfo; readonly sidebar?: unknown; readonly panel?: unknown }
  readonly tab?: SidebarTabInfo
  readonly t?: Translate
  readonly workspaceKey?: string
  readonly resolveWorkspace?: (signal: AbortSignal) => Promise<string>
  readonly actions?: Record<string, unknown>
  readonly callRpc?: <T = unknown>(endpoint: string, payload?: unknown, signal?: AbortSignal) => Promise<T>
  readonly sessionId?: string
  readonly [key: string]: unknown
}

export interface TabDefinition {
  readonly id: string
  readonly kind: string
  readonly priority?: 'extension' | 'builtin' | 'fallback'
  readonly multiple?: boolean
  readonly keepMounted?: boolean
  readonly title: () => string
  readonly guide?: readonly {
    readonly id: string
    readonly commandId?: string
    readonly order?: number
    readonly title: () => string
    readonly description?: () => string
  }[]
}

export interface SlotRegistry {
  inject?(name: string, callback: () => unknown): unknown
  register(options: Record<string, unknown>, component: (props: BrowserBodyRuntimeProps) => unknown): unknown
}

export interface TabRegistry {
  register(definition: TabDefinition): unknown
}

export interface BrowserClientContext {
  readonly slots?: SlotRegistry
  readonly sidebarRightTabs?: TabRegistry
  readonly sidebarRight?: {
    registerCloseHandler?(kind: string, handler: () => boolean | void): unknown
    registerCloseGuard?(kind: string, guard: (sessionId: string, tab: { readonly id?: string; readonly kind?: string }) => boolean | Promise<boolean>): unknown
  }
  readonly locale?: {
    register?(namespace: string, dictionaries: { readonly zh: Record<string, string>; readonly en: Record<string, string> }): unknown
    bind?(namespace: string): Translate
  }
  effect?(execute: () => unknown, label?: string): unknown
  inject?(dependencies: readonly string[], callback: (scope: BrowserClientContext) => unknown): unknown
  get?(name: string): unknown
}

export interface DesktopBrowserReservation {
  readonly lease: string
  readonly partition: string
  /** Extended Desktop shells report the stable BrowserHost page id for this lease. */
  readonly pageId?: string
}

export interface BrowserAnnotationPick {
  readonly pageId: string
  readonly pageUrl: string
  readonly pageTitle: string
  readonly anchor: AnnotationAnchor
  readonly viewportRect?: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
  readonly html: string
  readonly computedStyle: Readonly<Record<string, string>>
  readonly matchedStyles: readonly {
    readonly selector: string
    readonly origin?: string
    readonly declarations: readonly { readonly name: string; readonly value: string; readonly important?: boolean }[]
  }[]
  readonly boxModel: Readonly<Record<string, number>>
  readonly screenshotPath: string | null
  readonly screenshotPreviewDataUrl: string | null
}

export type BrowserBridgeEvent =
  | { readonly type: 'prompt'; readonly prompt: BrowserUiPrompt }
  | { readonly type: 'download'; readonly event: BrowserDownloadEvent }
  | { readonly type: 'annotation-pick'; readonly pick: BrowserAnnotationPick }
  | { readonly type: 'annotation-pick-error'; readonly message: string }
  | { readonly type: 'page-lifecycle'; readonly state: 'suspended' | 'active'; readonly reason: string }

export interface BrowserHoverElement {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly tag: string
}

export interface BrowserRegionCapture {
  readonly path: string
  readonly width: number
  readonly height: number
  readonly bytes: number
}

export interface DesktopBrowserBridge {
  acquire?(workspace: string): Promise<DesktopBrowserReservation>
  release?(lease: string): Promise<void>
  onOpenRequested?(lease: string, listener: (url: string) => void): () => void
  /** Optional extended capabilities advertised by a newer Desktop shell. */
  openPage?(input: { readonly scope: string; readonly profileId?: string; readonly url: string }): Promise<{ readonly pageId: string }>
  onEvent?(lease: string, listener: (event: BrowserBridgeEvent) => void): () => void
  respondPrompt?(lease: string, requestId: string, response: BrowserPromptResponse): Promise<void>
  downloadAction?(lease: string, downloadId: string, action: BrowserDownloadAction): Promise<void>
  annotationPick?(lease: string, action: 'start' | 'stop'): Promise<void>
  annotationHover?(lease: string, x: number, y: number): Promise<BrowserHoverElement | null>
  annotationPickAt?(lease: string, x: number, y: number): Promise<void>
  captureRegion?(lease: string, rect: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }): Promise<BrowserRegionCapture>
  pageLifecycle?(lease: string, action: 'resume'): Promise<void>
  pageVisibility?(lease: string, visible: boolean): Promise<void>
  pageAppearance?(lease: string, scheme: 'auto' | 'light' | 'dark'): Promise<void>
  pageMetrics?(lease: string): Promise<{ readonly viewportWidth: number; readonly contentWidth: number }>
  openExternal?(url: string): Promise<void>
}

export interface DesktopCarrier {
  readonly protocolVersion?: number
  readonly browser?: DesktopBrowserBridge
}

export interface WebviewElement extends HTMLElement {
  loadURL(url: string): Promise<void>
  getURL(): string
  getTitle(): string
  canGoBack(): boolean
  canGoForward(): boolean
  clearHistory(): void
  goBack(): void
  goForward(): void
  reload(): void
  reloadIgnoringCache?(): void
  openDevTools?(): void
  stop?(): void
  isLoading(): boolean
  findInPage?(text: string, options?: { readonly forward?: boolean; readonly findNext?: boolean; readonly matchCase?: boolean }): number
  stopFindInPage?(action: 'clearSelection' | 'keepSelection' | 'activateSelection'): void
  setZoomFactor?(factor: number): void
  getZoomFactor?(): number
  setAudioMuted?(muted: boolean): void
  isAudioMuted?(): boolean
  isCurrentlyAudible?(): boolean
}
