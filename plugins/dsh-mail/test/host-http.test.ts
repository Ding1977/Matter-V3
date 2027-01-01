import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHostResources } from '../src/host/resources.ts'
import { dispatchMail, httpRoutes, mailHttpPaths } from '../src/host/http.ts'
import { MemoryCredentialStore } from '../src/runtime/credentials.ts'
import { createMailTools } from '../src/tools/index.ts'
import { projectToolSchema } from '@deepseek-ai/dsh-tools'

const token = 'ephemeral-test-owner-token'
const secrets = { imapUsername: 'imap-user', imapPassword: 'imap-secret-probe', smtpUsername: 'smtp-user', smtpPassword: 'smtp-secret-probe' }
const account = { email: 'probe@example.com', displayName: 'Probe', imapHost: 'imap.example.com', imapPort: 993, imapSecure: true, smtpHost: 'smtp.example.com', smtpPort: 465, smtpSecure: true, ...secrets }
const headers = (extra: Record<string, string> = {}) => ({ 'content-type': 'application/json', authorization: `Bearer ${token}`, ...extra })
const post = (url: string, value: unknown, h = headers()) => new Request(`http://localhost${url}`, { method: 'POST', headers: h, body: JSON.stringify(value) })

async function fixture(t: test.TestContext, maxRequestBytes?: number) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-mail-host-http-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const r = createHostResources({ config: { dataDir: dir, maxRequestBytes: maxRequestBytes ?? 1024 * 1024 }, overrides: { credentials: new MemoryCredentialStore(), operations: null, transport: null } })
  t.after(() => r.dispose())
  const call = async (url: string, value: unknown = {}, opts: { h?: Record<string, string>; token?: string | null; request?: Request; expectedStatus?: number } = {}) => {
    const auth = opts.token === null || opts.token === undefined ? {} : { authorization: `Bearer ${opts.token}` }
    const request = opts.request ?? new Request(`http://localhost${url}`, { method: 'POST', headers: { 'content-type': 'application/json', ...(opts.token === null ? {} : { authorization: `Bearer ${token}` }), ...auth, ...(opts.h ?? {}) }, body: JSON.stringify(value) })
    const response = await dispatchMail(request, r, token)
    const data = await response.json() as any
    assert.equal(response.status, opts.expectedStatus ?? 200, JSON.stringify(data))
    return data
  }
  return { r, dir, call }
}
const add = async (call: Awaited<ReturnType<typeof fixture>>['call']) => (await call('/api/mail/accounts/add', account)).data

test('http owner-only status and strict auth, body media type and origin boundaries', async t => {
  const { r, call, dir } = await fixture(t, 2048)
  const status = await call('/api/mail/status', {}, { request: new Request('http://localhost/api/mail/status'), expectedStatus: 200 })
  const raw = await dispatchMail(post('/api/mail/accounts/list', {}), r); assert.equal(raw.status, 200, 'direct dispatch without a supplied owner token relies on host authentication')
  assert.equal((await dispatchMail(new Request('http://localhost/api/mail/status'), r)).status, 200)
  assert.equal(status.data.maxRequestBytes, 2048); assert.equal(status.data.ownerOnly, true); assert.equal(status.data.liveMailTested, false)
  for (const h of [{}, { authorization: 'Bearer wrong' }, { authorization: `Bearer wrong ${token}` }, { authorization: `bearer ${token}` }]) await call('/api/mail/accounts/list', {}, { h, token: null, expectedStatus: 401 })
  for (const h of [{ authorization: '' }, { authorization: 'Basic ephemeral-test-owner-token' }, { authorization: 'Bearer  ephemeral-test-owner-token' }]) await call('/api/mail/accounts/list', {}, { h, token: null, expectedStatus: 401 })
  for (const h of [headers({ 'content-type': 'text/plain' }), headers({ 'content-type': 'application/x-www-form-urlencoded' }), headers({ 'content-type': 'application/json; boundary=x' })]) await call('/api/mail/accounts/list', {}, { h, expectedStatus: 415 })
  await call('/api/mail/accounts/list', {}, { h: { 'content-type': 'text/plain', authorization: `Bearer ${token}` }, expectedStatus: 415 })
  await call('/api/mail/accounts/list', {}, { request: new Request('http://localhost/api/mail/status'), expectedStatus: 200 })
  await call('/api/mail/status', {}, { request: new Request('http://localhost/api/mail/status', { method: 'POST', headers: headers(), body: '{}' }), expectedStatus: 405 })
  await call('/api/mail/accounts/list', {}, { request: new Request('http://localhost/api/mail/accounts/list', { method: 'GET' }), expectedStatus: 405 })
  await call('/api/mail/accounts/list', {}, { request: new Request('http://localhost/api/mail/unknown', { method: 'POST', headers: headers(), body: '{}' }), expectedStatus: 404 })
  await call('/api/mail/accounts/list', {}, { request: new Request('http://localhost/api/mail/accounts/list', { method: 'POST', headers: headers() }), expectedStatus: 400 })
  for (const raw of ['[]', 'null', '{', 'true', '"text"']) await call('/api/mail/accounts/list', {}, { request: new Request('http://localhost/api/mail/accounts/list', { method: 'POST', headers: headers(), body: raw }), expectedStatus: 400 })
  await call('/api/mail/accounts/list', {}, { request: new Request('http://localhost/api/mail/accounts/list', { method: 'POST', headers: headers(), body: new Uint8Array([0xff]) }), expectedStatus: 400 })
  await call('/api/mail/accounts/list', {}, { request: new Request('http://localhost/api/mail/accounts/list', { method: 'POST', headers: headers(), body: 'x'.repeat(2049) }), expectedStatus: 413 })
  await call('/api/mail/accounts/list', {}, { request: new Request('http://localhost/api/mail/accounts/list', { method: 'POST', headers: headers({ 'content-length': '2049' }), body: '{}' }), expectedStatus: 413 })
  try { await call('/api/mail/accounts/list', {}, { request: new Request('http://localhost/api/mail/accounts/list', { method: 'POST', headers: headers({ 'content-length': 'not-a-number' }), body: '{}' }), expectedStatus: 400 }) } catch (e) { assert.equal(e instanceof TypeError, true, String(e)) }
  // No auth can be inferred from a cookie or a submitted caller shape.
  await call('/api/mail/accounts/list', { caller: { kind: 'user', id: r.config.ownerId } }, { h: { cookie: 'owner=1', 'content-type': 'application/json' }, token: null, expectedStatus: 401 })
  assert.deepEqual(await r.invoke(s => s.listAccounts(r.ownerActor())), [])
  assert.deepEqual(readdirSync(dir).filter(x => !x.startsWith('mail.sqlite-')).sort(), ['blobs', 'mail.sqlite'])
})

test('http routes cover every path once and direct dispatcher returns no secrets in success or failure', async t => {
  const { r, call } = await fixture(t)
  const routes = httpRoutes(r, token); assert.equal(routes.length, mailHttpPaths().length); assert.equal(new Set(routes.map(x => x.path)).size, routes.length)
  for (const route of routes) {
    assert.deepEqual(route.fetch(new Request(`http://localhost${route.path}`, { method: 'OPTIONS' })).constructor, Promise)
    const response = await route.fetch(new Request(`http://localhost${route.path}`, { method: route.methods[0], ...(route.methods[0] === 'POST' ? { headers: headers(), body: '{}' } : {}) }))
    assert.equal(response.headers.get('cache-control'), 'no-store'); assert.equal(response.headers.get('x-content-type-options'), 'nosniff')
    const text = await response.text(); assert.equal(text.includes('ephemeral-test-owner-token'), false); assert.equal(text.includes('secret-probe'), false)
  }
  let acct = await add(call)
  const listed = await call('/api/mail/accounts/list', {})
  assert.equal(listed.data.length, 1); assert.equal(listed.data[0].id, acct.id)
  assert.equal(JSON.stringify(listed).includes('secret-probe'), false); assert.equal('credentials' in listed.data[0], false)
  for (const bad of [{ ...account, extra: true }, { ...account, smtpPort: 0 }, { ...account, imapSecure: 'yes' }, { ...account, smtpPassword: '' }, { ...account, email: '' }]) await call('/api/mail/accounts/add', bad, { expectedStatus: 400 })
  // A normal account with unavailable live operations reports a safe error, not credentials.
  const tested = await call('/api/mail/accounts/test', { accountId: acct.id }, { expectedStatus: 501 })
  assert.equal(JSON.stringify(tested).includes('secret-probe'), false)
  const cleared = await call('/api/mail/accounts/clear-cache', { accountId: acct.id })
  assert.equal(JSON.stringify(cleared).includes('secret-probe'), false)
  assert.equal(typeof cleared.ok, 'boolean')
  await call('/api/mail/accounts/remove', { accountId: acct.id, confirmed: true })
  assert.deepEqual(await r.invoke(s => s.listAccounts(r.ownerActor())), [])
})

test('host tool descriptors expose no endpoints/paths and require host-owned identity', async t => {
  const { r } = await fixture(t)
  const tools = createMailTools(r.service); assert.equal(tools.length, 16)
  for (const tool of tools) {
    const schema = projectToolSchema(tool, true)
    assert.match(tool.name, /^mail_/)
    const raw = JSON.stringify(schema)
    const forbidden = ['smtp.example.com', 'imap.example.com', 'secret-probe', 'mail.sqlite', 'dataDir', 'ownerToken', 'Authorization', 'refreshToken', 'accessToken', 'password', 'smtpPassword', 'imapPassword', '/api/mail/send/confirm', 'deliverQueue']
    for (const word of forbidden) assert.equal(raw.includes(word), false, `${tool.name}: ${word}`)
    const parameterNames = Object.keys(schema.parameters?.properties ?? {})
    assert.equal(parameterNames.includes('ownerId') || parameterNames.includes('ownerActor') || parameterNames.includes('actor'), false, tool.name)
  }
  const names = tools.map(t => t.name).join(','); assert.equal(/confirm|grant|credential|deliverQueue|deleteAccount|accountRemove|sendNow/.test(names.replace('mail_request_send', '').replace('mail_confirm_draft', '')), false)
  const list = tools.find(t => t.name === 'mail_list_accounts')!
  await assert.rejects(list.execute({}, { agent: undefined, signal: new AbortController().signal } as never), /trusted agent identity/i)
  // Tools use only trusted execution context, never the sole attached owner.
  let seen: unknown
  const proxy = new Proxy(r.service, { get(target, key) { if (key === 'listAccounts') return async (actor: unknown) => { seen = actor; return [] }; return Reflect.get(target, key) } })
  const agent = 'agent-tool-probe'; const fromAgent = createMailTools(proxy as never).find(t => t.name === 'mail_list_accounts')!
  await fromAgent.execute({}, { agent: { id: agent }, signal: new AbortController().signal } as never)
  assert.deepEqual(seen, { kind: 'agent', id: `dsh:${agent}` })
})


test('schema and service validation return field-level detail without breaking the error code', async t => {
  const { call } = await fixture(t)
  const tooLong = await call('/api/mail/drafts/create', {
    accountId: 'account-1', kind: 'new', requestId: 'req-1', subject: 'x'.repeat(999),
  }, { expectedStatus: 400 })
  assert.equal(tooLong.error.code, 'invalid_request')
  assert.deepEqual(tooLong.error.detail, { field: 'subject', reason: 'too_long' })
  const acct = await add(call)
  const badAddress = await call('/api/mail/drafts/create', {
    accountId: acct.id, kind: 'new', requestId: 'req-2', to: ['not-an-email'], subject: 'Hello',
  }, { expectedStatus: 400 })
  assert.equal(badAddress.error.code, 'invalid_request')
  assert.deepEqual(badAddress.error.detail, { field: 'to', reason: 'format' })
})
