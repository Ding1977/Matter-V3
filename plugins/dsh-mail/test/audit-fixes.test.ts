import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MailStore, PrivateBlobStore } from '../src/storage/sqlite.ts'
import { MemoryCredentialStore } from '../src/runtime/credentials.ts'
import { MailService, messagePreview } from '../src/service/mail-service.ts'
import { createHostResources } from '../src/host/resources.ts'
import { MailError } from '../src/domain/errors.ts'
import { draftPreview } from '../src/domain/preview.ts'
import { renderEmailHtml } from '../src/vendor/blocks/render-html.ts'
import type { Block } from '../src/vendor/blocks/index.ts'
import type { AccountInput, AccountSecrets, Actor, HydratedBody, SyncFolder } from '../src/domain/types.ts'

const owner: Actor = { kind: 'user', id: 'owner' }
const agentA: Actor = { kind: 'agent', id: 'dsh:agent-a' }
const agentB: Actor = { kind: 'agent', id: 'dsh:agent-b' }
const accountInput: AccountInput = {
  email: 'owner@example.com', displayName: 'Owner', imapHost: 'imap.example.com', imapPort: 993, imapSecure: true,
  smtpHost: 'smtp.example.com', smtpPort: 465, smtpSecure: true, imapUsername: 'imap-user', imapPassword: 'imap-secret',
  smtpUsername: 'smtp-user', smtpPassword: 'smtp-secret',
}

function makeService(t: test.TestContext, options: {
  folders?: SyncFolder[]
  syncValidity?: string
  transport?: { deliver(job: any, account: unknown, secrets: AccountSecrets): Promise<any> } | null
  hydrate?: (account: unknown, secrets: AccountSecrets, message: unknown) => Promise<HydratedBody>
} = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-mail-audit-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = new MailStore(join(dir, 'mail.sqlite'))
  t.after(() => store.close())
  const credentials = new MemoryCredentialStore()
  const blobs = new PrivateBlobStore(join(dir, 'blobs'))
  const calls = { flags: 0, move: 0, hydrate: 0, syncPageValidity: [] as string[] }
  const folders = options.folders ?? [
    { path: 'INBOX', name: 'INBOX', delimiter: '/', role: 'inbox', selectable: true, total: null, unseen: null, uidValidity: options.syncValidity ?? '42' },
    { path: 'Trash', name: 'Trash', delimiter: '/', role: 'trash', selectable: true, total: null, unseen: null, uidValidity: '7' },
  ]
  const operations = {
    async test() { return { imap: true } },
    async listFolders() { return folders },
    async readSyncPage(_account: unknown, _secrets: unknown, _folderPath: string, expectedValidity: string) {
      calls.syncPageValidity.push(expectedValidity)
      return { uidValidity: options.syncValidity ?? '42', exists: 0, messages: [], done: true }
    },
    async updateFlags() { calls.flags += 1; return true },
    async moveMessage() { calls.move += 1; return { uid: 999, uidValidity: '42' } },
    async hydrate(account: unknown, secrets: AccountSecrets, message: unknown) {
      calls.hydrate += 1
      if (options.hydrate) return options.hydrate(account, secrets, message)
      return hydrated(10)
    },
  }
  const service = new MailService({
    store, credentials, blobs, operations, transport: options.transport ?? null,
    mime: { compose(snapshot, account) { return { rfcMessageId: `<${snapshot.draftId}@example.com>`, raw: Buffer.from(`From: ${account.email}\r\nSubject: ${snapshot.subject}\r\n\r\n${snapshot.body}`) } } },
  })
  return { dir, store, credentials, blobs, service, calls }
}

function hydrated(uid: number): HydratedBody {
  return {
    subject: `Message ${uid}`, from: [{ name: 'Sender', address: 'sender@example.com' }], to: [{ name: 'Owner', address: 'owner@example.com' }],
    cc: [], bcc: [], replyTo: [], rfcMessageId: `<${uid}@example.com>`, inReplyTo: null, references: [],
    date: '2026-12-20T08:00:00.000+00:00', bodyText: 'Original body line 1\n\nOriginal body line 2', bodyHtml: null,
    remoteImagesBlocked: 0, attachments: [],
  }
}
function seed(service: MailService, accountId: string, uid: number, folderPath = 'INBOX') {
  service.replaceFolders(accountId, [
    { path: 'INBOX', name: 'INBOX', delimiter: '/', role: 'inbox', selectable: true, total: null, unseen: null, uidValidity: '42' },
    { path: 'Trash', name: 'Trash', delimiter: '/', role: 'trash', selectable: true, total: null, unseen: null, uidValidity: '42' },
  ])
  service.applySyncPage(accountId, folderPath, '42', [{
    folderPath, uid, uidValidity: '42', subject: `Subject ${uid}`, from: [{ name: 'Sender', address: 'sender@example.com' }],
    to: [{ name: 'Owner', address: 'owner@example.com' }], date: '2026-12-20T08:00:00.000+00:00', preview: 'Preview', seen: false, flagged: false, hasAttachments: false,
  }])
  const row = (service as any).store.get('SELECT id FROM messages WHERE folder_id = (SELECT id FROM folders WHERE account_id = ? AND path = ?) AND uid = ?', accountId, folderPath, uid) as { id: string }
  service.storeHydratedBody(row.id, hydrated(uid))
  return row.id
}

test('first sync uses the server UIDVALIDITY instead of a fabricated 1; a changed validity reindexes', async t => {
  const env = makeService(t, { syncValidity: '42' })
  const account = await env.service.addAccount(owner, accountInput)
  const synced = await env.service.syncMailbox(owner, account.id)
  assert.deepEqual(synced, { folders: 2, stored: 0, folderPath: 'INBOX' })
  assert.deepEqual(env.calls.syncPageValidity, ['42'])
  const folder = env.store.get<{ uid_validity: string | null }>("SELECT uid_validity FROM folders WHERE account_id = ? AND path = 'INBOX'", account.id)!
  assert.equal(folder.uid_validity, '42')

  // Server rotated UIDVALIDITY to 99: listFolders and the read use the fresh value.
  env.calls.syncPageValidity.length = 0
  const rotated = makeService(t, { syncValidity: '99' })
  const account2 = await rotated.service.addAccount(owner, accountInput)
  rotated.service.replaceFolders(account2.id, [{ path: 'INBOX', name: 'INBOX', delimiter: '/', role: 'inbox', selectable: true, total: null, unseen: null, uidValidity: '42' }])
  await rotated.service.syncMailbox(owner, account2.id)
  assert.deepEqual(rotated.calls.syncPageValidity, ['99'])
  assert.equal(rotated.store.get<{ uid_validity: string | null }>('SELECT uid_validity FROM folders WHERE account_id = ?', account2.id)?.uid_validity, '99')
})

test('assistant account authorization matrix blocks every unauthorized search/list path', async t => {
  const env = makeService(t)
  const a = await env.service.addAccount(owner, accountInput)
  const b = await env.service.addAccount(owner, { ...accountInput, email: 'second@example.com' })
  const msgA = seed(env.service, a.id, 10)
  seed(env.service, b.id, 20)
  const folderA = env.store.get<{ id: string }>("SELECT id FROM folders WHERE account_id = ? AND path = 'INBOX'", a.id)!
  const folderB = env.store.get<{ id: string }>("SELECT id FROM folders WHERE account_id = ? AND path = 'INBOX'", b.id)!

  // Nothing is granted yet: the assistant sees no accounts and no messages.
  assert.deepEqual(await env.service.listAccounts(agentA), [])
  await assert.rejects(env.service.searchMessages(agentA, { limit: 10 }), (e: unknown) => e instanceof MailError && e.code === 'invalid_request')
  await assert.rejects(env.service.searchMessages(agentA, { folderId: folderA.id }), (e: unknown) => e instanceof MailError && e.code === 'forbidden')
  await assert.rejects(env.service.listMessages(agentA, { folderId: folderA.id }), (e: unknown) => e instanceof MailError && e.code === 'forbidden')
  await assert.rejects(env.service.searchMessages(agentA, { accountId: b.id }), (e: unknown) => e instanceof MailError && e.code === 'forbidden')
  assert.deepEqual(await env.service.listAccounts(agentB), [])
  await assert.rejects(env.service.searchMessages(agentB, { folderId: folderA.id }), (e: unknown) => e instanceof MailError && e.code === 'forbidden')

  // Grant read on A only; grants are account-level assistant permissions, so both assistants may use A but not B.
  await env.service.setGrant(owner, a.id, { read: true, draft: false, organize: false, trash: false })
  const visible = await env.service.listAccounts(agentA)
  assert.deepEqual(visible.map(v => v.id), [a.id])
  const byAccount = await env.service.searchMessages(agentA, { accountId: a.id })
  assert.deepEqual(byAccount.items.map(m => m.id), [msgA])
  const byFolder = await env.service.searchMessages(agentA, { folderId: folderA.id })
  assert.deepEqual(byFolder.items.map(m => m.id), [msgA])
  const listed = await env.service.listMessages(agentA, { folderId: folderA.id })
  assert.deepEqual(listed.items.map(m => m.id), [msgA])
  // folderId and accountId must agree; B stays inaccessible.
  await assert.rejects(env.service.searchMessages(agentA, { accountId: a.id, folderId: folderB.id }), (e: unknown) => e instanceof MailError && e.code === 'invalid_request')
  await assert.rejects(env.service.searchMessages(agentA, { folderId: folderB.id }), (e: unknown) => e instanceof MailError && e.code === 'forbidden')
  await assert.rejects(env.service.listMessages(agentA, { accountId: b.id }), (e: unknown) => e instanceof MailError && e.code === 'forbidden')
  // Owner still searches all accounts and sees both.
  const all = await env.service.searchMessages(owner, { limit: 10 })
  assert.equal(all.items.length, 2)
  // Agent B still cannot touch B (no grant there) but can use the granted A.
  assert.deepEqual((await env.service.listAccounts(agentB)).map(v => v.id), [a.id])
  await assert.rejects(env.service.searchMessages(agentB, { folderId: folderB.id }), (e: unknown) => e instanceof MailError && e.code === 'forbidden')

  // Revoking read removes both list visibility and folder access.
  await env.service.setGrant(owner, a.id, { read: false, draft: false, organize: false, trash: false })
  assert.deepEqual(await env.service.listAccounts(agentA), [])
  await assert.rejects(env.service.searchMessages(agentA, { folderId: folderA.id }), (e: unknown) => e instanceof MailError && e.code === 'forbidden')
  await assert.rejects(env.service.searchMessages(agentA, { accountId: a.id }), (e: unknown) => e instanceof MailError && e.code === 'forbidden')
  await assert.rejects(env.service.listMessages(agentA, { folderId: folderA.id }), (e: unknown) => e instanceof MailError && e.code === 'forbidden')
  assert.equal((await env.service.searchMessages(owner, { folderId: folderA.id })).items.length, 1)
})

test('pending delivery semantics: partial is terminal and removable; queued blocks removal', async t => {
  let mode: 'partial' | 'sent' = 'partial'
  const env = makeService(t, { transport: { async deliver(job: any) {
    if (mode === 'partial') return { accepted: [job.recipients[0]], rejected: job.recipients.slice(1) }
    return { accepted: [...job.recipients], rejected: [] }
  } } })
  const account = await env.service.addAccount(owner, accountInput)
  const draft = await env.service.createDraft(owner, { accountId: account.id, kind: 'new', to: ['one@example.com', 'two@example.com'], subject: 'Pending', body: 'Body', requestId: 'pending-1' })
  const req = await env.service.requestSend(owner, draft.id, 1, 'pending-req')
  const confirmed = await env.service.confirmSend(owner, req.id, 1, req.digest)
  const jobId = confirmed.jobId as string
  // Confirmed but queued: removing the account is refused.
  await assert.rejects(env.service.removeAccount(owner, account.id, true), (e: unknown) => e instanceof MailError && e.code === 'needs_user_confirmation')
  assert.equal(env.store.pendingDeliveryCount(account.id), 1)
  mode = 'partial'
  assert.equal((await env.service.deliverJob(jobId)).status, 'partial')
  assert.equal(env.store.pendingDeliveryCount(account.id), 0)
  // A terminal partial has evidence and no reconciliation path; it no longer blocks removal.
  assert.deepEqual(await env.service.removeAccount(owner, account.id, true), { removed: account.id })
})

test('message change idempotency replays without a second live operation; requestSend replays in its transaction', async t => {
  const env = makeService(t)
  const account = await env.service.addAccount(owner, accountInput)
  const msgId = seed(env.service, account.id, 10)
  await env.service.setGrant(owner, account.id, { read: true, draft: true, organize: true, trash: true })
  const first = await env.service.updateMessages(owner, { messageIds: [msgId], seen: true }, 'change-1')
  assert.equal(env.calls.flags, 1)
  const replay = await env.service.updateMessages(owner, { messageIds: [msgId], seen: true }, 'change-1')
  assert.deepEqual(replay, first)
  assert.equal(env.calls.flags, 1, 'same requestId does not move/flag twice')
  await assert.rejects(env.service.updateMessages(owner, { messageIds: [msgId], flagged: true }, 'change-1'), (e: unknown) => e instanceof MailError && e.code === 'revision_conflict')
  await env.service.trashMessages(owner, { messageIds: [msgId], requestId: 'trash-1' })
  assert.equal(env.calls.move, 1)
  await env.service.trashMessages(owner, { messageIds: [msgId], requestId: 'trash-1' })
  assert.equal(env.calls.move, 1, 'replaying trash does not move twice')

  const draft = await env.service.createDraft(owner, { accountId: account.id, kind: 'new', to: ['bob@example.com'], subject: 'x', body: 'y', requestId: 'draft-1' })
  const r1 = await env.service.requestSend(owner, draft.id, 1, 'send-1')
  const r2 = await env.service.requestSend(owner, draft.id, 1, 'send-1')
  assert.equal(r1.id, r2.id)
  assert.equal(env.store.get<{ n: number }>('SELECT count(*) AS n FROM send_requests')?.n, 1)
})

test('settings writes one audit record and reports the effective request limit', async t => {
  const env = makeService(t)
  const account = await env.service.addAccount(owner, accountInput)
  assert.ok(account)
  const before = await env.service.getOperations(owner, 0, 100)
  await env.service.setSettings(owner, { retentionDays: 7, remoteImagePolicy: 'allow' })
  const after = await env.service.getOperations(owner, 0, 100)
  const lastBefore = before.items.at(-1)?.seq ?? 0
  const changes = after.items.filter(op => op.seq > lastBefore && op.action === 'settings.update')
  assert.equal(changes.length, 1, 'one settings change writes exactly one audit record')
  const settings = await env.service.getSettings(owner)
  assert.equal(settings.retentionDays, 7)
  assert.equal(settings.maxRequestBytes, 48 * 1024 * 1024)
  assert.equal(env.store.get<{ n: number }>("SELECT count(*) AS n FROM operations WHERE action = 'settings.update'")?.n, 1)
  // Retention pruning runs during sync as well as activation/settings save.
  env.store.setMessageBodyState(seed(env.service, account.id, 11), 'summary', new Date().toISOString())
})

test('delivery queue and delivery job queries enforce owner and ownership boundaries', async t => {
  const env = makeService(t, { transport: { async deliver(job: any) { return { accepted: [...job.recipients], rejected: [] } } } })
  const account = await env.service.addAccount(owner, accountInput)
  await env.service.setGrant(owner, account.id, { read: true, draft: true, organize: false, trash: false })
  // Agent-created draft and request: owner confirms, producing a job.
  const agentDraft = await env.service.createDraft(agentA, { accountId: account.id, kind: 'new', to: ['bob@example.com'], subject: 'Agent', body: 'Body', requestId: 'agent-draft' })
  const req = await env.service.requestSend(agentA, agentDraft.id, 1, 'agent-req')
  assert.equal(req.requestedBy, 'agent')
  const confirmed = await env.service.confirmSend(owner, req.id, 1, req.digest)
  const jobId = confirmed.jobId as string
  await assert.rejects(env.service.deliverQueue(agentA), (e: unknown) => e instanceof MailError && e.code === 'forbidden')
  assert.equal((await env.service.getDeliveryJob(agentA, jobId)).id, jobId, 'owning assistant may read its own job')
  await assert.rejects(env.service.getDeliveryJob(agentB, jobId), (e: unknown) => e instanceof MailError && e.code === 'forbidden')
  // A user-requested job is not available to an assistant holding draft permission.
  const userDraft = await env.service.createDraft(owner, { accountId: account.id, kind: 'new', to: ['carol@example.com'], subject: 'User', body: 'Body', requestId: 'user-draft' })
  const userReq = await env.service.requestSend(owner, userDraft.id, 1, 'user-req')
  const userJob = (await env.service.confirmSend(owner, userReq.id, 1, userReq.digest)).jobId as string
  await assert.rejects(env.service.getDeliveryJob(agentA, userJob), (e: unknown) => e instanceof MailError && e.code === 'forbidden')
  assert.equal((await env.service.deliverQueue(owner)).length, 2)
})

test('legacy body-only reply drafts keep the server quote when updated with blocks', async t => {
  const env = makeService(t)
  const account = await env.service.addAccount(owner, accountInput)
  const sourceId = seed(env.service, account.id, 10)
  const draft = await env.service.createDraft(owner, { accountId: account.id, kind: 'reply', sourceMessageId: sourceId, body: 'My reply', requestId: 'reply-body-only' })
  assert.equal(draft.blocks.length > 0, true)
  const updated = await env.service.updateDraft(owner, { draftId: draft.id, expectedRevision: draft.revision, blocks: [{ id: 'p1', rev: 1, type: 'paragraph', inline: [{ type: 'text', text: 'Edited reply' }] }] })
  const quoteBlocks = updated.blocks.filter(b => b.id.startsWith('quote-'))
  assert.ok(quoteBlocks.length > 0, 'server quote blocks are kept and marked quote-*')
  assert.ok(updated.blocks.slice(-quoteBlocks.length).every(b => b.id.startsWith('quote-')), 'quote stays at the end')
  assert.match(updated.body, /On 2026-12-20, Sender <sender@example\.com> wrote:/)
  assert.match(updated.body, /> Original body line 1/)
})

test('preview documents block remote images and carry CSP while outgoing mail keeps image URLs', () => {
  const image: Block = { id: 'img-1', rev: 1, type: 'image', url: 'https://tracker.example/pixel.png', caption: 'Logo' }
  const paragraph: Block = { id: 'p-1', rev: 1, type: 'paragraph', inline: [{ type: 'text', text: 'Hi' }] }
  const preview = draftPreview([paragraph, image], '', 'Preview')
  assert.match(preview.html, /http-equiv="Content-Security-Policy"/)
  assert.match(preview.html, /default-src 'none'/)
  assert.match(preview.html, /img-src data: cid:/)
  assert.match(preview.html, /style-src 'unsafe-inline'/)
  assert.match(preview.html, /data-dsh-mail-preview-blocked="image"/)
  assert.match(preview.html, /data-dsh-mail-blocked-src="https:\/\/tracker\.example\/pixel\.png"/)
  assert.equal(/<img[^>]+\ssrc="https?:/i.test(preview.html), false, 'preview HTML has no loadable remote image src')
  assert.match(preview.html, /<meta name="referrer" content="no-referrer">/)
  const outgoing = renderEmailHtml([paragraph, image])
  assert.match(outgoing, /<img src="https:\/\/tracker\.example\/pixel\.png"/)
  assert.equal(outgoing.includes('Content-Security-Policy'), false)
})

test('storageDomain receives settings when the host provides it; SQLite remains the fallback', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-mail-domain-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const records = new Map<string, unknown>()
  let closed = 0
  let opened = 0
  const facility = {
    async open() {
      opened += 1
      return {
        table() { return { get: (key: string) => records.get(key), put: async (key: string, value: unknown) => { records.set(key, value) } } },
        async close() { closed += 1 },
      }
    },
  }
  const resources = createHostResources({
    config: { dataDir: dir },
    storageDomain: facility as never,
    overrides: { credentials: new MemoryCredentialStore(), operations: null, transport: null },
  })
  t.after(() => resources.dispose())
  const before = await resources.invoke(service => service.getSettings(resources.ownerActor()))
  assert.equal(opened, 1)
  assert.ok(records.get('cache'), 'initial SQLite settings are migrated into the domain on first open')
  await resources.invoke(service => service.setSettings(resources.ownerActor(), { retentionDays: 7, aiEnabled: false }))
  const record = records.get('cache') as { retentionDays: number; aiEnabled: boolean }
  assert.equal(record.retentionDays, 7)
  assert.equal(record.aiEnabled, false)
  const after = await resources.invoke(service => service.getSettings(resources.ownerActor()))
  assert.equal(after.retentionDays, 7)
  assert.equal(after.aiEnabled, false)
  assert.equal(before.aiEnabled, true)
  await resources.dispose()
  assert.equal(closed, 1)
})

test('host request limit defaults to cover the 32 MiB attachment ceiling and smaller limits reject with 413', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-mail-limit-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const resources = createHostResources({ config: { dataDir: dir }, overrides: { credentials: new MemoryCredentialStore(), operations: null, transport: null } })
  t.after(() => resources.dispose())
  assert.equal(resources.config.maxRequestBytes, 48 * 1024 * 1024)
  const tiny = createHostResources({ config: { dataDir: dir + '-tiny', maxRequestBytes: 2048 }, overrides: { credentials: new MemoryCredentialStore(), operations: null, transport: null } })
  t.after(() => tiny.dispose())
  assert.equal(tiny.config.maxRequestBytes, 2048)
  assert.equal((await tiny.invoke(service => service.getSettings(tiny.ownerActor()))).maxRequestBytes, 2048)
})

test('updating a draft with an empty recipient list is accepted so autosave before addressing does not 400', async t => {
  const env = makeService(t)
  const account = await env.service.addAccount(owner, accountInput)
  const created = await env.service.createDraft(owner, { accountId: account.id, kind: 'new', to: [], subject: '', blocks: [], requestId: 'empty-to-create' })
  const updated = await env.service.updateDraft(owner, { draftId: created.id, expectedRevision: 1, to: [], subject: 'Draft heading', blocks: [{ id: 'p1', rev: 1, type: 'paragraph', inline: [{ type: 'text', text: 'Body' }] }], requestId: 'empty-to-update' })
  assert.equal(updated.revision, 2)
  assert.deepEqual(updated.to, [])
  assert.equal(updated.subject, 'Draft heading')
  // Sending still requires a recipient.
  await assert.rejects(env.service.requestSend(owner, created.id, 2, 'empty-to-send'), (e: unknown) => e instanceof MailError && e.code === 'invalid_request')
})

test('hydrating a message fills the list preview from the body and keeps existing preview when empty', async t => {
  const env = makeService(t, { hydrate: async () => ({ ...hydrated(10), bodyText: '  First line of the rich body\n\nSecond paragraph that should collapse  into one preview line.  ' }) })
  const account = await env.service.addAccount(owner, accountInput)
  env.service.replaceFolders(account.id, [{ path: 'INBOX', name: 'INBOX', delimiter: '/', role: 'inbox', selectable: true, total: null, unseen: null, uidValidity: '42' }])
  env.service.applySyncPage(account.id, 'INBOX', '42', [{ folderPath: 'INBOX', uid: 10, uidValidity: '42', subject: 'Rich', from: [{ name: 'Sender', address: 'sender@example.com' }], to: [{ name: 'Owner', address: 'owner@example.com' }], date: '2026-12-20T08:00:00.000+00:00', preview: null, seen: false, flagged: false, hasAttachments: false }])
  const row = env.store.get<{ id: string; folder_id: string }>('SELECT id, folder_id FROM messages WHERE uid = 10')!
  assert.equal((await env.service.listMessages(owner, { folderId: row.folder_id })).items[0]?.preview, '')
  await env.service.getMessage(owner, row.id)
  const list = await env.service.listMessages(owner, { folderId: row.folder_id })
  assert.equal(list.items[0]?.preview, 'First line of the rich body Second paragraph that should collapse into one preview line.')
  assert.equal((list.items[0]?.preview ?? '').length <= 160, true)
  // A long body is truncated to 160 characters with no newline.
  assert.equal(messagePreview('', 'x'.repeat(400)).length, 160)
  assert.equal(messagePreview('keep me', '   '), 'keep me')
})

test('pending send review count reports pending requests to the owner only', async t => {
  const env = makeService(t)
  const account = await env.service.addAccount(owner, accountInput)
  const draft = await env.service.createDraft(owner, { accountId: account.id, kind: 'new', to: ['bob@example.com'], subject: 'P', body: 'Body', requestId: 'count-draft' })
  assert.equal(await env.service.countPendingSendRequests(owner), 0)
  await env.service.requestSend(owner, draft.id, 1, 'count-send')
  assert.equal(await env.service.countPendingSendRequests(owner), 1)
  await assert.rejects(env.service.countPendingSendRequests(agentA), (e: unknown) => e instanceof MailError && e.code === 'forbidden')
})

test('server quote cannot replace user blocks: incoming quote-* ids are dropped and saved quotes stay appended', async t => {
  const env = makeService(t)
  const account = await env.service.addAccount(owner, accountInput)
  const sourceId = seed(env.service, account.id, 10)
  const created = await env.service.createDraft(owner, { accountId: account.id, kind: 'reply', sourceMessageId: sourceId, blocks: [{ id: 'my-1', rev: 1, type: 'paragraph', inline: [{ type: 'text', text: 'Reply body' }] }], requestId: 'quote-create' })
  const serverQuote = created.blocks.filter(block => block.id.startsWith('quote-'))
  assert.ok(serverQuote.length > 0, 'reply create appends a server quote')
  const updated = await env.service.updateDraft(owner, {
    draftId: created.id, expectedRevision: created.revision,
    blocks: [{ id: 'my-1', rev: 2, type: 'paragraph', inline: [{ type: 'text', text: 'Edited reply body' }] }, { id: 'quote-forged', rev: 1, type: 'paragraph', inline: [{ type: 'text', text: 'forged' }] }],
    requestId: 'quote-update',
  })
  const ids = updated.blocks.map(block => block.id)
  assert.equal(ids[0], 'my-1')
  assert.equal(ids.some(id => id === 'quote-forged'), false, 'client cannot inject quote blocks')
  assert.deepEqual(updated.blocks.filter(block => block.id.startsWith('quote-')).map(block => block.id), serverQuote.map(block => block.id))
  assert.equal(JSON.stringify(updated.blocks[0]).includes('Edited reply body'), true)
})

test('removing an account with a queued delivery carries a pending_delivery reason for actionable UI copy', async t => {
  const env = makeService(t, { transport: { async deliver(job: any) { return { accepted: [...job.recipients], rejected: [] } } } })
  const account = await env.service.addAccount(owner, accountInput)
  const draft = await env.service.createDraft(owner, { accountId: account.id, kind: 'new', to: ['bob@example.com'], subject: 'P', body: 'Body', requestId: 'pending-reason-draft' })
  const req = await env.service.requestSend(owner, draft.id, 1, 'pending-reason-send')
  await env.service.confirmSend(owner, req.id, 1, req.digest)
  await assert.rejects(env.service.removeAccount(owner, account.id, true), (e: unknown) => e instanceof MailError && e.code === 'needs_user_confirmation' && (e.detail as { reason?: string } | undefined)?.reason === 'pending_delivery')
})
