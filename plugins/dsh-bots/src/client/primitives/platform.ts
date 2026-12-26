/** Desktop platform probes and clipboard helpers for the sidebar shell. */

/**
 * Whether the page runs inside the macOS desktop shell (hiddenInset titlebar).
 * Plain web never sets `data-platform="darwin"`.
 */
export function isDarwinDesktop(): boolean {
  return typeof document !== 'undefined' && document.documentElement.dataset.platform === 'darwin'
}

/** Whether the page runs with the Windows native titlebar caption. */
export function isWindowsTitlebar(): boolean {
  return typeof document !== 'undefined' && document.documentElement.hasAttribute('data-windows-titlebar')
}

/** Copy text to the system clipboard; resolves false when the browser denies or lacks it. */
export async function writeClipboard(text: string): Promise<boolean> {
  try {
    const clipboard = navigator.clipboard as { writeText?: (value: string) => Promise<void> } | undefined
    if (typeof clipboard?.writeText !== 'function') return false
    await clipboard.writeText(text)
    return true
  } catch {
    return false
  }
}

const NAVIGATION_KEYS = new Set(['Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End'])
const automaticReleases = new WeakMap<HTMLElement, () => void>()

/**
 * Focus an automatic destination without the visible focus ring until the user
 * navigates by keyboard or the element blurs. Mirrors the official helper.
 */
export function focusWithoutRing(element: HTMLElement, options?: FocusOptions): void {
  automaticReleases.get(element)?.()
  const release = (): void => {
    element.removeAttribute('data-dsh-automatic-focus')
    element.removeEventListener('blur', release)
    element.removeEventListener('keydown', navigate, true)
    automaticReleases.delete(element)
  }
  const navigate = (event: KeyboardEvent): void => {
    if (!event.isComposing && !event.ctrlKey && !event.altKey && !event.metaKey && NAVIGATION_KEYS.has(event.key)) release()
  }
  automaticReleases.set(element, release)
  element.setAttribute('data-dsh-automatic-focus', '')
  element.addEventListener('blur', release)
  element.addEventListener('keydown', navigate, true)
  element.focus(options)
  if (typeof element.matches === 'function' && !element.matches(':focus')) release()
}
