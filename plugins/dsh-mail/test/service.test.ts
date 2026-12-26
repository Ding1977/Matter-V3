import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MailStore, PrivateBlobStore } from '../src/storage/sqlite.ts'
import { MemoryCredentialStore } from '../src/runtime/credentials.ts'
import { MailService } from '../src/service/mail-service.ts'
import { MailError } from '../src/domain/errors.ts'
import type { DeliveryReceipt,  AccountInput, Actor, AccountSecrets, DeliveryJobInternal, HydratedBody } from '../src/domain/types.ts'
import { DeliveryConnectionError, DeliveryUncertainError } from '../src/protocol/delivery-errors.ts'

const user: Actor = { kind: 'user', id: 'dylan' }
const agentA: Actor = { kind: 'agent', id: 'agent-a' }
const agentB: Actor = { kind: 'agent', id: 'agent-b' }
const accountInput: AccountInput = { email: 'dylan@example.com', displayName: 'Dylan', imapHost: 'imap.example.com', imapPort: 993, imapSecure: true, smtpHost: 'smtp.example.com', smtpPort: 465, smtpSecure: true, imapUsername: 'dylan-imap-login', imapPassword: 'secret-imap-password', smtpUsername: 'dylan-smtp-login', smtpPassword: 'secret-smtp-password' }

const called: Array<{ op: string; id: string }> = []
const fakeOps = {
  async test() { return { imap: true, smtp: true } },
  async updateFlags(_account: unknown, _secrets: AccountSecrets, message: { id: string }) { called.push({ op: 'flags', id: message.id }); return true },
  async moveMessage(_account: unknown, _secrets: AccountSecrets, message: { id: string }, dest: string) { called.push({ op: 'move:' + dest, id: message.id }); return dest === 'Archive' ? { uid: 999, uidValidity: '7' } : dest === 'Trash' ? { uid: 1001, uidValidity: '7' } : undefined },
  async hydrate() { throw new Error('hydrate is exercised in protocol tests') },
  async listFolders() { return [] },
  async readSyncPage() { return { uidValidity: '1', exists: 0, messages: [], done: true } },
}
function make(t: test.TestContext, transport?: { deliver(job: DeliveryJobInternal, account: unknown, secrets: AccountSecrets): Promise<DeliveryReceipt> }, now?: () => string, remoteImageFetcher?: (url: string) => Promise<{ contentType: string; bytes: Buffer }>) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-mail-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = new MailStore(join(dir, 'mail.sqlite'))
  t.after(() => store.close())
  const credentials = new MemoryCredentialStore()
  const blobs = new PrivateBlobStore(dir + '/blobs')
  const service = new MailService({ store, credentials, blobs, operations: fakeOps, transport: transport ?? null, ...(now ? { now } : {}), ...(remoteImageFetcher ? { remoteImageFetcher } : {}), mime: { compose(snapshot, _from, domain) { const id = `<job-${snapshot.draftId.slice(0, 8)}@${domain}>`; const raw = Buffer.from(`Message-ID: ${id}\r\nSubject: ${snapshot.subject}\r\n\r\n${snapshot.body}`); return { rfcMessageId: id, raw } } } })
  return { dir, store, credentials, blobs, service }
}
async function withAccount(t: test.TestContext, remoteImageFetcher?: (url: string) => Promise<{ contentType: string; bytes: Buffer }>) {
  const env = make(t, undefined, undefined, remoteImageFetcher)
  const account = await env.service.addAccount(user, accountInput)
  env.service.replaceFolders(account.id, [{ path: 'INBOX', name: '收件箱', delimiter: '/', role: 'inbox', selectable: true }, { path: 'Sent', name: '已发送', delimiter: '/', role: 'sent', selectable: true }, { path: 'Trash', name: '废纸篓', delimiter: '/', role: 'trash', selectable: true }, { path: 'Archive', name: '归档', delimiter: '/', role: 'archive', selectable: true }])
  return { ...env, account }
}
test('new account grants the assistant nothing; user retains access; secrets are not in views', async t => {
  const { service, account } = await withAccount(t)
  assert.deepEqual((await service.listAccounts(user))[0]?.grant, { read: false, draft: false, organize: false, trash: false })
  assert.equal((await service.listAccounts(agentA)).length, 0)
  assert.equal((await service.listAccounts(agentA, { readableOnly: true })).length, 0)
  assert.equal(JSON.stringify(await service.listAccounts(user)).includes('secret-'), false)
  assert.equal(JSON.stringify(account).includes('Password'), false)
  await assert.rejects(service.listFolders(agentA, account.id), (e: unknown) => e instanceof MailError && e.code === 'forbidden')
  assert.equal((await service.listFolders(user, account.id)).length, 4)
  await assert.rejects(service.setGrant(agentA, account.id, { read: true, draft: true, organize: false, trash: false }), (e: unknown) => e instanceof MailError && e.code === 'forbidden')
})

const originalBody = 'Hi Dylan,\n\nPlease review the budget before Friday.\n\nBest,\nLi'
function hydrated(id: string, subject = 'Q4 报价单', from = 'li@example.com', extra: Partial<HydratedBody> = {}): HydratedBody {
  return { subject, from: [{ name: '李工', address: from }], to: [{ name: 'Dylan', address: 'dylan@example.com' }], cc: [], bcc: [], replyTo: [], rfcMessageId: `<${id}@example.com>`, inReplyTo: null, references: [], date: '2026-12-15T08:00:00.000+08:00', bodyText: originalBody, bodyHtml: null, remoteImagesBlocked: 0, attachments: [], ...extra }
}
async function seed(env: Awaited<ReturnType<typeof withAccount>>, uid = 10) {
  env.service.applySyncPage(env.account.id, 'INBOX', '42', [{ folderPath: 'INBOX', uid, uidValidity: '42', subject: 'Q4 报价单', from: [{ name: '李工', address: 'li@example.com' }], to: [{ name: 'Dylan', address: 'dylan@example.com' }], date: '2026-12-15T08:00:00.000+08:00', preview: 'Please review the budget', seen: false, flagged: false, hasAttachments: true }])
  const row = env.store.get<{ id: string }>('SELECT id FROM messages WHERE uid = ?', uid)!
  env.service.storeHydratedBody(row.id, hydrated(String(uid), 'Q4 报价单', 'li@example.com', { bodyHtml: '<p>Hello</p>', remoteImagesBlocked: 2, attachments: [{ filename: 'quote.txt', contentType: 'text/plain', contentDisposition: 'attachment', contentId: null, size: 8, bytes: Buffer.from('10 USD\r\n'), isImage: false }, { filename: 'a.png', contentType: 'image/png', contentDisposition: 'inline', contentId: 'logo@x', size: 4, bytes: Buffer.from([1, 2, 3, 4]), isImage: true }] }))
  return row.id
}

test('attachment file download returns the full cached bytes only with read access', async t => {
  const env = await withAccount(t)
  const id = await seed(env)
  const detail = (await env.service.getMessage(user, id)).message
  const image = detail.attachments.find(a => a.filename === 'a.png')
  const text = detail.attachments.find(a => a.filename === 'quote.txt')
  assert.ok(image && text)
  const preview = await env.service.readAttachment(user, image.id)
  assert.equal(preview.bytes.length, 0, 'binary preview stays empty')
  const file = await env.service.readAttachmentFile(user, image.id)
  assert.equal(file.filename, 'a.png')
  assert.equal(file.contentType, 'image/png')
  assert.equal(file.size, 4)
  assert.deepEqual(file.bytes, Buffer.from([1, 2, 3, 4]))
  assert.equal((await env.service.readAttachmentFile(user, text.id)).bytes.toString(), '10 USD\r\n')
  await assert.rejects(env.service.readAttachmentFile(agentA, image.id), (e: unknown) => e instanceof MailError && e.code === 'forbidden')
  await env.service.clearCache(user, env.account.id)
  await assert.rejects(env.service.readAttachmentFile(user, image.id), (e: unknown) => e instanceof MailError && e.code === 'not_found')
})

test('inline images resolve only from local cached image attachments', async t => {
  const env = await withAccount(t)
  const id = await seed(env)
  const inline = await env.service.readInlineImages(user, id)
  assert.deepEqual(inline.images.map(img => [img.contentId, img.contentType, img.size]), [['logo@x', 'image/png', 4]])
  assert.equal(inline.images[0]?.dataBase64, Buffer.from([1, 2, 3, 4]).toString('base64'))
  await assert.rejects(env.service.readInlineImages(agentA, id), (e: unknown) => e instanceof MailError && e.code === 'forbidden')
  await env.service.clearCache(user, env.account.id)
  assert.deepEqual((await env.service.readInlineImages(user, id)).images, [])
})

test('remote images require policy, cached-message reference and a safe image response', async t => {
  let calls = 0
  const env = await withAccount(t, async url => {
    calls += 1
    if (url.endsWith('.svg')) return { contentType: 'image/svg+xml', bytes: Buffer.from('<svg/>') }
    return { contentType: 'image/png', bytes: Buffer.from([9, 8, 7]) }
  })
  const id = await seed(env)
  env.service.storeHydratedBody(id, hydrated('10', 'Q4 报价单', 'li@example.com', {
    bodyHtml: '<p>Hello</p><img data-blocked-src="https://img.example/a.png" alt="a" data-dsh-mail-blocked="image"><img data-blocked-src="https://img.example/b.svg" alt="b" data-dsh-mail-blocked="image">',
    remoteImagesBlocked: 2,
  }))
  await assert.rejects(env.service.fetchRemoteImage(user, id, 'https://img.example/a.png'), (e: unknown) => e instanceof MailError && e.code === 'forbidden')
  await assert.rejects(env.service.setSettings(user, { remoteImagePolicy: 'ask' as never }), (e: unknown) => e instanceof MailError && e.code === 'invalid_request')
  await env.service.setSettings(user, { remoteImagePolicy: 'allow' })
  await assert.rejects(env.service.fetchRemoteImage(user, id, 'https://img.example/other.png'), (e: unknown) => e instanceof MailError && e.code === 'invalid_request')
  await assert.rejects(env.service.fetchRemoteImage(agentA, id, 'https://img.example/a.png'), (e: unknown) => e instanceof MailError && e.code === 'forbidden')
  const image = await env.service.fetchRemoteImage(user, id, 'https://img.example/a.png')
  assert.equal(image.contentType, 'image/png')
  assert.deepEqual(image.bytes, Buffer.from([9, 8, 7]))
  await assert.rejects(env.service.fetchRemoteImage(user, id, 'https://img.example/b.svg'), (e: unknown) => e instanceof MailError && e.code === 'invalid_request')
  assert.equal(calls, 2)
  assert.equal((await env.service.getSettings(user)).remoteImagePolicy, 'allow')
})

test('grants are per-account and per-action; user is never limited by assistant grants', async t => {
  const env = await withAccount(t)
  const id = await seed(env)
  const args = { messageIds: [id], seen: true }
  await assert.rejects(env.service.updateMessages(agentA, args), (e: unknown) => e instanceof MailError && e.code === 'forbidden')
  await env.service.setGrant(user, env.account.id, { read: true, draft: true, organize: false, trash: false })
  const allowed = await env.service.listAccounts(agentA, { readableOnly: true })
  assert.equal(allowed.length, 1); assert.equal(allowed[0]?.allowed, true)
  assert.equal((await env.service.getMessage(agentA, id)).message.bodyText, originalBody)
  await assert.rejects(env.service.updateMessages(agentA, args), (e: unknown) => e instanceof MailError && e.code === 'forbidden')
  await assert.rejects(env.service.trashMessages(agentA, { messageIds: [id] }), (e: unknown) => e instanceof MailError && e.code === 'forbidden')
  assert.equal((await env.service.updateMessages(user, args)).messages[0]?.seen, true)
  await env.service.setGrant(user, env.account.id, { read: true, draft: true, organize: true, trash: false })
  // Explicitly granted trash works without organize; ordinary moves to the same folder remain forbidden.
  await env.service.setGrant(user, env.account.id, { read: true, draft: true, organize: false, trash: true })
  const folders = await env.service.listFolders(user, env.account.id); const trashFolder = folders.find(f => f.role === 'trash')!
  // Organize alone never permits an agent to move something into Trash via the generic update.
  await env.service.setGrant(user, env.account.id, { read: true, draft: true, organize: true, trash: false })
  await assert.rejects(env.service.updateMessages(agentA, { messageIds: [id], moveToFolderId: trashFolder.id }), (e: unknown) => e instanceof MailError && e.code === 'forbidden')
  // Explicit trash permission is enough for the trash action. The confirmed destination id and validity are cached.
  await env.service.setGrant(user, env.account.id, { read: true, draft: true, organize: false, trash: true })
  const trashed = await env.service.trashMessages(agentA, { messageIds: [id] })
  assert.ok(called.some(c => c.op === 'move:Trash' && c.id === id))
  assert.equal(trashed.messages[0]?.folderId, trashFolder.id); assert.equal(trashed.messages[0]?.uid, 1001)
  assert.equal((await env.service.getMessage(user, id)).message.folderPath, 'Trash')
  await assert.rejects(env.service.setGrant(user, env.account.id, { read: false, draft: true, organize: true, trash: false }), (e: unknown) => e instanceof MailError && e.code === 'invalid_request')
})

test('text search, time filters and cursor pagination are bounded and stable', async t => {
  const env = await withAccount(t)
  env.service.applySyncPage(env.account.id, 'INBOX', '42', Array.from({ length: 55 }, (_, i) => ({ folderPath: 'INBOX', uid: i + 1, uidValidity: '42', subject: i === 7 ? 'Unique Invoice' : `Mail ${i}`, from: [{ name: '', address: i === 7 ? 'finance@example.org' : 'x@example.com' }], date: new Date(Date.UTC(2026, 11, 1, 0, i)).toISOString(), preview: i === 7 ? 'payment code' : 'hello', seen: i % 2 === 0 })))
  const first = await env.service.listMessages(user, { accountId: env.account.id, limit: 20 })
  assert.equal(first.items.length, 20); assert.ok(first.nextCursor)
  const second = await env.service.listMessages(user, { accountId: env.account.id, limit: 20, cursor: first.nextCursor })
  assert.equal(second.items.length, 20)
  assert.equal(new Set([...first.items, ...second.items].map(m => m.id)).size, 40)
  const found = await env.service.searchMessages(user, { accountId: env.account.id, text: 'unique invoice', from: 'FINANCE' })
  assert.equal(found.items.length, 1); assert.equal(found.items[0]?.subject, 'Unique Invoice')
  assert.equal(found.items[0]?.folderPath, 'INBOX')
  assert.equal((await env.service.searchMessages(user, { accountId: env.account.id, unread: true })).items.length, 27)
  // Both date bounds are inclusive.
  assert.equal((await env.service.searchMessages(user, { accountId: env.account.id, before: '2026-12-02T00:00:00Z', after: '2026-12-01T00:00:00Z' })).items.length, 30)
  assert.equal((await env.service.searchMessages(user, { accountId: env.account.id, text: '%' })).items.length, 0)
  await assert.rejects(env.service.listMessages(agentA, { accountId: env.account.id }), (e: unknown) => e instanceof MailError && e.code === 'forbidden')
})

test('draft idempotency, optimistic locking, latest version, reply headers and agent isolation', async t => {
  const env = await withAccount(t)
  const msgId = await seed(env)
  await env.service.setGrant(user, env.account.id, { read: true, draft: true, organize: false, trash: false })
  const input = { accountId: env.account.id, kind: 'new' as const, to: ['Bob <Bob@Example.com>'], subject: '你好', body: '第一行\n第二行', requestId: 'req-0001' }
  const draft = await env.service.createDraft(agentA, input)
  assert.equal(draft.revision, 1); assert.equal(draft.createdBy, 'agent'); assert.equal(draft.from.address, 'dylan@example.com')
  assert.equal((await env.service.createDraft(agentA, input)).id, draft.id)
  await env.service.setGrant(user, env.account.id, { read: true, draft: true, organize: false, trash: false })
  const fromB = await env.service.createDraft(agentB, input)
  assert.notEqual(fromB.id, draft.id, 'request ids are scoped per actor')
  assert.equal(fromB.from.address, 'dylan@example.com')
  await assert.rejects(env.service.getDraft(agentA, fromB.id), (e: unknown) => e instanceof MailError && e.code === 'forbidden')
  await assert.rejects(env.service.updateDraft(agentA, { draftId: fromB.id, expectedRevision: 1, body: 'cross-agent overwrite' }), (e: unknown) => e instanceof MailError && e.code === 'forbidden')
  await env.service.setGrant(user, env.account.id, { read: true, draft: false, organize: false, trash: false })
  await assert.rejects(env.service.createDraft(agentA, input), (e: unknown) => e instanceof MailError && e.code === 'forbidden')
  await env.service.setGrant(user, env.account.id, { read: true, draft: true, organize: false, trash: false })
  await assert.rejects(env.service.createDraft(agentA, { ...input, subject: 'different' }), (e: unknown) => e instanceof MailError && e.code === 'revision_conflict')
  const updated = await env.service.updateDraft(agentA, { draftId: draft.id, expectedRevision: 1, body: 'new body', requestId: 'u1' })
  assert.equal(updated.revision, 2)
  assert.equal((await env.service.updateDraft(agentA, { draftId: draft.id, expectedRevision: 1, body: 'new body', requestId: 'u1' })).revision, 2)
  // B does not see A's draft, while A can still update its own.
  const staleUpdate = await env.service.updateDraft(agentA, { draftId: draft.id, expectedRevision: 1, body: 'overwrite' }).catch((e: unknown) => e)
  assert.ok(staleUpdate instanceof MailError); assert.equal(staleUpdate.code, 'revision_conflict'); assert.equal((staleUpdate.detail as { revision: number }).revision, 2)
  await assert.rejects(env.service.updateDraft(agentB, { draftId: draft.id, expectedRevision: 2, body: 'other agent' }), (e: unknown) => e instanceof MailError && e.code === 'forbidden')
  await assert.rejects(env.service.getDraft(agentB, draft.id), (e: unknown) => e instanceof MailError && e.code === 'forbidden')
  // Once the human materially edits an agent draft, it becomes owner-authored: the assistant can no longer silently overwrite or send it.
  const revisedByUser = await env.service.updateDraft(user, { draftId: draft.id, expectedRevision: 2, subject: '用户改过' })
  assert.equal(revisedByUser.revision, 3)
  await assert.rejects(env.service.updateDraft(agentA, { draftId: draft.id, expectedRevision: 3, body: 'stomp' }), (e: unknown) => e instanceof MailError && e.code === 'forbidden')
  await assert.rejects(env.service.getDraft(agentA, draft.id), (e: unknown) => e instanceof MailError && e.code === 'forbidden')
  // Reply recipients and threading come from the real source, not caller-supplied values.
  const reply = await env.service.createDraft(agentA, { accountId: env.account.id, kind: 'reply_all', sourceMessageId: msgId, body: '收到', requestId: 'reply-1' })
  assert.deepEqual(reply.to, [{ name: '李工', address: 'li@example.com' }])
  assert.equal(reply.inReplyTo, '<10@example.com>')
  assert.deepEqual(reply.references, ['<10@example.com>'])
  assert.equal(reply.subject, 'Re: Q4 报价单')
  assert.ok(reply.body.includes('> Hi Dylan,'))
  assert.ok(!reply.body.includes('annotation'))
  const fw = await env.service.createDraft(agentA, { accountId: env.account.id, kind: 'forward', sourceMessageId: msgId, to: ['c@example.net'], body: 'FYI', requestId: 'fw-1' })
  assert.equal(fw.inReplyTo, null); assert.ok(fw.subject.startsWith('Fwd:')); assert.ok(fw.body.includes('quote.txt'))
  // Another account's source cannot be used.
  const other = await env.service.addAccount(user, { ...accountInput, email: 'second@example.com' })
  await env.service.setGrant(user, other.id, { read: true, draft: true, organize: false, trash: false })
  await assert.rejects(env.service.createDraft(agentA, { accountId: other.id, kind: 'reply', sourceMessageId: msgId, requestId: 'reply-bad' }), (e: unknown) => e instanceof MailError && e.code === 'invalid_request')
})

test('annotations never modify the original or another actor; anchors must match source', async t => {
  const env = await withAccount(t)
  const id = await seed(env)
  await env.service.setGrant(user, env.account.id, { read: true, draft: false, organize: false, trash: false })
  const quote = 'budget'
  const start = originalBody.indexOf(quote)
  const a = await env.service.addAnnotation(agentA, { messageId: id, kind: 'todo', body: '确认预算', anchor: { type: 'selection', start, end: start + quote.length, quote } }, 'ann-1')
  assert.equal(a.actorId, 'agent-a')
  assert.equal((await env.service.addAnnotation(agentA, { messageId: id, kind: 'todo', body: '确认预算', anchor: { type: 'selection', start, end: start + quote.length, quote } }, 'ann-1')).id, a.id)
  await assert.rejects(env.service.addAnnotation(agentA, { messageId: id, kind: 'note', body: 'x', anchor: { type: 'selection', start, end: start + 4, quote: 'bud' } }), (e: unknown) => e instanceof MailError && e.code === 'revision_conflict')
  const mine = await env.service.addAnnotation(user, { messageId: id, kind: 'note', body: '我的批注', anchor: { type: 'message' } })
  await assert.rejects(env.service.setAnnotationStatus(agentA, mine.id, 'resolved'), (e: unknown) => e instanceof MailError && e.code === 'forbidden')
  await assert.rejects(env.service.setAnnotationStatus(agentB, a.id, 'resolved'), (e: unknown) => e instanceof MailError && e.code === 'forbidden')
  assert.equal((await env.service.setAnnotationStatus(agentA, a.id, 'resolved')).status, 'resolved')
  assert.equal((await env.service.setAnnotationStatus(agentA, a.id, 'open')).status, 'open')
  assert.equal((await env.service.listAnnotations(user, id)).length, 2)
  assert.equal((await env.service.getMessage(user, id)).message.bodyText, originalBody)
  await env.service.setGrant(user, env.account.id, { read: false, draft: false, organize: false, trash: false })
  await assert.rejects(env.service.addAnnotation(agentA, { messageId: id, kind: 'note', body: 'x', anchor: { type: 'message' } }), (e: unknown) => e instanceof MailError && e.code === 'forbidden')
})


test('send requires owner confirmation with matching revision/digest, then freezes one raw message', async t => {
  const sent: Array<{ raw: string; job: string; recipients: string[] }> = []
  let calls = 0
  const env = make(t, { async deliver(job) { calls += 1; sent.push({ raw: job.raw.toString(), job: job.id, recipients: [...job.recipients] }); return { accepted: [...job.recipients], rejected: [] } } })
  const account = await env.service.addAccount(user, accountInput)
  await env.service.setGrant(user, account.id, { read: true, draft: true, organize: false, trash: false })
  const draft = await env.service.createDraft(agentA, { accountId: account.id, kind: 'new', to: ['Bob <bob@example.net>'], cc: [{ name: 'Carol', address: 'carol@example.net' }], bcc: ['secret-bcc@example.net'], subject: '计划', body: '正文', requestId: 'd1' })
  const req = await env.service.requestSend(agentA, draft.id, 1)
  assert.equal(req.status, 'pending'); assert.equal(req.jobId, null); assert.equal(calls, 0)
  // Request is idempotent per actor; an agent cannot confirm its own request.
  const again = await env.service.requestSend(agentA, draft.id, 1, 'req-send-1')
  // A second explicit request replaces the earlier pending review; replays of the same request id return the same review.
  assert.notEqual(again.id, req.id)
  assert.equal((await env.service.getSendRequest(user, req.id)).status, 'superseded')
  assert.equal((await env.service.requestSend(agentA, draft.id, 1, 'req-send-1')).id, again.id)
  await assert.rejects(env.service.confirmSend(agentA, again.id, 1, again.digest), (e: unknown) => e instanceof MailError && e.code === 'forbidden')
  // Digest or revision mismatch must not create a job.
  await assert.rejects(env.service.confirmSend(user, req.id, 1, 'deadbeef'), (e: unknown) => e instanceof MailError && e.code === 'revision_conflict')
  await assert.rejects(env.service.confirmSend(user, req.id, 2, req.digest), (e: unknown) => e instanceof MailError && e.code === 'revision_conflict')
  assert.equal(env.store.get<{ n: number }>('SELECT count(*) AS n FROM delivery_jobs')?.n, 0)
  // Editing after request supersedes it and increments revision.
  const edited = await env.service.updateDraft(agentA, { draftId: draft.id, expectedRevision: 1, body: '正文第二版' })
  assert.equal(edited.revision, 2)
  assert.equal((await env.service.getSendRequest(user, req.id)).status, 'superseded')
  await assert.rejects(env.service.confirmSend(user, req.id, 1, req.digest), (e: unknown) => e instanceof MailError && e.code === 'revision_conflict')
  // Requesting again supersedes nothing else and freezes the new snapshot.
  const req2 = await env.service.requestSend(agentA, draft.id, 2)
  assert.notEqual(req2.digest, req.digest); assert.notEqual(req2.id, req.id)
  const confirmed = await env.service.confirmSend(user, req2.id, 2, req2.digest)
  assert.equal(confirmed.status, 'confirmed'); assert.ok(confirmed.jobId)
  assert.deepEqual(confirmed.snapshot.to, [{ name: 'Bob', address: 'bob@example.net' }]); assert.equal(confirmed.snapshot.cc[0]?.address, 'carol@example.net')
  // Confirming the same request again returns the same job without a second one.
  assert.equal((await env.service.confirmSend(user, req2.id, 2, req2.digest)).jobId, confirmed.jobId)
  assert.equal(env.store.get<{ n: number }>('SELECT count(*) AS n FROM delivery_jobs')?.n, 1)
  await assert.rejects(env.service.updateDraft(user, { draftId: draft.id, expectedRevision: 2, body: 'late edit' }), (e: unknown) => e instanceof MailError && e.code === 'revision_conflict')
  await assert.rejects(env.service.requestSend(agentA, draft.id, 2), (e: unknown) => e instanceof MailError && e.code === 'revision_conflict')
  // Delivery uses the frozen raw MIME and envelope recipients (To+Cc+Bcc), then marks sent once.
  const jobs = await env.service.deliverQueue(user, 5)
  assert.equal(jobs.length, 1); assert.equal(jobs[0]?.status, 'sent'); assert.equal(calls, 1)
  assert.equal(sent[0]?.job, confirmed.jobId)
  assert.deepEqual(sent[0]?.recipients.sort(), ['bob@example.net', 'carol@example.net', 'secret-bcc@example.net'])
  assert.ok(sent[0]?.raw.includes('正文第二版'))
  assert.equal((await env.service.deliverJob(confirmed.jobId as string)).status, 'sent'); assert.equal(calls, 1)
  assert.equal((await env.service.getSendRequest(user, req2.id)).status, 'sent')
  assert.equal((await env.service.getDraft(user, draft.id)).state, 'sent')
  const job = await env.service.getDeliveryJob(user, confirmed.jobId as string)
  assert.equal('raw' in job, false, 'public job metadata never exposes raw MIME')
  // Audit ledger contains no body or secrets.
  const ledger = JSON.stringify(await env.service.getOperations(user, 0, 100)) + JSON.stringify(await env.service.getChanges(user, 0, 200))
  for (const secret of ['正文第二版', 'secret-bcc', 'secret-imap-password', 'secret-smtp-password', 'secret-smtp-login']) assert.equal(ledger.includes(secret), false, `ledger leaked ${secret}`)
  // Agent ledger only shows its own operations; user ledger covers sync and other actors.
  const agentLedger = await env.service.getOperations(agentA, 0, 100)
  assert.ok(agentLedger.items.every(o => o.actorKind === 'agent' && o.actorId === agentA.id)); assert.ok(agentLedger.items.length > 0)
  await assert.rejects(env.service.getChanges(agentA), (e: unknown) => e instanceof MailError && e.code === 'forbidden')
})

test('delivery failures: proven pre-acceptance failure retries same job/raw; uncertain outcome never resends', async t => {
  const raws: Buffer[] = []
  const modes: Array<'reject-auth' | 'uncertain' | 'timeout' | 'ok'> = []
  const env = make(t, { async deliver(job) {
    raws.push(Buffer.from(job.raw))
    const mode = modes.shift()
    if (mode === 'reject-auth') throw new DeliveryConnectionError('authentication', '535 auth')
    if (mode === 'uncertain' || mode === 'timeout') throw new DeliveryUncertainError()
    return { accepted: [...job.recipients], rejected: [] }
  } })
  const account = await env.service.addAccount(user, accountInput)
  const draft = await env.service.createDraft(user, { accountId: account.id, kind: 'new', to: ['bob@example.net'], subject: '重试测试', body: 'fixed', requestId: 'fd1' })
  const req = await env.service.requestSend(user, draft.id, 1)
  const confirmed = await env.service.confirmSend(user, req.id, 1, req.digest)
  const jobId = confirmed.jobId as string
  modes.push('reject-auth')
  const failed = await env.service.deliverJob(jobId)
  assert.equal(failed.status, 'failed'); assert.equal(failed.attempts, 1)
  assert.ok(failed.lastError); assert.equal(failed.lastError?.includes('535'), false, 'raw SMTP reply is not persisted')
  // A failed retry reuses the exact frozen raw bytes and increments attempts.
  modes.push('ok')
  const done = await env.service.deliverJob(jobId)
  assert.equal(done.status, 'sent'); assert.equal(done.attempts, 2); assert.equal(raws.length, 2); assert.deepEqual(raws[0], raws[1]); assert.equal(env.store.get<{ n: number }>('SELECT count(*) AS n FROM delivery_jobs')?.n, 1)
  // Second message: uncertain outcome stays unknown even for automatic queue drains and manual deliverJob.
  const d2 = await env.service.createDraft(user, { accountId: account.id, kind: 'new', to: ['bob@example.net'], subject: 'unknown', body: 'x', requestId: 'fd2' })
  const r2 = await env.service.requestSend(user, d2.id, 1); const c2 = await env.service.confirmSend(user, r2.id, 1, r2.digest)
  modes.push('uncertain')
  const unk = await env.service.deliverJob(c2.jobId as string)
  assert.equal(unk.status, 'unknown'); assert.equal(raws.length, 3)
  assert.equal((await env.service.deliverJob(c2.jobId as string)).status, 'unknown'); assert.equal(raws.length, 3)
  assert.equal((await env.service.getSendRequest(user, r2.id)).status, 'unknown')
  // Account removal is blocked while outcome is uncertain.
  await assert.rejects(env.service.removeAccount(user, account.id, true), (e: unknown) => e instanceof MailError && e.code === 'needs_user_confirmation')
  await assert.rejects(env.service.resolveUnknownDelivery(agentA, c2.jobId as string, 'sent'), (e: unknown) => e instanceof MailError && e.code === 'forbidden')
  // Human reconciles as sent after checking Sent; it never resends.
  const reconciled = await env.service.resolveUnknownDelivery(user, c2.jobId as string, 'sent')
  assert.equal(reconciled.status, 'sent'); assert.equal(raws.length, 3); assert.equal((await env.service.getDraft(user, d2.id)).state, 'sent')
  assert.equal((await env.service.resolveUnknownDelivery(user, c2.jobId as string, 'sent')).status, 'sent')
  // Third: ETIMEDOUT after DATA is classified uncertain (conservative), not retryable.
  const d3 = await env.service.createDraft(user, { accountId: account.id, kind: 'new', to: ['bob@example.net'], subject: 'timeout', requestId: 'fd3' })
  const r3 = await env.service.requestSend(user, d3.id, 1); const c3 = await env.service.confirmSend(user, r3.id, 1, r3.digest)
  modes.push('timeout')
  const timedOut = await env.service.deliverJob(c3.jobId as string)
  assert.equal(timedOut.status, 'unknown'); assert.equal(await env.service.declineSend(user, r3.id).then(r => r.status), 'unknown')
  // Recovery after restart: a job left in `sending` is reported unknown, never resent.
  env.store.run("UPDATE delivery_jobs SET status = 'sending' WHERE id = ?", c3.jobId)
  const afterRestart = await env.service.deliverJob(c3.jobId as string)
  assert.equal(afterRestart.status, 'unknown'); assert.equal(raws.length, 4)
})

test('attachments are content-addressed at request time and edits supersede pending reviews', async t => {
  const env = await withAccount(t)
  const draft = await env.service.createDraft(user, { accountId: env.account.id, kind: 'new', to: ['bob@example.net'], subject: '附件', requestId: 'at-1' })
  const withFile = await env.service.addDraftAttachment(user, draft.id, 1, '../report.txt', 'text/plain', Buffer.from('hello attachment'))
  assert.equal(withFile.revision, 2); assert.equal(withFile.attachments.length, 1)
  const pending = await env.service.requestSend(user, draft.id, 2)
  const digestBefore = pending.digest
  const second = await env.service.addDraftAttachment(user, draft.id, 2, 'logo.png', 'image/png', Buffer.from([137, 80, 78, 71]))
  assert.equal(second.revision, 3); assert.equal((await env.service.getSendRequest(user, pending.id)).status, 'superseded')
  const next = await env.service.requestSend(user, draft.id, 3)
  assert.notEqual(next.digest, digestBefore); assert.equal(next.snapshot.attachments.length, 2)
  assert.ok(next.snapshot.attachments.every(a => a.sha256.length === 64 && a.downloaded === true))
  const firstAtt = second.attachments[0] as { id: string; filename: string }
  assert.equal(firstAtt.filename.includes('/'), false, 'unsafe filename separators are sanitized')
  const req = await env.service.confirmSend(user, next.id, 3, next.digest)
  assert.ok(req.jobId)
  // User can still inspect attachment bytes before send completes; cache clearing must not delete draft files.
  assert.equal((await env.service.clearCache(user, env.account.id)).bodies, 0)
  assert.equal((await env.service.getDraft(user, draft.id)).attachments.length, 2)
})

test('account removal requires explicit confirmation, deletes credentials and cascades local data; failed credential delete keeps records', async t => {
  const env = await withAccount(t)
  const id = await seed(env)
  const draft = await env.service.createDraft(user, { accountId: env.account.id, kind: 'new', to: ['bob@example.net'], requestId: 'rem-1' })
  const annotated = await env.service.addAnnotation(user, { messageId: id, kind: 'summary', body: '摘要', anchor: { type: 'message' } })
  await assert.rejects(env.service.removeAccount(agentA, env.account.id, true), (e: unknown) => e instanceof MailError && e.code === 'forbidden')
  await assert.rejects(env.service.removeAccount(user, env.account.id, false), (e: unknown) => e instanceof MailError && e.code === 'needs_user_confirmation')
  // Clearing the cache drops hydrated bodies and attachments but keeps messages, annotations and drafts.
  const cleared = await env.service.clearCache(user, env.account.id)
  assert.equal(cleared.bodies, 1); assert.equal(cleared.attachments, 2)
  const detail = (await env.service.getMessage(user, id)).message
  assert.equal(detail.bodyText, null); assert.equal(detail.attachments.length, 0)
  assert.equal((await env.service.listAnnotations(user, id))[0]?.id, annotated.id)
  assert.equal((await env.service.getDraft(user, draft.id)).id, draft.id)
  env.service.storeHydratedBody(id, hydrated('10'))
  // Failed external deletion leaves local rows untouched.
  const originalDelete = env.credentials.delete.bind(env.credentials)
  env.credentials.delete = async () => { throw new MailError('capability_unavailable', 'keyring unavailable') }
  await assert.rejects(env.service.removeAccount(user, env.account.id, true), (e: unknown) => e instanceof MailError && e.code === 'capability_unavailable')
  assert.ok(env.store.get('SELECT id FROM accounts WHERE id = ?', env.account.id)); assert.ok(env.store.get('SELECT id FROM drafts WHERE id = ?', draft.id))
  env.credentials.delete = originalDelete
  const removed = await env.service.removeAccount(user, env.account.id, true)
  assert.equal(removed.removed, env.account.id)
  for (const table of ['accounts', 'grants', 'folders', 'messages', 'bodies', 'attachments', 'drafts', 'draft_attachments', 'annotations', 'send_requests', 'delivery_jobs']) assert.equal(env.store.get<{ n: number }>(`SELECT count(*) AS n FROM ${table}`)?.n, 0, `${table} should be empty after cascade`)
  assert.equal(await env.credentials.get(env.account.id).then(() => false, () => true), true)
  assert.equal((await env.service.listAccounts(user)).length, 0)
})
