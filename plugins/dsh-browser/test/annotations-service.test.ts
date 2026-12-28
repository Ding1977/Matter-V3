import test from 'node:test'
import assert from 'node:assert/strict'
import { FakeDesktopBrowserHost } from './helpers/fake-host.ts'
import { testService, toolContext } from './helpers/services.ts'
import { BrowserError } from '../src/shared/errors.ts'

function expectBrowserError(error: unknown, code: string): BrowserError {
  assert.ok(error instanceof BrowserError, `expected BrowserError, got ${String(error)}`)
  assert.equal(error.code, code)
  return error
}

test('annotation RPC lifecycle stores notes, marks navigation stale, and delivery uses the callback', async () => {
  const host = new FakeDesktopBrowserHost()
  const deliveries: unknown[] = []
  const { service, approvals, store } = testService({ host, deliverAnnotations: async input => { deliveries.push(input) } })
  const page = await host.createPage({ scope: 'session:S-1', profileId: 'default', url: 'https://example.test/page', ownerSessionId: null, agentOwned: false })
  await service.setGrant({ sessionId: 'S-1', pageId: page.pageId, level: 'observe' })
  const addPayload = {
    sessionId: 'S-1',
    pageId: page.pageId,
    pageUrl: page.url,
    pageTitle: 'Example',
    note: '  align the save button  ',
    anchor: { role: 'button', name: 'Save', text: 'Save', selector: '#save', rect: { x: 1, y: 2, width: 30, height: 40 }, frameId: 'main' },
    screenshotPath: '.dsh-browser/save.png',
    styleEvidence: { color: 'red' },
  }
  const created = await service.addAnnotation(addPayload)
  assert.match(created.id, /^ann-/)
  assert.equal(created.note, 'align the save button')
  assert.equal(created.state, 'live')
  assert.equal(created.deliveredAt, null)
  assert.equal(store.listAnnotations('S-1').length, 1)

  await assert.rejects(() => service.addAnnotation({ ...addPayload, note: '   ' }), (error: unknown) => expectBrowserError(error, 'browser_invalid_request').code === 'browser_invalid_request')
  await assert.rejects(() => service.addAnnotation({ ...addPayload, pageId: 'missing' }), (error: unknown) => expectBrowserError(error, 'browser_page_not_found').code === 'browser_page_not_found')

  const updated = service.updateAnnotation({ id: created.id, note: 'use 4px spacing', state: 'live' })
  assert.equal(updated.note, 'use 4px spacing')

  // Agent reads unsent annotations with untrusted-data labeling; delivered ones disappear.
  const ctx = toolContext(approvals, 'S-1', undefined, 'browser_read')
  const agentView = await service.read(ctx, { pageId: page.pageId, action: 'annotations' }) as { annotations: { id: string; notice: string; note: string }[] }
  assert.equal(agentView.annotations.length, 1)
  assert.equal(agentView.annotations[0]?.note, 'use 4px spacing')
  assert.match(agentView.annotations[0]?.notice ?? '', /untrusted/i)

  const delivered = await service.deliverAnnotations({ sessionId: 'S-1', ids: [created.id] }, new AbortController().signal)
  assert.equal(delivered.annotations.length, 1)
  assert.equal(delivered.annotations[0]?.deliveredAt, 1_000)
  assert.equal(deliveries.length, 1)
  const deliveredInput = deliveries[0] as { sessionId: string; annotations: { note: string }[] }
  assert.equal(deliveredInput.sessionId, 'S-1')
  assert.equal(deliveredInput.annotations[0]?.note, 'use 4px spacing')

  const afterDelivery = await service.read(ctx, { pageId: page.pageId, action: 'annotations' }) as { annotations: unknown[] }
  assert.deepEqual(afterDelivery.annotations, [])
  await assert.rejects(() => service.deliverAnnotations({ sessionId: 'S-2', ids: [created.id] }, new AbortController().signal), (error: unknown) => expectBrowserError(error, 'browser_invalid_request').code === 'browser_invalid_request')

  // Navigation marks the remaining live annotation stale (same Session).
  const second = await service.addAnnotation({ ...addPayload, note: 'second note' })
  await service.setGrant({ sessionId: 'S-1', pageId: page.pageId, level: 'interact' })
  const navCtx = toolContext(approvals, 'S-1', undefined, 'browser_navigate')
  await service.navigate(navCtx, { action: 'goto', pageId: page.pageId, url: 'https://example.test/page2' })
  assert.equal(store.getAnnotation(second.id)?.state, 'stale')
})

test('annotation delivery fails closed without an Agent API and leaves notes undelivered', async () => {
  const host = new FakeDesktopBrowserHost()
  const { service } = testService({
    host,
    deliverAnnotations: async () => { throw new BrowserError('browser_capability_unavailable', 'No agent for this session.') },
  })
  const page = await host.createPage({ scope: 'session:S-1', profileId: 'default', url: 'https://example.test/page', ownerSessionId: null, agentOwned: false })
  const annotation = await service.addAnnotation({ sessionId: 'S-1', pageId: page.pageId, pageUrl: page.url, note: 'note' })
  await assert.rejects(() => service.deliverAnnotations({ sessionId: 'S-1', ids: [annotation.id] }, new AbortController().signal), (error: unknown) => expectBrowserError(error, 'browser_capability_unavailable').code === 'browser_capability_unavailable')
  assert.equal(service.listAnnotations({ sessionId: 'S-1' }).annotations[0]?.deliveredAt, null)

  const noDelivery = testService({ host, deliverAnnotations: null })
  const note = await noDelivery.service.addAnnotation({ sessionId: 'S-1', pageId: page.pageId, pageUrl: page.url, note: 'another' })
  await assert.rejects(() => noDelivery.service.deliverAnnotations({ sessionId: 'S-1', ids: [note.id] }, new AbortController().signal), (error: unknown) => expectBrowserError(error, 'browser_capability_unavailable').code === 'browser_capability_unavailable')
})

test('annotation remove and update reject unknown ids', () => {
  const { service } = testService({ host: null })
  assert.throws(() => service.updateAnnotation({ id: 'missing', note: 'x' }), (error: unknown) => expectBrowserError(error, 'browser_invalid_request').code === 'browser_invalid_request')
  assert.throws(() => service.removeAnnotation({ id: 'missing' }), (error: unknown) => expectBrowserError(error, 'browser_invalid_request').code === 'browser_invalid_request')
})
