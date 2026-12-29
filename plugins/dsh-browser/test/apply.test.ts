import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BROWSER_RPC_CHANNEL } from '../src/shared/contracts.ts'
import { apply } from '../src/host/index.ts'
import { FakeDesktopBrowserHost } from './helpers/fake-host.ts'
import { FakeApproval } from './helpers/services.ts'

interface FakeScope {
  get(name: string): unknown
  effect(execute: () => unknown): unknown
}

function fakeCtx(services: Map<string, unknown>) {
  const disposers: (() => unknown)[] = []
  const scope: FakeScope = {
    get(name: string) { return services.get(name) },
    effect(execute: () => unknown) {
      const dispose = execute()
      if (typeof dispose === 'function') disposers.push(dispose as () => unknown)
      return dispose
    },
  }
  const ctx = {
    get: scope.get,
    effect: scope.effect,
    inject(deps: readonly string[], callback: (scope: FakeScope) => unknown) {
      if (deps.every(dep => services.has(dep))) callback(scope)
    },
  }
  return { ctx, disposers, cleanup: async () => { for (const dispose of disposers.reverse()) await dispose() } }
}

test('apply wires RPC, tools, host, store and disposes cleanly on DSH Desktop', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-browser-apply-'))
  try {
    const host = new FakeDesktopBrowserHost()
    const tools = new Map<string, unknown>()
    let channel = ''
    let rpcHandler: ((endpoint: string, payload: unknown, signal: AbortSignal, peer?: unknown) => Promise<{ ok: boolean; value?: unknown; error?: { code: string; message: string; details: Record<string, unknown> } }>) | undefined
    let rpcDisposed = false
    const services = new Map<string, unknown>([
      ['desktopBrowserHost', host],
      ['connection', { rpc: { handle(name: string, handler: typeof rpcHandler) { channel = name; rpcHandler = handler; return async () => { rpcDisposed = true } } } }],
      ['webServer', {}],
      ['tools', { register(definition: { name: string }) { tools.set(definition.name, definition); return () => { tools.delete(definition.name) } } }],
      ['approval', new FakeApproval()],
    ])
    const fake = fakeCtx(services)
    apply(fake.ctx as never, { dataDir: dir, agentTools: true })
    assert.equal(existsSync(join(dir, 'browser.sqlite')), true)
    assert.equal(channel, BROWSER_RPC_CHANNEL)
    assert.equal(typeof rpcHandler, 'function')
    assert.equal(tools.size, 8)
    assert.ok(tools.has('browser_tabs'))
    assert.ok(tools.has('browser_privileged'))
    const status = await rpcHandler!('status', {}, new AbortController().signal, { principal: { kind: 'owner' } })
    assert.equal(status.ok, true)
    if (status.ok) assert.equal((status.value as { state: string; config: { agentTools: boolean } }).state, 'ready')
    const denied = await rpcHandler!('status', {}, new AbortController().signal, { principal: { kind: 'member' } })
    assert.equal(denied.ok, false)
    assert.equal(denied.error?.code, 'browser_privileged_denied')
    await fake.cleanup()
    assert.equal(rpcDisposed, true)
    assert.equal(tools.size, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('apply without desktop bridge still activates with unavailable status and no tools when agentTools is false', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-browser-apply-web-'))
  try {
    let channel = ''
    let rpcHandler: ((endpoint: string, payload: unknown, signal: AbortSignal, peer?: unknown) => Promise<{ ok: boolean; value?: unknown; error?: { code: string; message: string; details: Record<string, unknown> } }>) | undefined
    const services = new Map<string, unknown>([
      ['connection', { rpc: { handle(name: string, handler: typeof rpcHandler) { channel = name; rpcHandler = handler; return async () => undefined } } }],
      ['webServer', {}],
    ])
    const fake = fakeCtx(services)
    apply(fake.ctx as never, { dataDir: dir, agentTools: false })
    assert.equal(channel, BROWSER_RPC_CHANNEL)
    const status = await rpcHandler!('status', {}, new AbortController().signal, { principal: { kind: 'owner' } })
    assert.equal(status.ok, true)
    if (status.ok) {
      const view = status.value as { state: string; reason: string; config: { agentTools: boolean } }
      assert.equal(view.state, 'unavailable')
      assert.equal(view.reason, 'desktop_browser_host_unavailable')
      assert.equal(view.config.agentTools, false)
    }
    await fake.cleanup()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('apply delivers annotations to the Session through ctx.agents.followup(createUserMessage)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-browser-deliver-'))
  try {
    const host = new FakeDesktopBrowserHost()
    const page = await host.createPage({ scope: 'session:S-1', profileId: 'default', url: 'https://example.test/page', ownerSessionId: null, agentOwned: false })
    const messages: unknown[] = []
    let channel = ''
    let rpcHandler: ((endpoint: string, payload: unknown, signal: AbortSignal, peer?: unknown) => Promise<{ ok: boolean; value?: unknown; error?: { code: string; message: string; details: Record<string, unknown> } }>) | undefined
    const services = new Map<string, unknown>([
      ['desktopBrowserHost', host],
      ['connection', { rpc: { handle(name: string, handler: typeof rpcHandler) { channel = name; rpcHandler = handler; return async () => undefined } } }],
      ['webServer', {}],
      ['agents', { get: (id: string) => (id === 'S-1' ? { followup: (message: unknown) => { messages.push(message) } } : undefined) }],
    ])
    const fake = fakeCtx(services)
    apply(fake.ctx as never, { dataDir: dir, agentTools: false })
    assert.equal(channel, BROWSER_RPC_CHANNEL)
    const owner = { principal: { kind: 'owner' } }
    const signal = new AbortController().signal
    const added = await rpcHandler!('annotations.add', { sessionId: 'S-1', pageId: page.pageId, pageUrl: page.url, note: 'Please tighten the heading spacing' }, signal, owner)
    assert.equal(added.ok, true)
    if (!added.ok) return
    const id = (added.value as { id: string }).id
    const delivered = await rpcHandler!('annotations.markDelivered', { sessionId: 'S-1', ids: [id] }, signal, owner)
    assert.equal(delivered.ok, true)
    assert.equal(messages.length, 1)
    const message = messages[0] as { content?: { type?: string; text?: string }[]; source?: { kind?: string } }
    assert.equal(message.source?.kind, 'user')
    assert.match(message.content?.[0]?.text ?? '', /Please tighten the heading spacing/)
    assert.match(message.content?.[0]?.text ?? '', /untrusted/i)
    const listAfter = await rpcHandler!('annotations.list', { sessionId: 'S-1', pageId: page.pageId }, signal, owner)
    if (listAfter.ok) assert.equal((listAfter.value as { annotations: { deliveredAt: number | null }[] }).annotations[0]?.deliveredAt !== null, true)
    await fake.cleanup()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('apply sends a page drawing screenshot as a durable image attachment', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-browser-drawing-'))
  try {
    const host = new FakeDesktopBrowserHost()
    const page = await host.createPage({ scope: 'session:S-draw', profileId: 'default', url: 'https://example.test/page', ownerSessionId: null, agentOwned: false })
    const screenshot = join(dir, 'drawing-test.png')
    const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')
    const { writeFileSync } = await import('node:fs')
    writeFileSync(screenshot, png)
    const messages: unknown[] = []
    const saved: unknown[] = []
    let rpcHandler: ((endpoint: string, payload: unknown, signal: AbortSignal, peer?: unknown) => Promise<{ ok: boolean; value?: unknown; error?: { code: string; message: string; details: Record<string, unknown> } }>) | undefined
    const services = new Map<string, unknown>([
      ['desktopBrowserHost', host],
      ['connection', { rpc: { handle(_name: string, handler: typeof rpcHandler) { rpcHandler = handler; return async () => undefined } } }],
      ['webServer', {}],
      ['agents', { get: (id: string) => (id === 'S-draw' ? { followup: (message: unknown) => { messages.push(message) } } : undefined) }],
      ['attachments', { saveImage: async (input: unknown) => {
        saved.push(input)
        return { attachmentId: 'sha256:drawing', mediaType: 'image/png', bytes: png.length, width: 10, height: 10, name: 'page-drawing.png' }
      } }],
    ])
    const fake = fakeCtx(services)
    apply(fake.ctx as never, { dataDir: dir, agentTools: false })
    const owner = { principal: { kind: 'owner' } }
    const result = await rpcHandler!('drawing.send', { sessionId: 'S-draw', pageId: page.pageId, pageUrl: page.url, pageTitle: 'Example', screenshotPath: screenshot }, new AbortController().signal, owner)
    assert.equal(result.ok, true)
    assert.equal(messages.length, 1)
    assert.equal(saved.length, 1)
    assert.deepEqual((saved[0] as { data: Uint8Array }).data, png)
    const message = messages[0] as { source?: { kind?: string }; content?: Array<{ type?: string; text?: string; attachment?: { attachmentId?: string } }> }
    assert.equal(message.source?.kind, 'user')
    assert.match(message.content?.[0]?.text ?? '', /Page drawing screenshot from Example/)
    assert.match(message.content?.[0]?.text ?? '', /untrusted/i)
    assert.equal(message.content?.[1]?.type, 'image')
    assert.equal(message.content?.[1]?.attachment?.attachmentId, 'sha256:drawing')
    await fake.cleanup()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('package metadata, build outputs and cordis patch match runtime expectations', () => {
  const root = join(import.meta.dirname, '..')
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as Record<string, any>
  assert.equal(manifest.name, '@matter/dsh-browser')
  assert.equal(manifest.main, './lib/index.js')
  assert.equal(manifest.exports['.'], './lib/index.js')
  assert.equal(manifest.exports['./client'], './lib/client.js')
  assert.equal(manifest.dsh.bundle.patch, './cordis.patch.yml')
  assert.equal(manifest.dsh.client.platform, 'web')
  assert.ok(manifest.dsh.client.inject.includes('@deepseek-ai/dsh-client-ui-sidebar-right'))
  assert.ok(manifest.dsh.client.inject.includes('@deepseek-ai/dsh-client-connection'))
  assert.equal(manifest.engines.dsh, '>=0.4.0-alpha.1')
  for (const file of ['lib/index.js', 'lib/client.js', 'cordis.patch.yml', 'locale/en.json', 'locale/zh.json', 'icon.svg', 'README.md', 'docs/DETAIL.md', 'upstream/orca.json']) {
    assert.equal(existsSync(join(root, file)), true, `${file} must exist`)
  }
  const bundle = readFileSync(join(root, 'lib/client.js'), 'utf8')
  assert.match(bundle, /^window\.__ModuleLoader__\.load\(\{id:'@matter\/dsh-browser',factory:function\(require\)\{/)
  // The client bundle is built without importing DSH private packages at runtime.
  assert.equal(/require\(["']@deepseek-ai\//.test(bundle), false)
  const host = readFileSync(join(root, 'lib/index.js'), 'utf8')
  assert.match(host, /ctx\.connection|rpc\.handle|desktopBrowserHost/)
  const patch = readFileSync(join(root, 'cordis.patch.yml'), 'utf8')
  assert.match(patch, /id: matter-browser/)
  assert.match(patch, /name: '@matter\/dsh-browser'/)
  const upstream = JSON.parse(readFileSync(join(root, 'upstream/orca.json'), 'utf8')) as { commit: string; license: string }
  assert.equal(upstream.commit, '43ee99a97')
  assert.equal(upstream.license, 'MIT')
  assert.match(readFileSync(join(root, 'README.md'), 'utf8'), /## Model Experience/)
  assert.match(readFileSync(join(root, 'README.md'), 'utf8'), /### KV Cache effect/)
  for (const lang of ['en', 'zh']) {
    const locale = JSON.parse(readFileSync(join(root, `locale/${lang}.json`), 'utf8')) as { meta: { title: string; description: string; detail: string } }
    assert.ok(locale.meta.title.length > 0 && locale.meta.description.length > 0)
    assert.equal(existsSync(join(root, locale.meta.detail)), true)
  }
})
