import test from 'node:test'
import assert from 'node:assert/strict'
import { BROWSER_RPC_CHANNEL } from '../src/shared/contracts.ts'
import { createBrowserRpcHandler, registerBrowserRpc } from '../src/host/rpc.ts'
import { FakeDesktopBrowserHost } from './helpers/fake-host.ts'
import { testService } from './helpers/services.ts'

function expectError(result: { ok: boolean; error?: { code: string } }, code: string): void {
  assert.equal(result.ok, false)
  assert.equal(result.error?.code, code)
}

test('RPC handler requires an owner peer, observes aborts and never trusts payload identity', async () => {
  const host = new FakeDesktopBrowserHost()
  const { service } = testService({ host })
  const handler = createBrowserRpcHandler(service)
  const signal = new AbortController().signal
  const denied = await handler('status', {}, signal, { principal: { kind: 'member' } })
  expectError(denied as { ok: boolean; error?: { code: string } }, 'browser_privileged_denied')
  const missingPeer = await handler('status', {}, signal)
  expectError(missingPeer as { ok: boolean; error?: { code: string } }, 'browser_privileged_denied')
  const aborted = await handler('status', {}, AbortSignal.abort(), { principal: { kind: 'owner' } })
  expectError(aborted as { ok: boolean; error?: { code: string } }, 'browser_aborted')
  const ok = await handler('status', {}, signal, { principal: { kind: 'owner' } })
  assert.equal(ok.ok, true)
  if (ok.ok) assert.equal((ok.value as { state: string }).state, 'ready')
})

test('RPC dispatcher covers owner grants, settings, profiles, identity, P2 domains and errors', async () => {
  const host = new FakeDesktopBrowserHost()
  const { service } = testService({ host })
  const handler = createBrowserRpcHandler(service)
  const peer = { principal: { kind: 'owner' } }
  const call = async (endpoint: string, payload: unknown = {}) => handler(endpoint, payload, new AbortController().signal, peer)

  const page = await host.createPage({ scope: 'session:S-1', profileId: 'default', url: 'https://example.test/a', ownerSessionId: null, agentOwned: false })
  const set = await call('grants.set', { sessionId: 'S-1', pageId: page.pageId, level: 'interact' })
  assert.equal(set.ok, true)
  if (set.ok) assert.equal((set.value as { level: string }).level, 'interact')
  const listed = await call('grants.list', { sessionId: 'S-1' })
  assert.equal(listed.ok, true)
  if (listed.ok) assert.equal((listed.value as { grants: unknown[] }).grants.length, 1)
  const revoked = await call('grants.revoke', { sessionId: 'S-1', pageId: page.pageId })
  if (revoked.ok) assert.equal((revoked.value as { revoked: boolean }).revoked, true)
  expectError(await call('grants.set', { sessionId: 'S-1', pageId: page.pageId, level: 'privileged' }) as { ok: boolean; error?: { code: string } }, 'browser_invalid_request')

  const settings = await call('settings.get')
  if (settings.ok) assert.equal((settings.value as { defaultSearchEngine: string }).defaultSearchEngine, 'google')
  const updated = await call('settings.set', { patch: { defaultSearchEngine: 'duckduckgo', memorySaverHours: 2 } })
  if (updated.ok) assert.equal((updated.value as { defaultSearchEngine: string }).defaultSearchEngine, 'duckduckgo')
  expectError(await call('settings.set', { patch: { defaultSearchEngine: 'evil' } }) as { ok: boolean; error?: { code: string } }, 'browser_invalid_request')

  const profiles = await call('profiles', { action: 'create', label: 'Work', scope: 'isolated' })
  assert.equal(profiles.ok, true)
  if (profiles.ok) assert.equal((profiles.value as { profile: { label: string } }).profile.label, 'Work')
  const profileList = await call('profiles', { action: 'list' })
  if (profileList.ok) assert.equal((profileList.value as { profiles: unknown[] }).profiles.length, 2)
  const identityGet = await call('identity', { action: 'get' })
  if (identityGet.ok) assert.equal((identityGet.value as { mode: string }).mode, 'native')
  const identitySet = await call('identity', { action: 'set', mode: 'clean' })
  assert.equal(identitySet.ok, true)
  assert.equal(host.identityMode, 'clean')
  const viewport = await call('viewport', { pageId: page.pageId, preset: 'iphone 15' })
  assert.equal(viewport.ok, true)
  if (viewport.ok) assert.equal((viewport.value as { action: string }).action, 'setDevice')
  expectError(await call('viewport', { pageId: page.pageId, preset: 'unknown' }) as { ok: boolean; error?: { code: string } }, 'browser_invalid_request')

  const cookies = await call('cookies', { action: 'sources' })
  assert.equal(cookies.ok, true)
  const detect = await call('dataImport', { action: 'detect' })
  assert.equal(detect.ok, true)
  const dataImportRun = await call('dataImport', { action: 'run', payload: { dataTypes: ['history'] } })
  assert.equal(dataImportRun.ok, true)
  if (dataImportRun.ok) {
    const value = dataImportRun.value as { stored: { history: number }; entries?: unknown }
    assert.equal(value.stored.history, 1)
    assert.equal('entries' in value, false)
  }
  const importedHistory = await call('history.list', { profileId: 'default', scope: 'data-import' })
  assert.equal(importedHistory.ok, true)
  if (importedHistory.ok) {
    const entries = (importedHistory.value as { entries: Array<{ url: string }> }).entries
    assert.equal(entries.length, 1)
    assert.equal(entries[0]?.url, 'https://imported.test/')
  }
  const extensions = await call('extensions', { action: 'list' })
  assert.equal(extensions.ok, true)
  const extensionAdd = await call('extensions', { action: 'add', payload: { path: '/tmp/ext' } })
  assert.equal(extensionAdd.ok, true)
  if (extensionAdd.ok) assert.equal((extensionAdd.value as { added: string }).added, 'ext-2')
  expectError(await call('extensions', { action: 'add', payload: { path: '  ' } }) as { ok: boolean; error?: { code: string } }, 'browser_invalid_request')
  const extensionRemove = await call('extensions', { action: 'remove', payload: { id: 'ext-2' } })
  assert.equal(extensionRemove.ok, true)
  if (extensionRemove.ok) assert.equal((extensionRemove.value as { removed: string }).removed, 'ext-2')
  expectError(await call('extensions', { action: 'remove', payload: {} }) as { ok: boolean; error?: { code: string } }, 'browser_invalid_request')
  const passwords = await call('passwords', { action: 'status' })
  if (passwords.ok) assert.equal((passwords.value as { available: boolean }).available, true)
  const passwordImport = await call('passwords', { action: 'import', payload: { entries: [{ origin: 'https://example.test', username: 'alice', password: 'secret' }] } })
  assert.equal(passwordImport.ok, true)
  if (passwordImport.ok) {
    const value = passwordImport.value as { input: { entries: Array<{ origin: string }> } }
    assert.equal(value.input.entries[0]?.origin, 'https://example.test')
  }

  const annotationsAdd = await call('annotations.add', { sessionId: 'S-1', pageId: page.pageId, pageUrl: page.url, note: 'note' })
  assert.equal(annotationsAdd.ok, true)
  let annotationId = ''
  if (annotationsAdd.ok) annotationId = (annotationsAdd.value as { id: string }).id
  const annotationsList = await call('annotations.list', { sessionId: 'S-1', pageId: page.pageId })
  if (annotationsList.ok) assert.equal((annotationsList.value as { annotations: unknown[] }).annotations.length, 1)
  const annotationsRemove = await call('annotations.remove', { id: annotationId })
  if (annotationsRemove.ok) assert.equal((annotationsRemove.value as { removed: boolean }).removed, true)

  expectError(await call('unknown.endpoint', {}) as { ok: boolean; error?: { code: string } }, 'browser_invalid_request')
  expectError(await call('profiles', { action: 'delete' }) as { ok: boolean; error?: { code: string } }, 'browser_invalid_request')
})

test('RPC reports browser_capability_unavailable when the bridge lacks P2 domains', async () => {
  const host = new FakeDesktopBrowserHost({ withDomains: false })
  const { service } = testService({ host })
  const handler = createBrowserRpcHandler(service)
  const peer = { principal: { kind: 'owner' } }
  for (const [endpoint, payload] of [
    ['profiles', { action: 'list' }],
    ['identity', { action: 'set', mode: 'native' }],
    ['cookies', { action: 'sources' }],
    ['dataImport', { action: 'detect' }],
    ['extensions', { action: 'list' }],
    ['passwords', { action: 'status' }],
  ] as const) {
    const result = await handler(endpoint, payload, new AbortController().signal, peer)
    expectError(result as { ok: boolean; error?: { code: string } }, 'browser_capability_unavailable')
  }
})

test('registerBrowserRpc registers the /dsh-browser channel and returns its disposer', async () => {
  const host = new FakeDesktopBrowserHost()
  const { service } = testService({ host })
  let registeredChannel = ''
  let registeredHandler: unknown
  let disposed = false
  const ctx = {
    connection: {
      rpc: {
        handle(channel: string, handler: unknown) {
          registeredChannel = channel
          registeredHandler = handler
          return async () => { disposed = true }
        },
      },
    },
  }
  const dispose = registerBrowserRpc(ctx as never, service)
  assert.equal(registeredChannel, BROWSER_RPC_CHANNEL)
  assert.equal(typeof registeredHandler, 'function')
  const result = await (registeredHandler as (ep: string, p: unknown, s: AbortSignal, peer: { principal: { kind: string } }) => Promise<{ ok: boolean }>)('status', {}, new AbortController().signal, { principal: { kind: 'owner' } })
  assert.equal(result.ok, true)
  await dispose()
  assert.equal(disposed, true)
  // Unknown service-level errors map to browser_internal_error, never an invented success.
  const failing = createBrowserRpcHandler({ handleRpc: async () => { throw new Error('boom') } } as never)
  const failed = await failing('status', {}, new AbortController().signal, { principal: { kind: 'owner' } })
  expectError(failed as { ok: boolean; error?: { code: string } }, 'browser_internal_error')
})

test('extension add/remove fail closed when the bridge omits the methods', async () => {
  const host = new FakeDesktopBrowserHost()
  const original = (host as unknown as { domains: Map<string, unknown> }).domains.get('extensions') as Record<string, unknown>
  ;(host as unknown as { domains: Map<string, unknown> }).domains.set('extensions', { list: original.list, reload: original.reload, setEnabled: original.setEnabled })
  const { service } = testService({ host })
  const handler = createBrowserRpcHandler(service)
  const peer = { principal: { kind: 'owner' } }
  const call = async (endpoint: string, payload: unknown = {}) => handler(endpoint, payload, new AbortController().signal, peer)
  expectError(await call('extensions', { action: 'add', payload: { path: '/tmp/ext' } }) as { ok: boolean; error?: { code: string } }, 'browser_capability_unavailable')
  expectError(await call('extensions', { action: 'remove', payload: { id: 'ext-1' } }) as { ok: boolean; error?: { code: string } }, 'browser_capability_unavailable')
})

test('dataImport.run fails closed when the bridge exposes detect without run', async () => {
  const host = new FakeDesktopBrowserHost()
  const original = (host as unknown as { domains: Map<string, unknown> }).domains.get('dataImport') as Record<string, unknown>
  ;(host as unknown as { domains: Map<string, unknown> }).domains.set('dataImport', { detect: original.detect })
  const { service } = testService({ host })
  const handler = createBrowserRpcHandler(service)
  const peer = { principal: { kind: 'owner' } }
  const result = await handler('dataImport', { action: 'run', payload: { dataTypes: ['history'] } }, new AbortController().signal, peer)
  expectError(result as { ok: boolean; error?: { code: string } }, 'browser_capability_unavailable')
})
