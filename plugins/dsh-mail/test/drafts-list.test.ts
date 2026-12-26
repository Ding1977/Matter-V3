import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { exportMarkdown, type Block } from '../src/vendor/blocks/index.ts'
import { MailStore, PrivateBlobStore } from '../src/storage/sqlite.ts'
import { MemoryCredentialStore } from '../src/runtime/credentials.ts'
import { MailService } from '../src/service/mail-service.ts'
import { plainTextToBlocks } from '../src/domain/blocks.ts'
import { DRAFT_PREVIEW_CHARS, draftPreview } from '../src/domain/preview.ts'
import { createHostResources } from '../src/host/resources.ts'
import { dispatchMail } from '../src/host/http.ts'
import { createMailTools } from '../src/tools/index.ts'
import type { AccountInput, Actor } from '../src/domain/types.ts'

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

const fakeOps = {
  async test() { return { imap: true, smtp: true } },
  async updateFlags() { return true },
  async moveMessage() { return undefined },
  async hydrate() { throw new Error('hydrate is not used by draft list tests') },
  async listFolders() { return [] },
  async readSyncPage() { return { uidValidity: '1', exists: 0, messages: [], done: true } },
}
const fakeMime = {
  compose(snapshot: { draftId: string; subject: string; body: string }, _from: unknown, domain: string) {
    const id = `<job-${snapshot.draftId.slice(0, 8)}@${domain}>`
    return { rfcMessageId: id, raw: Buffer.from(`Message-ID: ${id}\r\nSubject: ${snapshot.subject}\r\n\r\n${snapshot.body}`) }
  },
}

const SUMMARY_KEYS = [
  'accountId', 'attachments', 'bcc', 'cc', 'createdAt', 'createdBy', 'from', 'id', 'inReplyTo', 'kind',
  'preview', 'references', 'revision', 'sourceMessageId', 'state', 'subject', 'to', 'updatedAt',
]

function makeService(t: test.TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-mail-drafts-list-'))
  const store = new MailStore(join(dir, 'mail.sqlite'))
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }) })
  const service = new MailService({
    store, credentials: new MemoryCredentialStore(), blobs: new PrivateBlobStore(join(dir, 'blobs')),
    operations: fakeOps, transport: null, mime: fakeMime,
  })
  return { dir, store, service }
}

test('drafts/list returns bounded summaries with metadata while drafts/get keeps the full block tree', async t => {
  const env = makeService(t)
  const account = await env.service.addAccount(owner, accountInput)

  const longText = `第二段 ${'长'.repeat(400)}`
  const blocks = [P('p1', '第一段 内容'), P('p2', longText)]
  const created = await env.service.createDraft(owner, {
    accountId: account.id, kind: 'new', to: ['bob@example.net'], cc: ['carol@example.net'], subject: '列表明细',
    blocks, requestId: 'summary-long',
  })
  const attached = await env.service.addDraftAttachment(owner, created.id, 1, 'note.txt', 'text/plain', Buffer.from('hello'))
  assert.equal(attached.revision, 2)

  const empty = await env.service.createDraft(owner, {
    accountId: account.id, kind: 'new', to: ['bob@example.net'], subject: '空草稿', blocks: [], requestId: 'summary-empty',
  })
  const legacyBody = '旧正文\n\n  第二段  '
  const legacy = await env.service.createDraft(owner, {
    accountId: account.id, kind: 'new', to: ['bob@example.net'], subject: '旧草稿', body: legacyBody, requestId: 'summary-legacy',
  })

  const page = await env.service.listDrafts(owner, { accountId: account.id, limit: 50 })
  assert.equal(page.items.length, 3)

  const item = page.items.find(d => d.id === created.id)
  assert.ok(item)
  assert.deepEqual(Object.keys(item).sort(), SUMMARY_KEYS)
  assert.equal('blocks' in item, false)
  assert.equal('body' in item, false)
  assert.equal(item.revision, 2)
  assert.equal(item.subject, '列表明细')
  assert.deepEqual(item.to, [{ name: '', address: 'bob@example.net' }])
  assert.deepEqual(item.cc, [{ name: '', address: 'carol@example.net' }])
  assert.deepEqual(item.attachments, [{ id: attached.attachments[0]!.id, filename: 'note.txt', contentType: 'text/plain', size: 5 }])
  assert.equal(JSON.stringify(item).includes('storage_path'), false)
  assert.equal(JSON.stringify(item).includes('sha256'), false)
  assert.equal(item.preview.length, DRAFT_PREVIEW_CHARS)
  assert.ok(item.preview.startsWith('第一段 内容 第二段 长'))
  assert.equal(/[\r\n\t]/.test(item.preview), false)

  const full = await env.service.getDraft(owner, created.id)
  assert.deepEqual(full.blocks, blocks)
  assert.equal(full.body, exportMarkdown(blocks))
  assert.ok(full.body.length > item.preview.length)
  const preview = draftPreview(full.blocks, full.body, full.subject)
  assert.equal(preview.empty, false)
  assert.ok(preview.html.includes('第一段 内容'))
  assert.ok(JSON.stringify(item).length < JSON.stringify(full).length)

  const emptyItem = page.items.find(d => d.id === empty.id)
  assert.ok(emptyItem)
  assert.deepEqual(Object.keys(emptyItem).sort(), SUMMARY_KEYS)
  assert.equal(emptyItem.preview, '')
  const emptyFull = await env.service.getDraft(owner, empty.id)
  assert.deepEqual(emptyFull.blocks, [])
  assert.equal(emptyFull.body, '')
  assert.equal(draftPreview(emptyFull.blocks, emptyFull.body, emptyFull.subject).empty, true)

  const legacyItem = page.items.find(d => d.id === legacy.id)
  assert.ok(legacyItem)
  assert.equal(legacyItem.preview, '旧正文 第二段')
  assert.equal('blocks' in legacyItem, false)
  const legacyFull = await env.service.getDraft(owner, legacy.id)
  assert.deepEqual(legacyFull.blocks, plainTextToBlocks(legacyBody))
  assert.equal(draftPreview(legacyFull.blocks, legacyFull.body, legacyFull.subject).empty, false)
})

test('HTTP drafts/list omits blocks while get, update and send review still carry the complete draft', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-mail-drafts-list-http-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const token = 'drafts-list-owner-token'
  const resources = createHostResources({
    config: { dataDir: dir, maxRequestBytes: 2 * 1024 * 1024 },
    overrides: { credentials: new MemoryCredentialStore(), operations: null, transport: null },
  })
  t.after(() => resources.dispose())

  const callRaw = async (path: string, value: unknown, expectedStatus = 200): Promise<string> => {
    const response = await dispatchMail(new Request(`http://localhost${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify(value),
    }), resources, token)
    const text = await response.text()
    assert.equal(response.status, expectedStatus, text)
    return text
  }
  const call = async (path: string, value: unknown, expectedStatus = 200): Promise<any> => JSON.parse(await callRaw(path, value, expectedStatus))

  const account = (await call('/api/mail/accounts/add', accountInput)).data
  const blockIdSentinel = 'BLOCK-ID-ONLY-SENTINEL'
  const blocks = [P(blockIdSentinel, '块树正文'), P('p2', '第二段')]
  const created = (await call('/api/mail/drafts/create', {
    accountId: account.id, kind: 'new', to: ['bob@example.net'], subject: '路由列表', blocks, requestId: 'http-list-create',
  })).data
  assert.deepEqual(created.blocks, blocks)
  assert.equal(created.body, exportMarkdown(blocks))

  const listText = await callRaw('/api/mail/drafts/list', { accountId: account.id })
  assert.equal(listText.includes(blockIdSentinel), false)
  assert.equal(listText.includes('"blocks"'), false)
  assert.equal(listText.includes('"body"'), false)
  const listed = JSON.parse(listText).data
  const item = listed.items.find((d: any) => d.id === created.id)
  assert.ok(item)
  assert.deepEqual(Object.keys(item).sort(), SUMMARY_KEYS)
  assert.equal(item.preview, '块树正文 第二段')
  assert.equal(item.revision, 1)

  const fetched = (await call('/api/mail/drafts/get', { draftId: created.id })).data
  assert.deepEqual(fetched.blocks, blocks)
  assert.equal(fetched.body, exportMarkdown(blocks))

  const updatedBlocks = [P('p2', '更新后的块树')]
  const updated = (await call('/api/mail/drafts/update', {
    draftId: created.id, expectedRevision: 1, blocks: updatedBlocks, requestId: 'http-list-update',
  })).data
  assert.deepEqual(updated.blocks, updatedBlocks)
  assert.equal(updated.body, '更新后的块树')
  const updatedListText = await callRaw('/api/mail/drafts/list', { accountId: account.id })
  assert.equal(updatedListText.includes('"blocks"'), false)
  assert.equal(updatedListText.includes('"body"'), false)
  assert.equal(JSON.parse(updatedListText).data.items.find((d: any) => d.id === created.id).preview, '更新后的块树')

  const request = (await call('/api/mail/send/request', {
    draftId: created.id, expectedRevision: 2, requestId: 'http-list-send',
  })).data
  assert.deepEqual(request.snapshot.blocks, updatedBlocks)
  assert.equal(request.snapshot.body, '更新后的块树')
  assert.equal(request.snapshot.draftId, created.id)
  assert.equal(request.snapshot.revision, 2)
})

test('draft tools list summaries and read the complete block tree on demand', async t => {
  const env = makeService(t)
  const account = await env.service.addAccount(owner, accountInput)
  await env.service.setGrant(owner, account.id, { read: true, draft: true, organize: false, trash: false })
  const tools = createMailTools(env.service)
  const create = tools.find(tool => tool.name === 'mail_create_draft')!
  const get = tools.find(tool => tool.name === 'mail_get_draft')!
  const list = tools.find(tool => tool.name === 'mail_list_drafts')!
  const exec = () => ({ agent: { id: 'draft-list-agent' }, signal: new AbortController().signal }) as never

  const blocks = [P('p1', '助手完整块树')]
  const created = await create.execute({
    accountId: account.id, kind: 'new', to: ['bob@example.net'], subject: '工具列表', blocks, requestId: 'tool-list-create',
  }, exec()) as any
  const empty = await create.execute({
    accountId: account.id, kind: 'new', to: ['bob@example.net'], subject: '工具空草稿', blocks: [], requestId: 'tool-list-empty',
  }, exec()) as any
  const legacy = await create.execute({
    accountId: account.id, kind: 'new', to: ['bob@example.net'], subject: '工具旧草稿', body: '旧正文\n\n第二段', requestId: 'tool-list-legacy',
  }, exec()) as any

  const listed = await list.execute({ accountId: account.id }, exec()) as any
  for (const id of [created.draft.id, empty.draft.id, legacy.draft.id]) {
    const item = listed.items.find((d: any) => d.id === id)
    assert.ok(item)
    assert.equal('blocks' in item, false)
    assert.equal('body' in item, false)
    assert.equal(typeof item.preview, 'string')
  }
  assert.equal(listed.items.find((d: any) => d.id === created.draft.id).preview, '助手完整块树')
  assert.equal(listed.items.find((d: any) => d.id === empty.draft.id).preview, '')
  assert.equal(listed.items.find((d: any) => d.id === legacy.draft.id).preview, '旧正文 第二段')

  const got = await get.execute({ draftId: created.draft.id }, exec()) as any
  assert.deepEqual(got.draft.blocks, blocks)
  assert.equal(got.draft.body, exportMarkdown(blocks))
  const gotEmpty = await get.execute({ draftId: empty.draft.id }, exec()) as any
  assert.deepEqual(gotEmpty.draft.blocks, [])
  assert.equal(gotEmpty.draft.body, '')
  const gotLegacy = await get.execute({ draftId: legacy.draft.id }, exec()) as any
  assert.deepEqual(gotLegacy.draft.blocks, plainTextToBlocks('旧正文\n\n第二段'))
})
