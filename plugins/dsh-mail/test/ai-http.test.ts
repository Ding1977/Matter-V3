import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHostResources } from '../src/host/resources.ts'
import { activateWithResources } from '../src/host/activate.ts'
import { dispatchMail, mailHttpPaths } from '../src/host/http.ts'
import { MemoryCredentialStore } from '../src/runtime/credentials.ts'
import type { AiProvider } from '../src/ai/provider.ts'

const token = 'ai-test-owner-token'
const account = {
  email: 'probe@example.com', displayName: 'Probe', imapHost: 'imap.example.com', imapPort: 993, imapSecure: true,
  smtpHost: 'smtp.example.com', smtpPort: 465, smtpSecure: true,
  imapUsername: 'imap-user', imapPassword: 'imap-secret', smtpUsername: 'smtp-user', smtpPassword: 'smtp-secret',
}

async function fixture(t: test.TestContext, aiProvider?: AiProvider) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-mail-ai-http-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const r = createHostResources({
    config: { dataDir: dir },
    overrides: { credentials: new MemoryCredentialStore(), operations: null, transport: null, ...(aiProvider ? { aiProvider } : {}) },
  })
  t.after(() => r.dispose())
  const post = async (path: string, value: unknown, auth = true) => {
    const response = await dispatchMail(new Request(`http://localhost${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(auth ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(value),
    }), r, token)
    return { status: response.status, body: await response.json() as any }
  }
  return { r, post }
}

test('AI HTTP routes are owner-only, strict and report unavailable/disabled states safely', async t => {
  const { r, post } = await fixture(t)
  assert.ok(mailHttpPaths().includes('/api/mail/ai/action'))
  assert.equal((await post('/api/mail/ai/status', {}, false)).status, 401)
  const status = await post('/api/mail/ai/status', {})
  assert.equal(status.status, 200)
  assert.deepEqual(status.body.data, { enabled: true, available: false, reason: 'unavailable' })
  const disabled = await post('/api/mail/settings/set', { aiEnabled: false })
  assert.equal(disabled.body.data.aiEnabled, false)
  assert.equal((await post('/api/mail/ai/status', {})).body.data.reason, 'disabled')
  assert.equal((await post('/api/mail/ai/action', { action: 'summary', messageId: 'm1' })).status, 403)
  assert.equal((await post('/api/mail/ai/action', { action: 'summary', messageId: 'm1', extra: true })).status, 400)
  assert.equal((await post('/api/mail/ai/action', { action: 'unknown' })).status, 400)
  assert.equal((await post('/api/mail/ai/action', { action: 'summary' })).status, 400)
  await post('/api/mail/settings/set', { aiEnabled: true })
  const unavailable = await post('/api/mail/ai/action', { action: 'summary', messageId: 'm1' })
  assert.equal(unavailable.status, 404, 'unknown message is rejected by the mail authority before provider use')
  assert.equal(r.config.ownerId, 'dsh-owner')
})

test('AI HTTP action returns provider output without mutating settings or leaking secrets', async t => {
  const provider: AiProvider = {
    async complete() { return { text: '{"overview":"ok","keyPoints":[],"todos":[],"needsReply":false}', provider: 'fake', model: 'mini' } },
    async status() { return { available: true, provider: 'fake', model: 'mini' } },
  }
  const { r, post } = await fixture(t, provider)
  const added = await post('/api/mail/accounts/add', account)
  assert.equal(added.status, 200)
  const accountId = added.body.data.id as string
  r.service.replaceFolders(accountId, [{ path: 'INBOX', name: 'Inbox', delimiter: '/', role: 'inbox', selectable: true }])
  r.service.applySyncPage(accountId, 'INBOX', '7', [{
    folderPath: 'INBOX', uid: 3, uidValidity: '7', subject: 'Hi', from: [{ name: 'A', address: 'a@example.com' }], to: [{ name: 'B', address: 'b@example.com' }],
    date: '2026-12-16T00:00:00.000Z', preview: 'body', seen: true, flagged: false, hasAttachments: false,
  }])
  const rowId = await r.invoke(async service => {
    const page = await service.listMessages(r.ownerActor(), { accountId, limit: 10 })
    return page.items[0]?.id
  })
  assert.ok(rowId)
  r.service.storeHydratedBody(rowId, {
    subject: 'Hi', from: [{ name: 'A', address: 'a@example.com' }], to: [{ name: 'B', address: 'b@example.com' }], cc: [], bcc: [], replyTo: [],
    rfcMessageId: null, inReplyTo: null, references: [], date: '2026-12-16T00:00:00.000Z', bodyText: 'Hello there', bodyHtml: null,
    remoteImagesBlocked: 0, attachments: [],
  })
  const status = await post('/api/mail/ai/status', {})
  assert.deepEqual(status.body.data, { enabled: true, available: true, provider: 'fake', model: 'mini' })
  const summary = await post('/api/mail/ai/action', { action: 'summary', messageId: rowId })
  assert.equal(summary.status, 200)
  assert.deepEqual(summary.body.data, { action: 'summary', result: { overview: 'ok', keyPoints: [], todos: [], needsReply: false }, provider: 'fake', model: 'mini' })
  assert.equal(JSON.stringify(summary.body).includes('imap-secret'), false)
  assert.equal(JSON.stringify(summary.body).includes(token), false)
})

test('registered host fetch routes expose AI through the activation proxy', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-mail-ai-http-proxy-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const provider: AiProvider = {
    async complete() { return { text: '{"overview":"ok","keyPoints":[],"todos":[],"needsReply":false}', provider: 'fake', model: 'mini' } },
    async status() { return { available: true, provider: 'fake', model: 'mini' } },
  }
  const routes: Array<{ path: string; methods: Array<'GET' | 'POST'>; requestBody: 'buffered'; fetch(request: Request): Promise<Response> }> = []
  const cleanups: Array<() => unknown> = []
  let cleanup: unknown
  const credentials = new MemoryCredentialStore()
  const ctx = {
    effect(fn: () => unknown) { cleanup = fn() },
    get(name: string) {
      if (name === 'connection') return { fetch: { register(route: typeof routes[number]) { routes.push(route); return () => { const index = routes.indexOf(route); if (index >= 0) routes.splice(index, 1) } } } }
      if (name === 'credentials') return credentials
      return undefined
    },
    inject(deps: string[], fn: (scope: { get(name: string): unknown; effect(cb: () => unknown, label?: string): void }) => void) {
      if (!deps.includes('connection')) return
      fn({
        get: (name: string) => ctx.get(name),
        effect: (cb: () => unknown) => { const off = cb(); if (typeof off === 'function') cleanups.push(off as () => unknown) },
      })
    },
  }
  activateWithResources(ctx as never, { credentials, operations: null, transport: null, aiProvider: provider }, { dataDir: dir })
  t.after(async () => {
    for (const off of cleanups.splice(0).reverse()) off()
    if (typeof cleanup === 'function') await (cleanup as () => Promise<void>)()
  })
  const action = routes.find(route => route.path === '/api/mail/ai/action')
  const statusRoute = routes.find(route => route.path === '/api/mail/ai/status')
  assert.ok(action && statusRoute)
  const call = async (route: typeof action, body: unknown) => {
    const response = await route.fetch(new Request(`http://localhost${route.path}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    }))
    return { status: response.status, body: await response.json() as any }
  }
  const status = await call(statusRoute, {})
  assert.equal(status.status, 200)
  assert.deepEqual(status.body.data, { enabled: true, available: true, provider: 'fake', model: 'mini' })
  const missing = await call(action, { action: 'summary', messageId: 'missing-message' })
  assert.equal(missing.status, 404)
  assert.equal(missing.body.error.code, 'not_found')
})
