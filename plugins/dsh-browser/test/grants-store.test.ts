import test from 'node:test'
import assert from 'node:assert/strict'
import { GrantStore } from '../src/host/grants.ts'
import { BrowserStore } from '../src/host/store.ts'
import { BrowserError } from '../src/shared/errors.ts'

test('GrantStore keeps session/page grants in memory and revokes across close/session/reset', () => {
  let time = 10
  const grants = new GrantStore(() => time)
  const grant = grants.set('S-1', 'P-1', 'observe', 'https://a.test')
  assert.deepEqual(grant, { sessionId: 'S-1', pageId: 'P-1', level: 'observe', origin: 'https://a.test', createdAt: 10 })
  time = 20
  const updated = grants.set('S-1', 'P-1', 'interact', 'https://a.test')
  assert.equal(updated.level, 'interact')
  assert.equal(updated.createdAt, 10)
  grants.set('S-1', 'P-2', 'observe', 'https://b.test')
  grants.set('S-2', 'P-1', 'interact', 'https://a.test')
  assert.equal(grants.list('S-1').length, 2)
  assert.equal(grants.revokePage('P-1'), 2)
  assert.equal(grants.list('S-2').length, 0)
  assert.equal(grants.list('S-1').length, 1)
  assert.equal(grants.revokeSession('S-1'), 1)
  assert.equal(grants.list('S-1').length, 0)
  grants.allowOpen('S-1')
  assert.equal(grants.isOpenAllowed('S-1'), true)
  grants.clear()
  assert.equal(grants.isOpenAllowed('S-1'), false)
  assert.throws(() => grants.assertKnownLevel('privileged'), (error: unknown) => error instanceof BrowserError && error.code === 'browser_invalid_request')
})

test('BrowserStore persists settings, annotations and bounded history in SQLite', () => {
  const store = new BrowserStore(':memory:')
  assert.deepEqual(store.readSettings(), {})
  store.writeSettings({ defaultSearchEngine: 'bing', defaultZoom: -1 })
  store.writeSettings({ memorySaverHours: 2 })
  assert.deepEqual(store.readSettings(), { defaultSearchEngine: 'bing', defaultZoom: -1, memorySaverHours: 2 })
  // invalid stored values are dropped when re-read
  store.writeSettings({ browserIdentity: 'clean' })
  assert.equal(store.readSettings().browserIdentity, 'clean')

  const input = {
    sessionId: 'S-1', pageId: 'P-1', pageUrl: 'https://example.test', pageTitle: 'Example', note: 'fix it',
    anchor: null, screenshotPath: null, styleEvidence: null,
  }
  const created = store.addAnnotation(input, 'ann-1', 100)
  assert.equal(created.state, 'live')
  assert.equal(created.deliveredAt, null)
  assert.deepEqual(store.listAnnotations('S-1').map(a => a.id), ['ann-1'])
  const updated = store.updateAnnotation('ann-1', { note: 'updated', state: 'stale', updatedAt: 200 })
  assert.equal(updated?.note, 'updated')
  assert.equal(updated?.state, 'stale')
  const delivered = store.markAnnotationsDelivered(['ann-1'], 300)
  assert.equal(delivered[0]?.deliveredAt, 300)
  assert.equal(store.getAnnotation('ann-1')?.deliveredAt, 300)
  assert.equal(store.removeAnnotation('ann-1'), true)
  assert.equal(store.getAnnotation('ann-1'), null)

  for (let i = 0; i < 5; i += 1) store.addHistory({ profileId: 'default', scope: 'session:S-1', url: `https://example.test/${i}`, title: `p${i}`, visitedAt: 1 + i })
  const history = store.listHistory('default', undefined, 3)
  assert.deepEqual(history.map(h => h.url), ['https://example.test/4', 'https://example.test/3', 'https://example.test/2'])
  store.clearHistory('default')
  assert.deepEqual(store.listHistory('default'), [])
  store.close()
  assert.throws(() => store.listAnnotations('S-1'), (error: unknown) => error instanceof BrowserError && error.code === 'browser_unavailable')
})
