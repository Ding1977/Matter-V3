import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MailStore, PrivateBlobStore } from '../src/storage/sqlite.ts'
import { MemoryCredentialStore } from '../src/runtime/credentials.ts'
import { MailService } from '../src/service/mail-service.ts'
import { DeliveryConnectionError, DeliveryUncertainError } from '../src/protocol/delivery-errors.ts'
import { MailError } from '../src/domain/errors.ts'
import type { AccountInput, AccountSecrets, Actor, MailOperations } from '../src/domain/types.ts'

const owner: Actor = { kind: 'user', id: 'owner' }
const assistant: Actor = { kind: 'agent', id: 'assistant' }
const accountInput: AccountInput = { email: 'owner@example.com', displayName: 'Owner', imapHost: 'imap.example.com', imapPort: 993, imapSecure: true, smtpHost: 'smtp.example.com', smtpPort: 465, smtpSecure: true, imapUsername: 'imap-login', imapPassword: 'private-imap-pass', smtpUsername: 'smtp-login', smtpPassword: 'private-smtp-pass' }

function environment(t: test.TestContext, operations: Partial<MailOperations> = {}, transport?: object) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-mail-edges-'))
  const store = new MailStore(join(dir, 'mail.sqlite'))
  const credentials = new MemoryCredentialStore()
  const blobs = new PrivateBlobStore(join(dir, 'blobs'))
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }) })
  const ops: MailOperations = { listFolders: async () => [], readSyncPage: async () => ({ uidValidity: '1', exists: 0, messages: [], done: true }), test: async () => ({ imap: true }), updateFlags: async () => true, moveMessage: async () => {}, hydrate: async () => { throw new Error('not used') }, ...operations }
  const service = new MailService({ store, credentials, blobs, operations: ops, transport: transport as never ?? null, mime: { compose: () => { throw new Error('not used') } } })
  return { service, store, credentials, blobs }
}

async function populated(t: test.TestContext, operations: Partial<MailOperations> = {}, transport?: object) {
  const env = environment(t, operations, transport)
  const acc = await env.service.addAccount(owner, accountInput)
  env.service.replaceFolders(acc.id, [
    { path: 'INBOX', name: 'Inbox', delimiter: '/', role: 'inbox', selectable: true },
    { path: 'Archive', name: 'Archive', delimiter: '/', role: 'archive', selectable: true },
    { path: 'Trash', name: 'Trash', delimiter: '/', role: 'trash', selectable: true },
  ])
  await env.service.setGrant(owner, acc.id, { read: true, draft: true, organize: true, trash: true })
  env.service.applySyncPage(acc.id, 'INBOX', '42', [{ folderPath: 'INBOX', uid: 10, uidValidity: '42', subject: 'Original', seen: false, flagged: false }])
  const folderId = env.store.get<{ id: string }>("SELECT id FROM folders WHERE account_id = ? AND path = 'INBOX'", acc.id)!.id
  const messageId = env.store.get<{ id: string }>('SELECT id FROM messages WHERE uid = 10 AND uid_validity = ?', '42')!.id
  return { ...env, acc, folderId, messageId }
}

test('connection check actually runs both protocols and never turns an unchecked success into a pass', async t => {
  for (const placement of ['imap-sync-throw', 'imap-async-reject', 'imap-false', 'imap-null', 'smtp-sync-throw', 'smtp-async-reject'] as const) {
    const checks: string[] = []
    const secretsSeen: { imap?: string; smtp?: string } = {}
    const ops: Partial<MailOperations> = { test(_a, s) { checks.push('imap'); secretsSeen.imap = s.imapPassword; if (placement === 'imap-sync-throw') return Promise.reject(new Error('top-secret-server-text')); if (placement === 'imap-async-reject') return Promise.reject(new Error('top-secret-server-text')); if (placement === 'imap-false') return Promise.resolve({ imap: false, smtp: true }); if (placement === 'imap-null') return Promise.resolve(null as never); return Promise.resolve({ imap: true }) } }
    const transport = { verify(_a: unknown, s: AccountSecrets) { checks.push('smtp'); secretsSeen.smtp = s.smtpPassword; if (placement === 'smtp-sync-throw') throw new DeliveryConnectionError('connection'); if (placement === 'smtp-async-reject') return Promise.reject(new DeliveryConnectionError('authentication')); return Promise.resolve() } }
    const env = environment(t, ops, transport)
    const acc = await env.service.addAccount(owner, accountInput)
    await assert.rejects(env.service.testAccount(owner, acc.id), (e: unknown) => e instanceof MailError && e.code === 'unavailable' && !e.message.includes('secret') && !e.message.includes('535'))
    assert.deepEqual(checks.sort(), ['imap', 'smtp'], placement)
    assert.equal(secretsSeen.imap, 'private-imap-pass')
    assert.equal(secretsSeen.smtp, 'private-smtp-pass')
  }
  for (const bad of ['missing', 'false', 'throw', 'reject'] as const) {
    let checks = 0
    const env = environment(t, { test: () => Promise.resolve({ imap: true }) }, bad === 'missing' ? {} : { verify: () => { checks += 1; if (bad === 'false') return false; if (bad === 'throw') throw new DeliveryConnectionError('authentication'); return Promise.reject(new DeliveryUncertainError()) } })
    const acc = await env.service.addAccount(owner, accountInput)
    await assert.rejects(env.service.testAccount(owner, acc.id), (e: unknown) => e instanceof MailError && (e.code === 'unavailable' || e.code === 'capability_unavailable') && !e.message.includes('secret'))
    assert.equal(checks, bad === 'missing' ? 0 : 1, bad)
  }
  let closed = 0
  let verified = 0
  const env = environment(t, {}, { verify() { verified += 1; try { throw Object.assign(new Error('535 secret-smtp-pass'), { code: 'EAUTH' }) } finally { closed += 1 } } })
  const acc = await env.service.addAccount(owner, accountInput)
  await assert.rejects(env.service.testAccount(owner, acc.id), (e: unknown) => e instanceof MailError && e.code === 'unavailable' && !e.message.includes('secret'))
  assert.equal(closed, 1, 'transport close errors must not mask or substitute the authentication result')
  assert.equal(verified, 1)
})

test('messages record confirmed partial flags under the real assistant, keep unconfirmed flags and never invalidate on a malformed move receipt', async t => {
  let fail: string | undefined; let receipt: unknown
  const ops: Partial<MailOperations> = {
    async updateFlags(_a, _s, _m, _patch) { if (fail === 'partial') throw new MailError('unavailable', 'Partial details', { applied: ['seen'], uncertain: 'flagged' }); if (fail === 'both') return { imap: true } as never; if (fail === 'update-fail') throw new MailError('unavailable', 'server secret'); return true },
    async moveMessage() { if (fail === 'invalid-move') return receipt as never; if (fail === 'throw-move') throw new Error('raw server credential'); if (fail === 'move-fail') throw new MailError('unavailable', 'The mail server did not confirm the move.'); return { uid: 202, uidValidity: '77' } },
  }
  fail = 'both'
  const env = await populated(t, ops)
  await assert.rejects(env.service.updateMessages(assistant, { messageIds: [env.messageId], seen: true, flagged: true }), (e: unknown) => e instanceof MailError && e.code === 'unavailable' && !e.message.includes('secret'))
  let row = env.store.get<{ seen: number; flagged: number }>('SELECT seen, flagged FROM messages WHERE id = ?', env.messageId)
  assert.deepEqual({ ...row }, seenFix(false, false), 'invalid flag method receipts are not confirmation')
  fail = 'partial'
  await assert.rejects(env.service.updateMessages(assistant, { messageIds: [env.messageId], seen: true, flagged: true }), (e: unknown) => e instanceof MailError && e.code === 'unavailable')
  row = env.store.get<{ seen: number; flagged: number }>('SELECT seen, flagged FROM messages WHERE id = ?', env.messageId)
  assert.deepEqual({ ...row }, { seen: 1, flagged: 0 }, 'only the confirmed flag is persisted')
  const audit = (await env.service.getOperations(owner)).items.filter(x => x.action === 'message.update')
  assert.deepEqual(audit.map(x => [x.actorKind, x.actorId, x.summary]), [['agent', 'assistant', 'Updated flags confirmed by server']])
  assert.equal((await env.service.getOperations(assistant)).items.some(x => x.action === 'message.update'), true)
  fail = 'update-fail'
  await assert.rejects(env.service.updateMessages(assistant, { messageIds: [env.messageId], flagged: true, moveToFolderId: env.acc.id === '' ? '' : env.store.get<{ id: string }>("SELECT id FROM folders WHERE path = 'Archive' AND account_id = ?", env.acc.id)!.id }), (e: unknown) => e instanceof MailError && e.code === 'unavailable')
  assert.equal(env.store.get<{ flagged: number; folder_id: string }>('SELECT flagged, folder_id FROM messages WHERE id = ?', env.messageId)?.flagged, 0)
  assert.equal(env.store.get<{ folder_id: string }>('SELECT folder_id FROM messages WHERE id = ?', env.messageId)?.folder_id, env.folderId)
  fail = 'move-fail'
  await assert.rejects(env.service.updateMessages(assistant, { messageIds: [env.messageId], flagged: true, moveToFolderId: env.store.get<{ id: string }>("SELECT id FROM folders WHERE path = 'Archive' AND account_id = ?", env.acc.id)!.id }), (e: unknown) => e instanceof MailError && e.code === 'unavailable' && !e.message.includes('secret'))
  assert.equal(env.store.get<{ flagged: number; folder_id: string }>('SELECT flagged, folder_id FROM messages WHERE id = ?', env.messageId)?.flagged, 1)
  assert.equal(env.store.get<{ folder_id: string }>('SELECT folder_id FROM messages WHERE id = ?', env.messageId)?.folder_id, env.folderId)
  assert.ok((await env.service.getOperations(owner)).items.some(x => x.action === 'message.update'))
  fail = 'invalid-move'
  const before = await env.service.getMessage(owner, env.messageId)
  for (const bad of [undefined, {}, { uid: 0, uidValidity: '77' }, { uid: 1.5, uidValidity: '77' }, { uid: 202, uidValidity: '7a' }] as unknown[]) {
    receipt = bad
    await assert.rejects(env.service.updateMessages(assistant, { messageIds: [env.messageId], moveToFolderId: env.folderId }), (e: unknown) => e instanceof MailError && e.code === 'unavailable')
    const after = await env.service.getMessage(owner, env.messageId)
    assert.equal(after.message.folderPath, before.message.folderPath); assert.equal(after.message.uid, before.message.uid)
  }
  await assert.rejects(env.service.updateMessages(assistant, { messageIds: [env.messageId], moveToFolderId: env.folderId }), (e: unknown) => e instanceof MailError && e.code === 'unavailable' && !e.message.includes('secret'))
  assert.equal((await env.service.getMessage(owner, env.messageId)).message.folderPath, 'INBOX')
  const archive = env.store.get<{ id: string }>("SELECT id FROM folders WHERE path = 'Archive' AND account_id = ?", env.acc.id)!
  fail = 'valid-move'; receipt = { uid: 202, uidValidity: '77' }
  await env.service.updateMessages(assistant, { messageIds: [env.messageId], moveToFolderId: archive.id })
  const moved = await env.service.getMessage(owner, env.messageId)
  assert.equal(moved.message.folderPath, 'Archive'); assert.equal(moved.message.uid, 202); assert.equal(moved.message.uidValidity, '77')
  assert.equal(env.store.get<{ total: number }>('SELECT total FROM folders WHERE id = ?', archive.id)?.total, 1)
  assert.ok((await env.service.getOperations(owner)).items.some(x => x.action === 'message.move' && x.actorId === 'assistant' && x.actorKind === 'agent'))
})
function seenFix(seen: boolean, flagged: boolean) { return { seen: +seen, flagged: +flagged } }
