import { JSDOM } from 'jsdom'

const KEYS = [
  'window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLButtonElement', 'Node', 'Element',
  'Event', 'MouseEvent', 'KeyboardEvent', 'FocusEvent', 'CustomEvent', 'DOMRect', 'getComputedStyle',
  'requestAnimationFrame', 'cancelAnimationFrame', 'Selection', 'Range', 'NodeFilter', 'MutationObserver',
  'IS_REACT_ACT_ENVIRONMENT',
] as const

/** Install a fresh jsdom into globalThis and return a cleanup that restores every descriptor. */
export function installDom(): () => void {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/', pretendToBeVisual: true })
  const saved = new Map<string, PropertyDescriptor | undefined>()
  for (const key of KEYS) saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
  const window = dom.window as unknown as Record<string, unknown>
  const assign = (key: string, value: unknown): void => {
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true })
  }
  assign('window', dom.window)
  assign('document', dom.window.document)
  assign('navigator', dom.window.navigator)
  for (const key of ['HTMLElement', 'HTMLInputElement', 'HTMLButtonElement', 'Node', 'Element', 'Event', 'MouseEvent',
    'KeyboardEvent', 'FocusEvent', 'CustomEvent', 'DOMRect', 'Selection', 'Range', 'NodeFilter', 'MutationObserver']) {
    assign(key, window[key])
  }
  assign('getComputedStyle', dom.window.getComputedStyle.bind(dom.window))
  assign('requestAnimationFrame', (callback: FrameRequestCallback) => setTimeout(() => callback(Date.now()), 0))
  assign('cancelAnimationFrame', (handle: number) => clearTimeout(handle))
  assign('IS_REACT_ACT_ENVIRONMENT', true)
  return () => {
    dom.window.close()
    for (const key of KEYS) {
      const descriptor = saved.get(key)
      if (descriptor === undefined) {
        try { delete (globalThis as Record<string, unknown>)[key] } catch { /* ignore */ }
      } else {
        Object.defineProperty(globalThis, key, descriptor)
      }
    }
  }
}
