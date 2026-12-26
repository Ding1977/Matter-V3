/**
 * Minimal browser APIs Mantine / BlockNote expect in jsdom tests, plus a
 * ResizeObserver stub whose callbacks tests can trigger manually.
 */

interface TrackedObserver {
  readonly callback: ResizeObserverCallback
  readonly observer: ResizeObserver
  readonly targets: Set<Element>
}

const trackedObservers = new Set<TrackedObserver>()

class TrackedResizeObserver implements ResizeObserver {
  private readonly entry: TrackedObserver

  constructor(callback: ResizeObserverCallback) {
    this.entry = { callback, observer: this, targets: new Set() }
    trackedObservers.add(this.entry)
  }

  observe(target: Element): void {
    this.entry.targets.add(target)
  }

  unobserve(target: Element): void {
    this.entry.targets.delete(target)
  }

  disconnect(): void {
    trackedObservers.delete(this.entry)
    this.entry.targets.clear()
  }
}

/**
 * Fire every active ResizeObserver callback, optionally only for observers
 * watching one element. Used by tests to simulate image loads or container
 * width changes after changing the measured node's height.
 * @param target - optional observed element that must be among the targets.
 */
export function triggerResizeObservers(target?: Element): void {
  for (const entry of [...trackedObservers]) {
    if (entry.targets.size === 0) continue
    if (target !== undefined && !entry.targets.has(target)) continue
    const entries = [...entry.targets]
      .filter((node) => target === undefined || node === target)
      .map((node) => ({
        target: node,
        contentRect: node.getBoundingClientRect(),
        borderBoxSize: [],
        contentBoxSize: [],
        devicePixelContentBoxSize: [],
      })) as ResizeObserverEntry[]
    entry.callback(entries, entry.observer)
  }
}

/** Remove all tracked observers between tests. */
export function resetResizeObservers(): void {
  trackedObservers.clear()
}

/** Install shims missing from jsdom (no-op outside jsdom). */
export function installDomShims(): void {
  if (typeof window === "undefined") return
  resetResizeObservers()
  if (typeof globalThis.ResizeObserver === "undefined") {
    globalThis.ResizeObserver = TrackedResizeObserver
  }
  if (typeof window.matchMedia !== "function") {
    window.matchMedia = ((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    })) as typeof window.matchMedia
  }
  if (typeof Element !== "undefined" && typeof Element.prototype.scrollIntoView !== "function") {
    Element.prototype.scrollIntoView = () => undefined
  }
}
