import test from 'node:test'
import assert from 'node:assert/strict'
import { MailError } from '../src/domain/errors.ts'
import { blockedImageSources, isPublicAddress, remoteImageUsesProxy, validateRemoteImageUrl } from '../src/protocol/remote-image.ts'

test('remote image URL and address guards reject private, credential and unusual targets', () => {
  for (const address of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '::1', 'fc00::1', 'fe80::1', '::ffff:127.0.0.1']) {
    assert.equal(isPublicAddress(address), false, `${address} must be rejected`)
  }
  for (const address of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111']) {
    assert.equal(isPublicAddress(address), true, `${address} must be public`)
  }
  const valid = validateRemoteImageUrl('https://images.example.com/a.png?x=1')
  assert.equal(valid.hostname, 'images.example.com')
  for (const bad of [
    'ftp://images.example.com/a.png', 'file:///etc/passwd', 'https://user:pass@images.example.com/a.png',
    'http://localhost/a.png', 'http://127.0.0.1/a.png', 'http://[::1]/a.png', 'https://images.example.com:8080/a.png',
    'http://169.254.169.254/latest/meta-data', 'http://service.local/a.png',
  ]) {
    assert.throws(() => validateRemoteImageUrl(bad), (e: unknown) => e instanceof MailError && e.code === 'invalid_request', bad)
  }
})

test('blocked image sources are decoded but only http(s) URLs are exposed', () => {
  const html = '<img data-blocked-src="https://img.example/a.png?x=1&amp;y=2" data-dsh-mail-blocked="image"><img data-blocked-src="cid:logo@x" data-dsh-mail-blocked="image"><img data-blocked-src="https://img.example/a.png?x=1&amp;y=2" data-dsh-mail-blocked="image">'
  assert.deepEqual(blockedImageSources(html), ['https://img.example/a.png?x=1&y=2'])
})

test('remote image transport uses the configured scheme proxy and respects NO_PROXY', () => {
  const httpsUrl = new URL('https://images.example.com/a.png')
  assert.equal(remoteImageUsesProxy(httpsUrl, {}), false)
  const env = { HTTPS_PROXY: 'http://127.0.0.1:7890', HTTP_PROXY: 'http://127.0.0.1:7890', NO_PROXY: 'localhost,127.0.0.1,::1,.internal.example' } as NodeJS.ProcessEnv
  assert.equal(remoteImageUsesProxy(httpsUrl, env), true)
  assert.equal(remoteImageUsesProxy(new URL('http://images.example.com/a.png'), env), true)
  assert.equal(remoteImageUsesProxy(new URL('https://img.internal.example/a.png'), env), false)
  assert.equal(remoteImageUsesProxy(httpsUrl, { HTTPS_PROXY: 'http://proxy.example:8080', NO_PROXY: 'images.example.com:8080' }), true)
  assert.equal(remoteImageUsesProxy(httpsUrl, { HTTPS_PROXY: 'http://proxy.example:8080', NO_PROXY: 'images.example.com:443' }), false)
  assert.equal(remoteImageUsesProxy(httpsUrl, { https_proxy: 'http://proxy.example:8080' }), true)
})
