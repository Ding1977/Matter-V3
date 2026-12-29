import test from 'node:test'
import assert from 'node:assert/strict'
import { annotationForModel, markAnnotationsStale, normalizeAnnotationAnchor, validateAnnotationInput, type BrowserAnnotation } from '../src/shared/annotations.ts'
import { BrowserError } from '../src/shared/errors.ts'

const base = {
  sessionId: 'S-1',
  pageId: 'P-1',
  pageUrl: 'https://example.test/page',
  pageTitle: 'Example',
  note: 'Please fix the button alignment',
  anchor: { role: 'button', name: 'Save', text: 'Save', selector: '#save', rect: { x: 10, y: 20, width: 80, height: 30 }, frameId: 'main' },
} as const

test('validateAnnotationInput normalizes fields and rejects empty or oversized notes', () => {
  const input = validateAnnotationInput(base)
  assert.equal(input.note, 'Please fix the button alignment')
  assert.equal(input.anchor?.role, 'button')
  assert.equal(input.screenshotPath, null)
  assert.equal(input.styleEvidence, null)
  try {
    validateAnnotationInput({ ...base, note: '   ' })
    assert.fail('expected invalid note')
  } catch (error) {
    assert.ok(error instanceof BrowserError)
    assert.equal(error.code, 'browser_invalid_request')
  }
  try {
    validateAnnotationInput({ ...base, note: 'x'.repeat(4_001) })
    assert.fail('expected oversized note')
  } catch (error) {
    assert.ok(error instanceof BrowserError)
    assert.equal(error.code, 'browser_invalid_request')
  }
})

test('normalizeAnnotationAnchor clamps malformed geometry instead of throwing', () => {
  assert.equal(normalizeAnnotationAnchor(null), null)
  const anchor = normalizeAnnotationAnchor({ role: 5, name: 'x'.repeat(1_000), rect: { x: 'bad', width: -4 } })
  assert.equal(anchor?.role, '')
  assert.equal(anchor?.name.length, 512)
  assert.deepEqual(anchor?.rect, { x: 0, y: 0, width: 0, height: 0 })
})

test('markAnnotationsStale only touches live annotations on the same page and origin changes', () => {
  const make = (id: string, state: BrowserAnnotation['state'], pageId = 'P-1', pageUrl = 'https://example.test/page'): BrowserAnnotation => ({
    id, sessionId: 'S-1', pageId, createdAt: 1, updatedAt: 1, pageUrl, pageTitle: 'Example', note: 'n', anchor: null, screenshotPath: null, styleEvidence: null, state, deliveredAt: null,
  })
  const list = [make('a', 'live'), make('b', 'stale'), make('c', 'live', 'P-2'), make('d', 'live', 'P-1', 'https://other.test/x')]
  const next = markAnnotationsStale(list, 'P-1', 'https://example.test/page?paged=2')
  assert.deepEqual(next.map(a => a.state), ['stale', 'stale', 'live', 'stale'])
  const crossOrigin = markAnnotationsStale(list, 'P-1', 'https://different.test/page')
  assert.deepEqual(crossOrigin.map(a => a.state), ['stale', 'stale', 'live', 'stale'])
})

test('annotationForModel separates the user task from untrusted page evidence', () => {
  const record: BrowserAnnotation = { id: 'ann-1', sessionId: 'S-1', pageId: 'P-1', createdAt: 1, updatedAt: 2, pageUrl: base.pageUrl, pageTitle: 'Example', note: base.note, anchor: base.anchor, screenshotPath: '.dsh-browser/shot.png', styleEvidence: { color: 'red' }, state: 'live', deliveredAt: null }
  const view = annotationForModel(record)
  assert.equal(view.note, base.note)
  assert.match(String(view.delivery), /user note/i)
  assert.match(String(view.notice), /untrusted/i)
  assert.equal((view.anchor as { role: string }).role, 'button')
})
