/** Small render helper for S7b workspace dialog/panel jsdom tests. */
import type { ReactElement } from 'react'
import { act, createRoot, resetDocument, useSyncExternalStore, type Observable, type Root } from './client-dom.ts'

export type SelectorHook<State> = <Selected>(selector: (state: State) => Selected) => Selected

/** Build a selector hook over one test observable. */
export function makeHook<State>(obs: Observable<State>): SelectorHook<State> {
  return function useHook<Selected>(selector: (state: State) => Selected): Selected {
    const snapshot = useSyncExternalStore(obs.subscribe, obs.getSnapshot, obs.getSnapshot)
    return selector(snapshot)
  }
}

/** Minimal mount surface shared by workspace component tests. */
export interface WorkspaceMount {
  readonly container: HTMLDivElement
  readonly root: Root
  q<T extends Element = HTMLElement>(selector: string, scope?: ParentNode): T | null
  qa<T extends Element = HTMLElement>(selector: string, scope?: ParentNode): T[]
  flush(ms?: number): Promise<void>
  click(element: Element): Promise<void>
  key(element: Element | Document, keyName: string, init?: KeyboardEventInit): Promise<void>
  typeInto(input: HTMLInputElement, value: string): Promise<void>
  select(element: HTMLSelectElement, value: string): Promise<void>
  rerender(element: ReactElement): Promise<void>
  unmount(): Promise<void>
}

/** Mount one React element into a fresh document container. */
export async function mountWorkspace(element: ReactElement): Promise<WorkspaceMount> {
  resetDocument()
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  await act(async () => { root.render(element) })
  const flush = async (ms = 0): Promise<void> => {
    await act(async () => { await new Promise<void>(resolve => { setTimeout(resolve, ms) }) })
  }
  return {
    container,
    root,
    q: <T extends Element = HTMLElement,>(selector: string, scope: ParentNode = document): T | null =>
      scope.querySelector<T>(selector),
    qa: <T extends Element = HTMLElement,>(selector: string, scope: ParentNode = document): T[] =>
      [...scope.querySelectorAll<T>(selector)],
    flush,
    click: async (element: Element): Promise<void> => {
      await act(async () => { (element as HTMLElement).click() })
    },
    key: async (element: Element | Document, keyName: string, init: KeyboardEventInit = {}): Promise<void> => {
      await act(async () => {
        element.dispatchEvent(new window.KeyboardEvent('keydown', { key: keyName, bubbles: true, cancelable: true, ...init }))
      })
    },
    typeInto: async (input: HTMLInputElement, value: string): Promise<void> => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set
      await act(async () => {
        if (setter !== undefined) setter.call(input, value)
        else input.value = value
        input.dispatchEvent(new window.Event('input', { bubbles: true }))
      })
    },
    select: async (element: HTMLSelectElement, value: string): Promise<void> => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value')?.set
      await act(async () => {
        if (setter !== undefined) setter.call(element, value)
        else element.value = value
        element.dispatchEvent(new window.Event('change', { bubbles: true }))
      })
    },
    rerender: async (next: ReactElement): Promise<void> => {
      await act(async () => { root.render(next) })
    },
    unmount: async (): Promise<void> => {
      await act(async () => { root.unmount() })
      container.remove()
    },
  }
}
