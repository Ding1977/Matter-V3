import test from 'node:test'
import assert from 'node:assert/strict'
import { FakeDesktopBrowserHost } from './helpers/fake-host.ts'
import { testService, toolContext } from './helpers/services.ts'
import { BrowserError } from '../src/shared/errors.ts'
import { BROWSER_HOST_PROTOCOL } from '../src/shared/contracts.ts'

function expectBrowserError(error: unknown, code: string): BrowserError {
  assert.ok(error instanceof BrowserError, `expected BrowserError, got ${String(error)}`)
  assert.equal(error.code, code)
  return error
}

test('status reports ready with capabilities, or unavailable for missing/bad bridges', async () => {
  const missing = testService({ host: null })
  const unavailable = await missing.service.status()
  assert.equal(unavailable.state, 'unavailable')
  assert.equal(unavailable.reason, 'desktop_browser_host_unavailable')
  assert.deepEqual(unavailable.capabilities, [])
  await assert.rejects(() => missing.service.tabs(toolContext(missing.approvals, 'S-1'), { action: 'list' }), (error: unknown) => expectBrowserError(error, 'browser_unavailable').code === 'browser_unavailable')

  const badProtocol = testService({ host: new FakeDesktopBrowserHost({ protocolVersion: 2 }) })
  const protocolStatus = await badProtocol.service.status()
  assert.equal(protocolStatus.state, 'unavailable')
  assert.equal(protocolStatus.reason, 'protocol_unsupported')
  assert.equal(protocolStatus.protocolVersion, 2)
  await assert.rejects(() => badProtocol.service.tabs(toolContext(badProtocol.approvals, 'S-1'), { action: 'list' }), (error: unknown) => expectBrowserError(error, 'browser_protocol_unsupported').code === 'browser_protocol_unsupported')

  const host = new FakeDesktopBrowserHost()
  const ready = testService({ host })
  const status = await ready.service.status()
  assert.equal(status.state, 'ready')
  assert.equal(status.protocolVersion, BROWSER_HOST_PROTOCOL)
  assert.ok(status.capabilities.includes('browser.cdp-proxy.v1'))
  assert.equal(status.config.agentTools, false)
  assert.equal(status.config.requireConsent, true)
  assert.equal(status.profiles.length, 1)
})

test('agent page open asks once per Session, creates an owned interact-granted page and lists it', async () => {
  const host = new FakeDesktopBrowserHost()
  const { service, store, approvals } = testService({ host })
  const ctx = toolContext(approvals, 'S-1')
  const opened = await service.tabs(ctx, { action: 'open', url: 'example.test/path' }) as { page: { pageId: string; url: string; grantLevel: string } }
  assert.equal(approvals.requests.length, 1)
  assert.match(approvals.requests[0]?.reason ?? '', /open browser pages/i)
  assert.equal(opened.page.url, 'https://example.test/path')
  assert.equal(opened.page.grantLevel, 'interact')
  const pageId = opened.page.pageId
  assert.equal(host.pages.get(pageId)?.agentOwned, true)
  assert.equal(host.pages.get(pageId)?.scope, 'session:S-1')
  assert.equal(service.grants.list('S-1').length, 1)

  const openedAgain = await service.tabs(ctx, { action: 'open', url: 'https://example.test/other' }) as { page: { pageId: string } }
  assert.equal(approvals.requests.length, 1, 'session open consent is cached in-process')
  assert.notEqual(openedAgain.page.pageId, pageId)

  const listed = await service.tabs(ctx, { action: 'list' }) as { pages: { pageId: string }[] }
  assert.deepEqual(listed.pages.map(p => p.pageId).sort(), [pageId, openedAgain.page.pageId].sort())

  const otherSession = await service.tabs(toolContext(approvals, 'S-2'), { action: 'list' }) as { pages: unknown[] }
  assert.deepEqual(otherSession.pages, [])

  // closing another Session's page is refused and cannot be bypassed by knowing its id
  await assert.rejects(() => service.tabs(toolContext(approvals, 'S-2'), { action: 'close', pageId }), (error: unknown) => expectBrowserError(error, 'browser_page_not_found').code === 'browser_page_not_found')
  const current = await service.tabs(ctx, { action: 'current' }) as { page: { pageId: string } }
  assert.ok(current.page.pageId === pageId || current.page.pageId === openedAgain.page.pageId)
  const closed = await service.tabs(ctx, { action: 'close', pageId }) as { closed: boolean }
  assert.equal(closed.closed, true)
  assert.equal(host.pages.has(pageId), false)
  assert.equal(store.listAnnotations('S-1').length, 0)
})

test('denied open consent fails closed and requireConsent:false opens without asking', async () => {
  const host = new FakeDesktopBrowserHost()
  const denied = testService({ host })
  denied.approvals.outcomes = ['rejected', 'unavailable', 'cancelled']
  for (let i = 0; i < 3; i += 1) {
    await assert.rejects(() => denied.service.tabs(toolContext(denied.approvals, `S-deny-${i}`), { action: 'open', url: 'https://example.test/' }), (error: unknown) => expectBrowserError(error, 'browser_consent_required').code === 'browser_consent_required')
  }
  assert.equal(host.pages.size, 0)

  const automatic = testService({ host, config: { requireConsent: false } })
  const opened = await automatic.service.tabs(toolContext(automatic.approvals, 'S-auto'), { action: 'open', url: 'https://example.test/auto' }) as { page: { pageId: string } }
  assert.equal(automatic.approvals.requests.length, 0)
  assert.equal(host.pages.get(opened.page.pageId)?.agentOwned, true)
})

test('owner grants are validated against page scope and page close events clean grants', async () => {
  const host = new FakeDesktopBrowserHost()
  const { service, approvals } = testService({ host })
  const page = await host.createPage({ scope: 'session:S-1', profileId: 'default', url: 'https://example.test/page', ownerSessionId: null, agentOwned: false })
  await assert.rejects(() => service.setGrant({ sessionId: 'S-1', pageId: 'missing', level: 'observe' }), (error: unknown) => expectBrowserError(error, 'browser_page_not_found').code === 'browser_page_not_found')
  await assert.rejects(() => service.setGrant({ sessionId: 'S-2', pageId: page.pageId, level: 'observe' }), (error: unknown) => expectBrowserError(error, 'browser_page_not_found').code === 'browser_page_not_found')
  const grant = await service.setGrant({ sessionId: 'S-1', pageId: page.pageId, level: 'observe' })
  assert.equal(grant.origin, 'https://example.test')
  assert.equal(service.listGrants({ sessionId: 'S-1' }).grants.length, 1)
  host.emit({ type: 'page-closed', pageId: page.pageId })
  assert.equal(service.grants.list('S-1').length, 0)
  assert.equal(service.revokeGrant({ sessionId: 'S-1', pageId: page.pageId }).revoked, false)
  void approvals
})

test('read requires an observe grant, truncates snapshots, and labels results untrusted', async () => {
  const longSnapshot = 'x'.repeat(30_000)
  const host = new FakeDesktopBrowserHost({ snapshotText: longSnapshot })
  const { service, approvals } = testService({ host })
  const page = await host.createPage({ scope: 'session:S-1', profileId: 'default', url: 'https://example.test/page', ownerSessionId: null, agentOwned: false })
  const ctx = toolContext(approvals, 'S-1', undefined, 'browser_read')
  await assert.rejects(() => service.read(ctx, { action: 'snapshot', pageId: page.pageId }), (error: unknown) => expectBrowserError(error, 'browser_page_not_granted').code === 'browser_page_not_granted')
  await service.setGrant({ sessionId: 'S-1', pageId: page.pageId, level: 'observe' })
  const snapshot = await service.read(ctx, { action: 'snapshot', pageId: page.pageId, interactive: true, selector: 'main', depth: 4 }) as Record<string, unknown>
  assert.equal(snapshot.pageId, page.pageId)
  assert.equal(snapshot.revision, 1)
  assert.equal(snapshot.truncated, true)
  assert.equal(typeof snapshot.snapshot, 'string')
  assert.ok((snapshot.snapshot as string).length <= 24_000)
  assert.match(String(snapshot.notice), /untrusted data/i)

  for (const action of ['find', 'get', 'is', 'console', 'network', 'screenshot', 'fullScreenshot', 'pdf'] as const) {
    const args: Record<string, unknown> = { action, pageId: page.pageId }
    if (action === 'find') Object.assign(args, { locator: 'text', value: 'Save' })
    if (action === 'get') Object.assign(args, { what: 'text', element: '@e1' })
    if (action === 'is') Object.assign(args, { what: 'visible', selector: '#save' })
    if (action === 'console' || action === 'network') Object.assign(args, { limit: 10 })
    if (action === 'screenshot') Object.assign(args, { format: 'png' })
    if (action === 'pdf') Object.assign(args, { path: '.dsh-browser/page.pdf' })
    const result = await service.read(ctx, args) as Record<string, unknown>
    assert.ok('result' in result)
    assert.match(String(result.notice), /untrusted data/i)
  }
  await assert.rejects(() => service.read(ctx, { action: 'snapshot', pageId: page.pageId, depth: 100 }), (error: unknown) => expectBrowserError(error, 'browser_invalid_request').code === 'browser_invalid_request')
  await assert.rejects(() => service.read(ctx, { action: 'snapshot', pageId: 'missing' }), (error: unknown) => expectBrowserError(error, 'browser_page_not_found').code === 'browser_page_not_found')
})

test('interaction asks once per page, re-asks after cross-origin navigation, and enforces expectUrl', async () => {
  const host = new FakeDesktopBrowserHost()
  const { service, approvals } = testService({ host })
  const page = await host.createPage({ scope: 'session:S-1', profileId: 'default', url: 'https://example.test/start', ownerSessionId: null, agentOwned: false })
  await service.setGrant({ sessionId: 'S-1', pageId: page.pageId, level: 'observe' })
  const ctx = toolContext(approvals, 'S-1', undefined, 'browser_act')
  const acted = await service.act(ctx, { action: 'click', pageId: page.pageId, element: '@e1' }) as Record<string, unknown>
  assert.equal(approvals.requests.length, 1)
  assert.match(String(acted.notice), /untrusted data/i)
  assert.equal(service.grants.get('S-1', page.pageId)?.level, 'interact')
  await service.act(ctx, { action: 'click', pageId: page.pageId, selector: '#save' })
  assert.equal(approvals.requests.length, 1)

  // expectUrl refuses before touching the host
  const callsBefore = host.calls.length
  await assert.rejects(() => service.navigate(ctx, { action: 'goto', pageId: page.pageId, url: 'https://example.test/next', expectUrl: 'https://example.test/other' }), (error: unknown) => {
    const checked = expectBrowserError(error, 'browser_expected_url_mismatch')
    assert.equal(checked.details.expectedUrl, 'https://example.test/other')
    return true
  })
  assert.equal(host.calls.length, callsBefore)

  // same-origin navigation keeps the interact grant
  await service.navigate(ctx, { action: 'goto', pageId: page.pageId, url: 'https://example.test/next', expectUrl: 'https://example.test/start' })
  assert.equal(service.grants.get('S-1', page.pageId)?.level, 'interact')
  assert.equal(approvals.requests.length, 1)

  // cross-origin navigation downgrades to observe; the next interaction asks again
  await service.navigate(ctx, { action: 'goto', pageId: page.pageId, url: 'https://other.test/path' })
  assert.equal(service.grants.get('S-1', page.pageId)?.level, 'observe')
  assert.equal(service.grants.get('S-1', page.pageId)?.origin, 'https://other.test')
  await service.act(ctx, { action: 'click', pageId: page.pageId, selector: '#go' })
  assert.equal(approvals.requests.length, 2)
  assert.equal(service.grants.get('S-1', page.pageId)?.level, 'interact')

  // invalid navigation URLs are rejected before approval/host work
  await assert.rejects(() => service.navigate(ctx, { action: 'goto', pageId: page.pageId, url: 'file:///etc/passwd' }), (error: unknown) => expectBrowserError(error, 'browser_url_rejected').code === 'browser_url_rejected')
  await assert.rejects(() => service.act(ctx, { action: 'click', pageId: page.pageId }), (error: unknown) => expectBrowserError(error, 'browser_invalid_request').code === 'browser_invalid_request')
  await assert.rejects(() => service.navigate(ctx, { action: 'goto', pageId: page.pageId }), (error: unknown) => expectBrowserError(error, 'browser_invalid_request').code === 'browser_invalid_request')
})

test('wait, dialog and env require interaction and map arguments to the host contract', async () => {
  const host = new FakeDesktopBrowserHost()
  const { service, approvals } = testService({ host })
  const page = await host.createPage({ scope: 'session:S-1', profileId: 'default', url: 'https://example.test/', ownerSessionId: null, agentOwned: false })
  await service.setGrant({ sessionId: 'S-1', pageId: page.pageId, level: 'interact' })
  const ctx = toolContext(approvals, 'S-1')
  const waited = await service.wait(ctx, { pageId: page.pageId, text: 'Ready', timeoutMs: 1_000 }) as { met: boolean }
  assert.equal(waited.met, true)
  await assert.rejects(() => service.wait(ctx, { pageId: page.pageId, text: 'x', url: 'y' }), (error: unknown) => expectBrowserError(error, 'browser_invalid_request').code === 'browser_invalid_request')
  await assert.rejects(() => service.wait(ctx, { pageId: page.pageId }), (error: unknown) => expectBrowserError(error, 'browser_invalid_request').code === 'browser_invalid_request')
  await assert.rejects(() => service.wait(ctx, { pageId: page.pageId, text: 'x', timeoutMs: 60_000 }), (error: unknown) => expectBrowserError(error, 'browser_invalid_request').code === 'browser_invalid_request')
  const accepted = await service.dialog(ctx, { pageId: page.pageId, action: 'accept', text: 'yes' }) as { result: { answered: string } }
  assert.equal(accepted.result.answered, 'yes')
  const envResult = await service.env(ctx, { pageId: page.pageId, action: 'setViewport', width: 390, height: 844, scale: 2, mobile: true }) as Record<string, unknown>
  assert.ok(envResult.result)
  await service.env(ctx, { pageId: page.pageId, action: 'setOffline', state: 'on' })
  assert.equal(approvals.requests.length, 0, 'existing interact grant avoids approval for wait/dialog/env')
})

test('privileged actions always ask approval per call and validate uploads/paths/limits', async () => {
  const host = new FakeDesktopBrowserHost()
  const { service, approvals } = testService({ host })
  const page = await host.createPage({ scope: 'session:S-1', profileId: 'default', url: 'https://example.test/', ownerSessionId: null, agentOwned: false })
  await service.setGrant({ sessionId: 'S-1', pageId: page.pageId, level: 'interact' })
  const ctx = toolContext(approvals, 'S-1', undefined, 'browser_privileged')

  const evaluated = await service.privileged(ctx, { pageId: page.pageId, action: 'evaluate', expression: '1+1' }) as { result: { value: number } }
  assert.equal(evaluated.result.value, 42)
  assert.equal(approvals.requests.length, 1)
  const huge = await service.privileged(ctx, { pageId: page.pageId, action: 'evaluate', expression: 'huge' }) as { truncated: boolean; result: string }
  assert.equal(huge.truncated, true)
  assert.ok(huge.result.length <= 8_000 + 20_000)

  approvals.outcomes = ['rejected']
  await assert.rejects(() => service.privileged(ctx, { pageId: page.pageId, action: 'evaluate', expression: '2+2' }), (error: unknown) => expectBrowserError(error, 'browser_privileged_denied').code === 'browser_privileged_denied')
  approvals.outcomes = ['unavailable']
  await assert.rejects(() => service.privileged(ctx, { pageId: page.pageId, action: 'cookieGet' }), (error: unknown) => expectBrowserError(error, 'browser_privileged_denied').code === 'browser_privileged_denied')
  assert.equal(approvals.requests.length, 4, 'every privileged call asks, never reusing the grant')

  // invalid upload paths fail before asking the user
  const before = approvals.requests.length
  for (const files of [['/etc/passwd'], ['../secret'], ['a/../b']]) {
    await assert.rejects(() => service.privileged(ctx, { pageId: page.pageId, action: 'upload', files, element: '@e1' }), (error: unknown) => expectBrowserError(error, 'browser_upload_denied').code === 'browser_upload_denied')
  }
  await assert.rejects(() => service.privileged(ctx, { pageId: page.pageId, action: 'upload', files: [''], element: '@e1' }), (error: unknown) => expectBrowserError(error, 'browser_invalid_request').code === 'browser_invalid_request')
  assert.equal(approvals.requests.length, before)
  await service.privileged(ctx, { pageId: page.pageId, action: 'upload', files: ['docs/report.pdf'], element: '@e1' })
  assert.equal(approvals.requests.length, before + 1)
  await assert.rejects(() => service.privileged(ctx, { pageId: page.pageId, action: 'evaluate', expression: 'x'.repeat(20_001) }), (error: unknown) => expectBrowserError(error, 'browser_invalid_request').code === 'browser_invalid_request')
})
