import test from 'node:test'
import assert from 'node:assert/strict'
import { assertRefCurrent, isElementRef, renderSnapshotForModel, staleRefError, truncateSnapshotText } from '../src/shared/refs.ts'
import { BrowserError } from '../src/shared/errors.ts'

test('truncateSnapshotText preserves short text and marks long text with explicit truncation', () => {
  assert.deepEqual(truncateSnapshotText('short', 100), { text: 'short', truncated: false })
  const long = 'a'.repeat(500)
  const cut = truncateSnapshotText(long, 100)
  assert.equal(cut.truncated, true)
  assert.ok(cut.text.length <= 100)
  assert.ok(cut.text.includes('snapshot truncated'))
  assert.ok(cut.text.startsWith('a'.repeat(20)))
})

test('truncateSnapshotText does not split a surrogate pair at the boundary', () => {
  const text = 'a'.repeat(49) + '😀' + 'b'.repeat(100)
  const cut = truncateSnapshotText(text, 80)
  assert.equal(cut.truncated, true)
  assert.equal(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(cut.text), false)
})

test('element refs are validated and stale revisions fail with a recoverable error', () => {
  assert.equal(isElementRef('@e12'), true)
  assert.equal(isElementRef('e12'), false)
  assert.equal(isElementRef('@e'), false)
  assert.doesNotThrow(() => assertRefCurrent('@e1', 3, 3))
  try {
    assertRefCurrent('@e1', 2, 3)
    assert.fail('expected stale ref')
  } catch (error) {
    assert.ok(error instanceof BrowserError)
    assert.equal(error.code, 'browser_stale_ref')
    assert.equal(error.details.expectedRevision, 2)
    assert.equal(error.details.actualRevision, 3)
  }
  assert.equal(staleRefError('@e1', 1, 2).code, 'browser_stale_ref')
  try {
    assertRefCurrent('e1', 1, 1)
    assert.fail('expected invalid ref')
  } catch (error) {
    assert.ok(error instanceof BrowserError)
    assert.equal(error.code, 'browser_element_not_interactable')
  }
})

test('renderSnapshotForModel labels page content as untrusted and keeps revision/url', () => {
  const text = renderSnapshotForModel({ pageId: 'p1', revision: 4, url: 'https://example.com', title: 'Example', snapshot: '- button "Save" [ref=e1]', truncated: false })
  const parsed = JSON.parse(text) as Record<string, unknown>
  assert.equal(parsed.pageId, 'p1')
  assert.equal(parsed.revision, 4)
  assert.equal(parsed.truncated, false)
  assert.match(String(parsed.notice), /untrusted data/i)
})
