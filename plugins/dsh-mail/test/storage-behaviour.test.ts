/**
 * Behaviour baseline for the storage split.
 *
 * These cases observe only what the service promises, never how a statement is
 * written, so moving SQL out of the service must keep them green. Each one pins a
 * path the migration touches: account lifecycle, folder replacement, message
 * state, draft revisions, send confirmation and the operation log.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MailStore, PrivateBlobStore } from '../src/storage/sqlite.ts'
import { MemoryCredentialStore } from '../src/runtime/credentials.ts'
import { MailService } from '../src/service/mail-service.ts'
import { MailError } from '../src/domain/errors.ts'
import type { AccountInput, Actor, HydratedBody } from '../src/domain/types.ts'

const user: Actor = { kind: 'user', id: 'dylan' }
const agent: Actor = { kind: 'agent', id: 'agent-a' }
const accountInput: AccountInput = {
  email: 'dylan@example.com', displayName: 'Dylan',
  imapHost: 'imap.example.com', imapPort: 993, imapSecure: true,
  smtpHost: 'smtp.example.com', smtpPort: 465, smtpSecure: true,
  imapUsername: 'dylan', imapPassword: 'secret-imap',
  smtpUsername: 'dylan', smtpPassword: 'secret-smtp',
}

const fakeOps = {
  async test() { return { imap: true, smtp: true } },
  async updateFlags() { return true },
  async moveMessage() { return true },
  async hydrate() { throw new Error('hydrate is exercised in protocol tests') },
  async listFolders() { return [] },
  async readSyncPage() { return { uidValidity: '1', exists: 0, messages: [], done: true } },
}

function make(t: test.TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-mail-store-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = new MailStore(join(dir, 'mail.sqlite'))
  t.after(() => store.close())
  const credentials = new MemoryCredentialStore()
  const blobs = new PrivateBlobStore(dir + '/blobs')
  const service = new MailService({
    store, credentials, blobs, operations: fakeOps, transport: null,
    mime: {
      compose(snapshot: { draftId: string; subject: string; body: string }, _from: unknown, domain: string) {
        const id = `<job-${snapshot.draftId.slice(0, 8)}@${domain}>`
        return { rfcMessageId: id, raw: Buffer.from(`Message-ID: ${id}\r\nSubject: ${snapshot.subject}\r\n\r\n${snapshot.body}`) }
      },
    },
  } as never)
  return { dir, store, credentials, blobs, service }
}

async function withAccount(t: test.TestContext) {
  const env = make(t)
  const account = await env.service.addAccount(user, accountInput)
  env.service.replaceFolders(account.id, [
    { path: 'INBOX', name: '收件箱', delimiter: '/', role: 'inbox', selectable: true },
    { path: 'Sent', name: '已发送', delimiter: '/', role: 'sent', selectable: true },
  ])
  return { ...env, account }
}

function hydrated(uid: string, subject = 'Q4 报价单'): HydratedBody {
  return {
    subject, from: [{ name: '李工', address: 'li@example.com' }],
    to: [{ name: 'Dylan', address: 'dylan@example.com' }], cc: [], bcc: [], replyTo: [],
    rfcMessageId: `<${uid}@example.com>`, inReplyTo: null, references: [],
    date: '2026-12-17T02:00:00.000Z',
    bodyText: 'Please review the budget.', bodyHtml: null,
    remoteImagesBlocked: 0, attachments: [],
  } as HydratedBody
}

async function seed(env: Awaited<ReturnType<typeof withAccount>>, uid = 10) {
  env.service.applySyncPage(env.account.id, 'INBOX', '42', [{
    folderPath: 'INBOX', uid, uidValidity: '42', subject: 'Q4 报价单',
    from: [{ name: '李工', address: 'li@example.com' }],
    to: [{ name: 'Dylan', address: 'dylan@example.com' }],
    cc: [], date: '2026-12-17T02:00:00.000Z', size: 1024, flags: [], hasAttachments: false,
  }] as never)
  const row = env.store.get<{ id: string }>('SELECT id FROM messages WHERE uid = ?', uid)!
  env.service.storeHydratedBody(row.id, hydrated(String(uid)))
  return row.id
}

test('account writes: each add is its own row and removal cascades local rows', async t => {
  const { service, account, store } = await withAccount(t)
  const second = await service.addAccount(user, { ...accountInput, email: 'other@example.com' })
  assert.notEqual(second.id, account.id, 'adding a mailbox creates its own account row')
  assert.equal(store.get<{ n: number }>('SELECT count(*) AS n FROM accounts')?.n, 2)
  assert.equal(store.get<{ n: number }>('SELECT count(*) AS n FROM grants')?.n, 2, 'each account gets its own grant row')

  await service.removeAccount(user, account.id, true)
  assert.equal(store.get<{ n: number }>('SELECT count(*) AS n FROM accounts')?.n, 1)
  assert.equal(store.get<{ n: number }>('SELECT count(*) AS n FROM grants WHERE account_id = ?', account.id)?.n, 0)

  await service.removeAccount(user, second.id, true)
  assert.equal(store.get<{ n: number }>('SELECT count(*) AS n FROM accounts')?.n, 0)
  assert.equal(store.get<{ n: number }>('SELECT count(*) AS n FROM folders')?.n, 0)
  assert.equal(store.get<{ n: number }>('SELECT count(*) AS n FROM grants')?.n, 0)
})

test('folder replacement upserts by path and leaves unlisted folders in place', async t => {
  const { service, account, store } = await withAccount(t)
  service.replaceFolders(account.id, [
    { path: 'INBOX', name: '收件箱（新）', delimiter: '/', role: 'inbox', selectable: true },
    { path: 'Archive', name: '归档', delimiter: '/', role: 'archive', selectable: true },
  ])
  const rows = store.all<{ path: string; name: string }>('SELECT path, name FROM folders WHERE account_id = ? ORDER BY path', account.id)
  assert.deepEqual(rows.map(r => r.path), ['Archive', 'INBOX', 'Sent'], 'a path absent from the page keeps its existing row')
  assert.equal(rows.find(r => r.path === 'INBOX')?.name, '收件箱（新）', 'the same path updates in place')
})

test('message sync keeps one row per uid and refreshes mutable state', async t => {
  const { service, account, store } = await withAccount(t)
  const id = await seed({ service, account, store, credentials: new MemoryCredentialStore(), blobs: null, dir: '' } as never)
  const page = (seen: boolean) => ([{
    folderPath: 'INBOX', uid: 10, uidValidity: '42', subject: 'Q4 报价单',
    from: [{ name: '李工', address: 'li@example.com' }],
    to: [{ name: 'Dylan', address: 'dylan@example.com' }],
    cc: [], date: '2026-12-17T02:00:00.000Z', size: 1024,
    seen, flagged: false, hasAttachments: false,
  }] as never)
  service.applySyncPage(account.id, 'INBOX', '42', page(true))
  const rows = store.all<{ id: string; seen: number; present: number }>('SELECT id, seen, present FROM messages')
  assert.equal(rows.length, 1, 'a second sync page does not duplicate the message')
  assert.equal(rows[0]?.id, id, 'the existing row is reused rather than re-inserted')
  assert.equal(rows[0]?.seen, 1, 'server flags update the stored row')

  const reset = service.applySyncPage(account.id, 'INBOX', '43', page(false))
  assert.equal(reset.reset, true, 'a new uidValidity resets the folder')
  const afterReset = store.all<{ present: number }>('SELECT present FROM messages')
  assert.equal(afterReset.filter(r => r.present === 1).length, 1, 'old rows are archived, not deleted')
  assert.equal(afterReset.filter(r => r.present === 0).length, 1)
})

test('draft revisions reject a stale write and keep the stored body', async t => {
  const { service, account, store } = await withAccount(t)
  const draft = await service.createDraft(user, {
    accountId: account.id, kind: 'new', to: ['li@example.com'], cc: [], bcc: [],
    subject: '预算', body: 'first', requestId: 'req-draft-1',
  } as never)
  const updated = await service.updateDraft(user, {
    draftId: draft.id, expectedRevision: draft.revision,
    subject: '预算（改）', body: 'second', requestId: 'req-draft-2',
  } as never)
  assert.equal(updated.revision, draft.revision + 1)
  await assert.rejects(
    service.updateDraft(user, {
      draftId: draft.id, expectedRevision: draft.revision,
      subject: '过期写入', body: 'stale', requestId: 'req-draft-3',
    } as never),
    (e: unknown) => e instanceof MailError && e.code === 'revision_conflict',
  )
  const row = store.get<{ subject: string; body: string; revision: number }>(
    'SELECT subject, body, revision FROM drafts WHERE id = ?', draft.id)
  assert.equal(row?.subject, '预算（改）', 'the rejected write leaves the accepted body')
  assert.equal(row?.body, 'second')
})

test('draft create is idempotent per request id', async t => {
  const { service, account, store } = await withAccount(t)
  const first = await service.createDraft(user, {
    accountId: account.id, kind: 'new', to: ['li@example.com'], cc: [], bcc: [],
    subject: '幂等', body: 'body', requestId: 'req-same',
  } as never)
  const second = await service.createDraft(user, {
    accountId: account.id, kind: 'new', to: ['li@example.com'], cc: [], bcc: [],
    subject: '幂等', body: 'body', requestId: 'req-same',
  } as never)
  assert.equal(second.id, first.id)
  assert.equal(store.get<{ n: number }>('SELECT count(*) AS n FROM drafts')?.n, 1)
})

test('send confirmation freezes the reviewed revision and refuses a stale digest', async t => {
  const { service, account, store } = await withAccount(t)
  const draft = await service.createDraft(user, {
    accountId: account.id, kind: 'new', to: ['li@example.com'], cc: [], bcc: [],
    subject: '发送', body: 'body', requestId: 'req-send-1',
  } as never)
  const request = await service.requestSend(user, draft.id, draft.revision, 'req-send-2')
  await assert.rejects(
    service.confirmSend(user, request.id, request.revision, 'wrong-digest'),
    (e: unknown) => e instanceof MailError && (e.code === 'revision_conflict' || e.code === 'forbidden'),
  )
  const confirmed = await service.confirmSend(user, request.id, request.revision, request.digest)
  assert.equal(confirmed.status, 'confirmed')
  const row = store.get<{ status: string }>('SELECT status FROM send_requests WHERE id = ?', request.id)
  assert.equal(row?.status, 'confirmed')
})

test('the assistant cannot confirm a send it requested', async t => {
  const { service, account } = await withAccount(t)
  await service.setGrant(user, account.id, { read: true, draft: true, organize: false, trash: false })
  const draft = await service.createDraft(agent, {
    accountId: account.id, kind: 'new', to: ['li@example.com'], cc: [], bcc: [],
    subject: '助手草稿', body: 'body', requestId: 'req-agent-1',
  } as never)
  const request = await service.requestSend(agent, draft.id, draft.revision, 'req-agent-2')
  await assert.rejects(
    service.confirmSend(agent, request.id, request.revision, request.digest),
    (e: unknown) => e instanceof MailError && e.code === 'forbidden',
  )
})

test('the operation log records each write once and advances its sequence', async t => {
  const { service, account } = await withAccount(t)
  await service.createDraft(user, {
    accountId: account.id, kind: 'new', to: ['li@example.com'], cc: [], bcc: [],
    subject: '记录', body: 'body', requestId: 'req-log-1',
  } as never)
  const page = await service.getOperations(user, 0, 50)
  const actions = page.items.map(item => item.action)
  assert.ok(actions.includes('draft.create'), 'the draft write is in the log')
  const sequences = page.items.map(item => item.seq)
  assert.deepEqual(sequences, [...sequences].sort((a, b) => a - b), 'sequence stays monotonic')
  assert.equal(new Set(sequences).size, sequences.length, 'no sequence is reused')
})

test('settings round-trip keeps the writable limits and leaves the derived one alone', async t => {
  const { service } = await withAccount(t)
  const before = await service.getSettings(user)
  assert.equal(before.remoteImagePolicy, 'block')
  assert.equal(before.aiEnabled, true)
  const after = await service.setSettings(user, { retentionDays: 30, maxAttachmentBytes: 1048576, remoteImagePolicy: 'allow', aiEnabled: false })
  assert.equal(after.maxAttachmentBytes, 1048576)
  assert.equal(after.remoteImagePolicy, 'allow')
  assert.equal(after.aiEnabled, false)
  assert.equal(after.maxBodyChars, before.maxBodyChars, 'maxBodyChars is not a writable setting')
  const reread = await service.getSettings(user)
  assert.equal(reread.retentionDays, 30)
  assert.equal(reread.maxAttachmentBytes, 1048576, 'the write survives a re-read')
  assert.equal(reread.remoteImagePolicy, 'allow', 'the remote-image policy survives a re-read')
  assert.equal(reread.aiEnabled, false, 'AI enablement survives a re-read')
  await assert.rejects(service.setSettings(user, { aiEnabled: 'yes' as never }), (e: unknown) => e instanceof MailError && e.code === 'invalid_request')

  await assert.rejects(
    service.setSettings(user, { retentionDays: 3651 }),
    (e: unknown) => e instanceof MailError && e.code === 'invalid_request',
    'an out-of-range retention is refused instead of silently clamped',
  )
  assert.equal((await service.getSettings(user)).retentionDays, 30, 'the refused write changes nothing')
})

test('changing retention prunes cached bodies older than the configured window', async t => {
  const env = await withAccount(t)
  env.service.applySyncPage(env.account.id, 'INBOX', '42', [{
    folderPath: 'INBOX', uid: 11, uidValidity: '42', subject: '旧邮件', from: [{ name: 'A', address: 'a@example.com' }], to: [{ name: 'Dylan', address: 'dylan@example.com' }],
    date: '2020-01-01T00:00:00.000Z', internalDate: '2020-01-01T00:00:00.000Z', preview: 'old', seen: true, flagged: false, hasAttachments: false,
  }])
  const row = env.store.get<{ id: string }>('SELECT id FROM messages WHERE uid = 11')!
  env.service.storeHydratedBody(row.id, hydrated('11'))
  assert.equal((await env.service.getCachedMessage(user, row.id)).message.bodyText, 'Please review the budget.')
  await env.service.setSettings(user, { retentionDays: 1 })
  assert.equal((await env.service.getCachedMessage(user, row.id)).message.bodyText, null)
})
