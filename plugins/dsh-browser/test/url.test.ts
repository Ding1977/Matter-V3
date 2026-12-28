import test from 'node:test'
import assert from 'node:assert/strict'
import { BrowserError } from '../src/shared/errors.ts'
import { normalizeBrowserUrl, originOf, parseBrowserAddress, sameExpectedUrl } from '../src/shared/url.ts'

function rejected(fn: () => unknown): BrowserError {
  try {
    fn()
  } catch (error) {
    assert.ok(error instanceof BrowserError)
    return error
  }
  assert.fail('expected a BrowserError')
}

test('normalizeBrowserUrl accepts HTTP(S), loopback and scheme-less hosts as HTTPS', () => {
  assert.equal(normalizeBrowserUrl('http://127.0.0.1:3211/path?x=1#frag'), 'http://127.0.0.1:3211/path?x=1#frag')
  assert.equal(normalizeBrowserUrl('example.com/a'), 'https://example.com/a')
  assert.equal(normalizeBrowserUrl('https://Example.COM:443'), 'https://example.com/')
  assert.equal(normalizeBrowserUrl('localhost:8080'), 'https://localhost:8080/')
})

test('normalizeBrowserUrl rejects local files, non-HTTP schemes, embedded credentials and the DSH origin', () => {
  assert.equal(rejected(() => normalizeBrowserUrl('file:///etc/passwd')).code, 'browser_url_rejected')
  assert.equal(rejected(() => normalizeBrowserUrl('javascript:alert(1)')).code, 'browser_url_rejected')
  assert.equal(rejected(() => normalizeBrowserUrl('data:text/html,hi')).code, 'browser_url_rejected')
  assert.equal(rejected(() => normalizeBrowserUrl('blob:https://example.com/x')).code, 'browser_url_rejected')
  assert.equal(rejected(() => normalizeBrowserUrl('https://user:pass@example.com/')).code, 'browser_url_rejected')
  assert.equal(rejected(() => normalizeBrowserUrl('chrome://settings')).code, 'browser_url_rejected')
  assert.equal(rejected(() => normalizeBrowserUrl('https://app.example.test/x', { applicationOrigin: 'https://app.example.test' })).code, 'browser_url_rejected')
  assert.equal(rejected(() => normalizeBrowserUrl('ftp://example.com/')).code, 'browser_url_rejected')
})

test('parseBrowserAddress searches non-URL text with the configured engine and rejects invalid schemes', () => {
  assert.deepEqual(parseBrowserAddress('hello world', { searchEngine: 'duckduckgo' }), { kind: 'search', url: 'https://duckduckgo.com/?q=hello%20world', normalizedOrigin: false })
  assert.equal(parseBrowserAddress('example.com').kind, 'url')
  assert.equal(parseBrowserAddress('example.com').normalizedOrigin, true)
  assert.equal(parseBrowserAddress('https://example.com').normalizedOrigin, false)
  assert.equal(rejected(() => parseBrowserAddress('file:///tmp/a.html')).code, 'browser_url_rejected')
  assert.equal(rejected(() => parseBrowserAddress('a')).code, 'browser_url_rejected')
  assert.equal(rejected(() => parseBrowserAddress('')).code, 'browser_url_rejected')
})

test('originOf and sameExpectedUrl implement exact path/query/fragment matching', () => {
  assert.equal(originOf('https://example.com:8443/a?b=1#c'), 'https://example.com:8443')
  assert.equal(sameExpectedUrl('https://example.com/a?b=1#c', 'https://example.com/a?b=1#c'), true)
  assert.equal(sameExpectedUrl('https://example.com/a?b=1#c', 'https://example.com/a?b=2#c'), false)
  assert.equal(sameExpectedUrl('https://example.com/a', 'https://example.com/a#x'), false)
  assert.equal(sameExpectedUrl('https://example.com/a', 'https://example.org/a'), false)
  assert.equal(sameExpectedUrl('not-a-url', 'https://example.com'), false)
})
