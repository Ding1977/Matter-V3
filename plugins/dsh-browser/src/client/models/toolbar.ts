import type { AnnotationStorageLike } from './annotations.ts'

export const ZOOM_MIN = 0.25
export const ZOOM_MAX = 5
export const ZOOM_STEP = 0.1

export function clampZoomFactor(factor: number): number {
  if (!Number.isFinite(factor)) return 1
  return Math.round(Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, factor)) * 100) / 100
}

export function stepZoomFactor(factor: number, direction: 'in' | 'out'): number {
  const next = direction === 'in' ? factor + ZOOM_STEP : factor - ZOOM_STEP
  return clampZoomFactor(next)
}

export function formatZoomPercent(factor: number): string {
  return `${String(Math.round(clampZoomFactor(factor) * 100))}%`
}

/** Site key for persistent zoom: scheme + host + port, or '' for non-HTTP pages. */
export function siteKeyForUrl(url: string): string {
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return ''
    return parsed.origin
  } catch {
    return ''
  }
}

export function siteDisplayLabel(url: string): string {
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return ''
    return parsed.host
  } catch {
    return ''
  }
}

export function zoomStorageKey(site: string): string {
  return `dsh-browser:zoom:${site}`
}

export function loadSiteZoom(storage: AnnotationStorageLike | undefined, url: string): number {
  const site = siteKeyForUrl(url)
  if (storage === undefined || site.length === 0) return 1
  try {
    const raw = storage.getItem(zoomStorageKey(site))
    if (raw === null) return 1
    const parsed = Number(raw)
    return Number.isFinite(parsed) ? clampZoomFactor(parsed) : 1
  } catch {
    return 1
  }
}

export function saveSiteZoom(storage: AnnotationStorageLike | undefined, url: string, factor: number): void {
  const site = siteKeyForUrl(url)
  if (storage === undefined || site.length === 0) return
  const clamped = clampZoomFactor(factor)
  try {
    if (clamped === 1) storage.removeItem(zoomStorageKey(site))
    else storage.setItem(zoomStorageKey(site), String(clamped))
  } catch { /* storage may be unavailable */ }
}

/** Initial queries start a new find session (`findNext: true`); stepping moves inside it (`findNext: false`). */
export function findStartOptions(): { forward: boolean; findNext: boolean } {
  return { forward: true, findNext: true }
}

export function findStepOptions(direction: 'next' | 'previous'): { forward: boolean; findNext: boolean } {
  return direction === 'previous' ? { forward: false, findNext: false } : { forward: true, findNext: false }
}

export type SiteAppearance = 'auto' | 'light' | 'dark'

export function appearanceStorageKey(site: string): string {
  return `dsh-browser:appearance:${site}`
}

export function loadSiteAppearance(storage: AnnotationStorageLike | undefined, url: string): SiteAppearance {
  const site = siteKeyForUrl(url)
  if (storage === undefined || site.length === 0) return 'auto'
  try {
    const raw = storage.getItem(appearanceStorageKey(site))
    if (raw === 'light' || raw === 'dark') return raw
    return 'auto'
  } catch {
    return 'auto'
  }
}

export function saveSiteAppearance(storage: AnnotationStorageLike | undefined, url: string, appearance: SiteAppearance): void {
  const site = siteKeyForUrl(url)
  if (storage === undefined || site.length === 0) return
  try {
    if (appearance === 'auto') storage.removeItem(appearanceStorageKey(site))
    else storage.setItem(appearanceStorageKey(site), appearance)
  } catch { /* storage may be unavailable */ }
}

/** Zoom factor that makes the page's content width fit the current viewport width. */
export function fitZoomFactor(currentZoom: number, viewportWidth: number, contentWidth: number): number {
  if (!Number.isFinite(currentZoom)) return 1
  const current = clampZoomFactor(currentZoom)
  if (!Number.isFinite(viewportWidth) || !Number.isFinite(contentWidth) || viewportWidth <= 0 || contentWidth <= 0) return current
  return clampZoomFactor(current * (viewportWidth / contentWidth))
}
