/**
 * jsdom environment and shared React handles for the Client DOM tests.
 * Importing this module installs browser globals before React DOM loads.
 */
import { JSDOM } from 'jsdom'

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/', pretendToBeVisual: true })
const win = dom.window

class FakePointerEvent extends win.MouseEvent {
  readonly pointerId: number
  readonly pointerType: string
  constructor(type: string, init: MouseEventInit & { pointerId?: number; pointerType?: string } = {}) {
    super(type, init)
    this.pointerId = init.pointerId ?? 1
    this.pointerType = init.pointerType ?? 'mouse'
  }
}

const expose: Record<string, unknown> = {
  window: win,
  document: win.document,
  navigator: win.navigator,
  HTMLElement: win.HTMLElement,
  HTMLInputElement: win.HTMLInputElement,
  HTMLButtonElement: win.HTMLButtonElement,
  Element: win.Element,
  Node: win.Node,
  Event: win.Event,
  KeyboardEvent: win.KeyboardEvent,
  MouseEvent: win.MouseEvent,
  FocusEvent: win.FocusEvent,
  PointerEvent: FakePointerEvent,
  CustomEvent: win.CustomEvent,
  getComputedStyle: win.getComputedStyle.bind(win),
  requestAnimationFrame: (cb: (time: number) => void): number => setTimeout(() => { cb(Date.now()) }, 0) as unknown as number,
  cancelAnimationFrame: (id: number): void => { clearTimeout(id as unknown as ReturnType<typeof setTimeout>) },
  localStorage: win.localStorage,
  sessionStorage: win.sessionStorage,
  matchMedia: (query: string): MediaQueryList => ({
    matches: false, media: query, onchange: null,
    addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
  }) as unknown as MediaQueryList,
  ResizeObserver: class ResizeObserver {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  },
  MutationObserver: win.MutationObserver,
}
for (const [key, value] of Object.entries(expose)) {
  if (!(key in globalThis) || key === 'window' || key === 'document' || key === 'navigator') {
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true })
  } else if (key === 'Event' || key === 'KeyboardEvent' || key === 'MouseEvent' || key === 'FocusEvent' || key === 'CustomEvent' || key === 'HTMLElement' || key === 'Element' || key === 'Node') {
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true })
  }
}
// Replace jsdom's missing PointerEvent with a MouseEvent subclass.
Object.defineProperty(win, 'PointerEvent', { value: FakePointerEvent, configurable: true })
Object.defineProperty(globalThis, 'PointerEvent', { value: FakePointerEvent, configurable: true })
Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { value: true, configurable: true })

export const React = await import('react')
Object.defineProperty(globalThis, 'React', { value: React, configurable: true, writable: true })
export const { createRoot } = await import('react-dom/client')
export const act = React.act
export const useSyncExternalStore = React.useSyncExternalStore
export { win, FakePointerEvent }
export type Root = ReturnType<typeof createRoot>

/** Small observable source matching the renderer's getSnapshot/subscribe contract. */
export interface Observable<T> {
  getSnapshot(): T
  subscribe(listener: () => void): () => void
  set(next: T): void
}

export function observable<T>(initial: T): Observable<T> {
  let value = initial
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => value,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    set: (next) => {
      if (Object.is(next, value)) return
      value = next
      for (const listener of [...listeners]) listener()
    },
  }
}

/** Wait for microtasks and short timers under React act(). */
export async function flush(ms = 0): Promise<void> {
  await act(async () => {
    await new Promise<void>(resolve => { setTimeout(resolve, ms) })
  })
}

/** Reset per-test document state. */
export function resetDocument(): void {
  document.body.innerHTML = ''
  const root = document.documentElement
  for (const attr of ['data-platform', 'data-windows-titlebar', 'data-fullscreen']) root.removeAttribute(attr)
  delete root.dataset.platform
}
