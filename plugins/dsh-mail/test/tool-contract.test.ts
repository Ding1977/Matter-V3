import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHostResources } from '../src/host/resources.ts'
import { MemoryCredentialStore } from '../src/runtime/credentials.ts'
import { createMailTools } from '../src/tools/index.ts'
import { projectToolSchema } from '@deepseek-ai/dsh-tools'
import { MailError } from '../src/domain/errors.ts'
import type { AccountInput, Actor, HydratedBody } from '../src/domain/types.ts'

const owner: Actor = { kind: 'user', id: 'owner' }
const accountInput: AccountInput = {
  email: 'owner@example.com', displayName: 'Owner', imapHost: 'imap.example.com', imapPort: 993, imapSecure: true,
  smtpHost: 'smtp.example.com', smtpPort: 465, smtpSecure: true, imapUsername: 'imap-user', imapPassword: 'imap-secret',
  smtpUsername: 'smtp-user', smtpPassword: 'smtp-secret',
}
const agentExec = (id: string, signal = new AbortController().signal) => ({ agent: { id }, signal } as never)

async function setup(t: test.TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-mail-tools-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  let hydrateCalls = 0
  const operations = {
    async test() { return { imap: true } },
    async listFolders() { return [] },
    async readSyncPage() { return { uidValidity: '42', exists: 0, messages: [], done: true } },
    async updateFlags() { return true },
    async moveMessage() { return undefined },
    async hydrate() {
      hydrateCalls += 1
      const body: HydratedBody = {
        subject: 'Fetched subject', from: [{ name: 'Sender', address: 'sender@example.com' }], to: [{ name: 'Owner', address: 'owner@example.com' }],
        cc: [], bcc: [], replyTo: [], rfcMessageId: '<m@example.com>', inReplyTo: null, references: [], date: '2026-12-20T08:00:00.000+00:00',
        bodyText: 'Fetched body text', bodyHtml: '<p>Fetched</p>', remoteImagesBlocked: 0,
        attachments: [{ filename: 'report.pdf', contentType: 'application/pdf', contentDisposition: 'attachment', contentId: null, size: 9, bytes: Buffer.from('%PDF-1.4\n'), isImage: false }],
      }
      return body
    },
  }
  const resources = createHostResources({ config: { dataDir: dir }, overrides: { credentials: new MemoryCredentialStore(), operations, transport: null } })
  t.after(() => resources.dispose())
  const service = resources.service
  const account = await service.addAccount(owner, accountInput)
  service.replaceFolders(account.id, [{ path: 'INBOX', name: 'INBOX', delimiter: '/', role: 'inbox', selectable: true, total: null, unseen: null, uidValidity: '42' }])
  service.applySyncPage(account.id, 'INBOX', '42', [{
    folderPath: 'INBOX', uid: 10, uidValidity: '42', subject: 'Subject line', from: [{ name: 'Sender', address: 'sender@example.com' }],
    to: [{ name: 'Owner', address: 'owner@example.com' }], date: '2026-12-20T08:00:00.000+00:00', preview: 'Preview line', seen: false, flagged: false, hasAttachments: true,
  }])
  const messageId = (await service.searchMessages(owner, { accountId: account.id })).items[0]!.id
  await service.setGrant(owner, account.id, { read: true, draft: true, organize: false, trash: false })
  const tools = createMailTools(service)
  const byName = (name: string) => tools.find(tool => tool.name === name)!
  return { resources, service, account, messageId, tools, byName, hydrateCalls: () => hydrateCalls }
}

test('mail_get_message reads cached summaries by default and only hydrates when fetch=true', async t => {
  const env = await setup(t)
  const tool = env.byName('mail_get_message')
  const cached = await tool.execute({ messageId: env.messageId }, agentExec('agent-a')) as any
  assert.equal(cached.bodyState, 'summary')
  assert.equal(cached.bodyText, null)
  assert.equal(env.hydrateCalls(), 0, 'default call makes no network request')
  assert.ok(String(cached.notice).includes('Untrusted mail content'))
  const fetched = await tool.execute({ messageId: env.messageId, fetch: true }, agentExec('agent-a')) as any
  assert.equal(env.hydrateCalls(), 1)
  assert.equal(fetched.bodyState, 'hydrated')
  assert.equal(fetched.bodyText, 'Fetched body text')
  assert.equal(fetched.bodyHtmlOmitted, true)
  assert.equal('bodyHtml' in fetched, false)
})

test('tool results are bounded, typed and carry the untrusted-content boundary', async t => {
  const env = await setup(t)
  const search = await env.byName('mail_search_messages').execute({ accountId: env.account.id }, agentExec('agent-a')) as any
  assert.equal(search.items.length, 1)
  assert.ok(String(search.notice).includes('Untrusted mail content'))
  const unauthorised = env.byName('mail_search_messages')
  await assert.rejects(unauthorised.execute({}, agentExec('agent-a')), (e: unknown) => e instanceof MailError && e.code === 'invalid_request')
  // Annotations are limited and truncated with an explicit flag.
  const messageId = env.messageId
  const add = env.byName('mail_add_annotation')
  for (let i = 0; i < 3; i += 1) await add.execute({ messageId, kind: 'note', body: `note ${i}`, anchor: { type: 'message' } }, agentExec('agent-a'))
  const listed = await env.byName('mail_list_annotations').execute({ messageId, limit: 2 }, agentExec('agent-a')) as any
  assert.equal(listed.annotations.length, 2)
  assert.equal(listed.truncated, true)
  // Binary attachments report readability instead of pretending to be empty text.
  const attachment = (await env.byName('mail_get_message').execute({ messageId, fetch: true }, agentExec('agent-a')) as any).attachments[0]
  const read = await env.byName('mail_read_attachment').execute({ attachmentId: attachment.id }, agentExec('agent-a')) as any
  assert.equal(read.readable, false)
  assert.equal(read.unavailableReason, 'binary_or_unsupported_type')
  assert.equal(read.text, '')
  // Every profile of the tool surface stays bounded and documents parameter rules.
  const projected = env.tools.map(tool => projectToolSchema(tool, true))
  const serialized = JSON.stringify(projected)
  assert.ok(serialized.length < 24_000, `tool definitions stay bounded (got ${serialized.length} chars)`)
  const getMessage = projected.find(s => (s as any).name === 'mail_get_message') as any
  assert.equal(Object.keys(getMessage.parameters.properties).includes('fetch'), true)
  assert.equal(typeof getMessage.parameters.properties.fetch.description, 'string')
  assert.equal(getMessage.description.includes('accountId is required'), false)
  assert.equal(/confirm|grant|credential|deliverQueue|deleteAccount|accountRemove|sendNow/.test(env.tools.map(t => t.name).join(',').replace('mail_request_send', '')), false)
  const accounts = await env.byName('mail_list_accounts').execute({}, agentExec('agent-a')) as any
  assert.deepEqual(accounts.accounts.map((a: any) => a.id), [env.account.id])
})
