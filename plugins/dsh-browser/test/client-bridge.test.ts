import test from 'node:test'
import assert from 'node:assert/strict'
import type { DesktopBrowserBridge, DesktopCarrier } from '../src/client/contract.ts'
import { desktopBrowserBridge, supportsExtendedDesktopBridge } from '../src/client/preload.ts'

const EXTENDED_METHODS = [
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

function extendedBridge(): DesktopBrowserBridge {
  const bridge: Record<string, unknown> = {
    acquire: async () => ({ lease: 'lease', partition: 'persist:dsh-browser-default', pageId: 'page-1' }),
    release: async () => undefined,
    onOpenRequested: () => () => undefined,
  }
  for (const method of EXTENDED_METHODS) bridge[method] = () => undefined
  return bridge as DesktopBrowserBridge
}

test('old Desktop preload bridge is not mistaken for the extended BrowserHost bridge', () => {
  const carrier = globalThis as typeof globalThis & { dshDesktop?: DesktopCarrier }
  const previous = carrier.dshDesktop
  try {
    const oldBridge: DesktopBrowserBridge = {
      acquire: async () => ({ lease: 'lease', partition: 'persist:dsh-browser-default' }),
      release: async () => undefined,
      onOpenRequested: () => () => undefined,
    }
    carrier.dshDesktop = { protocolVersion: 1, browser: oldBridge }
    assert.equal(desktopBrowserBridge(), oldBridge)
    assert.equal(supportsExtendedDesktopBridge(desktopBrowserBridge()), false)

    carrier.dshDesktop = { protocolVersion: 1, browser: extendedBridge() }
    assert.equal(supportsExtendedDesktopBridge(desktopBrowserBridge()), true)
  } finally {
    if (previous === undefined) Reflect.deleteProperty(carrier, 'dshDesktop')
    else carrier.dshDesktop = previous
  }
})

test('the extended bridge gate fails closed when any required method is missing', () => {
  assert.equal(supportsExtendedDesktopBridge(undefined), false)
  const complete = extendedBridge()
  assert.equal(supportsExtendedDesktopBridge(complete), true)
  for (const method of EXTENDED_METHODS) {
    const partial = { ...complete } as Record<string, unknown>
    delete partial[method]
    assert.equal(supportsExtendedDesktopBridge(partial as DesktopBrowserBridge), false, `missing ${method}`)
  }
})
