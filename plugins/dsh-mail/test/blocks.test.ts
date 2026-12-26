import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { exportMarkdown, type Block } from '../src/vendor/blocks/index.ts'
import { simpleParser } from 'mailparser'
import { projectToolSchema } from '@deepseek-ai/dsh-tools'
import { MailStore, PrivateBlobStore } from '../src/storage/sqlite.ts'
import { MemoryCredentialStore } from '../src/runtime/credentials.ts'
import { MailService } from '../src/service/mail-service.ts'
import { MailError } from '../src/domain/errors.ts'
import { DraftMimeComposer } from '../src/protocol/mime.ts'
import { contentDigest } from '../src/protocol/content-digest.ts'
import { DRAFT_BLOCK_LIMITS, isBlankBlocks, plainTextToBlocks, resolveDraftBlocks, validateDraftBlocks } from '../src/domain/blocks.ts'
import { draftPreview } from '../src/domain/preview.ts'
import { createHostResources } from '../src/host/resources.ts'
import { dispatchMail } from '../src/host/http.ts'
import { createMailTools } from '../src/tools/index.ts'
import type { Account, AccountInput, Actor, HydratedBody, SendSnapshot } from '../src/domain/types.ts'

const owner: Actor = { kind: 'user', id: 'owner' }
const accountInput: AccountInput = {
  email: 'dylan@example.com', displayName: 'Dylan',
  imapHost: 'imap.example.com', imapPort: 993, imapSecure: true,
  smtpHost: 'smtp.example.com', smtpPort: 465, smtpSecure: true,
  imapUsername: 'imap-login', imapPassword: 'imap-secret',
  smtpUsername: 'smtp-login', smtpPassword: 'smtp-secret',
}

const P = (id: string, text: string): Block => ({
  id, rev: 1, type: 'paragraph', inline: text === '' ? [] : [{ type: 'text', text }],
})
const H = (id: string, text: string, level = 1): Block => ({
  id, rev: 1, type: 'heading', level, inline: [{ type: 'text', text }],
})

const fakeOps = {
  async test() { return { imap: true, smtp: true } },
  async updateFlags() { return true },
  async moveMessage() { return undefined },
  async hydrate() { throw new Error('hydrate is exercised in protocol tests') },
  async listFolders() { return [] },
  async readSyncPage() { return { uidValidity: '1', exists: 0, messages: [], done: true } },
}
const fakeMime = {
  compose(snapshot: { draftId: string; subject: string; body: string }, _from: unknown, domain: string) {
    const id = `<job-${snapshot.draftId.slice(0, 8)}@${domain}>`
    return { rfcMessageId: id, raw: Buffer.from(`Message-ID: ${id}\r\nSubject: ${snapshot.subject}\r\n\r\n${snapshot.body}`) }
  },
}

const isCode = (code: string) => (error: unknown) => error instanceof MailError && error.code === code
const isInvalid = (message: string) => (error: unknown) =>
  error instanceof MailError && error.code === 'invalid_request' && error.message === message

function make(t: test.TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-mail-blocks-'))
  const file = join(dir, 'mail.sqlite')
  const store = new MailStore(file)
  const credentials = new MemoryCredentialStore()
  const blobs = new PrivateBlobStore(join(dir, 'blobs'))
  let now = '2026-12-19T09:00:00.000Z'
  const service = new MailService({
    store, credentials, blobs, operations: fakeOps, transport: null,
    mime: fakeMime, now: () => now,
  })
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }) })
  return { dir, file, store, credentials, blobs, service, tick: () => { now = new Date(Date.parse(now) + 1000).toISOString() } }
}

async function readyAccount(t: test.TestContext) {
  const env = make(t)
  const account = await env.service.addAccount(owner, accountInput)
  env.service.replaceFolders(account.id, [{ path: 'INBOX', name: '收件箱', delimiter: '/', role: 'inbox', selectable: true }])
  return { ...env, account }
}

async function seedMessage(env: Awaited<ReturnType<typeof readyAccount>>, uid = 10) {
  env.service.applySyncPage(env.account.id, 'INBOX', '42', [{
    folderPath: 'INBOX', uid, uidValidity: '42', subject: 'Q4 报价单',
    from: [{ name: '李工', address: 'li@example.com' }],
    to: [{ name: 'Dylan', address: 'dylan@example.com' }],
    date: '2026-12-18T08:00:00.000+08:00', preview: 'Please review the budget',
    seen: false, flagged: false, hasAttachments: true,
  }])
  const row = env.store.get<{ id: string }>('SELECT id FROM messages WHERE uid = ?', uid)!
  const body = {
    subject: 'Q4 报价单',
    from: [{ name: '李工', address: 'li@example.com' }],
    to: [{ name: 'Dylan', address: 'dylan@example.com' }],
    cc: [], bcc: [], replyTo: [],
    rfcMessageId: `<${uid}@example.com>`, inReplyTo: null, references: [],
    date: '2026-12-18T08:00:00.000+08:00',
    bodyText: 'Please review the budget.\n\nThanks,\nLi', bodyHtml: null,
    remoteImagesBlocked: 0,
    attachments: [{
      filename: 'quote.txt', contentType: 'text/plain', contentDisposition: 'attachment',
      contentId: null, size: 8, bytes: Buffer.from('10 USD\r\n'), isImage: false,
    }],
  } as HydratedBody
  env.service.storeHydratedBody(row.id, body)
  return row.id
}

test('v4 migration keeps old text drafts readable and derives paragraph blocks on read', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-mail-blocks-migrate-'))
  const file = join(dir, 'mail.sqlite')
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const credentials = new MemoryCredentialStore()
  const blobs = new PrivateBlobStore(join(dir, 'blobs'))

  // Leave the database the way the previous release stored drafts: schema version 3, no blocks_json column.
  let store = new MailStore(file)
  const before = new MailService({ store, credentials, blobs, operations: fakeOps, transport: null, mime: fakeMime })
  const account = await before.addAccount(owner, accountInput)
  const legacyBody = '第一行\n第二行\n\n第二段'
  const old = await before.createDraft(owner, { accountId: account.id, kind: 'new', to: ['bob@example.net'], subject: '旧草稿', body: legacyBody, requestId: 'legacy-draft' })
  assert.equal(store.get<{ blocks_json: string }>('SELECT blocks_json FROM drafts WHERE id = ?', old.id)?.blocks_json, '[]')
  store.close()

  const raw = new DatabaseSync(file)
  raw.exec('ALTER TABLE drafts DROP COLUMN blocks_json; PRAGMA user_version = 3;')
  raw.close()

  store = new MailStore(file)
  t.after(() => store.close())
  assert.equal(store.get<{ user_version: number }>('PRAGMA user_version')?.user_version, 4)
  const column = store.all<{ name: string; dflt_value: string | null; notnull: number }>('PRAGMA table_info(drafts)').find(c => c.name === 'blocks_json')
  assert.ok(column)
  assert.equal(column.dflt_value, "'[]'")
  assert.equal(column.notnull, 1)
  assert.equal(store.get<{ blocks_json: string }>('SELECT blocks_json FROM drafts WHERE id = ?', old.id)?.blocks_json, '[]')

  const service = new MailService({ store, credentials, blobs, operations: fakeOps, transport: null, mime: fakeMime })
  const read = await service.getDraft(owner, old.id)
  assert.equal(read.body, legacyBody)
  assert.deepEqual(read.blocks, plainTextToBlocks(legacyBody))
  const first = read.blocks[0]
  assert.equal(first?.type, 'paragraph')
  assert.deepEqual(first?.type === 'paragraph' ? first.inline : [], [
    { type: 'text', text: '第一行' }, { type: 'hardBreak' }, { type: 'text', text: '第二行' },
  ])
  assert.equal(read.blocks[1]?.type, 'paragraph')

  const listed = await service.listDrafts(owner, {})
  const listedLegacy = listed.items.find(d => d.id === old.id)
  assert.ok(listedLegacy)
  assert.equal('blocks' in listedLegacy, false)
  assert.equal('body' in listedLegacy, false)
  assert.equal(listedLegacy.preview, '第一行 第二行 第二段')

  // Corrupt or absent stored trees also fall back to the text body instead of dropping content.
  assert.deepEqual(resolveDraftBlocks('[]', '一段'), plainTextToBlocks('一段'))
  assert.deepEqual(resolveDraftBlocks('{not-json', '一段'), plainTextToBlocks('一段'))
  assert.deepEqual(resolveDraftBlocks('[]', '   '), [])
})

test('draft blocks are canonical storage and derive the text body through create, update and copy', async t => {
  const env = await readyAccount(t)
  const blocks = [H('h1', '季度回顾', 2), P('p1', '第一段')]
  const created = await env.service.createDraft(owner, {
    accountId: env.account.id, kind: 'new', to: ['bob@example.net'], subject: '块树',
    body: '这句应被忽略', blocks, requestId: 'blocks-create',
  })
  assert.deepEqual(created.blocks, blocks)
  assert.equal(created.body, exportMarkdown(blocks))
  assert.equal(created.body.includes('这句应被忽略'), false)
  let raw = env.store.get<{ blocks_json: string; body: string }>('SELECT blocks_json, body FROM drafts WHERE id = ?', created.id)!
  assert.deepEqual(JSON.parse(raw.blocks_json), blocks)
  assert.equal(raw.body, exportMarkdown(blocks))

  // An explicit empty tree wins over a supplied body; no body is required with blocks.
  const empty = await env.service.createDraft(owner, {
    accountId: env.account.id, kind: 'new', to: ['bob@example.net'], subject: '空', body: '不应保留', blocks: [], requestId: 'blocks-empty',
  })
  assert.deepEqual(empty.blocks, [])
  assert.equal(empty.body, '')
  raw = env.store.get<{ blocks_json: string; body: string }>('SELECT blocks_json, body FROM drafts WHERE id = ?', empty.id)!
  assert.equal(raw.blocks_json, '[]')

  // Legacy body-only path keeps the text verbatim and derives paragraph blocks on read.
  const legacyBody = '第一行\n第二行\n\n第二段'
  const legacy = await env.service.createDraft(owner, {
    accountId: env.account.id, kind: 'new', to: ['bob@example.net'], subject: '旧路径', body: legacyBody, requestId: 'legacy-body',
  })
  assert.equal(legacy.body, legacyBody)
  assert.deepEqual(legacy.blocks, plainTextToBlocks(legacyBody))
  raw = env.store.get<{ blocks_json: string; body: string }>('SELECT blocks_json, body FROM drafts WHERE id = ?', legacy.id)!
  assert.equal(raw.blocks_json, '[]')
  assert.equal(raw.body, legacyBody)

  // Blocks-only update derives body and bumps revision; a replay with the same request id is idempotent.
  const replaced = [P('p2', '新的正文'), H('h2', '新标题', 1)]
  const updated = await env.service.updateDraft(owner, {
    draftId: created.id, expectedRevision: 1, blocks: replaced, body: '同样被忽略', requestId: 'blocks-update-1',
  })
  assert.equal(updated.revision, 2)
  assert.deepEqual(updated.blocks, replaced)
  assert.equal(updated.body, exportMarkdown(replaced))
  raw = env.store.get<{ blocks_json: string; body: string }>('SELECT blocks_json, body FROM drafts WHERE id = ?', created.id)!
  assert.deepEqual(JSON.parse(raw.blocks_json), replaced)
  assert.equal(raw.body, exportMarkdown(replaced))
  const replay = await env.service.updateDraft(owner, {
    draftId: created.id, expectedRevision: 1, blocks: replaced, body: '同样被忽略', requestId: 'blocks-update-1',
  })
  assert.equal(replay.revision, 2)

  // Updating blocks and body together gives blocks precedence.
  const again = await env.service.updateDraft(owner, {
    draftId: created.id, expectedRevision: 2, body: '旧文本覆盖', blocks: [P('p3', '再次')],
  })
  assert.equal(again.revision, 3)
  assert.equal(again.body, '再次')
  assert.deepEqual(again.blocks, [P('p3', '再次')])

  // Copy preserves the block tree and body.
  const copy = await env.service.copyDraft(owner, created.id, 'blocks-copy')
  assert.notEqual(copy.id, created.id)
  assert.deepEqual(copy.blocks, again.blocks)
  assert.equal(copy.body, again.body)
  const copyRaw = env.store.get<{ blocks_json: string }>('SELECT blocks_json FROM drafts WHERE id = ?', copy.id)!
  assert.deepEqual(JSON.parse(copyRaw.blocks_json), again.blocks)

  // A body-only update returns to the legacy path and clears the stored tree.
  const back = await env.service.updateDraft(owner, { draftId: created.id, expectedRevision: 3, body: '旧式正文\n\n下一段' })
  assert.equal(back.revision, 4)
  assert.equal(back.body, '旧式正文\n\n下一段')
  assert.deepEqual(back.blocks, plainTextToBlocks(back.body))
  raw = env.store.get<{ blocks_json: string; body: string }>('SELECT blocks_json, body FROM drafts WHERE id = ?', created.id)!
  assert.equal(raw.blocks_json, '[]')
})

test('reply and forward append the source quote after user blocks and keep body derived', async t => {
  const env = await readyAccount(t)
  const msgId = await seedMessage(env)
  const draft = await env.service.createDraft(owner, {
    accountId: env.account.id, kind: 'reply', sourceMessageId: msgId,
    blocks: [P('p1', '收到，我来看看')], requestId: 'reply-blocks',
  })
  assert.equal(draft.blocks[0]?.id, 'p1')
  assert.ok(draft.blocks.length > 1)
  const quoted = draft.blocks.slice(1)
  assert.ok(quoted.every(block => block.id.startsWith('quote-')))
  assert.ok(quoted.some(block => block.type === 'paragraph' && JSON.stringify(block.inline).includes('Please review the budget.')))
  assert.equal(draft.body, exportMarkdown(draft.blocks))
  assert.ok(draft.body.startsWith('收到，我来看看'))
  assert.ok(draft.body.includes('Please review the budget.'))
  const raw = env.store.get<{ blocks_json: string }>('SELECT blocks_json FROM drafts WHERE id = ?', draft.id)!
  assert.deepEqual(JSON.parse(raw.blocks_json), draft.blocks)

  // Empty user blocks still get the server-owned quote, and forwards include the attachment note.
  const forward = await env.service.createDraft(owner, {
    accountId: env.account.id, kind: 'forward', sourceMessageId: msgId,
    to: ['bob@example.net'], blocks: [], requestId: 'forward-blocks',
  })
  assert.ok(forward.blocks.length > 0)
  assert.ok(forward.blocks.every(block => block.id.startsWith('quote-')))
  assert.equal(forward.body, exportMarkdown(forward.blocks))
  assert.ok(forward.body.includes('Please review the budget.'))
  assert.ok(forward.body.includes('quote.txt'))

  // The old body-only reply path keeps its text and derives paragraph blocks on read.
  const legacyReply = await env.service.createDraft(owner, {
    accountId: env.account.id, kind: 'reply', sourceMessageId: msgId, body: '收到', requestId: 'reply-body',
  })
  assert.ok(legacyReply.body.includes('Please review the budget.'))
  assert.deepEqual(legacyReply.blocks, plainTextToBlocks(legacyReply.body))

  // Updates that omit or replace the server-owned quote keep the stored quote at the end.
  const originalQuote = draft.blocks.filter(block => block.id.startsWith('quote-'))
  assert.ok(originalQuote.length > 0)
  const userEdit = [P('p1', '收到，我来看看'), H('h1', '补充标题', 2)]
  const updated = await env.service.updateDraft(owner, {
    draftId: draft.id, expectedRevision: draft.revision,
    blocks: userEdit, requestId: 'reply-edit',
  })
  assert.deepEqual(updated.blocks, [...userEdit, ...originalQuote])
  assert.equal(updated.body, exportMarkdown(updated.blocks))
  assert.ok(updated.body.startsWith('收到，我来看看'))

  const firstQuote = originalQuote[0]!
  const tamperedQuote: Block = {
    id: firstQuote.id, rev: 9, type: 'paragraph', inline: [{ type: 'text', text: '被篡改的引用' }],
  }
  const replaced = await env.service.updateDraft(owner, {
    draftId: draft.id, expectedRevision: updated.revision,
    blocks: [...userEdit, tamperedQuote], requestId: 'reply-edit-quote',
  })
  assert.deepEqual(replaced.blocks, [...userEdit, ...originalQuote])
  assert.equal(replaced.body.includes('被篡改的引用'), false)
})

test('re-appending the quote after a reply edit is revalidated against block limits', async t => {
  const env = await readyAccount(t)
  const msgId = await seedMessage(env)
  const base = await env.service.createDraft(owner, {
    accountId: env.account.id, kind: 'reply', sourceMessageId: msgId,
    blocks: [P('p1', '正文')], requestId: 'reply-limit-base',
  })
  const quoteCount = base.blocks.filter(block => block.id.startsWith('quote-')).length
  assert.ok(quoteCount > 0)
  const tooManyUserBlocks = Array.from(
    { length: DRAFT_BLOCK_LIMITS.maxBlocks - quoteCount + 1 },
    (_, index) => P(`limit-${index}`, 'x'),
  )

  const countBefore = env.store.get<{ n: number }>('SELECT count(*) AS n FROM drafts')!.n
  await assert.rejects(
    env.service.createDraft(owner, {
      accountId: env.account.id, kind: 'reply', sourceMessageId: msgId,
      blocks: tooManyUserBlocks, requestId: 'reply-limit-create',
    }),
    isInvalid('too many blocks'),
  )
  assert.equal(env.store.get<{ n: number }>('SELECT count(*) AS n FROM drafts')!.n, countBefore)

  // The incoming tree fits by itself, but keeping the stored quote pushes it over the limit.
  await assert.rejects(
    env.service.updateDraft(owner, {
      draftId: base.id, expectedRevision: base.revision,
      blocks: tooManyUserBlocks, requestId: 'reply-limit-update',
    }),
    isInvalid('too many blocks'),
  )
  const unchanged = await env.service.getDraft(owner, base.id)
  assert.equal(unchanged.revision, base.revision)
  assert.deepEqual(unchanged.blocks, base.blocks)
})

test('invalid or oversized block trees are rejected without creating or mutating drafts', async t => {
  const env = await readyAccount(t)
  const base = { accountId: env.account.id, kind: 'new' as const, to: ['bob@example.net'], subject: '校验' }
  const rejected: Array<[string, unknown]> = [
    ['not-an-array', 'not-an-array'],
    ['null', null],
    ['missing-fields', [{}]],
    ['leaf-with-children', [{ ...P('p1', 'x'), children: [] }]],
    ['bad-inline', [{ ...P('p1', ''), inline: [{ type: 'text', text: 123 }] }]],
    ['unknown-type', [{ id: 'x', rev: 1, type: 'unknown' }]],
  ]
  for (const [index, [label, blocks]] of rejected.entries()) {
    await assert.rejects(
      env.service.createDraft(owner, { ...base, blocks: blocks as never, requestId: `bad-${index}` }),
      isInvalid('blocks is invalid'), label,
    )
  }

  const many = Array.from({ length: DRAFT_BLOCK_LIMITS.maxBlocks + 1 }, (_, i) => P(`p${i}`, 'x'))
  await assert.rejects(env.service.createDraft(owner, { ...base, blocks: many, requestId: 'too-many' }), isInvalid('too many blocks'))

  let nested: Block = P('leaf', 'x')
  for (let i = 0; i < DRAFT_BLOCK_LIMITS.maxDepth - 1; i += 1) {
    nested = { id: `t${i}`, rev: 1, type: 'toggle', title: 't', children: [nested] }
  }
  assert.equal(validateDraftBlocks([nested]).length, 1, 'depth at the limit is accepted')
  const tooDeep: Block = { id: 'outer', rev: 1, type: 'toggle', title: 't', children: [nested] }
  await assert.rejects(env.service.createDraft(owner, { ...base, blocks: [tooDeep], requestId: 'too-deep' }), isInvalid('blocks are nested too deeply'))

  const hugeJson: Block = { id: 'huge', rev: 1, type: 'code', code: 'a'.repeat(DRAFT_BLOCK_LIMITS.maxJsonChars + 5) }
  await assert.rejects(env.service.createDraft(owner, { ...base, blocks: [hugeJson], requestId: 'too-large' }), isInvalid('blocks are too large'))

  const longBody: Block = { id: 'long', rev: 1, type: 'code', code: 'a'.repeat(500_005) }
  await assert.rejects(env.service.createDraft(owner, { ...base, blocks: [longBody], requestId: 'body-too-long' }), isInvalid('body is too long'))

  const existing = await env.service.createDraft(owner, {
    accountId: env.account.id, kind: 'new', to: ['bob@example.net'], subject: '原稿', blocks: [P('p1', '原正文')], requestId: 'existing',
  })
  const countBefore = env.store.get<{ n: number }>('SELECT count(*) AS n FROM drafts')!.n
  await assert.rejects(
    env.service.updateDraft(owner, { draftId: existing.id, expectedRevision: 1, blocks: [{ ...P('p1', 'x'), children: [] }] as never }),
    isInvalid('blocks is invalid'),
  )
  const unchanged = await env.service.getDraft(owner, existing.id)
  assert.equal(unchanged.revision, 1)
  assert.equal(unchanged.body, '原正文')
  assert.deepEqual(unchanged.blocks, [P('p1', '原正文')])
  assert.equal(env.store.get<{ n: number }>('SELECT count(*) AS n FROM drafts')!.n, countBefore)
})

test('contentDigest includes blocks while legacy snapshots keep their original digest input', () => {
  const base = {
    from: { name: 'Dylan', address: 'dylan@example.com' },
    to: [{ name: 'Bob', address: 'bob@example.net' }], cc: [], bcc: [],
    subject: '主题', body: '同一正文', attachments: [] as SendSnapshot['attachments'],
  }
  const legacy = { ...base }
  const withBlocks = { ...base, blocks: [P('p1', '同一正文')] }
  const otherBlocks = { ...base, blocks: [P('p1', '另一正文')] }
  const expectedLegacy = createHash('sha256').update(JSON.stringify({
    from: legacy.from, to: legacy.to, cc: legacy.cc, bcc: legacy.bcc,
    subject: legacy.subject, body: legacy.body, attachments: [],
  })).digest('hex')
  assert.equal(contentDigest(legacy), expectedLegacy)
  assert.notEqual(contentDigest(withBlocks), contentDigest(otherBlocks), 'same body with a different tree must not confirm')
  assert.notEqual(contentDigest(withBlocks), contentDigest(legacy))
  assert.equal(contentDigest(withBlocks), contentDigest({ ...base, blocks: [P('p1', '同一正文')] }))
})

test('send snapshot freezes blocks and block edits invalidate the pending review', async t => {
  const env = await readyAccount(t)
  const initial = [P('p1', '初稿')]
  const draft = await env.service.createDraft(owner, {
    accountId: env.account.id, kind: 'new', to: ['bob@example.net'], subject: '快照', blocks: initial, requestId: 'snap-draft',
  })
  const request = await env.service.requestSend(owner, draft.id, 1)
  assert.deepEqual(request.snapshot.blocks, initial)
  assert.equal(request.snapshot.body, exportMarkdown(initial))
  const raw = env.store.get<{ snapshot_json: string }>('SELECT snapshot_json FROM send_requests WHERE id = ?', request.id)!
  assert.deepEqual((JSON.parse(raw.snapshot_json) as SendSnapshot).blocks, initial)

  const edited = await env.service.updateDraft(owner, { draftId: draft.id, expectedRevision: 1, blocks: [P('p1', '改稿')] })
  assert.equal(edited.revision, 2)
  await assert.rejects(env.service.confirmSend(owner, request.id, 1, request.digest), isCode('revision_conflict'))

  const next = await env.service.requestSend(owner, draft.id, 2)
  assert.notEqual(next.digest, request.digest)
  assert.deepEqual(next.snapshot.blocks, [P('p1', '改稿')])
  // A tampered stored block tree fails snapshot verification even if revision, body and digest still match.
  env.store.db.prepare('UPDATE drafts SET blocks_json = ? WHERE id = ?').run(JSON.stringify([P('p1', '被篡改')]), draft.id)
  await assert.rejects(env.service.confirmSend(owner, next.id, 2, next.digest), isCode('revision_conflict'))
  assert.equal((await env.service.getSendRequest(owner, next.id)).status, 'superseded')
})

test('a pending request frozen before blocks existed still confirms or declines with its legacy digest', async t => {
  const env = await readyAccount(t)
  const draft = await env.service.createDraft(owner, {
    accountId: env.account.id, kind: 'new', to: ['bob@example.net'], subject: '旧请求', body: '旧正文\n\n第二段', requestId: 'legacy-request-draft',
  })
  const request = await env.service.requestSend(owner, draft.id, 1)
  const oldSnapshot = { ...request.snapshot } as Partial<SendSnapshot>
  delete oldSnapshot.blocks
  const legacyDigest = createHash('sha256').update(JSON.stringify({
    from: oldSnapshot.from, to: oldSnapshot.to, cc: oldSnapshot.cc, bcc: oldSnapshot.bcc,
    subject: oldSnapshot.subject, body: oldSnapshot.body,
    attachments: [...(oldSnapshot.attachments ?? [])].sort((a, b) => a.id.localeCompare(b.id))
      .map(a => ({ id: a.id, filename: a.filename, contentType: a.contentType, size: a.size, sha256: a.sha256 })),
  })).digest('hex')
  env.store.db.prepare('UPDATE send_requests SET snapshot_json = ?, digest = ? WHERE id = ?')
    .run(JSON.stringify(oldSnapshot), legacyDigest, request.id)
  const confirmed = await env.service.confirmSend(owner, request.id, 1, legacyDigest)
  assert.ok(confirmed.jobId)
  assert.equal(confirmed.status, 'confirmed')

  const secondDraft = await env.service.createDraft(owner, {
    accountId: env.account.id, kind: 'new', to: ['bob@example.net'], subject: '旧请求二', body: '等待确认的旧草稿', requestId: 'legacy-decline-draft',
  })
  const second = await env.service.requestSend(owner, secondDraft.id, 1)
  const secondSnapshot = { ...second.snapshot } as Partial<SendSnapshot>
  delete secondSnapshot.blocks
  env.store.db.prepare('UPDATE send_requests SET snapshot_json = ? WHERE id = ?').run(JSON.stringify(secondSnapshot), second.id)
  const declined = await env.service.declineSend(owner, second.id)
  assert.equal(declined.status, 'declined')
})

test('MIME composer emits multipart/alternative with text and rendered HTML, and falls back for legacy snapshots', async () => {
  const account = {
    id: 'a1', email: 'dylan@example.com', displayName: 'Dylan',
    imapHost: 'imap.example.com', imapPort: 993, imapSecure: true,
    smtpHost: 'smtp.example.com', smtpPort: 465, smtpSecure: true,
    createdAt: '2026-12-19T00:00:00.000Z',
  } as Account
  const blocks: Block[] = [
    H('h1', '周报', 2),
    { id: 'p1', rev: 1, type: 'paragraph', inline: [{ type: 'text', text: '请看 <script>alert(1)</script> & 附件' }] },
  ]
  const body = exportMarkdown(blocks)
  const snapshot: SendSnapshot = {
    draftId: 'd1', revision: 1, accountId: account.id,
    from: { name: 'Dylan', address: 'dylan@example.com' },
    to: [{ name: 'Bob', address: 'bob@example.net' }], cc: [], bcc: [],
    subject: '周报', body, blocks, inReplyTo: null, references: [], attachments: [],
  }
  const composer = new DraftMimeComposer(() => Buffer.from('x'))
  const { raw } = await composer.compose(snapshot, account, 'example.com')
  const rawText = raw.toString('utf8')
  assert.match(rawText, /Content-Type: multipart\/alternative/i)
  assert.match(rawText, /Content-Type: text\/plain/i)
  assert.match(rawText, /Content-Type: text\/html/i)
  const parsed = await simpleParser(raw)
  assert.equal(parsed.text?.replace(/\r\n/g, '\n'), body)
  const html = typeof parsed.html === 'string' ? parsed.html : ''
  assert.ok(html.startsWith('<!DOCTYPE html>'))
  assert.ok(html.includes('<table role="presentation"'))
  assert.ok(html.includes('style="'))
  assert.ok(html.includes('周报'))
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'))
  assert.equal(html.includes('<script>alert(1)</script>'), false)
  assert.equal(/<style[\s>]/i.test(html), false)
  assert.equal(/\sclass=/i.test(html), false)

  // A legacy snapshot without blocks derives paragraphs from the text body.
  const { blocks: _legacyBlocks, ...withoutBlocks } = snapshot as SendSnapshot & { blocks?: Block[] }
  const legacyBody = '旧正文第一段\n\n旧正文第二段'
  const legacy = { ...withoutBlocks, body: legacyBody } as unknown as SendSnapshot
  const parsedLegacy = await simpleParser((await composer.compose(legacy, account, 'example.com')).raw)
  assert.equal(parsedLegacy.text?.replace(/\r\n/g, '\n'), legacyBody)
  const legacyHtml = typeof parsedLegacy.html === 'string' ? parsedLegacy.html : ''
  assert.ok(legacyHtml.includes('旧正文第一段'))
  assert.ok(legacyHtml.includes('旧正文第二段'))
  assert.ok(legacyHtml.includes('<p style="margin:0 0 12px 0;color:#1f2328;">旧正文第一段</p>'))
})

test('draft preview renders stored blocks or falls back to paragraph blocks from legacy text', () => {
  const blocks = [P('p1', '块树正文')]
  const preview = draftPreview(blocks, '被忽略', '主题\r\n注入')
  assert.equal(preview.empty, false)
  assert.deepEqual(preview.blocks, blocks)
  assert.ok(preview.html.includes('块树正文'))
  assert.ok(preview.html.includes('<title>主题  注入</title>'))
  assert.equal(preview.html.includes('被忽略'), false)

  const legacy = draftPreview(undefined, '旧正文\n\n第二段', '旧主题')
  assert.deepEqual(legacy.blocks, plainTextToBlocks('旧正文\n\n第二段'))
  assert.ok(legacy.html.includes('旧正文'))
  assert.ok(legacy.html.includes('第二段'))
  assert.equal(legacy.empty, false)

  const empty = draftPreview([], '   ', '空')
  assert.equal(empty.empty, true)
  assert.deepEqual(empty.blocks, [])
  assert.ok(empty.html.startsWith('<!DOCTYPE html>'))

  // The editor's blank document is one empty paragraph, not only an empty array.
  const blankParagraph = draftPreview([P('p1', '')], '', '空段落')
  assert.equal(blankParagraph.empty, true)
  assert.equal(blankParagraph.blocks.length, 1)
  assert.equal(isBlankBlocks([]), true)
  assert.equal(isBlankBlocks([P('p1', '')]), true)
  assert.equal(isBlankBlocks([P('p1', ''), P('p2', '')]), false)
  assert.equal(isBlankBlocks([P('p1', '正文')]), false)

  const corrupt = draftPreview([{ id: 'bad' }], '正文仍在', '')
  assert.deepEqual(corrupt.blocks, plainTextToBlocks('正文仍在'))
  assert.ok(corrupt.html.includes('正文仍在'))
})

test('HTTP draft routes accept blocks, reject empty updates and return derived drafts', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-mail-blocks-http-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const token = 'blocks-http-owner-token'
  const resources = createHostResources({
    config: { dataDir: dir, maxRequestBytes: 1024 * 1024 },
    overrides: { credentials: new MemoryCredentialStore(), operations: null, transport: null },
  })
  t.after(() => resources.dispose())
  const call = async (path: string, value: unknown, expectedStatus = 200) => {
    const response = await dispatchMail(new Request(`http://localhost${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify(value),
    }), resources, token)
    const payload = await response.json() as any
    assert.equal(response.status, expectedStatus, JSON.stringify(payload))
    return payload
  }
  const account = (await call('/api/mail/accounts/add', accountInput)).data
  const blocks = [P('p1', '路由正文'), H('h1', '标题', 1)]
  const created = (await call('/api/mail/drafts/create', {
    accountId: account.id, kind: 'new', to: ['bob@example.net'], subject: '路由', blocks, requestId: 'http-create-1',
  })).data
  assert.deepEqual(created.blocks, blocks)
  assert.equal(created.body, exportMarkdown(blocks))

  // Updating only blocks is a valid update.
  const updated = (await call('/api/mail/drafts/update', {
    draftId: created.id, expectedRevision: 1, blocks: [P('p2', '仅更新块')], requestId: 'http-update-1',
  })).data
  assert.equal(updated.revision, 2)
  assert.deepEqual(updated.blocks, [P('p2', '仅更新块')])
  assert.equal(updated.body, '仅更新块')

  const fetched = (await call('/api/mail/drafts/get', { draftId: created.id })).data
  assert.deepEqual(fetched.blocks, [P('p2', '仅更新块')])
  const listed = (await call('/api/mail/drafts/list', { accountId: account.id })).data
  const listedItem = listed.items.find((d: any) => d.id === created.id)
  assert.ok(listedItem)
  assert.equal('blocks' in listedItem, false)
  assert.equal('body' in listedItem, false)
  assert.equal(listedItem.preview, '仅更新块')
  assert.equal(listedItem.revision, 2)
  assert.deepEqual(fetched.blocks, [P('p2', '仅更新块')])
  assert.equal(fetched.body, '仅更新块')

  const missingFields = await call('/api/mail/drafts/update', { draftId: created.id, expectedRevision: 2 }, 400)
  assert.equal(missingFields.error.code, 'invalid_request')
  const invalidBlock = await call('/api/mail/drafts/update', {
    draftId: created.id, expectedRevision: 2, blocks: [{}],
  }, 400)
  assert.equal(invalidBlock.error.code, 'invalid_request')
  const tooMany = await call('/api/mail/drafts/create', {
    accountId: account.id, kind: 'new', to: ['bob@example.net'],
    blocks: Array.from({ length: DRAFT_BLOCK_LIMITS.maxBlocks + 1 }, (_, i) => P(`p${i}`, 'x')),
    requestId: 'http-create-too-many',
  }, 400)
  assert.equal(tooMany.error.code, 'invalid_request')
  assert.deepEqual((await call('/api/mail/drafts/get', { draftId: created.id })).data.blocks, [P('p2', '仅更新块')])
})

test('draft tools expose, accept and return block trees while keeping body-only calls working', async t => {
  const env = await readyAccount(t)
  await env.service.setGrant(owner, env.account.id, { read: true, draft: true, organize: false, trash: false })
  const tools = createMailTools(env.service)
  const create = tools.find(tool => tool.name === 'mail_create_draft')!
  const update = tools.find(tool => tool.name === 'mail_update_draft')!
  const get = tools.find(tool => tool.name === 'mail_get_draft')!
  const list = tools.find(tool => tool.name === 'mail_list_drafts')!
  for (const tool of [create, update]) {
    const schema = projectToolSchema(tool, true) as { parameters?: { properties?: Record<string, unknown> } }
    assert.ok(schema.parameters?.properties?.blocks !== undefined, tool.name)
  }
  const exec = () => ({ agent: { id: 'tool-agent' }, signal: new AbortController().signal }) as never
  const blocks = [P('p1', '助手块树')]
  const created = await create.execute({
    accountId: env.account.id, kind: 'new', to: ['bob@example.net'], subject: '工具草稿', blocks, requestId: 'tool-create',
  }, exec()) as any
  assert.deepEqual(created.draft.blocks, blocks)
  assert.equal(created.draft.body, exportMarkdown(blocks))

  const got = await get.execute({ draftId: created.draft.id }, exec()) as any
  assert.deepEqual(got.draft.blocks, blocks)
  const listed = await list.execute({ accountId: env.account.id }, exec()) as any
  const listedItem = listed.items.find((d: any) => d.id === created.draft.id)
  assert.ok(listedItem)
  assert.equal('blocks' in listedItem, false)
  assert.equal('body' in listedItem, false)
  assert.equal(listedItem.preview, '助手块树')

  const updated = await update.execute({
    draftId: created.draft.id, expectedRevision: 1, blocks: [P('p2', '更新块树')],
  }, exec()) as any
  assert.equal(updated.draft.revision, 2)
  assert.deepEqual(updated.draft.blocks, [P('p2', '更新块树')])
  assert.equal(updated.draft.body, '更新块树')
  await assert.rejects(update.execute({ draftId: created.draft.id, expectedRevision: 2, blocks: [{}] }, exec()), isCode('invalid_request'))
  await assert.rejects(update.execute({ draftId: created.draft.id, expectedRevision: 2 }, exec()), /arguments are invalid/)

  const legacy = await create.execute({
    accountId: env.account.id, kind: 'new', to: ['bob@example.net'], subject: '旧工具', body: '旧正文\n\n第二段', requestId: 'tool-create-legacy',
  }, exec()) as any
  assert.equal(legacy.draft.body, '旧正文\n\n第二段')
  assert.deepEqual(legacy.draft.blocks, plainTextToBlocks(legacy.draft.body))
})
