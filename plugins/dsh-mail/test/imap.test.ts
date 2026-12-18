import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { AuthenticationFailure } from 'imapflow'
import { ImapFlowAdapter, IMAP_LIMITS, classifyImapFailure, decodeImapSummary } from '../src/protocol/imap.ts'
import { MailError } from '../src/domain/errors.ts'
import type { ImapClient, ImapClientFactory } from '../src/protocol/imap.ts'
import type { Account, AccountSecrets, MessageDetail } from '../src/domain/types.ts'

const account: Account = { id: 'a1', email: 'dylan@example.com', displayName: 'Dylan', imapHost: 'imap.example.com', imapPort: 993, imapSecure: true, smtpHost: 'smtp.example.com', smtpPort: 465, smtpSecure: true, createdAt: '2026-12-16T00:00:00.000Z' }
const secrets: AccountSecrets = { imapUsername: 'imap-user', imapPassword: 'imap-secret', smtpUsername: 'smtp-user', smtpPassword: 'smtp-secret' }
const box = (extra: Record<string, unknown> = {}) => ({ path: 'INBOX', uidValidity: 42n, exists: 1, delimiter: '/', flags: new Set<string>(), uidNext: 1, ...extra })
const details = (extra: Record<string, unknown> = {}): MessageDetail => ({ id: 'm1', accountId: 'a1', folderId: 'f1', folderPath: 'INBOX', uid: 10, uidValidity: '42', subject: 'Hello', from: [], to: [], cc: [], bcc: [], replyTo: [], preview: '', date: null, internalDate: null, seen: false, flagged: false, hasAttachments: false, size: 100, bodyState: 'summary', rfcMessageId: null, inReplyTo: null, references: [], threadId: 't', bodyText: null, bodyHtml: null, remoteImagesBlocked: 0, attachments: [], ...extra } as unknown as MessageDetail)
const raw = Buffer.from('From: Alice <alice@example.net>\r\nTo: Dylan <dylan@example.com>\r\nSubject: Hello\r\nMessage-ID: <m1@example.net>\r\nDate: Tue, 16 Dec 2026 08:00:00 +0800\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nHello Dylan.\r\n')

type Behavior = {
  connect?: () => Promise<void> | void
  logout?: () => Promise<void> | void
  close?: () => void
  list?: unknown
  status?: (path: string, options: unknown) => unknown
  mailboxOpen?: (path: string, options: unknown) => unknown
  fetch?: () => AsyncIterator<unknown>
  fetchOne?: (uid: string, query: unknown, options: unknown) => unknown
  messageMove?: (uid: string, destination: string, options: unknown) => unknown
  messageFlagsAdd?: (uid: string, flags: string[], options: unknown) => unknown
  messageFlagsRemove?: (uid: string, flags: string[], options: unknown) => unknown
}

/** Public-contract fake only: no sockets, timers or vendor internals. */
function harness(t: test.TestContext, behavior: Behavior) {
  const passed: Array<Readonly<Record<string, unknown>> | undefined> = []
  const calls: Array<{ op: string; args: unknown[] }> = []
  let client!: FakeClient
  class FakeClient extends EventEmitter {
    usable = false
    constructor(options: Readonly<Record<string, unknown>> | undefined) {
      super()
      passed.push(options)
      client = this
    }
    async connect() { calls.push({ op: 'connect', args: [] }); await behavior.connect?.(); this.usable = true }
    async logout() { calls.push({ op: 'logout', args: [] }); await behavior.logout?.() }
    close() { calls.push({ op: 'close', args: [] }); behavior.close?.() }
    async list(options: unknown) { calls.push({ op: 'list', args: [options] }); return behavior.list }
    async status(...args: [string, unknown]) { calls.push({ op: 'status', args }); return behavior.status ? await behavior.status(...args) : { path: args[0], messages: 3, unseen: 2, uidValidity: 42n } }
    async mailboxOpen(...args: [string, unknown]) { calls.push({ op: 'open', args }); return behavior.mailboxOpen ? await behavior.mailboxOpen(...args) : box({ path: args[0] }) }
    fetch(...args: unknown[]) {
      calls.push({ op: 'fetch', args })
      if (!behavior.fetch) throw new Error('unexpected fetch')
      return behavior.fetch()
    }
    async fetchOne(...args: [string, unknown, unknown]) { calls.push({ op: 'fetchOne', args }); return behavior.fetchOne ? await behavior.fetchOne(...args) : false }
    async messageMove(...args: [string, string, unknown]) { calls.push({ op: 'move', args }); return behavior.messageMove ? await behavior.messageMove(...args) : false }
    async messageFlagsAdd(...args: [string, string[], unknown]) { calls.push({ op: 'flagsAdd', args }); return behavior.messageFlagsAdd ? await behavior.messageFlagsAdd(...args) : false }
    async messageFlagsRemove(...args: [string, string[], unknown]) { calls.push({ op: 'flagsRemove', args }); return behavior.messageFlagsRemove ? await behavior.messageFlagsRemove(...args) : false }
  }
  const factory: ImapClientFactory = options => { new FakeClient(options as unknown as Readonly<Record<string, unknown>>); return client as unknown as ImapClient }
  t.after(() => { passed.length = 0; calls.length = 0 })
  const adapter = new ImapFlowAdapter(factory)
  return { adapter, calls, passed, client: () => client }
}
function safe(e: unknown, code = 'unavailable', valid = true): boolean {
  assert.ok(e instanceof MailError, 'must be a MailError')
  assert.equal(e.code, valid ? code : 'invalid_request')
  if (valid) assert.equal(/secret|password|alice@example|Hello Dylan|server said|ECONN|stack|raw/i.test(e.message + JSON.stringify(e.detail ?? {})), false, 'no secrets/server text/raw body leak')
  return true
}
function rows(values: unknown[]) { return (async function* () { for (const value of values) yield value })() }

test('IMAP options require encrypted validated config, finite limits and explicit secret-free logging', async t => {
  const { adapter, calls, passed } = harness(t, { list: [] })
  await adapter.test(account, secrets)
  const opts = passed[0]!
  assert.equal(opts.host, 'imap.example.com'); assert.equal(opts.port, 993); assert.equal(opts.secure, true); assert.equal(opts.doSTARTTLS, false)
  assert.deepEqual(opts.auth, { user: 'imap-user', pass: 'imap-secret' }); assert.deepEqual(opts.tls, { rejectUnauthorized: true, minVersion: 'TLSv1.2' })
  assert.equal(opts.logger, false); assert.equal(opts.logRaw, false); assert.equal(opts.emitLogs, false)
  assert.equal(opts.disableAutoIdle, true); assert.equal(opts.disableCompression, true)
  for (const [key, limit] of Object.entries(IMAP_LIMITS)) assert.equal(opts[key], limit)
  assert.ok(Number.isFinite(IMAP_LIMITS.maxLiteralSize) && Number.isFinite(IMAP_LIMITS.maxResponseSize))
  assert.deepEqual(calls.map(c => c.op), ['connect', 'list', 'logout', 'close'])
  // The login check is read-only and does not contact SMTP.
  await adapter.test(account, { ...secrets, smtpPassword: 'not-touched' })
  assert.equal(passed[1]?.secure, true)
  const cleartextPort = harness(t, { list: [] })
  await cleartextPort.adapter.test({ ...account, imapSecure: false, imapPort: 143 }, secrets)
  assert.equal(cleartextPort.passed[0]?.doSTARTTLS, true)
  assert.equal(cleartextPort.passed[0]?.secure, false)
  await assert.rejects(adapter.test({ ...account, imapHost: 'bad host' }, secrets), (e: unknown) => safe(e, 'invalid_request', false))
  await assert.rejects(adapter.test(account, { ...secrets, imapPassword: '' }), (e: unknown) => safe(e, 'invalid_request', false))
})

test('IMAP registers error handling before connect and cleans up independently', async t => {
  for (const outcome of ['sync', 'async'] as const) {
    const { adapter, calls, client } = harness(t, {
      connect() {
        const h = client()
        assert.equal(h.listenerCount('error'), 1)
        assert.throws(() => h.emit('error', new Error('server said alice@example secret')))
        if (outcome === 'sync') throw new Error('server said secret')
        return Promise.reject(new Error('server said secret'))
      },
      logout() { throw new Error('logout secret') }, close() { throw new Error('close secret') },
    })
    await assert.rejects(adapter.test(account, secrets), (e: unknown) => safe(e))
    assert.deepEqual(calls.map(c => c.op), ['connect', 'close'], 'failed connect is closed once and not retried')
    // A late transport error is observed by the still-attached listener and does not throw.
    client().emit('error', new Error('late raw text'))
  }
  const { adapter, calls, client } = harness(t, {
    list: [], logout: () => Promise.reject(new Error('logout raw')), close() { throw new Error('close raw') },
  })
  assert.deepEqual(await adapter.test(account, secrets), { imap: true })
  assert.deepEqual(calls.map(c => c.op), ['connect', 'list', 'logout', 'close'])
  assert.equal(client().listenerCount('error'), 1)
  client().emit('error', new Error('late raw'))
  const failedLogout = harness(t, { logout: () => Promise.reject(new Error('logout raw')), close() { throw new Error('close raw') } })
  await assert.rejects(failedLogout.adapter.test(account, secrets), (e: unknown) => safe(e))
  assert.deepEqual(failedLogout.calls.map(c => c.op), ['connect', 'list', 'logout', 'close'])
  // Cleanup failure after a confirmed operation must not turn success into failure.
  assert.deepEqual(await harness(t, { list: [], logout: () => Promise.reject(new Error('raw secret')), close() { throw new Error('raw secret') } }).adapter.test(account, secrets), { imap: true })
})

test('IMAP classification uses whitelisted fields and never trusts error text', () => {
  const forged = new Proxy({}, { get() { throw new Error('secret getter') } })
  assert.equal(classifyImapFailure(forged).message, 'The mail server could not complete this operation.')
  const source = { name: 'AuthenticationFailure', code: 'ETLS', tlsFailed: true, authenticationFailed: true, throttled: true, responseText: 'secret' }
  assert.equal(classifyImapFailure(source).message, 'A verified encrypted connection to the mail server could not be established.')
  assert.equal(classifyImapFailure({ code: 'ETLS' }).code, 'unavailable')
  assert.match(classifyImapFailure(new AuthenticationFailure('raw secret')).message, /credentials/i)
  assert.match(classifyImapFailure({ authenticationFailed: true, code: 'EAUTH', message: 'raw secret' }).message, /credentials/i)
  assert.match(classifyImapFailure({ code: '', tlsFailed: true }).message, /encrypted/i)
  assert.match(classifyImapFailure({ code: 'ERATE' }).message, /rate limiting/i)
  assert.match(classifyImapFailure({ code: 'MissingServerExtension' }).message, /does not support/i)
  assert.equal(classifyImapFailure({ code: 'MissingServerExtension' }).code, 'capability_unavailable')
  assert.equal(classifyImapFailure({ code: 'PartialOperation' }).code, 'rate_limited')
  assert.equal(classifyImapFailure({ code: 'EUNKNOWN', message: 'secret' }).message, 'The mail server could not complete this operation.')
  assert.match(classifyImapFailure({ code: 'InvalidResponse' }, true).message, /could not be verified/i)
  const original = new MailError('invalid_request', 'safe field error')
  assert.equal(classifyImapFailure(original), original)
})

test('IMAP folder listing checks delimiter, flags, exact status and skips unselectable folders', async t => {
  const { adapter, calls } = harness(t, { list: [
    { path: 'INBOX', name: '收件箱', delimiter: '/', flags: new Set(['\\HasNoChildren']), specialUse: '\\Inbox' },
    { path: 'Lists', name: 'Lists', delimiter: '/', flags: new Set(['\\Noselect', '\\HasChildren']) },
    { path: 'Lists/billing', name: 'billing', delimiter: '/', flags: new Set(['\\HasNoChildren']) },
    { path: 'Archive', name: 'Archive', delimiter: '.', flags: new Set(['\\HasNoChildren']), specialUse: '\\Archive' },
  ], status: (path) => path === 'Archive' ? { path, messages: 0, unseen: 0, uidValidity: 99n } : { path, messages: 3, unseen: 2, uidValidity: 42n } })
  const folders = await adapter.listFolders(account, secrets)
  assert.deepEqual(folders.map(f => [f.path, f.name, f.role, f.selectable, f.total, f.unseen, f.uidValidity]), [
    ['INBOX', '收件箱', 'inbox', true, 3, 2, '42'], ['Lists', 'Lists', 'custom', false, null, null, null], ['Lists/billing', 'billing', 'custom', true, 3, 2, '42'], ['Archive', 'Archive', 'archive', true, 0, 0, '99'],
  ])
  assert.deepEqual(calls.filter(c => c.op === 'status').map(c => c.args), [['INBOX', { messages: true, unseen: true, uidValidity: true }], ['Lists/billing', { messages: true, unseen: true, uidValidity: true }], ['Archive', { messages: true, unseen: true, uidValidity: true }]])
  const variants: Array<[unknown, unknown?]> = [[null], ['bad'], [{ path: 'INBOX', delimiter: '/' }], [{ path: 'INBOX', delimiter: '/', flags: new Set(['\\Noselect','\\Noselect']) }], [{ path: 'INBOX', delimiter: '/', flags: new Set([1]) }], [{ path: 'bad\u0000path', delimiter: '/', flags: new Set() }], [{ path: 'INBOX', delimiter: '/', flags: new Set(['\\Noselect']) }]]
  for (const [list] of variants) {
    await assert.rejects(harness(t, { list, status: () => ({ path: 'INBOX', messages: undefined, unseen: 2, uidValidity: 42n }) }).adapter.listFolders(account, secrets), (e: unknown) => safe(e))
  }
  const badStatus: Array<[string, unknown]> = [
    ['INBOX', false], ['INBOX', { path: 'Archive', messages: 0, unseen: 0, uidValidity: 1n }], ['INBOX', { path: 'INBOX', messages: undefined, unseen: undefined, uidValidity: 42n }],
    ['INBOX', { path: 'INBOX', messages: 1, unseen: undefined, uidValidity: 42n }], ['INBOX', { path: 'INBOX', messages: 1, unseen: 1, uidValidity: 0n }], ['INBOX', { path: 'INBOX', messages: -1, unseen: 1, uidValidity: 42n }],
    ['INBOX', { path: 'INBOX', messages: 1, unseen: 1, uidValidity: 42 }], ['INBOX', { path: 'INBOX', messages: 1.5, unseen: 1, uidValidity: 42n }], ['Archive', { path: 'Archive', messages: 0, unseen: 0, uidValidity: 0n }],
  ]
  for (const [path, status] of badStatus) {
    const list = [{ path, name: path, delimiter: '/', flags: new Set(['\\HasNoChildren']) }]
    await assert.rejects(harness(t, { list, status: () => status }).adapter.listFolders(account, secrets), (e: unknown) => safe(e))
  }
})

test('IMAP flags validate patches, authenticate the source and persist only confirmed partial results', async t => {
  const detail = details()
  for (const patch of [null, { seen: 'yes' }, { flagged: 1 }, { seen: true, flagged: 0 }]) {
    const h = harness(t, {})
    await assert.rejects(h.adapter.updateFlags(account, secrets, detail, patch as never), (e: unknown) => safe(e, 'invalid_request', false))
    assert.equal(h.passed.length, 0, 'no change means no connection')
  }
  const noop = harness(t, {})
  await noop.adapter.updateFlags(account, secrets, detail, {})
  assert.equal(noop.passed.length, 0, 'an empty patch is a local no-op')
  await assert.rejects(harness(t, {}).adapter.updateFlags(account, secrets, detail, { seen: true }), (e: unknown) => safe(e))
  await assert.rejects(harness(t, {}).adapter.updateFlags(account, secrets, details({ uidValidity: '41' }), { seen: true }), (e: unknown) => safe(e))
  assert.deepEqual(harness(t, {}).calls, [], 'a missing uidValidity cannot be skipped')
  await assert.rejects(harness(t, { messageFlagsAdd: () => false }).adapter.updateFlags(account, secrets, detail, { seen: true }), (e: unknown) => safe(e))
  const partial = harness(t, { messageFlagsAdd: () => true, messageFlagsRemove: () => Promise.reject(new Error('server text secret')) })
  await assert.rejects(partial.adapter.updateFlags(account, secrets, detail, { seen: true, flagged: false }), (e: unknown) => {
    assert.equal(e instanceof MailError && e.code, 'unavailable'); assert.deepEqual(e instanceof MailError && e.detail, { applied: ['seen'], uncertain: 'flagged' }); return safe(e)
  })
  assert.deepEqual(partial.calls.filter(c => c.op === 'flagsAdd' || c.op === 'flagsRemove').map(c => [c.op, ...c.args]), [['flagsAdd', '10', ['\\Seen'], { uid: true }], ['flagsRemove', '10', ['\\Flagged'], { uid: true }]])
  for (const receipt of [null, undefined, {}, { uidMap: new Map() }] as unknown[]) {
    const invalid = harness(t, { messageFlagsAdd: () => receipt }) as unknown as { adapter: { updateFlags(...args: unknown[]): Promise<unknown> } }
    await assert.rejects(invalid.adapter.updateFlags(account, secrets, detail, { seen: true }), (e: unknown) => safe(e))
  }
  const passed = harness(t, { messageFlagsAdd: () => true, messageFlagsRemove: () => true })
  await passed.adapter.updateFlags(account, secrets, detail, { seen: true, flagged: false })
  assert.deepEqual(passed.calls.filter(c => c.op === 'flagsAdd' || c.op === 'flagsRemove').map(c => c.op), ['flagsAdd', 'flagsRemove'])
  assert.deepEqual(passed.calls.find(c => c.op === 'open')?.args, ['INBOX', { readOnly: false }])
  assert.deepEqual(passed.calls.map(c => c.op).slice(-2), ['logout', 'close'])
})

test('IMAP move requires a matching full receipt and never guesses a destination UID', async t => {
  const detail = details()
  const good = { path: 'INBOX', destination: 'Archive', uidValidity: 77n, uidMap: new Map([[10, 202]]) }
  const h = harness(t, { messageMove: () => good })
  assert.deepEqual(await h.adapter.moveMessage(account, secrets, detail, 'Archive'), { uid: 202, uidValidity: '77' })
  const moveCall = h.calls.find(c => c.op === 'move')!
  assert.deepEqual(moveCall.args, ['10', 'Archive', { uid: true }])
  assert.equal(h.calls.filter(c => c.op === 'move').length, 1)
  assert.deepEqual(h.calls.map(c => c.op).slice(-2), ['logout', 'close'])
  const invalids: unknown[] = [undefined, null, false, {}, { ...good, uidMap: undefined }, { ...good, uidMap: {} }, { ...good, uidMap: new Map() }, { ...good, uidMap: new Map([[10, 0]]) }, { ...good, uidMap: new Map([[10, 1.5]]) }, { ...good, uidMap: new Map([[11, 202]]) }, { ...good, uidValidity: '0' }, { ...good, uidValidity: 77 }]
  for (const value of invalids) {
    const env = harness(t, { messageMove: () => value })
    await assert.rejects(env.adapter.moveMessage(account, secrets, detail, 'Archive'), (e: unknown) => safe(e))
    assert.equal(env.calls.filter(c => c.op === 'move').length, 1, 'never retry a move')
    assert.deepEqual(env.calls.map(c => c.op).slice(-2), ['logout', 'close'])
  }
  for (const change of [{ path: 'Other' }, { destination: 'Trash' }, { path: 'Trash', destination: 'Trash', uidMap: new Map([[10, 9]]) }, { path: 'Archive', destination: 'INBOX' }]) {
    await assert.rejects(harness(t, { messageMove: () => ({ ...good, ...change }) }).adapter.moveMessage(account, secrets, detail, 'Archive'), (e: unknown) => safe(e))
  }
  await assert.rejects(harness(t, {}).adapter.moveMessage(account, secrets, details({ uidValidity: undefined }), 'Archive'), (e: unknown) => safe(e))
  await assert.rejects(harness(t, { messageMove: () => Promise.reject(Object.assign(new Error('secret'), { code: 'ETIMEDOUT' })) }).adapter.moveMessage(account, secrets, detail, 'Archive'), (e: unknown) => safe(e))
})

test('IMAP hydration accepts only a complete raw message with matching UID and exact size', async t => {
  const detail = details({ size: raw.length })
  const h = harness(t, { fetchOne: () => ({ seq: 1, uid: 10, source: raw, size: raw.length }) })
  const body = await h.adapter.hydrate(account, secrets, detail)
  assert.equal(body.bodyText?.trim(), 'Hello Dylan.'); assert.equal(body.subject, 'Hello')
  assert.deepEqual(h.calls.find(c => c.op === 'fetchOne')?.args, ['10', { uid: true, source: true, size: true }, { uid: true }])
  assert.deepEqual(h.calls.find(c => c.op === 'open')?.args, ['INBOX', { readOnly: true }])
  // Returned objects cannot alias the library buffer; no raw bytes are handed out.
  assert.equal(JSON.stringify(body).includes(raw.toString()), false)
  const bad: Array<[unknown, MessageDetail?]> = [
    [false], [{ seq: 1, uid: 11, source: raw, size: raw.length }], [{ seq: 0, uid: 10, source: raw, size: raw.length }], [{ seq: 1, uid: 10, source: null, size: raw.length }],
    [{ seq: 1, uid: 10, source: Buffer.alloc(0), size: raw.length }], [{ seq: 1, uid: 10, source: raw, size: raw.length - 1 }], [{ seq: 1, uid: 10, source: raw, size: 0 }],
    [{ seq: 1, uid: 10, source: raw, size: undefined }], [{ seq: 1, uid: 10, source: raw }],
    [(() => { const r = { seq: 1, uid: 10, source: raw, size: raw.length }; Object.defineProperty(r, 'partialOrigins', { value: new Map([['body[]', 0]]) }); return r })(), { ...detail }],
  ]
  for (const [row, summary] of bad) {
    const env = harness(t, { fetchOne: () => row })
    await assert.rejects(env.adapter.hydrate(account, secrets, summary ?? detail), (e: unknown) => safe(e))
    assert.deepEqual(env.calls.map(c => c.op).slice(-2), ['logout', 'close'])
  }
  // A malformed literal above the byte limit is rejected before parsing, even with matching metadata.
  const huge = Buffer.alloc(64 * 1024 * 1024 + 1, 65)
  await assert.rejects(harness(t, { fetchOne: () => ({ seq: 1, uid: 10, source: huge, size: huge.length }) }).adapter.hydrate(account, secrets, detail), (e: unknown) => safe(e))
  await assert.rejects(harness(t, {}).adapter.hydrate(account, secrets, details({ uidValidity: undefined })), (e: unknown) => safe(e))
  await assert.rejects(harness(t, { mailboxOpen: () => box({ uidValidity: 43n }) }).adapter.hydrate(account, secrets, detail), (e: unknown) => safe(e))
})

test('IMAP summary decoding stays header-only and validates server fields', () => {
  const env = { date: new Date('2026-12-15T00:00:00Z'), subject: '你好\r\n报价', from: [{ name: '李工', address: 'LI@EXAMPLE.COM' }], to: [{ name: '', address: 'dylan@example.com' }], messageId: '<x@example.com>', inReplyTo: null }
  const row = { uid: 8, flags: new Set(['\\Seen', '\\Flagged']), envelope: env, internalDate: new Date('2026-12-15T01:00:00Z'), size: 9000, bodyStructure: { type: 'multipart/mixed', childNodes: [{ type: 'text/plain' }, { type: 'application/pdf', disposition: 'attachment', dispositionParameters: { filename: 'a.pdf' } }] } }
  assert.deepEqual(decodeImapSummary(row, 'INBOX', '42'), { folderPath: 'INBOX', uid: 8, uidValidity: '42', subject: '你好\r\n报价', from: [{ name: '李工', address: 'li@example.com' }], to: [{ name: '', address: 'dylan@example.com' }], cc: [], bcc: [], replyTo: [], messageId: '<x@example.com>', inReplyTo: null, references: [], preview: null, date: '2026-12-15T00:00:00.000Z', internalDate: '2026-12-15T01:00:00.000Z', seen: true, flagged: true, hasAttachments: true, size: 9000 })
  const bodyStructure = { type: 'multipart/alternative', childNodes: [{ type: 'text/plain' }, { type: 'text/html', disposition: 'inline' }, { type: 'image/png', disposition: 'inline', id: '<logo@x>' }] }
  assert.equal(decodeImapSummary({ ...row, bodyStructure }, 'INBOX', '42').hasAttachments, true)
  const plain = { ...row, bodyStructure: { type: 'multipart/alternative', childNodes: [{ type: 'text/plain' }, { type: 'text/html' }] } }
  assert.equal(decodeImapSummary(plain, 'INBOX', '42').hasAttachments, false)
  assert.equal(decodeImapSummary({ ...row, bodyStructure: { type: 'image/png', disposition: 'inline' } }, 'INBOX', '42').hasAttachments, true)
  assert.equal(decodeImapSummary({ ...row, bodyStructure: { type: 'text/plain', disposition: 'inline' } }, 'INBOX', '42').hasAttachments, false)
  assert.equal(decodeImapSummary({ ...row, bodyStructure: { type: 'message/rfc822', disposition: 'attachment', childNodes: [{ type: 'text/plain' }] } }, 'INBOX', '42').hasAttachments, true)
  assert.equal(decodeImapSummary({ ...row, bodyStructure: { type: 'application/octet-stream' } }, 'INBOX', '42').hasAttachments, false)
  const cycle: Record<string, unknown> = { type: 'multipart/mixed' }; cycle.childNodes = [cycle]
  const deep = { type: 'multipart/mixed', childNodes: [{ type: 'multipart/mixed', childNodes: Array.from({ length: 20 }, (_, i) => i === 0 ? {} : { type: 'text/plain' }) }] }
  const bad: unknown[] = [null, {}, { ...row, uid: 1.5 }, { ...row, flags: ['\\Seen'] }, { ...row, envelope: null }, { ...row, size: undefined }, { ...row, internalDate: new Date('bad') }, { ...row, envelope: { ...env, subject: 1 } }, { ...row, envelope: { ...env, from: 'bad' } }, { ...row, bodyStructure: undefined }, { ...row, bodyStructure: cycle }, { ...plain, bodyStructure: deep }, { ...plain, bodyStructure: { type: 'multipart/mixed', childNodes: [null] } }, { ...plain, bodyStructure: { type: 'invalid', childNodes: [{ type: 'text/plain' }] } }, { ...plain, bodyStructure: { type: 'multipart/mixed' } }, { ...plain, bodyStructure: { type: 'multipart/mixed', childNodes: 'not-array' } }]
  for (const [i, value] of bad.entries()) assert.throws(() => decodeImapSummary(value, 'INBOX', '42'), (e: unknown) => safe(e), `invalid server row ` + i)
  const manyFlags = new Set(Array.from({ length: 1025 }, (_, i) => '\\Long' + String(i).padStart(120, 'x')))
  const addrRows = Array.from({ length: 1000 }, (_, i) => ({ address: `a${i}@example.com` }))
  assert.equal(decodeImapSummary({ ...row, internalDate: new Date('2026-12-15T01:00:00Z'), envelope: { ...env, from: env.from, to: addrRows, cc: [], bcc: [], replyTo: [] } }, 'INBOX', '42').to?.length, 100)
  assert.throws(() => decodeImapSummary({ ...row, flags: manyFlags }, 'INBOX', '42'))
})

test('IMAP sync fetches only a bounded read-only header window and refuses incomplete snapshots', async t => {
  const base = { seq: 1, flags: new Set<string>(), envelope: { date: new Date('2026-12-15T00:00:00Z') }, internalDate: new Date('2026-12-15T00:00:00Z'), size: 200, bodyStructure: { type: 'text/plain' } }
  const h = harness(t, { mailboxOpen: () => box({ exists: 2 }), fetch: () => rows([{ ...base, seq: 1, uid: 5 }, { ...base, seq: 2, uid: 9 }]) })
  const page = await h.adapter.readSyncPage(account, secrets, 'INBOX', '42', 1, 2)
  assert.equal(page.done, true); assert.equal(page.exists, 2); assert.equal(page.uidValidity, '42'); assert.deepEqual(page.messages.map(m => m.uid), [5, 9])
  assert.deepEqual(h.calls.find(c => c.op === 'fetch')?.args[0], '1:2')
  assert.deepEqual(h.calls.find(c => c.op === 'fetch')?.args[1], { uid: true, flags: true, bodyStructure: true, envelope: true, internalDate: true, size: true })
  assert.deepEqual(h.calls.find(c => c.op === 'fetch')?.args[2], {})
  assert.deepEqual(h.calls.find(c => c.op === 'open')?.args, ['INBOX', { readOnly: true }])
  const older = harness(t, { mailboxOpen: () => box({ exists: 3 }), fetch: () => rows([{ ...base, seq: 2, uid: 6 }, { ...base, seq: 3, uid: 9 }]) })
  const olderPage = await older.adapter.readSyncPage(account, secrets, 'INBOX', '42', 1, 2)
  assert.equal(olderPage.done, false); assert.deepEqual(olderPage.messages.map(m => m.uid), [6, 9])
  assert.deepEqual(older.calls.find(c => c.op === 'fetch')?.args[0], '2:3')
  const empty = harness(t, { mailboxOpen: () => box({ exists: 0 }), fetch: () => { throw new Error('must not fetch') } })
  assert.deepEqual(await empty.adapter.readSyncPage(account, secrets, 'INBOX', '42', 1, 2), { uidValidity: '42', exists: 0, messages: [], done: true })
  assert.equal(empty.calls.some(c => c.op === 'fetch'), false)
  // Sparse UIDs are legal; sequence window bounds the snapshot, not box.exists as UID or the UID input.
  const sparse = await harness(t, { mailboxOpen: () => box({ exists: 1 }), fetch: () => rows([{ ...base, seq: 1, uid: 4294967295 }]) }).adapter.readSyncPage(account, secrets, 'INBOX', '42', 1, 2)
  assert.equal(sparse.done, true); assert.equal(sparse.messages[0]?.uid, 4294967295)
  const badBoxes: unknown[] = [null, box({ path: 'Other', exists: 2 }), box({ uidValidity: 43n, exists: 2 }), box({ uidValidity: 42, exists: 2 }), box({ uidValidity: 0n, exists: 2 }), box({ uidValidity: 42n, exists: undefined }) as unknown]
  for (const b of badBoxes) await assert.rejects(harness(t, { mailboxOpen: () => b }).adapter.readSyncPage(account, secrets, 'INBOX', '42', 1, 2), (e: unknown) => safe(e))
  const pages: unknown[] = [[{ ...base, seq: 1, uid: 5 }], [{ ...base, seq: 1, uid: 5 }, { ...base, seq: 2, uid: 6 }, { ...base, seq: 3, uid: 7 }], [{ ...base, seq: 0, uid: 5 }, { ...base, seq: 2, uid: 6 }], [{ ...base, seq: 1, uid: 5 }, { ...base, seq: 2, uid: 5 }], [{ ...base, seq: 1, uid: 5 }, { ...base, seq: 2, uid: 0 }], [null, { ...base, seq: 2, uid: 6 }], [{ ...base, seq: 1, uid: 5 }, { ...base, seq: 2, uid: 6, envelope: undefined }]]
  for (const values of pages) await assert.rejects(harness(t, { mailboxOpen: () => box({ exists: 2 }), fetch: () => rows(values as unknown[]) }).adapter.readSyncPage(account, secrets, 'INBOX', '42', 1, 2), (e: unknown) => safe(e))
  await assert.rejects(harness(t, { mailboxOpen: () => box({ exists: 2 }), fetch: () => (async function* () { yield { ...base, seq: 1, uid: 5 }; throw new Error('server text secret') })() }).adapter.readSyncPage(account, secrets, 'INBOX', '42', 1, 2), (e: unknown) => safe(e))
  for (const args of [['INBOX', '42', 1, 0], ['INBOX', '42', 1, 501], ['INBOX', '42', 1.5, 2], ['INBOX', '0', 1, 2], ['INBOX', '042', 1, 2], ['bad\u0000path', '42', 1, 2]] as const) {
    const bad = harness(t, {})
    await assert.rejects(bad.adapter.readSyncPage(account, secrets, ...args as [string, string, number, number]), (e: unknown) => safe(e)); assert.equal(bad.passed.length, 0)
  }
  const badList = harness(t, { list: [{ path: 'INBOX', delimiter: '/', flags: new Set(['\\HasNoChildren']) }], status: () => Promise.reject(new Error('secret')) })
  await assert.rejects(badList.adapter.listFolders(account, secrets), (e: unknown) => safe(e))
  assert.deepEqual(badList.calls.map(c => c.op).slice(-2), ['logout', 'close'])
})
