import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MailStore, PrivateBlobStore } from '../src/storage/sqlite.ts'
import { MemoryCredentialStore } from '../src/runtime/credentials.ts'
import { MailService } from '../src/service/mail-service.ts'
import type { AccountInput, Actor, HydratedBody, IncomingMessage, SyncFolder } from '../src/domain/types.ts'

const owner: Actor = { kind: 'user', id: 'owner' }
const accountInput: AccountInput = {
  email: 'owner@example.com', displayName: 'Owner', imapHost: 'imap.example.com', imapPort: 993, imapSecure: true,
  smtpHost: 'smtp.example.com', smtpPort: 465, smtpSecure: true, imapUsername: 'imap-user', imapPassword: 'imap-secret',
  smtpUsername: 'smtp-user', smtpPassword: 'smtp-secret',
}

function hydrated(uid: number): HydratedBody {
  return {
    subject: `Message ${uid}`, from: [{ name: 'Sender', address: 'sender@example.com' }], to: [{ name: 'Owner', address: 'owner@example.com' }],
    cc: [], bcc: [], replyTo: [], rfcMessageId: `<${uid}@example.com>`, inReplyTo: null, references: [],
    date: '2026-12-20T08:00:00.000+00:00', bodyText: 'Original body line 1\n\nOriginal body line 2', bodyHtml: null,
    remoteImagesBlocked: 0, attachments: [],
  }
}

function incoming(uid: number, seen: boolean): IncomingMessage {
  return {
    folderPath: 'INBOX', uid, uidValidity: '42', subject: `Message ${uid}`,
    from: [{ name: 'Sender', address: 'sender@example.com' }], to: [{ name: 'Owner', address: 'owner@example.com' }],
    date: '2026-12-20T08:00:00.000+00:00', preview: 'Preview', seen, flagged: false, hasAttachments: false,
  }
}

function makeService(t: test.TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-mail-read-state-'))
  const store = new MailStore(join(dir, 'mail.sqlite'))
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }) })
  const credentials = new MemoryCredentialStore()
  const blobs = new PrivateBlobStore(join(dir, 'blobs'))
  const flagCalls: Array<{ seen?: boolean; flagged?: boolean }> = []
  const folders: SyncFolder[] = [
    { path: 'INBOX', name: 'INBOX', delimiter: '/', role: 'inbox', selectable: true, total: 2, unseen: 1, uidValidity: '42' },
    { path: 'Trash', name: 'Trash', delimiter: '/', role: 'trash', selectable: true, total: 0, unseen: 0, uidValidity: '42' },
  ]
  const operations = {
    async test() { return { imap: true } },
    async listFolders() { return folders },
    async readSyncPage() { return { uidValidity: '42', exists: 2, messages: [incoming(1, true), incoming(2, false)], done: true } },
    async updateFlags(_account: unknown, _secrets: unknown, _message: unknown, patch: { seen?: boolean; flagged?: boolean }) {
      flagCalls.push({ ...(patch.seen === undefined ? {} : { seen: patch.seen }), ...(patch.flagged === undefined ? {} : { flagged: patch.flagged }) })
      return true
    },
    async moveMessage() { return { uid: 200, uidValidity: '42' } },
    async hydrate() { return hydrated(2) },
  }
  const service = new MailService({
    store, credentials, blobs, operations, transport: null,
    mime: { compose(snapshot, account) { return { rfcMessageId: `<${snapshot.draftId}@example.com>`, raw: Buffer.from(`From: ${account.email}\r\nSubject: ${snapshot.subject}\r\n\r\n${snapshot.body}`) } } },
  })
  return { store, service, flagCalls, folders }
}

/** Seed one read message and one unread message; STATUS says unseen=1. */
async function seeded(t: test.TestContext) {
  const env = makeService(t)
  const account = await env.service.addAccount(owner, accountInput)
  await env.service.setGrant(owner, account.id, { read: true, draft: true, organize: true, trash: true })
  env.service.replaceFolders(account.id, env.folders)
  env.service.applySyncPage(account.id, 'INBOX', '42', [incoming(1, true), incoming(2, false)])
  const rows = env.store.all<{ id: string; uid: number }>('SELECT id, uid FROM messages WHERE account_id = ?', account.id)
  const readId = rows.find(row => row.uid === 1)!.id
  const unreadId = rows.find(row => row.uid === 2)!.id
  const inbox = env.store.get<{ id: string }>("SELECT id FROM folders WHERE account_id = ? AND path = 'INBOX'", account.id)!
  return { ...env, account, readId, unreadId, inboxId: inbox.id }
}

test('R1: folders/list unseen follows seen transitions immediately without a server sync', async t => {
  const env = await seeded(t)
  const inboxUnseen = async () => (await env.service.listFolders(owner, env.account.id)).find(folder => folder.path === 'INBOX')?.unseen
  const dbUnseen = () => env.store.get<{ n: number }>('SELECT count(*) AS n FROM messages WHERE folder_id = ? AND present = 1 AND seen = 0', env.inboxId)?.n
  assert.equal(await inboxUnseen(), 1)
  assert.equal(dbUnseen(), 1)

  // Open unread → mark read.
  await env.service.updateMessages(owner, { messageIds: [env.unreadId], seen: true }, 'read-1')
  assert.equal(dbUnseen(), 0)
  assert.equal(await inboxUnseen(), 0, 'folder badge clears right after the server confirms the flag')

  // Mark it unread again.
  await env.service.updateMessages(owner, { messageIds: [env.unreadId], seen: false }, 'unread-1')
  assert.equal(dbUnseen(), 1)
  assert.equal(await inboxUnseen(), 1, 'marking unread bumps the badge immediately')

  // Open again → mark read again.
  await env.service.updateMessages(owner, { messageIds: [env.unreadId], seen: true }, 'read-2')
  assert.equal(dbUnseen(), 0)
  assert.equal(await inboxUnseen(), 0)

  // Trashing the read message keeps unseen consistent while total drops; trashing an unread one drops unseen too.
  await env.service.updateMessages(owner, { messageIds: [env.unreadId], seen: false }, 'unread-2')
  await env.service.updateMessages(owner, { messageIds: [env.unreadId], moveToFolderId: env.store.get<{ id: string }>("SELECT id FROM folders WHERE account_id = ? AND path = 'Trash'", env.account.id)!.id }, 'trash-1')
  const folders = await env.service.listFolders(owner, env.account.id)
  assert.equal(folders.find(folder => folder.path === 'INBOX')?.unseen, 0, 'moving the only unread message away clears inbox unseen')
  assert.equal(folders.find(folder => folder.path === 'INBOX')?.total, 1, 'source total is recounted on move')
  assert.equal(folders.find(folder => folder.path === 'Trash')?.unseen, 1, 'destination unseen includes the moved unread message')
  assert.equal(folders.find(folder => folder.path === 'Trash')?.total, 1, 'destination total is recounted on move')
})

test('R2: re-reading a message after marking it unread performs a second server flag call with a fresh request id', async t => {
  const env = await seeded(t)
  // First open marks the unread message read (client sends a random request id).
  await env.service.updateMessages(owner, { messageIds: [env.unreadId], seen: true }, 'read-open-1')
  assert.equal(env.flagCalls.length, 1)
  // Mark unread with another fresh id.
  await env.service.updateMessages(owner, { messageIds: [env.unreadId], seen: false }, 'unread-1')
  assert.equal(env.flagCalls.length, 2)
  assert.equal(env.store.get<{ seen: number }>('SELECT seen FROM messages WHERE id = ?', env.unreadId)?.seen, 0)
  // Second open sends a different request id, so it is a real transition again (second +FLAGS \Seen on IMAP).
  await env.service.updateMessages(owner, { messageIds: [env.unreadId], seen: true }, 'read-open-2')
  assert.equal(env.flagCalls.length, 3, 'the second open reaches ops.updateFlags')
  assert.equal(env.flagCalls[2]?.seen, true)
  assert.equal(env.store.get<{ seen: number }>('SELECT seen FROM messages WHERE id = ?', env.unreadId)?.seen, 1)

  // Same request id + same payload is still replayed without a second live call (idempotency intact).
  const replay = await env.service.updateMessages(owner, { messageIds: [env.unreadId], seen: true }, 'read-open-2')
  assert.equal(env.flagCalls.length, 3, 'same request id still does not flag twice')
  assert.equal(replay.messages[0]?.seen, true)
})
