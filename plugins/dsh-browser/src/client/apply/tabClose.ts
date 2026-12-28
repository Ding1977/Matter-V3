export interface TabCloseConfirmRequest {
  readonly count: number
  readonly message: string
}

type ConfirmListener = (request: TabCloseConfirmRequest | null) => void

interface PendingConfirm {
  readonly request: TabCloseConfirmRequest
  readonly resolve: (allow: boolean) => void
  readonly promise: Promise<boolean>
}

const unsentCounts = new Map<string, number>()
const listeners = new Map<string, Set<ConfirmListener>>()
const pending = new Map<string, PendingConfirm>()

function emit(tabId: string): void {
  const request = pending.get(tabId)?.request ?? null
  for (const listener of listeners.get(tabId) ?? []) listener(request)
}

export function setUnsentAnnotationCount(tabId: string, count: number): void {
  if (tabId.length === 0) return
  const normalized = Number.isFinite(count) && count > 0 ? Math.trunc(count) : 0
  if (normalized === 0) unsentCounts.delete(tabId)
  else unsentCounts.set(tabId, normalized)
}

export function clearUnsentAnnotationCount(tabId: string): void {
  if (tabId.length === 0) return
  unsentCounts.delete(tabId)
  const current = pending.get(tabId)
  if (current !== undefined) {
    pending.delete(tabId)
    emit(tabId)
    current.resolve(false)
  }
}

export function unsentAnnotationCount(tabId: string): number {
  return unsentCounts.get(tabId) ?? 0
}

export function subscribeTabCloseConfirm(tabId: string, listener: ConfirmListener): () => void {
  if (tabId.length === 0) return () => {}
  let set = listeners.get(tabId)
  if (set === undefined) {
    set = new Set()
    listeners.set(tabId, set)
  }
  set.add(listener)
  listener(pending.get(tabId)?.request ?? null)
  return () => {
    const current = listeners.get(tabId)
    if (current === undefined) return
    current.delete(listener)
    if (current.size === 0) listeners.delete(tabId)
  }
}

export function requestTabCloseConfirm(tabId: string, request: TabCloseConfirmRequest): Promise<boolean> {
  const existing = pending.get(tabId)
  if (existing !== undefined) return existing.promise
  let resolve!: (allow: boolean) => void
  const promise = new Promise<boolean>(done => { resolve = done })
  pending.set(tabId, { request, resolve, promise })
  emit(tabId)
  return promise
}

export function resolveTabCloseConfirm(tabId: string, allow: boolean): void {
  const current = pending.get(tabId)
  if (current === undefined) return
  pending.delete(tabId)
  emit(tabId)
  current.resolve(allow)
}

/** Ask the mounted tab body to confirm; fall back to native confirm or keep the tab (fail-closed). */
export function confirmTabClose(tabId: string, fallbackMessage: string): Promise<boolean> {
  const count = unsentAnnotationCount(tabId)
  if (count <= 0) return Promise.resolve(true)
  if (tabId.length > 0 && (listeners.get(tabId)?.size ?? 0) > 0) {
    return requestTabCloseConfirm(tabId, { count, message: fallbackMessage })
  }
  const nativeConfirm = (globalThis as typeof globalThis & { confirm?: (message?: string) => boolean }).confirm
  if (typeof nativeConfirm === 'function') {
    try { return Promise.resolve(nativeConfirm.call(globalThis, fallbackMessage)) } catch { return Promise.resolve(false) }
  }
  return Promise.resolve(false)
}
