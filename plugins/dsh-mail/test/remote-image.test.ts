import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import http from 'node:http'
import { MailError } from '../src/domain/errors.ts'
import { blockedImageSources, isPublicAddress, remoteImageProxyUrl, remoteImageUsesProxy, secureFetchRemoteImage, validateRemoteImageUrl } from '../src/protocol/remote-image.ts'

test('remote image URL and address guards reject private, credential and unusual targets', () => {
  for (const address of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '::1', '::127.0.0.1', '64:ff9b::7f00:1', '2002:7f00:1::', 'fc00::1', 'fe80::1', '::ffff:127.0.0.1']) {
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

test('remote image proxy URL parser rejects unsupported schemes and applies NO_PROXY ports', () => {
  const url = new URL('https://images.example.com/a.png')
  assert.equal(remoteImageProxyUrl(url, { HTTPS_PROXY: 'socks5://127.0.0.1:1080' }), undefined)
  assert.equal(remoteImageProxyUrl(url, { HTTPS_PROXY: 'not a url' }), undefined)
  assert.equal(remoteImageProxyUrl(url, { HTTPS_PROXY: 'http://127.0.0.1:7890', NO_PROXY: '*.example.com' })?.href, 'http://127.0.0.1:7890/')
})

test('remote image transport pins public HTTP targets through a proxy and preserves Host', async t => {
  const seen: Array<{ url?: string; host?: string }> = []
  const proxy = http.createServer((request, response) => {
    seen.push({ ...(request.url === undefined ? {} : { url: request.url }), ...(request.headers.host === undefined ? {} : { host: request.headers.host }) })
    response.writeHead(200, { 'content-type': 'image/png', 'content-length': '4' })
    response.end(Buffer.from([1, 2, 3, 4]))
  })
  proxy.listen(0, '127.0.0.1')
  t.after(() => new Promise<void>(resolve => proxy.close(() => resolve())))
  await once(proxy, 'listening')
  const address = proxy.address()
  assert.ok(address && typeof address !== 'string')
  const keys = ['HTTP_PROXY', 'http_proxy', 'HTTPS_PROXY', 'https_proxy', 'NO_PROXY', 'no_proxy'] as const
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]))
  t.after(() => {
    for (const key of keys) {
      if (previous[key] === undefined) delete process.env[key]
      else process.env[key] = previous[key]
    }
  })
  process.env.HTTP_PROXY = `http://127.0.0.1:${address.port}`
  delete process.env.http_proxy
  process.env.NO_PROXY = ''
  process.env.no_proxy = ''
  const image = await secureFetchRemoteImage('http://93.184.216.34/logo.png?x=1')
  assert.equal(image.contentType, 'image/png')
  assert.deepEqual(image.bytes, Buffer.from([1, 2, 3, 4]))
  assert.deepEqual(seen.at(-1), { url: 'http://93.184.216.34/logo.png?x=1', host: '93.184.216.34' })
})
