import type { BrowserBridgeEvent, BrowserHoverElement, BrowserRegionCapture, DesktopBrowserBridge, DesktopCarrier } from './contract.ts'
import type { BrowserDownloadAction } from './models/downloads.ts'
import type { BrowserPromptResponse } from './models/prompts.ts'

/**
 * Methods added to the Desktop preload bridge together with the BrowserHost
 * protocol. Older Desktop shells expose only acquire/release/onOpenRequested;
 * registering the extension browser kind there would shadow the official
 * browser with a shell this plugin's host side cannot serve.
 */
const EXTENDED_BRIDGE_METHODS = [
  'onEvent',
  'respondPrompt',
  'downloadAction',
  'annotationPick',
  'annotationHover',
  'annotationPickAt',
  'captureRegion',
  'pageLifecycle',
  'pageVisibility',
  'pageAppearance',
  'pageMetrics',
  'openExternal',
] as const

/** Read the Desktop preload bridge without assuming the newer extended fields exist. */
export function desktopBrowserBridge(): DesktopBrowserBridge | undefined {
  const carrier = (globalThis as typeof globalThis & { dshDesktop?: DesktopCarrier }).dshDesktop
  if (carrier === undefined || carrier.protocolVersion !== 1) return undefined
  return carrier.browser
}

/** True only when the shell carries the complete extended bridge this plugin is built against. */
export function supportsExtendedDesktopBridge(bridge: DesktopBrowserBridge | undefined): boolean {
  if (bridge === undefined) return false
  return EXTENDED_BRIDGE_METHODS.every(method => typeof bridge[method] === 'function')
}

/** Current webview partition/lease carrier for a Session workspace key. */
export async function acquireBrowserLease(workspaceKey: string): Promise<{ lease: string; partition: string; pageId?: string } | null> {
  const bridge = desktopBrowserBridge()
  if (bridge?.acquire === undefined) return null
  try {
    const reservation = await bridge.acquire(workspaceKey)
    return typeof reservation.pageId === 'string' && reservation.pageId.length > 0
      ? { lease: reservation.lease, partition: reservation.partition, pageId: reservation.pageId }
      : { lease: reservation.lease, partition: reservation.partition }
  } catch {
    return null
  }
}

export async function releaseBrowserLease(lease: string): Promise<void> {
  const bridge = desktopBrowserBridge()
  if (bridge?.release === undefined) return
  try { await bridge.release(lease) } catch { /* guest already released */ }
}

export function subscribeBrowserEvents(lease: string, listener: (event: BrowserBridgeEvent) => void): () => void {
  const bridge = desktopBrowserBridge()
  if (bridge?.onEvent === undefined) return () => {}
  try { return bridge.onEvent(lease, listener) } catch { return () => {} }
}

export async function respondBrowserPrompt(lease: string, requestId: string, response: BrowserPromptResponse): Promise<void> {
  const bridge = desktopBrowserBridge()
  if (bridge?.respondPrompt === undefined) throw new Error('The Desktop browser host does not support prompt responses.')
  await bridge.respondPrompt(lease, requestId, response)
}

export async function runBrowserDownloadAction(lease: string, downloadId: string, action: BrowserDownloadAction): Promise<void> {
  const bridge = desktopBrowserBridge()
  if (bridge?.downloadAction === undefined) throw new Error('The Desktop browser host does not support download actions.')
  await bridge.downloadAction(lease, downloadId, action)
}

/** Whether this Desktop shell exposes the CDP Overlay element picker for annotations. */
export function supportsAnnotationPick(): boolean {
  const bridge = desktopBrowserBridge()
  return typeof bridge?.annotationHover === 'function' && typeof bridge?.annotationPickAt === 'function'
}

/** Hit-test one viewport point under the renderer-side annotation blocker. */
export async function hoverBrowserElement(lease: string, x: number, y: number): Promise<BrowserHoverElement | null> {
  const bridge = desktopBrowserBridge()
  if (typeof bridge?.annotationHover !== 'function') return null
  const hovered = await bridge.annotationHover(lease, x, y)
  if (hovered === null || typeof hovered !== 'object') return null
  const { x: left, y: top, width, height } = hovered
  if (![left, top, width, height].every(value => typeof value === 'number' && Number.isFinite(value)) || width <= 0 || height <= 0) return null
  return {
    x: left,
    y: top,
    width,
    height,
    tag: typeof hovered.tag === 'string' ? hovered.tag.slice(0, 32) : 'element',
  }
}

/** Resolve one viewport point to a page element for annotation. */
export async function pickBrowserElementAt(lease: string, x: number, y: number): Promise<void> {
  const bridge = desktopBrowserBridge()
  if (typeof bridge?.annotationPickAt !== 'function') throw new Error('The Desktop browser host does not support pointer element picking.')
  await bridge.annotationPickAt(lease, x, y)
}

/** Capture one renderer region (page plus host drawing overlay) as a PNG artifact. */
export async function captureBrowserRegion(lease: string, rect: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }): Promise<BrowserRegionCapture> {
  const bridge = desktopBrowserBridge()
  if (typeof bridge?.captureRegion !== 'function') throw new Error('The Desktop browser host does not support page region capture.')
  const captured = await bridge.captureRegion(lease, rect)
  if (typeof captured?.path !== 'string' || captured.path.length === 0
    || !(typeof captured.width === 'number' && captured.width > 0)
    || !(typeof captured.height === 'number' && captured.height > 0)) {
    throw new Error('The Desktop browser host returned an invalid screenshot.')
  }
  return captured
}

export async function setAnnotationPick(lease: string, action: 'start' | 'stop'): Promise<void> {
  const bridge = desktopBrowserBridge()
  if (typeof bridge?.annotationPick !== 'function') throw new Error('The Desktop browser host does not support element picking.')
  await bridge.annotationPick(lease, action)
}

/** Tell the Desktop host whether this tab is currently visible so Memory Saver idle timers start when hidden. */
export async function reportPageVisibility(lease: string, visible: boolean): Promise<void> {
  const bridge = desktopBrowserBridge()
  if (typeof bridge?.pageVisibility !== 'function') return
  await bridge.pageVisibility(lease, visible)
}

/** Resume a page that Memory Saver suspended. */
export async function resumeBrowserPage(lease: string): Promise<void> {
  const bridge = desktopBrowserBridge()
  if (typeof bridge?.pageLifecycle !== 'function') throw new Error('The Desktop browser host does not support page resume.')
  await bridge.pageLifecycle(lease, 'resume')
}

/** Persist or clear the emulated color scheme for one page. */
export async function setBrowserPageAppearance(lease: string, scheme: 'auto' | 'light' | 'dark'): Promise<void> {
  const bridge = desktopBrowserBridge()
  if (typeof bridge?.pageAppearance !== 'function') throw new Error('The Desktop browser host does not support page appearance.')
  await bridge.pageAppearance(lease, scheme)
}

/** Read layout widths for Fit to Width; fails closed when the bridge lacks metrics. */
export async function readBrowserPageMetrics(lease: string): Promise<{ readonly viewportWidth: number; readonly contentWidth: number }> {
  const bridge = desktopBrowserBridge()
  if (typeof bridge?.pageMetrics !== 'function') throw new Error('The Desktop browser host does not support page metrics.')
  const metrics = await bridge.pageMetrics(lease)
  if (typeof metrics?.viewportWidth !== 'number' || typeof metrics?.contentWidth !== 'number' || !(metrics.viewportWidth > 0) || !(metrics.contentWidth > 0)) {
    throw new Error('The page did not report layout metrics.')
  }
  return metrics
}

/** Open an HTTP(S) URL in the system default browser; fails closed when the bridge lacks the method. */
export async function openBrowserExternal(url: string): Promise<void> {
  const bridge = desktopBrowserBridge()
  if (typeof bridge?.openExternal !== 'function') throw new Error('The Desktop browser host does not support opening external browsers.')
  await bridge.openExternal(url)
}
