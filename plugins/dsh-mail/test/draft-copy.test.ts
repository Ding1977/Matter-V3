import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MailStore, PrivateBlobStore } from '../src/storage/sqlite.ts'
import { MemoryCredentialStore } from '../src/runtime/credentials.ts'
import { MailService } from '../src/service/mail-service.ts'
import { MailError } from '../src/domain/errors.ts'
import { DeliveryUncertainError } from '../src/protocol/delivery-errors.ts'
import type { AccountInput, AccountSecrets, Actor, DeliveryJobInternal, DeliveryReceipt } from '../src/domain/types.ts'

const owner: Actor = { kind: 'user', id: 'owner' }
const assistant: Actor = { kind: 'agent', id: 'assistant-a' }
const otherAssistant: Actor = { kind: 'agent', id: 'assistant-b' }
const accountInput: AccountInput = { email: 'owner@example.com', displayName: 'Owner', imapHost: 'imap.example.com', imapPort: 993, imapSecure: true, smtpHost: 'smtp.example.com', smtpPort: 465, smtpSecure: true, imapUsername: 'imap-login', imapPassword: 'imap-secret', smtpUsername: 'smtp-login', smtpPassword: 'smtp-secret' }

async function environment(t: test.TestContext, deliver?: (job: DeliveryJobInternal, account: unknown, secrets: AccountSecrets) => Promise<DeliveryReceipt>) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-mail-copy-'))
  const store = new MailStore(join(dir, 'mail.sqlite'))
  const credentials = new MemoryCredentialStore()
  const blobs = new PrivateBlobStore(join(dir, 'blobs'))
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }) })
  let now = '2026-12-16T10:00:00.000Z'
  const service = new MailService({ store, credentials, blobs, transport: deliver ? { deliver } : null, mime: { compose: snapshot => ({ rfcMessageId: `<${snapshot.draftId}@example.com>`, raw: Buffer.from(snapshot.body) }) }, now: () => now })
  const account = await service.addAccount(owner, accountInput)
  await service.setGrant(owner, account.id, { read: true, draft: true, organize: false, trash: false })
  service.replaceFolders(account.id, [{ path: 'Sent', name: 'Sent', delimiter: '/', role: 'sent', selectable: true }])
  const counts = () => ({
    drafts: store.get<{ n: number }>('SELECT count(*) AS n FROM drafts')!.n,
    jobs: store.get<{ n: number }>('SELECT count(*) AS n FROM delivery_jobs')!.n,
    requests: store.get<{ n: number }>('SELECT count(*) AS n FROM send_requests')!.n,
    copies: store.get<{ n: number }>('SELECT count(*) AS n FROM idempotency WHERE action LIKE ?', 'draft.copy:%')!.n,
    blobs: readdirSync(blobs.directory).sort(),
  })
  return { dir, store, blobs, service, account, counts, tick: () => { now = new Date(Date.parse(now) + 1000).toISOString() } }
}

const isCode = (code: string) => (error: unknown) => error instanceof MailError && error.code === code

test('copying a locked draft writes an independent editable copy and replays without duplicating files', async t => {
  const env = await environment(t)
  const source = await env.service.createDraft(owner, { accountId: env.account.id, kind: 'new', cc: ['copy@example.com'], bcc: ['audit@example.com'], to: ['first@example.com', 'second@example.com'], subject: 'Original subject', body: 'Original body\nsecond line', requestId: 'source-draft' })
  await env.service.addDraftAttachment(owner, source.id, 1, 'first.txt', 'text/plain', Buffer.from('first attachment bytes'))
  env.tick()
  await env.service.addDraftAttachment(owner, source.id, 2, 'second.bin', 'application/octet-stream', Buffer.from([0, 1, 2, 253, 254, 255]))
  const request = await env.service.requestSend(owner, source.id, 3, 'source-send-request')
  const confirmed = await env.service.confirmSend(owner, request.id, request.revision, request.digest)
  const sourceBefore = await env.service.getDraft(owner, source.id)
  const rawSourceBefore = env.store.get<Record<string, unknown>>('SELECT * FROM drafts WHERE id = ?', source.id)!
  const rawAttachmentsBefore = env.store.all<{ id: string; filename: string; content_type: string; size: number; storage_path: string; sha256: string; created_at: string; draft_id: string }>('SELECT * FROM draft_attachments WHERE draft_id = ? ORDER BY created_at, rowid', source.id)
  assert.equal(env.store.get<{ locked: number }>('SELECT locked FROM drafts WHERE id = ?', source.id)?.locked, 1)
  const before = env.counts()

  env.tick()
  const copy = await env.service.copyDraft(owner, source.id, 'copy-request-1')
  assert.notEqual(copy.id, source.id)
  assert.equal(copy.revision, 1); assert.equal(copy.state, 'open'); assert.equal(copy.createdBy, 'user'); assert.equal(copy.createdAt, '2026-12-16T10:00:02.000Z')
  for (const field of ['accountId', 'kind', 'sourceMessageId', 'from', 'to', 'cc', 'bcc', 'subject', 'body', 'inReplyTo', 'references'] as const) assert.deepEqual(copy[field], sourceBefore[field], field)
  assert.equal(copy.attachments.length, 2)
  assert.deepEqual(copy.attachments.map(a => a.filename), ['first.txt', 'second.bin'], 'same-timestamp additions retain their insertion order')
  assert.deepEqual(copy.attachments.map(a => [a.filename, a.contentType, a.size]), sourceBefore.attachments.map(a => [a.filename, a.contentType, a.size]))
  const after = env.counts()
  assert.equal(after.drafts, before.drafts + 1); assert.equal(after.jobs, before.jobs); assert.equal(after.requests, before.requests); assert.equal(after.copies, before.copies + 1); assert.equal(after.blobs.length, before.blobs.length + 2)
  const rawCopy = env.store.get<{ locked: number; created_by_id: string }>('SELECT * FROM drafts WHERE id = ?', copy.id)!
  assert.equal(rawCopy.locked, 0); assert.equal(rawCopy.created_by_id, 'owner')
  const rawCopyAttachments = env.store.all<{ id: string; filename: string; storage_path: string; sha256: string }>('SELECT * FROM draft_attachments WHERE draft_id = ? ORDER BY created_at, rowid', copy.id)
  assert.equal(rawCopyAttachments.length, 2)
  rawCopyAttachments.forEach((raw, index) => {
    const old = rawAttachmentsBefore[index]!
    assert.equal(raw.id, copy.attachments[index]!.id)
    assert.ok(!rawAttachmentsBefore.some(old => old.id === raw.id), 'copied attachment ids are new')
    assert.equal(raw.filename, old.filename); assert.equal(raw.sha256, old.sha256)
    assert.ok(old.storage_path !== raw.storage_path, 'copied blobs have independent paths')
    assert.deepEqual(readFileSync(raw.storage_path), readFileSync(old.storage_path))
  })
  assert.deepEqual(env.store.get('SELECT * FROM drafts WHERE id = ?', source.id), rawSourceBefore)
  assert.deepEqual(env.store.all('SELECT * FROM draft_attachments WHERE draft_id = ? ORDER BY created_at, id', source.id), rawAttachmentsBefore)
  assert.equal((await env.service.getDraft(owner, source.id)).revision, 3)
  const audit = env.store.get<{ action: string; target_id: string }>("SELECT action, target_id FROM operations WHERE action = 'draft.copy'")
  assert.deepEqual({ ...audit }, { action: 'draft.copy', target_id: copy.id })

  assert.deepEqual(await env.service.copyDraft(owner, source.id, 'copy-request-1'), copy)
  assert.equal((await env.service.copyDraft(owner, source.id, 'copy-request-1')).id, copy.id)
  assert.deepEqual(env.counts(), after, 'replays neither allocate files nor change the journal')
  env.tick()
  await assert.rejects(env.service.updateDraft(owner, { draftId: source.id, expectedRevision: 3, subject: 'cannot edit frozen source' }), isCode('revision_conflict'))
  const edited = await env.service.updateDraft(owner, { draftId: copy.id, expectedRevision: 1, subject: 'Copy is editable' })
  assert.equal(edited.revision, 2); assert.equal(edited.subject, 'Copy is editable')
  // Removing from the copy must leave the frozen source bytes and rows untouched.
  const detached = await env.service.removeDraftAttachment(owner, copy.id, copy.attachments[0]!.id, 2)
  assert.equal(detached.revision, 3)
  assert.ok(!existsSync(join(env.blobs.directory, `${copy.attachments[0]!.id}.bin`)))
  assert.equal((await env.service.getDraft(owner, source.id)).attachments.length, 2)
  for (const old of rawAttachmentsBefore as Array<{ storage_path: string }>) assert.ok(existsSync(old.storage_path))
  assert.deepEqual(await env.service.getDraft(owner, source.id), sourceBefore)

  await assert.rejects(env.service.copyDraft(owner, 'missing-different-draft', 'copy-request-1'), isCode('not_found'), 'replay cannot bypass checking that the requested source exists')
  await assert.rejects(env.service.copyDraft(owner, copy.id, 'copy-request-1'), isCode('revision_conflict'))
  for (const bad of ['', ' ', 'x'.repeat(129), 'with\u0000nul', null as never]) await assert.rejects(env.service.copyDraft(owner, source.id, bad), isCode('invalid_request'))
  assert.equal((await env.service.copyDraft(owner, source.id, 'copy-request-1')).id, copy.id, 'rejected invalid keys must not consume the original request id')
  // The shared text rule permits line breaks in long-form bodies and therefore also accepts them in request ids.
  const separateKey = await env.service.copyDraft(owner, source.id, 'line\nbreak')
  assert.notEqual(separateKey.id, copy.id)
  const withSeparateKey = env.counts()
  assert.equal(withSeparateKey.drafts, before.drafts + 2)
  assert.equal((await env.service.updateDraft(owner, { draftId: separateKey.id, expectedRevision: 1, subject: 'Independent key copy' })).revision, 2)
  await assert.rejects(env.service.copyDraft(owner, 'missing', 'new-request'), isCode('not_found'))
  await assert.rejects(env.service.copyDraft(owner, 'x'.repeat(81), 'new-request'), isCode('invalid_request'))
  assert.deepEqual(env.counts().blobs, withSeparateKey.blobs, 'rejected copies leave no files behind')
  assert.deepEqual([confirmed.jobId, (await env.service.getDeliveryJob(owner, confirmed.jobId!)).status], [confirmed.jobId, 'queued'])
})

test('assistant copies stay within ownership and grant checks, including on replay after an owner edit', async t => {
  const env = await environment(t)
  const source = await env.service.createDraft(assistant, { accountId: env.account.id, kind: 'new', to: ['recipient@example.com'], subject: 'Assistant source', body: 'Private to this assistant initially', requestId: 'assistant-source' })
  await env.service.addDraftAttachment(owner, source.id, 1, 'brief.txt', 'text/plain', Buffer.from('brief'))
  const ownerDraft = await env.service.createDraft(owner, { accountId: env.account.id, kind: 'new', subject: 'Owner source', body: 'Owner content', requestId: 'owner-source' })
  const before = env.counts()
  await assert.rejects(env.service.copyDraft(otherAssistant, source.id, 'other-copy'), isCode('forbidden'))
  await assert.rejects(env.service.copyDraft(assistant, ownerDraft.id, 'wrong-owner'), isCode('forbidden'))
  await assert.rejects(env.service.copyDraft({ kind: 'service', id: 'intruder' } as unknown as Actor, source.id, 'wrong-kind'), isCode('forbidden'))
  await env.service.setGrant(owner, env.account.id, { read: true, draft: false, organize: false, trash: false })
  await assert.rejects(env.service.copyDraft(assistant, source.id, 'no-grant'), isCode('forbidden'))
  assert.deepEqual([env.counts().drafts, env.counts().copies, env.counts().blobs], [before.drafts, before.copies, before.blobs])
  await env.service.setGrant(owner, env.account.id, { read: true, draft: true, organize: false, trash: false })

  const copy = await env.service.copyDraft(assistant, source.id, 'assistant-copy')
  assert.equal(copy.createdBy, 'agent'); assert.equal(copy.state, 'open'); assert.equal(copy.attachments.length, 1)
  assert.equal(env.store.get<{ created_by_id: string }>('SELECT created_by_id FROM drafts WHERE id = ?', copy.id)?.created_by_id, assistant.id)
  assert.equal((await env.service.updateDraft(assistant, { draftId: copy.id, expectedRevision: 1, body: 'Assistant may continue its own copy' })).revision, 2)
  const replayed = await env.service.copyDraft(assistant, source.id, 'assistant-copy')
  assert.equal(replayed.id, copy.id)
  assert.equal(replayed.revision, 2, 'the idempotency receipt identifies the copy; reading it returns the current editable draft')
  // The owner editing the copy takes ownership away from the assistant. An old request id must not bypass that check.
  const ownerEdit = await env.service.updateDraft(owner, { draftId: copy.id, expectedRevision: 2, body: 'Owner notes that the assistant must not read' })
  assert.equal(ownerEdit.createdBy, 'user')
  await assert.rejects(env.service.getDraft(assistant, copy.id), isCode('forbidden'))
  // The source still belongs to the assistant; reading the old receipt does not disclose the now owner-owned copy.
  const ownSourceReplay = await env.service.copyDraft(assistant, source.id, 'assistant-copy')
  assert.equal(ownSourceReplay.id, copy.id); assert.equal(ownSourceReplay.createdBy, 'user'); assert.equal(ownSourceReplay.body, 'Owner notes that the assistant must not read')
  // The source is still the assistant's, so a fresh request id remains valid. The owner can always make a copy.
  const another = await env.service.copyDraft(assistant, source.id, 'fresh-assistant-copy')
  assert.notEqual(another.id, copy.id); assert.equal(another.createdBy, 'agent')
  const ownerCopy = await env.service.copyDraft(owner, source.id, 'assistant-copy')
  assert.notEqual(ownerCopy.id, another.id); assert.equal(ownerCopy.createdBy, 'user'); assert.equal(ownerCopy.subject, 'Assistant source')
  await env.service.setGrant(owner, env.account.id, { read: true, draft: false, organize: false, trash: false })
  await assert.rejects(env.service.copyDraft(assistant, source.id, 'fresh-assistant-copy'), isCode('forbidden'), 'revoking draft permission also blocks replay')
})

test('sent, partial and unresolved frozen drafts can be copied only into new open drafts without new delivery work', async t => {
  let mode: 'ok' | 'partial' | 'unknown' = 'ok'
  const env = await environment(t, async job => {
    if (mode === 'unknown') throw new DeliveryUncertainError('final response lost')
    if (mode === 'partial') return { accepted: [job.recipients[0]!], rejected: [job.recipients[1]!] }
    return { accepted: [...job.recipients], rejected: [] }
  })
  const createAndDeliver = async (writer: Actor, rid: string, recipients: string[], next: typeof mode) => {
    mode = next
    const draft = await env.service.createDraft(writer, { accountId: env.account.id, kind: 'new', to: recipients, subject: `Frozen ${next}`, body: `Body ${next}`, requestId: rid })
    const request = await env.service.requestSend(writer, draft.id, 1, `${rid}-send`)
    const confirmed = await env.service.confirmSend(owner, request.id, request.revision, request.digest)
    const jobId = confirmed.jobId!
    if (next === 'unknown') await env.service.deliverJob(jobId).catch(() => undefined)
    else assert.equal((await env.service.deliverJob(jobId)).status, next === 'ok' ? 'sent' : 'partial')
    const frozen = await env.service.getDraft(owner, draft.id)
    assert.equal(env.store.get<{ locked: number }>('SELECT locked FROM drafts WHERE id = ?', draft.id)?.locked, 1)
    return frozen
  }
  const sent = await createAndDeliver(owner, 'sent-source', ['accepted@example.com'], 'ok')
  const partial = await createAndDeliver(owner, 'partial-source', ['yes@example.com', 'no@example.com'], 'partial')
  const unknown = await createAndDeliver(owner, 'unknown-source', ['maybe@example.com'], 'unknown')
  const sentByAgent = await createAndDeliver(assistant, 'agent-sent-source', ['accepted@example.com'], 'ok')
  assert.equal(sent.state, 'sent'); assert.equal(partial.state, 'partial'); assert.equal(unknown.state, 'open'); assert.equal(sentByAgent.createdBy, 'agent')
  const before = env.counts()
  for (const [i, frozen] of [sent, partial, unknown].entries()) {
    env.tick()
    const copy = await env.service.copyDraft(owner, frozen.id, `terminal-copy-${i}`)
    assert.notEqual(copy.id, frozen.id); assert.equal(copy.state, 'open'); assert.equal(copy.revision, 1); assert.equal(copy.subject, frozen.subject); assert.equal(copy.body, frozen.body)
    assert.equal(env.store.get<{ locked: number }>('SELECT locked FROM drafts WHERE id = ?', copy.id)?.locked, 0)
    assert.equal((await env.service.updateDraft(owner, { draftId: copy.id, expectedRevision: 1, body: 'Edited new copy only' })).revision, 2)
    assert.deepEqual(await env.service.getDraft(owner, frozen.id), frozen)
  }
  const ownedCopy = await env.service.copyDraft(assistant, sentByAgent.id, 'agent-follow-up')
  assert.equal(ownedCopy.createdBy, 'agent'); assert.equal(ownedCopy.state, 'open')
  assert.equal((await env.service.updateDraft(assistant, { draftId: ownedCopy.id, expectedRevision: 1, subject: 'An assistant follow-up' })).revision, 2)
  const after = env.counts()
  assert.equal(after.jobs, before.jobs, 'copies never create or resend a delivery job'); assert.equal(after.requests, before.requests); assert.equal(after.drafts, before.drafts + 4); assert.equal(after.copies, before.copies + 4)
})

test('corrupt, missing or changed source data fails closed and rolls back unpublished copies', async t => {
  const env = await environment(t)
  const source = await env.service.createDraft(owner, { accountId: env.account.id, kind: 'new', to: ['x@example.com'], subject: 'copy atomicity', body: 'unchanged', requestId: 'atomic-source' })
  await env.service.addDraftAttachment(owner, source.id, 1, 'a.bin', 'application/octet-stream', Buffer.from('aaaa'))
  await env.service.addDraftAttachment(owner, source.id, 2, 'b.bin', 'application/octet-stream', Buffer.from('bbbb'))
  const originalRows = env.store.all<{ id: string; storage_path: string; sha256: string }>('SELECT * FROM draft_attachments WHERE draft_id = ? ORDER BY created_at, id', source.id)
  assert.equal(originalRows.length, 2)
  const base = env.counts()
  const unchanged = () => {
    const now = env.counts()
    assert.equal(now.drafts, base.drafts); assert.equal(now.copies, base.copies)
    assert.ok(now.blobs.every(blob => base.blobs.includes(blob)), 'no unpublished copy blobs remain')
    assert.equal(now.requests, base.requests); assert.equal(now.jobs, base.jobs)
    assert.deepEqual(env.store.all('SELECT * FROM draft_attachments WHERE draft_id = ? ORDER BY created_at, id', source.id), originalRows)
  }
  const originalBytes = originalRows.map(row => readFileSync(row.storage_path))
  // Damage the second source blob so a first copy is already written before verification fails.
  writeFileSync(originalRows[1]!.storage_path, Buffer.from('bbbb'.replace('b', 'X')), { mode: 0o600 })
  await assert.rejects(env.service.copyDraft(owner, source.id, 'bad-blob'), isCode('unavailable'))
  unchanged()
  writeFileSync(originalRows[1]!.storage_path, originalBytes[1]!)
  // Missing source bytes are not treated as an empty attachment.
  rmSync(originalRows[0]!.storage_path)
  await assert.rejects(env.service.copyDraft(owner, source.id, 'missing-blob'), isCode('unavailable'))
  unchanged()
  writeFileSync(originalRows[0]!.storage_path, originalBytes[0]!, { mode: 0o600 })
  assert.deepEqual(env.counts().blobs, base.blobs)
  // A persistence fault after all blobs were copied must remove them and permit an honest retry with the same request id.
  env.store.run("CREATE TEMP TRIGGER dsh_mail_copy_fault BEFORE INSERT ON drafts WHEN NEW.subject = 'copy atomicity' BEGIN SELECT RAISE(ABORT, 'copy-db-fault'); END;")
  await assert.rejects(env.service.copyDraft(owner, source.id, 'retry-after-fault'), /copy-db-fault/)
  unchanged()
  env.store.run('DROP TRIGGER dsh_mail_copy_fault')
  env.tick()
  const copy = await env.service.copyDraft(owner, source.id, 'retry-after-fault')
  assert.equal(copy.attachments.length, 2); assert.equal(env.counts().blobs.length, base.blobs.length + 2)
  assert.deepEqual(await env.service.copyDraft(owner, source.id, 'retry-after-fault'), copy)
  // Another writer advances the source while its attachment is being copied. The queued copy must not publish stale content.
  const originalWrite = env.blobs.write.bind(env.blobs)
  const beforeRace = env.counts()
  env.blobs.write = (id, bytes) => {
    const path = originalWrite(id, bytes)
    env.store.run('UPDATE drafts SET revision = revision + 1, updated_at = ? WHERE id = ?', '2026-12-16T10:10:00.000Z', source.id)
    return path
  }
  try {
    await assert.rejects(env.service.copyDraft(owner, source.id, 'concurrent-edit'), isCode('revision_conflict'))
  } finally {
    env.blobs.write = originalWrite
  }
  const afterRace = env.counts()
  assert.equal(afterRace.drafts, beforeRace.drafts); assert.equal(afterRace.copies, beforeRace.copies); assert.equal(afterRace.blobs.length, beforeRace.blobs.length)
  assert.equal((await env.service.getDraft(owner, source.id)).revision, 5, 'both concurrent writes advance the durable source revision')
})
