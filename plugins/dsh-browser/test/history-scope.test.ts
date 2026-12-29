import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, mkdirSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveBrowserScope } from '../src/host/index.ts'
import { resolveBrowserWorkspaceKey, workspaceKeyForSession } from '../src/client/workspace.ts'
import { FakeDesktopBrowserHost } from './helpers/fake-host.ts'
import { testService, toolContext } from './helpers/services.ts'

test('history records navigations, lists through RPC and clears per profile', async () => {
  const host = new FakeDesktopBrowserHost()
  const { service, approvals } = testService({ host })
  const ctx = toolContext(approvals, 'S-1')
  const opened = await service.tabs(ctx, { action: 'open', url: 'https://example.test/one' }) as { page: { pageId: string } }
  assert.equal(service.listHistory({}).entries.length, 1)
  assert.equal(service.listHistory({}).entries[0]?.url, 'https://example.test/one')
  assert.equal(service.listHistory({ scope: 'session:S-1' }).entries.length, 1)
  assert.equal(service.listHistory({ scope: 'session:other' }).entries.length, 0)

  const navCtx = toolContext(approvals, 'S-1', undefined, 'browser_navigate')
  await service.navigate(navCtx, { action: 'goto', pageId: opened.page.pageId, url: 'https://example.test/two' })
  const entries = service.listHistory({ limit: 10 }).entries
  assert.equal(entries.length, 2)
  assert.equal(entries[0]?.url, 'https://example.test/two')
  assert.equal(entries[1]?.url, 'https://example.test/one')

  // stop/back/forward still record the resulting URL; invalid history args fail
  await service.navigate(navCtx, { action: 'stop', pageId: opened.page.pageId })
  assert.equal(service.listHistory({ limit: 10 }).entries.length, 2)
  assert.throws(() => service.listHistory({ limit: 0 }), (error: unknown) => error instanceof Error && /Invalid browser history/.test(error.message))
  assert.equal(service.clearHistory({}).cleared, true)
  assert.deepEqual(service.listHistory({}).entries, [])
})

test('settled page-updated events from the Desktop host record user tab navigations once per URL', () => {
  const host = new FakeDesktopBrowserHost()
  const { service } = testService({ host })
  const base = { pageId: 'page-event', scope: 'cwd:/repo', profileId: 'default', faviconUrl: null, canGoBack: false, canGoForward: false, ownerSessionId: null, agentOwned: false }
  host.emit({ type: 'page-updated', pageId: base.pageId, page: { ...base, url: 'https://example.test/a', title: '', loading: true } })
  assert.equal(service.listHistory({ limit: 10 }).entries.length, 0)
  host.emit({ type: 'page-updated', pageId: base.pageId, page: { ...base, url: 'https://example.test/a', title: 'A', loading: false } })
  host.emit({ type: 'page-updated', pageId: base.pageId, page: { ...base, url: 'https://example.test/a', title: 'A', loading: false } })
  host.emit({ type: 'page-updated', pageId: base.pageId, page: { ...base, url: 'https://example.test/b', title: 'B', loading: false } })
  assert.deepEqual(service.listHistory({ limit: 10 }).entries.map(entry => entry.url), ['https://example.test/b', 'https://example.test/a'])
  host.emit({ type: 'page-closed', pageId: base.pageId })
})

test('history is not recorded when historyEnabled is false', async () => {
  const host = new FakeDesktopBrowserHost()
  const { service, approvals } = testService({ host, config: { historyEnabled: false } })
  await service.tabs(toolContext(approvals, 'S-1'), { action: 'open', url: 'https://example.test/hidden' })
  assert.deepEqual(service.listHistory({}).entries, [])
})

test('resolveBrowserScope maps workspace Sessions to cwd:<canonical> and others to session:<id>', () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-browser-scope-'))
  try {
    const project = join(root, 'project')
    mkdirSync(project)
    const workspaceRegistry = {
      list: () => [{ id: 'w1', sessionIds: ['S-1'], defaultEnvironmentId: 'env-1' }, { id: 'w2', sessionIds: ['S-2'], defaultEnvironmentId: 'env-2' }],
      environments: { mainDirectory: (id: string) => (id === 'env-1' ? project : undefined) },
    }
    const ctx = { get: (name: string) => (name === 'workspaceRegistry' ? workspaceRegistry : undefined) }
    assert.equal(resolveBrowserScope(ctx, 'S-1'), `cwd:${realpathSync(project)}`)
    assert.equal(resolveBrowserScope(ctx, 'S-2'), 'session:S-2')
    assert.equal(resolveBrowserScope(ctx, 'S-unknown'), 'session:S-unknown')
    assert.equal(resolveBrowserScope({ get: () => undefined }, 'S-1'), 'session:S-1')
    assert.equal(existsSync(project), true)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('client workspace resolver waits for ready workspaces and mirrors official cwd/session scopes', async () => {
  let ready = false
  const listeners = new Set<() => void>()
  const source = {
    getSnapshot: () => ({ phase: ready ? 'ready' : 'loading', items: [{ sessionIds: ['S-1'], path: '/repo' }] }),
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
  }
  assert.equal(workspaceKeyForSession(source, 'S-1'), 'session:S-1')
  const controller = new AbortController()
  const pending = resolveBrowserWorkspaceKey(source, 'S-1', controller.signal)
  queueMicrotask(() => { ready = true; for (const listener of [...listeners]) listener() })
  assert.equal(await pending, 'cwd:/repo')
  assert.equal(workspaceKeyForSession(source, 'S-1'), 'cwd:/repo')
  assert.equal(workspaceKeyForSession(source, 'S-2'), 'session:S-2')
  const aborted = new AbortController()
  aborted.abort()
  await assert.rejects(() => resolveBrowserWorkspaceKey(source, 'S-1', aborted.signal))
  assert.equal(await resolveBrowserWorkspaceKey(undefined, 'S-9', new AbortController().signal), 'session:S-9')
})


test('memory saver policy stays in sync with plugin settings and host binding', async () => {
  const host = new FakeDesktopBrowserHost()
  const { service } = testService({ host })
  await Promise.resolve()
  assert.equal(host.memoryCalls.at(-1), 'policy:4')
  await service.updateSettings({ patch: { memorySaverHours: 0.5 } })
  await Promise.resolve()
  assert.equal(host.memoryCalls.at(-1), 'policy:0.5')
  await service.updateSettings({ patch: { memorySaverHours: 0 } })
  await Promise.resolve()
  assert.equal(host.memoryCalls.at(-1), 'policy:0')
})
