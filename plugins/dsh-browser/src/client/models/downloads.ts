export type BrowserDownloadState = 'in-progress' | 'completed' | 'cancelled' | 'failed'

export interface BrowserDownload {
  readonly id: string
  readonly filename: string
  readonly url: string
  readonly state: BrowserDownloadState
  readonly receivedBytes: number
  readonly totalBytes: number | null
  readonly path: string | null
  readonly error: string | null
}

export type BrowserDownloadEvent =
  | { readonly type: 'started'; readonly id: string; readonly filename: string; readonly url?: string; readonly totalBytes?: number | null }
  | { readonly type: 'progress'; readonly id: string; readonly receivedBytes: number; readonly totalBytes?: number | null }
  | { readonly type: 'completed'; readonly id: string; readonly path?: string | null; readonly receivedBytes?: number }
  | { readonly type: 'cancelled'; readonly id: string }
  | { readonly type: 'failed'; readonly id: string; readonly error?: string }
  | { readonly type: 'dismissed'; readonly id: string }
  | { readonly type: 'cancel-requested'; readonly id: string }

export type BrowserDownloadAction = 'cancel' | 'open' | 'show' | 'dismiss'

/** Pure reducer over ordered host download events; unknown/progress events without a start are ignored. */
export function applyDownloadEvent(downloads: readonly BrowserDownload[], event: BrowserDownloadEvent): BrowserDownload[] {
  if (event.type === 'dismissed') return downloads.filter(item => item.id !== event.id)
  if (event.type === 'started') {
    if (downloads.some(item => item.id === event.id)) return [...downloads]
    const created: BrowserDownload = {
      id: event.id,
      filename: event.filename.slice(0, 256),
      url: event.url ?? '',
      state: 'in-progress',
      receivedBytes: 0,
      totalBytes: event.totalBytes ?? null,
      path: null,
      error: null,
    }
    return [...downloads, created]
  }
  if (event.type === 'cancel-requested') {
    return downloads.map(item => (item.id === event.id ? { ...item, state: 'cancelled' } : item))
  }
  return downloads.map(item => {
    if (item.id !== event.id) return item
    if (event.type === 'progress') {
      if (event.receivedBytes < item.receivedBytes) return item
      return {
        ...item,
        receivedBytes: event.receivedBytes,
        totalBytes: event.totalBytes ?? item.totalBytes,
        state: item.state === 'in-progress' ? 'in-progress' : item.state,
      }
    }
    if (event.type === 'completed') {
      return {
        ...item,
        state: 'completed',
        receivedBytes: event.receivedBytes ?? item.receivedBytes,
        totalBytes: item.totalBytes ?? event.receivedBytes ?? null,
        path: event.path ?? item.path,
        error: null,
      }
    }
    if (event.type === 'cancelled') return { ...item, state: 'cancelled' }
    if (event.type === 'failed') return { ...item, state: 'failed', error: event.error ?? 'Download failed' }
    return item
  })
}

export function downloadActions(download: BrowserDownload): BrowserDownloadAction[] {
  if (download.state === 'in-progress') return ['cancel']
  if (download.state === 'completed') return download.path === null ? ['dismiss'] : ['open', 'show', 'dismiss']
  if (download.state === 'failed') return ['dismiss']
  return ['dismiss']
}

export function shelfVisible(downloads: readonly BrowserDownload[]): boolean {
  return downloads.some(item => item.state === 'in-progress' || item.state === 'completed' || item.state === 'failed')
}

export function downloadProgress(download: BrowserDownload): number | null {
  if (download.totalBytes === null || download.totalBytes <= 0) return null
  return Math.max(0, Math.min(1, download.receivedBytes / download.totalBytes))
}
